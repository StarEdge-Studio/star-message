import { x25519 } from '@noble/curves/ed25519.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import {
  aeadDecrypt,
  aeadEncrypt,
  bytesToUtf8,
  concatBytes,
  constantTimeEqual,
  fromBase64Url,
  hashSha512,
  hkdfSha512,
  hmacSha512,
  padFileChunk,
  padToBucket,
  randomBytes,
  toBase64Url,
  toHex,
  uint32BE,
  unpadFileChunk,
  unpadFromBucket,
  utf8ToBytes,
  zeroize,
} from './primitives';

export type ParticipantRole = 'admin' | 'guest';

export const AUTO_RATCHET_MSG_INTERVAL = 24;
export const AUTO_RATCHET_TIME_MS = 120_000;
const MAX_SKIPPED_KEYS = 64;
const MAX_RETAINED_EPOCHS = 3;

const SAS_EMOJIS = [
  '🌿', '🌲', '🍂', '🌵', '🍄', '🌾', '🌻', '🪷',
  '🦊', '🦉', '🐢', '🐝', '🦋', '🦌', '🦚', '🦩',
  '🔥', '☀️', '🌙', '⭐', '☄️', '🌈', '⚡', '🌋',
  '🧭', '⚓', '🏮', '🔔', '🔑', '🛡️', '⏳', '💎',
  '🏺', '🪵', '🪨', '🧱', '🪙', '📜', '🖋️', '🎨',
  '🍊', '🍋', '🍐', '🥝', '🍑', '🍒', '🌰', '🍯',
  '⛺', '🏔️', '🏝️', '🏜️', '🌉', '🏯', '⛵', '🚂',
  '🥁', '🎻', '🎺', '🪁', '🎲', '🧩', '🔭', '🧪',
] as const;

export interface SASFingerprint {
  emojis: [string, string, string, string];
  hexCode: string; // e.g. "A7F3-9C12"
}

export interface HandshakeInitPayload {
  v: 1;
  kemCt: string;
  guestX25519Pk: string;
  guestRatchetKeyId: number;
  guestRatchetKemPk: string;
  guestRatchetX25519Pk: string;
  keyConfirmG: string;
}

export interface HandshakeAckPayload {
  v: 1;
  adminRatchetKeyId: number;
  adminRatchetKemPk: string;
  adminRatchetX25519Pk: string;
  adminRatchetMac: string;
  keyConfirmA: string;
}

export interface RatchetHeader {
  tk: number; // target receiver ratchet keyId
  ct: string; // base64url(ML-KEM-1024 ciphertext)
  ep: string; // base64url(ephemeral X25519 pubkey)
  nk: number; // sender's newly advertised ratchet keyId
  np: string; // base64url(sender's new ML-KEM-1024 pubkey)
  nx: string; // base64url(sender's new X25519 pubkey)
}

export interface WireCipherEnvelope {
  v: 1;
  k: 'j' | 'b';
  e: number;
  c: number;
  n: string;
  r?: RatchetHeader;
  d: string;
}

export interface DecryptedEnvelope {
  kind: 'j' | 'b';
  epoch: number;
  counter: number;
  ratchetRotated: boolean;
  payload: Uint8Array;
}

export interface SessionCryptoStats {
  established: boolean;
  destroyed: boolean;
  sendEpoch: number;
  recvEpoch: number;
  sendTotalCount: number;
  recvTotalCount: number;
  ratchetRotations: number;
  canRotateNow: boolean;
  sas: SASFingerprint | null;
}

interface RatchetKeypair {
  kemPk: Uint8Array;
  kemSk: Uint8Array;
  x25519Pk: Uint8Array;
  x25519Sk: Uint8Array;
}

interface PeerRatchetPub {
  keyId: number;
  kemPk: Uint8Array;
  x25519Pk: Uint8Array;
  used: boolean;
}

interface RecvEpochState {
  chainKey: Uint8Array;
  nextCounter: number;
  skipped: Map<number, Uint8Array>;
}

interface StagedReceiveRatchet {
  targetKeyId: number;
  newRecvDirRoot: Uint8Array;
  newRecvChainKey: Uint8Array;
  peerNextKeyId: number;
  peerNextKemPk: Uint8Array;
  peerNextX25519Pk: Uint8Array;
}

/**
 * StarPQCSession implements the StarPQC-v1 end-to-end encrypted session:
 *  - Initial Hybrid Handshake: ML-KEM-1024 (FIPS 203) + X25519 + 256-bit invite PSK
 *  - Transcript-bound HKDF-SHA-512 key schedule + key confirmation + SAS fingerprint
 *  - Race-free Epoch-Indexed PQ-Double-Ratchet (per-message symmetric KDF + ML-KEM-1024/X25519 re-encapsulation)
 *  - XChaCha20-Poly1305 AEAD with canonical header AAD and uniform traffic padding
 *  - Explicit memory zeroization of every ephemeral and retired secret
 */
export class StarPQCSession {
  public readonly role: ParticipantRole;
  private roomId = '';
  private established = false;
  private destroyed = false;

  // Ephemeral handshake material (wiped immediately upon handshake completion).
  private initKemPk: Uint8Array | null = null;
  private initKemSk: Uint8Array | null = null;
  private initX25519Pk: Uint8Array | null = null;
  private initX25519Sk: Uint8Array | null = null;
  private initPsk: Uint8Array | null = null;

  // Pending Guest confirmation state until Admin handshake_ack is verified.
  private expectedKeyConfirmA: Uint8Array | null = null;
  private handshakeTranscriptHash: Uint8Array | null = null;
  private handshakeRootForAck: Uint8Array | null = null;

  // Direction-separated root & ratchet state (eliminates simultaneous-send races).
  private sendDirRoot: Uint8Array | null = null;
  private recvDirRoot: Uint8Array | null = null;
  private sendChainKey: Uint8Array | null = null;
  private sendEpoch = 0;
  private sendCounter = 0;
  private recvEpoch = 0;
  private lastRatchetAt = 0;

  private myNextKeyId = 0;
  private myRatchetKeypairs = new Map<number, RatchetKeypair>();
  private peerRatchetPub: PeerRatchetPub | null = null;
  private recvChains = new Map<number, RecvEpochState>();

  private sas: SASFingerprint | null = null;
  private sendTotalCount = 0;
  private recvTotalCount = 0;
  private ratchetRotations = 0;

  private constructor(role: ParticipantRole) {
    this.role = role;
  }

  /**
   * Admin Step 1: generates ephemeral ML-KEM-1024 + X25519 keypairs and 256-bit invite PSK.
   * Only public keys go to the relay; PSK goes exclusively into the URL #fragment.
   */
  public static createAsAdmin(): {
    session: StarPQCSession;
    adminKemPkB64: string;
    adminX25519PkB64: string;
    pskB64: string;
  } {
    const s = new StarPQCSession('admin');
    const kem = ml_kem1024.keygen();
    const xk = x25519.keygen();
    const psk = randomBytes(32);

    s.initKemPk = kem.publicKey;
    s.initKemSk = kem.secretKey;
    s.initX25519Pk = xk.publicKey;
    s.initX25519Sk = xk.secretKey;
    s.initPsk = psk;

    return {
      session: s,
      adminKemPkB64: toBase64Url(kem.publicKey),
      adminX25519PkB64: toBase64Url(xk.publicKey),
      pskB64: toBase64Url(psk),
    };
  }

  public bindRoom(roomId: string): void {
    this.assertActive();
    this.roomId = roomId;
  }

  /**
   * Guest Step 1: encapsulates ML-KEM-1024 + X25519 to Admin's public keys, mixes URL #fragment PSK,
   * and returns the handshake_init frame to relay to Admin.
   */
  public static joinAsGuest(
    roomId: string,
    pskB64: string,
    adminKemPkB64: string,
    adminX25519PkB64: string,
  ): { session: StarPQCSession; handshakeInit: HandshakeInitPayload } {
    const s = new StarPQCSession('guest');
    s.roomId = roomId;

    const psk = fromBase64Url(pskB64);
    const adminKemPk = fromBase64Url(adminKemPkB64);
    const adminX25519Pk = fromBase64Url(adminX25519PkB64);
    if (psk.length !== 32 || adminKemPk.length !== 1568 || adminX25519Pk.length !== 32) {
      zeroize(psk);
      throw new Error('Invalid invite PSK or Admin public key lengths');
    }

    const { cipherText: kemCt, sharedSecret: ssKem } = ml_kem1024.encapsulate(adminKemPk);
    const guestX = x25519.keygen();
    const ssEcdh = x25519.getSharedSecret(guestX.secretKey, adminX25519Pk);

    // Pre-generate Guest's initial ratchet keypair so Admin can PQ-ratchet immediately.
    const guestRatchetKeyId = s.myNextKeyId++;
    const guestRatchet = s.generateRatchetKeypair();
    s.myRatchetKeypairs.set(guestRatchetKeyId, guestRatchet);

    const transcriptHash = computeHandshakeTranscriptHash(
      roomId,
      adminKemPk,
      adminX25519Pk,
      kemCt,
      guestX.publicKey,
      guestRatchet.kemPk,
      guestRatchet.x25519Pk,
    );

    const derived = deriveHandshakeKeys(ssKem, ssEcdh, psk, transcriptHash);
    zeroize(ssKem, ssEcdh, psk, guestX.secretKey);

    s.sendDirRoot = derived.guestDirRoot;
    s.recvDirRoot = derived.adminDirRoot;
    s.sendChainKey = derived.guestChain0;
    s.recvChains.set(0, { chainKey: derived.adminChain0, nextCounter: 0, skipped: new Map() });
    s.sas = buildSAS(derived.sasBytes);
    s.expectedKeyConfirmA = derived.keyConfirmA;
    s.handshakeTranscriptHash = transcriptHash;
    s.handshakeRootForAck = derived.ackMacKey;

    const keyConfirmGB64 = toBase64Url(derived.keyConfirmG);
    zeroize(derived.sasBytes, derived.keyConfirmG);

    return {
      session: s,
      handshakeInit: {
        v: 1,
        kemCt: toBase64Url(kemCt),
        guestX25519Pk: toBase64Url(guestX.publicKey),
        guestRatchetKeyId,
        guestRatchetKemPk: toBase64Url(guestRatchet.kemPk),
        guestRatchetX25519Pk: toBase64Url(guestRatchet.x25519Pk),
        keyConfirmG: keyConfirmGB64,
      },
    };
  }

  /**
   * Admin Step 2: decapsulates Guest's ML-KEM-1024 ciphertext + X25519, verifies Guest key confirmation,
   * wipes initial ephemeral private keys & PSK, and emits authenticated handshake_ack.
   */
  public completeAsAdmin(init: HandshakeInitPayload): HandshakeAckPayload {
    this.assertActive();
    if (this.role !== 'admin' || this.established) {
      throw new Error('Invalid state for completeAsAdmin');
    }
    if (!this.roomId || !this.initKemPk || !this.initKemSk || !this.initX25519Pk || !this.initX25519Sk || !this.initPsk) {
      throw new Error('Missing initial Admin handshake key material');
    }

    const kemCt = fromBase64Url(init.kemCt);
    const guestX25519Pk = fromBase64Url(init.guestX25519Pk);
    const guestRatchetKemPk = fromBase64Url(init.guestRatchetKemPk);
    const guestRatchetX25519Pk = fromBase64Url(init.guestRatchetX25519Pk);
    const receivedConfirmG = fromBase64Url(init.keyConfirmG);

    if (
      kemCt.length !== 1568 ||
      guestX25519Pk.length !== 32 ||
      guestRatchetKemPk.length !== 1568 ||
      guestRatchetX25519Pk.length !== 32 ||
      receivedConfirmG.length !== 32
    ) {
      throw new Error('Malformed handshake_init lengths');
    }

    const ssKem = ml_kem1024.decapsulate(kemCt, this.initKemSk);
    const ssEcdh = x25519.getSharedSecret(this.initX25519Sk, guestX25519Pk);

    const transcriptHash = computeHandshakeTranscriptHash(
      this.roomId,
      this.initKemPk,
      this.initX25519Pk,
      kemCt,
      guestX25519Pk,
      guestRatchetKemPk,
      guestRatchetX25519Pk,
    );

    const derived = deriveHandshakeKeys(ssKem, ssEcdh, this.initPsk, transcriptHash);

    // Zeroize all initial handshake secrets regardless of verification result.
    zeroize(ssKem, ssEcdh, this.initKemSk, this.initX25519Sk, this.initPsk);
    this.initKemSk = null;
    this.initX25519Sk = null;
    this.initPsk = null;
    this.initKemPk = null;
    this.initX25519Pk = null;

    if (!constantTimeEqual(receivedConfirmG, derived.keyConfirmG)) {
      zeroize(
        derived.adminDirRoot,
        derived.guestDirRoot,
        derived.adminChain0,
        derived.guestChain0,
        derived.sasBytes,
        derived.keyConfirmA,
        derived.keyConfirmG,
        derived.ackMacKey,
      );
      this.destroy();
      throw new Error('Handshake key confirmation failed: invalid PSK or corrupted handshake');
    }

    // Store peer's initial ratchet pubkey and generate Admin's own initial ratchet keypair.
    this.peerRatchetPub = {
      keyId: init.guestRatchetKeyId,
      kemPk: guestRatchetKemPk,
      x25519Pk: guestRatchetX25519Pk,
      used: false,
    };

    const adminRatchetKeyId = this.myNextKeyId++;
    const adminRatchet = this.generateRatchetKeypair();
    this.myRatchetKeypairs.set(adminRatchetKeyId, adminRatchet);

    const adminRatchetMac = computeAdminRatchetMac(
      derived.ackMacKey,
      transcriptHash,
      adminRatchetKeyId,
      adminRatchet.kemPk,
      adminRatchet.x25519Pk,
    );

    this.sendDirRoot = derived.adminDirRoot;
    this.recvDirRoot = derived.guestDirRoot;
    this.sendChainKey = derived.adminChain0;
    this.recvChains.set(0, { chainKey: derived.guestChain0, nextCounter: 0, skipped: new Map() });
    this.sas = buildSAS(derived.sasBytes);
    this.established = true;
    this.lastRatchetAt = Date.now();

    const ack: HandshakeAckPayload = {
      v: 1,
      adminRatchetKeyId,
      adminRatchetKemPk: toBase64Url(adminRatchet.kemPk),
      adminRatchetX25519Pk: toBase64Url(adminRatchet.x25519Pk),
      adminRatchetMac: toBase64Url(adminRatchetMac),
      keyConfirmA: toBase64Url(derived.keyConfirmA),
    };

    zeroize(derived.sasBytes, derived.keyConfirmA, derived.keyConfirmG, derived.ackMacKey, adminRatchetMac);
    return ack;
  }

  /**
   * Guest Step 2: verifies Admin's key confirmation and MAC over Admin's ratchet public keys.
   */
  public finalizeAsGuest(ack: HandshakeAckPayload): void {
    this.assertActive();
    if (this.role !== 'guest' || this.established) {
      throw new Error('Invalid state for finalizeAsGuest');
    }
    if (!this.expectedKeyConfirmA || !this.handshakeTranscriptHash || !this.handshakeRootForAck) {
      throw new Error('Missing Guest confirmation state');
    }

    const gotConfirmA = fromBase64Url(ack.keyConfirmA);
    const adminRatchetKemPk = fromBase64Url(ack.adminRatchetKemPk);
    const adminRatchetX25519Pk = fromBase64Url(ack.adminRatchetX25519Pk);
    const gotMac = fromBase64Url(ack.adminRatchetMac);

    const expectedMac = computeAdminRatchetMac(
      this.handshakeRootForAck,
      this.handshakeTranscriptHash,
      ack.adminRatchetKeyId,
      adminRatchetKemPk,
      adminRatchetX25519Pk,
    );

    const confirmOK =
      gotConfirmA.length === 32 &&
      constantTimeEqual(gotConfirmA, this.expectedKeyConfirmA) &&
      adminRatchetKemPk.length === 1568 &&
      adminRatchetX25519Pk.length === 32 &&
      constantTimeEqual(gotMac, expectedMac);

    zeroize(this.expectedKeyConfirmA, this.handshakeTranscriptHash, this.handshakeRootForAck, expectedMac);
    this.expectedKeyConfirmA = null;
    this.handshakeTranscriptHash = null;
    this.handshakeRootForAck = null;

    if (!confirmOK) {
      this.destroy();
      throw new Error('Admin handshake confirmation failed');
    }

    this.peerRatchetPub = {
      keyId: ack.adminRatchetKeyId,
      kemPk: adminRatchetKemPk,
      x25519Pk: adminRatchetX25519Pk,
      used: false,
    };
    this.established = true;
    this.lastRatchetAt = Date.now();
  }

  /**
   * Encrypts a JSON application object using bucketed traffic padding + per-message ratchet key.
   */
  public encryptJson(obj: unknown, forceRatchet = false): { envelope: WireCipherEnvelope; rotated: boolean } {
    const raw = utf8ToBytes(JSON.stringify(obj));
    try {
      return this.encryptRaw('j', raw, forceRatchet);
    } finally {
      zeroize(raw);
    }
  }

  /**
   * Encrypts a binary file chunk using exact 256 KiB uniform padding + per-message ratchet key.
   */
  public encryptBinaryChunk(rawPayload: Uint8Array, forceRatchet = false): { envelope: WireCipherEnvelope; rotated: boolean } {
    return this.encryptRaw('b', rawPayload, forceRatchet);
  }

  private encryptRaw(
    kind: 'j' | 'b',
    rawPayload: Uint8Array,
    forceRatchet: boolean,
  ): { envelope: WireCipherEnvelope; rotated: boolean } {
    this.assertEstablished();

    let ratchetHeader: RatchetHeader | undefined;
    let rotated = false;

    const shouldAutoRotate =
      this.sendCounter >= AUTO_RATCHET_MSG_INTERVAL ||
      (this.sendCounter > 0 && Date.now() - this.lastRatchetAt >= AUTO_RATCHET_TIME_MS);

    if ((forceRatchet || shouldAutoRotate) && this.peerRatchetPub && !this.peerRatchetPub.used) {
      ratchetHeader = this.advanceSendRatchet();
      rotated = true;
    }

    const epoch = this.sendEpoch;
    const counter = this.sendCounter++;
    const { msgKey, nextChainKey } = deriveMessageAndNextChain(this.sendChainKey!, epoch, counter);
    zeroize(this.sendChainKey);
    this.sendChainKey = nextChainKey;

    const nonce = randomBytes(24);
    const nonceB64 = toBase64Url(nonce);
    const aad = encodeEnvelopeAAD(1, kind, epoch, counter, nonceB64, ratchetHeader);
    const padded = kind === 'j' ? padToBucket(rawPayload) : padFileChunk(rawPayload);

    let ciphertext: Uint8Array;
    try {
      ciphertext = aeadEncrypt(msgKey, nonce, padded, aad);
    } finally {
      zeroize(msgKey, padded);
    }

    this.sendTotalCount++;
    const envelope: WireCipherEnvelope = {
      v: 1,
      k: kind,
      e: epoch,
      c: counter,
      n: nonceB64,
      ...(ratchetHeader ? { r: ratchetHeader } : {}),
      d: toBase64Url(ciphertext),
    };
    return { envelope, rotated };
  }

  /**
   * Decrypts and authenticates an incoming WireCipherEnvelope atomically:
   * ratchet & chain state are ONLY committed after XChaCha20-Poly1305 authentication succeeds,
   * preventing corrupted or tampered frames from desynchronizing session state.
   */
  public decryptEnvelope(env: WireCipherEnvelope): DecryptedEnvelope {
    this.assertEstablished();
    if (env.v !== 1 || (env.k !== 'j' && env.k !== 'b')) {
      throw new Error('Unsupported cipher envelope version or kind');
    }
    if (!Number.isInteger(env.e) || env.e < 0 || !Number.isInteger(env.c) || env.c < 0) {
      throw new Error('Invalid epoch or counter');
    }

    const nonce = fromBase64Url(env.n);
    const ciphertext = fromBase64Url(env.d);
    if (nonce.length !== 24) {
      throw new Error('Invalid XChaCha20-Poly1305 nonce length');
    }

    let stagedRatchet: StagedReceiveRatchet | null = null;
    let workingChainKey: Uint8Array;
    let workingNextCounter: number;
    let fromSkipped = false;
    let existingEpochState: RecvEpochState | undefined;

    if (env.r) {
      if (env.c !== 0 || env.e !== this.recvEpoch + 1) {
        throw new Error(`Unexpected PQ-Ratchet header at epoch=${env.e}, counter=${env.c}`);
      }
      stagedRatchet = this.stageReceiveRatchet(env.e, env.r);
      workingChainKey = stagedRatchet.newRecvChainKey;
      workingNextCounter = 0;
    } else {
      existingEpochState = this.recvChains.get(env.e);
      if (!existingEpochState) {
        throw new Error(`Unknown or expired receive epoch ${env.e}`);
      }
      workingChainKey = existingEpochState.chainKey;
      workingNextCounter = existingEpochState.nextCounter;
    }

    // Stage message key derivation without mutating live chain state yet.
    let msgKey: Uint8Array;
    let nextChainKeyAfter: Uint8Array | null = null;
    let nextCounterAfter = workingNextCounter;
    const newlySkipped = new Map<number, Uint8Array>();

    if (!stagedRatchet && existingEpochState && env.c < workingNextCounter) {
      const skippedKey = existingEpochState.skipped.get(env.c);
      if (!skippedKey) {
        throw new Error(`Replayed or evicted message key (epoch=${env.e}, counter=${env.c})`);
      }
      msgKey = skippedKey.slice();
      fromSkipped = true;
    } else {
      if (env.c - workingNextCounter > MAX_SKIPPED_KEYS) {
        if (stagedRatchet) zeroize(stagedRatchet.newRecvDirRoot, stagedRatchet.newRecvChainKey);
        throw new Error(`Counter jump too large (${env.c - workingNextCounter})`);
      }
      let curChain: Uint8Array = workingChainKey.slice();
      let curIdx = workingNextCounter;
      while (curIdx < env.c) {
        const step = deriveMessageAndNextChain(curChain, env.e, curIdx);
        zeroize(curChain);
        curChain = step.nextChainKey;
        newlySkipped.set(curIdx, step.msgKey);
        curIdx++;
      }
      const targetStep = deriveMessageAndNextChain(curChain, env.e, env.c);
      zeroize(curChain);
      msgKey = targetStep.msgKey;
      nextChainKeyAfter = targetStep.nextChainKey;
      nextCounterAfter = env.c + 1;
    }

    const aad = encodeEnvelopeAAD(env.v, env.k, env.e, env.c, env.n, env.r);
    let padded: Uint8Array;
    try {
      padded = aeadDecrypt(msgKey, nonce, ciphertext, aad);
    } catch (err) {
      // Authentication failed: wipe all staged secrets and leave session state completely intact.
      zeroize(msgKey, nextChainKeyAfter);
      for (const sk of newlySkipped.values()) zeroize(sk);
      if (stagedRatchet) {
        zeroize(stagedRatchet.newRecvDirRoot, stagedRatchet.newRecvChainKey);
      }
      throw err;
    } finally {
      zeroize(msgKey);
    }

    let payload: Uint8Array;
    try {
      payload = env.k === 'j' ? unpadFromBucket(padded) : unpadFileChunk(padded);
    } catch (err) {
      zeroize(padded, nextChainKeyAfter);
      for (const sk of newlySkipped.values()) zeroize(sk);
      if (stagedRatchet) {
        zeroize(stagedRatchet.newRecvDirRoot, stagedRatchet.newRecvChainKey);
      }
      throw err;
    } finally {
      zeroize(padded);
    }

    // AEAD + unpadding succeeded -> atomically commit ratchet & chain transitions!
    let ratchetRotated = false;
    if (stagedRatchet) {
      this.commitReceiveRatchet(env.e, stagedRatchet, nextChainKeyAfter!, nextCounterAfter);
      ratchetRotated = true;
    } else if (existingEpochState) {
      if (fromSkipped) {
        const origSkipped = existingEpochState.skipped.get(env.c);
        zeroize(origSkipped);
        existingEpochState.skipped.delete(env.c);
      } else {
        zeroize(existingEpochState.chainKey);
        existingEpochState.chainKey = nextChainKeyAfter!;
        existingEpochState.nextCounter = nextCounterAfter;
        for (const [k, v] of newlySkipped.entries()) {
          if (existingEpochState.skipped.size >= MAX_SKIPPED_KEYS) {
            const oldest = existingEpochState.skipped.keys().next().value;
            if (oldest !== undefined) {
              zeroize(existingEpochState.skipped.get(oldest));
              existingEpochState.skipped.delete(oldest);
            }
          }
          existingEpochState.skipped.set(k, v);
        }
      }
    }

    this.recvTotalCount++;
    return {
      kind: env.k,
      epoch: env.e,
      counter: env.c,
      ratchetRotated,
      payload,
    };
  }

  public decryptJson<T = unknown>(decrypted: DecryptedEnvelope): T {
    if (decrypted.kind !== 'j') {
      throw new Error('Expected JSON envelope');
    }
    return JSON.parse(bytesToUtf8(decrypted.payload)) as T;
  }

  public getStats(): SessionCryptoStats {
    return {
      established: this.established,
      destroyed: this.destroyed,
      sendEpoch: this.sendEpoch,
      recvEpoch: this.recvEpoch,
      sendTotalCount: this.sendTotalCount,
      recvTotalCount: this.recvTotalCount,
      ratchetRotations: this.ratchetRotations,
      canRotateNow: this.established && !this.destroyed && !!this.peerRatchetPub && !this.peerRatchetPub.used,
      sas: this.sas,
    };
  }

  /**
   * Explicitly overwrites every secret key, chain key, skipped key, and ratchet private key in JS memory.
   */
  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.established = false;

    zeroize(
      this.initKemPk,
      this.initKemSk,
      this.initX25519Pk,
      this.initX25519Sk,
      this.initPsk,
      this.expectedKeyConfirmA,
      this.handshakeTranscriptHash,
      this.handshakeRootForAck,
      this.sendDirRoot,
      this.recvDirRoot,
      this.sendChainKey,
    );
    this.initKemPk = null;
    this.initKemSk = null;
    this.initX25519Pk = null;
    this.initX25519Sk = null;
    this.initPsk = null;
    this.expectedKeyConfirmA = null;
    this.handshakeTranscriptHash = null;
    this.handshakeRootForAck = null;
    this.sendDirRoot = null;
    this.recvDirRoot = null;
    this.sendChainKey = null;

    for (const kp of this.myRatchetKeypairs.values()) {
      zeroize(kp.kemPk, kp.kemSk, kp.x25519Pk, kp.x25519Sk);
    }
    this.myRatchetKeypairs.clear();

    if (this.peerRatchetPub) {
      zeroize(this.peerRatchetPub.kemPk, this.peerRatchetPub.x25519Pk);
      this.peerRatchetPub = null;
    }

    for (const state of this.recvChains.values()) {
      zeroize(state.chainKey);
      for (const mk of state.skipped.values()) {
        zeroize(mk);
      }
      state.skipped.clear();
    }
    this.recvChains.clear();
    this.sas = null;
  }

  private advanceSendRatchet(): RatchetHeader {
    const peerPub = this.peerRatchetPub!;
    peerPub.used = true;

    const newEpoch = this.sendEpoch + 1;
    const { cipherText: kemCt, sharedSecret: ssKem } = ml_kem1024.encapsulate(peerPub.kemPk);
    const ephX = x25519.keygen();
    const ssEcdh = x25519.getSharedSecret(ephX.secretKey, peerPub.x25519Pk);

    // Mint a brand-new single-use ratchet keypair for the peer to target on their next turn.
    const nextMyKeyId = this.myNextKeyId++;
    const nextMyKp = this.generateRatchetKeypair();
    this.myRatchetKeypairs.set(nextMyKeyId, nextMyKp);

    const ctxHash = computeRatchetContextHash(
      this.roomId,
      this.role,
      newEpoch,
      peerPub.keyId,
      kemCt,
      ephX.publicKey,
      nextMyKeyId,
      nextMyKp.kemPk,
      nextMyKp.x25519Pk,
    );

    const ikm = concatBytes(ssKem, ssEcdh, this.sendDirRoot!);
    const out64 = hkdfSha512(ikm, ctxHash, 'StarPQC-v1-DirRatchet', 64);
    zeroize(ssKem, ssEcdh, ephX.secretKey, ikm, this.sendDirRoot, this.sendChainKey);

    this.sendDirRoot = out64.slice(0, 32);
    this.sendChainKey = out64.slice(32, 64);
    zeroize(out64);

    this.sendEpoch = newEpoch;
    this.sendCounter = 0;
    this.lastRatchetAt = Date.now();
    this.ratchetRotations++;

    return {
      tk: peerPub.keyId,
      ct: toBase64Url(kemCt),
      ep: toBase64Url(ephX.publicKey),
      nk: nextMyKeyId,
      np: toBase64Url(nextMyKp.kemPk),
      nx: toBase64Url(nextMyKp.x25519Pk),
    };
  }

  private stageReceiveRatchet(newEpoch: number, r: RatchetHeader): StagedReceiveRatchet {
    const myKp = this.myRatchetKeypairs.get(r.tk);
    if (!myKp) {
      throw new Error(`Unknown or already-consumed ratchet keyId ${r.tk}`);
    }

    const kemCt = fromBase64Url(r.ct);
    const ephPk = fromBase64Url(r.ep);
    const peerNextKemPk = fromBase64Url(r.np);
    const peerNextX25519Pk = fromBase64Url(r.nx);

    if (
      kemCt.length !== 1568 ||
      ephPk.length !== 32 ||
      peerNextKemPk.length !== 1568 ||
      peerNextX25519Pk.length !== 32
    ) {
      throw new Error('Malformed PQ-Ratchet header key lengths');
    }

    const ssKem = ml_kem1024.decapsulate(kemCt, myKp.kemSk);
    const ssEcdh = x25519.getSharedSecret(myKp.x25519Sk, ephPk);

    const senderRole: ParticipantRole = this.role === 'admin' ? 'guest' : 'admin';
    const ctxHash = computeRatchetContextHash(
      this.roomId,
      senderRole,
      newEpoch,
      r.tk,
      kemCt,
      ephPk,
      r.nk,
      peerNextKemPk,
      peerNextX25519Pk,
    );

    const ikm = concatBytes(ssKem, ssEcdh, this.recvDirRoot!);
    const out64 = hkdfSha512(ikm, ctxHash, 'StarPQC-v1-DirRatchet', 64);
    zeroize(ssKem, ssEcdh, ikm);

    const newRecvDirRoot = out64.slice(0, 32);
    const newRecvChainKey = out64.slice(32, 64);
    zeroize(out64);

    return {
      targetKeyId: r.tk,
      newRecvDirRoot,
      newRecvChainKey,
      peerNextKeyId: r.nk,
      peerNextKemPk,
      peerNextX25519Pk,
    };
  }

  private commitReceiveRatchet(
    newEpoch: number,
    staged: StagedReceiveRatchet,
    nextChainKeyAfterFirst: Uint8Array,
    nextCounterAfterFirst: number,
  ): void {
    // Strictly single-use ratchet private key: delete and zeroize immediately after AEAD verification!
    const consumed = this.myRatchetKeypairs.get(staged.targetKeyId);
    if (consumed) {
      this.myRatchetKeypairs.delete(staged.targetKeyId);
      zeroize(consumed.kemPk, consumed.kemSk, consumed.x25519Pk, consumed.x25519Sk);
    }

    zeroize(this.recvDirRoot, staged.newRecvChainKey);
    this.recvDirRoot = staged.newRecvDirRoot;
    this.recvEpoch = newEpoch;
    this.recvChains.set(newEpoch, {
      chainKey: nextChainKeyAfterFirst,
      nextCounter: nextCounterAfterFirst,
      skipped: new Map(),
    });

    if (this.peerRatchetPub) {
      zeroize(this.peerRatchetPub.kemPk, this.peerRatchetPub.x25519Pk);
    }
    this.peerRatchetPub = {
      keyId: staged.peerNextKeyId,
      kemPk: staged.peerNextKemPk,
      x25519Pk: staged.peerNextX25519Pk,
      used: false,
    };
    this.ratchetRotations++;

    // Prune and zeroize old receive epochs beyond retention window.
    for (const oldEpoch of Array.from(this.recvChains.keys())) {
      if (oldEpoch <= newEpoch - MAX_RETAINED_EPOCHS) {
        const oldState = this.recvChains.get(oldEpoch)!;
        zeroize(oldState.chainKey);
        for (const sk of oldState.skipped.values()) zeroize(sk);
        oldState.skipped.clear();
        this.recvChains.delete(oldEpoch);
      }
    }
  }

  private generateRatchetKeypair(): RatchetKeypair {
    const kem = ml_kem1024.keygen();
    const xk = x25519.keygen();
    return {
      kemPk: kem.publicKey,
      kemSk: kem.secretKey,
      x25519Pk: xk.publicKey,
      x25519Sk: xk.secretKey,
    };
  }

  private assertActive(): void {
    if (this.destroyed) {
      throw new Error('StarPQCSession has been destroyed and zeroized');
    }
  }

  private assertEstablished(): void {
    this.assertActive();
    if (!this.established || !this.sendChainKey || !this.sendDirRoot || !this.recvDirRoot) {
      throw new Error('StarPQCSession handshake is not yet complete');
    }
  }
}

function computeHandshakeTranscriptHash(
  roomId: string,
  adminKemPk: Uint8Array,
  adminX25519Pk: Uint8Array,
  kemCt: Uint8Array,
  guestX25519Pk: Uint8Array,
  guestRatchetKemPk: Uint8Array,
  guestRatchetX25519Pk: Uint8Array,
): Uint8Array {
  const roomBytes = utf8ToBytes(roomId);
  return hashSha512(
    concatBytes(
      utf8ToBytes('StarPQC-v1-Handshake'),
      uint32BE(roomBytes.length),
      roomBytes,
      adminKemPk,
      adminX25519Pk,
      kemCt,
      guestX25519Pk,
      guestRatchetKemPk,
      guestRatchetX25519Pk,
    ),
  );
}

function deriveHandshakeKeys(
  ssKem: Uint8Array,
  ssEcdh: Uint8Array,
  psk: Uint8Array,
  transcriptHash: Uint8Array,
) {
  // Hybrid combiner: breaks only if ML-KEM-1024 AND X25519 AND out-of-band PSK are all broken simultaneously.
  const ikm = concatBytes(ssKem, ssEcdh, psk);
  const masterRoot = hkdfSha512(ikm, transcriptHash, 'StarPQC-v1-MasterRoot', 32);
  zeroize(ikm);

  const adminDirRoot = hkdfSha512(masterRoot, transcriptHash, 'StarPQC-v1-DirRoot-Admin', 32);
  const guestDirRoot = hkdfSha512(masterRoot, transcriptHash, 'StarPQC-v1-DirRoot-Guest', 32);
  const adminChain0 = hkdfSha512(masterRoot, transcriptHash, 'StarPQC-v1-Chain0-Admin', 32);
  const guestChain0 = hkdfSha512(masterRoot, transcriptHash, 'StarPQC-v1-Chain0-Guest', 32);
  const sasBytes = hkdfSha512(masterRoot, transcriptHash, 'StarPQC-v1-SAS', 32);
  const keyConfirmA = hkdfSha512(masterRoot, transcriptHash, 'StarPQC-v1-Confirm-Admin', 32);
  const keyConfirmG = hkdfSha512(masterRoot, transcriptHash, 'StarPQC-v1-Confirm-Guest', 32);
  const ackMacKey = hkdfSha512(masterRoot, transcriptHash, 'StarPQC-v1-AckMacKey', 32);
  zeroize(masterRoot);

  return {
    adminDirRoot,
    guestDirRoot,
    adminChain0,
    guestChain0,
    sasBytes,
    keyConfirmA,
    keyConfirmG,
    ackMacKey,
  };
}

function computeAdminRatchetMac(
  ackMacKey: Uint8Array,
  transcriptHash: Uint8Array,
  keyId: number,
  kemPk: Uint8Array,
  x25519Pk: Uint8Array,
): Uint8Array {
  return hmacSha512(
    ackMacKey,
    concatBytes(
      utf8ToBytes('StarPQC-v1-AdminRatchetPub'),
      transcriptHash,
      uint32BE(keyId),
      kemPk,
      x25519Pk,
    ),
  );
}

function computeRatchetContextHash(
  roomId: string,
  senderRole: ParticipantRole,
  newEpoch: number,
  targetKeyId: number,
  kemCt: Uint8Array,
  ephX25519Pk: Uint8Array,
  nextSenderKeyId: number,
  nextSenderKemPk: Uint8Array,
  nextSenderX25519Pk: Uint8Array,
): Uint8Array {
  const roomBytes = utf8ToBytes(roomId);
  const roleBytes = utf8ToBytes(senderRole);
  return hashSha512(
    concatBytes(
      utf8ToBytes('StarPQC-v1-RatchetCtx'),
      uint32BE(roomBytes.length),
      roomBytes,
      uint32BE(roleBytes.length),
      roleBytes,
      uint32BE(newEpoch),
      uint32BE(targetKeyId),
      kemCt,
      ephX25519Pk,
      uint32BE(nextSenderKeyId),
      nextSenderKemPk,
      nextSenderX25519Pk,
    ),
  );
}

function deriveMessageAndNextChain(
  chainKey: Uint8Array,
  epoch: number,
  counter: number,
): { msgKey: Uint8Array; nextChainKey: Uint8Array } {
  const salt = concatBytes(uint32BE(epoch), uint32BE(counter));
  const out64 = hkdfSha512(chainKey, salt, 'StarPQC-v1-SymStep', 64);
  const msgKey = out64.slice(0, 32);
  const nextChainKey = out64.slice(32, 64);
  zeroize(out64);
  return { msgKey, nextChainKey };
}

function encodeEnvelopeAAD(
  v: number,
  k: 'j' | 'b',
  e: number,
  c: number,
  nonceB64: string,
  r?: RatchetHeader,
): Uint8Array {
  const parts: Uint8Array[] = [
    utf8ToBytes('StarPQC-v1-AAD'),
    uint32BE(v),
    utf8ToBytes(k),
    uint32BE(e),
    uint32BE(c),
    utf8ToBytes(nonceB64),
  ];
  if (r) {
    parts.push(
      utf8ToBytes('|R|'),
      uint32BE(r.tk),
      utf8ToBytes(r.ct),
      utf8ToBytes(r.ep),
      uint32BE(r.nk),
      utf8ToBytes(r.np),
      utf8ToBytes(r.nx),
    );
  }
  return concatBytes(...parts);
}

function buildSAS(sasBytes: Uint8Array): SASFingerprint {
  const emojis: [string, string, string, string] = [
    SAS_EMOJIS[sasBytes[0] & 63],
    SAS_EMOJIS[sasBytes[1] & 63],
    SAS_EMOJIS[sasBytes[2] & 63],
    SAS_EMOJIS[sasBytes[3] & 63],
  ];
  const hexRaw = toHex(sasBytes.subarray(4, 8)).toUpperCase();
  const hexCode = `${hexRaw.slice(0, 4)}-${hexRaw.slice(4, 8)}`;
  return { emojis, hexCode };
}

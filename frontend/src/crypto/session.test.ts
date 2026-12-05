import { describe, expect, it } from 'vitest';
import { type HybridKEM, MLKEM1024_X25519_KEM } from './hybridKem';
import {
  decodeBinaryChunkPayload,
  encodeBinaryChunkPayload,
  FileReassembler,
  MAX_RAW_DATA_PER_CHUNK,
} from './media';
import {
  FILE_CHUNK_PADDED_SIZE,
  fromBase64Url,
  hashSha256,
  padFileChunk,
  padToBucket,
  randomBytes,
  toBase64Url,
  toHex,
  unpadFileChunk,
  unpadFromBucket,
  utf8ToBytes,
} from './primitives';
import { AUTO_RATCHET_MSG_INTERVAL, StarPQCSession } from './session';

function establishPair(roomId = 'room-test-001') {
  const adminInit = StarPQCSession.createAsAdmin();
  adminInit.session.bindRoom(roomId);

  const guestInit = StarPQCSession.joinAsGuest(
    roomId,
    adminInit.pskB64,
    adminInit.adminKemPkB64,
    adminInit.adminX25519PkB64,
  );

  const ack = adminInit.session.completeAsAdmin(guestInit.handshakeInit);
  guestInit.session.finalizeAsGuest(ack);

  return { admin: adminInit.session, guest: guestInit.session };
}

describe('StarPQC-v1 Hybrid Post-Quantum Protocol', () => {
  it('completes ML-KEM-1024 + X25519 + PSK handshake with identical SAS fingerprint', () => {
    const { admin, guest } = establishPair();
    const adminStats = admin.getStats();
    const guestStats = guest.getStats();

    expect(adminStats.established).toBe(true);
    expect(guestStats.established).toBe(true);
    expect(adminStats.kemId).toBe(MLKEM1024_X25519_KEM.id);
    expect(guestStats.kemId).toBe(MLKEM1024_X25519_KEM.id);
    expect(adminStats.sas).not.toBeNull();
    expect(adminStats.sas).toEqual(guestStats.sas);
    expect(adminStats.sas!.emojis).toHaveLength(4);
    expect(adminStats.sas!.hexCode).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);

    admin.destroy();
    guest.destroy();
  });

  it('rejects wrong invite PSK during key confirmation', () => {
    const adminInit = StarPQCSession.createAsAdmin();
    adminInit.session.bindRoom('room-psk-mismatch');
    const wrongPsk = toBase64Url(randomBytes(32));

    const guestInit = StarPQCSession.joinAsGuest(
      'room-psk-mismatch',
      wrongPsk,
      adminInit.adminKemPkB64,
      adminInit.adminX25519PkB64,
    );

    expect(() => adminInit.session.completeAsAdmin(guestInit.handshakeInit)).toThrow(/confirmation failed/i);
    expect(adminInit.session.getStats().destroyed).toBe(true);
    guestInit.session.destroy();
  });

  it('pads short and medium messages to identical ciphertext lengths', () => {
    const { admin, guest } = establishPair('room-padding');
    const shortMsg = admin.encryptJson({ type: 'text', text: 'hi' });
    const mediumMsg = admin.encryptJson({
      type: 'text',
      text: '这是一条更长一点的中文测试消息，用来验证填充桶是否把明文长度彻底隐藏掉！',
    });

    const ct1 = fromBase64Url(shortMsg.envelope.d);
    const ct2 = fromBase64Url(mediumMsg.envelope.d);
    expect(ct1.length).toBe(1024 + 16);
    expect(ct2.length).toBe(1024 + 16);

    const dec1 = guest.decryptJson<{ text: string }>(guest.decryptEnvelope(shortMsg.envelope));
    const dec2 = guest.decryptJson<{ text: string }>(guest.decryptEnvelope(mediumMsg.envelope));
    expect(dec1.text).toBe('hi');
    expect(dec2.text).toContain('填充桶');

    admin.destroy();
    guest.destroy();
  });

  it('handles simultaneous bidirectional sends and multiple PQ-Ratchet rotations cleanly', () => {
    const { admin, guest } = establishPair('room-ratchet');

    // Both parties send simultaneously BEFORE decrypting each other's messages!
    const fromAdminEpoch0 = [];
    const fromGuestEpoch0 = [];
    for (let i = 0; i < 6; i++) {
      fromAdminEpoch0.push(admin.encryptJson({ seq: i, from: 'admin' }).envelope);
      fromGuestEpoch0.push(guest.encryptJson({ seq: i, from: 'guest' }).envelope);
    }

    // Both also force an asymmetric ML-KEM-1024 + X25519 PQ-Ratchet simultaneously!
    const adminRot1 = admin.encryptJson({ seq: 'rot1', from: 'admin' }, true);
    const guestRot1 = guest.encryptJson({ seq: 'rot1', from: 'guest' }, true);
    expect(adminRot1.rotated).toBe(true);
    expect(guestRot1.rotated).toBe(true);
    expect(adminRot1.envelope.e).toBe(1);
    expect(guestRot1.envelope.e).toBe(1);
    expect(adminRot1.envelope.r).toBeDefined();
    expect(guestRot1.envelope.r).toBeDefined();

    // Deliver slightly out-of-order within epoch 0!
    for (const idx of [2, 0, 5, 1, 4, 3]) {
      const dA = guest.decryptJson<{ seq: number }>(guest.decryptEnvelope(fromAdminEpoch0[idx]));
      expect(dA.seq).toBe(idx);
      const dG = admin.decryptJson<{ seq: number }>(admin.decryptEnvelope(fromGuestEpoch0[idx]));
      expect(dG.seq).toBe(idx);
    }

    // Decrypt simultaneous epoch-1 PQ-Ratchet messages.
    const dAdminRot = guest.decryptEnvelope(adminRot1.envelope);
    const dGuestRot = admin.decryptEnvelope(guestRot1.envelope);
    expect(dAdminRot.ratchetRotated).toBe(true);
    expect(dGuestRot.ratchetRotated).toBe(true);

    // Trigger automatic PQ-Ratchet over > AUTO_RATCHET_MSG_INTERVAL turns.
    for (let i = 0; i < AUTO_RATCHET_MSG_INTERVAL + 5; i++) {
      const a = admin.encryptJson({ i });
      const da = guest.decryptEnvelope(a.envelope);
      expect(guest.decryptJson<{ i: number }>(da).i).toBe(i);

      const g = guest.encryptJson({ i });
      const dg = admin.decryptEnvelope(g.envelope);
      expect(admin.decryptJson<{ i: number }>(dg).i).toBe(i);
    }

    expect(admin.getStats().sendEpoch).toBeGreaterThanOrEqual(2);
    expect(guest.getStats().sendEpoch).toBeGreaterThanOrEqual(2);

    admin.destroy();
    guest.destroy();
  });

  it('rejects tampered ciphertexts, tampered AAD headers, and replayed messages', () => {
    const { admin, guest } = establishPair('room-tamper');
    const { envelope } = admin.encryptJson({ secret: 'top-secret' });

    // Tamper header counter (covered by AAD).
    expect(() => guest.decryptEnvelope({ ...envelope, c: envelope.c + 1 })).toThrow();

    // Tamper ciphertext byte.
    const ctBytes = fromBase64Url(envelope.d);
    ctBytes[0] ^= 0xff;
    expect(() => guest.decryptEnvelope({ ...envelope, d: toBase64Url(ctBytes) })).toThrow();

    // Legitimate decrypt succeeds once.
    const ok = guest.decryptJson<{ secret: string }>(guest.decryptEnvelope(envelope));
    expect(ok.secret).toBe('top-secret');

    // Replaying exact same message must fail because message key was already consumed and zeroized.
    expect(() => guest.decryptEnvelope(envelope)).toThrow();

    admin.destroy();
    guest.destroy();
  });

  it('encrypts multi-chunk binary files with exact uniform 256 KiB chunks and verifies SHA-256', async () => {
    const { admin, guest } = establishPair('room-file');
    const fileData = randomBytes(MAX_RAW_DATA_PER_CHUNK * 2 + 137);
    const expectedSha = toHex(hashSha256(fileData));
    const totalChunks = Math.ceil(fileData.length / MAX_RAW_DATA_PER_CHUNK);
    expect(totalChunks).toBe(3);

    const reassembler = new FileReassembler('file-1', totalChunks, expectedSha, 'application/octet-stream');

    for (let idx = 0; idx < totalChunks; idx++) {
      const slice = fileData.subarray(idx * MAX_RAW_DATA_PER_CHUNK, (idx + 1) * MAX_RAW_DATA_PER_CHUNK);
      const binPayload = encodeBinaryChunkPayload({ fid: 'file-1', idx, tot: totalChunks }, slice);
      const { envelope } = admin.encryptBinaryChunk(binPayload);

      // Every single chunk including the 137-byte tail must encrypt to exact 256 KiB + 16 B tag!
      expect(fromBase64Url(envelope.d).length).toBe(FILE_CHUNK_PADDED_SIZE + 16);

      const dec = guest.decryptEnvelope(envelope);
      expect(dec.kind).toBe('b');
      const decoded = decodeBinaryChunkPayload(dec.payload);
      expect(decoded.meta.idx).toBe(idx);
      reassembler.addChunk(decoded.meta.idx, decoded.data);
    }

    const { blob, sha256Verified } = reassembler.finalizeToBlob();
    expect(sha256Verified).toBe(true);
    const outBytes = new Uint8Array(await blob.arrayBuffer());
    expect(toHex(hashSha256(outBytes))).toBe(expectedSha);

    admin.destroy();
    guest.destroy();
  });

  it('round-trips bucket padding and fixed chunk padding primitives cleanly', () => {
    const raw = utf8ToBytes('hello world');
    const padded = padToBucket(raw);
    expect(padded.length).toBe(1024);
    expect(unpadFromBucket(padded)).toEqual(raw);

    const chunk = randomBytes(99);
    const pChunk = padFileChunk(chunk);
    expect(pChunk.length).toBe(FILE_CHUNK_PADDED_SIZE);
    expect(unpadFileChunk(pChunk)).toEqual(chunk);
  });

  it('works cleanly with a pluggable custom HybridKEM and rejects mismatched kemId', () => {
    // Minimal deterministic toy KEM proving StarPQCSession has zero hard-coded algorithm coupling.
    const customKem: HybridKEM = {
      id: 'MockKEM-Test-v1',
      publicKeySize: 48,
      secretKeySize: 48,
      ciphertextSize: 48,
      sharedSecretSize: 32,
      keygen() {
        const key = randomBytes(48);
        return { publicKey: key.slice(), secretKey: key };
      },
      encapsulate(peerPk) {
        const nonce = randomBytes(48);
        const ss = hashSha256(new Uint8Array([...peerPk, ...nonce]));
        return { ciphertext: nonce, sharedSecret: ss };
      },
      decapsulate(ct, sk) {
        return hashSha256(new Uint8Array([...sk, ...ct]));
      },
    };

    const adminInit = StarPQCSession.createAsAdminWithKEM(customKem);
    adminInit.session.bindRoom('room-pluggable-kem');

    const guestInit = StarPQCSession.joinAsGuestWithKEM(
      'room-pluggable-kem',
      adminInit.pskB64,
      adminInit.adminPkB64,
      customKem,
    );

    // Mismatched kemId must be rejected before decapsulation.
    expect(() =>
      adminInit.session.completeAsAdmin({ ...guestInit.handshakeInit, kemId: 'WrongKEM' }),
    ).toThrow(/mismatched HybridKEM/i);

    const ack = adminInit.session.completeAsAdmin(guestInit.handshakeInit);
    guestInit.session.finalizeAsGuest(ack);

    expect(adminInit.session.getStats().kemId).toBe('MockKEM-Test-v1');
    expect(adminInit.session.getStats().sas).toEqual(guestInit.session.getStats().sas);

    const rot = adminInit.session.encryptJson({ text: 'custom-kem-ratchet' }, true);
    expect(rot.rotated).toBe(true);
    const dec = guestInit.session.decryptEnvelope(rot.envelope);
    expect(dec.ratchetRotated).toBe(true);
    expect(guestInit.session.decryptJson<{ text: string }>(dec).text).toBe('custom-kem-ratchet');

    adminInit.session.destroy();
    guestInit.session.destroy();
  });

  it('leaves ratchet state intact when an incoming ratchet ciphertext is tampered', () => {
    const { admin, guest } = establishPair('room-ratchet-tamper');
    const rot = admin.encryptJson({ msg: 'epoch-1-authentic' }, true);
    expect(rot.rotated).toBe(true);
    expect(rot.envelope.r).toBeDefined();

    // Tamper 1 byte inside the HybridKEM ratchet ciphertext.
    const badCt = fromBase64Url(rot.envelope.r!.ct);
    badCt[10] ^= 0xff;
    const tamperedEnv = {
      ...rot.envelope,
      r: { ...rot.envelope.r!, ct: toBase64Url(badCt) },
    };

    expect(() => guest.decryptEnvelope(tamperedEnv)).toThrow();

    // Receiver's single-use ratchet key must still be intact and accept the authentic frame.
    const dec = guest.decryptEnvelope(rot.envelope);
    expect(dec.ratchetRotated).toBe(true);
    expect(guest.decryptJson<{ msg: string }>(dec).msg).toBe('epoch-1-authentic');

    admin.destroy();
    guest.destroy();
  });
});

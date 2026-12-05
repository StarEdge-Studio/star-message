import { x25519 } from '@noble/curves/ed25519.js';
import { sha3_256 } from '@noble/hashes/sha3.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { concatBytes, utf8ToBytes, zeroize } from './primitives';

export interface HybridKeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export interface HybridEncapResult {
  ciphertext: Uint8Array;
  sharedSecret: Uint8Array;
}

/**
 * Abstract black-box Hybrid PQ/T Key Encapsulation Mechanism interface
 * following the layered architecture of draft-irtf-cfrg-hybrid-kems.
 *
 * Outer protocol state machines (initial handshake and PQ-Double-Ratchet)
 * depend solely on this interface so underlying KEM suites can be upgraded
 * or swapped cleanly without touching session/ratchet logic.
 */
export interface HybridKEM {
  readonly id: string;
  readonly publicKeySize: number;
  readonly secretKeySize: number;
  readonly ciphertextSize: number;
  readonly sharedSecretSize: number;

  keygen(): HybridKeyPair;
  encapsulate(peerPublicKey: Uint8Array): HybridEncapResult;
  decapsulate(ciphertext: Uint8Array, secretKey: Uint8Array): Uint8Array;
}

export const MLKEM1024_PK_SIZE = 1568;
export const MLKEM1024_SK_SIZE = 3168;
export const MLKEM1024_CT_SIZE = 1568;
export const X25519_KEY_SIZE = 32;

const HYBRID_PK_SIZE = MLKEM1024_PK_SIZE + X25519_KEY_SIZE; // 1600 bytes
const HYBRID_CT_SIZE = MLKEM1024_CT_SIZE + X25519_KEY_SIZE; // 1600 bytes
// Secret key embeds (sk_PQ || sk_T || pk_PQ || pk_T) so decapsulate() is self-contained
// and can explicitly bind the recipient's target public keys into the combiner.
const HYBRID_SK_SIZE = MLKEM1024_SK_SIZE + X25519_KEY_SIZE + HYBRID_PK_SIZE; // 4800 bytes
const HYBRID_SS_SIZE = 32;

const COMBINER_LABEL = utf8ToBytes('StarPQC-HybridKEM-MLKEM1024-X25519-v1');

/**
 * CFRG draft-irtf-cfrg-hybrid-kems style hybrid combiner using SHA3-256:
 *   ss = SHA3-256(ss_PQ || ss_T || ct_PQ || ct_T || pk_PQ || pk_T || label)
 *
 * All variable fields prior to `label` have compile-time fixed lengths
 * (32 + 32 + 1568 + 32 + 1568 + 32), making concatenation injective and unambiguous.
 * Explicitly binding both ciphertexts and both recipient public keys yields strong
 * IND-CCA and key/ciphertext binding (MAL-BIND) independent of outer protocol context.
 */
function combineHybridSecrets(
  ssPQ: Uint8Array,
  ssT: Uint8Array,
  ctPQ: Uint8Array,
  ctT: Uint8Array,
  pkPQ: Uint8Array,
  pkT: Uint8Array,
): Uint8Array {
  const input = concatBytes(ssPQ, ssT, ctPQ, ctT, pkPQ, pkT, COMBINER_LABEL);
  try {
    return sha3_256(input);
  } finally {
    zeroize(input);
  }
}

/**
 * Default Star Message Hybrid PQ/T KEM:
 * ML-KEM-1024 (FIPS 203, NIST Level 5) + X25519 (RFC 7748) with SHA3-256 CFRG-style combiner.
 */
export const MLKEM1024_X25519_KEM: HybridKEM = {
  id: 'MLKEM1024-X25519',
  publicKeySize: HYBRID_PK_SIZE,
  secretKeySize: HYBRID_SK_SIZE,
  ciphertextSize: HYBRID_CT_SIZE,
  sharedSecretSize: HYBRID_SS_SIZE,

  keygen(): HybridKeyPair {
    const kem = ml_kem1024.keygen();
    const xk = x25519.keygen();
    try {
      const publicKey = concatBytes(kem.publicKey, xk.publicKey);
      const secretKey = concatBytes(kem.secretKey, xk.secretKey, kem.publicKey, xk.publicKey);
      return { publicKey, secretKey };
    } finally {
      zeroize(kem.secretKey, xk.secretKey);
    }
  },

  encapsulate(peerPublicKey: Uint8Array): HybridEncapResult {
    if (peerPublicKey.length !== HYBRID_PK_SIZE) {
      throw new Error(`Invalid ${this.id} public key length: ${peerPublicKey.length}`);
    }
    const pkPQ = peerPublicKey.subarray(0, MLKEM1024_PK_SIZE);
    const pkT = peerPublicKey.subarray(MLKEM1024_PK_SIZE, HYBRID_PK_SIZE);

    const { cipherText: ctPQ, sharedSecret: ssPQ } = ml_kem1024.encapsulate(pkPQ);
    const ephT = x25519.keygen();
    let ssT: Uint8Array | null = null;
    try {
      ssT = x25519.getSharedSecret(ephT.secretKey, pkT);
      const sharedSecret = combineHybridSecrets(ssPQ, ssT, ctPQ, ephT.publicKey, pkPQ, pkT);
      const ciphertext = concatBytes(ctPQ, ephT.publicKey);
      return { ciphertext, sharedSecret };
    } finally {
      zeroize(ssPQ, ssT, ephT.secretKey);
    }
  },

  decapsulate(ciphertext: Uint8Array, secretKey: Uint8Array): Uint8Array {
    if (ciphertext.length !== HYBRID_CT_SIZE) {
      throw new Error(`Invalid ${this.id} ciphertext length: ${ciphertext.length}`);
    }
    if (secretKey.length !== HYBRID_SK_SIZE) {
      throw new Error(`Invalid ${this.id} secret key length: ${secretKey.length}`);
    }

    const ctPQ = ciphertext.subarray(0, MLKEM1024_CT_SIZE);
    const ctT = ciphertext.subarray(MLKEM1024_CT_SIZE, HYBRID_CT_SIZE);

    const skPQ = secretKey.subarray(0, MLKEM1024_SK_SIZE);
    const skT = secretKey.subarray(MLKEM1024_SK_SIZE, MLKEM1024_SK_SIZE + X25519_KEY_SIZE);
    const pkPQ = secretKey.subarray(
      MLKEM1024_SK_SIZE + X25519_KEY_SIZE,
      MLKEM1024_SK_SIZE + X25519_KEY_SIZE + MLKEM1024_PK_SIZE,
    );
    const pkT = secretKey.subarray(
      MLKEM1024_SK_SIZE + X25519_KEY_SIZE + MLKEM1024_PK_SIZE,
      HYBRID_SK_SIZE,
    );

    const ssPQ = ml_kem1024.decapsulate(ctPQ, skPQ);
    let ssT: Uint8Array | null = null;
    try {
      ssT = x25519.getSharedSecret(skT, ctT);
      return combineHybridSecrets(ssPQ, ssT, ctPQ, ctT, pkPQ, pkT);
    } finally {
      zeroize(ssPQ, ssT);
    }
  },
};

/**
 * Splits a default MLKEM1024-X25519 public key (1600 B) into the two wire fields
 * expected by the Go relay REST endpoints (`adminKemPk` 1568 B + `adminX25519Pk` 32 B).
 */
export function splitDefaultHybridPublicKey(publicKey: Uint8Array): {
  kemPk: Uint8Array;
  x25519Pk: Uint8Array;
} {
  if (publicKey.length !== HYBRID_PK_SIZE) {
    throw new Error(`Invalid default hybrid public key length: ${publicKey.length}`);
  }
  return {
    kemPk: publicKey.slice(0, MLKEM1024_PK_SIZE),
    x25519Pk: publicKey.slice(MLKEM1024_PK_SIZE, HYBRID_PK_SIZE),
  };
}

/**
 * Reassembles the two Go relay REST fields (`adminKemPk` 1568 B + `adminX25519Pk` 32 B)
 * into a unified MLKEM1024-X25519 public key (1600 B).
 */
export function joinDefaultHybridPublicKey(kemPk: Uint8Array, x25519Pk: Uint8Array): Uint8Array {
  if (kemPk.length !== MLKEM1024_PK_SIZE || x25519Pk.length !== X25519_KEY_SIZE) {
    throw new Error('Invalid Admin ML-KEM-1024 or X25519 public key length');
  }
  return concatBytes(kemPk, x25519Pk);
}

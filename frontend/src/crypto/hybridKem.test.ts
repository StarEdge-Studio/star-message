import { describe, expect, it } from 'vitest';
import {
  joinDefaultHybridPublicKey,
  MLKEM1024_CT_SIZE,
  MLKEM1024_PK_SIZE,
  MLKEM1024_SK_SIZE,
  MLKEM1024_X25519_KEM,
  splitDefaultHybridPublicKey,
  X25519_KEY_SIZE,
} from './hybridKem';
import { constantTimeEqual, randomBytes } from './primitives';

describe('MLKEM1024-X25519 HybridKEM (CFRG-style SHA3-256 Combiner)', () => {
  it('round-trips keygen, encapsulate, and decapsulate with exact sizes', () => {
    const kp = MLKEM1024_X25519_KEM.keygen();
    expect(kp.publicKey.length).toBe(MLKEM1024_X25519_KEM.publicKeySize);
    expect(kp.secretKey.length).toBe(MLKEM1024_X25519_KEM.secretKeySize);

    const enc = MLKEM1024_X25519_KEM.encapsulate(kp.publicKey);
    expect(enc.ciphertext.length).toBe(MLKEM1024_X25519_KEM.ciphertextSize);
    expect(enc.sharedSecret.length).toBe(MLKEM1024_X25519_KEM.sharedSecretSize);

    const decSs = MLKEM1024_X25519_KEM.decapsulate(enc.ciphertext, kp.secretKey);
    expect(decSs).toEqual(enc.sharedSecret);
  });

  it('binds both PQ and classical ciphertexts into the shared secret (IND-CCA / C2PRI)', () => {
    const kp = MLKEM1024_X25519_KEM.keygen();
    const enc = MLKEM1024_X25519_KEM.encapsulate(kp.publicKey);

    // Flip 1 bit in ML-KEM-1024 ciphertext portion.
    const badPqCt = enc.ciphertext.slice();
    badPqCt[0] ^= 0x01;
    const decBadPq = MLKEM1024_X25519_KEM.decapsulate(badPqCt, kp.secretKey);
    expect(constantTimeEqual(decBadPq, enc.sharedSecret)).toBe(false);

    // Flip 1 bit in X25519 ephemeral ciphertext portion.
    const badClassicCt = enc.ciphertext.slice();
    badClassicCt[MLKEM1024_CT_SIZE] ^= 0x01;
    const decBadClassic = MLKEM1024_X25519_KEM.decapsulate(badClassicCt, kp.secretKey);
    expect(constantTimeEqual(decBadClassic, enc.sharedSecret)).toBe(false);
  });

  it('explicitly binds recipient target public keys (pk_PQ and pk_T) inside the combiner', () => {
    const kp = MLKEM1024_X25519_KEM.keygen();
    const enc = MLKEM1024_X25519_KEM.encapsulate(kp.publicKey);

    // Mutate only the embedded pk_PQ copy inside secretKey (leaving sk_PQ & sk_T untouched).
    const mutatedSkPqPk = kp.secretKey.slice();
    const pkPqOffset = MLKEM1024_SK_SIZE + X25519_KEY_SIZE;
    mutatedSkPqPk[pkPqOffset] ^= 0x80;
    const ssWithMutatedPqPk = MLKEM1024_X25519_KEM.decapsulate(enc.ciphertext, mutatedSkPqPk);
    expect(constantTimeEqual(ssWithMutatedPqPk, enc.sharedSecret)).toBe(false);

    // Mutate only the embedded pk_T copy inside secretKey (leaving sk_PQ & sk_T untouched).
    const mutatedSkClassicPk = kp.secretKey.slice();
    const pkTOffset = MLKEM1024_SK_SIZE + X25519_KEY_SIZE + MLKEM1024_PK_SIZE;
    mutatedSkClassicPk[pkTOffset] ^= 0x80;
    const ssWithMutatedClassicPk = MLKEM1024_X25519_KEM.decapsulate(enc.ciphertext, mutatedSkClassicPk);
    expect(constantTimeEqual(ssWithMutatedClassicPk, enc.sharedSecret)).toBe(false);
  });

  it('rejects low-order all-zero X25519 public keys and ciphertexts (RFC 7748 contributory check)', () => {
    const kp = MLKEM1024_X25519_KEM.keygen();
    const enc = MLKEM1024_X25519_KEM.encapsulate(kp.publicKey);

    const zeroClassicPk = kp.publicKey.slice();
    zeroClassicPk.fill(0, MLKEM1024_PK_SIZE, MLKEM1024_PK_SIZE + X25519_KEY_SIZE);
    expect(() => MLKEM1024_X25519_KEM.encapsulate(zeroClassicPk)).toThrow();

    const zeroClassicCt = enc.ciphertext.slice();
    zeroClassicCt.fill(0, MLKEM1024_CT_SIZE, MLKEM1024_CT_SIZE + X25519_KEY_SIZE);
    expect(() => MLKEM1024_X25519_KEM.decapsulate(zeroClassicCt, kp.secretKey)).toThrow();
  });

  it('rejects malformed key or ciphertext lengths and round-trips REST split/join helpers', () => {
    const kp = MLKEM1024_X25519_KEM.keygen();
    const { kemPk, x25519Pk } = splitDefaultHybridPublicKey(kp.publicKey);
    expect(kemPk.length).toBe(MLKEM1024_PK_SIZE);
    expect(x25519Pk.length).toBe(X25519_KEY_SIZE);
    expect(joinDefaultHybridPublicKey(kemPk, x25519Pk)).toEqual(kp.publicKey);

    expect(() => MLKEM1024_X25519_KEM.encapsulate(randomBytes(32))).toThrow(/public key length/i);
    expect(() => MLKEM1024_X25519_KEM.decapsulate(randomBytes(32), kp.secretKey)).toThrow(/ciphertext length/i);
    expect(() => MLKEM1024_X25519_KEM.decapsulate(randomBytes(MLKEM1024_X25519_KEM.ciphertextSize), randomBytes(64))).toThrow(/secret key length/i);
  });
});

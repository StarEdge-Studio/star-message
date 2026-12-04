import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';

export const MESSAGE_BUCKETS = [1024, 4096, 16384, 65536] as const;
export const FILE_CHUNK_PADDED_SIZE = 262144; // Exact 256 KiB uniform wire plaintext size
export const FILE_CHUNK_MAX_PAYLOAD = FILE_CHUNK_PADDED_SIZE - 4;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function utf8ToBytes(str: string): Uint8Array {
  return textEncoder.encode(str);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('Secure CSPRNG (crypto.getRandomValues) is unavailable');
  }
  // WebCrypto caps getRandomValues to 65536 bytes per call.
  const MAX_CHUNK = 65536;
  for (let offset = 0; offset < length; offset += MAX_CHUNK) {
    const end = Math.min(offset + MAX_CHUNK, length);
    cryptoObj.getRandomValues(out.subarray(offset, end));
  }
  return out;
}

export function zeroize(...buffers: Array<Uint8Array | null | undefined>): void {
  for (const buf of buffers) {
    if (buf && buf.length > 0) {
      buf.fill(0);
    }
  }
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

export function uint32BE(n: number): Uint8Array {
  const out = new Uint8Array(4);
  const view = new DataView(out.buffer);
  view.setUint32(0, n >>> 0, false);
  return out;
}

export function readUint32BE(buf: Uint8Array, offset = 0): number {
  const view = new DataView(buf.buffer, buf.byteOffset + offset, 4);
  return view.getUint32(0, false);
}

export function toBase64Url(bytes: Uint8Array): string {
  // Process in chunks to avoid call-stack overflow on 256 KiB chunks.
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(str: string): Uint8Array {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hkdfSha512(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string | Uint8Array,
  length = 32,
): Uint8Array {
  const infoBytes = typeof info === 'string' ? utf8ToBytes(info) : info;
  return hkdf(sha512, ikm, salt, infoBytes, length);
}

export function hmacSha512(key: Uint8Array, msg: Uint8Array): Uint8Array {
  return hmac(sha512, key, msg);
}

export function hashSha512(data: Uint8Array): Uint8Array {
  return sha512(data);
}

export function hashSha256(data: Uint8Array): Uint8Array {
  return sha256(data);
}

export function aeadEncrypt(
  key32: Uint8Array,
  nonce24: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Uint8Array {
  return xchacha20poly1305(key32, nonce24, aad).encrypt(plaintext);
}

export function aeadDecrypt(
  key32: Uint8Array,
  nonce24: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array,
): Uint8Array {
  return xchacha20poly1305(key32, nonce24, aad).decrypt(ciphertext);
}

/**
 * Pads variable-length JSON payloads to uniform power-of-4 buckets (1 KiB / 4 KiB / 16 KiB / 64 KiB)
 * using random padding bytes to hide exact message lengths against passive traffic analysis.
 */
export function padToBucket(payload: Uint8Array): Uint8Array {
  const needed = payload.length + 4;
  let targetSize = 0;
  for (const b of MESSAGE_BUCKETS) {
    if (needed <= b) {
      targetSize = b;
      break;
    }
  }
  if (targetSize === 0) {
    const step = 65536;
    targetSize = Math.ceil(needed / step) * step;
  }

  const out = new Uint8Array(targetSize);
  out.set(uint32BE(payload.length), 0);
  out.set(payload, 4);
  const padLen = targetSize - needed;
  if (padLen > 0) {
    out.set(randomBytes(padLen), needed);
  }
  return out;
}

export function unpadFromBucket(padded: Uint8Array): Uint8Array {
  if (padded.length < 4) {
    throw new Error('Malformed padded payload: too short');
  }
  const len = readUint32BE(padded, 0);
  if (len > padded.length - 4) {
    throw new Error('Malformed padded payload: invalid length prefix');
  }
  return padded.slice(4, 4 + len);
}

/**
 * Pads every binary file chunk to an exact 256 KiB plaintext block so all file chunks
 * (including the tail chunk) have identical ciphertext lengths on the wire.
 */
export function padFileChunk(payload: Uint8Array): Uint8Array {
  if (payload.length > FILE_CHUNK_MAX_PAYLOAD) {
    throw new Error(`File chunk payload ${payload.length} exceeds ${FILE_CHUNK_MAX_PAYLOAD}`);
  }
  const out = new Uint8Array(FILE_CHUNK_PADDED_SIZE);
  out.set(uint32BE(payload.length), 0);
  out.set(payload, 4);
  const padStart = 4 + payload.length;
  if (padStart < FILE_CHUNK_PADDED_SIZE) {
    out.set(randomBytes(FILE_CHUNK_PADDED_SIZE - padStart), padStart);
  }
  return out;
}

export function unpadFileChunk(padded: Uint8Array): Uint8Array {
  if (padded.length !== FILE_CHUNK_PADDED_SIZE) {
    throw new Error('Malformed binary chunk: unexpected bucket size');
  }
  const len = readUint32BE(padded, 0);
  if (len > FILE_CHUNK_MAX_PAYLOAD) {
    throw new Error('Malformed binary chunk: invalid length prefix');
  }
  return padded.slice(4, 4 + len);
}

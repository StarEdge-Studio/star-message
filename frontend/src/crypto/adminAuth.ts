import {
  fromBase64Url,
  hashSha256,
  hmacSha512,
  randomBytes,
  toBase64Url,
  toHex,
  utf8ToBytes,
  zeroize,
} from './primitives';

const ADMIN_REQ_DOMAIN = 'starmessage-admin-req-v1';
const WS_AUTH_DOMAIN = 'starmessage-ws-v1';

/**
 * Signs an Admin HTTP API request with a fresh anti-replay nonce and HMAC-SHA-512
 * so the admin secret never traverses the network in plaintext or as a replayable token.
 */
export function signAdminRequest(
  adminSecret: string,
  method: string,
  path: string,
  bodyStr: string,
  clockOffsetMs = 0,
): Record<string, string> {
  const tsMillis = String(Math.round(Date.now() + clockOffsetMs));
  const nonceRaw = randomBytes(18);
  const nonce = toBase64Url(nonceRaw);
  zeroize(nonceRaw);

  const bodyBytes = utf8ToBytes(bodyStr);
  const bodyHex = toHex(hashSha256(bodyBytes));
  const payload = `${ADMIN_REQ_DOMAIN}:${method.toUpperCase()}:${path}:${tsMillis}:${nonce}:${bodyHex}`;

  const keyBytes = utf8ToBytes(adminSecret);
  const sigBytes = hmacSha512(keyBytes, utf8ToBytes(payload));
  const sig = toBase64Url(sigBytes);
  zeroize(keyBytes, sigBytes);

  return {
    'X-Admin-Ts': tsMillis,
    'X-Admin-Nonce': nonce,
    'X-Admin-Sig': sig,
  };
}

/**
 * Computes the per-connection WebSocket HMAC-SHA-512 challenge-response proof.
 */
export function computeWSProof(
  wsSecretB64: string,
  roomId: string,
  role: 'admin' | 'guest',
  challengeNonce: string,
): string {
  const secretBytes = fromBase64Url(wsSecretB64);
  const payload = `${WS_AUTH_DOMAIN}:${roomId}:${role}:${challengeNonce}`;
  const mac = hmacSha512(secretBytes, utf8ToBytes(payload));
  const proof = toBase64Url(mac);
  zeroize(secretBytes, mac);
  return proof;
}

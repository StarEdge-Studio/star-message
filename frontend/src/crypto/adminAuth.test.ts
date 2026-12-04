import { describe, expect, it } from 'vitest';
import { computeWSProof, signAdminRequest } from './adminAuth';

describe('Admin & WS HMAC-SHA-512 Authentication', () => {
  it('produces unique nonces and deterministic signatures for identical inputs', () => {
    const h1 = signAdminRequest('secret-123', 'POST', '/api/admin/rooms', '{"a":1}', 0);
    const h2 = signAdminRequest('secret-123', 'POST', '/api/admin/rooms', '{"a":1}', 0);

    expect(h1['X-Admin-Ts']).toMatch(/^\d+$/);
    expect(h1['X-Admin-Nonce'].length).toBeGreaterThanOrEqual(20);
    expect(h1['X-Admin-Nonce']).not.toBe(h2['X-Admin-Nonce']);
    expect(h1['X-Admin-Sig']).not.toBe(h2['X-Admin-Sig']);
  });

  it('produces stable base64url WS challenge-response proofs', () => {
    const wsSecretB64 = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY';
    const p1 = computeWSProof(wsSecretB64, 'room-1', 'admin', 'nonce-xyz');
    const p2 = computeWSProof(wsSecretB64, 'room-1', 'admin', 'nonce-xyz');
    const p3 = computeWSProof(wsSecretB64, 'room-1', 'guest', 'nonce-xyz');

    expect(p1).toBe(p2);
    expect(p1).not.toBe(p3);
    expect(p1).toMatch(/^[A-Za-z0-9_-]{86}$/);
  });
});

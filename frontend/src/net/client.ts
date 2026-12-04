import { computeWSProof, signAdminRequest } from '../crypto/adminAuth';
import type {
  HandshakeAckPayload,
  HandshakeInitPayload,
  ParticipantRole,
  WireCipherEnvelope,
} from '../crypto/session';

export interface RoomConfig {
  idleTtlSeconds: number;
  inviteTtlSeconds: number;
  disconnectGraceSeconds: number;
  maxFileSizeMb: number;
  chaffEnabledDefault: boolean;
}

export interface CreateRoomResponse {
  roomId: string;
  inviteToken: string;
  adminWsSecret: string;
  config: RoomConfig;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface ClaimInviteResponse {
  roomId: string;
  guestWsSecret: string;
  adminKemPk: string;
  adminX25519Pk: string;
  config: RoomConfig;
  expiresAtMs: number;
}

export interface RoomSummary {
  roomId: string;
  state: string;
  inviteClaimed: boolean;
  adminOnline: boolean;
  guestOnline: boolean;
  createdAtMs: number;
  expiresAtMs: number;
  idleTtlSeconds: number;
  disconnectGraceSeconds: number;
}

let cachedClockOffsetMs = 0;

function updateClockOffsetFromHeader(resp: Response): void {
  const raw = resp.headers.get('X-Server-Time');
  if (!raw) return;
  const serverMs = Number(raw);
  if (Number.isFinite(serverMs) && serverMs > 0) {
    cachedClockOffsetMs = serverMs - Date.now();
  }
}

export function getServerNowMs(): number {
  return Date.now() + cachedClockOffsetMs;
}

export async function syncServerClock(): Promise<void> {
  try {
    const resp = await fetch('/api/time', { cache: 'no-store' });
    updateClockOffsetFromHeader(resp);
    if (resp.ok) {
      const data = (await resp.json()) as { serverNowMs?: number };
      if (typeof data.serverNowMs === 'number') {
        cachedClockOffsetMs = data.serverNowMs - Date.now();
      }
    }
  } catch {
    // Keep local clock if offline.
  }
}

export interface AdminSessionStatus {
  authMode: 'secret' | 'oidc';
  providerName?: string;
  authenticated: boolean;
  subject?: string;
  displayName?: string;
  csrfKey?: string;
  expiresAtMs?: number;
  serverNowMs?: number;
}

export async function getAdminSessionAPI(adminBasePath: string): Promise<AdminSessionStatus> {
  const resp = await fetch(`${adminBasePath}/api/session`, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
  });
  updateClockOffsetFromHeader(resp);
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as AdminSessionStatus;
  if (typeof data.serverNowMs === 'number') {
    cachedClockOffsetMs = data.serverNowMs - Date.now();
  }
  return data;
}

async function signedAdminFetch<T>(
  adminSecret: string,
  method: string,
  path: string,
  bodyObj?: unknown,
): Promise<T> {
  const bodyStr = bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
  const execute = async () => {
    const headers: Record<string, string> = {
      ...signAdminRequest(adminSecret, method, path, bodyStr, cachedClockOffsetMs),
    };
    if (bodyStr) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(path, {
      method,
      headers,
      body: bodyStr || undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    });
    updateClockOffsetFromHeader(resp);
    return resp;
  };

  let resp = await execute();
  // Automatically recover once from client/server clock skew using X-Server-Time header.
  if (resp.status === 401) {
    const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
    if (errBody.error === 'clock_skew') {
      resp = await execute();
    } else {
      throw new Error(errBody.error || 'unauthorized');
    }
  }

  if (!resp.ok) {
    const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `HTTP ${resp.status}`);
  }
  return (await resp.json()) as T;
}

export function verifyAdminSecret(adminBasePath: string, adminSecret: string): Promise<void> {
  return syncServerClock().then(() =>
    signedAdminFetch<{ ok: boolean }>(adminSecret, 'POST', `${adminBasePath}/api/verify`, {}).then(() => undefined),
  );
}

export async function createRoomAPI(
  adminBasePath: string,
  adminSecret: string,
  adminKemPk: string,
  adminX25519Pk: string,
  config: RoomConfig,
): Promise<CreateRoomResponse> {
  return signedAdminFetch<CreateRoomResponse>(adminSecret, 'POST', `${adminBasePath}/api/rooms`, {
    adminKemPk,
    adminX25519Pk,
    config,
  });
}

export async function listRoomsAPI(adminBasePath: string, adminSecret: string): Promise<RoomSummary[]> {
  const data = await signedAdminFetch<{ rooms: RoomSummary[] }>(
    adminSecret,
    'GET',
    `${adminBasePath}/api/rooms`,
  );
  return data.rooms ?? [];
}

export async function destroyRoomAPI(
  adminBasePath: string,
  adminSecret: string,
  roomId: string,
): Promise<boolean> {
  const data = await signedAdminFetch<{ destroyed: boolean }>(
    adminSecret,
    'DELETE',
    `${adminBasePath}/api/rooms/${encodeURIComponent(roomId)}`,
  );
  return data.destroyed;
}

export async function logoutAdminAPI(adminBasePath: string, signingKey: string): Promise<void> {
  try {
    await signedAdminFetch<{ ok: boolean }>(signingKey, 'POST', `${adminBasePath}/api/logout`, {});
  } catch {
    // Ignore logout transport errors on already-expired sessions.
  }
}

export async function claimInviteAPI(inviteToken: string): Promise<ClaimInviteResponse> {
  const resp = await fetch('/api/rooms/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ inviteToken }),
    cache: 'no-store',
  });
  updateClockOffsetFromHeader(resp);
  if (!resp.ok) {
    const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || '邀请链接无效、已过期或已被使用');
  }
  return (await resp.json()) as ClaimInviteResponse;
}

export interface RelayWSCallbacks {
  onConnectionChange: (status: 'connecting' | 'connected' | 'reconnecting' | 'closed') => void;
  onAuthOk: (info: { state: string; expiresAtMs: number }) => void;
  onRoomState: (info: { state: string; expiresAtMs: number }) => void;
  onPeerStatus: (info: { peerRole: string; online: boolean; graceSeconds?: number }) => void;
  onHandshakeInit: (payload: HandshakeInitPayload) => void;
  onHandshakeAck: (payload: HandshakeAckPayload) => void;
  onCipher: (envelope: WireCipherEnvelope) => void;
  onDestroyed: (reason: string) => void;
  onError: (reason: string) => void;
}

interface RawWSFrame {
  type: string;
  nonce?: string;
  state?: string;
  reason?: string;
  online?: boolean;
  graceSeconds?: number;
  expiresAtMs?: number;
  peerRole?: string;
  serverNowMs?: number;
  payload?: unknown;
}

/**
 * Challenge-response authenticated WebSocket transport with bounded reconnect support.
 * No credentials ever appear in the URL path or query string.
 */
export class RelayWSClient {
  private readonly roomId: string;
  private readonly role: ParticipantRole;
  private wsSecret: string;
  private readonly allowReconnect: boolean;
  private readonly callbacks: RelayWSCallbacks;

  private ws: WebSocket | null = null;
  private closed = false;
  private authenticated = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private outbox: string[] = [];

  constructor(
    roomId: string,
    role: ParticipantRole,
    wsSecret: string,
    allowReconnect: boolean,
    callbacks: RelayWSCallbacks,
  ) {
    this.roomId = roomId;
    this.role = role;
    this.wsSecret = wsSecret;
    this.allowReconnect = allowReconnect;
    this.callbacks = callbacks;
  }

  public connect(): void {
    if (this.closed) return;
    this.callbacks.onConnectionChange(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/api/ws`;
    const socket = new WebSocket(url);
    this.ws = socket;

    socket.onmessage = (evt) => {
      if (this.closed || typeof evt.data !== 'string') return;
      let frame: RawWSFrame;
      try {
        frame = JSON.parse(evt.data) as RawWSFrame;
      } catch {
        return;
      }

      if (typeof frame.serverNowMs === 'number') {
        cachedClockOffsetMs = frame.serverNowMs - Date.now();
      }

      switch (frame.type) {
        case 'challenge': {
          if (!frame.nonce || !this.wsSecret) return;
          const proof = computeWSProof(this.wsSecret, this.roomId, this.role, frame.nonce);
          socket.send(
            JSON.stringify({
              type: 'auth',
              roomId: this.roomId,
              role: this.role,
              proof,
            }),
          );
          break;
        }
        case 'auth_ok': {
          this.authenticated = true;
          this.reconnectAttempts = 0;
          this.callbacks.onConnectionChange('connected');
          this.callbacks.onAuthOk({
            state: frame.state ?? 'WAITING_GUEST',
            expiresAtMs: frame.expiresAtMs ?? Date.now(),
          });
          // Flush queued outbound frames created during transient disconnect.
          const pending = this.outbox;
          this.outbox = [];
          for (const raw of pending) {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(raw);
            }
          }
          break;
        }
        case 'auth_error': {
          this.closed = true;
          this.callbacks.onConnectionChange('closed');
          this.callbacks.onDestroyed(frame.reason || 'session_expired');
          break;
        }
        case 'room_state': {
          this.callbacks.onRoomState({
            state: frame.state ?? 'ACTIVE',
            expiresAtMs: frame.expiresAtMs ?? Date.now(),
          });
          break;
        }
        case 'peer_status': {
          this.callbacks.onPeerStatus({
            peerRole: frame.peerRole ?? '',
            online: Boolean(frame.online),
            graceSeconds: frame.graceSeconds,
          });
          break;
        }
        case 'handshake_init': {
          if (frame.payload) {
            this.callbacks.onHandshakeInit(frame.payload as HandshakeInitPayload);
          }
          break;
        }
        case 'handshake_ack': {
          if (frame.payload) {
            this.callbacks.onHandshakeAck(frame.payload as HandshakeAckPayload);
          }
          break;
        }
        case 'cipher': {
          if (frame.payload) {
            this.callbacks.onCipher(frame.payload as WireCipherEnvelope);
          }
          break;
        }
        case 'destroyed': {
          this.closed = true;
          this.clearReconnectTimer();
          this.wsSecret = '';
          this.outbox = [];
          this.callbacks.onConnectionChange('closed');
          this.callbacks.onDestroyed(frame.reason || 'peer_exit');
          break;
        }
      }
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.authenticated = false;
      if (this.closed) {
        this.callbacks.onConnectionChange('closed');
        return;
      }

      if (!this.allowReconnect) {
        this.closed = true;
        this.wsSecret = '';
        this.callbacks.onConnectionChange('closed');
        this.callbacks.onDestroyed('peer_disconnected');
        return;
      }

      // Bounded reconnect inside mobile grace window.
      this.reconnectAttempts++;
      if (this.reconnectAttempts > 12) {
        this.closed = true;
        this.wsSecret = '';
        this.callbacks.onConnectionChange('closed');
        this.callbacks.onDestroyed('connection_lost');
        return;
      }

      this.callbacks.onConnectionChange('reconnecting');
      const delayMs = Math.min(600 * Math.pow(1.4, this.reconnectAttempts - 1), 3500);
      this.clearReconnectTimer();
      this.reconnectTimer = window.setTimeout(() => {
        if (!this.closed) this.connect();
      }, delayMs);
    };

    socket.onerror = () => {
      // onclose handles cleanup / retry cleanly.
    };
  }

  public sendHandshakeInit(payload: HandshakeInitPayload): void {
    this.sendRaw(JSON.stringify({ type: 'handshake_init', payload }));
  }

  public sendHandshakeAck(payload: HandshakeAckPayload): void {
    this.sendRaw(JSON.stringify({ type: 'handshake_ack', payload }));
  }

  public sendCipher(envelope: WireCipherEnvelope): void {
    this.sendRaw(JSON.stringify({ type: 'cipher', payload: envelope }));
  }

  public sendDestroy(reason: 'peer_exit' | 'idle_timeout' | 'handshake_failed' = 'peer_exit'): void {
    const raw = JSON.stringify({ type: 'destroy', reason });
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.authenticated) {
      this.ws.send(raw);
    }
    this.close();
  }

  public close(): void {
    this.closed = true;
    this.authenticated = false;
    this.wsSecret = '';
    this.outbox = [];
    this.clearReconnectTimer();
    if (this.ws) {
      try {
        this.ws.close(1000, 'client_closed');
      } catch {
        // Ignore close errors.
      }
      this.ws = null;
    }
  }

  private sendRaw(raw: string): void {
    if (this.closed) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.authenticated) {
      this.ws.send(raw);
    } else if (this.outbox.length < 32) {
      this.outbox.push(raw);
    } else {
      this.callbacks.onError('发送队列已满，正在等待网络恢复');
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}

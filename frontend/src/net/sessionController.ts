import {
  decodeBinaryChunkPayload,
  encodeBinaryChunkPayload,
  FileReassembler,
  MAX_RAW_DATA_PER_CHUNK,
  prepareFileForEncryption,
} from '../crypto/media';
import { randomBytes, toBase64Url, toHex, zeroize } from '../crypto/primitives';
import {
  type HandshakeInitPayload,
  type ParticipantRole,
  type SessionCryptoStats,
  type StarPQCSession,
  type WireCipherEnvelope,
} from '../crypto/session';
import { isValidThemeId, M3E_THEMES, type ThemeId } from '../theme/palettes';
import { qfaceTokensToPlain } from '../qface/registry';
import { getServerNowMs, RelayWSClient, type RoomConfig } from './client';
import { clearUnreadTitleAndNotifications } from './notify';

export interface WireReplyRef {
  id: string;
  senderRole: ParticipantRole;
  kind: 'text' | 'image' | 'file';
  excerpt: string;
}

export interface ReplyPreview {
  id: string;
  sender: 'self' | 'peer';
  kind: 'text' | 'image' | 'file';
  excerpt: string;
}

export type AppWireMessage =
  | { t: 'text'; id: string; text: string; ts: number; reply?: WireReplyRef }
  | {
      t: 'file_init';
      id: string;
      fid: string;
      name: string;
      mime: string;
      size: number;
      chunks: number;
      sha256: string;
      isImage: boolean;
      width?: number;
      height?: number;
      exifStripped: boolean;
      ts: number;
      reply?: WireReplyRef;
    }
  | { t: 'file_ack'; fid: string; idx: number }
  | { t: 'theme'; themeId: ThemeId }
  | { t: 'ratchet_sync'; wantReply?: boolean }
  | { t: 'chaff'; r: string };

export interface ChatItem {
  id: string;
  kind: 'system' | 'text' | 'file';
  sender: 'self' | 'peer' | 'system';
  ts: number;
  text?: string;
  epoch?: number;
  replyTo?: ReplyPreview;
  file?: {
    fid: string;
    name: string;
    mime: string;
    size: number;
    isImage: boolean;
    width?: number;
    height?: number;
    exifStripped: boolean;
    progress: number;
    blobUrl?: string;
    verified?: boolean;
    error?: string;
  };
}

export interface SessionSnapshot {
  roomId: string;
  role: ParticipantRole;
  alias: string;
  themeId: ThemeId;
  config: RoomConfig;
  connStatus: 'connecting' | 'connected' | 'reconnecting' | 'closed';
  roomState: string;
  peerOnline: boolean;
  peerGraceSec: number | null;
  stats: SessionCryptoStats;
  messages: ChatItem[];
  unreadCount: number;
  lastPreview: string;
  lastActivityTs: number;
  remainingSec: number;
  totalCountdownSec: number;
  inviteUrl: string;
  sasVerified: boolean;
  sasBannerDismissed: boolean;
  chaffEnabled: boolean;
  chaffCount: number;
  stripExif: boolean;
  sendingFile: boolean;
  destroyed: boolean;
  destroyReason: string | null;
}

export interface ControllerInitOptions {
  roomId: string;
  role: ParticipantRole;
  alias: string;
  wsSecret: string;
  session: StarPQCSession;
  config: RoomConfig;
  initialExpiresAtMs: number;
  themeId: ThemeId;
  initialHandshakeInit?: HandshakeInitPayload;
  inviteToken?: string;
  pskB64?: string;
  onDestroyed: (roomId: string, reason: string) => void;
  onNotice: (msg: string) => void;
  onIncomingActivity?: (roomId: string, isViewed: boolean) => void;
}

const CHUNK_ACK_STRIDE = 4;

/**
 * Owns the complete runtime lifecycle of a single 1-to-1 encrypted conversation
 * independently of React mount/unmount, allowing the Admin to hold multiple
 * concurrent conversations simultaneously with independent keys, timers, themes, and unread counts.
 */
export class ChatSessionController {
  public readonly roomId: string;
  public readonly role: ParticipantRole;

  private readonly session: StarPQCSession;
  private readonly config: RoomConfig;
  private readonly onDestroyedCb: (roomId: string, reason: string) => void;
  private readonly onNoticeCb: (msg: string) => void;
  private readonly onIncomingActivityCb?: (roomId: string, isViewed: boolean) => void;
  private readonly initialHandshakeInit?: HandshakeInitPayload;

  private wsClient: RelayWSClient | null = null;
  private handshakeSent = false;
  private destroyed = false;
  private isViewed = true;

  private alias: string;
  private themeId: ThemeId;
  private activeInviteToken: string | null;
  private activePskB64: string | null;

  private connStatus: SessionSnapshot['connStatus'] = 'connecting';
  private roomState: string;
  private peerOnline = false;
  private peerGraceSec: number | null = null;
  private messages: ChatItem[] = [];
  private unreadCount = 0;
  private lastPreview: string;
  private lastActivityTs = Date.now();

  private realDeadlineMs: number;
  private totalCountdownSec: number;
  private remainingSec: number;

  private sasVerified = false;
  private sasBannerDismissed = false;
  private chaffEnabled: boolean;
  private chaffCount = 0;
  private stripExif = true;
  private sendingFile = false;
  private destroyReason: string | null = null;

  private blobUrls = new Set<string>();
  private reassemblers = new Map<string, FileReassembler>();
  private chunkAckWaiters = new Map<string, () => void>();
  private listeners = new Set<() => void>();
  private tickTimer: number | null = null;
  private chaffTimer: number | null = null;
  private snapshot: SessionSnapshot;

  constructor(opts: ControllerInitOptions) {
    this.roomId = opts.roomId;
    this.role = opts.role;
    this.alias = opts.alias;
    this.session = opts.session;
    this.config = opts.config;
    this.themeId = opts.themeId;
    this.initialHandshakeInit = opts.initialHandshakeInit;
    this.activeInviteToken = opts.inviteToken ?? null;
    this.activePskB64 = opts.pskB64 ?? null;
    this.onDestroyedCb = opts.onDestroyed;
    this.onNoticeCb = opts.onNotice;
    this.onIncomingActivityCb = opts.onIncomingActivity;

    this.roomState = opts.role === 'admin' ? 'WAITING_GUEST' : 'HANDSHAKING';
    this.lastPreview = opts.role === 'admin' ? '等待对方加入' : '正在建立连接…';
    this.chaffEnabled = opts.config.chaffEnabledDefault;

    const initialTotal = opts.role === 'admin' ? opts.config.inviteTtlSeconds : opts.config.idleTtlSeconds;
    this.totalCountdownSec = initialTotal;
    this.realDeadlineMs = Math.max(
      Date.now() + 5000,
      opts.initialExpiresAtMs - (getServerNowMs() - Date.now()),
    );
    this.remainingSec = Math.max(0, Math.ceil((this.realDeadlineMs - Date.now()) / 1000));

    this.snapshot = this.buildSnapshot();
    this.startWS(opts.wsSecret);
    this.startIdleTicker();
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): SessionSnapshot => {
    return this.snapshot;
  };

  public setViewed(viewed: boolean): void {
    this.isViewed = viewed;
    if (viewed && this.unreadCount > 0) {
      this.unreadCount = 0;
      this.emit();
    }
  }

  public setAlias(nextAlias: string): void {
    const clean = nextAlias.trim();
    if (!clean) return;
    this.alias = clean;
    this.emit();
  }

  public setTheme(nextTheme: ThemeId): void {
    if (this.destroyed || this.role !== 'admin') return;
    this.themeId = nextTheme;
    if (this.session.getStats().established) {
      this.sendEncryptedJson({ t: 'theme', themeId: nextTheme });
    }
    this.emit();
  }

  public toggleSasVerified(): void {
    this.sasVerified = !this.sasVerified;
    if (this.sasVerified) this.sasBannerDismissed = true;
    this.emit();
  }

  public dismissSasBanner(): void {
    this.sasBannerDismissed = true;
    this.emit();
  }

  public toggleChaff(): void {
    this.chaffEnabled = !this.chaffEnabled;
    this.rescheduleChaff();
    this.emit();
  }

  public toggleStripExif(): void {
    this.stripExif = !this.stripExif;
    this.emit();
  }

  public sendText(text: string, replyTarget?: ChatItem | null): boolean {
    const trimmed = text.trim();
    if (!trimmed || this.destroyed || !this.session.getStats().established) return false;

    const msgId = `m-${toBase64Url(randomBytes(8))}`;
    const ts = Date.now();
    const wireReply = this.buildWireReply(replyTarget);
    if (!this.sendEncryptedJson({ t: 'text', id: msgId, text: trimmed, ts, ...(wireReply ? { reply: wireReply } : {}) })) {
      return false;
    }
    this.resetRealActivityTimer();
    this.messages = [
      ...this.messages,
      {
        id: msgId,
        kind: 'text',
        sender: 'self',
        ts,
        text: trimmed,
        epoch: this.session.getStats().sendEpoch,
        replyTo: wireReply ? this.wireToLocalReply(wireReply) : undefined,
      },
    ];
    this.lastPreview = qfaceTokensToPlain(trimmed);
    this.lastActivityTs = ts;
    this.emit();
    return true;
  }

  public async sendFiles(fileList: FileList | File[], replyTarget?: ChatItem | null): Promise<void> {
    if (this.destroyed || !this.session.getStats().established || this.sendingFile) return;
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const maxBytes = this.config.maxFileSizeMb * 1024 * 1024;
    this.sendingFile = true;
    this.emit();

    let pendingReply = this.buildWireReply(replyTarget);

    try {
      for (const rawFile of files) {
        if (this.destroyed) break;
        if (rawFile.size > maxBytes) {
          this.onNoticeCb(`「${rawFile.name}」超过 ${this.config.maxFileSizeMb} MB 上限`);
          continue;
        }

        const prepared = await prepareFileForEncryption(rawFile, this.stripExif);
        if (prepared.bytes.length > maxBytes) {
          zeroize(prepared.bytes);
          this.onNoticeCb(`处理后超过 ${this.config.maxFileSizeMb} MB 上限`);
          continue;
        }

        const msgId = `f-${toBase64Url(randomBytes(8))}`;
        const fid = toBase64Url(randomBytes(10));
        const totalChunks =
          prepared.bytes.length === 0 ? 0 : Math.ceil(prepared.bytes.length / MAX_RAW_DATA_PER_CHUNK);
        const ts = Date.now();
        const wireReply = pendingReply;
        pendingReply = undefined;

        const localBlob = new Blob([new Uint8Array(prepared.bytes)], { type: prepared.mimeType });
        const localUrl = URL.createObjectURL(localBlob);
        this.blobUrls.add(localUrl);

        this.messages = [
          ...this.messages,
          {
            id: msgId,
            kind: 'file',
            sender: 'self',
            ts,
            epoch: this.session.getStats().sendEpoch,
            replyTo: wireReply ? this.wireToLocalReply(wireReply) : undefined,
            file: {
              fid,
              name: prepared.name,
              mime: prepared.mimeType,
              size: prepared.bytes.length,
              isImage: prepared.isImage,
              width: prepared.width,
              height: prepared.height,
              exifStripped: prepared.exifStripped,
              progress: totalChunks === 0 ? 100 : 0,
              blobUrl: localUrl,
              verified: true,
            },
          },
        ];
        this.lastPreview = prepared.isImage ? '[图片]' : `[文件] ${prepared.name}`;
        this.lastActivityTs = ts;
        this.emit();

        const initOk = this.sendEncryptedJson({
          t: 'file_init',
          id: msgId,
          fid,
          name: prepared.name,
          mime: prepared.mimeType,
          size: prepared.bytes.length,
          chunks: totalChunks,
          sha256: prepared.sha256Hex,
          isImage: prepared.isImage,
          width: prepared.width,
          height: prepared.height,
          exifStripped: prepared.exifStripped,
          ts,
          ...(wireReply ? { reply: wireReply } : {}),
        });
        if (!initOk) {
          zeroize(prepared.bytes);
          continue;
        }
        this.resetRealActivityTimer();

        for (let idx = 0; idx < totalChunks; idx++) {
          if (this.destroyed || !this.wsClient) break;
          const start = idx * MAX_RAW_DATA_PER_CHUNK;
          const end = Math.min(start + MAX_RAW_DATA_PER_CHUNK, prepared.bytes.length);
          const slice = prepared.bytes.subarray(start, end);

          const binPayload = encodeBinaryChunkPayload({ fid, idx, tot: totalChunks }, slice);
          const { envelope } = this.session.encryptBinaryChunk(binPayload);
          zeroize(binPayload);
          this.wsClient.sendCipher(envelope);

          const pct = Math.round(((idx + 1) / totalChunks) * 100);
          this.updateFileMessage(fid, (f) => ({ ...f, progress: pct }));

          if ((idx + 1) % CHUNK_ACK_STRIDE === 0 && idx + 1 < totalChunks) {
            await this.waitForChunkAck(`${fid}:${idx}`, 12_000);
          } else {
            await new Promise((r) => setTimeout(r, 0));
          }
        }

        zeroize(prepared.bytes);
      }
    } catch (err) {
      this.onNoticeCb(err instanceof Error ? err.message : '文件加密发送失败');
    } finally {
      this.sendingFile = false;
      this.emit();
    }
  }

  public triggerManualRatchet(): void {
    const st = this.session.getStats();
    if (!st.established || this.destroyed) return;
    if (st.canRotateNow) {
      this.sendEncryptedJson({ t: 'ratchet_sync', wantReply: true }, true);
      this.onNoticeCb('密钥已轮换');
    } else {
      this.sendEncryptedJson({ t: 'ratchet_sync', wantReply: true }, false);
      this.onNoticeCb('已请求双向密钥轮换');
    }
  }

  public exitAndDestroy(reason: 'peer_exit' | 'idle_timeout' | 'handshake_failed' = 'peer_exit'): void {
    if (this.destroyed) return;
    this.wsClient?.sendDestroy(reason);
    this.finalizeDestroyed(reason);
  }

  /**
   * Local-only teardown without waiting for server (used on logout or tab close).
   */
  public disposeLocally(): void {
    if (this.destroyed) return;
    this.wsClient?.sendDestroy('peer_exit');
    this.cleanupMemory('peer_exit');
  }

  private startWS(wsSecret: string): void {
    const client = new RelayWSClient(
      this.roomId,
      this.role,
      wsSecret,
      this.config.disconnectGraceSeconds > 0,
      {
        onConnectionChange: (s) => {
          this.connStatus = s;
          this.emit();
        },
        onAuthOk: ({ state, expiresAtMs }) => {
          this.roomState = state;
          if (state === 'WAITING_GUEST') {
            const localExp = expiresAtMs - (getServerNowMs() - Date.now());
            this.realDeadlineMs = localExp;
            this.remainingSec = Math.max(0, Math.ceil((localExp - Date.now()) / 1000));
          }
          if (this.role === 'guest' && this.initialHandshakeInit && !this.handshakeSent) {
            this.handshakeSent = true;
            client.sendHandshakeInit(this.initialHandshakeInit);
          }
          this.emit();
        },
        onRoomState: ({ state }) => {
          this.roomState = state;
          if (state !== 'WAITING_GUEST') {
            this.activeInviteToken = null;
            this.activePskB64 = null;
          }
          this.emit();
        },
        onPeerStatus: ({ online, graceSeconds }) => {
          this.peerOnline = online;
          this.peerGraceSec = online ? null : (graceSeconds ?? this.config.disconnectGraceSeconds);
          this.emit();
        },
        onHandshakeInit: (payload) => {
          if (this.role !== 'admin') return;
          try {
            this.activeInviteToken = null;
            this.activePskB64 = null;
            const ack = this.session.completeAsAdmin(payload);
            client.sendHandshakeAck(ack);
            this.roomState = 'ACTIVE';
            this.peerOnline = true;
            this.lastPreview = '已建立加密连接';
            this.lastActivityTs = Date.now();
            this.resetRealActivityTimer();
            this.pushSystemMessage('已建立加密连接');
            this.rescheduleChaff();
            if (!this.isViewed) {
              this.unreadCount++;
              this.onNoticeCb(`「${this.alias}」已加入对话`);
            }
            this.onIncomingActivityCb?.(this.roomId, this.isViewed);
            this.emit();
          } catch {
            this.exitAndDestroy('handshake_failed');
          }
        },
        onHandshakeAck: (payload) => {
          if (this.role !== 'guest') return;
          try {
            this.session.finalizeAsGuest(payload);
            this.roomState = 'ACTIVE';
            this.peerOnline = true;
            this.lastPreview = '已建立加密连接';
            this.lastActivityTs = Date.now();
            this.resetRealActivityTimer();
            this.pushSystemMessage('已建立加密连接');
            this.rescheduleChaff();
            this.emit();
          } catch {
            this.exitAndDestroy('handshake_failed');
          }
        },
        onCipher: (envelope) => this.handleIncomingCipher(envelope),
        onDestroyed: (reason) => this.finalizeDestroyed(reason),
        onError: (msg) => this.onNoticeCb(msg),
      },
    );

    this.wsClient = client;
    client.connect();
  }

  private handleIncomingCipher(envelope: WireCipherEnvelope): void {
    if (this.destroyed) return;
    try {
      const dec = this.session.decryptEnvelope(envelope);

      if (dec.kind === 'j') {
        const appMsg = this.session.decryptJson<AppWireMessage>(dec);
        if (dec.ratchetRotated) {
          if (appMsg.t === 'ratchet_sync' && !appMsg.wantReply) {
            this.pushSystemMessage(`双向密钥已轮换（E${this.session.getStats().sendEpoch}/E${dec.epoch}）`);
          } else if (appMsg.t !== 'chaff') {
            this.pushSystemMessage(`密钥已轮换（E${dec.epoch}）`);
          }
        }

        switch (appMsg.t) {
          case 'text': {
            this.resetRealActivityTimer();
            this.messages = [
              ...this.messages,
              {
                id: appMsg.id,
                kind: 'text',
                sender: 'peer',
                ts: appMsg.ts,
                text: appMsg.text,
                epoch: dec.epoch,
                replyTo: appMsg.reply ? this.wireToLocalReply(appMsg.reply) : undefined,
              },
            ];
            this.lastPreview = qfaceTokensToPlain(appMsg.text);
            this.lastActivityTs = appMsg.ts;
            if (!this.isViewed) this.unreadCount++;
            this.onIncomingActivityCb?.(this.roomId, this.isViewed);
            break;
          }
          case 'file_init': {
            this.resetRealActivityTimer();
            this.lastPreview = appMsg.isImage ? '[图片]' : `[文件] ${appMsg.name}`;
            this.lastActivityTs = appMsg.ts;
            if (!this.isViewed) this.unreadCount++;
            this.onIncomingActivityCb?.(this.roomId, this.isViewed);
            const replyTo = appMsg.reply ? this.wireToLocalReply(appMsg.reply) : undefined;

            if (appMsg.chunks === 0) {
              const emptyBlob = new Blob([], { type: appMsg.mime });
              const url = URL.createObjectURL(emptyBlob);
              this.blobUrls.add(url);
              this.messages = [
                ...this.messages,
                {
                  id: appMsg.id,
                  kind: 'file',
                  sender: 'peer',
                  ts: appMsg.ts,
                  epoch: dec.epoch,
                  replyTo,
                  file: {
                    fid: appMsg.fid,
                    name: appMsg.name,
                    mime: appMsg.mime,
                    size: 0,
                    isImage: appMsg.isImage,
                    width: appMsg.width,
                    height: appMsg.height,
                    exifStripped: appMsg.exifStripped,
                    progress: 100,
                    blobUrl: url,
                    verified: true,
                  },
                },
              ];
            } else {
              const reassembler = new FileReassembler(appMsg.fid, appMsg.chunks, appMsg.sha256, appMsg.mime);
              this.reassemblers.set(appMsg.fid, reassembler);
              this.messages = [
                ...this.messages,
                {
                  id: appMsg.id,
                  kind: 'file',
                  sender: 'peer',
                  ts: appMsg.ts,
                  epoch: dec.epoch,
                  replyTo,
                  file: {
                    fid: appMsg.fid,
                    name: appMsg.name,
                    mime: appMsg.mime,
                    size: appMsg.size,
                    isImage: appMsg.isImage,
                    width: appMsg.width,
                    height: appMsg.height,
                    exifStripped: appMsg.exifStripped,
                    progress: 0,
                  },
                },
              ];
            }
            break;
          }
          case 'file_ack': {
            const key = `${appMsg.fid}:${appMsg.idx}`;
            const resolve = this.chunkAckWaiters.get(key);
            if (resolve) {
              this.chunkAckWaiters.delete(key);
              resolve();
            }
            break;
          }
          case 'theme': {
            if (isValidThemeId(appMsg.themeId)) {
              this.themeId = appMsg.themeId;
              this.pushSystemMessage(`主题已切换为「${M3E_THEMES[appMsg.themeId].name}」`);
            }
            break;
          }
          case 'ratchet_sync': {
            if (appMsg.wantReply && this.wsClient) {
              const reply = this.session.encryptJson({ t: 'ratchet_sync', wantReply: false }, true);
              this.wsClient.sendCipher(reply.envelope);
            }
            break;
          }
          case 'chaff': {
            break;
          }
        }
      } else if (dec.kind === 'b') {
        const { meta, data } = decodeBinaryChunkPayload(dec.payload);
        const reassembler = this.reassemblers.get(meta.fid);
        if (!reassembler) {
          zeroize(data);
          return;
        }
        const status = reassembler.addChunk(meta.idx, data);
        const pct = Math.round((status.received / status.total) * 100);

        if (((meta.idx + 1) % CHUNK_ACK_STRIDE === 0 || status.done) && this.wsClient) {
          const ack = this.session.encryptJson({ t: 'file_ack', fid: meta.fid, idx: meta.idx });
          this.wsClient.sendCipher(ack.envelope);
        }

        if (status.done) {
          this.reassemblers.delete(meta.fid);
          const { blob, sha256Verified } = reassembler.finalizeToBlob();
          const blobUrl = URL.createObjectURL(blob);
          this.blobUrls.add(blobUrl);
          this.updateFileMessage(meta.fid, (f) => ({
            ...f,
            progress: 100,
            blobUrl,
            verified: sha256Verified,
            error: sha256Verified ? undefined : '校验失败',
          }));
        } else {
          this.updateFileMessage(meta.fid, (f) => ({ ...f, progress: pct }));
        }
      }

      this.emit();
    } catch {
      this.pushSystemMessage('已丢弃异常密文帧');
      this.emit();
    }
  }

  private sendEncryptedJson(msg: AppWireMessage, forceRatchet = false): boolean {
    if (this.destroyed || !this.wsClient) return false;
    try {
      const { envelope, rotated } = this.session.encryptJson(msg, forceRatchet);
      this.wsClient.sendCipher(envelope);
      if (rotated && msg.t !== 'chaff' && msg.t !== 'ratchet_sync') {
        this.pushSystemMessage(`密钥已轮换（E${envelope.e}）`);
      }
      this.emit();
      return true;
    } catch (err) {
      this.onNoticeCb(err instanceof Error ? err.message : '加密失败');
      return false;
    }
  }

  private buildWireReply(target?: ChatItem | null): WireReplyRef | undefined {
    if (!target || target.kind === 'system' || target.sender === 'system') return undefined;
    const peerRole: ParticipantRole = this.role === 'admin' ? 'guest' : 'admin';
    const senderRole: ParticipantRole = target.sender === 'self' ? this.role : peerRole;

    if (target.kind === 'text') {
      const normalized = qfaceTokensToPlain(target.text ?? '').replace(/\s+/g, ' ').trim();
      const excerpt = normalized.length > 80 ? `${normalized.slice(0, 80)}…` : normalized;
      return { id: target.id, senderRole, kind: 'text', excerpt };
    }
    if (target.kind === 'file' && target.file) {
      if (target.file.isImage) {
        return { id: target.id, senderRole, kind: 'image', excerpt: '[图片]' };
      }
      const fname = target.file.name.length > 60 ? `${target.file.name.slice(0, 60)}…` : target.file.name;
      return { id: target.id, senderRole, kind: 'file', excerpt: `[文件] ${fname}` };
    }
    return undefined;
  }

  private wireToLocalReply(ref: WireReplyRef): ReplyPreview {
    return {
      id: ref.id,
      sender: ref.senderRole === this.role ? 'self' : 'peer',
      kind: ref.kind,
      excerpt: ref.excerpt,
    };
  }

  private updateFileMessage(
    fid: string,
    updater: (file: NonNullable<ChatItem['file']>) => NonNullable<ChatItem['file']>,
  ): void {
    this.messages = this.messages.map((m) => (m.file?.fid === fid ? { ...m, file: updater(m.file) } : m));
    this.emit();
  }

  private pushSystemMessage(text: string): void {
    this.messages = [
      ...this.messages,
      {
        id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind: 'system',
        sender: 'system',
        ts: Date.now(),
        text,
      },
    ];
  }

  private resetRealActivityTimer(): void {
    this.totalCountdownSec = this.config.idleTtlSeconds;
    this.realDeadlineMs = Date.now() + this.config.idleTtlSeconds * 1000;
    this.remainingSec = this.config.idleTtlSeconds;
  }

  private startIdleTicker(): void {
    this.tickTimer = window.setInterval(() => {
      if (this.destroyed) return;
      const remain = Math.max(0, Math.ceil((this.realDeadlineMs - Date.now()) / 1000));
      if (remain !== this.remainingSec) {
        this.remainingSec = remain;
        this.emit();
      }
      if (remain <= 0 && this.roomState === 'ACTIVE') {
        this.exitAndDestroy('idle_timeout');
      }
    }, 1000);
  }

  private rescheduleChaff(): void {
    if (this.chaffTimer !== null) {
      window.clearTimeout(this.chaffTimer);
      this.chaffTimer = null;
    }
    if (this.destroyed || !this.chaffEnabled || this.roomState !== 'ACTIVE' || !this.session.getStats().established) {
      return;
    }

    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    const delayMs = 8000 + (buf[0] % 14000);
    this.chaffTimer = window.setTimeout(() => {
      if (this.destroyed || !this.chaffEnabled) return;
      if (this.realDeadlineMs - Date.now() > 4000 && this.wsClient) {
        if (this.sendEncryptedJson({ t: 'chaff', r: toHex(randomBytes(12)) })) {
          this.chaffCount++;
          this.emit();
        }
      }
      this.rescheduleChaff();
    }, delayMs);
  }

  private waitForChunkAck(key: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.chunkAckWaiters.delete(key);
        resolve();
      }, timeoutMs);
      this.chunkAckWaiters.set(key, () => {
        window.clearTimeout(timer);
        resolve();
      });
    });
  }

  private finalizeDestroyed(reason: string): void {
    if (this.destroyed) return;
    this.cleanupMemory(reason);
    this.onDestroyedCb(this.roomId, reason);
  }

  private cleanupMemory(reason: string): void {
    this.destroyed = true;
    this.destroyReason = reason;

    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.chaffTimer !== null) {
      window.clearTimeout(this.chaffTimer);
      this.chaffTimer = null;
    }

    this.session.destroy();
    this.wsClient?.close();
    this.wsClient = null;

    for (const url of this.blobUrls) {
      URL.revokeObjectURL(url);
    }
    this.blobUrls.clear();

    for (const r of this.reassemblers.values()) {
      r.dispose();
    }
    this.reassemblers.clear();
    this.chunkAckWaiters.clear();

    this.activeInviteToken = null;
    this.activePskB64 = null;
    this.messages = [];
    clearUnreadTitleAndNotifications();
    this.emit();
  }

  private buildSnapshot(): SessionSnapshot {
    const inviteUrl =
      this.activeInviteToken && this.activePskB64
        ? `${window.location.origin}/#/j/${this.activeInviteToken}.${this.activePskB64}.${this.themeId}`
        : '';

    return {
      roomId: this.roomId,
      role: this.role,
      alias: this.alias,
      themeId: this.themeId,
      config: this.config,
      connStatus: this.connStatus,
      roomState: this.roomState,
      peerOnline: this.peerOnline,
      peerGraceSec: this.peerGraceSec,
      stats: this.session.getStats(),
      messages: this.messages,
      unreadCount: this.unreadCount,
      lastPreview: this.lastPreview,
      lastActivityTs: this.lastActivityTs,
      remainingSec: this.remainingSec,
      totalCountdownSec: this.totalCountdownSec,
      inviteUrl,
      sasVerified: this.sasVerified,
      sasBannerDismissed: this.sasBannerDismissed,
      chaffEnabled: this.chaffEnabled,
      chaffCount: this.chaffCount,
      stripExif: this.stripExif,
      sendingFile: this.sendingFile,
      destroyed: this.destroyed,
      destroyReason: this.destroyReason,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }
}

import qrcode from 'qrcode-generator';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ChatSessionController } from '../net/sessionController';
import {
  M3E_THEMES,
  pickRandomChatTheme,
  THEME_LIST,
  type ColorMode,
  type ThemeId,
} from '../theme/palettes';
import { BrandLogo } from './BrandLogo';
import {
  IconAttach,
  IconCheck,
  IconCopy,
  IconDownload,
  IconEyeOff,
  IconFile,
  IconFlame,
  IconImage,
  IconLock,
  IconMenu,
  IconMoon,
  IconPalette,
  IconQr,
  IconSend,
  IconSun,
  IconTune,
} from './Icons';
import { Lightbox } from './Lightbox';
import { SecuritySheet } from './SecuritySheet';
import { ThemePicker } from './ThemePicker';

interface ChatRoomProps {
  controller: ChatSessionController;
  colorMode: ColorMode;
  onToggleColorMode: () => void;
  onToast: (msg: string) => void;
  /** Optional mobile conversation switcher trigger (Admin multi-chat workspace) */
  onOpenMobileDrawer?: () => void;
  totalUnreadOthers?: number;
}

export const ChatRoom: React.FC<ChatRoomProps> = ({
  controller,
  colorMode,
  onToggleColorMode,
  onToast,
  onOpenMobileDrawer,
  totalUnreadOthers = 0,
}) => {
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  const [draft, setDraft] = useState('');
  const [privacyShield, setPrivacyShield] = useState(false);
  const [shieldActive, setShieldActive] = useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [confirmExitOpen, setConfirmExitOpen] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; name: string } | null>(null);

  const scrollBottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Mark this conversation as viewed while mounted.
  useEffect(() => {
    controller.setViewed(true);
    return () => {
      controller.setViewed(false);
    };
  }, [controller]);

  // Reset transient UI state when switching between concurrent conversations.
  useEffect(() => {
    setDraft('');
    setShowQr(false);
    setCopiedLink(false);
    setConfirmExitOpen(false);
    setLightbox(null);
  }, [snap.roomId]);

  useEffect(() => {
    scrollBottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [snap.messages.length, snap.roomId]);

  // Privacy Shield on tab switch / blur.
  useEffect(() => {
    if (!privacyShield) {
      setShieldActive(false);
      return;
    }
    const onVisibility = () => {
      if (document.hidden) setShieldActive(true);
    };
    const onBlur = () => setShieldActive(true);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
    };
  }, [privacyShield]);

  // Offline SVG QR code for Waiting Room.
  const qrSvg = useMemo(() => {
    if (!showQr || !snap.inviteUrl) return null;
    const qr = qrcode(0, 'M');
    qr.addData(snap.inviteUrl);
    qr.make();
    const count = qr.getModuleCount();
    const rects: string[] = [];
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          rects.push(`M${c},${r}h1v1h-1z`);
        }
      }
    }
    return { count, path: rects.join('') };
  }, [snap.inviteUrl, showQr]);

  const handleCopyInvite = async () => {
    if (!snap.inviteUrl) return;
    try {
      await navigator.clipboard.writeText(snap.inviteUrl);
      setCopiedLink(true);
      onToast('已复制一次性邀请链接');
      window.setTimeout(() => setCopiedLink(false), 2200);
    } catch {
      onToast('请长按链接框手动复制');
    }
  };

  const handleSendText = () => {
    if (controller.sendText(draft)) {
      setDraft('');
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    }
  };

  const handleAdminRandomTheme = () => {
    let next = pickRandomChatTheme();
    if (next === snap.themeId) {
      const others = THEME_LIST.filter((t) => t.id !== snap.themeId);
      next = others[Math.floor(Math.random() * others.length)].id;
    }
    controller.setTheme(next);
  };

  const handleAdminThemeChange = (id: ThemeId) => {
    controller.setTheme(id);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].kind === 'file') {
        const f = items[i].getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void controller.sendFiles(files);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (snap.roomState !== 'ACTIVE') return;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void controller.sendFiles(e.dataTransfer.files);
    }
  };

  const countdownRatio = Math.max(0, Math.min(1, snap.remainingSec / Math.max(1, snap.totalCountdownSec)));
  const countdownWarn = snap.remainingSec <= 60;
  const ringCircumference = 2 * Math.PI * 8;
  const ringDashOffset = ringCircumference * (1 - countdownRatio);

  return (
    <div
      className="m3e-backdrop chat-app"
      onDragOver={(e) => {
        if (snap.roomState === 'ACTIVE') {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Top Bar */}
      <header className="chat-topbar">
        <div className="topbar-left">
          {onOpenMobileDrawer && (
            <button
              type="button"
              className="m3e-icon-btn only-mobile"
              onClick={onOpenMobileDrawer}
              aria-label="切换对话列表"
            >
              <IconMenu size={18} />
              {totalUnreadOthers > 0 && (
                <span className="icon-badge-dot">{totalUnreadOthers > 9 ? '9+' : totalUnreadOthers}</span>
              )}
            </button>
          )}
          {!onOpenMobileDrawer && <BrandLogo size={36} />}

          <div className="topbar-title-group">
            <div className="topbar-title">
              <span>{snap.role === 'admin' ? snap.alias : '星语'}</span>
            </div>
            <div className="topbar-sub">
              <span
                className={`status-dot ${
                  snap.roomState === 'WAITING_GUEST'
                    ? 'waiting'
                    : snap.connStatus === 'reconnecting' || (!snap.peerOnline && snap.roomState === 'ACTIVE')
                      ? 'offline'
                      : ''
                }`}
              />
              <span className="topbar-sub-text">
                {snap.connStatus === 'reconnecting'
                  ? '重连中…'
                  : snap.roomState === 'WAITING_GUEST'
                    ? '等待对方加入'
                    : snap.roomState === 'HANDSHAKING'
                      ? '握手协商中…'
                      : snap.peerOnline
                        ? `已加密 · E${snap.stats.sendEpoch}/E${snap.stats.recvEpoch}`
                        : `对方离线（${snap.peerGraceSec ?? snap.config.disconnectGraceSeconds}s）`}
              </span>
            </div>
          </div>
        </div>

        <div className="topbar-actions">
          <div
            className={`countdown-pill mono ${countdownWarn ? 'warning' : ''}`}
            title="自动销毁倒计时"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <circle
                cx="10"
                cy="10"
                r="8"
                fill="none"
                stroke="currentColor"
                strokeOpacity="0.2"
                strokeWidth="2.4"
              />
              <circle
                cx="10"
                cy="10"
                r="8"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringDashOffset}
                transform="rotate(-90 10 10)"
                style={{ transition: 'stroke-dashoffset 0.8s linear' }}
              />
            </svg>
            <span>{formatTimer(snap.remainingSec)}</span>
          </div>

          <button
            type="button"
            className={`m3e-icon-btn only-compact-inspector ${mobileSheetOpen ? 'active' : ''}`}
            onClick={() => setMobileSheetOpen(true)}
            title="会话设置"
            aria-label="打开安全面板"
          >
            <IconTune size={18} />
          </button>

          {snap.role === 'guest' && (
            <button
              type="button"
              className="m3e-icon-btn hide-xs"
              onClick={onToggleColorMode}
              aria-label="切换明暗主题"
            >
              {colorMode === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
            </button>
          )}

          <button
            type="button"
            className="m3e-btn m3e-btn-danger m3e-btn-sm"
            onClick={() => setConfirmExitOpen(true)}
          >
            <IconFlame size={15} />
            <span className="hide-xs">退出销毁</span>
          </button>
        </div>
      </header>

      {/* Main Chat Body */}
      <div className={`chat-body ${shieldActive ? 'privacy-shield-blur' : ''}`}>
        <main className="chat-main">
          {dragOver && (
            <div className="drag-overlay">
              <IconAttach size={30} />
              <strong>松手发送加密图片或文件</strong>
            </div>
          )}

          {/* Waiting Room (Admin before Guest joins) */}
          {snap.role === 'admin' && snap.roomState === 'WAITING_GUEST' ? (
            <div className="waiting-wrap">
              <div className="waiting-card m3e-card-elevated">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                  <span className="m3e-pill m3e-pill-tertiary">等待加入</span>
                  <span
                    className="m3e-pill"
                    style={{ backgroundImage: M3E_THEMES[snap.themeId].gradient, color: '#fff' }}
                  >
                    {M3E_THEMES[snap.themeId].name}
                  </span>
                </div>

                <h2 className="display-title" style={{ fontSize: '1.38rem' }}>
                  发送一次性邀请链接
                </h2>
                <p className="subtitle">
                  链接仅允许对方打开一次。
                </p>

                <div className="invite-link-box">
                  <div className="invite-link-text mono">{snap.inviteUrl}</div>
                  <button
                    type="button"
                    className="m3e-btn m3e-btn-primary m3e-btn-sm"
                    onClick={() => void handleCopyInvite()}
                  >
                    {copiedLink ? <IconCheck size={15} /> : <IconCopy size={15} />}
                    {copiedLink ? '已复制' : '复制'}
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
                  <button
                    type="button"
                    className="m3e-btn m3e-btn-tonal m3e-btn-sm"
                    onClick={() => setShowQr((v) => !v)}
                  >
                    <IconQr size={15} />
                    {showQr ? '隐藏二维码' : '二维码'}
                  </button>
                  <button
                    type="button"
                    className="m3e-btn m3e-btn-surface m3e-btn-sm"
                    onClick={handleAdminRandomTheme}
                  >
                    <IconPalette size={15} />
                    随机主题色
                  </button>
                </div>

                {showQr && qrSvg && (
                  <div style={{ textAlign: 'center', marginBottom: 16 }}>
                    <div className="qr-frame">
                      <svg
                        width="184"
                        height="184"
                        viewBox={`0 0 ${qrSvg.count} ${qrSvg.count}`}
                        shapeRendering="crispEdges"
                        aria-label="邀请二维码"
                      >
                        <rect width={qrSvg.count} height={qrSvg.count} fill="#ffffff" />
                        <path d={qrSvg.path} fill="#141815" />
                      </svg>
                    </div>
                  </div>
                )}

                <ThemePicker value={snap.themeId} onChange={handleAdminThemeChange} columns={3} />
              </div>
            </div>
          ) : (
            <>
              {/* Compact SAS Verification Bar */}
              {snap.stats.sas && !snap.sasBannerDismissed && (
                <div className="sas-banner">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.8rem', fontWeight: 650 }}>安全码</span>
                    <span className="sas-emojis">{snap.stats.sas.emojis.join(' ')}</span>
                    <span className="mono" style={{ fontWeight: 700, fontSize: '0.88rem' }}>
                      {snap.stats.sas.hexCode}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className="m3e-btn m3e-btn-primary m3e-btn-sm"
                      onClick={() => {
                        controller.toggleSasVerified();
                        onToast('安全码已核对');
                      }}
                    >
                      <IconCheck size={14} />
                      已核对
                    </button>
                    <button
                      type="button"
                      className="m3e-btn m3e-btn-surface m3e-btn-sm"
                      onClick={() => controller.dismissSasBanner()}
                    >
                      收起
                    </button>
                  </div>
                </div>
              )}

              {/* Message Stream */}
              <div className="messages-scroll">
                <div className="messages-inner">
                  {snap.roomState === 'HANDSHAKING' && (
                    <div className="msg-system">正在协商密钥…</div>
                  )}

                  {snap.messages.map((m) => {
                    if (m.kind === 'system') {
                      return (
                        <div key={m.id} className="msg-system">
                          {m.text}
                        </div>
                      );
                    }

                    if (m.kind === 'text') {
                      return (
                        <div key={m.id} className={`msg-row ${m.sender}`}>
                          <div className="msg-bubble">{m.text}</div>
                          <div className="msg-meta">
                            <span>{formatTimeOfDay(m.ts)}</span>
                            <span className="mono">E{m.epoch ?? 0}</span>
                            <IconLock size={11} />
                          </div>
                        </div>
                      );
                    }

                    if (m.kind === 'file' && m.file) {
                      const f = m.file;
                      return (
                        <div key={m.id} className={`msg-row ${m.sender}`}>
                          <div className="msg-bubble media-bubble">
                            {f.isImage && f.blobUrl ? (
                              <div>
                                <img
                                  src={f.blobUrl}
                                  alt={f.name}
                                  className="msg-image"
                                  onClick={() => setLightbox({ src: f.blobUrl!, name: f.name })}
                                />
                                <div
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 8,
                                    padding: '6px 6px 2px',
                                    fontSize: '0.73rem',
                                    opacity: 0.85,
                                  }}
                                >
                                  <span>
                                    {formatBytes(f.size)}
                                    {f.exifStripped ? ' · 无 EXIF' : ''}
                                  </span>
                                  {f.progress < 100 && <span className="mono">{f.progress}%</span>}
                                </div>
                              </div>
                            ) : (
                              <div className="msg-file-card">
                                <div className="file-icon-box">
                                  {f.isImage ? <IconImage size={19} /> : <IconFile size={19} />}
                                </div>
                                <div className="file-meta">
                                  <div className="file-name" title={f.name}>
                                    {f.name}
                                  </div>
                                  <div className="file-sub">
                                    {formatBytes(f.size)}
                                    {f.progress < 100
                                      ? ` · ${f.progress}%`
                                      : f.error
                                        ? ` · ${f.error}`
                                        : f.verified
                                          ? ' · 已校验'
                                          : ''}
                                  </div>
                                  {f.progress < 100 && (
                                    <div className="progress-track">
                                      <div className="progress-fill" style={{ width: `${f.progress}%` }} />
                                    </div>
                                  )}
                                </div>
                                {f.blobUrl && f.progress === 100 && !f.error && (
                                  <a
                                    href={f.blobUrl}
                                    download={f.name}
                                    className="m3e-icon-btn"
                                    style={{ width: 36, height: 36, minWidth: 36 }}
                                    aria-label={`下载 ${f.name}`}
                                  >
                                    <IconDownload size={16} />
                                  </a>
                                )}
                              </div>
                            )}
                          </div>
                          <div className="msg-meta">
                            <span>{formatTimeOfDay(m.ts)}</span>
                            <span className="mono">E{m.epoch ?? 0}</span>
                            <IconLock size={11} />
                          </div>
                        </div>
                      );
                    }

                    return null;
                  })}
                  <div ref={scrollBottomRef} />
                </div>
              </div>

              {/* Floating Composer */}
              <div className="composer-wrap">
                <div className="composer-dock">
                  <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      if (e.target.files) void controller.sendFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      if (e.target.files) void controller.sendFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />

                  <button
                    type="button"
                    className="m3e-icon-btn"
                    disabled={!snap.stats.established || snap.sendingFile}
                    onClick={() => imageInputRef.current?.click()}
                    title="发送图片"
                    aria-label="发送图片"
                  >
                    <IconImage size={18} />
                  </button>

                  <button
                    type="button"
                    className="m3e-icon-btn"
                    disabled={!snap.stats.established || snap.sendingFile}
                    onClick={() => fileInputRef.current?.click()}
                    title="发送文件"
                    aria-label="发送文件"
                  >
                    <IconAttach size={18} />
                  </button>

                  <textarea
                    ref={textareaRef}
                    rows={1}
                    className="composer-input"
                    disabled={!snap.stats.established}
                    placeholder={snap.stats.established ? '输入加密消息…' : '正在连接…'}
                    value={draft}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      e.target.style.height = 'auto';
                      e.target.style.height = `${Math.min(e.target.scrollHeight, 132)}px`;
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        handleSendText();
                      }
                    }}
                    onPaste={handlePaste}
                  />

                  <button
                    type="button"
                    className="send-fab"
                    disabled={!snap.stats.established || !draft.trim()}
                    onClick={handleSendText}
                    aria-label="发送"
                  >
                    <IconSend size={18} />
                  </button>
                </div>
              </div>
            </>
          )}
        </main>

        {/* Right Telemetry Rail (Desktop) + Bottom Sheet (Mobile) */}
        <SecuritySheet
          role={snap.role}
          stats={snap.stats}
          config={snap.config}
          themeId={snap.themeId}
          sasVerified={snap.sasVerified}
          onToggleSasVerified={() => controller.toggleSasVerified()}
          chaffEnabled={snap.chaffEnabled}
          chaffCount={snap.chaffCount}
          onToggleChaff={() => controller.toggleChaff()}
          stripExif={snap.stripExif}
          onToggleStripExif={() => controller.toggleStripExif()}
          privacyShield={privacyShield}
          onTogglePrivacyShield={() => setPrivacyShield((v) => !v)}
          onManualRatchet={() => controller.triggerManualRatchet()}
          onSelectTheme={snap.role === 'admin' ? handleAdminThemeChange : undefined}
          onRandomTheme={snap.role === 'admin' ? handleAdminRandomTheme : undefined}
          onRequestExit={() => {
            setMobileSheetOpen(false);
            setConfirmExitOpen(true);
          }}
          mobileOpen={mobileSheetOpen}
          onCloseMobile={() => setMobileSheetOpen(false)}
        />
      </div>

      {/* Privacy Shield Overlay */}
      {shieldActive && (
        <div
          className="privacy-overlay"
          onClick={() => setShieldActive(false)}
          role="button"
          tabIndex={0}
          onKeyDown={() => setShieldActive(false)}
        >
          <div className="hero-emblem">
            <IconEyeOff size={26} />
          </div>
          <strong style={{ fontSize: '1.08rem' }}>已开启隐私遮罩</strong>
          <span className="subtitle">点击恢复显示</span>
        </div>
      )}

      {/* Confirm Exit Dialog */}
      {confirmExitOpen && (
        <div
          className="sheet-backdrop"
          style={{ alignItems: 'center', padding: 18 }}
          onClick={() => setConfirmExitOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="确认销毁"
        >
          <div
            className="m3e-card-elevated"
            style={{ width: '100%', maxWidth: 380 }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '1.15rem', fontFamily: 'var(--font-display)' }}>
              退出并销毁此对话？
            </h3>
            <p className="subtitle" style={{ marginBottom: 20 }}>
              双方的密钥、消息与文件将立即清除且无法恢复。
            </p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="m3e-btn m3e-btn-surface"
                onClick={() => setConfirmExitOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="m3e-btn m3e-btn-danger-solid"
                onClick={() => {
                  setConfirmExitOpen(false);
                  controller.exitAndDestroy('peer_exit');
                }}
              >
                <IconFlame size={15} />
                确认销毁
              </button>
            </div>
          </div>
        </div>
      )}

      {lightbox && (
        <Lightbox src={lightbox.src} name={lightbox.name} onClose={() => setLightbox(null)} />
      )}
    </div>
  );
};

function formatTimer(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatTimeOfDay(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

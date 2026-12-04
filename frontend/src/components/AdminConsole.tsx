import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { StarPQCSession } from '../crypto/session';
import {
  createRoomAPI,
  destroyRoomAPI,
  getAdminSessionAPI,
  getServerNowMs,
  listRoomsAPI,
  logoutAdminAPI,
  verifyAdminSecret,
  type RoomConfig,
  type RoomSummary,
} from '../net/client';
import { emitPrivacyNotification } from '../net/notify';
import { ChatSessionController } from '../net/sessionController';
import {
  ADMIN_THEME_ID,
  M3E_THEMES,
  pickRandomChatTheme,
  type ColorMode,
  type ThemeId,
} from '../theme/palettes';
import { BrandLogo } from './BrandLogo';
import { ChatRoom } from './ChatRoom';
import { OverlayScrollBox } from './FloatingScrollbar';
import {
  IconClock,
  IconClose,
  IconExit,
  IconLock,
  IconMenu,
  IconMoon,
  IconPalette,
  IconPlus,
  IconRefresh,
  IconSun,
  IconTrash,
  IconWave,
} from './Icons';
import { ThemePicker } from './ThemePicker';

interface AdminConsoleProps {
  adminBasePath: string;
  initialAuthMode: 'secret' | 'oidc';
  initialProviderName: string;
  colorMode: ColorMode;
  onToggleColorMode: () => void;
  notificationsEnabled: boolean;
  onToggleNotifications: () => void;
  onActiveThemeChange: (themeId: ThemeId) => void;
  onToast: (msg: string) => void;
}

const OIDC_ERR_COPY: Record<string, string> = {
  forbidden: '该账号不在管理员白名单内',
  idp_denied: '已取消 OIDC 登录',
  state_mismatch: '登录状态已失效，请重试',
  exchange_failed: '认证令牌交换失败，请重试',
  token_invalid: '身份令牌校验失败',
  nonce_mismatch: '安全校验不匹配，请重试',
  missing_id_token: 'OIDC 提供方未返回 ID Token',
};

const TTL_PRESETS = [
  { label: '5 分钟', seconds: 300 },
  { label: '15 分钟', seconds: 900 },
  { label: '30 分钟', seconds: 1800 },
  { label: '1 小时', seconds: 3600 },
  { label: '6 小时', seconds: 21600 },
];

const GRACE_PRESETS = [
  { label: '30 秒', seconds: 30 },
  { label: '60 秒', seconds: 60 },
  { label: '零宽限', seconds: 0 },
];

const FILE_LIMIT_PRESETS = [10, 25, 50, 100];

export const AdminConsole: React.FC<AdminConsoleProps> = ({
  adminBasePath,
  initialAuthMode,
  initialProviderName,
  colorMode,
  onToggleColorMode,
  notificationsEnabled,
  onToggleNotifications,
  onActiveThemeChange,
  onToast,
}) => {
  const notificationsEnabledRef = useRef(notificationsEnabled);
  notificationsEnabledRef.current = notificationsEnabled;
  const [authMode, setAuthMode] = useState<'secret' | 'oidc'>(initialAuthMode);
  const [providerName, setProviderName] = useState(initialProviderName);
  const [oidcUser, setOidcUser] = useState<{ subject: string; displayName: string } | null>(null);
  const [checkingSession, setCheckingSession] = useState(initialAuthMode === 'oidc');

  // In secret mode: holds Admin Secret. In OIDC mode: holds per-session HMAC CSRF signing key.
  const [adminSecret, setAdminSecret] = useState<string | null>(null);
  const [secretInput, setSecretInput] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [authError, setAuthError] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const errCode = params.get('auth_err');
    if (errCode) {
      try {
        window.history.replaceState(null, '', adminBasePath);
      } catch {
        // Ignore history restriction.
      }
      return OIDC_ERR_COPY[errCode] ?? 'OIDC 登录失败，请重试';
    }
    return null;
  });

  // Automatically hydrate existing OIDC session when OIDC mode is enabled.
  useEffect(() => {
    if (authMode !== 'oidc') return;
    let cancelled = false;
    setCheckingSession(true);
    void getAdminSessionAPI(adminBasePath)
      .then((sess) => {
        if (cancelled) return;
        setAuthMode(sess.authMode);
        if (sess.providerName) setProviderName(sess.providerName);
        if (sess.authenticated && sess.csrfKey) {
          setAdminSecret(sess.csrfKey);
          setOidcUser({
            subject: sess.subject || '',
            displayName: sess.displayName || sess.subject || 'Admin',
          });
          setAuthError(null);
        }
      })
      .catch(() => {
        // Fall back cleanly to login button.
      })
      .finally(() => {
        if (!cancelled) setCheckingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, [adminBasePath, authMode]);

  // Concurrent multi-chat controllers owned by Admin in RAM.
  const [controllers, setControllers] = useState<ChatSessionController[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const seqRef = useRef(1);

  // Create-room form state.
  const [aliasInput, setAliasInput] = useState('');
  const [idleTtlSeconds, setIdleTtlSeconds] = useState(900);
  const [customMinutes, setCustomMinutes] = useState('');
  const [disconnectGraceSeconds, setDisconnectGraceSeconds] = useState(30);
  const [maxFileSizeMb, setMaxFileSizeMb] = useState(50);
  const [chaffEnabledDefault, setChaffEnabledDefault] = useState(false);
  const [chatThemeId, setChatThemeId] = useState<ThemeId>(() => pickRandomChatTheme());
  const [creating, setCreating] = useState(false);

  // Server-side room list (to surface & revoke orphaned rooms from other tabs).
  const [serverRooms, setServerRooms] = useState<RoomSummary[]>([]);
  const [nowTick, setNowTick] = useState(() => getServerNowMs());

  const activeController = controllers.find((c) => c.roomId === selectedRoomId) ?? null;

  // Track total unread across background chats so mobile drawer badge updates immediately.
  const [totalUnreadOthers, setTotalUnreadOthers] = useState(0);

  useEffect(() => {
    const computeUnread = () => {
      const total = controllers.reduce(
        (sum, c) => (c.roomId === selectedRoomId ? sum : sum + c.getSnapshot().unreadCount),
        0,
      );
      setTotalUnreadOthers(total);
    };
    computeUnread();
    const unsubs = controllers.map((c) => c.subscribe(computeUnread));
    return () => {
      for (const u of unsubs) u();
    };
  }, [controllers, selectedRoomId]);

  // Keep document M3E theme synced: Admin Console uses Scheme 1 (sage), active chat uses its own theme.
  useEffect(() => {
    if (!activeController) {
      onActiveThemeChange(ADMIN_THEME_ID);
      return;
    }
    const sync = () => onActiveThemeChange(activeController.getSnapshot().themeId);
    sync();
    return activeController.subscribe(sync);
  }, [activeController, onActiveThemeChange]);

  // Warn before accidental page reload if any concurrent chats are active.
  useEffect(() => {
    if (controllers.length === 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    const onPageHide = (e: PageTransitionEvent) => {
      if (!e.persisted) {
        for (const c of controllers) c.disposeLocally();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [controllers]);

  const handleLogout = useCallback(() => {
    const currentKey = adminSecret;
    for (const c of controllers) {
      c.disposeLocally();
    }
    setControllers([]);
    setSelectedRoomId(null);
    setAdminSecret(null);
    setOidcUser(null);
    setServerRooms([]);
    setMobileDrawerOpen(false);
    onActiveThemeChange(ADMIN_THEME_ID);
    if (authMode === 'oidc' && currentKey) {
      void logoutAdminAPI(adminBasePath, currentKey);
    }
  }, [adminBasePath, adminSecret, authMode, controllers, onActiveThemeChange]);

  const refreshServerRooms = useCallback(async () => {
    if (!adminSecret) return;
    try {
      const list = await listRoomsAPI(adminBasePath, adminSecret);
      setServerRooms(list);
    } catch (err) {
      if (err instanceof Error && err.message === 'unauthorized') {
        handleLogout();
      }
    }
  }, [adminBasePath, adminSecret, handleLogout]);

  useEffect(() => {
    if (!adminSecret) return;
    void refreshServerRooms();
    const poll = window.setInterval(() => void refreshServerRooms(), 7000);
    const tick = window.setInterval(() => setNowTick(getServerNowMs()), 1000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, [adminSecret, refreshServerRooms]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = secretInput.trim();
    if (!trimmed) return;
    setVerifying(true);
    setAuthError(null);
    try {
      await verifyAdminSecret(adminBasePath, trimmed);
      setSecretInput('');
      setAdminSecret(trimmed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      setAuthError(msg === 'rate_limited' ? '尝试过多，请稍后重试' : '密钥无效');
    } finally {
      setVerifying(false);
    }
  };

  const handleCreateRoom = async () => {
    if (!adminSecret || creating) return;
    setCreating(true);
    try {
      let effectiveTtl = idleTtlSeconds;
      if (customMinutes.trim() !== '') {
        const parsed = Number(customMinutes.trim());
        if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1440) {
          onToast('自定义保留期需在 1 ~ 1440 分钟之间');
          setCreating(false);
          return;
        }
        effectiveTtl = Math.round(parsed * 60);
      }

      const config: RoomConfig = {
        idleTtlSeconds: effectiveTtl,
        inviteTtlSeconds: effectiveTtl,
        disconnectGraceSeconds,
        maxFileSizeMb,
        chaffEnabledDefault,
      };

      const { session, adminKemPkB64, adminX25519PkB64, pskB64 } = StarPQCSession.createAsAdmin();
      const created = await createRoomAPI(adminBasePath, adminSecret, adminKemPkB64, adminX25519PkB64, config);
      session.bindRoom(created.roomId);

      const alias = aliasInput.trim() || `对话 #${seqRef.current++}`;
      const chosenTheme = chatThemeId;

      const controller = new ChatSessionController({
        roomId: created.roomId,
        role: 'admin',
        alias,
        wsSecret: created.adminWsSecret,
        session,
        config: created.config,
        initialExpiresAtMs: created.expiresAtMs,
        themeId: chosenTheme,
        inviteToken: created.inviteToken,
        pskB64,
        onDestroyed: (rid, reason) => {
          setControllers((prev) => {
            const target = prev.find((c) => c.roomId === rid);
            const label = target?.getSnapshot().alias ?? `#${rid.slice(0, 6)}`;
            const reasonText =
              reason === 'idle_timeout'
                ? '超时自动销毁'
                : reason === 'peer_disconnected'
                  ? '断线已销毁'
                  : '已退出销毁';
            onToast(`「${label}」${reasonText}`);
            return prev.filter((c) => c.roomId !== rid);
          });
          setSelectedRoomId((cur) => (cur === rid ? null : cur));
          void refreshServerRooms();
        },
        onNotice: onToast,
        onIncomingActivity: (rid, isViewed) => {
          emitPrivacyNotification(notificationsEnabledRef.current, isViewed, () => {
            setSelectedRoomId(rid);
          });
        },
      });

      setControllers((prev) => [controller, ...prev]);
      setSelectedRoomId(created.roomId);
      setAliasInput('');
      setChatThemeId(pickRandomChatTheme());
      void refreshServerRooms();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '创建失败');
    } finally {
      setCreating(false);
    }
  };

  const handleRevokeRemoteRoom = async (roomId: string) => {
    if (!adminSecret) return;
    try {
      await destroyRoomAPI(adminBasePath, adminSecret, roomId);
      onToast('已销毁远端会话');
      await refreshServerRooms();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '操作失败');
    }
  };

  // ==================== Hidden Admin Login Screen ====================
  if (!adminSecret) {
    return (
      <div className="m3e-backdrop center-shell">
        <div style={{ position: 'fixed', top: 16, right: 16 }}>
          <button
            type="button"
            className="m3e-icon-btn"
            onClick={onToggleColorMode}
            aria-label="切换明暗主题"
          >
            {colorMode === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
          </button>
        </div>

        <div className="center-card m3e-card-elevated">
          <div style={{ marginBottom: 18 }}>
            <BrandLogo size={52} />
          </div>
          <h1 className="display-title" style={{ marginBottom: 20 }}>
            星语控制台
          </h1>

          {authMode === 'oidc' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {authError && (
                <div
                  className="m3e-subcard"
                  style={{
                    background: 'var(--md-error-container)',
                    color: 'var(--md-on-error-container)',
                    padding: '10px 14px',
                    fontSize: '0.85rem',
                  }}
                >
                  {authError}
                </div>
              )}

              <a
                href={`${adminBasePath}/oidc/login`}
                className="m3e-btn m3e-btn-primary m3e-btn-lg"
                style={{ textDecoration: 'none', pointerEvents: checkingSession ? 'none' : 'auto', opacity: checkingSession ? 0.6 : 1 }}
              >
                <IconLock size={18} />
                {checkingSession ? '检查登录状态…' : `使用 ${providerName} 登录`}
              </a>
            </div>
          ) : (
            <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <input
                id="admin-secret-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="输入管理员密钥"
                className="m3e-input mono"
                value={secretInput}
                onChange={(e) => setSecretInput(e.target.value)}
                autoFocus
              />

              {authError && (
                <div
                  className="m3e-subcard"
                  style={{
                    background: 'var(--md-error-container)',
                    color: 'var(--md-on-error-container)',
                    padding: '10px 14px',
                    fontSize: '0.85rem',
                  }}
                >
                  {authError}
                </div>
              )}

              <button
                type="submit"
                className="m3e-btn m3e-btn-primary m3e-btn-lg"
                disabled={verifying || !secretInput.trim()}
              >
                <IconLock size={18} />
                {verifying ? '验证中…' : '进入'}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  // ==================== Multi-Conversation Admin Workspace ====================
  const localIds = new Set(controllers.map((c) => c.roomId));
  const remoteOrphans = serverRooms.filter((r) => !localIds.has(r.roomId));

  const sidebarContent = (
    <>
      <div className="conv-rail-header">
        <div className="brand-lockup">
          <BrandLogo size={34} />
          <span className="brand-name">星语</span>
        </div>
        <button
          type="button"
          className="m3e-icon-btn only-mobile"
          onClick={() => setMobileDrawerOpen(false)}
          aria-label="关闭对话列表"
        >
          <IconClose size={18} />
        </button>
      </div>

      <div className="conv-rail-actions">
        <button
          type="button"
          className="m3e-btn m3e-btn-primary"
          style={{ width: '100%' }}
          onClick={() => {
            setSelectedRoomId(null);
            setMobileDrawerOpen(false);
          }}
        >
          <IconPlus size={18} />
          新建对话
        </button>
      </div>

      <OverlayScrollBox scrollClassName="conv-list">
        {controllers.length > 0 && (
          <>
            <div className="conv-section-label">进行中（{controllers.length}）</div>
            {controllers.map((ctrl) => (
              <ConversationRailItem
                key={ctrl.roomId}
                controller={ctrl}
                selected={selectedRoomId === ctrl.roomId}
                onSelect={() => {
                  setSelectedRoomId(ctrl.roomId);
                  setMobileDrawerOpen(false);
                }}
              />
            ))}
          </>
        )}

        {controllers.length === 0 && (
          <div
            style={{
              padding: '28px 14px',
              textAlign: 'center',
              fontSize: '0.82rem',
              color: 'var(--md-on-surface-variant)',
            }}
          >
            暂无进行中的对话
          </div>
        )}

        {remoteOrphans.length > 0 && (
          <>
            <div className="conv-section-label" style={{ marginTop: 8 }}>
              其他终端会话（{remoteOrphans.length}）
            </div>
            {remoteOrphans.map((r) => {
              const remain = Math.max(0, Math.floor((r.expiresAtMs - nowTick) / 1000));
              return (
                <div key={r.roomId} className="room-row" style={{ padding: '9px 10px' }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="mono" style={{ fontSize: '0.8rem', fontWeight: 650 }}>
                      #{r.roomId.slice(0, 8)}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--md-on-surface-variant)' }}>
                      {r.state === 'ACTIVE' ? '对话中' : '等待中'} · {formatClock(remain)}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="m3e-icon-btn danger"
                    style={{ width: 32, height: 32, minWidth: 32 }}
                    title="销毁"
                    aria-label="销毁会话"
                    onClick={() => void handleRevokeRemoteRoom(r.roomId)}
                  >
                    <IconTrash size={14} />
                  </button>
                </div>
              );
            })}
          </>
        )}
      </OverlayScrollBox>

      <div className="conv-rail-footer">
        <button
          type="button"
          className="m3e-icon-btn"
          onClick={onToggleColorMode}
          aria-label="切换明暗主题"
        >
          {colorMode === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
        </button>
        {oidcUser && (
          <span
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: '0.78rem',
              fontWeight: 600,
              color: 'var(--md-on-surface-variant)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={oidcUser.subject}
          >
            {oidcUser.displayName}
          </span>
        )}
        <button type="button" className="m3e-btn m3e-btn-surface m3e-btn-sm" onClick={handleLogout}>
          <IconExit size={15} />
          {authMode === 'oidc' ? '退出' : '锁定'}
        </button>
      </div>
    </>
  );

  return (
    <div className="workspace-shell m3e-backdrop">
      {/* Desktop Left Conversation Sidebar */}
      <aside className="conv-rail" aria-label="并发对话列表">
        {sidebarContent}
      </aside>

      {/* Mobile Slide-in Conversation Drawer */}
      {mobileDrawerOpen && (
        <div
          className="drawer-backdrop"
          onClick={() => setMobileDrawerOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="对话列表"
        >
          <div className="mobile-conv-drawer" onClick={(e) => e.stopPropagation()}>
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Right Main Stage: Active Chat OR Create New Conversation */}
      <div className="workspace-stage">
        {activeController ? (
          <ChatRoom
            key={activeController.roomId}
            controller={activeController}
            colorMode={colorMode}
            onToggleColorMode={onToggleColorMode}
            notificationsEnabled={notificationsEnabled}
            onToggleNotifications={onToggleNotifications}
            onToast={onToast}
            onOpenMobileDrawer={() => setMobileDrawerOpen(true)}
            totalUnreadOthers={totalUnreadOthers}
          />
        ) : (
          <>
            {/* Mobile topbar on Create Stage */}
            <header className="chat-topbar only-mobile">
              <div className="topbar-left">
                <button
                  type="button"
                  className="m3e-icon-btn"
                  onClick={() => setMobileDrawerOpen(true)}
                  aria-label="打开对话列表"
                >
                  <IconMenu size={18} />
                  {totalUnreadOthers > 0 && (
                    <span className="icon-badge-dot">
                      {totalUnreadOthers > 9 ? '9+' : totalUnreadOthers}
                    </span>
                  )}
                </button>
                <div className="brand-lockup">
                  <BrandLogo size={30} />
                  <span className="brand-name">新建对话</span>
                </div>
              </div>
              <button
                type="button"
                className="m3e-icon-btn"
                onClick={onToggleColorMode}
                aria-label="切换明暗主题"
              >
                {colorMode === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
              </button>
            </header>

            <OverlayScrollBox scrollClassName="create-stage-scroll">
              <div className="create-stage-inner">
                <section className="m3e-card-elevated">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
                    <h2 style={{ margin: 0, fontSize: '1.22rem', fontFamily: 'var(--font-display)', fontWeight: 700 }}>
                      新建临时对话
                    </h2>
                    {controllers.length > 0 && (
                      <span className="m3e-pill m3e-pill-primary">
                        当前并发 {controllers.length} 路
                      </span>
                    )}
                  </div>

                  {/* Optional Local-Only Alias */}
                  <div className="form-section">
                    <label htmlFor="room-alias-input" className="field-label">
                      <span>备注名（可选，仅本地可见）</span>
                    </label>
                    <input
                      id="room-alias-input"
                      type="text"
                      maxLength={32}
                      placeholder={`例如：对方 #${seqRef.current}`}
                      className="m3e-input"
                      style={{ minHeight: 42 }}
                      value={aliasInput}
                      onChange={(e) => setAliasInput(e.target.value)}
                    />
                  </div>

                  {/* Retention TTL */}
                  <div className="form-section">
                    <div className="field-label">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <IconClock size={14} />
                        无消息保留期
                      </span>
                      <span className="mono" style={{ fontSize: '0.78rem' }}>
                        {customMinutes.trim() ? `${customMinutes} 分钟` : formatDurationLabel(idleTtlSeconds)}
                      </span>
                    </div>
                    <div className="m3e-chip-group">
                      {TTL_PRESETS.map((p) => (
                        <button
                          key={p.seconds}
                          type="button"
                          className={`m3e-chip ${customMinutes.trim() === '' && idleTtlSeconds === p.seconds ? 'selected' : ''}`}
                          onClick={() => {
                            setIdleTtlSeconds(p.seconds);
                            setCustomMinutes('');
                          }}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      placeholder="自定义分钟数（1 ~ 1440）"
                      className="m3e-input"
                      style={{ minHeight: 40, fontSize: '0.86rem' }}
                      value={customMinutes}
                      onChange={(e) => setCustomMinutes(e.target.value)}
                    />
                  </div>

                  {/* Disconnect Grace */}
                  <div className="form-section">
                    <div className="field-label">断线宽限</div>
                    <div className="m3e-chip-group">
                      {GRACE_PRESETS.map((g) => (
                        <button
                          key={g.seconds}
                          type="button"
                          className={`m3e-chip ${disconnectGraceSeconds === g.seconds ? 'selected' : ''}`}
                          onClick={() => setDisconnectGraceSeconds(g.seconds)}
                        >
                          {g.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Max File Size */}
                  <div className="form-section">
                    <div className="field-label">文件上限</div>
                    <div className="m3e-chip-group">
                      {FILE_LIMIT_PRESETS.map((mb) => (
                        <button
                          key={mb}
                          type="button"
                          className={`m3e-chip ${maxFileSizeMb === mb ? 'selected' : ''}`}
                          onClick={() => setMaxFileSizeMb(mb)}
                        >
                          {mb} MB
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Gradient Theme Picker */}
                  <div className="form-section">
                    <div className="field-label">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <IconPalette size={14} />
                        对话主题色
                      </span>
                      <button
                        type="button"
                        className="m3e-btn m3e-btn-surface m3e-btn-sm"
                        onClick={() => setChatThemeId(pickRandomChatTheme())}
                      >
                        <IconRefresh size={13} />
                        随机
                      </button>
                    </div>
                    <ThemePicker value={chatThemeId} onChange={setChatThemeId} columns={3} />
                  </div>

                  {/* Chaff Switch */}
                  <div className="form-section">
                    <div className="m3e-switch-row">
                      <span style={{ fontSize: '0.87rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                        <IconWave size={15} />
                        默认开启哑流量掩护
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={chaffEnabledDefault}
                        className={`m3e-switch ${chaffEnabledDefault ? 'checked' : ''}`}
                        onClick={() => setChaffEnabledDefault((v) => !v)}
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    className="m3e-btn m3e-btn-primary m3e-btn-lg"
                    style={{ width: '100%' }}
                    disabled={creating}
                    onClick={handleCreateRoom}
                  >
                    <IconPlus size={19} />
                    {creating ? '创建中…' : '创建一次性邀请链接'}
                  </button>
                </section>
              </div>
            </OverlayScrollBox>
          </>
        )}
      </div>
    </div>
  );
};

interface ConversationRailItemProps {
  controller: ChatSessionController;
  selected: boolean;
  onSelect: () => void;
}

const ConversationRailItem: React.FC<ConversationRailItemProps> = ({
  controller,
  selected,
  onSelect,
}) => {
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const theme = M3E_THEMES[snap.themeId] ?? M3E_THEMES.sage;
  const dotClass =
    snap.roomState === 'WAITING_GUEST'
      ? 'waiting'
      : !snap.peerOnline && snap.roomState === 'ACTIVE'
        ? 'offline'
        : '';

  return (
    <button
      type="button"
      className={`conv-item ${selected ? 'active' : ''}`}
      onClick={onSelect}
    >
      <div className="conv-orb" style={{ backgroundImage: theme.gradient }}>
        <span>{snap.alias.slice(0, 1).toUpperCase()}</span>
        <span className={`conv-orb-dot ${dotClass}`} />
      </div>
      <div className="conv-meta">
        <div className="conv-title-row">
          <span className="conv-title">{snap.alias}</span>
          <span className="conv-time mono">{formatClock(snap.remainingSec)}</span>
        </div>
        <div className="conv-preview-row">
          <span className="conv-preview">{snap.lastPreview}</span>
          {snap.unreadCount > 0 && (
            <span className="unread-badge">{snap.unreadCount > 99 ? '99+' : snap.unreadCount}</span>
          )}
        </div>
      </div>
    </button>
  );
};

function formatDurationLabel(sec: number): string {
  if (sec < 60) return `${sec} 秒`;
  const mins = Math.round(sec / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hrs = (mins / 60).toFixed(mins % 60 === 0 ? 0 : 1);
  return `${hrs} 小时`;
}

function formatClock(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

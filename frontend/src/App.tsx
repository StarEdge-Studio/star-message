import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AdminConsole } from './components/AdminConsole';
import { BrandLogo } from './components/BrandLogo';
import { ChatRoom } from './components/ChatRoom';
import { DestroyedView } from './components/DestroyedView';
import { IconMoon, IconSun } from './components/Icons';
import { InviteLanding } from './components/InviteLanding';
import { StarPQCSession } from './crypto/session';
import { claimInviteAPI } from './net/client';
import {
  clearUnreadTitleAndNotifications,
  emitPrivacyNotification,
  getInitialNotificationEnabled,
  requestEnableNotifications,
} from './net/notify';
import { ChatSessionController } from './net/sessionController';
import {
  ADMIN_THEME_ID,
  applyThemeToDocument,
  isValidThemeId,
  type ColorMode,
  type ThemeId,
} from './theme/palettes';

interface ParsedInviteFragment {
  inviteToken: string;
  pskB64: string;
  themeId: ThemeId;
}

type PublicScreen =
  | { kind: 'cover' }
  | { kind: 'invite'; invite: ParsedInviteFragment }
  | { kind: 'guest_chat'; controller: ChatSessionController }
  | { kind: 'destroyed'; reason: string };

interface AdminEntryInfo {
  basePath: string;
  authMode: 'secret' | 'oidc';
  providerName: string;
}

function detectAdminConsoleEntry(): AdminEntryInfo | null {
  const meta = document.querySelector('meta[name="star-console"]');
  if (meta?.getAttribute('content') !== '1') return null;
  const cleaned = window.location.pathname.replace(/\/+$/, '');
  if (!cleaned) return null;

  const modeRaw = document.querySelector('meta[name="star-auth-mode"]')?.getAttribute('content');
  const providerRaw = document.querySelector('meta[name="star-oidc-provider"]')?.getAttribute('content');
  return {
    basePath: cleaned,
    authMode: modeRaw === 'oidc' ? 'oidc' : 'secret',
    providerName: providerRaw || 'SSO',
  };
}

function consumeInitialInviteFromHash(): ParsedInviteFragment | null {
  const hash = window.location.hash;
  const match = hash.match(/^#\/j\/([A-Za-z0-9_-]{20,128})\.([A-Za-z0-9_-]{32,64})(?:\.([a-z]+))?$/);
  if (!match) return null;

  const [, inviteToken, pskB64, rawTheme] = match;
  try {
    window.history.replaceState(null, '', '/');
  } catch {
    // Ignore history API restrictions.
  }

  return {
    inviteToken,
    pskB64,
    themeId: isValidThemeId(rawTheme) ? rawTheme : ADMIN_THEME_ID,
  };
}

function detectInitialColorMode(): ColorMode {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export const App: React.FC = () => {
  const [colorMode, setColorMode] = useState<ColorMode>(detectInitialColorMode);
  const [toast, setToast] = useState<string | null>(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(getInitialNotificationEnabled);
  const notificationsEnabledRef = useRef(notificationsEnabled);
  notificationsEnabledRef.current = notificationsEnabled;

  const [adminEntry] = useState<AdminEntryInfo | null>(() => detectAdminConsoleEntry());
  const [initialInvite] = useState<ParsedInviteFragment | null>(() => consumeInitialInviteFromHash());

  const [publicScreen, setPublicScreen] = useState<PublicScreen>(() =>
    initialInvite ? { kind: 'invite', invite: initialInvite } : { kind: 'cover' },
  );

  const [activeThemeId, setActiveThemeId] = useState<ThemeId>(
    () => initialInvite?.themeId ?? ADMIN_THEME_ID,
  );
  const [joiningInvite, setJoiningInvite] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);

  useEffect(() => {
    applyThemeToDocument(activeThemeId, colorMode);
  }, [activeThemeId, colorMode]);

  // Sync guest theme changes (pushed live by Admin via E2EE).
  useEffect(() => {
    if (publicScreen.kind !== 'guest_chat') return;
    const ctrl = publicScreen.controller;
    const sync = () => setActiveThemeId(ctrl.getSnapshot().themeId);
    sync();
    const unsub = ctrl.subscribe(sync);

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!ctrl.getSnapshot().destroyed) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const onPageHide = (e: PageTransitionEvent) => {
      if (!e.persisted) ctrl.disposeLocally();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      unsub();
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [publicScreen]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const toggleColorMode = useCallback(() => {
    setColorMode((m) => (m === 'dark' ? 'light' : 'dark'));
  }, []);

  const handleToggleNotifications = useCallback(() => {
    if (notificationsEnabledRef.current) {
      setNotificationsEnabled(false);
      clearUnreadTitleAndNotifications();
      showToast('已关闭新消息通知');
      return;
    }
    void requestEnableNotifications().then((res) => {
      if (res.ok) {
        setNotificationsEnabled(true);
        showToast('已开启浏览器通知（仅提示有新消息）');
      } else if (res.reason === 'denied') {
        showToast('通知权限已被拦截，请在浏览器站点设置中允许');
      } else {
        showToast('当前环境不支持浏览器系统通知');
      }
    });
  }, [showToast]);

  const handleGuestConfirmJoin = useCallback(async () => {
    if (publicScreen.kind !== 'invite' || joiningInvite) return;
    setJoiningInvite(true);
    setInviteError(null);

    try {
      const { inviteToken, pskB64, themeId } = publicScreen.invite;
      const claimed = await claimInviteAPI(inviteToken);
      const { session, handshakeInit } = StarPQCSession.joinAsGuest(
        claimed.roomId,
        pskB64,
        claimed.adminKemPk,
        claimed.adminX25519Pk,
      );

      const controller = new ChatSessionController({
        roomId: claimed.roomId,
        role: 'guest',
        alias: '星语',
        wsSecret: claimed.guestWsSecret,
        session,
        config: claimed.config,
        initialExpiresAtMs: claimed.expiresAtMs,
        themeId,
        initialHandshakeInit: handshakeInit,
        onDestroyed: (_rid, reason) => {
          setPublicScreen({ kind: 'destroyed', reason });
        },
        onNotice: showToast,
        onIncomingActivity: (_rid, isViewed) => {
          emitPrivacyNotification(notificationsEnabledRef.current, isViewed);
        },
      });

      setPublicScreen({ kind: 'guest_chat', controller });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      setInviteError(
        msg.includes('invalid') || msg.includes('burned') || msg.includes('expired')
          ? '邀请链接无效、已过期或已被使用。'
          : '无法建立连接，请稍后重试。',
      );
    } finally {
      setJoiningInvite(false);
    }
  }, [joiningInvite, publicScreen, showToast]);

  // Invite link takes priority even if opened while on any path; otherwise hidden admin path enters AdminConsole.
  if (adminEntry && !initialInvite) {
    return (
      <>
        <AdminConsole
          adminBasePath={adminEntry.basePath}
          initialAuthMode={adminEntry.authMode}
          initialProviderName={adminEntry.providerName}
          colorMode={colorMode}
          onToggleColorMode={toggleColorMode}
          notificationsEnabled={notificationsEnabled}
          onToggleNotifications={handleToggleNotifications}
          onActiveThemeChange={setActiveThemeId}
          onToast={showToast}
        />
        {toast && (
          <div className="m3e-toast" role="status" aria-live="polite">
            {toast}
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {publicScreen.kind === 'cover' && (
        <div className="m3e-backdrop center-shell">
          <div style={{ position: 'fixed', top: 16, right: 16 }}>
            <button
              type="button"
              className="m3e-icon-btn"
              onClick={toggleColorMode}
              aria-label="切换明暗主题"
            >
              {colorMode === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
            </button>
          </div>
          <div className="center-card m3e-card-elevated" style={{ textAlign: 'center' }}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 18 }}>
              <BrandLogo size={56} />
            </div>
            <h1 className="display-title">星语</h1>
            <p className="subtitle">请通过一次性邀请链接进入对话。</p>
          </div>
        </div>
      )}

      {publicScreen.kind === 'invite' && (
        <InviteLanding
          themeId={activeThemeId}
          colorMode={colorMode}
          onToggleColorMode={toggleColorMode}
          joining={joiningInvite}
          error={inviteError}
          onConfirmJoin={() => void handleGuestConfirmJoin()}
        />
      )}

      {publicScreen.kind === 'guest_chat' && (
        <div className="workspace-shell">
          <div className="workspace-stage">
            <ChatRoom
              controller={publicScreen.controller}
              colorMode={colorMode}
              onToggleColorMode={toggleColorMode}
              notificationsEnabled={notificationsEnabled}
              onToggleNotifications={handleToggleNotifications}
              onToast={showToast}
            />
          </div>
        </div>
      )}

      {publicScreen.kind === 'destroyed' && (
        <DestroyedView
          reason={publicScreen.reason}
          onClose={() => {
            setActiveThemeId(ADMIN_THEME_ID);
            setPublicScreen({ kind: 'cover' });
          }}
        />
      )}

      {toast && (
        <div className="m3e-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </>
  );
};

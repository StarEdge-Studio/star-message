const DEFAULT_TITLE = '星语 · Star Message';
const UNREAD_TITLE = '有新消息 · 星语';
const NOTIFY_TAG = 'star-message-new';

export type NotifyToggleResult =
  | { ok: true; enabled: boolean }
  | { ok: false; reason: 'unsupported' | 'denied' };

const activeNotifications = new Set<Notification>();
let titleDirty = false;
let focusListenersBound = false;

function ensureFocusCleanupListeners(): void {
  if (focusListenersBound || typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  focusListenersBound = true;

  const clearOnActive = () => {
    if (!document.hidden && document.hasFocus()) {
      clearUnreadTitleAndNotifications();
    }
  };
  document.addEventListener('visibilitychange', clearOnActive);
  window.addEventListener('focus', clearOnActive);
}

export function isNotificationSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.Notification === 'function';
}

export function getInitialNotificationEnabled(): boolean {
  if (!isNotificationSupported()) return false;
  return window.Notification.permission === 'granted';
}

/**
 * Requests browser Notification permission on explicit user interaction.
 * Never persists any state to localStorage/sessionStorage.
 */
export async function requestEnableNotifications(): Promise<NotifyToggleResult> {
  if (!isNotificationSupported()) {
    return { ok: false, reason: 'unsupported' };
  }
  if (window.Notification.permission === 'granted') {
    ensureFocusCleanupListeners();
    return { ok: true, enabled: true };
  }
  if (window.Notification.permission === 'denied') {
    return { ok: false, reason: 'denied' };
  }
  try {
    const perm = await window.Notification.requestPermission();
    if (perm === 'granted') {
      ensureFocusCleanupListeners();
      return { ok: true, enabled: true };
    }
    return { ok: false, reason: 'denied' };
  } catch {
    return { ok: false, reason: 'unsupported' };
  }
}

/**
 * Emits a strictly content-free browser notification ("有新消息") so lock screens,
 * OS notification centers, and screen shares never see plaintext, filenames, or aliases.
 */
export function emitPrivacyNotification(
  enabled: boolean,
  isRoomCurrentlyViewed: boolean,
  onClickFocus?: () => void,
): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  ensureFocusCleanupListeners();

  const tabInactive = document.hidden || !document.hasFocus();
  if (tabInactive) {
    document.title = UNREAD_TITLE;
    titleDirty = true;
  }

  // Only fire OS banner when user is away from the tab OR (Admin multi-chat) viewing another room.
  if (!enabled || (!tabInactive && isRoomCurrentlyViewed)) {
    return;
  }
  if (!isNotificationSupported() || window.Notification.permission !== 'granted') {
    return;
  }

  try {
    const opts: NotificationOptions & { renotify?: boolean } = {
      body: '有新消息',
      icon: '/favicon.svg',
      tag: NOTIFY_TAG,
      renotify: true,
      silent: false,
    };
    const n = new window.Notification('星语', opts);
    activeNotifications.add(n);
    n.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore browser focus restrictions.
      }
      onClickFocus?.();
      n.close();
      activeNotifications.delete(n);
    };
    n.onclose = () => {
      activeNotifications.delete(n);
    };
  } catch {
    // Ignore environments where constructing Notification directly is restricted (e.g. certain mobile webviews).
  }
}

/**
 * Closes all open OS notification banners and restores the default document title.
 * Called on tab focus and immediately on session destruction so nothing lingers in OS history.
 */
export function clearUnreadTitleAndNotifications(): void {
  for (const n of activeNotifications) {
    try {
      n.close();
    } catch {
      // Ignore close errors.
    }
  }
  activeNotifications.clear();

  if (titleDirty && typeof document !== 'undefined') {
    document.title = DEFAULT_TITLE;
    titleDirty = false;
  }
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearUnreadTitleAndNotifications, emitPrivacyNotification } from './notify';

describe('Privacy-preserving browser notifications', () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;

  afterEach(() => {
    clearUnreadTitleAndNotifications();
    Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: origDocument, configurable: true, writable: true });
  });

  function installMockEnv(opts: { hidden: boolean; focused: boolean; permission: NotificationPermission }) {
    const created: Array<{ title: string; options?: NotificationOptions; closed: boolean; onclick?: () => void }> = [];

    class MockNotification {
      static permission: NotificationPermission = opts.permission;
      static requestPermission = vi.fn(async () => opts.permission);
      public onclick: (() => void) | null = null;
      public onclose: (() => void) | null = null;
      private record: (typeof created)[number];

      constructor(title: string, options?: NotificationOptions) {
        this.record = { title, options, closed: false };
        created.push(this.record);
      }
      close() {
        this.record.closed = true;
        this.onclose?.();
      }
    }

    const focusSpy = vi.fn();
    const mockWin = {
      Notification: MockNotification,
      focus: focusSpy,
      addEventListener: vi.fn(),
    };
    const mockDoc = {
      hidden: opts.hidden,
      title: '星语 · Star Message',
      hasFocus: () => opts.focused,
      addEventListener: vi.fn(),
    };

    Object.defineProperty(globalThis, 'window', { value: mockWin, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: mockDoc, configurable: true, writable: true });

    return { created, focusSpy, mockDoc };
  }

  it('emits content-free notification when tab is hidden and clears on teardown', () => {
    const { created, mockDoc } = installMockEnv({ hidden: true, focused: false, permission: 'granted' });

    emitPrivacyNotification(true, true);

    expect(mockDoc.title).toBe('有新消息 · 星语');
    expect(created).toHaveLength(1);
    expect(created[0].title).toBe('星语');
    expect(created[0].options?.body).toBe('有新消息');
    expect(created[0].options?.tag).toBe('star-message-new');

    clearUnreadTitleAndNotifications();
    expect(created[0].closed).toBe(true);
    expect(mockDoc.title).toBe('星语 · Star Message');
  });

  it('suppresses notification while user is actively viewing that exact room', () => {
    const { created } = installMockEnv({ hidden: false, focused: true, permission: 'granted' });
    emitPrivacyNotification(true, true);
    expect(created).toHaveLength(0);
  });

  it('emits notification for a background concurrent conversation even when tab is focused', () => {
    const { created } = installMockEnv({ hidden: false, focused: true, permission: 'granted' });
    emitPrivacyNotification(true, false);
    expect(created).toHaveLength(1);
    expect(created[0].options?.body).toBe('有新消息');
  });
});

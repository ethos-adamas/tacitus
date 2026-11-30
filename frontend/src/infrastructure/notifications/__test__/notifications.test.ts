import { afterEach, describe, expect, it, vi } from 'vitest';

const { isTauriMock } = vi.hoisted(() => ({
  isTauriMock: vi.fn(() => false),
}));

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: isTauriMock,
}));

import {
  DESKTOP_NOTIFICATION_AUTO_CLOSE_MS,
  SW_NOTIFICATION_CLICK_MESSAGE,
  listenForServiceWorkerNotificationClicks,
  notificationSoundSupported,
  shouldNotify,
  showGroupNotification,
  showMessageNotification,
} from '../notifications';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';

describe('notifiche', () => {
  afterEach(() => {
    isTauriMock.mockReset();
    isTauriMock.mockReturnValue(false);
  });

  it('notifica soltanto quando abilitate e Tacitus non è in primo piano', () => {
    // Given
    const enabled = true;

    // When
    const hidden = shouldNotify(enabled, 'hidden', false);
    const visible = shouldNotify(enabled, 'visible', true);

    // Then
    expect(hidden).toBe(true);
    expect(visible).toBe(false);
    expect(shouldNotify(false, 'hidden', false)).toBe(false);
  });

  it('non duplica notifiche locali in PWA standalone quando la vista è visibile', () => {
    // Given
    const originalMatchMedia = window.matchMedia;
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true })),
    );

    // When
    const visibleUnfocused = shouldNotify(true, 'visible', false);
    const hidden = shouldNotify(true, 'hidden', false);

    // Then
    expect(visibleUnfocused).toBe(false);
    expect(hidden).toBe(true);

    vi.stubGlobal('matchMedia', originalMatchMedia);
  });

  it('abilita il suono desktop soltanto fuori da Tauri mobile', () => {
    // Given
    isTauriMock.mockReturnValue(false);

    // When / Then
    expect(notificationSoundSupported()).toBe(true);

    // Given
    isTauriMock.mockReturnValue(true);

    // When / Then
    expect(notificationSoundSupported()).toBe(false);
  });

  it('mostra notifiche generiche anche per i gruppi, apre la chat al click e si chiude automaticamente dopo 5s', async () => {
    // Given
    vi.useFakeTimers();
    const closeMock = vi.fn();
    const focusMock = vi.spyOn(window, 'focus').mockImplementation(() => {});
    const created: Array<{
      title: string;
      options: NotificationOptions | undefined;
      instance: {
        close: ReturnType<typeof vi.fn>;
        onclick: (() => void) | null;
        onclose: (() => void) | null;
      };
    }> = [];
    class FakeNotification {
      close = closeMock;
      onclick: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(title: string, options?: NotificationOptions) {
        created.push({ title, options, instance: this });
      }
    }
    vi.stubGlobal('Notification', FakeNotification);
    const onGroupClick = vi.fn();
    const onContactClick = vi.fn();
    const groupId = parseGroupId('22222-22222-22222-22222-222222');
    const contactId = parseTacitusId('33333-33333-33333-33333-333333');

    try {
      // When: notifica gruppo (deve essere completamente generica e chiudersi da sola)
      await showGroupNotification(groupId, onGroupClick);

      // Then
      expect(created[0].title).toBe('Tacitus');
      expect(created[0].options).toEqual({
        body: 'Hai ricevuto un nuovo messaggio',
        tag: 'tacitus-new-message',
      });
      vi.advanceTimersByTime(DESKTOP_NOTIFICATION_AUTO_CLOSE_MS);
      expect(closeMock).toHaveBeenCalledTimes(1);

      // When: click su notifica 1-a-1 -> porta il focus, apre la chat e chiude
      closeMock.mockClear();
      await showMessageNotification(contactId, onContactClick);
      created[1].instance.onclick?.();

      // Then
      expect(focusMock).toHaveBeenCalledTimes(1);
      expect(onContactClick).toHaveBeenCalledTimes(1);
      expect(closeMock).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(DESKTOP_NOTIFICATION_AUTO_CLOSE_MS);
      expect(closeMock).toHaveBeenCalledTimes(1);
    } finally {
      focusMock.mockRestore();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('ascolta i messaggi di click notifica provenienti dal Service Worker', () => {
    // Given
    const listeners = new Set<(event: MessageEvent) => void>();
    const originalServiceWorker = navigator.serviceWorker;
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        addEventListener: (_type: string, cb: (event: MessageEvent) => void) =>
          listeners.add(cb),
        removeEventListener: (
          _type: string,
          cb: (event: MessageEvent) => void,
        ) => listeners.delete(cb),
      },
    });
    const onClick = vi.fn();
    const stop = listenForServiceWorkerNotificationClicks(onClick);

    try {
      // When
      listeners.forEach(cb =>
        cb(new MessageEvent('message', { data: { type: 'altro' } })),
      );
      listeners.forEach(cb =>
        cb(
          new MessageEvent('message', {
            data: { type: SW_NOTIFICATION_CLICK_MESSAGE },
          }),
        ),
      );

      // Then
      expect(onClick).toHaveBeenCalledTimes(1);
      stop();
      expect(listeners.size).toBe(0);
    } finally {
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: originalServiceWorker,
      });
    }
  });
});

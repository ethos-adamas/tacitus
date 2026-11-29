import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { relayConnesso, relayDisconnesso } from '../../store/eventi';
import { createTestStore } from '../../store/store';
import { useNotifications } from '../useNotifications';

const {
  listenForNotificationClicksMock,
  notificationPermissionMock,
  notificationSoundEnabledMock,
  notificationSoundSupportedMock,
  notificationsEnabledMock,
} = vi.hoisted(() => ({
  listenForNotificationClicksMock: vi.fn(),
  notificationPermissionMock: vi.fn(),
  notificationSoundEnabledMock: vi.fn(),
  notificationSoundSupportedMock: vi.fn(),
  notificationsEnabledMock: vi.fn(),
}));

vi.mock('../../../infrastructure/notifications/notifications', () => ({
  listenForNotificationClicks: listenForNotificationClicksMock,
  notificationPermission: notificationPermissionMock,
  notificationSoundSupported: notificationSoundSupportedMock,
  notificationsEnabled: notificationsEnabledMock,
  requestNotificationPermission: vi.fn(),
  saveNotificationsEnabled: vi.fn(),
}));

vi.mock('../../../infrastructure/notifications/notificationSound', () => ({
  notificationSoundEnabled: notificationSoundEnabledMock,
  playNotificationSound: vi.fn(),
  saveNotificationSoundEnabled: vi.fn(),
}));

const Probe = () => {
  useNotifications();
  return null;
};

describe('inizializzazione notifiche', () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  it('carica abilitazione notifiche e suono da localStorage su desktop', async () => {
    // Given
    notificationPermissionMock.mockResolvedValue('granted');
    notificationsEnabledMock.mockReturnValue(true);
    notificationSoundSupportedMock.mockReturnValue(true);
    notificationSoundEnabledMock.mockReturnValue(true);
    listenForNotificationClicksMock.mockResolvedValue(() => undefined);
    const store = createTestStore();

    // When
    render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    );

    // Then
    await waitFor(() =>
      expect(store.getState().notifiche).toEqual({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: true,
        vapidPublicKey: null,
        pushStato: 'inattiva',
        pushErrore: null,
      }),
    );
  });

  it('disattiva suonoAbilitato su Tauri mobile anche se presente in storage', async () => {
    // Given
    notificationPermissionMock.mockResolvedValue('granted');
    notificationsEnabledMock.mockReturnValue(true);
    notificationSoundSupportedMock.mockReturnValue(false);
    notificationSoundEnabledMock.mockReturnValue(true);
    listenForNotificationClicksMock.mockResolvedValue(() => undefined);
    const store = createTestStore();

    // When
    render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    );

    // Then
    await waitFor(() =>
      expect(store.getState().notifiche).toEqual({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: false,
        vapidPublicKey: null,
        pushStato: 'inattiva',
        pushErrore: null,
      }),
    );
  });

  it('risincronizza automaticamente la Web Push subscription su relayConnesso e riconnessione', async () => {
    // Given
    const vapidKeyBytes = new Uint8Array(65);
    vapidKeyBytes[0] = 0x04;
    vapidKeyBytes.fill(0x21, 1);
    const vapidPublicKey = toBase64Url(vapidKeyBytes);
    const p256dhBytes = new Uint8Array(65);
    p256dhBytes[0] = 0x04;
    p256dhBytes.fill(0x22, 1);
    const authBytes = new Uint8Array(16).fill(0x23);

    const subscription = {
      endpoint: 'https://push.example.test/reconnect',
      options: { applicationServerKey: vapidKeyBytes.buffer },
      getKey: vi.fn((name: 'p256dh' | 'auth') =>
        name === 'p256dh' ? p256dhBytes.buffer : authBytes.buffer,
      ),
      unsubscribe: vi.fn(async () => true),
    };
    const registration = {
      pushManager: {
        getSubscription: vi.fn(async () => subscription),
        subscribe: vi.fn(),
      },
    };
    const originalServiceWorker = Object.getOwnPropertyDescriptor(
      navigator,
      'serviceWorker',
    );
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: vi.fn(async () => registration),
        getRegistration: vi.fn(async () => registration),
        ready: Promise.resolve(registration),
      },
    });
    vi.stubGlobal('PushManager', function FakePushManager() {});
    vi.stubGlobal('Notification', { permission: 'granted' });

    const iscriviPush = vi.fn();
    const relay: RelayCommands = {
      abbandonaGruppo: vi.fn(),
      aggiungiContatto: vi.fn(),
      annullaIntento: vi.fn(),
      annullaInvitoGruppo: vi.fn(),
      bloccaContatto: vi.fn(),
      disiscriviPush: vi.fn(),
      eliminaGruppo: vi.fn(),
      inviaHandshake: vi.fn(),
      inviaInvitoGruppo: vi.fn(),
      inviaMessaggio: vi.fn(),
      inviaMessaggioGruppo: vi.fn(),
      inviaPairwiseGruppo: vi.fn(),
      iscriviPush,
      rimuoviContatto: vi.fn(),
      rimuoviMembroGruppo: vi.fn(),
      rispondiInvitoGruppo: vi.fn(),
      sbloccaContatto: vi.fn(),
      sincronizzaRiconnessioni: vi.fn(),
      uniscitiAlGruppo: vi.fn(),
    };
    registraRelay(relay);

    notificationPermissionMock.mockResolvedValue('granted');
    notificationsEnabledMock.mockReturnValue(true);
    notificationSoundSupportedMock.mockReturnValue(true);
    notificationSoundEnabledMock.mockReturnValue(false);
    listenForNotificationClicksMock.mockResolvedValue(() => undefined);
    const store = createTestStore();

    render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    );

    await waitFor(() =>
      expect(store.getState().notifiche.abilitate).toBe(true),
    );

    try {
      // When: prima connessione con vapidPublicKey
      store.dispatch(relayConnesso({ vapidPublicKey }));

      // Then
      await waitFor(() => expect(iscriviPush).toHaveBeenCalledTimes(1));
      expect(iscriviPush).toHaveBeenCalledWith(
        'https://push.example.test/reconnect',
        {
          p256dh: toBase64Url(p256dhBytes),
          auth: toBase64Url(authBytes),
        },
      );
      expect(store.getState().notifiche.pushStato).toBe('attiva');

      // When: disconnessione e successiva riconnessione
      store.dispatch(relayDisconnesso());
      store.dispatch(relayConnesso({ vapidPublicKey }));

      // Then
      await waitFor(() => expect(iscriviPush).toHaveBeenCalledTimes(2));
      expect(store.getState().notifiche.pushStato).toBe('attiva');
    } finally {
      rimuoviRelay(relay);
      if (originalServiceWorker) {
        Object.defineProperty(
          navigator,
          'serviceWorker',
          originalServiceWorker,
        );
      } else {
        Reflect.deleteProperty(navigator, 'serviceWorker');
      }
      vi.unstubAllGlobals();
    }
  });
});

import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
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
      }),
    );
  });
});

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { isTauriMock, startCheckMock, forceReloadMock } = vi.hoisted(() => ({
  isTauriMock: vi.fn(() => false),
  startCheckMock: vi.fn(),
  forceReloadMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: isTauriMock,
}));

vi.mock('../application/hooks/useIdentitaLocale', () => ({
  useIdentitaLocale: vi.fn(),
}));

vi.mock('../application/hooks/useRelayConnection', () => ({
  useRelayConnection: vi.fn(),
}));

vi.mock('../application/hooks/useTheme', () => ({
  useTheme: vi.fn(),
}));

vi.mock('../application/hooks/useNotifications', () => ({
  useNotifications: vi.fn(),
}));

vi.mock('../ui/ApplicationView', () => ({
  default: () => <div data-testid="app-view" />,
}));

vi.mock('../infrastructure/version/appVersionCheck', () => ({
  startAppVersionCheck: startCheckMock,
  forceCacheBustingReload: forceReloadMock,
}));

import App from '../App';

describe('App version check integration', () => {
  const originalDev = import.meta.env.DEV;

  beforeEach(() => {
    isTauriMock.mockReturnValue(false);
    startCheckMock.mockReset();
    startCheckMock.mockReturnValue(vi.fn());
    forceReloadMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    (import.meta.env as { DEV: boolean }).DEV = originalDev;
    vi.restoreAllMocks();
  });

  it('non avvia il controllo versione in modalità dev', () => {
    // Given
    (import.meta.env as { DEV: boolean }).DEV = true;

    // When
    render(<App />);

    // Then
    expect(startCheckMock).not.toHaveBeenCalled();
  });

  it('non avvia il controllo versione in ambiente Tauri nativo', () => {
    // Given
    (import.meta.env as { DEV: boolean }).DEV = false;
    isTauriMock.mockReturnValue(true);

    // When
    render(<App />);

    // Then
    expect(startCheckMock).not.toHaveBeenCalled();
  });

  it('avvia il controllo versione in browser di produzione e apre UpdateRequiredDialog sul fallback', () => {
    // Given
    (import.meta.env as { DEV: boolean }).DEV = false;
    isTauriMock.mockReturnValue(false);
    const stopCheck = vi.fn();
    let triggerFallback: (() => void) | undefined;
    startCheckMock.mockImplementation(
      (options: { onFallbackRequired: () => void }) => {
        triggerFallback = options.onFallbackRequired;
        return stopCheck;
      },
    );

    // When
    const { unmount } = render(<App />);

    // Then: startAppVersionCheck avviato con __APP_BUILD_ID__
    expect(startCheckMock).toHaveBeenCalledTimes(1);
    expect(startCheckMock.mock.calls[0][0].currentBuildId).toBe(
      __APP_BUILD_ID__,
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    // When: scatta il fallback anti-loop
    act(() => {
      triggerFallback?.();
    });

    // Then: verifica apertura dialog e reload cache-busting
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(
      screen.getByRole('heading', { name: 'Nuova versione disponibile' }),
    ).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Aggiorna ora' }));
    expect(forceReloadMock).toHaveBeenCalledTimes(1);

    unmount();
    expect(stopCheck).toHaveBeenCalledTimes(1);
  });
});

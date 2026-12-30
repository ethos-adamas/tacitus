import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { startCheckMock, forceReloadMock } = vi.hoisted(() => ({
  startCheckMock: vi.fn(),
  forceReloadMock: vi.fn(),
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

  it('avvia il controllo versione in browser di produzione e apre UpdateRequiredDialog sul fallback', async () => {
    // Given
    (import.meta.env as { DEV: boolean }).DEV = false;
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
    // La ricarica segue il salvataggio asincrono delle ultime modifiche.
    await waitFor(() => expect(forceReloadMock).toHaveBeenCalledTimes(1));

    unmount();
    expect(stopCheck).toHaveBeenCalledTimes(1);
  });
});

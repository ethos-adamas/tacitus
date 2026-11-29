import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import type { ReactNode } from 'react';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { createTestStore } from '../../store/store';
import { useGestioneIdentitaLocale } from '../useIdentitaLocale';

const { clearLocalDataMock, unsubscribeWebPushMock, webPushSupportedMock } =
  vi.hoisted(() => ({
    clearLocalDataMock: vi.fn(async () => undefined),
    unsubscribeWebPushMock: vi.fn(),
    webPushSupportedMock: vi.fn(() => true),
  }));

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  clearLocalData: clearLocalDataMock,
  loadIdentity: vi.fn(),
  loadState: vi.fn(),
  resetLegacyData: vi.fn(),
  saveIdentity: vi.fn(),
}));

vi.mock('../../../infrastructure/notifications/webPush', () => ({
  unsubscribeWebPush: unsubscribeWebPushMock,
  webPushSupported: webPushSupportedMock,
}));

const aliceId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('useGestioneIdentitaLocale', () => {
  afterEach(() => {
    cleanup();
    rimuoviIdentitaLocale();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('disiscrive Web Push in best-effort prima di cancellare i dati locali', async () => {
    // Given
    memorizzaIdentitaLocale({
      provider: 'native',
      nickname: 'alice',
      publicKey: new Uint8Array(32).fill(1),
      tacitusId: aliceId,
    });
    const disiscriviPush = vi.fn();
    const relay: RelayCommands = {
      abbandonaGruppo: vi.fn(),
      aggiungiContatto: vi.fn(),
      annullaIntento: vi.fn(),
      annullaInvitoGruppo: vi.fn(),
      bloccaContatto: vi.fn(),
      disiscriviPush,
      eliminaGruppo: vi.fn(),
      inviaHandshake: vi.fn(),
      inviaInvitoGruppo: vi.fn(),
      inviaMessaggio: vi.fn(),
      inviaMessaggioGruppo: vi.fn(),
      inviaPairwiseGruppo: vi.fn(),
      iscriviPush: vi.fn(),
      rimuoviContatto: vi.fn(),
      rimuoviMembroGruppo: vi.fn(),
      rispondiInvitoGruppo: vi.fn(),
      sbloccaContatto: vi.fn(),
      sincronizzaRiconnessioni: vi.fn(),
      uniscitiAlGruppo: vi.fn(),
    };
    registraRelay(relay);
    webPushSupportedMock.mockReturnValue(true);
    unsubscribeWebPushMock.mockImplementation(
      async (sendUnsubscribe: (endpoint: string) => void) => {
        sendUnsubscribe('https://push.example.test/wipe');
      },
    );
    const reloadMock = vi.fn();
    vi.stubGlobal('location', { reload: reloadMock });
    const store = createTestStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useGestioneIdentitaLocale(), {
      wrapper,
    });

    try {
      // When
      await result.current.cancella();

      // Then
      expect(unsubscribeWebPushMock).toHaveBeenCalledTimes(1);
      expect(disiscriviPush).toHaveBeenCalledWith(
        'https://push.example.test/wipe',
      );
      expect(clearLocalDataMock).toHaveBeenCalledTimes(1);
      expect(reloadMock).toHaveBeenCalledTimes(1);
    } finally {
      rimuoviRelay(relay);
    }
  });
});

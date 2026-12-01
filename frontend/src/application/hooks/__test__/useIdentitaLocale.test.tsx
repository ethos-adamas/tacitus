import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import type { ReactNode } from 'react';
import type { GroupId } from '../../../domain/gruppi';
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
import { sessioniGruppoAttive } from '../../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../../infrastructure/secure-session/sessioniSicureAttive';
import { createTestStore } from '../../store/store';
import {
  useGestioneIdentitaLocale,
  useIdentitaLocale,
} from '../useIdentitaLocale';

const {
  clearLocalDataMock,
  loadIdentityMock,
  loadStateMock,
  resetLegacyDataMock,
  unsubscribeWebPushMock,
  webPushSupportedMock,
} = vi.hoisted(() => ({
  clearLocalDataMock: vi.fn(async () => undefined),
  loadIdentityMock: vi.fn(),
  loadStateMock: vi.fn(),
  resetLegacyDataMock: vi.fn(async () => undefined),
  unsubscribeWebPushMock: vi.fn(),
  webPushSupportedMock: vi.fn(() => true),
}));

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  clearLocalData: clearLocalDataMock,
  loadAppLockRecord: vi.fn(async () => undefined),
  loadIdentity: loadIdentityMock,
  loadState: loadStateMock,
  resetLegacyData: resetLegacyDataMock,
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
      annullaRichiestaContatto: vi.fn(),
      bloccaContatto: vi.fn(),
      disiscriviPush,
      eliminaGruppo: vi.fn(),
      inviaHandshake: vi.fn(),
      inviaInvitoGruppo: vi.fn(),
      inviaMessaggio: vi.fn(),
      inviaMessaggioGruppo: vi.fn(),
      inviaPairwiseGruppo: vi.fn(),
      inviaRichiestaContatto: vi.fn(),
      iscriviPush: vi.fn(),
      rimuoviContatto: vi.fn(),
      rimuoviMembroGruppo: vi.fn(),
      rispondiInvitoGruppo: vi.fn(),
      rispondiRichiestaContatto: vi.fn(),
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
      const clearSecureSpy = vi.spyOn(sessioniSicureAttive, 'eliminaTutte');
      const clearGroupSpy = vi.spyOn(sessioniGruppoAttive, 'eliminaTutti');
      await result.current.cancella();

      // Then
      expect(unsubscribeWebPushMock).toHaveBeenCalledTimes(1);
      expect(disiscriviPush).toHaveBeenCalledWith(
        'https://push.example.test/wipe',
      );
      expect(clearSecureSpy).toHaveBeenCalledTimes(1);
      expect(clearGroupSpy).toHaveBeenCalledTimes(1);
      expect(clearLocalDataMock).toHaveBeenCalledTimes(1);
      expect(reloadMock).toHaveBeenCalledTimes(1);
      clearSecureSpy.mockRestore();
      clearGroupSpy.mockRestore();
    } finally {
      rimuoviRelay(relay);
    }
  });

  it('ripristina sessioniSicure e sessioniGruppo da loadState prima che identitaLocale diventi pronta', async () => {
    // Given
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const reactivateId = parseTacitusId('4G4DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC' as GroupId;
    const identity = {
      provider: 'native' as const,
      nickname: 'alice',
      publicKey: new Uint8Array(32).fill(1),
      tacitusId: aliceId,
    };
    loadIdentityMock.mockResolvedValue(identity);
    loadStateMock.mockResolvedValue({
      conversazioni: {
        perContatto: {
          [bobId]: { tacitusId: bobId, bozza: '', messaggi: [], nonLetti: 0 },
          [reactivateId]: {
            tacitusId: reactivateId,
            bozza: '',
            messaggi: [],
            nonLetti: 0,
          },
        },
      },
      relazioni: {
        blocchi: {},
        intenti: {},
        contatti: {
          [bobId]: { tacitusId: bobId, nickname: 'bob' },
          [reactivateId]: { tacitusId: reactivateId, nickname: 'stale' },
        },
        relazioni: {
          [bobId]: { tacitusId: bobId, stato: 'attiva', offlineCapable: true },
          [reactivateId]: {
            tacitusId: reactivateId,
            stato: 'da-riattivare',
            offlineCapable: true,
          },
        },
      },
      gruppi: {
        perGruppo: {
          [groupId]: {
            groupId,
            nome: 'Squadra',
            creatoreId: aliceId,
            stato: 'attivo',
            epocaCorrente: 1,
            certificatoMembro: {
              creatoreNickname: 'alice',
              creatorePublicKey: 'pk',
              epoca: 1,
              firma: 'sig',
            },
            membri: {
              [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
              [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
            },
            invitatiInAttesa: {},
            revoche: {},
            messaggi: [],
            bozza: '',
            nonLetti: 0,
          },
        },
      },
      sessioniSicure: {
        [bobId]: '{"version":1}',
        [reactivateId]: '{"version":1}',
      },
      sessioniGruppo: {
        [groupId]: {
          pairwise: {},
          senderKey: '{"version":1}',
          distributedKeyIds: { [bobId]: 'k1' },
          receiverKeys: {},
          lastSyncedPeers: [bobId],
        },
      },
    });
    const secureRestoreSpy = vi
      .spyOn(sessioniSicureAttive, 'ripristinaStati')
      .mockReturnValue([bobId]);
    const groupRestoreSpy = vi
      .spyOn(sessioniGruppoAttive, 'ripristinaStati')
      .mockReturnValue([groupId]);
    const store = createTestStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );

    // When
    renderHook(() => useIdentitaLocale(), { wrapper });

    // Then
    await waitFor(() => {
      expect(store.getState().identitaLocale.stato).toBe('pronta');
    });
    expect(secureRestoreSpy).toHaveBeenCalledWith(identity, {
      [bobId]: '{"version":1}',
    });
    expect(groupRestoreSpy).toHaveBeenCalledTimes(1);
    expect(store.getState().sessioniSicure[bobId]).toBe('pronta');
    expect(store.getState().sessioniSicure[reactivateId]).toBe('assente');
    expect(store.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
    secureRestoreSpy.mockRestore();
    groupRestoreSpy.mockRestore();
  });
});

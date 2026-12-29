import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import type { ReactNode } from 'react';
import { initProtocolForTest } from '../../../infrastructure/protocol/initProtocolForTest';
import { verifyNicknameUpdate } from '../../../infrastructure/protocol/protocolAdapter';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
import type { GroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  leggiIdentitaLocale,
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
import {
  createIdentity,
  type BrowserIdentity,
  type LocalIdentity,
} from '../../../infrastructure/identity/identityProvider';
import { createTestStore } from '../../store/store';
import {
  chatFissataAlternata,
  chatFissateSincronizzateApplicate,
} from '../../store/chatFissateSlice';
import { relayConnesso, relayDisconnesso } from '../../store/eventi';
import { gruppoCreato } from '../../store/gruppiSlice';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import {
  useGestioneIdentitaLocale,
  useIdentitaLocale,
} from '../useIdentitaLocale';

const {
  annullaAlbumGruppoMock,
  annullaFileMock,
  clearLocalDataMock,
  enqueueStateSaveMock,
  loadIdentityMock,
  loadStateMock,
  resetLegacyDataMock,
  saveIdentityMock,
  saveMergedIdentityMock,
  savePendingMigrationMock,
  unsubscribeWebPushMock,
  webPushSupportedMock,
} = vi.hoisted(() => ({
  annullaAlbumGruppoMock: vi.fn(),
  annullaFileMock: vi.fn(),
  clearLocalDataMock: vi.fn(async () => undefined),
  enqueueStateSaveMock: vi.fn(
    async (_identity: LocalIdentity, _state: unknown) => undefined,
  ),
  loadIdentityMock: vi.fn(),
  loadStateMock: vi.fn(),
  resetLegacyDataMock: vi.fn(async () => undefined),
  saveIdentityMock: vi.fn(async (_identity: LocalIdentity) => undefined),
  saveMergedIdentityMock:
    vi.fn<
      typeof import('../../../infrastructure/persistence/localPersistence').saveMergedIdentity
    >(),
  savePendingMigrationMock: vi.fn(async () => undefined),
  unsubscribeWebPushMock: vi.fn(),
  webPushSupportedMock: vi.fn(() => true),
}));

vi.mock('../../album/trasferimentiAlbumGruppo', async () => {
  const actual = await vi.importActual<
    typeof import('../../album/trasferimentiAlbumGruppo')
  >('../../album/trasferimentiAlbumGruppo');
  return {
    ...actual,
    annullaAlbumGruppo: annullaAlbumGruppoMock,
  };
});

vi.mock('../../files/trasferimentiFile', async () => {
  const actual = await vi.importActual<
    typeof import('../../files/trasferimentiFile')
  >('../../files/trasferimentiFile');
  return {
    ...actual,
    annullaFile: annullaFileMock,
  };
});

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  clearLocalData: clearLocalDataMock,
  enqueueStateSave: enqueueStateSaveMock,
  loadAppLockRecord: vi.fn(async () => undefined),
  loadIdentity: loadIdentityMock,
  loadState: loadStateMock,
  resetLegacyData: resetLegacyDataMock,
  rewrapEncryptedState: vi.fn(async () => undefined),
  saveIdentity: saveIdentityMock,
  saveMergedIdentity: saveMergedIdentityMock,
  savePendingMigration: savePendingMigrationMock,
  updateStoredIdentityNickname: vi.fn(async (newNickname: string) => {
    const stored = await loadIdentityMock();
    if (!stored) return undefined;
    const normalized = newNickname.trim().toLowerCase();
    const updated = {
      ...stored,
      ...(stored.identityNickname ? {} : { identityNickname: stored.nickname }),
      nickname: normalized,
    };
    await saveIdentityMock(updated);
    return updated;
  }),
}));

vi.mock('../../../infrastructure/notifications/webPush', () => ({
  unsubscribeWebPush: unsubscribeWebPushMock,
  webPushSupported: webPushSupportedMock,
}));

const aliceId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('useGestioneIdentitaLocale', () => {
  beforeAll(() => {
    initProtocolForTest();
  });

  afterEach(() => {
    cleanup();
    rimuoviIdentitaLocale();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('disiscrive Web Push in best-effort prima di cancellare i dati locali', async () => {
    // Given
    memorizzaIdentitaLocale({
      provider: 'browser',
      nickname: 'alice',
      publicKey: new Uint8Array(32).fill(1),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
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
      provider: 'browser' as const,
      nickname: 'alice',
      publicKey: new Uint8Array(32).fill(1),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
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
    expect(secureRestoreSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        ...identity,
        deviceId: expect.any(String),
        identityNickname: 'alice',
        label: expect.any(String),
      }),
      {
        [bobId]: '{"version":1}',
      },
    );
    expect(groupRestoreSpy).toHaveBeenCalledTimes(1);
    expect(store.getState().sessioniSicure[bobId]).toBe('pronta');
    expect(store.getState().sessioniSicure[reactivateId]).toBe('assente');
    expect(store.getState().gruppi.prontiPerGruppo[groupId]).toBe(true);
    secureRestoreSpy.mockRestore();
    groupRestoreSpy.mockRestore();
  });

  it('idrata outbox e stato sync dispositivi persistiti al caricamento', async () => {
    // Given
    const bobId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const identity = {
      provider: 'browser' as const,
      nickname: 'alice',
      identityNickname: 'alice',
      tacitusId: aliceId,
      publicKey: new Uint8Array(65).fill(1),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
      deviceId: 'dev_a1b2',
      label: 'Browser',
    } as BrowserIdentity;
    loadIdentityMock.mockResolvedValueOnce(identity);
    loadStateMock.mockResolvedValueOnce({
      conversazioni: { perContatto: {} },
      relazioni: { blocchi: {}, contatti: {}, intenti: {}, relazioni: {} },
      outbox: [
        {
          id: 'out-1',
          kind: 'contatto.messaggio' as const,
          contattoId: bobId,
          testo: 'messaggio offline',
          creatoIl: 1234,
        },
      ],
      syncDispositivi: {
        vettoreSync: { dev_a1b2: 4 },
        hlc: { wallMs: 5000, counter: 1, deviceId: 'dev_a1b2' },
        logSync: [
          {
            originDeviceId: 'dev_a1b2',
            seq: 4,
            hlc: { wallMs: 5000, counter: 1, deviceId: 'dev_a1b2' },
            op: {
              kind: 'lettura.avanza',
              scopeKind: 'contatto',
              scopeId: bobId,
              lettoFinoA: 1234,
            },
          },
        ],
        ultimoSyncIl: 5000,
      },
    });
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
    expect(store.getState().outbox.items).toHaveLength(1);
    expect(store.getState().outbox.items[0].id).toBe('out-1');
    expect(store.getState().dispositivi.vettoreSync).toEqual({ dev_a1b2: 4 });
    expect(store.getState().dispositivi.ultimoSyncIl).toBe(5000);
  });

  it('migraSuDispositivoCollegato preserva attivi i gruppi appartenenti al Tacitus ID target e marca rimossi quelli solo sorgente', async () => {
    // Given
    const targetId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const sourceIdentity: BrowserIdentity = {
      provider: 'browser',
      nickname: 'source_alice',
      identityNickname: 'source_alice',
      tacitusId: aliceId,
      publicKey: new Uint8Array(65).fill(1),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
      deviceId: 'dev_src1',
      label: 'Browser',
    };
    const targetIdentity: BrowserIdentity = {
      provider: 'browser',
      nickname: 'target_bob',
      identityNickname: 'target_bob',
      tacitusId: targetId,
      publicKey: new Uint8Array(65).fill(2),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
      deviceId: 'dev_tgt1',
      label: 'Browser',
    };
    const sharedGroupId = 'grp_shared_1111111111111111' as GroupId;
    const sourceOnlyGroupId = 'grp_source_2222222222222222' as GroupId;
    const store = createTestStore();
    memorizzaIdentitaLocale(sourceIdentity);
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: sourceIdentity.nickname,
        tacitusId: sourceIdentity.tacitusId,
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId: sharedGroupId,
        nome: 'Gruppo condiviso',
        creatoreId: aliceId,
        stato: 'attivo',
        epocaCorrente: 1,
        membri: {
          [aliceId]: {
            tacitusId: aliceId,
            nickname: 'source_alice',
            epoca: 1,
          },
          [targetId]: {
            tacitusId: targetId,
            nickname: 'target_bob',
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
        certificatoMembro: {
          creatoreNickname: 'source_alice',
          creatorePublicKey: 'AAAA',
          epoca: 1,
          firma: 'sig-shared',
        },
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId: sourceOnlyGroupId,
        nome: 'Gruppo solo sorgente',
        creatoreId: aliceId,
        stato: 'attivo',
        epocaCorrente: 1,
        membri: {
          [aliceId]: {
            tacitusId: aliceId,
            nickname: 'source_alice',
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
        certificatoMembro: {
          creatoreNickname: 'source_alice',
          creatorePublicKey: 'AAAA',
          epoca: 1,
          firma: 'sig-source',
        },
      }),
    );
    loadStateMock.mockResolvedValue({});
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useGestioneIdentitaLocale(), {
      wrapper,
    });

    // When
    await result.current.migraSuDispositivoCollegato(targetIdentity);

    // Then
    expect(store.getState().gruppi.perGruppo[sharedGroupId].stato).toBe(
      'attivo',
    );
    expect(store.getState().gruppi.perGruppo[sourceOnlyGroupId].stato).toBe(
      'rimosso',
    );
    expect(saveMergedIdentityMock).toHaveBeenCalledTimes(1);
    const [target, snapshot, migration] = saveMergedIdentityMock.mock.calls[0];
    expect(target.tacitusId).toBe(targetId);
    expect(migration.sorgenteTacitusId).toBe(aliceId);
    expect(snapshot.gruppi?.perGruppo[sharedGroupId].stato).toBe('attivo');
    expect(snapshot.gruppi?.perGruppo[sourceOnlyGroupId].stato).toBe('rimosso');
    expect(savePendingMigrationMock).not.toHaveBeenCalled();
    expect(enqueueStateSaveMock).not.toHaveBeenCalled();
  });

  it('cambiaNickname valida, richiede rete, firma con updatedAt monotono, aggiorna storage/Redux/gruppi e mostra toast', async () => {
    // Given: identità reale browser e gruppo locale in cui l'utente è membro
    let storedIdentity = (await createIdentity('alice')) as BrowserIdentity;
    loadIdentityMock.mockImplementation(async () => storedIdentity);
    saveIdentityMock.mockImplementation(async next => {
      storedIdentity = next as BrowserIdentity;
    });
    memorizzaIdentitaLocale(storedIdentity);

    const groupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC' as GroupId;
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: storedIdentity.nickname,
        tacitusId: storedIdentity.tacitusId,
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Squadra',
        creatoreId: storedIdentity.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'alice',
          creatoreIdentityNickname: 'alice',
          creatorePublicKey: 'pk',
          epoca: 1,
          firma: 'sig',
        },
        membri: {
          [storedIdentity.tacitusId]: {
            tacitusId: storedIdentity.tacitusId,
            nickname: 'alice',
            epoca: 1,
          },
          [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    const aggiornaNickname = vi.fn(
      async (nickname: string, updatedAt: number, signature: Uint8Array) => {
        expect(
          verifyNicknameUpdate(
            storedIdentity.tacitusId,
            nickname,
            BigInt(updatedAt),
            storedIdentity.publicKey,
            signature,
          ),
        ).toBe(nickname);
        return { nickname, updatedAt };
      },
    );
    const relay: RelayCommands = {
      abbandonaGruppo: vi.fn(),
      aggiungiContatto: vi.fn(),
      aggiornaNickname,
      annullaIntento: vi.fn(),
      annullaInvitoGruppo: vi.fn(),
      annullaRichiestaContatto: vi.fn(),
      bloccaContatto: vi.fn(),
      disiscriviPush: vi.fn(),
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

    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useGestioneIdentitaLocale(), {
      wrapper,
    });

    try {
      // When / Then: offline rifiuta con errore chiaro
      store.dispatch(relayDisconnesso());
      await expect(result.current.cambiaNickname('alice_2')).rejects.toThrow(
        'Connettiti alla rete per cambiare nickname e aggiornare i tuoi contatti.',
      );

      // When / Then: nickname non valido rifiuta prima di toccare il relay
      store.dispatch(relayConnesso());
      await expect(result.current.cambiaNickname('a!')).rejects.toThrow(
        'Il nickname deve avere tra 3 e 24 caratteri.',
      );

      // When / Then: nickname identico all'attuale è no-op
      await expect(
        result.current.cambiaNickname('  Alice '),
      ).resolves.toBeUndefined();
      expect(aggiornaNickname).not.toHaveBeenCalled();

      // When: due cambi rapidi nello stesso millisecondo (Date.now fisso a 50_000)
      vi.spyOn(Date, 'now').mockReturnValue(50_000);
      await result.current.cambiaNickname('  Alice_2 ');
      await result.current.cambiaNickname('alice_3');

      // Then: updatedAt strettamente monotono (50_000 -> 50_001), storage/Redux/gruppi/toast aggiornati, identityNickname intatto
      expect(aggiornaNickname).toHaveBeenCalledTimes(2);
      expect(aggiornaNickname.mock.calls[0][0]).toBe('alice_2');
      expect(aggiornaNickname.mock.calls[0][1]).toBe(50_000);
      expect(aggiornaNickname.mock.calls[1][0]).toBe('alice_3');
      expect(aggiornaNickname.mock.calls[1][1]).toBe(50_001);

      expect(storedIdentity.nickname).toBe('alice_3');
      expect(storedIdentity.identityNickname).toBe('alice');
      expect(leggiIdentitaLocale().nickname).toBe('alice_3');
      expect(leggiIdentitaLocale().identityNickname).toBe('alice');
      expect(store.getState().identitaLocale).toMatchObject({
        stato: 'pronta',
        identita: { nickname: 'alice_3', tacitusId: storedIdentity.tacitusId },
        nicknameUpdatedAt: 50_001,
      });
      const updatedGroup = store.getState().gruppi.perGruppo[groupId];
      expect(updatedGroup.membri[storedIdentity.tacitusId].nickname).toBe(
        'alice_3',
      );
      expect(updatedGroup.certificatoMembro.creatoreIdentityNickname).toBe(
        'alice',
      );
      expect(store.getState().feedback.avviso).toBe('Nickname aggiornato.');
    } finally {
      rimuoviRelay(relay);
    }
  });

  it('blocca() annulla in modo sincrono album di gruppo e trasferimenti file attivi', () => {
    // Given: identità pronta con blocco app attivo
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'alice',
        tacitusId: aliceId,
        appLockAttivo: true,
        autoLockMinutes: 5,
      }),
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useGestioneIdentitaLocale(), {
      wrapper,
    });

    // When: l'utente blocca l'applicazione
    result.current.blocca();

    // Then: gli album di gruppo e i trasferimenti file attivi vengono annullati sincronicamente
    expect(annullaAlbumGruppoMock).toHaveBeenCalledTimes(1);
    expect(annullaFileMock).toHaveBeenCalledTimes(1);
    expect(store.getState().identitaLocale.stato).toBe('bloccata');
  });

  it('migraSuDispositivoCollegato usa la terminologia di dominio Identità locale quando non pronta', async () => {
    // Given: stato identitaLocale non ancora pronto
    const store = createTestStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useGestioneIdentitaLocale(), {
      wrapper,
    });
    const targetIdentity = await createIdentity('alice');

    // When / Then: rigetta usando il termine canonico "Identità locale"
    await expect(
      result.current.migraSuDispositivoCollegato(targetIdentity),
    ).rejects.toThrow('Identità locale non pronta per il collegamento.');
  });

  it('idrata chatFissate da loadState al boot e resetta chatFissate su migraSuDispositivoCollegato per convergere con l’identità target', async () => {
    // Given: identità salvata con chatFissate in loadState
    const localIdentity = await createIdentity('alice');
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC' as GroupId;
    const pinned = {
      ordine: [chiaveChatGruppo(groupId), chiaveChatContatto(bobId)],
      aggiornatoIl: 7_700,
    };
    loadIdentityMock.mockResolvedValueOnce(localIdentity);
    loadStateMock.mockResolvedValueOnce({
      chatFissate: pinned,
      conversazioni: { perContatto: {} },
      relazioni: { blocchi: {}, intenti: {}, contatti: {}, relazioni: {} },
    });
    const store = createTestStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );

    // When: monta useIdentitaLocale
    renderHook(() => useIdentitaLocale(), { wrapper });

    // Then: chatFissate è idratato prima/insieme a identitaLocale pronta
    await waitFor(() => {
      expect(store.getState().identitaLocale.stato).toBe('pronta');
    });
    expect(store.getState().chatFissate).toEqual(pinned);

    // When: esegue migraSuDispositivoCollegato dopo aver aggiunto un pin con timestamp alto
    const targetIdentity = await createIdentity('alice');
    store.dispatch(
      chatFissataAlternata({
        chiave: chiaveChatContatto(aliceId),
        aggiornatoIl: 8_000,
      }),
    );
    const { result } = renderHook(() => useGestioneIdentitaLocale(), {
      wrapper,
    });
    await result.current.migraSuDispositivoCollegato(targetIdentity);

    // Then: chatFissate della vecchia identità è resettato sia nello snapshot salvato sia in Redux
    expect(saveMergedIdentityMock).toHaveBeenCalledTimes(1);
    const [target, savedState, migration] =
      saveMergedIdentityMock.mock.calls[0];
    expect(target.tacitusId).toBe(targetIdentity.tacitusId);
    expect(migration.sorgenteTacitusId).toBe(localIdentity.tacitusId);
    expect(savedState.chatFissate).toBeUndefined();
    expect(store.getState().chatFissate).toEqual({ ordine: [] });

    // When: il dispositivo target invia il proprio sync.snapshot_pinned con timestamp inferiore (5_000 < 8_000)
    store.dispatch(
      chatFissateSincronizzateApplicate({
        ordine: [chiaveChatContatto(bobId)],
        aggiornatoIl: 5_000,
      }),
    );

    // Then: lo stato del target viene adottato senza split-brain
    expect(store.getState().chatFissate).toEqual({
      ordine: [chiaveChatContatto(bobId)],
      aggiornatoIl: 5_000,
    });
  });
});

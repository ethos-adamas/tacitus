import { fotoProfiloReducer } from '../../store/fotoProfiloSlice';
import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { initProtocolForTest } from '../../../infrastructure/protocol/initProtocolForTest';
import {
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SIGNATURE_BYTES,
  generateGroupId,
  groupMemberPayload,
} from '../../../infrastructure/protocol/protocolAdapter';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
import {
  parseGroupId,
  type GroupId,
  type Gruppo,
} from '../../../domain/gruppi';
import type { BundleMigrazione } from '../../../domain/mergeIdentita';
import { MAX_RECONNECT_RECEIPTS } from '../../../domain/relazioni';
import {
  MAX_HLC_DRIFT_MS,
  type EventoLogSync,
} from '../../../domain/sincronizzazioneDispositivi';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import {
  getSiblingCallTransport,
  registerSiblingCallReceiver,
  registerSiblingCallTransport,
} from '../../../infrastructure/calls/siblingCallBridge';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  createIdentity,
  sign,
  type LocalIdentity,
} from '../../../infrastructure/identity/identityProvider';
import {
  announceLocalSyncedAsset,
  checkSyncedAsset,
  registerAssetSyncRequester,
  requestMissingSyncedAsset,
} from '../../../infrastructure/media/assetSyncBridge';
import {
  azzeraMediaToken,
  impostaMediaToken,
} from '../../../infrastructure/media/mediaSessionToken';
import { SYNC_MEDIA_ENDPOINT } from '../../../infrastructure/media/syncBlobClient';
import { VOICE_MEDIA_ENDPOINT } from '../../../infrastructure/media/voiceBlobClient';
import { encryptVoiceBlob } from '../../../infrastructure/media/voiceCrypto';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import {
  createSignedSyncHandshake,
  decryptAccountSyncPayload,
  decryptSyncPayload,
  deletePeerSyncKey,
  detectSyncEnvelopeVersion,
  encryptAccountSyncPayload,
  encryptSyncPayload,
  getAccountSyncKeyForIdentity,
  getPeerSyncKey,
  parseSyncHandshake,
  resetDeviceSyncCrypto,
  verifyAndEstablishPeerSyncKey,
} from '../../../infrastructure/security/deviceSyncCrypto';
import { sessioniGruppoAttive } from '../../../infrastructure/secure-session/sessioniGruppoAttive';
import {
  clearPendingSavedVoiceUploads,
  getPendingSavedVoiceUploadIds,
  prepareSavedVoiceMessage,
} from '../../media/voiceMessaging';
import {
  albumReducer,
  consensoFotoCambiato,
  ricezioneFotoCambiata,
} from '../../store/albumSlice';
import {
  chatArchiviataAlternata,
  chatArchiviateReducer,
  rimuoviArchivioSuMessaggioImpostato,
} from '../../store/chatArchiviateSlice';
import {
  chatFissataAlternata,
  chatFissateReducer,
  chatFissateRiordinate,
} from '../../store/chatFissateSlice';
import { connessioneRelayReducer } from '../../store/connessioneRelaySlice';
import {
  bozzaAggiornata,
  conversazioneSelezionata,
  conversazioniReducer,
} from '../../store/conversazioniSlice';
import {
  chiaveRevisioneAssetSync,
  dispositiviReducer,
  dispositivoLocaleImpostato,
  operazioneSyncLocaleAccodata,
  presenzaDispositivoAggiornata,
  statoDispositiviAggiornato,
  statoSyncDispositiviCaricato,
} from '../../store/dispositiviSlice';
import {
  codaDrenata,
  contattoAssociato,
  contattoBloccato,
  gruppoSelezionato,
  messaggioFissatoApplicato,
  messaggioGruppoFissatoApplicato,
  messaggioGruppoInviato,
  messaggioGruppoNonInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioNonInviato,
  messaggioRicevuto,
  reazioneApplicata,
  relayConnesso,
  relayDisconnesso,
  relayInConnessione,
  ricevutaRiconnessioneSalvata,
  syncDispositivoRicevuto,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import {
  gruppiCaricati,
  gruppiReducer,
  gruppoCreato,
  gruppoEliminatoLocalmente,
} from '../../store/gruppiSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
  nicknameLocaleAggiornato,
} from '../../store/identitaLocaleSlice';
import {
  messaggiSalvatiReducer,
  messaggioSalvatoAggiunto,
  messaggioSalvatoFissatoApplicato,
} from '../../store/messaggiSalvatiSlice';
import { navigazioneReducer } from '../../store/navigazioneSlice';
import { notificheReducer } from '../../store/notificheSlice';
import { outboxReducer } from '../../store/outboxSlice';
import { presenzeContattiReducer } from '../../store/presenzeContattiSlice';
import {
  contattoNicknameLocaleImpostato,
  relazioniReducer,
} from '../../store/relazioniSlice';
import { sessioniSicureReducer } from '../../store/sessioniSicureSlice';
import { temaReducer } from '../../store/temaSlice';
import {
  parseDecryptedEnvelope,
  registerDispositiviSyncListeners,
} from '../dispositiviSyncListeners';
import { registerPersistenzaListeners } from '../persistenzaListeners';

const {
  deletePendingMigrationMock,
  enqueueStateSaveMock,
  loadPendingMigrationMock,
  loadAlbumMock,
  saveAlbumMock,
  loadFileMock,
  saveFileMock,
  loadCachedVoiceBlobMock,
  saveCachedVoiceBlobMock,
} = vi.hoisted(() => ({
  deletePendingMigrationMock: vi.fn(async () => undefined),
  enqueueStateSaveMock: vi.fn(
    async (_identity: unknown, _state: unknown) => undefined,
  ),
  loadPendingMigrationMock: vi.fn(
    async () => undefined as BundleMigrazione | undefined,
  ),
  loadAlbumMock: vi.fn(
    async (
      _identity: unknown,
      _scopeId: string,
      _id: string,
    ): Promise<string[]> => {
      throw new Error('Foto non disponibili su questo dispositivo.');
    },
  ),
  saveAlbumMock: vi.fn(
    async (
      _identity: unknown,
      _scopeId: string,
      _id: string,
      _images: Uint8Array[],
    ) => undefined,
  ),
  loadFileMock: vi.fn(
    async (
      _identity: unknown,
      _scopeId: string,
      _id: string,
    ): Promise<{ name: string; mimeType: string; bytes: Uint8Array }> => {
      throw new Error('File non disponibile su questo dispositivo.');
    },
  ),
  saveFileMock: vi.fn(
    async (
      _identity: unknown,
      _scopeId: string,
      _meta: unknown,
      _bytes: Uint8Array,
    ) => undefined,
  ),
  loadCachedVoiceBlobMock: vi.fn(
    async (
      _identity: unknown,
      _blobId: string,
    ): Promise<Uint8Array | undefined> => undefined,
  ),
  saveCachedVoiceBlobMock: vi.fn(
    async (_identity: unknown, _blobId: string, _bytes: Uint8Array) =>
      undefined,
  ),
}));

vi.mock('../../../infrastructure/persistence/localPersistence', async () => {
  const actual = await vi.importActual<
    typeof import('../../../infrastructure/persistence/localPersistence')
  >('../../../infrastructure/persistence/localPersistence');
  return {
    ...actual,
    deletePendingMigration: deletePendingMigrationMock,
    enqueueStateSave: enqueueStateSaveMock,
    loadPendingMigration: loadPendingMigrationMock,
    loadAlbum: loadAlbumMock,
    saveAlbum: saveAlbumMock,
    loadFile: loadFileMock,
    saveFile: saveFileMock,
  };
});

vi.mock('../../../infrastructure/persistence/voiceCache', async () => {
  const actual = await vi.importActual<
    typeof import('../../../infrastructure/persistence/voiceCache')
  >('../../../infrastructure/persistence/voiceCache');
  return {
    ...actual,
    loadCachedVoiceBlob: loadCachedVoiceBlobMock,
    saveCachedVoiceBlob: saveCachedVoiceBlobMock,
  };
});

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

const ALPHA_DEVICE_ID = 'dev_alpha01';
const BETA_DEVICE_ID = 'dev_beta02';

const createTestStore = (withPersistenza = false) => {
  const listenerMiddleware = createListenerMiddleware();
  registerDispositiviSyncListeners(
    listenerMiddleware.startListening as Parameters<
      typeof registerDispositiviSyncListeners
    >[0],
  );
  if (withPersistenza) {
    registerPersistenzaListeners(
      listenerMiddleware.startListening as Parameters<
        typeof registerPersistenzaListeners
      >[0],
    );
  }
  return configureStore({
    reducer: {
      fotoProfilo: fotoProfiloReducer,
      identitaLocale: identitaLocaleReducer,
      connessioneRelay: connessioneRelayReducer,
      relazioni: relazioniReducer,
      presenzeContatti: presenzeContattiReducer,
      conversazioni: conversazioniReducer,
      gruppi: gruppiReducer,
      messaggiSalvati: messaggiSalvatiReducer,
      sessioniSicure: sessioniSicureReducer,
      album: albumReducer,
      chatArchiviate: chatArchiviateReducer,
      chatFissate: chatFissateReducer,
      dispositivi: dispositiviReducer,
      feedback: feedbackReducer,
      navigazione: navigazioneReducer,
      notifiche: notificheReducer,
      tema: temaReducer,
      outbox: outboxReducer,
    },
    middleware: getDefault =>
      getDefault().prepend(listenerMiddleware.middleware),
  });
};

describe('dispositiviSyncListeners — eventual consistency P2P simmetrico', () => {
  let aliceBase: LocalIdentity;
  let bobId: TacitusId;
  let aliceAlpha: LocalIdentity;
  let aliceBeta: LocalIdentity;
  let sentSyncFrames: Array<{
    syncKind: string;
    body: string;
    toDeviceId?: string;
  }>;
  let mockRelay: RelayCommands;

  beforeAll(async () => {
    initProtocolForTest();
    aliceBase = await createIdentity('daniele');
    const bob = await createIdentity('bob');
    bobId = bob.tacitusId;
    aliceAlpha = {
      ...aliceBase,
      deviceId: ALPHA_DEVICE_ID,
      label: 'Laptop',
    };
    aliceBeta = {
      ...aliceBase,
      deviceId: BETA_DEVICE_ID,
      label: 'Telefono',
    };
  });

  beforeEach(() => {
    resetDeviceSyncCrypto();
    sessioniGruppoAttive.eliminaTutti();
    sentSyncFrames = [];
    loadPendingMigrationMock.mockReset();
    loadPendingMigrationMock.mockResolvedValue(undefined);
    deletePendingMigrationMock.mockReset();
    enqueueStateSaveMock.mockReset();
    enqueueStateSaveMock.mockResolvedValue(undefined);
    loadAlbumMock
      .mockReset()
      .mockRejectedValue(
        new Error('Foto non disponibili su questo dispositivo.'),
      );
    saveAlbumMock.mockReset().mockResolvedValue(undefined);
    loadFileMock
      .mockReset()
      .mockRejectedValue(
        new Error('File non disponibile su questo dispositivo.'),
      );
    saveFileMock.mockReset().mockResolvedValue(undefined);
    loadCachedVoiceBlobMock.mockReset().mockResolvedValue(undefined);
    saveCachedVoiceBlobMock.mockReset().mockResolvedValue(undefined);
    azzeraMediaToken();
    mockRelay = {
      inviaSyncDispositivo: (
        syncKind: string,
        body: string,
        toDeviceId?: string,
      ) => {
        sentSyncFrames.push({ syncKind, body, toDeviceId });
      },
      elencaDispositivi: vi.fn(),
      inviaMessaggioGruppo: vi.fn(() => 'req-group-1'),
      inviaMessaggio: vi.fn(() => 'req-1to1-1'),
      sincronizzaRiconnessioni: vi.fn(),
      inviaRichiestaContatto: vi.fn(),
    } as unknown as RelayCommands;
    registraRelay(mockRelay);
  });

  afterEach(() => {
    clearPendingSavedVoiceUploads();
    registerSiblingCallReceiver(undefined);
    registerSiblingCallTransport(undefined);
    registerAssetSyncRequester(undefined);
    azzeraMediaToken();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetDeviceSyncCrypto();
    sessioniGruppoAttive.eliminaTutti();
    rimuoviRelay(mockRelay);
    rimuoviIdentitaLocale();
  });

  const setupOnlineTwoSymmetricDevices = async (
    store: ReturnType<typeof createTestStore>,
    localDeviceId = ALPHA_DEVICE_ID,
    peerDeviceId = BETA_DEVICE_ID,
    localIdentity = aliceAlpha,
    peerIdentity = aliceBeta,
  ) => {
    memorizzaIdentitaLocale(localIdentity);
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: localIdentity.nickname,
        tacitusId: localIdentity.tacitusId,
        appLockAttivo: false,
      }),
    );
    store.dispatch(dispositivoLocaleImpostato(localDeviceId));
    store.dispatch(relayConnesso(undefined));
    store.dispatch(
      statoDispositiviAggiornato({
        dispositivi: [
          {
            deviceId: localDeviceId,
            label: localIdentity.label ?? 'Browser',
            devicePublicKey: toBase64Url(localIdentity.publicKey),
            epoch: 1,
            online: true,
          },
          {
            deviceId: peerDeviceId,
            label: peerIdentity.label ?? 'Browser',
            devicePublicKey: toBase64Url(peerIdentity.publicKey),
            epoch: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );

    await flushMicrotasks();
    const sentOfferFrame = [...sentSyncFrames]
      .reverse()
      .find(
        frame =>
          frame.syncKind === 'handshake' && frame.toDeviceId === peerDeviceId,
      );
    expect(sentOfferFrame).toBeDefined();
    const sentOffer = parseSyncHandshake(sentOfferFrame!.body);
    expect(sentOffer?.kind).toBe('sync.pq.offer');
    const peerRes = await verifyAndEstablishPeerSyncKey({
      tacitusId: peerIdentity.tacitusId,
      localIdentity: peerIdentity,
      localDeviceId: peerDeviceId,
      peerDeviceId: localDeviceId,
      peerIdentityPublicKeyB64: toBase64Url(localIdentity.publicKey),
      handshake: sentOffer!,
    });
    deletePeerSyncKey(localDeviceId);
    expect(peerRes.reply?.kind).toBe('sync.pq.answer');
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: peerDeviceId,
        syncKind: 'handshake',
        body: JSON.stringify(peerRes.reply),
      }),
    );
    await flushMicrotasks();

    const syncKey = getPeerSyncKey(peerDeviceId);
    expect(syncKey).toBeDefined();
    return syncKey!;
  };

  const makeSignedActiveGroup = async (
    groupId: GroupId,
    nome = 'GANG',
  ): Promise<Gruppo> => {
    const firma = toBase64Url(
      await sign(
        aliceBase,
        groupMemberPayload(
          groupId,
          aliceBase.tacitusId,
          aliceBase.tacitusId,
          1n,
          nome,
        ),
      ),
    );
    return {
      groupId,
      nome,
      creatoreId: aliceBase.tacitusId,
      stato: 'attivo',
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: aliceBase.nickname,
        creatoreIdentityNickname: aliceBase.identityNickname,
        creatorePublicKey: toBase64Url(aliceBase.publicKey),
        epoca: 1,
        firma,
      },
      membri: {
        [aliceBase.tacitusId]: {
          tacitusId: aliceBase.tacitusId,
          nickname: aliceBase.nickname,
          epoca: 1,
        },
        [bobId]: {
          tacitusId: bobId,
          nickname: 'bob',
          epoca: 1,
        },
      },
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [],
      nonLetti: 0,
      bozza: '',
    };
  };

  it('negozia sincronizzazione paritaria tra due dispositivi senza primario, verifica i certificati di gruppo e rifiuta snapshot contraffatti', async () => {
    // Given: dispositivo Alpha appena collegato (vettore vuoto) e Beta paritario online
    const groupId = parseGroupId(generateGroupId());
    const validGroup = await makeSignedActiveGroup(groupId, 'Officina');
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);

    // Then: Alpha (con vettore vuoto) ha inviato sync.vector e sync.snapshot_request a Beta senza gerarchia primaria
    const decodedInitial = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta' && f.toDeviceId === BETA_DEVICE_ID)
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    expect(decodedInitial).toEqual(
      expect.arrayContaining([
        { kind: 'sync.vector', vector: {} },
        { kind: 'sync.snapshot_request' },
      ]),
    );

    // When: arriva uno snapshot_group con certificato contraffatto -> rifiutato
    const forgedCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_group',
      groupId,
      nome: 'Contraffatto',
      creatoreId: aliceBase.tacitusId,
      stato: 'attivo',
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: aliceBase.nickname,
        creatorePublicKey: toBase64Url(aliceBase.publicKey),
        epoca: 1,
        firma: toBase64Url(new Uint8Array(64).fill(7)),
      },
      membri: validGroup.membri,
      messaggi: [],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: forgedCipher,
      }),
    );
    await flushMicrotasks();

    // Then: il gruppo contraffatto non viene mai marcato attivo
    expect(store.getState().gruppi.perGruppo[groupId]?.stato).not.toBe(
      'attivo',
    );

    // When: arriva uno snapshot_group con certificato firmato valido da Beta
    const validCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_group',
      groupId,
      nome: validGroup.nome,
      creatoreId: validGroup.creatoreId,
      stato: 'attivo',
      epocaCorrente: 1,
      certificatoMembro: validGroup.certificatoMembro,
      membri: validGroup.membri,
      messaggi: [
        {
          id: 'gmsg-1',
          mittenteId: bobId,
          mittenteNickname: 'bob',
          direzione: 'ricevuto',
          testo: 'Benvenuto su Alpha',
          creatoIl: 1500,
        },
      ],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: validCipher,
      }),
    );
    await flushMicrotasks();

    // Then: il gruppo viene ripristinato con membri e cronologia integri
    const recovered = store.getState().gruppi.perGruppo[groupId];
    expect(recovered?.stato).toBe('attivo');
    expect(recovered?.nome).toBe('Officina');
    expect(recovered?.messaggi.map(m => m.id)).toEqual(['gmsg-1']);

    // When: un successivo snapshot contraffatto tenta di sovrascrivere il gruppo attivo
    const overwriteForgedCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_group',
      groupId,
      nome: 'Dirolato',
      creatoreId: aliceBase.tacitusId,
      stato: 'attivo',
      epocaCorrente: 9,
      certificatoMembro: {
        creatoreNickname: aliceBase.nickname,
        creatorePublicKey: toBase64Url(aliceBase.publicKey),
        epoca: 9,
        firma: toBase64Url(new Uint8Array(64).fill(9)),
      },
      membri: {},
      messaggi: [],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: overwriteForgedCipher,
      }),
    );
    await flushMicrotasks();

    // Then: nome e stato attivo vengono preservati
    expect(store.getState().gruppi.perGruppo[groupId]?.stato).toBe('attivo');
    expect(store.getState().gruppi.perGruppo[groupId]?.nome).toBe('Officina');
  });

  it('scambia sync.vector e delta CRDT bidirezionali tra peer paritari (relazioni, blocchi, reazioni, rimozione gruppo)', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const validGroup = await makeSignedActiveGroup(groupId);
    const store = createTestStore();
    store.dispatch(gruppiCaricati({ perGruppo: { [groupId]: validGroup } }));
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    sentSyncFrames = [];

    // When: eventi locali su Alpha (contatto associato, reazione, eliminazione gruppo)
    store.dispatch(
      contattoAssociato({
        tacitusId: bobId,
        nickname: 'bob',
        online: true,
        devices: ['bob_dev1'],
      }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: bobId,
        messaggio: {
          id: 'msg-1',
          direzione: 'ricevuto',
          testo: 'Ciao Alpha',
          creatoIl: 1000,
        },
      }),
    );
    store.dispatch(
      reazioneApplicata({
        tacitusId: bobId,
        targetMessageId: 'msg-1',
        autoreId: aliceBase.tacitusId,
        emoji: '🔥',
        ricevuta: false,
      }),
    );
    await flushMicrotasks();

    // Then: Alpha propaga delta cifrati verso Beta
    const sentEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    const pushedKinds = sentEnvelopes.flatMap(env => {
      const typed = env as { kind: string; entries?: EventoLogSync[] };
      return typed.kind === 'sync.delta' && typed.entries
        ? typed.entries.map(e => e.op.kind)
        : [];
    });
    expect(pushedKinds).toContain('relazione.imposta');
    expect(pushedKinds).toContain('reazione.imposta');

    // When: Beta invia un delta remoto con blocco contatto e gruppo.rimosso
    const betaEntries: EventoLogSync[] = [
      {
        originDeviceId: BETA_DEVICE_ID,
        seq: 1,
        hlc: { wallMs: 5000, counter: 0, deviceId: BETA_DEVICE_ID },
        op: {
          kind: 'contatto.blocco',
          contattoId: bobId,
          bloccato: true,
        },
      },
      {
        originDeviceId: BETA_DEVICE_ID,
        seq: 2,
        hlc: { wallMs: 5001, counter: 0, deviceId: BETA_DEVICE_ID },
        op: {
          kind: 'gruppo.rimosso',
          groupId,
          motivo: 'eliminato',
        },
      },
    ];
    const betaDeltaCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.delta',
      entries: betaEntries,
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: betaDeltaCipher,
      }),
    );
    await flushMicrotasks();

    // Then: Alpha applica entrambi i delta e aggiorna il proprio vettoreSync
    expect(store.getState().relazioni.blocchi[bobId]).toBeDefined();
    expect(store.getState().gruppi.perGruppo[groupId]).toBeUndefined();
    expect(store.getState().dispositivi.vettoreSync[BETA_DEVICE_ID]).toBe(2);
    expect(store.getState().feedback.errore).toBeUndefined();
  });

  it('sincronizza monotonicamente i marker di lettura (lettura.avanza) per chat 1:1 e gruppi', async () => {
    // Given: chat 1:1 e gruppo con messaggi non letti
    const groupId = parseGroupId(generateGroupId());
    const validGroup = await makeSignedActiveGroup(groupId);
    const store = createTestStore();
    store.dispatch(gruppiCaricati({ perGruppo: { [groupId]: validGroup } }));
    store.dispatch(
      contattoAssociato({
        tacitusId: bobId,
        nickname: 'bob',
        online: false,
      }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: bobId,
        messaggio: {
          id: 'm1',
          direzione: 'ricevuto',
          testo: 'uno',
          creatoIl: 1000,
        },
      }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: bobId,
        messaggio: {
          id: 'm2',
          direzione: 'ricevuto',
          testo: 'due',
          creatoIl: 2000,
        },
      }),
    );
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId,
        messaggio: {
          id: 'gm1',
          mittenteId: bobId,
          mittenteNickname: 'bob',
          direzione: 'ricevuto',
          testo: 'g-uno',
          creatoIl: 3000,
        },
      }),
    );
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    sentSyncFrames = [];

    // When: Alpha apre la conversazione 1:1 -> emette lettura.avanza verso Beta
    store.dispatch(conversazioneSelezionata(bobId));
    await flushMicrotasks();

    const readEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    const readOps = readEnvelopes.flatMap(env => {
      const typed = env as { kind: string; entries?: EventoLogSync[] };
      return typed.kind === 'sync.delta' && typed.entries
        ? typed.entries.map(e => e.op)
        : [];
    });
    expect(readOps).toEqual(
      expect.arrayContaining([
        {
          kind: 'lettura.avanza',
          scopeKind: 'contatto',
          scopeId: bobId,
          lettoFinoA: 2000,
        },
      ]),
    );

    // When: arriva un lettura.avanza da Beta per il gruppo fino a 3000 (e poi uno vecchio <= 2000 ignorato)
    const groupReadCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.delta',
      entries: [
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 1,
          hlc: { wallMs: 6000, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'lettura.avanza',
            scopeKind: 'gruppo',
            scopeId: groupId,
            lettoFinoA: 3000,
          },
        },
      ],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: groupReadCipher,
      }),
    );
    await flushMicrotasks();

    // Then: nonLetti del gruppo viene azzerato senza toccare eventuali messaggi successivi
    expect(store.getState().gruppi.perGruppo[groupId].nonLetti).toBe(0);

    // When: arriva un messaggio di gruppo piu recente (creatoIl = 4000) e poi un vecchio marker lettoFinoA = 3000
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId,
        messaggio: {
          id: 'gm2',
          mittenteId: bobId,
          mittenteNickname: 'bob',
          direzione: 'ricevuto',
          testo: 'g-due',
          creatoIl: 4000,
        },
      }),
    );
    const staleReadCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.delta',
      entries: [
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 2,
          hlc: { wallMs: 6500, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'lettura.avanza',
            scopeKind: 'gruppo',
            scopeId: groupId,
            lettoFinoA: 3000,
          },
        },
      ],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: staleReadCipher,
      }),
    );
    await flushMicrotasks();

    // Then: gm2 rimane non letto (nonLetti === 1)
    expect(store.getState().gruppi.perGruppo[groupId].nonLetti).toBe(1);

    // When: Alpha seleziona il gruppo -> emette lettura.avanza per il gruppo fino a 4000
    sentSyncFrames = [];
    store.dispatch(gruppoSelezionato(groupId));
    await flushMicrotasks();

    const groupReadEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    const groupReadOps = groupReadEnvelopes.flatMap(env => {
      const typed = env as { kind: string; entries?: EventoLogSync[] };
      return typed.kind === 'sync.delta' && typed.entries
        ? typed.entries.map(e => e.op)
        : [];
    });
    expect(groupReadOps).toEqual(
      expect.arrayContaining([
        {
          kind: 'lettura.avanza',
          scopeKind: 'gruppo',
          scopeId: groupId,
          lettoFinoA: 4000,
        },
      ]),
    );
  });

  it('persiste vettoreSync/logSync tra riavvii e scambia solo i delta mancanti dopo il ricaricamento', async () => {
    // Given: store con persistenza attiva e stato sync ricaricato dopo riavvio
    const store = createTestStore(true);
    const existingEntry: EventoLogSync = {
      originDeviceId: ALPHA_DEVICE_ID,
      seq: 1,
      hlc: { wallMs: 2000, counter: 0, deviceId: ALPHA_DEVICE_ID },
      op: {
        kind: 'contatto.blocco',
        contattoId: bobId,
        bloccato: false,
      },
    };
    const newerEntry: EventoLogSync = {
      originDeviceId: ALPHA_DEVICE_ID,
      seq: 2,
      hlc: { wallMs: 3000, counter: 0, deviceId: ALPHA_DEVICE_ID },
      op: {
        kind: 'contatto.blocco',
        contattoId: bobId,
        bloccato: true,
      },
    };
    store.dispatch(
      statoSyncDispositiviCaricato({
        vettoreSync: { [ALPHA_DEVICE_ID]: 2 },
        logSync: [existingEntry, newerEntry],
        hlc: { wallMs: 3000, counter: 0, deviceId: ALPHA_DEVICE_ID },
        ultimoSyncIl: 3000,
      }),
    );
    const syncKey = await setupOnlineTwoSymmetricDevices(store);

    // Then: al handshake non richiede full snapshot ma annuncia il vettoreSync persistito { dev_alpha01: 2 }
    const initialEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    expect(initialEnvelopes).toContainEqual({
      kind: 'sync.vector',
      vector: { [ALPHA_DEVICE_ID]: 2 },
    });
    expect(initialEnvelopes).not.toContainEqual({
      kind: 'sync.snapshot_request',
    });

    // When: Beta annuncia di essere fermo a { dev_alpha01: 1 }
    sentSyncFrames = [];
    const betaVectorCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.vector',
      vector: { [ALPHA_DEVICE_ID]: 1 },
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: betaVectorCipher,
      }),
    );
    await flushMicrotasks();

    // Then: Alpha invia SOLO seq 2 (non seq 1)
    const sentDeltas = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    const deltaEntries = sentDeltas.flatMap(env => {
      const typed = env as { kind: string; entries?: EventoLogSync[] };
      return typed.kind === 'sync.delta' && typed.entries ? typed.entries : [];
    });
    expect(deltaEntries.map(e => `${e.originDeviceId}:${e.seq}`)).toEqual([
      `${ALPHA_DEVICE_ID}:2`,
    ]);

    // And: nuova modifica locale scatena salvataggio persistito di syncDispositivi
    store.dispatch(contattoBloccato(bobId));
    await flushMicrotasks();
    expect(enqueueStateSaveMock).toHaveBeenCalled();
    const lastSaved = enqueueStateSaveMock.mock.calls.at(-1)?.[1] as
      { syncDispositivi?: { vettoreSync: Record<string, number> } } | undefined;
    expect(
      lastSaved?.syncDispositivi?.vettoreSync[ALPHA_DEVICE_ID],
    ).toBeGreaterThanOrEqual(3);
  });

  it('invia BundleMigrazione verso un dispositivo paritario e cancella la migrazione pendente su sync.migration_ack', async () => {
    // Given
    const sourceId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const bundle: BundleMigrazione = {
      version: 1,
      sorgenteTacitusId: sourceId,
      creatoIl: 5000,
      contatti: [
        {
          tacitusId: bobId,
          nickname: 'bob',
        },
      ],
      conversazioni: {
        [bobId]: [
          {
            id: 'mig-msg-1',
            direzione: 'inviato',
            testo: 'Storia migrata',
            creatoIl: 1500,
          },
        ],
      },
      gruppi: {},
      messaggiSalvati: [],
    };
    loadPendingMigrationMock.mockResolvedValueOnce(bundle);
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);

    // Then: i payload di migrazione sono stati inviati al peer paritario senza error toast
    const sentMigration = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    expect(sentMigration).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'sync.migration_contacts' }),
        expect.objectContaining({
          kind: 'sync.migration_conv',
          tacitusId: bobId,
        }),
        expect.objectContaining({
          kind: 'sync.migration_done',
          sorgenteTacitusId: sourceId,
        }),
      ]),
    );

    // When: il peer conferma con sync.migration_ack
    const ackCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.migration_ack',
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: ackCipher,
      }),
    );
    await flushMicrotasks();

    // Then: pending migration locale viene eliminata
    expect(deletePendingMigrationMock).toHaveBeenCalledTimes(1);
    expect(store.getState().feedback.errore).toBeUndefined();
  });

  it('cifra con accountSyncKey (v: acct1) i delta per dispositivi gemelli offline e resta silenzioso se il dispositivo locale è disconnesso', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const validGroup = await makeSignedActiveGroup(groupId);
    const store = createTestStore();
    store.dispatch(gruppiCaricati({ perGruppo: { [groupId]: validGroup } }));
    await setupOnlineTwoSymmetricDevices(store);

    // When: Beta va offline mentre Alpha è ancora online ed elimina il gruppo
    store.dispatch(
      presenzaDispositivoAggiornata({
        deviceId: BETA_DEVICE_ID,
        label: 'Telefono',
        online: false,
      }),
    );
    sentSyncFrames = [];
    store.dispatch(gruppoEliminatoLocalmente(groupId));
    await flushMicrotasks();

    // Then: Alpha cifra il sync.delta con accountSyncKey (v: 'acct1') per la coda offline del backend, zero error toast
    expect(sentSyncFrames).toHaveLength(1);
    expect(sentSyncFrames[0].syncKind).toBe('delta');
    expect(sentSyncFrames[0].toDeviceId).toBe(BETA_DEVICE_ID);
    expect(detectSyncEnvelopeVersion(sentSyncFrames[0].body)).toBe('acct1');
    const accountKey = await getAccountSyncKeyForIdentity(aliceAlpha);
    expect(accountKey).toBeDefined();
    const decryptedOffline = await decryptAccountSyncPayload(
      accountKey!,
      sentSyncFrames[0].body,
      {
        tacitusId: aliceAlpha.tacitusId,
        fromDeviceId: ALPHA_DEVICE_ID,
        toDeviceId: BETA_DEVICE_ID,
      },
    );
    expect(decryptedOffline).toMatchObject({
      kind: 'sync.delta',
      entries: [
        expect.objectContaining({
          op: { kind: 'gruppo.rimosso', groupId, motivo: 'eliminato' },
        }),
      ],
    });
    expect(store.getState().feedback.errore).toBeUndefined();
    expect(store.getState().dispositivi.vettoreSync[ALPHA_DEVICE_ID]).toBe(1);
    expect(store.getState().gruppi.perGruppo[groupId]).toBeUndefined();

    // When: anche il dispositivo locale va offline (relayDisconnesso) e aggiunge un messaggio salvato
    store.dispatch(relayDisconnesso());
    sentSyncFrames = [];
    store.dispatch(
      messaggioSalvatoAggiunto({
        id: 'offline-local-1',
        direzione: 'inviato',
        testo: 'appunto offline',
        creatoIl: 9_999,
      }),
    );
    await flushMicrotasks();

    // Then: nessun frame viene inviato quando il relay è disconnesso e nessun errore viene mostrato
    expect(sentSyncFrames).toHaveLength(0);
    expect(store.getState().feedback.errore).toBeUndefined();
  });

  it('propaga e applica identita.nickname via HLC delta sync rispettando l’ordine monotono aggiornatoIl', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const validGroup = await makeSignedActiveGroup(groupId);
    const store = createTestStore();
    store.dispatch(gruppoCreato(validGroup));
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    sentSyncFrames = [];

    // When: Alpha aggiorna localmente il nickname con timestamp 8000
    store.dispatch(
      nicknameLocaleAggiornato({
        nickname: 'daniele_alpha',
        aggiornatoIl: 8_000,
      }),
    );
    await flushMicrotasks();

    // Then: Alpha invia delta identita.nickname a Beta
    const sentEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    expect(sentEnvelopes).toContainEqual(
      expect.objectContaining({
        kind: 'sync.delta',
        entries: expect.arrayContaining([
          expect.objectContaining({
            op: {
              kind: 'identita.nickname',
              nickname: 'daniele_alpha',
              aggiornatoIl: 8_000,
            },
          }),
        ]),
      }),
    );

    // When: arriva prima un delta stantio (aggiornatoIl = 7000 <= 8000) e poi uno più recente (aggiornatoIl = 9000)
    const staleAndFreshCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.delta',
      entries: [
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 1,
          hlc: { wallMs: 7_000, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'identita.nickname',
            nickname: 'daniele_stale',
            aggiornatoIl: 7_000,
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 2,
          hlc: { wallMs: 9_000, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'identita.nickname',
            nickname: 'daniele_beta',
            aggiornatoIl: 9_000,
          },
        },
      ],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: staleAndFreshCipher,
      }),
    );
    await flushMicrotasks();

    // Then: converge su 'daniele_beta' (9000) aggiornando anche il gruppo, ignorando lo stantio 7000
    expect(store.getState().identitaLocale).toMatchObject({
      stato: 'pronta',
      identita: { nickname: 'daniele_beta' },
      nicknameUpdatedAt: 9_000,
    });
    expect(
      store.getState().gruppi.perGruppo[groupId].membri[aliceBase.tacitusId]
        .nickname,
    ).toBe('daniele_beta');
  });

  it('verifica device.sync handshake con IdentityKey condivisa prima di device.list (pairing simmetrico) e mantiene fallback devicePublicKey legacy', async () => {
    // Given: dispositivo A online senza ancora device.list per B, dove B possiede la stessa IdentityKey ma una pairing devicePublicKey diversa
    const store = createTestStore();
    const pairingOnlyIdentity = await createIdentity('daniele');
    memorizzaIdentitaLocale(aliceAlpha);
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceAlpha.nickname,
        tacitusId: aliceAlpha.tacitusId,
        appLockAttivo: false,
      }),
    );
    store.dispatch(dispositivoLocaleImpostato(ALPHA_DEVICE_ID));
    store.dispatch(relayConnesso(undefined));

    // When: arriva handshake da BETA prima ancora che device.list includa BETA
    const betaSymmetricHandshake = await createSignedSyncHandshake(
      aliceBeta,
      BETA_DEVICE_ID,
      ALPHA_DEVICE_ID,
    );
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'handshake',
        body: JSON.stringify(betaSymmetricHandshake),
      }),
    );
    await flushMicrotasks();

    // Then: verifica riuscita tramite IdentityKey locale condivisa e chiave device.sync stabilita immediatamente
    expect(getPeerSyncKey(BETA_DEVICE_ID)).toBeDefined();
    expect(mockRelay.elencaDispositivi).toHaveBeenCalled();

    // When: un dispositivo legacy B_LEGACY firma con la propria devicePublicKey diversa dalla IdentityKey (dopo device.list)
    const legacyDeviceId = 'dev_00legacy';
    store.dispatch(
      statoDispositiviAggiornato({
        dispositivi: [
          {
            deviceId: ALPHA_DEVICE_ID,
            label: 'Laptop',
            devicePublicKey: toBase64Url(aliceAlpha.publicKey),
            epoch: 1,
            online: true,
          },
          {
            deviceId: legacyDeviceId,
            label: 'Legacy',
            devicePublicKey: toBase64Url(pairingOnlyIdentity.publicKey),
            epoch: 1,
            online: true,
          },
        ],
        revoche: [],
      }),
    );
    await flushMicrotasks();
    const legacyHandshake = await createSignedSyncHandshake(
      {
        ...pairingOnlyIdentity,
        tacitusId: aliceAlpha.tacitusId,
        deviceId: legacyDeviceId,
      },
      legacyDeviceId,
      ALPHA_DEVICE_ID,
    );
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: legacyDeviceId,
        syncKind: 'handshake',
        body: JSON.stringify(legacyHandshake),
      }),
    );
    await flushMicrotasks();

    // Then: il fallback su peerDevice.devicePublicKey stabilisce la sessione sync legacy
    expect(getPeerSyncKey(legacyDeviceId)).toBeDefined();
  });

  it('invia snapshot completo automatico su sync.vector quando logSync ha evictato voci oltre 500 e include nicknameUpdatedAt', async () => {
    // Given: due dispositivi simmetrici autenticati con più di 500 operazioni locali nel logSync
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    store.dispatch(
      nicknameLocaleAggiornato({
        nickname: 'daniele_sync',
        aggiornatoIl: 44_000,
      }),
    );
    for (let i = 1; i <= 505; i += 1) {
      store.dispatch(
        operazioneSyncLocaleAccodata({
          op: {
            kind: 'lettura.avanza',
            scopeKind: 'contatto',
            scopeId: bobId,
            lettoFinoA: i,
          },
          nowMs: 50_000 + i,
        }),
      );
    }
    expect(store.getState().dispositivi.logSync).toHaveLength(500);
    expect(store.getState().dispositivi.minSeqPerOrigine[ALPHA_DEVICE_ID]).toBe(
      7,
    );
    await flushMicrotasks();
    sentSyncFrames = [];

    // When: il peer invia un sync.vector arretrato rispetto alle voci evictate (seq: 2 < minSeq 6)
    const vectorCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.vector',
      vector: { [ALPHA_DEVICE_ID]: 2 },
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: vectorCipher,
      }),
    );
    await flushMicrotasks();

    // Then: emette uno snapshot completo (compreso sync.snapshot_identity con nicknameUpdatedAt) anziché un delta incompleto
    const sentEnvelopes = await Promise.all(
      sentSyncFrames.map(frame => decryptSyncPayload(syncKey, frame.body)),
    );
    expect(sentEnvelopes).toContainEqual({
      kind: 'sync.snapshot_identity',
      nickname: 'daniele_sync',
      nicknameUpdatedAt: 44_000,
    });
    expect(
      sentEnvelopes.some(
        env =>
          typeof env === 'object' &&
          env !== null &&
          'kind' in env &&
          env.kind === 'sync.delta',
      ),
    ).toBe(false);
  });

  it('rifiuta silenziosamente buste device.sync cifrate malformate senza corrompere lo stato applicativo', async () => {
    // Given: due dispositivi simmetrici autenticati con stato pulito
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    sentSyncFrames = [];

    const malformedEnvelopes: unknown[] = [
      { kind: 'sync.unknown_variant', payload: 123 },
      { kind: 'sync.vector', vector: 'not-a-record' },
      { kind: 'sync.vector', vector: { [BETA_DEVICE_ID]: -1 } },
      { kind: 'sync.delta', entries: 'not-an-array' },
      {
        kind: 'sync.delta',
        entries: [
          {
            originDeviceId: BETA_DEVICE_ID,
            seq: 1,
            hlc: { wallMs: 5000, counter: 0, deviceId: BETA_DEVICE_ID },
            op: {
              kind: 'reazione.imposta',
              scopeKind: 'contatto',
              scopeId: 'non-un-tacitus-id',
              targetMessageId: 'm-1',
              autoreId: bobId,
              emoji: '🔥',
            },
          },
        ],
      },
      {
        kind: 'sync.delta',
        entries: [
          {
            originDeviceId: BETA_DEVICE_ID,
            seq: 2,
            hlc: { wallMs: 5001, counter: 0, deviceId: BETA_DEVICE_ID },
            op: {
              kind: 'messaggio.salvato',
              messaggio: { id: 123, direzione: 'bogus', testo: null },
            },
          },
        ],
      },
      {
        kind: 'sync.snapshot_identity',
        nickname: 'daniele_corrupted',
        nicknameUpdatedAt: 'non-numero',
      },
      {
        kind: 'sync.snapshot_contacts',
        contatti: [{ tacitusId: 'non-valido', nickname: 'bob' }],
      },
      {
        kind: 'sync.snapshot_conv',
        tacitusId: bobId,
        messaggi: [{ id: 'bad', direzione: 'x', testo: 99, creatoIl: -5 }],
      },
      {
        kind: 'sync.snapshot_saved',
        messaggi: [
          { id: '', direzione: 'inviato', testo: 'corrotto', creatoIl: 0 },
        ],
      },
      {
        kind: 'sync.snapshot_group',
        groupId: 'not-a-group-id',
        nome: 'Test',
        creatoreId: aliceBase.tacitusId,
        messaggi: [],
      },
      {
        kind: 'sync.migration_done',
        sorgenteTacitusId: 'not-a-tacitus-id',
        contatti: [],
      },
    ];

    // When: il peer invia ciascuna busta corrotta cifrata con la chiave di sessione valida
    for (const badEnvelope of malformedEnvelopes) {
      const cipher = await encryptSyncPayload(syncKey, badEnvelope);
      store.dispatch(
        syncDispositivoRicevuto({
          fromDeviceId: BETA_DEVICE_ID,
          syncKind: 'delta',
          body: cipher,
        }),
      );
    }
    await flushMicrotasks(16);

    // Then: nessuna busta corrotta viene applicata né genera frame di risposta o errori
    const state = store.getState();
    expect(state.dispositivi.logSync).toEqual([]);
    expect(state.dispositivi.vettoreSync).toEqual({});
    expect(state.conversazioni.perContatto).toEqual({});
    expect(state.messaggiSalvati.dati.messaggi).toEqual([]);
    expect(state.gruppi.perGruppo).toEqual({});
    expect(state.relazioni.contatti).toEqual({});
    expect(state.identitaLocale).toMatchObject({
      stato: 'pronta',
      identita: { nickname: aliceAlpha.nickname },
    });
    expect(state.feedback.errore).toBeUndefined();
    expect(sentSyncFrames).toHaveLength(0);
  });

  it('salta lettura.avanza ridondante quando la chat o il gruppo ha già nonLetti === 0 e il cursore non è avanzato', async () => {
    // Given: conversazione già aperta e letta (nonLetti === 0)
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: bobId,
        nickname: 'bob',
        online: false,
      }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: bobId,
        messaggio: {
          id: 'm1',
          direzione: 'ricevuto',
          testo: 'uno',
          creatoIl: 1000,
        },
      }),
    );
    await setupOnlineTwoSymmetricDevices(store);
    store.dispatch(conversazioneSelezionata(bobId));
    await flushMicrotasks();
    expect(store.getState().conversazioni.perContatto[bobId].nonLetti).toBe(0);
    const logLenAfterFirstRead = store.getState().dispositivi.logSync.length;

    // When: ri-seleziona la stessa chat già letta (nonLetti === 0, nessun nuovo messaggio)
    sentSyncFrames = [];
    store.dispatch(conversazioneSelezionata(undefined));
    store.dispatch(conversazioneSelezionata(bobId));
    await flushMicrotasks();

    // Then: nessuna operazione lettura.avanza ridondante accodata né inviata
    expect(store.getState().dispositivi.logSync.length).toBe(
      logLenAfterFirstRead,
    );
    expect(sentSyncFrames).toHaveLength(0);
  });

  it('esegue chunking lineare in sendChunkedItems senza ri-serializzazione quadratica O(B^2)', async () => {
    // Given: 40 voci nel logSync locale da inviare a Beta al sync.vector
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    const entries: EventoLogSync[] = Array.from({ length: 40 }, (_, i) => ({
      originDeviceId: ALPHA_DEVICE_ID,
      seq: i + 1,
      hlc: { wallMs: 5_000 + i, counter: 0, deviceId: ALPHA_DEVICE_ID },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: `bulk-${i}`,
          direzione: 'inviato',
          testo: `nota di sincronizzazione numero ${i} con contenuto`,
          creatoIl: 5_000 + i,
        },
      },
    }));
    store.dispatch(
      statoSyncDispositiviCaricato({
        vettoreSync: { [ALPHA_DEVICE_ID]: 40 },
        logSync: entries,
        hlc: { wallMs: 5_040, counter: 0, deviceId: ALPHA_DEVICE_ID },
        ultimoSyncIl: 5_040,
      }),
    );

    // When: Beta annuncia vettore vuoto -> Alpha invia tutte le 40 voci chunkate
    sentSyncFrames = [];
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const betaVector = await encryptSyncPayload(syncKey, {
        kind: 'sync.vector',
        vector: {},
      });
      stringifySpy.mockClear();
      store.dispatch(
        syncDispositivoRicevuto({
          fromDeviceId: BETA_DEVICE_ID,
          syncKind: 'delta',
          body: betaVector,
        }),
      );
      await flushMicrotasks(20);

      // Then: tutte le 40 voci vengono consegnate e JSON.stringify è lineare (<< 40*40/2)
      expect(stringifySpy.mock.calls.length).toBeLessThan(100);
      const envelopes = await Promise.all(
        sentSyncFrames
          .filter(f => f.syncKind === 'delta')
          .map(f => decryptSyncPayload(syncKey, f.body)),
      );
      const delivered = envelopes.flatMap(env => {
        const typed = env as { kind: string; entries?: EventoLogSync[] };
        return typed.kind === 'sync.delta' && typed.entries
          ? typed.entries
          : [];
      });
      expect(delivered).toHaveLength(40);
      expect(delivered[0].seq).toBe(1);
      expect(delivered[39].seq).toBe(40);
    } finally {
      stringifySpy.mockRestore();
    }
  });

  it('sincronizza chat.fissate via delta e sync.snapshot_pinned con LWW su aggiornatoIl e rifiuta payload malformati', async () => {
    // Given
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const kBob = chiaveChatContatto(bobId);
    const kGroup = chiaveChatGruppo(groupId);

    // When: Alpha fissa Bob e il gruppo, poi riordina
    sentSyncFrames = [];
    store.dispatch(
      chatFissataAlternata({ chiave: kBob, aggiornatoIl: 10_000 }),
    );
    store.dispatch(
      chatFissataAlternata({ chiave: kGroup, aggiornatoIl: 10_100 }),
    );
    store.dispatch(
      chatFissateRiordinate({
        chiave: kBob,
        nuovoIndice: 0,
        aggiornatoIl: 10_200,
      }),
    );
    // No-op reorder non deve emettere un delta aggiuntivo
    store.dispatch(
      chatFissateRiordinate({
        chiave: kBob,
        nuovoIndice: 0,
        aggiornatoIl: 10_300,
      }),
    );
    await flushMicrotasks();

    // Then: 3 delta chat.fissate inviati a Beta (ultimo con ordine [kBob, kGroup] @ 10_200)
    const sentEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    const pinOps = sentEnvelopes.flatMap(env => {
      const typed = env as { kind: string; entries?: EventoLogSync[] };
      return typed.kind === 'sync.delta' && typed.entries
        ? typed.entries.map(e => e.op).filter(op => op.kind === 'chat.fissate')
        : [];
    });
    expect(pinOps).toHaveLength(3);
    expect(pinOps[2]).toEqual({
      kind: 'chat.fissate',
      ordine: [kBob, kGroup],
      aggiornatoIl: 10_200,
    });

    // When: Beta richiede snapshot completo -> Alpha include sync.snapshot_pinned
    sentSyncFrames = [];
    const snapReq = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_request',
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: snapReq,
      }),
    );
    await flushMicrotasks();

    const snapshotEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    expect(snapshotEnvelopes).toContainEqual({
      kind: 'sync.snapshot_pinned',
      ordine: [kBob, kGroup],
      aggiornatoIl: 10_200,
    });

    // When: Beta invia un delta più vecchio (ignorato), un malformato (scartato) e uno più recente (applicato)
    const staleDelta = await encryptSyncPayload(syncKey, {
      kind: 'sync.delta',
      entries: [
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 1,
          hlc: { wallMs: 9_000, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'chat.fissate',
            ordine: [kGroup],
            aggiornatoIl: 9_000,
          },
        },
      ],
    });
    const invalidPinnedSnapshot = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_pinned',
      ordine: ['invalid:key'],
      aggiornatoIl: 99_999,
    });
    const newerDelta = await encryptSyncPayload(syncKey, {
      kind: 'sync.delta',
      entries: [
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 2,
          hlc: { wallMs: 20_000, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'chat.fissate',
            ordine: [kGroup],
            aggiornatoIl: 20_000,
          },
        },
      ],
    });
    sentSyncFrames = [];
    for (const body of [staleDelta, invalidPinnedSnapshot, newerDelta]) {
      store.dispatch(
        syncDispositivoRicevuto({
          fromDeviceId: BETA_DEVICE_ID,
          syncKind: 'delta',
          body,
        }),
      );
    }
    await flushMicrotasks();

    // Then: solo l'aggiornamento valido e più recente vince, senza eco verso Beta
    expect(store.getState().chatFissate).toEqual({
      ordine: [kGroup],
      aggiornatoIl: 20_000,
    });
    expect(sentSyncFrames).toHaveLength(0);

    // When: Beta invia sync.snapshot_pinned ancora più recente -> applicato
    const newerSnapshot = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_pinned',
      ordine: [],
      aggiornatoIl: 25_000,
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: newerSnapshot,
      }),
    );
    await flushMicrotasks();

    expect(store.getState().chatFissate).toEqual({
      ordine: [],
      aggiornatoIl: 25_000,
    });
  });

  it('non emette delta relazione.imposta ridondanti alla riconnessione di contatti invariati ma propaga modifiche reali', async () => {
    // Given: dispositivo Alpha e Beta online con contatto Bob già noto e ricevuta salvata
    const store = createTestStore();
    const ricevuta = {
      nickname: 'bob',
      publicKey: toBase64Url(new Uint8Array(HYBRID_PUBLIC_KEY_BYTES).fill(1)),
      signature: toBase64Url(new Uint8Array(HYBRID_SIGNATURE_BYTES).fill(2)),
    };
    store.dispatch(
      contattoAssociato({
        tacitusId: bobId,
        nickname: 'bob',
        online: true,
        peerFeatures: ['offline_delivery'],
      }),
    );
    store.dispatch(
      ricevutaRiconnessioneSalvata({ tacitusId: bobId, ricevuta }),
    );
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    const logLenBefore = store.getState().dispositivi.logSync.length;
    sentSyncFrames = [];

    // When: il relay si riconnette (portando stato a 'da-riattivare') e restituisce contattoAssociato e ricevuta invariati
    store.dispatch(
      contattoAssociato({
        tacitusId: bobId,
        nickname: 'bob',
        online: true,
        peerFeatures: ['offline_delivery'],
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: bobId,
        nickname: 'bob',
        online: false,
        peerFeatures: ['offline_delivery'],
      }),
    );
    store.dispatch(
      ricevutaRiconnessioneSalvata({ tacitusId: bobId, ricevuta }),
    );
    await flushMicrotasks();

    // Then: nessuna operazione relazione.imposta spuria accodata né inviata al dispositivo gemello
    expect(store.getState().dispositivi.logSync.length).toBe(logLenBefore);
    expect(sentSyncFrames).toHaveLength(0);

    // When: cambia il nickname del contatto o arriva una ricevuta aggiornata
    const updatedReceipt = {
      nickname: 'bob_nuovo',
      publicKey: toBase64Url(new Uint8Array(HYBRID_PUBLIC_KEY_BYTES).fill(1)),
      signature: toBase64Url(new Uint8Array(HYBRID_SIGNATURE_BYTES).fill(3)),
    };
    store.dispatch(
      contattoAssociato({
        tacitusId: bobId,
        nickname: 'bob_nuovo',
        online: true,
        peerFeatures: ['offline_delivery'],
      }),
    );
    store.dispatch(
      ricevutaRiconnessioneSalvata({
        tacitusId: bobId,
        ricevuta: updatedReceipt,
      }),
    );
    await flushMicrotasks();

    // Then: entrambe le variazioni reali emettono relazione.imposta
    const envelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    const relationOps = envelopes.flatMap(env => {
      const typed = env as { kind: string; entries?: EventoLogSync[] };
      return typed.kind === 'sync.delta' && typed.entries
        ? typed.entries
            .map(e => e.op)
            .filter(op => op.kind === 'relazione.imposta')
        : [];
    });
    expect(relationOps).toHaveLength(2);
    expect(relationOps[0]).toMatchObject({
      kind: 'relazione.imposta',
      contatto: { tacitusId: bobId, nickname: 'bob_nuovo' },
    });
    expect(relationOps[1]).toMatchObject({
      kind: 'relazione.imposta',
      contatto: {
        tacitusId: bobId,
        nickname: 'bob_nuovo',
        ricevutaRiconnessione: updatedReceipt,
      },
    });
  });

  it('non invia contact.reconnect.sync per delta relazione.imposta di contatti già attivi o bloccati', async () => {
    // Given: Alpha online con Bob già attivo e Carol bloccata
    const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    store.dispatch(
      contattoAssociato({
        tacitusId: bobId,
        nickname: 'bob',
        online: true,
      }),
    );
    store.dispatch(contattoBloccato(carolId));
    await flushMicrotasks();
    vi.mocked(mockRelay.sincronizzaRiconnessioni).mockClear();

    // When: Beta invia delta relazione.imposta con ricevuta per Bob (già attivo) e Carol (bloccata)
    const bobReceipt = {
      nickname: 'bob',
      publicKey: toBase64Url(new Uint8Array(HYBRID_PUBLIC_KEY_BYTES).fill(4)),
      signature: toBase64Url(new Uint8Array(HYBRID_SIGNATURE_BYTES).fill(5)),
    };
    const carolReceipt = {
      nickname: 'carol',
      publicKey: toBase64Url(new Uint8Array(HYBRID_PUBLIC_KEY_BYTES).fill(6)),
      signature: toBase64Url(new Uint8Array(HYBRID_SIGNATURE_BYTES).fill(7)),
    };
    const cipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.delta',
      entries: [
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 1,
          hlc: { wallMs: 12_000, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'relazione.imposta',
            contatto: {
              tacitusId: bobId,
              nickname: 'bob',
              ricevutaRiconnessione: bobReceipt,
            },
            relazione: { tacitusId: bobId, stato: 'attiva' },
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 2,
          hlc: { wallMs: 12_001, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'relazione.imposta',
            contatto: {
              tacitusId: carolId,
              nickname: 'carol',
              ricevutaRiconnessione: carolReceipt,
            },
            relazione: { tacitusId: carolId, stato: 'attiva' },
          },
        },
      ],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: cipher,
      }),
    );
    await flushMicrotasks();

    // Then: la ricevuta di Bob viene comunque salvata localmente, ma sincronizzaRiconnessioni non viene mai chiamato
    expect(
      store.getState().relazioni.contatti[bobId]?.ricevutaRiconnessione,
    ).toEqual(bobReceipt);
    expect(store.getState().relazioni.contatti[carolId]).toBeUndefined();
    expect(mockRelay.sincronizzaRiconnessioni).not.toHaveBeenCalled();
  });

  it('raggruppa in una singola chiamata sincronizzaRiconnessioni tutti i nuovi contatti con ricevuta ricevuti in un sync.delta', async () => {
    // Given: dispositivo appena associato senza contatti attivi, online verso Beta
    const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const daveId = parseTacitusId('4J4FZ-8R397-2RM8G-S59W2-S160ME');
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    vi.mocked(mockRelay.sincronizzaRiconnessioni).mockClear();

    const bobReceiptOld = {
      nickname: 'bob',
      publicKey: toBase64Url(new Uint8Array(HYBRID_PUBLIC_KEY_BYTES).fill(10)),
      signature: toBase64Url(new Uint8Array(HYBRID_SIGNATURE_BYTES).fill(11)),
    };
    const bobReceiptNew = {
      nickname: 'bob_v2',
      publicKey: toBase64Url(new Uint8Array(HYBRID_PUBLIC_KEY_BYTES).fill(10)),
      signature: toBase64Url(new Uint8Array(HYBRID_SIGNATURE_BYTES).fill(12)),
    };
    const carolReceipt = {
      nickname: 'carol',
      publicKey: toBase64Url(new Uint8Array(HYBRID_PUBLIC_KEY_BYTES).fill(13)),
      signature: toBase64Url(new Uint8Array(HYBRID_SIGNATURE_BYTES).fill(14)),
    };
    const daveReceipt = {
      nickname: 'dave',
      publicKey: toBase64Url(new Uint8Array(HYBRID_PUBLIC_KEY_BYTES).fill(15)),
      signature: toBase64Url(new Uint8Array(HYBRID_SIGNATURE_BYTES).fill(16)),
    };

    // When: Beta invia un sync.delta con 2 nuovi contatti (Bob aggiornato due volte, Carol) e Dave poi rimosso nello stesso batch
    const cipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.delta',
      entries: [
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 1,
          hlc: { wallMs: 13_000, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'relazione.imposta',
            contatto: {
              tacitusId: bobId,
              nickname: 'bob',
              ricevutaRiconnessione: bobReceiptOld,
            },
            relazione: { tacitusId: bobId, stato: 'attiva' },
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 2,
          hlc: { wallMs: 13_001, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'relazione.imposta',
            contatto: {
              tacitusId: carolId,
              nickname: 'carol',
              ricevutaRiconnessione: carolReceipt,
            },
            relazione: { tacitusId: carolId, stato: 'attiva' },
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 3,
          hlc: { wallMs: 13_002, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'relazione.imposta',
            contatto: {
              tacitusId: bobId,
              nickname: 'bob_v2',
              ricevutaRiconnessione: bobReceiptNew,
            },
            relazione: { tacitusId: bobId, stato: 'attiva' },
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 4,
          hlc: { wallMs: 13_003, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'relazione.imposta',
            contatto: {
              tacitusId: daveId,
              nickname: 'dave',
              ricevutaRiconnessione: daveReceipt,
            },
            relazione: { tacitusId: daveId, stato: 'attiva' },
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 5,
          hlc: { wallMs: 13_004, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'contatto.rimuovi',
            contattoId: daveId,
          },
        },
      ],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: cipher,
      }),
    );
    await flushMicrotasks();

    // Then: sincronizzaRiconnessioni viene invocato UNA SOLA volta con il batch deduplicato (Bob v2 + Carol, escluso Dave rimosso)
    expect(mockRelay.sincronizzaRiconnessioni).toHaveBeenCalledTimes(1);
    expect(mockRelay.sincronizzaRiconnessioni).toHaveBeenCalledWith([
      { tacitusId: bobId, ...bobReceiptNew },
      { tacitusId: carolId, ...carolReceipt },
    ]);
  });

  it('sincronizza messaggio.fissa tra dispositivi gemelli via delta HLC e snapshot (1:1, gruppo, salvati)', async () => {
    // Given: Alpha e Beta accoppiati online con 1:1, gruppo attivo e Messaggi salvati
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    const groupId = parseGroupId(generateGroupId());
    const certSig = toBase64Url(
      await sign(
        aliceAlpha,
        groupMemberPayload(
          groupId,
          aliceAlpha.tacitusId,
          aliceAlpha.tacitusId,
          1n,
          'Team Pin',
        ),
      ),
    );
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'bob', online: true }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: bobId,
        messaggio: {
          id: 'dm-pin-1',
          direzione: 'ricevuto',
          testo: 'Nota 1:1',
          creatoIl: 1_000,
        },
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Team Pin',
        creatoreId: aliceAlpha.tacitusId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: aliceAlpha.nickname,
          creatorePublicKey: toBase64Url(aliceAlpha.publicKey),
          epoca: 1,
          firma: certSig,
        },
        membri: {
          [aliceAlpha.tacitusId]: {
            tacitusId: aliceAlpha.tacitusId,
            nickname: aliceAlpha.nickname,
            epoca: 1,
          },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [
          {
            id: 'grp-pin-1',
            mittenteId: aliceAlpha.tacitusId,
            mittenteNickname: aliceAlpha.nickname,
            direzione: 'inviato',
            testo: 'Nota gruppo',
            creatoIl: 2_000,
          },
        ],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(
      messaggioSalvatoAggiunto({
        id: 'saved-pin-1',
        direzione: 'inviato',
        testo: 'Appunto salvato',
        creatoIl: 3_000,
      }),
    );
    await flushMicrotasks();
    sentSyncFrames = [];

    // When: Alpha fissa messaggi in 1:1, gruppo e Messaggi salvati
    store.dispatch(
      messaggioFissatoApplicato({
        tacitusId: bobId,
        targetMessageId: 'dm-pin-1',
        fissato: true,
        fissatoIl: 5_000,
        fissatoDa: aliceAlpha.tacitusId,
      }),
    );
    store.dispatch(
      messaggioGruppoFissatoApplicato({
        groupId,
        targetMessageId: 'grp-pin-1',
        fissato: true,
        fissatoIl: 6_000,
        fissatoDa: aliceAlpha.tacitusId,
      }),
    );
    store.dispatch(
      messaggioSalvatoFissatoApplicato({
        targetMessageId: 'saved-pin-1',
        fissato: true,
        fissatoIl: 7_000,
        fissatoDa: aliceAlpha.tacitusId,
      }),
    );
    await flushMicrotasks();

    // Then: emette 3 delta messaggio.fissa verso Beta
    const deltaEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    const pinOps = deltaEnvelopes.flatMap(env => {
      const typed = env as { kind: string; entries?: EventoLogSync[] };
      return typed.kind === 'sync.delta' && typed.entries
        ? typed.entries
            .map(e => e.op)
            .filter(op => op.kind === 'messaggio.fissa')
        : [];
    });
    expect(pinOps).toEqual([
      {
        kind: 'messaggio.fissa',
        scopeKind: 'contatto',
        scopeId: bobId,
        targetMessageId: 'dm-pin-1',
        fissato: true,
        fissatoIl: 5_000,
        fissatoDa: aliceAlpha.tacitusId,
      },
      {
        kind: 'messaggio.fissa',
        scopeKind: 'gruppo',
        scopeId: groupId,
        targetMessageId: 'grp-pin-1',
        fissato: true,
        fissatoIl: 6_000,
        fissatoDa: aliceAlpha.tacitusId,
      },
      {
        kind: 'messaggio.fissa',
        scopeKind: 'salvati',
        scopeId: 'salvati',
        targetMessageId: 'saved-pin-1',
        fissato: true,
        fissatoIl: 7_000,
        fissatoDa: aliceAlpha.tacitusId,
      },
    ]);

    // When: Beta richiede snapshot completo -> Alpha include messaggiFissati in snapshot_conv, snapshot_group, snapshot_saved
    sentSyncFrames = [];
    const snapReq = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_request',
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: snapReq,
      }),
    );
    await flushMicrotasks();

    const snapEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    expect(snapEnvelopes).toContainEqual(
      expect.objectContaining({
        kind: 'sync.snapshot_conv',
        tacitusId: bobId,
        messaggiFissati: [
          {
            messageId: 'dm-pin-1',
            fissatoIl: 5_000,
            fissatoDa: aliceAlpha.tacitusId,
          },
        ],
      }),
    );
    expect(snapEnvelopes).toContainEqual(
      expect.objectContaining({
        kind: 'sync.snapshot_group',
        groupId,
        messaggiFissati: [
          {
            messageId: 'grp-pin-1',
            fissatoIl: 6_000,
            fissatoDa: aliceAlpha.tacitusId,
          },
        ],
      }),
    );
    expect(snapEnvelopes).toContainEqual(
      expect.objectContaining({
        kind: 'sync.snapshot_saved',
        messaggiFissati: [
          {
            messageId: 'saved-pin-1',
            fissatoIl: 7_000,
            fissatoDa: aliceAlpha.tacitusId,
          },
        ],
      }),
    );

    // When: Beta invia un delta messaggio.fissa per rimuovere il pin da 1:1 e fissare un altro in salvati
    sentSyncFrames = [];
    const remoteDelta = await encryptSyncPayload(syncKey, {
      kind: 'sync.delta',
      entries: [
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 1,
          hlc: { wallMs: 8_000, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'messaggio.fissa',
            scopeKind: 'contatto',
            scopeId: bobId,
            targetMessageId: 'dm-pin-1',
            fissato: false,
            fissatoIl: 8_000,
            fissatoDa: aliceAlpha.tacitusId,
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 2,
          hlc: { wallMs: 8_100, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'messaggio.fissa',
            scopeKind: 'gruppo',
            scopeId: groupId,
            targetMessageId: 'grp-pin-1',
            fissato: false,
            fissatoIl: 8_100,
            fissatoDa: aliceAlpha.tacitusId,
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 3,
          hlc: { wallMs: 8_200, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'messaggio.fissa',
            scopeKind: 'salvati',
            scopeId: 'salvati',
            targetMessageId: 'saved-pin-1',
            fissato: false,
            fissatoIl: 8_200,
            fissatoDa: aliceAlpha.tacitusId,
          },
        },
      ],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: remoteDelta,
      }),
    );
    await flushMicrotasks();

    // Then: tutti e 3 i pin vengono rimossi senza eco verso Beta
    expect(
      store.getState().conversazioni.perContatto[bobId].messaggiFissati,
    ).toEqual([]);
    expect(store.getState().gruppi.perGruppo[groupId].messaggiFissati).toEqual(
      [],
    );
    expect(store.getState().messaggiSalvati.dati.messaggiFissati).toEqual([]);
    expect(sentSyncFrames).toHaveLength(0);
  });

  it('preserva vocale valido in delta e snapshot multi-device (1:1, gruppo, salvati) e rifiuta vocale malformato', () => {
    // Given
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = parseGroupId(generateGroupId());
    const validVocale = {
      blobId: 'voice_sync_blob_0123456789abcdef',
      key: 'A'.repeat(43),
      iv: 'B'.repeat(16),
      sha256: 'C'.repeat(43),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 5_000,
      sizeBytes: 10_240,
      waveform: [5, 30, 75, 40],
    };

    // When: decodifica delta e snapshot contenenti messaggi vocali
    const delta = parseDecryptedEnvelope({
      kind: 'sync.delta',
      entries: [
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 1,
          hlc: { wallMs: 1_000, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'messaggio.contatto',
            contattoId: bobId,
            messaggio: {
              id: 'dm-voice-1',
              direzione: 'inviato',
              testo: '',
              creatoIl: 1_000,
              vocale: validVocale,
            },
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 2,
          hlc: { wallMs: 1_100, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'messaggio.gruppo',
            groupId,
            messaggio: {
              id: 'grp-voice-1',
              mittenteId: bobId,
              mittenteNickname: 'bob',
              direzione: 'ricevuto',
              testo: '',
              creatoIl: 1_100,
              vocale: validVocale,
            },
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 3,
          hlc: { wallMs: 1_200, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'messaggio.salvato',
            messaggio: {
              id: 'saved-voice-1',
              direzione: 'inviato',
              testo: '',
              creatoIl: 1_200,
              vocale: validVocale,
            },
          },
        },
      ],
    });
    const convSnap = parseDecryptedEnvelope({
      kind: 'sync.snapshot_conv',
      tacitusId: bobId,
      messaggi: [
        {
          id: 'dm-voice-snap',
          direzione: 'ricevuto',
          testo: '',
          creatoIl: 1_500,
          vocale: validVocale,
        },
      ],
    });
    const invalidDelta = parseDecryptedEnvelope({
      kind: 'sync.delta',
      entries: [
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 4,
          hlc: { wallMs: 1_300, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'messaggio.contatto',
            contattoId: bobId,
            messaggio: {
              id: 'dm-voice-bad',
              direzione: 'inviato',
              testo: '',
              creatoIl: 1_300,
              vocale: { ...validVocale, key: 'bad' },
            },
          },
        },
      ],
    });

    // Then
    expect(delta?.kind).toBe('sync.delta');
    if (delta?.kind === 'sync.delta') {
      expect(delta.entries).toHaveLength(3);
      for (const entry of delta.entries) {
        if (
          entry.op.kind === 'messaggio.contatto' ||
          entry.op.kind === 'messaggio.gruppo' ||
          entry.op.kind === 'messaggio.salvato'
        ) {
          expect(entry.op.messaggio.vocale).toEqual(validVocale);
        }
      }
    }
    expect(convSnap?.kind).toBe('sync.snapshot_conv');
    if (convSnap?.kind === 'sync.snapshot_conv') {
      expect(convSnap.messaggi[0].vocale).toEqual(validVocale);
    }
    expect(invalidDelta).toBeUndefined();
  });

  it('invia un solo batch deduplicato sincronizzaRiconnessioni su sync.snapshot_contacts escludendo contatti bloccati, già attivi o senza ricevuta e rispettando MAX_RECONNECT_RECEIPTS', async () => {
    // Given: Alpha online collegato a Beta; bobId è bloccato e activeId ha già relazione attiva
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    const activeContact = await createIdentity('attivo');
    const pendingContact1 = await createIdentity('carlo');
    const pendingContact2 = await createIdentity('elena');
    const noReceiptContact = await createIdentity('senzaricevuta');

    const validPublicKey = toBase64Url(
      new Uint8Array(HYBRID_PUBLIC_KEY_BYTES).fill(4),
    );
    const validSignature1 = toBase64Url(
      new Uint8Array(HYBRID_SIGNATURE_BYTES).fill(7),
    );
    const validSignature2 = toBase64Url(
      new Uint8Array(HYBRID_SIGNATURE_BYTES).fill(9),
    );

    store.dispatch(
      contattoAssociato({
        tacitusId: activeContact.tacitusId,
        nickname: 'attivo',
        online: true,
      }),
    );
    store.dispatch(contattoBloccato(bobId));
    vi.mocked(mockRelay.sincronizzaRiconnessioni).mockClear();

    // When: arriva sync.snapshot_contacts con contatti bloccati, già attivi, duplicati e nuovi con/senza ricevuta
    const snapshotCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_contacts',
      contatti: [
        {
          tacitusId: bobId,
          nickname: 'bob',
          ricevutaRiconnessione: {
            nickname: 'bob',
            publicKey: validPublicKey,
            signature: validSignature1,
          },
        },
        {
          tacitusId: activeContact.tacitusId,
          nickname: 'attivo',
          ricevutaRiconnessione: {
            nickname: 'attivo',
            publicKey: validPublicKey,
            signature: validSignature1,
          },
        },
        {
          tacitusId: pendingContact1.tacitusId,
          nickname: 'carlo',
          ricevutaRiconnessione: {
            nickname: 'carlo',
            publicKey: validPublicKey,
            signature: validSignature1,
          },
        },
        {
          tacitusId: pendingContact1.tacitusId,
          nickname: 'carlo',
          ricevutaRiconnessione: {
            nickname: 'carlo',
            publicKey: validPublicKey,
            signature: validSignature2,
          },
        },
        {
          tacitusId: pendingContact2.tacitusId,
          nickname: 'elena',
          ricevutaRiconnessione: {
            nickname: 'elena',
            publicKey: validPublicKey,
            signature: validSignature2,
          },
        },
        {
          tacitusId: noReceiptContact.tacitusId,
          nickname: 'senzaricevuta',
        },
      ],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: snapshotCipher,
      }),
    );
    await flushMicrotasks();

    // Then: sincronizzaRiconnessioni viene invocato UNA volta con il solo batch deduplicato [carlo, elena]
    expect(mockRelay.sincronizzaRiconnessioni).toHaveBeenCalledTimes(1);
    expect(mockRelay.sincronizzaRiconnessioni).toHaveBeenCalledWith([
      {
        tacitusId: pendingContact1.tacitusId,
        nickname: 'carlo',
        publicKey: validPublicKey,
        signature: validSignature2,
      },
      {
        tacitusId: pendingContact2.tacitusId,
        nickname: 'elena',
        publicKey: validPublicKey,
        signature: validSignature2,
      },
    ]);

    // When: il relay non è online ('connecting') e riceve uno snapshot con ricevuta -> applica il contatto ma NON invia sincronizzaRiconnessioni
    vi.mocked(mockRelay.sincronizzaRiconnessioni).mockClear();
    store.dispatch(relayInConnessione());
    const offlineContact = await createIdentity('offlinepeer');
    const offlineCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_contacts',
      contatti: [
        {
          tacitusId: offlineContact.tacitusId,
          nickname: 'offlinepeer',
          ricevutaRiconnessione: {
            nickname: 'offlinepeer',
            publicKey: validPublicKey,
            signature: validSignature1,
          },
        },
      ],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: offlineCipher,
      }),
    );
    await flushMicrotasks();

    // Then: il contatto è applicato nello store ma nessuna chiamata relay avviene mentre non è online
    expect(
      store.getState().relazioni.contatti[offlineContact.tacitusId],
    ).toBeDefined();
    expect(mockRelay.sincronizzaRiconnessioni).not.toHaveBeenCalled();

    // When: torna online e riceve più di MAX_RECONNECT_RECEIPTS contatti con ricevuta -> troncato a MAX_RECONNECT_RECEIPTS
    store.dispatch(relayConnesso());
    vi.mocked(mockRelay.sincronizzaRiconnessioni).mockClear();
    const overflowContacts = [];
    for (let i = 0; i < MAX_RECONNECT_RECEIPTS + 3; i += 1) {
      const peer = await createIdentity(`peer${i}`);
      overflowContacts.push({
        tacitusId: peer.tacitusId,
        nickname: `peer${i}`,
        ricevutaRiconnessione: {
          nickname: `peer${i}`,
          publicKey: validPublicKey,
          signature: validSignature1,
        },
      });
    }
    const overflowCipher = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_contacts',
      contatti: overflowContacts,
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: overflowCipher,
      }),
    );
    await flushMicrotasks();

    // Then: un singolo batch con lunghezza esatta MAX_RECONNECT_RECEIPTS
    expect(mockRelay.sincronizzaRiconnessioni).toHaveBeenCalledTimes(1);
    const batchArg = vi.mocked(mockRelay.sincronizzaRiconnessioni).mock
      .calls[0][0];
    expect(batchArg).toHaveLength(MAX_RECONNECT_RECEIPTS);
  });

  it('riceve delta cifrati con accountSyncKey (v: acct1) dalla coda offline anche senza sessione ECDH attiva', async () => {
    // Given: Alpha online ma SENZA handshake ECDH con Beta (Beta è già tornato offline)
    const store = createTestStore();
    memorizzaIdentitaLocale(aliceAlpha);
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceAlpha.nickname,
        tacitusId: aliceAlpha.tacitusId,
      }),
    );
    store.dispatch(dispositivoLocaleImpostato(ALPHA_DEVICE_ID));
    store.dispatch(relayConnesso());

    const accountKey = (await getAccountSyncKeyForIdentity(aliceBeta))!;
    const offlineBody = await encryptAccountSyncPayload(
      accountKey,
      {
        kind: 'sync.delta',
        entries: [
          {
            originDeviceId: BETA_DEVICE_ID,
            seq: 1,
            hlc: { wallMs: 5_000, counter: 0, deviceId: BETA_DEVICE_ID },
            op: {
              kind: 'messaggio.salvato',
              messaggio: {
                id: 'offline-acct-msg',
                direzione: 'inviato',
                testo: 'sincronizzato offline',
                creatoIl: 5_000,
              },
            },
          },
        ],
      },
      {
        tacitusId: aliceAlpha.tacitusId,
        fromDeviceId: BETA_DEVICE_ID,
        toDeviceId: ALPHA_DEVICE_ID,
      },
    );

    // When: il relay consegna il frame dalla coda offline
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: offlineBody,
      }),
    );
    await flushMicrotasks();

    // Then: il messaggio è applicato su Alpha senza aver mai scambiato un handshake ECDH
    expect(getPeerSyncKey(BETA_DEVICE_ID)).toBeUndefined();
    expect(store.getState().messaggiSalvati.dati.messaggi).toContainEqual(
      expect.objectContaining({
        id: 'offline-acct-msg',
        testo: 'sincronizzato offline',
      }),
    );
  });

  it('collega siblingCallBridge: invia/riceve controlli chiamata (mai in logSync), segnali WebRTC e invoca onSiblingDeviceReady post-handshake', async () => {
    // Given
    const onControlEnvelope = vi.fn();
    const onWebRtcSignal = vi.fn();
    const onSiblingDeviceReady = vi.fn();
    registerSiblingCallReceiver({
      onControlEnvelope,
      onWebRtcSignal,
      onSiblingDeviceReady,
    });
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);

    // Then: onSiblingDeviceReady è stato invocato dopo il completamento handshake
    expect(onSiblingDeviceReady).toHaveBeenCalledWith(BETA_DEVICE_ID);
    const logLenBefore = store.getState().dispositivi.logSync.length;
    sentSyncFrames = [];

    // When: callManager invia controllo chiamata e segnale webrtc.offer tramite SiblingCallTransport
    const transport = getSiblingCallTransport();
    expect(transport).toBeDefined();
    await transport!.sendControl({
      kind: 'call.sibling_state',
      active: true,
      callId: 'call-1',
      scopeKind: 'contatto',
      scopeId: bobId,
      videoActive: true,
      iniziataIl: 12_345,
    });
    await transport!.sendWebRtcSignal(BETA_DEVICE_ID, 'webrtc.offer', {
      sdp: 'v=0\r\nfake-offer',
    });

    // Then: cifrati e inviati sul relay senza mai toccare logSync
    expect(store.getState().dispositivi.logSync).toHaveLength(logLenBefore);
    const deltaFrame = sentSyncFrames.find(f => f.syncKind === 'delta');
    const offerFrame = sentSyncFrames.find(f => f.syncKind === 'webrtc.offer');
    expect(deltaFrame?.toDeviceId).toBe(BETA_DEVICE_ID);
    expect(offerFrame?.toDeviceId).toBe(BETA_DEVICE_ID);
    expect(await decryptSyncPayload(syncKey, deltaFrame!.body)).toMatchObject({
      kind: 'call.sibling_state',
      callId: 'call-1',
    });
    expect(await decryptSyncPayload(syncKey, offerFrame!.body)).toEqual({
      sdp: 'v=0\r\nfake-offer',
    });

    // When: riceve un controllo chiamata (delta) e un segnale webrtc.ice da Beta
    const incomingControl = await encryptSyncPayload(syncKey, {
      kind: 'call.sibling_media_state',
      callId: 'call-1',
      video: false,
      audioMuto: true,
    });
    const incomingIce = await encryptSyncPayload(syncKey, {
      candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host',
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: incomingControl,
      }),
    );
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'webrtc.ice',
        body: incomingIce,
      }),
    );
    await flushMicrotasks();

    // Then: inoltrati direttamente al receiver senza toccare logSync
    expect(onControlEnvelope).toHaveBeenCalledWith(BETA_DEVICE_ID, {
      kind: 'call.sibling_media_state',
      callId: 'call-1',
      video: false,
      audioMuto: true,
    });
    expect(onWebRtcSignal).toHaveBeenCalledWith(BETA_DEVICE_ID, 'webrtc.ice', {
      candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host',
    });
    expect(store.getState().dispositivi.logSync).toHaveLength(logLenBefore);
  });

  it('sincronizza chat.archiviate, contatto.nickname_locale, aggiuntoIl, Gruppo.creatoIl, preferenze.aggiorna, tombstone, nonLetti 1:1 e sync.snapshot_read', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const validGroup = {
      ...(await makeSignedActiveGroup(groupId)),
      creatoIl: 444_444,
    };
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: bobId,
        nickname: 'bob',
        online: true,
        associatoIl: 222_222,
      }),
    );
    store.dispatch(gruppoCreato(validGroup));
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    sentSyncFrames = [];

    // When: Alpha archivia una chat, cambia nickname locale di Bob, disabilita foto, imposta consenso e fa rollback messaggio (tombstone)
    const bobKey = chiaveChatContatto(bobId);
    store.dispatch(
      chatArchiviataAlternata({ chiave: bobKey, aggiornatoIl: 10_000 }),
    );
    store.dispatch(
      rimuoviArchivioSuMessaggioImpostato({
        valore: false,
        aggiornatoIl: 10_100,
      }),
    );
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: bobId,
        nicknameLocale: 'Roberto',
      }),
    );
    store.dispatch(ricezioneFotoCambiata(false));
    store.dispatch(
      consensoFotoCambiato({ tacitusId: bobId, consenso: 'block' }),
    );
    store.dispatch(
      messaggioInviato({
        tacitusId: bobId,
        messaggio: {
          id: 'phantom-dm-1',
          direzione: 'inviato',
          testo: 'non consegnato',
          creatoIl: 10_200,
        },
      }),
    );
    store.dispatch(
      messaggioNonInviato({
        tacitusId: bobId,
        messageId: 'phantom-dm-1',
        testo: 'non consegnato',
      }),
    );
    store.dispatch(
      messaggioGruppoInviato({
        groupId,
        messaggio: {
          id: 'phantom-grp-1',
          mittenteId: aliceAlpha.tacitusId,
          mittenteNickname: aliceAlpha.nickname,
          direzione: 'inviato',
          testo: 'fallito',
          creatoIl: 10_300,
        },
      }),
    );
    store.dispatch(
      messaggioGruppoNonInviato({
        groupId,
        messageId: 'phantom-grp-1',
        testo: 'fallito',
      }),
    );
    await flushMicrotasks();

    // Then: tutti i delta attesi sono emessi
    const emittedOps = (
      await Promise.all(
        sentSyncFrames
          .filter(f => f.syncKind === 'delta')
          .map(f => decryptSyncPayload(syncKey, f.body)),
      )
    ).flatMap(env =>
      (env as { kind: string; entries?: EventoLogSync[] }).kind === 'sync.delta'
        ? ((env as { entries: EventoLogSync[] }).entries.map(e => e.op) ?? [])
        : [],
    );
    expect(emittedOps).toContainEqual(
      expect.objectContaining({
        kind: 'chat.archiviate',
        chiavi: [bobKey],
        rimuoviAllArrivoMessaggio: false,
      }),
    );
    expect(emittedOps).toContainEqual(
      expect.objectContaining({
        kind: 'contatto.nickname_locale',
        contattoId: bobId,
        nicknameLocale: 'Roberto',
      }),
    );
    // Global reception and the independent contact preference travel as separate updates.
    expect(emittedOps).toContainEqual(
      expect.objectContaining({
        kind: 'preferenze.aggiorna',
        albumAbilitate: false,
      }),
    );
    expect(emittedOps).toContainEqual(
      expect.objectContaining({
        kind: 'preferenze.aggiorna',
        consensoFotoContatti: { [bobId]: 'block' },
      }),
    );
    expect(emittedOps).toContainEqual({
      kind: 'tombstone',
      scopeKind: 'contatto',
      entityId: `${bobId}:phantom-dm-1`,
    });
    expect(emittedOps).toContainEqual({
      kind: 'tombstone',
      scopeKind: 'gruppo',
      entityId: `${groupId}:phantom-grp-1`,
    });

    // When: Beta richiede snapshot completo -> Alpha invia snapshot con archived, preferences, contacts (nicknameLocale+aggiuntoIl), group (creatoIl) e snapshot_read
    sentSyncFrames = [];
    const reqBody = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_request',
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: reqBody,
      }),
    );
    await flushMicrotasks();
    const snapshotEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    expect(snapshotEnvelopes).toContainEqual(
      expect.objectContaining({
        kind: 'sync.snapshot_archived',
        chiavi: [bobKey],
        rimuoviAllArrivoMessaggio: false,
      }),
    );
    expect(snapshotEnvelopes).toContainEqual(
      expect.objectContaining({
        kind: 'sync.snapshot_preferences',
        albumAbilitate: false,
        consensoFotoContatti: { [bobId]: 'block' },
      }),
    );
    expect(snapshotEnvelopes).toContainEqual(
      expect.objectContaining({
        kind: 'sync.snapshot_contacts',
        contatti: expect.arrayContaining([
          expect.objectContaining({
            tacitusId: bobId,
            nicknameLocale: 'Roberto',
            aggiuntoIl: 222_222,
          }),
        ]),
      }),
    );
    expect(snapshotEnvelopes).toContainEqual(
      expect.objectContaining({
        kind: 'sync.snapshot_group',
        groupId,
        creatoIl: 444_444,
      }),
    );

    // When: Beta invia delta con messaggio.contatto ricevuto (incrementa nonLetti), tombstone (rimuove fantasma senza toccare bozza), nickname_locale, archiviate, preferenze e sync.snapshot_read
    store.dispatch(bozzaAggiornata({ tacitusId: bobId, bozza: 'mia bozza' }));
    const preferenceTime = Date.now() + 60_000;
    const remoteDeltaBody = await encryptSyncPayload(syncKey, {
      kind: 'sync.delta',
      entries: [
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 1,
          hlc: { wallMs: 20_000, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'messaggio.contatto',
            contattoId: bobId,
            messaggio: {
              id: 'dm-unread-1',
              direzione: 'ricevuto',
              testo: 'nuovo da bob',
              creatoIl: 20_000,
            },
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 2,
          hlc: { wallMs: 20_100, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'messaggio.contatto',
            contattoId: bobId,
            messaggio: {
              id: 'dm-to-rollback',
              direzione: 'inviato',
              testo: 'fantasma',
              creatoIl: 20_100,
            },
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 3,
          hlc: { wallMs: 20_200, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'tombstone',
            scopeKind: 'contatto',
            entityId: `${bobId}:dm-to-rollback`,
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 4,
          hlc: { wallMs: 20_300, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'contatto.nickname_locale',
            contattoId: bobId,
            nicknameLocale: 'Bobbino',
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 5,
          hlc: { wallMs: 20_400, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'chat.archiviate',
            chiavi: [],
            rimuoviAllArrivoMessaggio: true,
            aggiornatoIl: 30_000,
          },
        },
        {
          originDeviceId: BETA_DEVICE_ID,
          seq: 6,
          hlc: { wallMs: 20_500, counter: 0, deviceId: BETA_DEVICE_ID },
          op: {
            kind: 'preferenze.aggiorna',
            albumAbilitate: true,
            consensoFotoContatti: { [bobId]: 'allow' },
            aggiornatoIl: preferenceTime,
          },
        },
      ],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: remoteDeltaBody,
      }),
    );
    await flushMicrotasks();

    // Then: tutti applicati correttamente su Alpha
    const convAfter = store.getState().conversazioni.perContatto[bobId];
    expect(convAfter.nonLetti).toBe(1);
    expect(convAfter.messaggi.map(m => m.id)).toEqual(['dm-unread-1']);
    expect(convAfter.bozza).toBe('mia bozza');
    expect(store.getState().relazioni.contatti[bobId].nicknameLocale).toBe(
      'Bobbino',
    );
    expect(store.getState().chatArchiviate.chiavi).toEqual([]);
    expect(store.getState().chatArchiviate.rimuoviAllArrivoMessaggio).toBe(
      true,
    );
    expect(store.getState().album.preferenze).toEqual({
      abilitate: true,
      contatti: { [bobId]: 'allow' },
      aggiornamenti: { abilitate: preferenceTime, [bobId]: preferenceTime },
    });

    // When: arriva sync.snapshot_read con lettoFinoA = 20_000 -> azzera nonLetti
    const readSnapBody = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_read',
      cursori: [{ scopeKind: 'contatto', scopeId: bobId, lettoFinoA: 20_000 }],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: readSnapBody,
      }),
    );
    await flushMicrotasks();
    expect(store.getState().conversazioni.perContatto[bobId].nonLetti).toBe(0);
  });

  it('ritenta il vocale offline quando la lista dei dispositivi arriva dopo il drenaggio', async () => {
    // Given
    const store = createTestStore();
    memorizzaIdentitaLocale(aliceAlpha);
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceAlpha.nickname,
        tacitusId: aliceAlpha.tacitusId,
        appLockAttivo: false,
      }),
    );
    store.dispatch(dispositivoLocaleImpostato(ALPHA_DEVICE_ID));
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const voice = await prepareSavedVoiceMessage(
      aliceAlpha,
      {
        bytes,
        durationMs: 1200,
        waveform: [16, 24],
        mimeType: 'audio/webm',
      },
      { isOnline: () => false },
    );
    loadCachedVoiceBlobMock.mockResolvedValue(bytes);
    const upload = vi.fn(async (_input: RequestInfo | URL, init: RequestInit) =>
      Response.json(
        {
          blob_id: 'sync_voice_0123456789abcdef',
          expires_at: 1_900_000_000,
          size_bytes: (init.body as Uint8Array).byteLength,
        },
        { status: 201 },
      ),
    );
    vi.stubGlobal('fetch', upload);
    impostaMediaToken('media-tok-voice');

    // When
    store.dispatch(relayConnesso(undefined));
    store.dispatch(codaDrenata());
    await flushMicrotasks();

    // Then
    expect(getPendingSavedVoiceUploadIds()).toEqual([voice.blobId]);
    expect(upload).not.toHaveBeenCalled();

    // When
    await setupOnlineTwoSymmetricDevices(store);

    // Then
    await vi.waitFor(() => expect(getPendingSavedVoiceUploadIds()).toEqual([]));
    expect(upload).toHaveBeenCalledExactlyOnceWith(
      SYNC_MEDIA_ENDPOINT,
      expect.objectContaining({ method: 'POST' }),
    );
    expect(loadCachedVoiceBlobMock).toHaveBeenCalledTimes(1);
    expect(sentSyncFrames).toContainEqual(
      expect.objectContaining({
        syncKind: 'delta',
        toDeviceId: BETA_DEVICE_ID,
      }),
    );
  });

  it('verifica la disponibilità con un dispositivo collegato senza trasferire l’allegato', async () => {
    // Given
    const store = createTestStore();
    const key = await setupOnlineTwoSymmetricDevices(store);
    const id = crypto.randomUUID();
    sentSyncFrames = [];
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);

    // When
    const result = checkSyncedAsset('file', bobId, id);
    await flushMicrotasks(12);
    const query = (await decryptSyncPayload(key, sentSyncFrames[0].body)) as {
      requestId: string;
    };
    const body = await encryptSyncPayload(key, {
      kind: 'sync.asset_status',
      requestId: query.requestId,
      available: true,
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body,
      }),
    );

    // Then
    expect(query).toMatchObject({
      kind: 'sync.asset_check',
      assetId: id,
      scopeId: bobId,
      assetKind: 'file',
    });
    await expect(result).resolves.toEqual([
      { deviceId: BETA_DEVICE_ID, available: true },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('risponde alla verifica con unicamente la disponibilità cifrata e il codice della richiesta', async () => {
    // Given
    const store = createTestStore();
    const key = await setupOnlineTwoSymmetricDevices(store);
    const requestId = crypto.randomUUID();
    sentSyncFrames = [];
    loadAlbumMock.mockRejectedValue(new Error('assente'));
    const body = await encryptSyncPayload(key, {
      kind: 'sync.asset_check',
      requestId,
      assetKind: 'album',
      scopeId: bobId,
      assetId: crypto.randomUUID(),
    });

    // When
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body,
      }),
    );
    await flushMicrotasks(12);

    // Then
    expect(sentSyncFrames).toHaveLength(1);
    expect(await decryptSyncPayload(key, sentSyncFrames[0].body)).toEqual({
      kind: 'sync.asset_status',
      requestId,
      available: false,
    });
  });

  it('sincronizza media ibridi: sync.asset_blob su /ws/media/sync (<= 5 MiB) e fallback chunked P2P (sync.asset_request -> meta/chunk/ack) con assetSincronizzato', async () => {
    // Given: WebP valido, mediaToken attivo e finto endpoint /ws/media/sync
    const makeValidWebP = (): Uint8Array => {
      const bytes = new Uint8Array(26);
      const view = new DataView(bytes.buffer);
      bytes.set([0x52, 0x49, 0x46, 0x46], 0);
      view.setUint32(4, 18, true);
      bytes.set([0x57, 0x45, 0x42, 0x50], 8);
      bytes.set([0x56, 0x50, 0x38, 0x4c], 12);
      view.setUint32(16, 6, true);
      bytes[20] = 0x2f;
      return bytes;
    };
    const webpBytes = makeValidWebP();
    const albumId = crypto.randomUUID();
    const webpDataUrl =
      'data:image/webp;base64,' +
      toBase64Url(webpBytes).replace(/-/g, '+').replace(/_/g, '/');

    const storedSyncBlobs = new Map<string, Uint8Array>();
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST' && url === SYNC_MEDIA_ENDPOINT) {
          const bodyBytes = new Uint8Array(init.body as Uint8Array);
          const blobId = 'sync_blob_album_0123456789abcdef';
          storedSyncBlobs.set(blobId, bodyBytes);
          return new Response(
            JSON.stringify({
              blob_id: blobId,
              expires_at: 1_900_000_000,
              size_bytes: bodyBytes.byteLength,
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (
          init?.method === 'GET' &&
          url.startsWith(`${SYNC_MEDIA_ENDPOINT}/`)
        ) {
          const blobId = decodeURIComponent(
            url.slice(`${SYNC_MEDIA_ENDPOINT}/`.length),
          );
          const data = storedSyncBlobs.get(blobId);
          return data
            ? new Response(new Uint8Array(data), { status: 200 })
            : new Response(null, { status: 404 });
        }
        return new Response(null, { status: 404 });
      },
    );
    vi.stubGlobal('fetch', fetchMock);
    impostaMediaToken('media-tok-hybrid');

    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'bob', online: true }),
    );
    store.dispatch(
      consensoFotoCambiato({ tacitusId: bobId, consenso: 'allow' }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: bobId,
        messaggio: {
          id: albumId,
          direzione: 'ricevuto',
          testo: '',
          creatoIl: 40_000,
          album: { id: albumId, count: 1 },
        },
      }),
    );
    sentSyncFrames = [];
    loadAlbumMock.mockResolvedValue([webpDataUrl]);

    // When il relay non supporta l'invio, un upload da solo non completa l'annuncio.
    const send = mockRelay.inviaSyncDispositivo;
    delete mockRelay.inviaSyncDispositivo;
    expect(await announceLocalSyncedAsset('album', bobId, albumId)).toBe(false);
    mockRelay.inviaSyncDispositivo = send;

    // When: Alpha annuncia un album locale (<= 5 MiB) -> carica su /ws/media/sync e invia sync.asset_blob
    expect(await announceLocalSyncedAsset('album', bobId, albumId)).toBe(true);
    await flushMicrotasks();

    const sentEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    const assetBlobEnv = sentEnvelopes.find(
      e => (e as { kind?: string }).kind === 'sync.asset_blob',
    ) as
      | {
          kind: 'sync.asset_blob';
          assetKind: 'album';
          scopeId: string;
          assetId: string;
          blobId: string;
          key: string;
          iv: string;
          sha256: string;
        }
      | undefined;

    // Then: ha caricato un blob cifrato e inviato il puntatore sync.asset_blob
    expect(assetBlobEnv).toBeDefined();
    expect(assetBlobEnv?.assetId).toBe(albumId);
    expect(storedSyncBlobs.size).toBe(1);

    // When: simuliamo la ricezione di sync.asset_blob su un dispositivo che non ha ancora l'album
    loadAlbumMock.mockRejectedValue(
      new Error('Foto non disponibili su questo dispositivo.'),
    );
    const blobFrame = await encryptSyncPayload(syncKey, assetBlobEnv);
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: blobFrame,
      }),
    );
    await flushMicrotasks();

    // Then: scarica da /ws/media/sync, verifica SHA-256 + WebP, salva in ASSET_STORE e incrementa assetSyncRevision
    expect(saveAlbumMock).toHaveBeenCalledWith(
      expect.anything(),
      bobId,
      albumId,
      [webpBytes],
    );
    expect(
      store.getState().dispositivi.assetSyncRevision[
        chiaveRevisioneAssetSync('album', bobId, albumId)
      ],
    ).toBe(1);

    // Given: fallback P2P chunked senza mediaToken (es. file > 5 MiB o senza token) con 5 chunk (> window 4)
    azzeraMediaToken();
    const bigFileId = crypto.randomUUID();
    const bigBytes = new Uint8Array(70_000);
    for (let i = 0; i < bigBytes.length; i += 1) {
      bigBytes[i] = i & 0xff;
    }
    loadFileMock.mockImplementation(async (_id, _scope, id) => {
      if (id === bigFileId) {
        return {
          name: 'grande.bin',
          mimeType: 'application/octet-stream',
          bytes: bigBytes,
        };
      }
      throw new Error('File non disponibile su questo dispositivo.');
    });

    // When: arriva sync.asset_request da Beta -> Alpha avvia streaming chunked con finestra = 4
    sentSyncFrames = [];
    const reqFrame = await encryptSyncPayload(syncKey, {
      kind: 'sync.asset_request',
      assetKind: 'file',
      scopeId: bobId,
      assetId: bigFileId,
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: reqFrame,
      }),
    );
    await flushMicrotasks(12);

    // Then: Alpha invia 1 sync.asset_meta + i primi 5 chunk? No: con window=4, index 0..4 => index 4 richiede ackedIndex >= 0, quindi esattamente 1 meta + 4 chunk (0,1,2,3) in volo prima del primo ack!
    const firstBurst = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    const metaEnv = firstBurst.find(
      e => (e as { kind?: string }).kind === 'sync.asset_meta',
    ) as
      | {
          kind: 'sync.asset_meta';
          transferId: string;
          totalBytes: number;
          totalChunks: number;
          sha256: string;
        }
      | undefined;
    const chunkBurst = firstBurst.filter(
      e => (e as { kind?: string }).kind === 'sync.asset_chunk',
    );
    expect(metaEnv).toBeDefined();
    expect(metaEnv?.totalChunks).toBe(5);
    expect(chunkBurst).toHaveLength(4);

    // When: Beta invia sync.asset_ack per index 0..3 -> Alpha sblocca l'ultimo chunk (index 4)
    sentSyncFrames = [];
    const ackFrame = await encryptSyncPayload(syncKey, {
      kind: 'sync.asset_ack',
      transferId: metaEnv!.transferId,
      ackedIndex: 3,
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: ackFrame,
      }),
    );
    await flushMicrotasks();
    const secondBurst = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    const finalChunk = secondBurst.find(
      e => (e as { kind?: string }).kind === 'sync.asset_chunk',
    );
    expect(finalChunk).toMatchObject({
      kind: 'sync.asset_chunk',
      transferId: metaEnv!.transferId,
      index: 4,
    });

    // When: ora simuliamo il lato ricevente per requestMissingSyncedAsset su un file mancante consegnato via meta + chunk
    const missingFileId = crypto.randomUUID();
    const smallFileBytes = new TextEncoder().encode('hello-p2p-chunked-sync');
    store.dispatch(
      messaggioRicevuto({
        tacitusId: bobId,
        messaggio: {
          id: missingFileId,
          direzione: 'ricevuto',
          testo: '',
          creatoIl: 41_000,
          file: {
            id: missingFileId,
            name: 'p2p.txt',
            mimeType: 'text/plain',
            size: smallFileBytes.byteLength,
          },
        },
      }),
    );
    loadFileMock.mockRejectedValue(
      new Error('File non disponibile su questo dispositivo.'),
    );
    sentSyncFrames = [];
    const requestPromise = requestMissingSyncedAsset(
      'file',
      bobId,
      missingFileId,
    );
    await flushMicrotasks(4);

    // Verifica che requestMissingSyncedAsset abbia emesso sync.asset_request
    const reqEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    expect(reqEnvelopes).toContainEqual({
      kind: 'sync.asset_request',
      assetKind: 'file',
      scopeId: bobId,
      assetId: missingFileId,
    });

    // Beta risponde con sync.asset_meta + sync.asset_chunk
    const digest = toBase64Url(
      new Uint8Array(
        await crypto.subtle.digest('SHA-256', new Uint8Array(smallFileBytes)),
      ),
    );
    const recvTransferId = crypto.randomUUID();
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: await encryptSyncPayload(syncKey, {
          kind: 'sync.asset_meta',
          transferId: recvTransferId,
          assetKind: 'file',
          scopeId: bobId,
          assetId: missingFileId,
          totalBytes: smallFileBytes.byteLength,
          totalChunks: 1,
          sha256: digest,
          fileName: 'p2p.txt',
          mimeType: 'text/plain',
        }),
      }),
    );
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: await encryptSyncPayload(syncKey, {
          kind: 'sync.asset_chunk',
          transferId: recvTransferId,
          index: 0,
          data: toBase64Url(smallFileBytes),
        }),
      }),
    );

    // Then: requestMissingSyncedAsset risolve true, il file è salvato in ASSET_STORE e assetSincronizzato è emesso
    await expect(requestPromise).resolves.toBe(true);
    expect(saveFileMock).toHaveBeenCalledTimes(1);
    expect(saveFileMock.mock.calls[0][1]).toBe(bobId);
    expect(saveFileMock.mock.calls[0][2]).toEqual({
      id: missingFileId,
      name: 'p2p.txt',
      mimeType: 'text/plain',
      size: smallFileBytes.byteLength,
    });
    expect(Array.from(saveFileMock.mock.calls[0][3])).toEqual(
      Array.from(smallFileBytes),
    );
    expect(
      store.getState().dispositivi.assetSyncRevision[
        chiaveRevisioneAssetSync('file', bobId, missingFileId)
      ],
    ).toBe(1);
  });

  it('esegue prefetch in background di /ws/media/voice/{blobId} in voiceCache quando arriva un messaggio vocale sincronizzato e accoda media mancanti da snapshot', async () => {
    // Given: un vocale cifrato sul server /ws/media/voice/{blobId} e mediaToken attivo
    const rawAudio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
    const encryptedVoice = await encryptVoiceBlob(rawAudio);
    const voiceBlobId = 'prefetch_voice_blob_0123456789ab';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === `${VOICE_MEDIA_ENDPOINT}/${voiceBlobId}`) {
        return new Response(new Uint8Array(encryptedVoice.ciphertext), {
          status: 200,
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    impostaMediaToken('media-tok-voice-prefetch');

    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'bob', online: true }),
    );
    store.dispatch(
      consensoFotoCambiato({ tacitusId: bobId, consenso: 'allow' }),
    );
    sentSyncFrames = [];

    // When: arriva un sync.snapshot_conv con un messaggio vocale E un album mancante localmente
    const missingAlbumId = crypto.randomUUID();
    const snapBody = await encryptSyncPayload(syncKey, {
      kind: 'sync.snapshot_conv',
      tacitusId: bobId,
      messaggi: [
        {
          id: 'dm-voice-pref-1',
          direzione: 'ricevuto',
          testo: '',
          creatoIl: 40_000,
          vocale: {
            blobId: voiceBlobId,
            key: encryptedVoice.key,
            iv: encryptedVoice.iv,
            sha256: encryptedVoice.sha256,
            mimeType: 'audio/webm;codecs=opus',
            durationMs: 2_500,
            sizeBytes: encryptedVoice.sizeBytes,
            waveform: [15, 50, 80, 40],
          },
        },
        {
          id: missingAlbumId,
          direzione: 'ricevuto',
          testo: '',
          creatoIl: 41_000,
          album: { id: missingAlbumId, count: 1 },
        },
      ],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: snapBody,
      }),
    );
    await flushMicrotasks(12);

    // Then: il vocale è stato scaricato e salvato in voiceCache prima della scadenza 7g
    expect(saveCachedVoiceBlobMock).toHaveBeenCalledWith(
      expect.anything(),
      voiceBlobId,
      rawAudio,
    );
    expect(
      store.getState().dispositivi.assetSyncRevision[
        chiaveRevisioneAssetSync('voice', bobId, voiceBlobId)
      ],
    ).toBe(1);

    // And: l'album mancante dallo snapshot è stato richiesto automaticamente via sync.asset_request
    const sentEnvelopes = await Promise.all(
      sentSyncFrames
        .filter(f => f.syncKind === 'delta')
        .map(f => decryptSyncPayload(syncKey, f.body)),
    );
    expect(sentEnvelopes).toContainEqual({
      kind: 'sync.asset_request',
      assetKind: 'album',
      scopeId: bobId,
      assetId: missingAlbumId,
    });
  });

  it('clampa un delta remoto con timestamp 2099 e trasmette sempre l operazione locale appena accodata per (originDeviceId, seq) senza dirottamenti (B2)', async () => {
    // Given: due dispositivi sincronizzati con syncKey stabilita
    const store = createTestStore();
    const syncKey = await setupOnlineTwoSymmetricDevices(store);
    const nowBefore = Date.now();
    const skewedRemoteEntry: EventoLogSync = {
      originDeviceId: BETA_DEVICE_ID,
      seq: 1,
      hlc: {
        wallMs: Date.UTC(2099, 0, 1),
        counter: 99,
        deviceId: BETA_DEVICE_ID,
      },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'remote-2099-msg',
          direzione: 'inviato',
          testo: 'Dal futuro 2099',
          creatoIl: nowBefore,
        },
      },
    };

    // When: riceve il delta remoto nel 2099 e poi l'utente salva un messaggio locale
    const remoteDeltaBody = await encryptSyncPayload(syncKey, {
      kind: 'sync.delta',
      entries: [skewedRemoteEntry],
    });
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: BETA_DEVICE_ID,
        syncKind: 'delta',
        body: remoteDeltaBody,
      }),
    );
    await flushMicrotasks(8);
    sentSyncFrames = [];

    store.dispatch(
      messaggioSalvatoAggiunto({
        id: 'local-after-2099',
        direzione: 'inviato',
        testo: 'Nota locale autentica',
        creatoIl: Date.now(),
      }),
    );
    await flushMicrotasks(8);

    // Then: il timestamp remoto in logSync è stato clamped e il delta inviato al peer è esattamente l'op locale (non quella remota)
    const storedRemote = store
      .getState()
      .dispositivi.logSync.find(
        entry => entry.originDeviceId === BETA_DEVICE_ID && entry.seq === 1,
      );
    expect(storedRemote).toBeDefined();
    expect(storedRemote!.hlc.wallMs).toBeLessThanOrEqual(
      Date.now() + MAX_HLC_DRIFT_MS,
    );
    const sentEnvelopes = (
      await Promise.all(
        sentSyncFrames
          .filter(f => f.syncKind === 'delta')
          .map(async f =>
            parseDecryptedEnvelope(await decryptSyncPayload(syncKey, f.body)),
          ),
      )
    ).filter(env => env !== undefined);
    const localDelta = sentEnvelopes.find(
      env =>
        env.kind === 'sync.delta' &&
        env.entries.some(
          entry =>
            entry.originDeviceId === ALPHA_DEVICE_ID &&
            entry.op.kind === 'messaggio.salvato' &&
            entry.op.messaggio.id === 'local-after-2099',
        ),
    );
    expect(localDelta).toBeDefined();
    expect(
      sentEnvelopes.some(
        env =>
          env.kind === 'sync.delta' &&
          env.entries.some(entry => entry.originDeviceId === BETA_DEVICE_ID),
      ),
    ).toBe(false);
  });
});

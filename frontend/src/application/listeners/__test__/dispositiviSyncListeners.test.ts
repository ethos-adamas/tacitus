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
import { type EventoLogSync } from '../../../domain/sincronizzazioneDispositivi';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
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
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import {
  createSignedSyncHandshake,
  decryptSyncPayload,
  encryptSyncPayload,
  getPeerSyncKey,
  resetDeviceSyncCrypto,
} from '../../../infrastructure/security/deviceSyncCrypto';
import { sessioniGruppoAttive } from '../../../infrastructure/secure-session/sessioniGruppoAttive';
import { albumReducer } from '../../store/albumSlice';
import {
  chatFissataAlternata,
  chatFissateReducer,
  chatFissateRiordinate,
} from '../../store/chatFissateSlice';
import { connessioneRelayReducer } from '../../store/connessioneRelaySlice';
import {
  conversazioneSelezionata,
  conversazioniReducer,
} from '../../store/conversazioniSlice';
import {
  dispositiviReducer,
  dispositivoLocaleImpostato,
  operazioneSyncLocaleAccodata,
  presenzaDispositivoAggiornata,
  statoDispositiviAggiornato,
  statoSyncDispositiviCaricato,
} from '../../store/dispositiviSlice';
import {
  contattoAssociato,
  contattoBloccato,
  gruppoSelezionato,
  messaggioFissatoApplicato,
  messaggioGruppoFissatoApplicato,
  messaggioGruppoRicevuto,
  messaggioRicevuto,
  reazioneApplicata,
  relayConnesso,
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
import { outboxReducer } from '../../store/outboxSlice';
import { presenzeContattiReducer } from '../../store/presenzeContattiSlice';
import { relazioniReducer } from '../../store/relazioniSlice';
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
} = vi.hoisted(() => ({
  deletePendingMigrationMock: vi.fn(async () => undefined),
  enqueueStateSaveMock: vi.fn(
    async (_identity: unknown, _state: unknown) => undefined,
  ),
  loadPendingMigrationMock: vi.fn(
    async () => undefined as BundleMigrazione | undefined,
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
      identitaLocale: identitaLocaleReducer,
      connessioneRelay: connessioneRelayReducer,
      relazioni: relazioniReducer,
      presenzeContatti: presenzeContattiReducer,
      conversazioni: conversazioniReducer,
      gruppi: gruppiReducer,
      messaggiSalvati: messaggiSalvatiReducer,
      sessioniSicure: sessioniSicureReducer,
      album: albumReducer,
      chatFissate: chatFissateReducer,
      dispositivi: dispositiviReducer,
      feedback: feedbackReducer,
      navigazione: navigazioneReducer,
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

    const peerHandshake = await createSignedSyncHandshake(
      peerIdentity,
      peerDeviceId,
    );
    store.dispatch(
      syncDispositivoRicevuto({
        fromDeviceId: peerDeviceId,
        syncKind: 'handshake',
        body: JSON.stringify(peerHandshake),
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

  it('si ferma silenziosamente senza errori se l’altro dispositivo va offline durante la sincronizzazione', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const validGroup = await makeSignedActiveGroup(groupId);
    const store = createTestStore();
    store.dispatch(gruppiCaricati({ perGruppo: { [groupId]: validGroup } }));
    await setupOnlineTwoSymmetricDevices(store);

    // When: Beta va offline mentre avviene un evento locale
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

    // Then: nessun frame di sync viene forzato verso peer offline, zero error toast e logSync mantiene comunque l'operazione
    expect(sentSyncFrames).toHaveLength(0);
    expect(store.getState().feedback.errore).toBeUndefined();
    expect(store.getState().dispositivi.vettoreSync[ALPHA_DEVICE_ID]).toBe(1);
    expect(store.getState().gruppi.perGruppo[groupId]).toBeUndefined();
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
    const legacyDeviceId = 'dev_legacy03';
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
      publicKey: toBase64Url(new Uint8Array(65).fill(1)),
      signature: toBase64Url(new Uint8Array(64).fill(2)),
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
      publicKey: toBase64Url(new Uint8Array(65).fill(1)),
      signature: toBase64Url(new Uint8Array(64).fill(3)),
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
      publicKey: toBase64Url(new Uint8Array(65).fill(4)),
      signature: toBase64Url(new Uint8Array(64).fill(5)),
    };
    const carolReceipt = {
      nickname: 'carol',
      publicKey: toBase64Url(new Uint8Array(65).fill(6)),
      signature: toBase64Url(new Uint8Array(64).fill(7)),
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
      publicKey: toBase64Url(new Uint8Array(65).fill(10)),
      signature: toBase64Url(new Uint8Array(64).fill(11)),
    };
    const bobReceiptNew = {
      nickname: 'bob_v2',
      publicKey: toBase64Url(new Uint8Array(65).fill(10)),
      signature: toBase64Url(new Uint8Array(64).fill(12)),
    };
    const carolReceipt = {
      nickname: 'carol',
      publicKey: toBase64Url(new Uint8Array(65).fill(13)),
      signature: toBase64Url(new Uint8Array(64).fill(14)),
    };
    const daveReceipt = {
      nickname: 'dave',
      publicKey: toBase64Url(new Uint8Array(65).fill(15)),
      signature: toBase64Url(new Uint8Array(64).fill(16)),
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

    const validPublicKey = toBase64Url(new Uint8Array(65).fill(4));
    const validSignature1 = toBase64Url(new Uint8Array(64).fill(7));
    const validSignature2 = toBase64Url(new Uint8Array(64).fill(9));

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
});

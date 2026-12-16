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
import { generateGroupId } from '../../../infrastructure/protocol/protocolAdapter';
import {
  parseGroupId,
  type GroupId,
  type Gruppo,
} from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  createIdentity,
  type LocalIdentity,
} from '../../../infrastructure/identity/identityProvider';
import {
  loadAlbum,
  saveAlbum,
  saveIdentity,
} from '../../../infrastructure/persistence/localPersistence';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import {
  parseContenutoMessaggio,
  type ContenutoMessaggio,
} from '../../../infrastructure/messaging/contenutiMessaggio';
import type { GestoreSessioniGruppo } from '../../../infrastructure/secure-session/sessioniGruppo';
import { albumReducer, ricezioneFotoCambiata } from '../../store/albumSlice';
import { connessioneRelayReducer } from '../../store/connessioneRelaySlice';
import {
  erroreMessaggioGruppoRelayRicevuto,
  gruppoSciolto,
  membroGruppoRimosso,
  messaggioGruppoConfermatoRelay,
  notificaGruppoRichiesta,
  relayConnesso,
  relayDisconnesso,
  statoCrittograficoAggiornato,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import {
  gruppiReducer,
  gruppoCreato,
  gruppoEliminatoLocalmente,
  prontezzaGruppoCambiata,
  rispostaGruppoImpostata,
  bozzaGruppoAggiornata,
} from '../../store/gruppiSlice';
import { identitaLocaleReducer } from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { relazioniReducer } from '../../store/relazioniSlice';
import {
  inviaAlbumGruppo,
  registerAlbumGruppoListeners,
  riceviFrameAlbumGruppo,
} from '../trasferimentiAlbumGruppo';

const makeValidWebP = (totalBytes = 26): Uint8Array => {
  const evenTotal = totalBytes % 2 === 0 ? totalBytes : totalBytes + 1;
  const bytes = new Uint8Array(evenTotal);
  const view = new DataView(bytes.buffer);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, evenTotal - 8, true);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x4c], 12); // VP8L
  const payloadSize = evenTotal - 20;
  view.setUint32(16, payloadSize, true);
  bytes[20] = 0x2f;
  return bytes;
};

const createMemoryIndexedDb = () => {
  const stores = new Map<string, Map<IDBValidKey, unknown>>();
  const ensureStore = (name: string) => {
    let map = stores.get(name);
    if (!map) {
      map = new Map();
      stores.set(name, map);
    }
    return map;
  };
  const makeRequest = <T>(executor: () => T): IDBRequest<T> => {
    const req: {
      result?: T;
      error?: DOMException | null;
      onsuccess?: () => void;
      onerror?: () => void;
    } = {};
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.();
      } catch (err) {
        req.error = err as DOMException;
        req.onerror?.();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  return {
    stores,
    indexedDB: {
      open: () => {
        const openReq: {
          result?: unknown;
          error?: DOMException | null;
          onupgradeneeded?: () => void;
          onsuccess?: () => void;
          onerror?: () => void;
        } = {};
        const db = {
          objectStoreNames: {
            contains: (name: string) => stores.has(name),
          },
          createObjectStore: (name: string) => {
            ensureStore(name);
          },
          close: () => undefined,
          transaction: (storeName: string) => {
            const tx: {
              error?: DOMException | null;
              oncomplete?: () => void;
              onabort?: () => void;
              objectStore: (name: string) => unknown;
            } = {
              objectStore: (name: string) => {
                const map = ensureStore(name);
                return {
                  get: (key: IDBValidKey) => makeRequest(() => map.get(key)),
                  getAllKeys: () => makeRequest(() => [...map.keys()]),
                  put: (value: unknown, key: IDBValidKey) => {
                    map.set(key, value);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                  add: (value: unknown, key: IDBValidKey) => {
                    if (map.has(key)) {
                      tx.error = new DOMException(
                        'Duplicate',
                        'ConstraintError',
                      );
                      queueMicrotask(() => tx.onabort?.());
                      return;
                    }
                    map.set(key, value);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                  delete: (key: IDBValidKey) => {
                    map.delete(key);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                };
              },
            };
            void storeName;
            return tx;
          },
        };
        openReq.result = db;
        queueMicrotask(() => {
          openReq.onupgradeneeded?.();
          openReq.onsuccess?.();
        });
        return openReq;
      },
      deleteDatabase: () => {
        const request: { onsuccess?: () => void; onerror?: () => void } = {};
        queueMicrotask(() => request.onsuccess?.());
        return request;
      },
    },
  };
};

const createMockRelay = (): RelayCommands => ({
  aggiungiContatto: vi.fn(),
  annullaIntento: vi.fn(),
  inviaRichiestaContatto: vi.fn(),
  annullaRichiestaContatto: vi.fn(),
  rispondiRichiestaContatto: vi.fn(),
  bloccaContatto: vi.fn(),
  rimuoviContatto: vi.fn(),
  sbloccaContatto: vi.fn(),
  sincronizzaRiconnessioni: vi.fn(),
  inviaHandshake: vi.fn(),
  inviaMessaggio: vi.fn(),
  uniscitiAlGruppo: vi.fn(),
  inviaInvitoGruppo: vi.fn(),
  annullaInvitoGruppo: vi.fn(),
  rispondiInvitoGruppo: vi.fn(),
  rimuoviMembroGruppo: vi.fn(),
  eliminaGruppo: vi.fn(),
  abbandonaGruppo: vi.fn(),
  inviaPairwiseGruppo: vi.fn(),
  inviaMessaggioGruppo: vi.fn(),
  iscriviPush: vi.fn(),
  disiscriviPush: vi.fn(),
});

const flushAsync = () => new Promise(resolve => setTimeout(resolve, 0));

describe('trasferimentiAlbumGruppo', () => {
  let alice: LocalIdentity;
  let bob: LocalIdentity;
  let groupId: GroupId;
  let activeRelay: RelayCommands | undefined;

  beforeAll(async () => {
    initProtocolForTest();
    alice = await createIdentity('alicealbum');
    bob = await createIdentity('bobalbum');
  });

  beforeEach(() => {
    groupId = parseGroupId(generateGroupId());
  });

  afterEach(() => {
    if (activeRelay) {
      rimuoviRelay(activeRelay);
      activeRelay = undefined;
    }
    rimuoviIdentitaLocale();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const makeGroup = (
    id: GroupId,
    creator: LocalIdentity,
    members: LocalIdentity[],
  ): Gruppo => ({
    groupId: id,
    nome: 'AlbumTeam',
    creatoreId: creator.tacitusId,
    stato: 'attivo',
    epocaCorrente: 1,
    certificatoMembro: {
      creatoreNickname: creator.nickname,
      creatorePublicKey: 'pk',
      epoca: 1,
      firma: 'sig',
    },
    membri: Object.fromEntries(
      members.map(member => [
        member.tacitusId,
        { tacitusId: member.tacitusId, nickname: member.nickname, epoca: 1 },
      ]),
    ) as Gruppo['membri'],
    invitatiInAttesa: {},
    revoche: {},
    messaggi: [],
    bozza: '',
    nonLetti: 0,
  });

  const setupAlbumStore = async (
    identity: LocalIdentity,
    relay = createMockRelay(),
    sessioniOverrides: Partial<
      Pick<GestoreSessioniGruppo, 'cifraContenuto' | 'pronto'>
    > = {},
  ) => {
    const memDb = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', memDb.indexedDB);
    await saveIdentity(identity);
    memorizzaIdentitaLocale(identity);
    activeRelay = relay;
    registraRelay(relay);

    const middleware = createListenerMiddleware();
    const notifications: GroupId[] = [];
    let cryptoUpdates = 0;
    middleware.startListening({
      actionCreator: notificaGruppoRichiesta,
      effect: ({ payload }) => {
        notifications.push(payload);
      },
    });
    middleware.startListening({
      actionCreator: statoCrittograficoAggiornato,
      effect: () => {
        cryptoUpdates += 1;
      },
    });

    const store = configureStore({
      reducer: {
        album: albumReducer,
        connessioneRelay: connessioneRelayReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });

    const sessioni: Pick<GestoreSessioniGruppo, 'cifraContenuto' | 'pronto'> = {
      pronto: vi.fn(() => true),
      cifraContenuto: vi.fn((_gid, content) => content),
      ...sessioniOverrides,
    };

    registerAlbumGruppoListeners(
      middleware.startListening as StartListening,
      store,
      sessioni,
      () => relay,
    );

    store.dispatch(relayConnesso());
    store.dispatch(gruppoCreato(makeGroup(groupId, alice, [alice, bob])));
    store.dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));

    return {
      store,
      relay,
      sessioni,
      notifications,
      memDb,
      getCryptoUpdates: () => cryptoUpdates,
    };
  };

  it('invia group.album.start e group.album.chunk sequenziali attendendo messaggioGruppoConfermatoRelay per chunk, salva in IndexedDB e invia messaggioGruppoInviato', async () => {
    // Given
    const relay = createMockRelay();
    let seq = 0;
    const emittedFrames: ContenutoMessaggio[] = [];
    const { store, getCryptoUpdates } = await setupAlbumStore(alice, relay);
    vi.mocked(relay.inviaMessaggioGruppo).mockImplementation((_gid, body) => {
      seq += 1;
      const reqId = `req-${seq}`;
      const parsed = parseContenutoMessaggio(body);
      if (parsed) emittedFrames.push(parsed);
      return reqId;
    });
    store.dispatch(bozzaGruppoAggiornata({ groupId, bozza: 'bozza intatta' }));
    store.dispatch(
      rispostaGruppoImpostata({
        groupId,
        rispostaA: { messageId: 'orig-1', excerpt: 'ciao' },
      }),
    );

    const img1 = makeValidWebP(20_000); // 2 chunks (18_000 + 2_000)
    const img2 = makeValidWebP(26); // 1 chunk

    // When: avvia inviaAlbumGruppo
    const sendPromise = inviaAlbumGruppo(groupId, [img1, img2]);

    // Attende group.album.start prima di inviare alcun chunk
    await vi.waitFor(() => expect(emittedFrames).toHaveLength(1));
    expect(emittedFrames[0]).toEqual({
      type: 'group.album.start',
      id: expect.any(String),
      sizes: [20_000, 26],
    });
    await flushAsync();
    // Chunk 0 NON deve partire finché group.album.start non è confermato
    expect(emittedFrames).toHaveLength(1);

    // Conferma start -> parte chunk 0 (e NON chunk 1!)
    store.dispatch(messaggioGruppoConfermatoRelay('req-1'));
    await vi.waitFor(() => expect(emittedFrames).toHaveLength(2));
    expect(emittedFrames[1]).toMatchObject({
      type: 'group.album.chunk',
      index: 0,
      offset: 0,
    });
    await flushAsync();
    expect(emittedFrames).toHaveLength(2);

    // Conferma chunk 0 -> parte chunk 1
    store.dispatch(messaggioGruppoConfermatoRelay('req-2'));
    await vi.waitFor(() => expect(emittedFrames).toHaveLength(3));
    expect(emittedFrames[2]).toMatchObject({
      type: 'group.album.chunk',
      index: 0,
      offset: 18_000,
    });

    // Conferma chunk 1 -> parte chunk 2 (img2)
    store.dispatch(messaggioGruppoConfermatoRelay('req-3'));
    await vi.waitFor(() => expect(emittedFrames).toHaveLength(4));
    expect(emittedFrames[3]).toMatchObject({
      type: 'group.album.chunk',
      index: 1,
      offset: 0,
    });

    // Conferma ultimo chunk -> completa, salva e dispatcha messaggioGruppoInviato
    store.dispatch(messaggioGruppoConfermatoRelay('req-4'));
    await expect(sendPromise).resolves.toBe(true);

    // Then
    const gruppo = store.getState().gruppi.perGruppo[groupId];
    expect(gruppo.messaggi).toHaveLength(1);
    const albumId = (emittedFrames[0] as { id: string }).id;
    expect(gruppo.messaggi[0]).toMatchObject({
      id: albumId,
      mittenteId: alice.tacitusId,
      mittenteNickname: alice.nickname,
      direzione: 'inviato',
      testo: '',
      album: { id: albumId, count: 2 },
    });
    expect(gruppo.bozza).toBe('bozza intatta');
    expect(gruppo.rispostaInCorso).toEqual({
      messageId: 'orig-1',
      excerpt: 'ciao',
    });
    expect(store.getState().album.progresso[groupId]).toBeUndefined();
    expect(getCryptoUpdates()).toBe(1);
    const savedImages = await loadAlbum(alice, groupId, albumId);
    expect(savedImages).toHaveLength(2);
  });

  it('riceve i chunk nel gruppo, valida WebP, salva in IndexedDB, dispatcha messaggioGruppoRicevuto ed emette notifica salvo suppressNotification', async () => {
    // Given
    const relay = createMockRelay();
    let seq = 0;
    const capturedFrames: ContenutoMessaggio[] = [];
    const aliceCtx = await setupAlbumStore(alice, relay);
    vi.mocked(relay.inviaMessaggioGruppo).mockImplementation((_gid, body) => {
      seq += 1;
      const reqId = `req-cap-${seq}`;
      const parsed = parseContenutoMessaggio(body);
      if (parsed) capturedFrames.push(parsed);
      queueMicrotask(() => {
        aliceCtx.store.dispatch(messaggioGruppoConfermatoRelay(reqId));
      });
      return reqId;
    });
    const img1 = makeValidWebP(20_000);
    const img2 = makeValidWebP(26);
    await expect(inviaAlbumGruppo(groupId, [img1, img2])).resolves.toBe(true);
    expect(capturedFrames).toHaveLength(4);

    // Prepara ricevente Bob
    const bobCtx = await setupAlbumStore(bob, createMockRelay());
    const albumId = (capturedFrames[0] as { id: string }).id;

    // When: Bob riceve tutti i frame con suppressNotification = false
    for (const frame of capturedFrames) {
      if (
        frame.type === 'group.album.start' ||
        frame.type === 'group.album.chunk' ||
        frame.type === 'group.album.cancel'
      ) {
        await riceviFrameAlbumGruppo(
          groupId,
          alice.tacitusId,
          alice.nickname,
          frame,
          false,
        );
      }
    }

    // Then
    const bobGroup = bobCtx.store.getState().gruppi.perGruppo[groupId];
    expect(bobGroup.messaggi).toHaveLength(1);
    expect(bobGroup.messaggi[0]).toMatchObject({
      id: albumId,
      mittenteId: alice.tacitusId,
      mittenteNickname: alice.nickname,
      direzione: 'ricevuto',
      testo: '',
      album: { id: albumId, count: 2 },
    });
    expect(bobCtx.notifications).toEqual([groupId]);
    expect(bobCtx.store.getState().album.progresso[groupId]).toBeUndefined();
    const bobLoaded = await loadAlbum(bob, groupId, albumId);
    expect(bobLoaded).toHaveLength(2);

    // When: riceve secondo album con suppressNotification = true (draining) -> nessuna notifica
    bobCtx.notifications.length = 0;
    const secondId = crypto.randomUUID();
    const secondImg = makeValidWebP(26);
    const secondFrames: Array<
      Extract<ContenutoMessaggio, { type: `group.album.${string}` }>
    > = [
      { type: 'group.album.start', id: secondId, sizes: [26] },
      {
        type: 'group.album.chunk',
        id: secondId,
        index: 0,
        offset: 0,
        data: toBase64Url(secondImg),
      },
    ];
    for (const frame of secondFrames) {
      await riceviFrameAlbumGruppo(
        groupId,
        alice.tacitusId,
        alice.nickname,
        frame,
        true,
      );
    }

    // Then
    expect(
      bobCtx.store.getState().gruppi.perGruppo[groupId].messaggi,
    ).toHaveLength(2);
    expect(bobCtx.notifications).toEqual([]);
  });

  it('ignora silenziosamente i frame group.album.* quando album.preferenze.abilitate è false (Review Focus #3)', async () => {
    // Given
    const { store, notifications } = await setupAlbumStore(bob);
    store.dispatch(ricezioneFotoCambiata(false));
    const albumId = crypto.randomUUID();
    const img = makeValidWebP(26);

    // When
    await riceviFrameAlbumGruppo(
      groupId,
      alice.tacitusId,
      alice.nickname,
      { type: 'group.album.start', id: albumId, sizes: [26] },
      false,
    );
    await riceviFrameAlbumGruppo(
      groupId,
      alice.tacitusId,
      alice.nickname,
      {
        type: 'group.album.chunk',
        id: albumId,
        index: 0,
        offset: 0,
        data: toBase64Url(img),
      },
      false,
    );

    // Then
    expect(store.getState().gruppi.perGruppo[groupId].messaggi).toEqual([]);
    expect(store.getState().feedback.errore).toBeUndefined();
    expect(notifications).toEqual([]);
    await expect(loadAlbum(bob, groupId, albumId)).rejects.toThrow(
      'Foto non disponibili su questo dispositivo.',
    );
  });

  it('rifiuta inviaAlbumGruppo con errore chiaro in italiano prima di inviare qualsiasi frame quando i chunk superano 160 (Review Focus #3)', async () => {
    // Given: 2 immagini WebP valide che insieme superano 160 chunk (81 + 81 = 162 chunk)
    const { relay, sessioni } = await setupAlbumStore(alice);
    const big1 = makeValidWebP(80 * 18_000 + 20); // 81 chunks
    const big2 = makeValidWebP(80 * 18_000 + 20); // 81 chunks

    // When / Then
    await expect(inviaAlbumGruppo(groupId, [big1, big2])).rejects.toThrow(
      /160/,
    );
    expect(sessioni.cifraContenuto).not.toHaveBeenCalled();
    expect(relay.inviaMessaggioGruppo).not.toHaveBeenCalled();
  });

  it('pulisce i trasferimenti in corso su relayDisconnesso, gruppoEliminatoLocalmente, gruppoSciolto e membroGruppoRimosso ed elimina gli album su gruppoEliminatoLocalmente', async () => {
    // Given: album salvato nel gruppo + un album salvato per contatto 1-a-1
    const { store, relay } = await setupAlbumStore(alice);
    const savedGroupAlbumId = crypto.randomUUID();
    const contactAlbumId = crypto.randomUUID();
    const contactId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const img = makeValidWebP(26);
    await saveAlbum(alice, groupId, savedGroupAlbumId, [img]);
    await saveAlbum(alice, contactId, contactAlbumId, [img]);

    // When: trasferimento in uscita interrotto da relayDisconnesso
    let reqCounter = 0;
    vi.mocked(relay.inviaMessaggioGruppo).mockImplementation(() => {
      reqCounter += 1;
      return `req-disc-${reqCounter}`;
    });
    const pendingSend = inviaAlbumGruppo(groupId, [img]);
    await vi.waitFor(() =>
      expect(relay.inviaMessaggioGruppo).toHaveBeenCalledTimes(1),
    );
    store.dispatch(relayDisconnesso());
    await expect(pendingSend).resolves.toBe(false);
    expect(store.getState().album.progresso[groupId]).toBeUndefined();

    // When: trasferimento in entrata interrotto da gruppoSciolto -> chunk successivi ignorati, album salvati conservati
    store.dispatch(relayConnesso());
    const dissolvedTransferId = crypto.randomUUID();
    await riceviFrameAlbumGruppo(
      groupId,
      bob.tacitusId,
      bob.nickname,
      { type: 'group.album.start', id: dissolvedTransferId, sizes: [20_000] },
      false,
    );
    expect(store.getState().album.progresso[groupId]).toBeDefined();
    store.dispatch(gruppoSciolto(groupId));
    expect(store.getState().album.progresso[groupId]).toBeUndefined();
    await expect(
      loadAlbum(alice, groupId, savedGroupAlbumId),
    ).resolves.toHaveLength(1);

    // When: altro gruppo attivo con trasferimento in corso -> membroGruppoRimosso pulisce
    const groupId2 = parseGroupId(generateGroupId());
    store.dispatch(gruppoCreato(makeGroup(groupId2, alice, [alice, bob])));
    store.dispatch(
      prontezzaGruppoCambiata({ groupId: groupId2, pronto: true }),
    );
    const savedGroup2AlbumId = crypto.randomUUID();
    await saveAlbum(alice, groupId2, savedGroup2AlbumId, [img]);
    const removedTransferId = crypto.randomUUID();
    await riceviFrameAlbumGruppo(
      groupId2,
      bob.tacitusId,
      bob.nickname,
      { type: 'group.album.start', id: removedTransferId, sizes: [20_000] },
      false,
    );
    expect(store.getState().album.progresso[groupId2]).toBeDefined();
    store.dispatch(
      membroGruppoRimosso({
        groupId: groupId2,
        targetId: bob.tacitusId,
        epoca: 2,
        firma: 'sig',
        proprioTacitusId: alice.tacitusId,
      }),
    );
    expect(store.getState().album.progresso[groupId2]).toBeUndefined();

    // When: gruppoEliminatoLocalmente cancella gli album del gruppo ma lascia intatto quello 1-a-1
    store.dispatch(gruppoEliminatoLocalmente(groupId2));
    await vi.waitFor(async () => {
      await expect(
        loadAlbum(alice, groupId2, savedGroup2AlbumId),
      ).rejects.toThrow('Foto non disponibili su questo dispositivo.');
    });
    await expect(
      loadAlbum(alice, contactId, contactAlbumId),
    ).resolves.toHaveLength(1);

    // And: errore relay su inviaAlbumGruppo invia group.album.cancel e pulisce
    const groupId3 = parseGroupId(generateGroupId());
    store.dispatch(gruppoCreato(makeGroup(groupId3, alice, [alice, bob])));
    store.dispatch(
      prontezzaGruppoCambiata({ groupId: groupId3, pronto: true }),
    );
    const sentFrames3: ContenutoMessaggio[] = [];
    vi.mocked(relay.inviaMessaggioGruppo).mockImplementation((_gid, body) => {
      const parsed = parseContenutoMessaggio(body);
      if (parsed) sentFrames3.push(parsed);
      return 'req-err-1';
    });
    const failedSend = inviaAlbumGruppo(groupId3, [img]);
    await vi.waitFor(() => expect(sentFrames3).toHaveLength(1));
    store.dispatch(
      erroreMessaggioGruppoRelayRicevuto({
        richiesta: 'req-err-1',
        codice: 'offline_queue_full',
      }),
    );
    await expect(failedSend).resolves.toBe(false);
    expect(sentFrames3.at(-1)?.type).toBe('group.album.cancel');
    expect(store.getState().feedback.errore).toContain(
      'Troppi messaggi in attesa',
    );
  });

  it('accetta album di gruppo da dispositivo gemello proprio salvando in ASSET_STORE con direzione inviato e rifiuta ICCP in uscita', async () => {
    // Given
    const { store, notifications } = await setupAlbumStore(alice);
    const siblingAlbumId = crypto.randomUUID();
    const img = makeValidWebP(26);

    // When: dispositivo gemello di Alice invia album nel gruppo
    await riceviFrameAlbumGruppo(
      groupId,
      alice.tacitusId,
      alice.nickname,
      { type: 'group.album.start', id: siblingAlbumId, sizes: [img.length] },
      false,
      'dev_sibling_phone',
    );
    await riceviFrameAlbumGruppo(
      groupId,
      alice.tacitusId,
      alice.nickname,
      {
        type: 'group.album.chunk',
        id: siblingAlbumId,
        index: 0,
        offset: 0,
        data: toBase64Url(img),
      },
      false,
      'dev_sibling_phone',
    );

    // Then: salvato in IndexedDB e registrato con direzione 'inviato' senza notifica
    const saved = store.getState().gruppi.perGruppo[groupId].messaggi;
    expect(saved).toHaveLength(1);
    expect(saved[0].direzione).toBe('inviato');
    expect(saved[0].album).toEqual({ id: siblingAlbumId, count: 1 });
    expect(notifications).toEqual([]);
    await expect(
      loadAlbum(alice, groupId, siblingAlbumId),
    ).resolves.toHaveLength(1);

    // And: rifiuta WebP con ICCP in uscita nel gruppo
    const vp8x = new Uint8Array(10);
    vp8x[0] = 0x20;
    vp8x[4] = 15;
    vp8x[7] = 15;
    const iccp = new TextEncoder().encode('P3PROFILE!');
    const vp8l = new Uint8Array(8);
    vp8l[0] = 0x2f;
    new DataView(vp8l.buffer).setUint32(1, 15 | (15 << 14), true);
    const makeChunk = (tag: string, data: Uint8Array) => {
      const out = new Uint8Array(8 + data.length + (data.length % 2));
      out.set(new TextEncoder().encode(tag), 0);
      new DataView(out.buffer).setUint32(4, data.length, true);
      out.set(data, 8);
      return out;
    };
    const c1 = makeChunk('VP8X', vp8x);
    const c2 = makeChunk('ICCP', iccp);
    const c3 = makeChunk('VP8L', vp8l);
    const webpWithIccp = new Uint8Array(12 + c1.length + c2.length + c3.length);
    webpWithIccp.set(new TextEncoder().encode('RIFF'), 0);
    new DataView(webpWithIccp.buffer).setUint32(
      4,
      4 + c1.length + c2.length + c3.length,
      true,
    );
    webpWithIccp.set(new TextEncoder().encode('WEBP'), 8);
    webpWithIccp.set(c1, 12);
    webpWithIccp.set(c2, 12 + c1.length);
    webpWithIccp.set(c3, 12 + c1.length + c2.length);
    await expect(inviaAlbumGruppo(groupId, [webpWithIccp])).rejects.toThrow(
      'Album ricevuto non valido.',
    );
  });
});

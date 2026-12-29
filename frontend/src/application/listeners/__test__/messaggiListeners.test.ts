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
import { parsePersistedState } from '../../../infrastructure/persistence/snapshotCodec';
import { initProtocolForTest } from '../../../infrastructure/protocol/initProtocolForTest';
import {
  reconnectReceiptPayload,
  verifyReconnectReceiptSignature,
} from '../../../infrastructure/protocol/protocolAdapter';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  fromBase64Url,
  toBase64Url,
} from '../../../infrastructure/encoding/base64Url';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  createIdentity,
  sign,
  type LocalIdentity,
} from '../../../infrastructure/identity/identityProvider';
import type { GestoreSessioniSicure } from '../../../infrastructure/secure-session/sessioniSicure';
import { createSessioniSicure } from '../../../infrastructure/secure-session/sessioniSicure';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { riceviAlbum } from '../../album/trasferimentiAlbum';
import { registerMessaggiListeners } from '../messaggiListeners';
import { registerSessioniSicureListeners } from '../sessioniSicureListeners';
import { connessioneRelayReducer } from '../../store/connessioneRelaySlice';
import {
  bozzaAggiornata,
  conversazioniReducer,
  rispostaImpostata,
} from '../../store/conversazioniSlice';
import {
  codaDrenata,
  contattoAssociato,
  erroreMessaggioRelayRicevuto,
  handshakeRicevuto,
  invioContattoCondivisoRichiesto,
  invioMessaggioRichiesto,
  messaggioCifratoRicevuto,
  messaggioConfermatoRelay,
  messaggioFissatoApplicato,
  messaggioFissatoRichiesto,
  messaggioRicevuto,
  messaggioVocaleRichiesto,
  notificaMessaggioRichiesta,
  presenzaContattoCambiata,
  reazioneRichiesta,
  relayConnesso,
  relayDisconnesso,
  sessioneSicuraStabilita,
  sessioniSicureRipristinate,
  statoCrittograficoAggiornato,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { outboxAccodata, outboxReducer } from '../../store/outboxSlice';
import { presenzeContattiReducer } from '../../store/presenzeContattiSlice';
import { relazioniReducer } from '../../store/relazioniSlice';
import { sessioniSicureReducer } from '../../store/sessioniSicureSlice';

vi.mock('../../album/trasferimentiAlbum', () => ({
  riceviAlbum: vi.fn(),
}));

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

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

const createMockSessioni = (
  overrides: Partial<GestoreSessioniSicure> = {},
): GestoreSessioniSicure => ({
  avvia: vi.fn(),
  chiavePubblicaPeer: vi.fn(),
  cifraContenuto: vi.fn(),
  cifra: vi.fn(),
  decifra: vi.fn(),
  dispositiviPronti: vi.fn(() => []),
  elimina: vi.fn(),
  eliminaTutte: vi.fn(),
  esportaStati: vi.fn(() => ({})),
  inNegoziazione: vi.fn(() => false),
  pronta: vi.fn(() => true),
  ricevi: vi.fn(),
  ripristinaStati: vi.fn(() => []),
  ...overrides,
});

const flushAsync = () => new Promise(resolveFlush => setTimeout(resolveFlush));

describe('ricezione dei Messaggi cifrati', () => {
  it('decifra il Contenuto e lo registra nella Conversazione', async () => {
    // Given
    const middleware = createListenerMiddleware();
    const sessioni = createMockSessioni({
      decifra: () => ({
        message_id: 'message-one',
        created_at: 7,
        text: 'ciao',
      }),
    });
    registerMessaggiListeners(
      middleware.startListening as StartListening,
      sessioni,
    );
    const store = configureStore({
      reducer: {
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );

    // When
    store.dispatch(
      messaggioCifratoRicevuto({ tacitusId: ALICE_ID, body: 'ciphertext' }),
    );
    await Promise.resolve();

    // Then
    expect(
      store.getState().conversazioni.perContatto[ALICE_ID].messaggi,
    ).toEqual([
      {
        id: 'message-one',
        direzione: 'ricevuto',
        testo: 'ciao',
        creatoIl: 7,
      },
    ]);
  });

  it('cifra e invia la bozza attraverso gli effetti di Messaggistica', async () => {
    // Given
    const middleware = createListenerMiddleware();
    const sessioni = createMockSessioni({
      cifra: vi.fn(() => 'ciphertext'),
    });
    const relay = createMockRelay();
    registerMessaggiListeners(
      middleware.startListening as StartListening,
      sessioni,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
        sessioniSicure: sessioniSicureReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );
    store.dispatch(sessioneSicuraStabilita(ALICE_ID));
    store.dispatch(bozzaAggiornata({ tacitusId: ALICE_ID, bozza: ' ciao ' }));

    // When
    store.dispatch(invioMessaggioRichiesto(ALICE_ID));
    await Promise.resolve();

    // Then
    expect(sessioni.cifra).toHaveBeenCalledWith(
      ALICE_ID,
      'ciao',
      expect.any(Number),
      expect.any(String),
    );
    expect(relay.inviaMessaggio).toHaveBeenCalledWith(ALICE_ID, 'ciphertext');
    expect(store.getState().conversazioni.perContatto[ALICE_ID].bozza).toBe('');
    expect(
      store.getState().conversazioni.perContatto[ALICE_ID].messaggi,
    ).toHaveLength(1);
  });
});

describe('ricevuta di riconnessione crittografica', () => {
  let ownIdentity: LocalIdentity;
  let aliceIdentity: LocalIdentity;
  let malloryIdentity: LocalIdentity;

  beforeAll(async () => {
    initProtocolForTest();
    ownIdentity = await createIdentity('local');
    aliceIdentity = await createIdentity('alice');
    malloryIdentity = await createIdentity('mallory');
  });

  beforeEach(() => {
    vi.mocked(riceviAlbum).mockReset();
    memorizzaIdentitaLocale(ownIdentity);
  });

  afterEach(() => {
    rimuoviIdentitaLocale();
  });

  const setupStore = (
    sessioni: GestoreSessioniSicure,
    relay = createMockRelay(),
  ) => {
    const middleware = createListenerMiddleware();
    const dispatchedNotifications: string[] = [];
    middleware.startListening({
      actionCreator: notificaMessaggioRichiesta,
      effect: ({ payload }) => {
        dispatchedNotifications.push(payload);
      },
    });
    registerMessaggiListeners(
      middleware.startListening as StartListening,
      sessioni,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        fotoProfilo: fotoProfiloReducer,
        identitaLocale: identitaLocaleReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
        sessioniSicure: sessioniSicureReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: ownIdentity.nickname,
        tacitusId: ownIdentity.tacitusId,
      }),
    );
    return { store, relay, dispatchedNotifications };
  };

  it('invia reconnect.receipt su sessioneSicuraStabilita solo se il peer supporta reconnect_receipt', async () => {
    // Given
    const sessioni = createMockSessioni({
      cifraContenuto: vi.fn((_peer, contenuto) => `sealed:${contenuto}`),
    });
    const { store, relay } = setupStore(sessioni);
    store.dispatch(
      contattoAssociato({
        tacitusId: aliceIdentity.tacitusId,
        nickname: aliceIdentity.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'groups'],
      }),
    );

    // When
    store.dispatch(sessioneSicuraStabilita(aliceIdentity.tacitusId));

    // Then
    await vi.waitFor(() => {
      expect(sessioni.cifraContenuto).toHaveBeenCalledTimes(1);
      expect(relay.inviaMessaggio).toHaveBeenCalledTimes(1);
    });
    const [, sealedBody] = vi.mocked(relay.inviaMessaggio).mock.calls[0];
    expect(sealedBody.startsWith('sealed:')).toBe(true);
    const frame = JSON.parse(sealedBody.slice('sealed:'.length));
    expect(frame.type).toBe('reconnect.receipt');
    expect(() =>
      verifyReconnectReceiptSignature({
        beneficiaryId: aliceIdentity.tacitusId,
        signerId: ownIdentity.tacitusId,
        signerNickname: ownIdentity.nickname,
        signerPublicKey: ownIdentity.publicKey,
        signature: fromBase64Url(frame.signature),
      }),
    ).not.toThrow();
  });

  it('non invia reconnect.receipt a un peer 1.4.0 privo della capability reconnect_receipt', async () => {
    // Given
    const sessioni = createMockSessioni({
      cifraContenuto: vi.fn(),
    });
    const { store, relay } = setupStore(sessioni);
    store.dispatch(
      contattoAssociato({
        tacitusId: aliceIdentity.tacitusId,
        nickname: aliceIdentity.nickname,
        online: true,
        peerFeatures: [],
      }),
    );

    // When
    store.dispatch(sessioneSicuraStabilita(aliceIdentity.tacitusId));
    await flushAsync();

    // Then
    expect(sessioni.cifraContenuto).not.toHaveBeenCalled();
    expect(relay.inviaMessaggio).not.toHaveBeenCalled();
  });

  it('verifica e salva silenziosamente reconnect.receipt senza aggiungere messaggi o notifiche', async () => {
    // Given
    const signatureBytes = await sign(
      aliceIdentity,
      reconnectReceiptPayload(ownIdentity.tacitusId, aliceIdentity.tacitusId),
    );
    const signature = toBase64Url(signatureBytes);
    const sessioni = createMockSessioni({
      chiavePubblicaPeer: vi.fn(() => aliceIdentity.publicKey),
      decifra: () => ({
        message_id: 'receipt-msg',
        created_at: 100,
        text: '',
        content: JSON.stringify({
          type: 'reconnect.receipt',
          signature,
        }),
      }),
    });
    const { store, dispatchedNotifications } = setupStore(sessioni);
    store.dispatch(
      contattoAssociato({
        tacitusId: aliceIdentity.tacitusId,
        nickname: aliceIdentity.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );
    store.dispatch(sessioneSicuraStabilita(aliceIdentity.tacitusId));

    // When
    store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: aliceIdentity.tacitusId,
        body: 'ciphertext',
      }),
    );
    await flushAsync();

    // Then
    expect(
      store.getState().relazioni.contatti[aliceIdentity.tacitusId]
        .ricevutaRiconnessione,
    ).toEqual({
      nickname: aliceIdentity.nickname,
      publicKey: toBase64Url(aliceIdentity.publicKey),
      signature,
    });
    expect(
      store.getState().conversazioni.perContatto[aliceIdentity.tacitusId]
        .messaggi,
    ).toEqual([]);
    expect(dispatchedNotifications).toEqual([]);
    expect(riceviAlbum).not.toHaveBeenCalled();
    expect(store.getState().feedback.errore).toBeUndefined();
  });

  it('rifiuta una reconnect.receipt con firma non valida o chiave errata', async () => {
    // Given
    const forgedBytes = await sign(
      malloryIdentity,
      reconnectReceiptPayload(ownIdentity.tacitusId, malloryIdentity.tacitusId),
    );
    const sessioni = createMockSessioni({
      chiavePubblicaPeer: vi.fn(() => aliceIdentity.publicKey),
      decifra: () => ({
        message_id: 'bad-receipt-msg',
        created_at: 100,
        text: '',
        content: JSON.stringify({
          type: 'reconnect.receipt',
          signature: toBase64Url(forgedBytes),
        }),
      }),
    });
    const { store, dispatchedNotifications } = setupStore(sessioni);
    store.dispatch(
      contattoAssociato({
        tacitusId: aliceIdentity.tacitusId,
        nickname: aliceIdentity.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );

    // When
    store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: aliceIdentity.tacitusId,
        body: 'ciphertext',
      }),
    );
    await flushAsync();

    // Then
    expect(
      store.getState().relazioni.contatti[aliceIdentity.tacitusId]
        .ricevutaRiconnessione,
    ).toBeUndefined();
    expect(
      store.getState().conversazioni.perContatto[aliceIdentity.tacitusId]
        .messaggi,
    ).toEqual([]);
    expect(dispatchedNotifications).toEqual([]);
    expect(riceviAlbum).not.toHaveBeenCalled();
    expect(store.getState().feedback.errore).toBe(
      'Messaggio ricevuto non valido.',
    );
  });

  it('continua a inoltrare a riceviAlbum gli altri contenuti cifrati', async () => {
    // Given
    const offerContent = JSON.stringify({
      type: 'album.offer',
      id: crypto.randomUUID(),
      sizes: [128],
    });
    const sessioni = createMockSessioni({
      decifra: () => ({
        message_id: 'album-msg',
        created_at: 100,
        text: '',
        content: offerContent,
      }),
    });
    const { store } = setupStore(sessioni);
    store.dispatch(
      contattoAssociato({
        tacitusId: aliceIdentity.tacitusId,
        nickname: aliceIdentity.nickname,
        online: true,
      }),
    );

    // When
    store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: aliceIdentity.tacitusId,
        body: 'ciphertext',
      }),
    );

    // Then
    await vi.waitFor(() => {
      expect(riceviAlbum).toHaveBeenCalledWith(
        aliceIdentity.tacitusId,
        offerContent,
      );
    });
  });
});

describe('consegna offline 1-a-1, persistenza ratchet e queue.drained', () => {
  let alice: LocalIdentity;
  let bob: LocalIdentity;

  beforeAll(async () => {
    initProtocolForTest();
    const raw = await Promise.all([
      createIdentity('alice'),
      createIdentity('bob'),
    ]);
    raw.sort((a, b) => (a.tacitusId < b.tacitusId ? -1 : 1));
    [alice, bob] = raw;
  });

  afterEach(() => {
    rimuoviIdentitaLocale();
  });

  const setupFullStore = (
    identity: LocalIdentity,
    relay = createMockRelay(),
  ) => {
    memorizzaIdentitaLocale(identity);
    const middleware = createListenerMiddleware();
    const sessioni = createSessioniSicure((toId, body) =>
      relay.inviaHandshake(toId, body),
    );
    registerSessioniSicureListeners(
      middleware.startListening as StartListening,
      sessioni,
    );
    registerMessaggiListeners(
      middleware.startListening as StartListening,
      sessioni,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        identitaLocale: identitaLocaleReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
        sessioniSicure: sessioniSicureReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
      }),
    );
    return { store, relay, sessioni };
  };

  const drainHandshakes = async (
    queue: Array<{ to: LocalIdentity; fromId: string; body: string }>,
    aliceStore: ReturnType<typeof setupFullStore>['store'],
    bobStore: ReturnType<typeof setupFullStore>['store'],
  ) => {
    for (let step = 0; step < 20 && queue.length > 0; step += 1) {
      const pkt = queue.shift()!;
      memorizzaIdentitaLocale(pkt.to);
      (pkt.to === alice ? aliceStore : bobStore).dispatch(
        handshakeRicevuto({ tacitusId: pkt.fromId as never, body: pkt.body }),
      );
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  };

  it('consente invio offline per Contatto offlineCapable con sessione ripristinata, decifra coda prima di queue.drained e blocca 1.4.0 offline', async () => {
    // Given: Alice e Bob completano handshake SIGMA-I reale, poi esportano i ratchet
    const aliceRelay = createMockRelay();
    const bobRelay = createMockRelay();
    const { store: aliceStore, sessioni: aliceInit } = setupFullStore(
      alice,
      aliceRelay,
    );
    const { store: bobStore, sessioni: bobInit } = setupFullStore(
      bob,
      bobRelay,
    );

    const handshakeQueue: Array<{
      to: LocalIdentity;
      fromId: string;
      body: string;
    }> = [];
    vi.mocked(aliceRelay.inviaHandshake).mockImplementation((_to, body) => {
      handshakeQueue.push({ to: bob, fromId: alice.tacitusId, body });
    });
    vi.mocked(bobRelay.inviaHandshake).mockImplementation((_to, body) => {
      handshakeQueue.push({ to: alice, fromId: bob.tacitusId, body });
    });

    aliceStore.dispatch(relayConnesso());
    bobStore.dispatch(relayConnesso());
    aliceStore.dispatch(codaDrenata());
    bobStore.dispatch(codaDrenata());
    memorizzaIdentitaLocale(alice);
    aliceStore.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'groups', 'offline_delivery'],
      }),
    );
    memorizzaIdentitaLocale(bob);
    bobStore.dispatch(
      contattoAssociato({
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'groups', 'offline_delivery'],
      }),
    );

    await vi.waitFor(async () => {
      await drainHandshakes(handshakeQueue, aliceStore, bobStore);
      expect(aliceStore.getState().sessioniSicure[bob.tacitusId]).toBe(
        'pronta',
      );
      expect(bobStore.getState().sessioniSicure[alice.tacitusId]).toBe(
        'pronta',
      );
    });

    const aliceExport = aliceInit.esportaStati();
    const bobExport = bobInit.esportaStati();
    aliceInit.eliminaTutte();
    bobInit.eliminaTutte();

    // When: Alice riparte con sessione ripristinata mentre Bob è offline e invia un messaggio
    const aliceRelay2 = createMockRelay();
    const { store: aliceRestoredStore, sessioni: aliceRestored } =
      setupFullStore(alice, aliceRelay2);
    aliceRestored.ripristinaStati(alice, aliceExport);
    aliceRestoredStore.dispatch(sessioniSicureRipristinate([bob.tacitusId]));
    aliceRestoredStore.dispatch(relayConnesso());
    aliceRestoredStore.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: false,
        peerFeatures: ['reconnect_receipt', 'groups', 'offline_delivery'],
      }),
    );
    aliceRestoredStore.dispatch(codaDrenata());
    aliceRestoredStore.dispatch(
      bozzaAggiornata({ tacitusId: bob.tacitusId, bozza: 'messaggio offline' }),
    );
    aliceRestoredStore.dispatch(invioMessaggioRichiesto(bob.tacitusId));

    // Then: messaggio cifrato inviato e sessione resta pronta senza handshake
    expect(aliceRelay2.inviaMessaggio).toHaveBeenCalledTimes(1);
    expect(aliceRelay2.inviaHandshake).not.toHaveBeenCalled();
    const [, sentCiphertext] = vi.mocked(aliceRelay2.inviaMessaggio).mock
      .calls[0];

    // When: Bob riparte, riceve il messaggio accodato PRIMA di queue.drained e riceve anche un contatto 1.4.0 offline
    const bobRelay2 = createMockRelay();
    const { store: bobRestoredStore, sessioni: bobRestored } = setupFullStore(
      bob,
      bobRelay2,
    );
    bobRestored.ripristinaStati(bob, bobExport);
    bobRestoredStore.dispatch(sessioniSicureRipristinate([alice.tacitusId]));
    bobRestoredStore.dispatch(relayConnesso());
    bobRestoredStore.dispatch(
      contattoAssociato({
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
        online: false,
        peerFeatures: ['reconnect_receipt', 'groups', 'offline_delivery'],
      }),
    );
    bobRestoredStore.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: alice.tacitusId,
        body: sentCiphertext,
      }),
    );
    bobRestoredStore.dispatch(codaDrenata());

    // Then: Bob decifra il messaggio accodato prima di queue.drained
    await vi.waitFor(() => {
      expect(
        bobRestoredStore.getState().conversazioni.perContatto[alice.tacitusId]
          .messaggi,
      ).toHaveLength(1);
    });
    expect(
      bobRestoredStore.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggi[0].testo,
    ).toBe('messaggio offline');

    // When: contatto 1.4.0 va offline -> sessione eliminata e invio bloccato
    const legacyId = parseTacitusId('3G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    bobRestoredStore.dispatch(
      contattoAssociato({
        tacitusId: legacyId,
        nickname: 'legacy',
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );
    bobRestoredStore.dispatch(sessioneSicuraStabilita(legacyId));
    bobRestoredStore.dispatch(
      presenzaContattoCambiata({
        tacitusId: legacyId,
        online: false,
        offlineCapable: false,
      }),
    );
    bobRestoredStore.dispatch(
      bozzaAggiornata({ tacitusId: legacyId, bozza: 'non deve partire' }),
    );
    bobRestoredStore.dispatch(invioMessaggioRichiesto(legacyId));

    // Then: 1.4.0 offline -> sessione eliminata, nessun errore UI e invio accodato/bloccato in sicurezza
    expect(bobRestoredStore.getState().sessioniSicure[legacyId]).toBe(
      'assente',
    );
    expect(bobRestoredStore.getState().feedback.errore).toBeUndefined();
    expect(bobRelay2.inviaMessaggio).not.toHaveBeenCalled();

    // When: disconnessione del relay -> preserva la sessione offlineCapable pronta e azzera la 1.4.0 pronta
    const legacyOnlineId = parseTacitusId('4G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    bobRestoredStore.dispatch(
      contattoAssociato({
        tacitusId: legacyOnlineId,
        nickname: 'legacy-online',
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );
    bobRestoredStore.dispatch(sessioneSicuraStabilita(legacyOnlineId));
    bobRestoredStore.dispatch(relayDisconnesso());

    // Then
    expect(bobRestoredStore.getState().sessioniSicure[alice.tacitusId]).toBe(
      'pronta',
    );
    expect(bobRestored.pronta(alice.tacitusId)).toBe(true);
    expect(bobRestoredStore.getState().sessioniSicure[legacyOnlineId]).toBe(
      'assente',
    );

    aliceRestored.eliminaTutte();
    bobRestored.eliminaTutte();
  });

  it('rimanda l’offer sostitutiva dopo queue.drained, supporta il recupero asimmetrico e annulla il messaggio su offline_queue_full', async () => {
    // Given: Bob ha una sessione ripristinata con Alice ma Alice ha perso i dati locali (nessuna sessione)
    const aliceRelay = createMockRelay();
    const bobRelay = createMockRelay();
    const { store: bobInitStore, sessioni: bobInit } = setupFullStore(
      bob,
      bobRelay,
    );
    const { store: aliceInitStore, sessioni: aliceInit } = setupFullStore(
      alice,
      aliceRelay,
    );

    const hq: Array<{ to: LocalIdentity; fromId: string; body: string }> = [];
    vi.mocked(aliceRelay.inviaHandshake).mockImplementation((_to, body) =>
      hq.push({ to: bob, fromId: alice.tacitusId, body }),
    );
    vi.mocked(bobRelay.inviaHandshake).mockImplementation((_to, body) =>
      hq.push({ to: alice, fromId: bob.tacitusId, body }),
    );
    aliceInitStore.dispatch(relayConnesso());
    bobInitStore.dispatch(relayConnesso());
    aliceInitStore.dispatch(codaDrenata());
    bobInitStore.dispatch(codaDrenata());
    memorizzaIdentitaLocale(alice);
    aliceInitStore.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'offline_delivery'],
      }),
    );
    memorizzaIdentitaLocale(bob);
    bobInitStore.dispatch(
      contattoAssociato({
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'offline_delivery'],
      }),
    );
    await vi.waitFor(async () => {
      await drainHandshakes(hq, aliceInitStore, bobInitStore);
      expect(bobInitStore.getState().sessioniSicure[alice.tacitusId]).toBe(
        'pronta',
      );
      expect(aliceInitStore.getState().sessioniSicure[bob.tacitusId]).toBe(
        'pronta',
      );
    });

    // Alice cifra un messaggio prima di perdere i dati, poi Bob riparte con sessione ripristinata
    memorizzaIdentitaLocale(alice);
    const queuedCipher = aliceInit.cifra(bob.tacitusId, 'in coda', 1_000);
    const bobExport = bobInit.esportaStati();
    aliceInit.eliminaTutte();
    bobInit.eliminaTutte();

    // Fresh Alice (senza sessione ripristinata) avvia offer verso Bob prima che Bob riceva queue.drained
    const bobRelay2 = createMockRelay();
    const aliceRelay2 = createMockRelay();
    const { store: bobRestoredStore, sessioni: bobRestored } = setupFullStore(
      bob,
      bobRelay2,
    );
    const { store: aliceFreshStore, sessioni: aliceFresh } = setupFullStore(
      alice,
      aliceRelay2,
    );
    const hq2: Array<{ to: LocalIdentity; fromId: string; body: string }> = [];
    vi.mocked(aliceRelay2.inviaHandshake).mockImplementation((_to, body) =>
      hq2.push({ to: bob, fromId: alice.tacitusId, body }),
    );
    vi.mocked(bobRelay2.inviaHandshake).mockImplementation((_to, body) =>
      hq2.push({ to: alice, fromId: bob.tacitusId, body }),
    );

    bobRestored.ripristinaStati(bob, bobExport);
    bobRestoredStore.dispatch(sessioniSicureRipristinate([alice.tacitusId]));
    bobRestoredStore.dispatch(relayConnesso());
    bobRestoredStore.dispatch(
      contattoAssociato({
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'offline_delivery'],
      }),
    );

    // Alice crea la sua offer e arriva a Bob PRIMA di queue.drained
    memorizzaIdentitaLocale(alice);
    aliceFreshStore.dispatch(relayConnesso());
    aliceFreshStore.dispatch(codaDrenata());
    aliceFreshStore.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'offline_delivery'],
      }),
    );
    expect(hq2).toHaveLength(1);
    const offerFromAlice = hq2.shift()!;
    memorizzaIdentitaLocale(bob);
    bobRestoredStore.dispatch(
      handshakeRicevuto({
        tacitusId: alice.tacitusId,
        body: offerFromAlice.body,
      }),
    );

    // Offer differita -> nessuna risposta inviata prima di queue.drained, il messaggio in coda decifra ancora!
    expect(bobRelay2.inviaHandshake).not.toHaveBeenCalled();
    bobRestoredStore.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: alice.tacitusId,
        body: queuedCipher,
      }),
    );
    await vi.waitFor(() => {
      expect(
        bobRestoredStore.getState().conversazioni.perContatto[alice.tacitusId]
          .messaggi,
      ).toHaveLength(1);
    });

    // When: arriva queue.drained su Bob -> l'offer differita viene elaborata e completa la nuova sessione
    bobRestoredStore.dispatch(codaDrenata());
    await new Promise(resolve => setTimeout(resolve, 0));
    await vi.waitFor(async () => {
      await drainHandshakes(hq2, aliceFreshStore, bobRestoredStore);
      expect(bobRestoredStore.getState().sessioniSicure[alice.tacitusId]).toBe(
        'pronta',
      );
      expect(aliceFreshStore.getState().sessioniSicure[bob.tacitusId]).toBe(
        'pronta',
      );
    });

    // When: Alice invia con offline_queue_full correlato per request_id
    vi.mocked(aliceRelay2.inviaMessaggio).mockReturnValue('req-full-1');
    memorizzaIdentitaLocale(alice);
    aliceFreshStore.dispatch(
      presenzaContattoCambiata({
        tacitusId: bob.tacitusId,
        online: false,
        offlineCapable: true,
      }),
    );
    aliceFreshStore.dispatch(
      bozzaAggiornata({ tacitusId: bob.tacitusId, bozza: 'non consegnato' }),
    );
    aliceFreshStore.dispatch(invioMessaggioRichiesto(bob.tacitusId));
    expect(
      aliceFreshStore.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggi,
    ).toHaveLength(1);
    aliceFreshStore.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'req-full-1',
        codice: 'offline_queue_full',
      }),
    );

    // Then: il messaggio ottimistico rifiutato viene rimosso e la bozza ripristinata
    expect(
      aliceFreshStore.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggi,
    ).toHaveLength(0);
    expect(
      aliceFreshStore.getState().conversazioni.perContatto[bob.tacitusId].bozza,
    ).toBe('non consegnato');

    bobRestored.eliminaTutte();
    aliceFresh.eliminaTutte();
  });

  it('pulisce la sessione in negoziazione quando un contatto offlineCapable va offline e completa handshake dopo drain bufferizzato', async () => {
    // Given: Alice avvia handshake verso Bob (offlineCapable), ma Bob va offline prima del completamento
    const aliceRelay = createMockRelay();
    const bobRelay = createMockRelay();
    const { store: aliceStore, sessioni: aliceSessioni } = setupFullStore(
      alice,
      aliceRelay,
    );
    const { store: bobStore, sessioni: bobSessioni } = setupFullStore(
      bob,
      bobRelay,
    );
    const hq: Array<{ to: LocalIdentity; fromId: string; body: string }> = [];
    vi.mocked(aliceRelay.inviaHandshake).mockImplementation((_to, body) =>
      hq.push({ to: bob, fromId: alice.tacitusId, body }),
    );
    vi.mocked(bobRelay.inviaHandshake).mockImplementation((_to, body) =>
      hq.push({ to: alice, fromId: bob.tacitusId, body }),
    );

    aliceStore.dispatch(relayConnesso());
    aliceStore.dispatch(codaDrenata());
    memorizzaIdentitaLocale(alice);
    aliceStore.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'offline_delivery'],
      }),
    );
    expect(aliceSessioni.inNegoziazione(bob.tacitusId)).toBe(true);
    expect(aliceStore.getState().sessioniSicure[bob.tacitusId]).toBe(
      'negoziazione',
    );

    // When: Bob va offline prima che l'handshake sia pronto -> la sessione in sospeso viene eliminata
    aliceStore.dispatch(
      presenzaContattoCambiata({
        tacitusId: bob.tacitusId,
        online: false,
        offlineCapable: true,
      }),
    );

    // Then
    expect(aliceSessioni.inNegoziazione(bob.tacitusId)).toBe(false);
    expect(aliceSessioni.pronta(bob.tacitusId)).toBe(false);
    expect(aliceStore.getState().sessioniSicure[bob.tacitusId]).toBe('assente');

    // Also: contattoAssociato con online: false pulisce una sessione in negoziazione
    aliceStore.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'offline_delivery'],
      }),
    );
    expect(aliceSessioni.inNegoziazione(bob.tacitusId)).toBe(true);
    aliceStore.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: false,
        peerFeatures: ['reconnect_receipt', 'offline_delivery'],
      }),
    );
    expect(aliceSessioni.inNegoziazione(bob.tacitusId)).toBe(false);

    // When: Bob torna online e riconnette con handshake pre-drain + drain bufferizzato
    vi.mocked(aliceRelay.inviaHandshake).mockClear();
    hq.length = 0;
    memorizzaIdentitaLocale(bob);
    bobStore.dispatch(relayConnesso());
    bobStore.dispatch(
      contattoAssociato({
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'offline_delivery'],
      }),
    );
    bobStore.dispatch(codaDrenata());
    await new Promise(resolve => setTimeout(resolve, 0));

    memorizzaIdentitaLocale(alice);
    aliceStore.dispatch(
      presenzaContattoCambiata({
        tacitusId: bob.tacitusId,
        online: true,
        offlineCapable: true,
      }),
    );
    await vi.waitFor(async () => {
      await drainHandshakes(hq, aliceStore, bobStore);
      expect(aliceStore.getState().sessioniSicure[bob.tacitusId]).toBe(
        'pronta',
      );
      expect(bobStore.getState().sessioniSicure[alice.tacitusId]).toBe(
        'pronta',
      );
    });

    aliceSessioni.eliminaTutte();
    bobSessioni.eliminaTutte();
  });

  it('non invia notifiche locali durante il drenaggio offline ma le riattiva dopo queue.drained', async () => {
    // Given
    const selfId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const peerId = parseTacitusId('4EG2P-BP4S6-35QV2-48EDH-N0FCT1');
    const sessioni = createMockSessioni({
      decifra: vi
        .fn()
        .mockReturnValueOnce({
          created_at: 1000,
          message_id: 'queued-1',
          text: 'Messaggio accodato',
        })
        .mockReturnValueOnce({
          created_at: 2000,
          message_id: 'live-1',
          text: 'Messaggio dal vivo',
        }),
    });
    const middleware = createListenerMiddleware();
    const notifications: string[] = [];
    middleware.startListening({
      actionCreator: notificaMessaggioRichiesta,
      effect: ({ payload }) => {
        notifications.push(payload);
      },
    });
    registerMessaggiListeners(
      middleware.startListening as StartListening,
      sessioni,
      () => createMockRelay(),
    );
    const store = configureStore({
      reducer: {
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        identitaLocale: identitaLocaleReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
        sessioniSicure: sessioniSicureReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'daniele',
        tacitusId: selfId,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: peerId,
        nickname: 'bob',
        online: true,
        peerFeatures: ['reconnect_receipt', 'groups', 'offline_delivery'],
      }),
    );
    store.dispatch(relayConnesso());

    // When: arriva un messaggio accodato prima di queue.drained
    store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: peerId,
        body: 'cipher-queued',
      }),
    );
    await flushAsync();

    // Then: nessuna notifica locale duplicata
    expect(notifications).toEqual([]);

    // When: arriva queue.drained e poi un messaggio dal vivo
    store.dispatch(codaDrenata());
    store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: peerId,
        body: 'cipher-live',
      }),
    );
    await flushAsync();

    // Then: la notifica locale scatta regolarmente per il messaggio dal vivo
    expect(notifications).toEqual([peerId]);
  });
});

describe('risposte e reazioni E2EE 1-a-1', () => {
  let alice: LocalIdentity;
  let bob: LocalIdentity;

  beforeAll(async () => {
    initProtocolForTest();
    const raw = await Promise.all([
      createIdentity('alicerr'),
      createIdentity('bobrr'),
    ]);
    raw.sort((a, b) => (a.tacitusId < b.tacitusId ? -1 : 1));
    [alice, bob] = raw;
  });

  afterEach(() => {
    rimuoviIdentitaLocale();
  });

  const setupPeer = (identity: LocalIdentity, relay = createMockRelay()) => {
    memorizzaIdentitaLocale(identity);
    const middleware = createListenerMiddleware();
    const notifications: string[] = [];
    let cryptoUpdates = 0;
    middleware.startListening({
      actionCreator: notificaMessaggioRichiesta,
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
    const sessioni = createSessioniSicure((toId, body) =>
      relay.inviaHandshake(toId, body),
    );
    registerSessioniSicureListeners(
      middleware.startListening as StartListening,
      sessioni,
    );
    registerMessaggiListeners(
      middleware.startListening as StartListening,
      sessioni,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        fotoProfilo: fotoProfiloReducer,
        identitaLocale: identitaLocaleReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
        sessioniSicure: sessioniSicureReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: identity.nickname,
        tacitusId: identity.tacitusId,
      }),
    );
    return {
      store,
      relay,
      sessioni,
      notifications,
      getCryptoUpdates: () => cryptoUpdates,
    };
  };

  const establishPair = async () => {
    const aliceRelay = createMockRelay();
    const bobRelay = createMockRelay();
    const alicePeer = setupPeer(alice, aliceRelay);
    const bobPeer = setupPeer(bob, bobRelay);
    const hq: Array<{ to: LocalIdentity; fromId: string; body: string }> = [];
    vi.mocked(aliceRelay.inviaHandshake).mockImplementation((_to, body) =>
      hq.push({ to: bob, fromId: alice.tacitusId, body }),
    );
    vi.mocked(bobRelay.inviaHandshake).mockImplementation((_to, body) =>
      hq.push({ to: alice, fromId: bob.tacitusId, body }),
    );
    alicePeer.store.dispatch(relayConnesso());
    bobPeer.store.dispatch(relayConnesso());
    alicePeer.store.dispatch(codaDrenata());
    bobPeer.store.dispatch(codaDrenata());
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'offline_delivery'],
      }),
    );
    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(
      contattoAssociato({
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
        online: true,
        peerFeatures: ['reconnect_receipt', 'offline_delivery'],
      }),
    );

    await vi.waitFor(async () => {
      for (let step = 0; step < 20 && hq.length > 0; step += 1) {
        const pkt = hq.shift()!;
        memorizzaIdentitaLocale(pkt.to);
        (pkt.to === alice ? alicePeer.store : bobPeer.store).dispatch(
          handshakeRicevuto({ tacitusId: pkt.fromId as never, body: pkt.body }),
        );
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      expect(alicePeer.store.getState().sessioniSicure[bob.tacitusId]).toBe(
        'pronta',
      );
      expect(bobPeer.store.getState().sessioniSicure[alice.tacitusId]).toBe(
        'pronta',
      );
    });
    await vi.waitFor(() => {
      expect(aliceRelay.inviaMessaggio).toHaveBeenCalledTimes(1);
      expect(bobRelay.inviaMessaggio).toHaveBeenCalledTimes(1);
    });
    const [, aliceReceipt] = vi.mocked(aliceRelay.inviaMessaggio).mock.calls[0];
    const [, bobReceipt] = vi.mocked(bobRelay.inviaMessaggio).mock.calls[0];
    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: alice.tacitusId,
        body: aliceReceipt,
      }),
    );
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        body: bobReceipt,
      }),
    );
    await flushAsync();
    vi.mocked(aliceRelay.inviaMessaggio).mockClear();
    vi.mocked(bobRelay.inviaMessaggio).mockClear();
    alicePeer.notifications.length = 0;
    bobPeer.notifications.length = 0;
    return { alicePeer, bobPeer };
  };

  it('allinea message_id su invio testuale, invia/riceve chat.reply con notifica (soppressa in draining) e fa rollback su errore relay', async () => {
    // Given
    const { alicePeer, bobPeer } = await establishPair();
    vi.mocked(alicePeer.relay.inviaMessaggio).mockReturnValue('req-text-1');
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue('req-reply-1');

    // When: Alice invia un messaggio testuale normale
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      bozzaAggiornata({ tacitusId: bob.tacitusId, bozza: 'Messaggio base' }),
    );
    alicePeer.store.dispatch(invioMessaggioRichiesto(bob.tacitusId));
    const aliceMsg =
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggi[0];
    const [, textCipher] = vi.mocked(alicePeer.relay.inviaMessaggio).mock
      .calls[0];

    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: alice.tacitusId,
        body: textCipher,
      }),
    );
    await flushAsync();

    // Then: message_id coincide bit-per-bit tra mittente e destinatario
    const bobMsg =
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggi[0];
    expect(aliceMsg.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(bobMsg.id).toBe(aliceMsg.id);
    expect(bobPeer.notifications).toEqual([alice.tacitusId]);
    bobPeer.notifications.length = 0;

    // When: Bob risponde al messaggio di Alice
    const replyRef = {
      messageId: bobMsg.id,
      senderId: alice.tacitusId,
      excerpt: 'Messaggio base',
    };
    bobPeer.store.dispatch(
      rispostaImpostata({ tacitusId: alice.tacitusId, rispostaA: replyRef }),
    );
    bobPeer.store.dispatch(
      bozzaAggiornata({ tacitusId: alice.tacitusId, bozza: 'Risposta esatta' }),
    );
    bobPeer.store.dispatch(invioMessaggioRichiesto(alice.tacitusId));

    // Then: rispostaInCorso azzerata e messaggio locale salvato con rispostaA
    expect(
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .rispostaInCorso,
    ).toBeUndefined();
    expect(
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId].bozza,
    ).toBe('');
    const bobReply =
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggi[1];
    expect(bobReply.rispostaA).toEqual(replyRef);

    // When: Alice riceve la reply dal vivo -> salva rispostaA con stesso id e invia notifica
    const [, replyCipher] = vi.mocked(bobPeer.relay.inviaMessaggio).mock
      .calls[0];
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        body: replyCipher,
      }),
    );
    await flushAsync();

    const aliceReply =
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggi[1];
    expect(aliceReply).toMatchObject({
      id: bobReply.id,
      direzione: 'ricevuto',
      testo: 'Risposta esatta',
      rispostaA: replyRef,
    });
    expect(alicePeer.notifications).toEqual([bob.tacitusId]);

    // When: reply ricevuta durante drainingOfflineQueue -> nessuna notifica
    alicePeer.notifications.length = 0;
    alicePeer.store.dispatch(relayConnesso());
    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(
      rispostaImpostata({ tacitusId: alice.tacitusId, rispostaA: replyRef }),
    );
    bobPeer.store.dispatch(
      bozzaAggiornata({
        tacitusId: alice.tacitusId,
        bozza: 'Risposta accodata',
      }),
    );
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue('req-reply-2');
    bobPeer.store.dispatch(invioMessaggioRichiesto(alice.tacitusId));
    const [, queuedReplyCipher] = vi.mocked(bobPeer.relay.inviaMessaggio).mock
      .calls[1];
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        body: queuedReplyCipher,
      }),
    );
    await flushAsync();
    expect(alicePeer.notifications).toEqual([]);
    alicePeer.store.dispatch(codaDrenata());

    // When: errore relay su reply inviata -> rimuove messaggio e ripristina bozza + rispostaInCorso
    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'req-reply-2',
        codice: 'offline_queue_full',
      }),
    );
    const bobConvAfterRollback =
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId];
    expect(bobConvAfterRollback.messaggi).toHaveLength(2);
    expect(bobConvAfterRollback.bozza).toBe('Risposta accodata');
    expect(bobConvAfterRollback.rispostaInCorso).toEqual(replyRef);

    alicePeer.sessioni.eliminaTutte();
    bobPeer.sessioni.eliminaTutte();
  });

  it('invia/riceve chat.reaction, ignora silenziosamente target mancante persistendo ratchet e fa rollback su errore relay', async () => {
    // Given
    const { alicePeer, bobPeer } = await establishPair();
    vi.mocked(alicePeer.relay.inviaMessaggio).mockReturnValue('req-a-1');
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      bozzaAggiornata({ tacitusId: bob.tacitusId, bozza: 'Reagisci qui' }),
    );
    alicePeer.store.dispatch(invioMessaggioRichiesto(bob.tacitusId));
    const aliceMsgId =
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggi[0].id;
    const [, msgCipher] = vi.mocked(alicePeer.relay.inviaMessaggio).mock
      .calls[0];
    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(
      messaggioCifratoRicevuto({ tacitusId: alice.tacitusId, body: msgCipher }),
    );
    await flushAsync();
    alicePeer.notifications.length = 0;

    // When: Bob invia reazione '🔥' sul messaggio di Alice
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue('req-react-1');
    bobPeer.store.dispatch(
      reazioneRichiesta({
        tacitusId: alice.tacitusId,
        targetMessageId: aliceMsgId,
        emoji: '🔥',
      }),
    );
    expect(
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggi[0].reazioni,
    ).toEqual({ [bob.tacitusId]: '🔥' });

    const [, reactAddCipher] = vi.mocked(bobPeer.relay.inviaMessaggio).mock
      .calls[0];
    memorizzaIdentitaLocale(alice);
    const unreadBefore =
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .nonLetti;
    alicePeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        body: reactAddCipher,
      }),
    );
    await flushAsync();

    // Then: Alice aggiorna reazioni, incrementa nonLetti, accoda reazioniNonLette e notifica
    const aliceConv =
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId];
    expect(aliceConv.messaggi[0].reazioni).toEqual({ [bob.tacitusId]: '🔥' });
    expect(aliceConv.nonLetti).toBe(unreadBefore + 1);
    expect(aliceConv.reazioniNonLette).toEqual([aliceMsgId]);
    expect(alicePeer.notifications).toEqual([bob.tacitusId]);

    // When: Bob rimuove la reazione (emoji: null) -> nessuna notifica né incremento nonLetti
    alicePeer.notifications.length = 0;
    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(messaggioConfermatoRelay('req-react-1'));
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue('req-react-2');
    bobPeer.store.dispatch(
      reazioneRichiesta({
        tacitusId: alice.tacitusId,
        targetMessageId: aliceMsgId,
        emoji: null,
      }),
    );
    const [, reactRemoveCipher] = vi.mocked(bobPeer.relay.inviaMessaggio).mock
      .calls[1];
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        body: reactRemoveCipher,
      }),
    );
    await flushAsync();

    expect(
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggi[0].reazioni,
    ).toBeUndefined();
    expect(
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .nonLetti,
    ).toBe(unreadBefore + 1);
    expect(alicePeer.notifications).toEqual([]);

    // When: reazione per targetMessageId mancante (pre-2.1.0) -> ignorata silenziosamente ma persiste ratchet!
    const cryptoBeforeUnknown = alicePeer.getCryptoUpdates();
    memorizzaIdentitaLocale(bob);
    const unknownReactCipher = bobPeer.sessioni.cifraContenuto(
      alice.tacitusId,
      JSON.stringify({
        type: 'chat.reaction',
        targetMessageId: 'legacy-unknown-id',
        emoji: '❤️',
      }),
      Date.now(),
    );
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        body: unknownReactCipher,
      }),
    );
    await flushAsync();

    // Then: Review Focus #2
    expect(alicePeer.store.getState().feedback.errore).toBeUndefined();
    expect(alicePeer.notifications).toEqual([]);
    expect(
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .nonLetti,
    ).toBe(unreadBefore + 1);
    expect(alicePeer.getCryptoUpdates()).toBeGreaterThan(cryptoBeforeUnknown);

    // When: errore relay su reazione inviata da Bob -> ripristina reazione precedente ('🔥' poi null)
    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(messaggioConfermatoRelay('req-react-2'));
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue('req-react-3');
    bobPeer.store.dispatch(
      reazioneRichiesta({
        tacitusId: alice.tacitusId,
        targetMessageId: aliceMsgId,
        emoji: '👍',
      }),
    );
    expect(
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggi[0].reazioni,
    ).toEqual({ [bob.tacitusId]: '👍' });
    bobPeer.store.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'req-react-3',
        codice: 'offline_queue_full',
      }),
    );
    expect(
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggi[0].reazioni,
    ).toBeUndefined();

    // And: reazione da '👍' sostituita con '🎉' poi fallita -> torna '👍'
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue('req-react-4');
    bobPeer.store.dispatch(
      reazioneRichiesta({
        tacitusId: alice.tacitusId,
        targetMessageId: aliceMsgId,
        emoji: '👍',
      }),
    );
    bobPeer.store.dispatch(messaggioConfermatoRelay('req-react-4'));
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue('req-react-5');
    bobPeer.store.dispatch(
      reazioneRichiesta({
        tacitusId: alice.tacitusId,
        targetMessageId: aliceMsgId,
        emoji: '🎉',
      }),
    );
    bobPeer.store.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'req-react-5',
        codice: 'offline_queue_full',
      }),
    );
    expect(
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggi[0].reazioni,
    ).toEqual({ [bob.tacitusId]: '👍' });

    // When: Alice (mittente) reagisce al messaggio di Bob (direzione 'ricevuto' per Alice, 'inviato' per Bob) ->
    // se invece Bob reagisce al PROPRIO messaggio ('ricevuto' per Alice), Alice NON deve ricevere notifica/cuore/nonLetti
    memorizzaIdentitaLocale(bob);
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue('req-bob-msg');
    bobPeer.store.dispatch(
      bozzaAggiornata({
        tacitusId: alice.tacitusId,
        bozza: 'Messaggio di Bob',
      }),
    );
    bobPeer.store.dispatch(invioMessaggioRichiesto(alice.tacitusId));
    const bobMsgId =
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggi[1].id;
    const bobMsgCall = vi
      .mocked(bobPeer.relay.inviaMessaggio)
      .mock.calls.at(-1)!;
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        body: bobMsgCall[1],
      }),
    );
    await flushAsync();
    alicePeer.notifications.length = 0;
    const unreadBeforePeerReaction =
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .nonLetti;
    const unreadReactionsBeforePeerReaction =
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .reazioniNonLette;

    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(messaggioConfermatoRelay('req-bob-msg'));
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue(
      'req-bob-self-react',
    );
    bobPeer.store.dispatch(
      reazioneRichiesta({
        tacitusId: alice.tacitusId,
        targetMessageId: bobMsgId,
        emoji: '😂',
      }),
    );
    const bobSelfReactCall = vi
      .mocked(bobPeer.relay.inviaMessaggio)
      .mock.calls.at(-1)!;
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        body: bobSelfReactCall[1],
      }),
    );
    await flushAsync();

    // Then: Alice vede la reazione ma senza notifica, senza incremento nonLetti e senza aggiungere a reazioniNonLette
    const aliceAfterPeerReact =
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId];
    expect(aliceAfterPeerReact.messaggi[1].reazioni).toEqual({
      [bob.tacitusId]: '😂',
    });
    expect(aliceAfterPeerReact.nonLetti).toBe(unreadBeforePeerReaction);
    expect(aliceAfterPeerReact.reazioniNonLette).toEqual(
      unreadReactionsBeforePeerReaction,
    );
    expect(alicePeer.notifications).toEqual([]);

    alicePeer.sessioni.eliminaTutte();
    bobPeer.sessioni.eliminaTutte();
  });

  it('invia/riceve chat.pin cifrato 1:1, ignora target sconosciuto avanzando il ratchet e fa rollback su errore relay', async () => {
    // Given: coppia 1:1 reale con un messaggio già scambiato
    const { alicePeer, bobPeer } = await establishPair();
    vi.mocked(alicePeer.relay.inviaMessaggio).mockReturnValue('req-pin-msg-1');
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      bozzaAggiornata({
        tacitusId: bob.tacitusId,
        bozza: 'Messaggio da fissare',
      }),
    );
    alicePeer.store.dispatch(invioMessaggioRichiesto(bob.tacitusId));
    const targetId =
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggi[0].id;
    const [, msgCipher] = vi.mocked(alicePeer.relay.inviaMessaggio).mock
      .calls[0];
    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(
      messaggioCifratoRicevuto({ tacitusId: alice.tacitusId, body: msgCipher }),
    );
    await flushAsync();

    // When: Bob fissa il messaggio (ottimistico + chat.pin cifrato)
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue('req-pin-1');
    bobPeer.store.dispatch(
      messaggioFissatoRichiesto({
        tacitusId: alice.tacitusId,
        targetMessageId: targetId,
        fissato: true,
      }),
    );
    expect(
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggiFissati,
    ).toHaveLength(1);
    expect(
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggiFissati?.[0],
    ).toMatchObject({ messageId: targetId, fissatoDa: bob.tacitusId });

    const [, pinCipher] = vi.mocked(bobPeer.relay.inviaMessaggio).mock.calls[0];
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      messaggioCifratoRicevuto({ tacitusId: bob.tacitusId, body: pinCipher }),
    );
    await flushAsync();

    // Then: Alice riceve e applica il messaggio fissato
    expect(
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggiFissati,
    ).toHaveLength(1);
    expect(
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggiFissati?.[0],
    ).toMatchObject({ messageId: targetId, fissatoDa: bob.tacitusId });

    // When: Bob invia chat.pin per un targetMessageId sconosciuto, seguito da un normale messaggio di testo
    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(messaggioConfermatoRelay('req-pin-1'));
    const unknownPinCipher = bobPeer.sessioni.cifraContenuto(
      alice.tacitusId,
      JSON.stringify({
        type: 'chat.pin',
        targetMessageId: 'unknown-legacy-msg',
        pinned: true,
        pinnedAt: Date.now(),
      }),
      Date.now(),
    );
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue(
      'req-after-unknown',
    );
    bobPeer.store.dispatch(
      bozzaAggiornata({ tacitusId: alice.tacitusId, bozza: 'Dopo pin ignoto' }),
    );
    bobPeer.store.dispatch(invioMessaggioRichiesto(alice.tacitusId));
    const afterUnknownCipher = vi
      .mocked(bobPeer.relay.inviaMessaggio)
      .mock.calls.at(-1)![1];

    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        body: unknownPinCipher,
      }),
    );
    await flushAsync();
    alicePeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        body: afterUnknownCipher,
      }),
    );
    await flushAsync();

    // Then: il pin sconosciuto viene ignorato senza corrompere i fissati e il ratchet avanza normalmente
    expect(
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggiFissati,
    ).toHaveLength(1);
    expect(
      alicePeer.store
        .getState()
        .conversazioni.perContatto[bob.tacitusId].messaggi.map(m => m.testo),
    ).toContain('Dopo pin ignoto');

    // When: Bob tenta di rimuovere dai fissati ma il relay rifiuta -> rollback ripristina il pin precedente
    memorizzaIdentitaLocale(bob);
    const originalPin =
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggiFissati![0];
    vi.mocked(bobPeer.relay.inviaMessaggio).mockReturnValue('req-unpin-fail');
    bobPeer.store.dispatch(
      messaggioFissatoRichiesto({
        tacitusId: alice.tacitusId,
        targetMessageId: targetId,
        fissato: false,
      }),
    );
    expect(
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggiFissati,
    ).toEqual([]);

    bobPeer.store.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'req-unpin-fail',
        codice: 'contact_offline',
      }),
    );

    // Then: rollback ripristina esattamente il pin precedente
    expect(
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggiFissati,
    ).toEqual([originalPin]);

    alicePeer.sessioni.eliminaTutte();
    bobPeer.sessioni.eliminaTutte();
  });

  it('supporta fanout 1:1 multi-device con toDeviceId distinti, deduplica message.id e accoda/drena outbox locale-first', async () => {
    // Given: Alice collegata e Bob con due dispositivi online (dev_b1 e dev_b2)
    const aliceDev = { ...alice, deviceId: 'dev_a1', label: 'Laptop' };
    const bobDev1 = { ...bob, deviceId: 'dev_b1', label: 'Telefono' };
    const bobDev2 = { ...bob, deviceId: 'dev_b2', label: 'Tablet' };

    const createMultiDeviceNode = (id: LocalIdentity, relay: RelayCommands) => {
      memorizzaIdentitaLocale(id);
      const middleware = createListenerMiddleware();
      const sessioni = createSessioniSicure((toId, body, toDeviceId) =>
        relay.inviaHandshake(toId, body, toDeviceId),
      );
      registerSessioniSicureListeners(
        middleware.startListening as StartListening,
        sessioni,
      );
      registerMessaggiListeners(
        middleware.startListening as StartListening,
        sessioni,
        () => relay,
      );
      const store = configureStore({
        reducer: {
          connessioneRelay: connessioneRelayReducer,
          conversazioni: conversazioniReducer,
          feedback: feedbackReducer,
          identitaLocale: identitaLocaleReducer,
          outbox: outboxReducer,
          presenzeContatti: presenzeContattiReducer,
          relazioni: relazioniReducer,
          sessioniSicure: sessioniSicureReducer,
        },
        middleware: getDefault => getDefault().prepend(middleware.middleware),
      });
      store.dispatch(
        identitaLocaleDisponibile({
          nickname: id.nickname,
          tacitusId: id.tacitusId,
        }),
      );
      return { store, relay, sessioni };
    };

    const aliceRelay = createMockRelay();
    const bobRelay1 = createMockRelay();
    const bobRelay2 = createMockRelay();
    const aliceNode = createMultiDeviceNode(aliceDev, aliceRelay);
    const bobNode1 = createMultiDeviceNode(bobDev1, bobRelay1);
    const bobNode2 = createMultiDeviceNode(bobDev2, bobRelay2);

    // When: invia offline prima ancora di avere una sessione pronta -> messaggio ottimistico + outbox accodata senza errori
    memorizzaIdentitaLocale(aliceDev);
    aliceNode.store.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: false,
        peerFeatures: ['offline_delivery'],
        devices: [],
      }),
    );
    aliceNode.store.dispatch(
      bozzaAggiornata({ tacitusId: bob.tacitusId, bozza: 'Primo offline' }),
    );
    aliceNode.store.dispatch(invioMessaggioRichiesto(bob.tacitusId));

    // Then: UI locale aggiornata a 0ms, outbox popolato, zero toast errore
    expect(aliceNode.store.getState().outbox.items).toHaveLength(1);
    expect(
      aliceNode.store
        .getState()
        .conversazioni.perContatto[bob.tacitusId].messaggi.map(m => m.testo),
    ).toEqual(['Primo offline']);
    expect(
      aliceNode.store.getState().conversazioni.perContatto[bob.tacitusId].bozza,
    ).toBe('');
    expect(aliceNode.store.getState().feedback.errore).toBeUndefined();
    expect(aliceRelay.inviaMessaggio).not.toHaveBeenCalled();

    // When: handshake separato tramite sessioniSicureListeners tra dev_a1 e (dev_b1, dev_b2)
    memorizzaIdentitaLocale(aliceDev);
    vi.mocked(aliceRelay.inviaMessaggio).mockReturnValue('req-outbox-flush');
    aliceNode.store.dispatch(relayConnesso());
    memorizzaIdentitaLocale(bobDev1);
    bobNode1.store.dispatch(relayConnesso());
    bobNode1.store.dispatch(
      contattoAssociato({
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
        online: true,
        peerFeatures: ['offline_delivery'],
        devices: ['dev_a1'],
      }),
    );
    bobNode1.store.dispatch(codaDrenata());

    memorizzaIdentitaLocale(bobDev2);
    bobNode2.store.dispatch(relayConnesso());
    bobNode2.store.dispatch(
      contattoAssociato({
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
        online: true,
        peerFeatures: ['offline_delivery'],
        devices: ['dev_a1'],
      }),
    );
    bobNode2.store.dispatch(codaDrenata());

    memorizzaIdentitaLocale(aliceDev);
    aliceNode.store.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
        peerFeatures: ['offline_delivery'],
        devices: ['dev_b1', 'dev_b2'],
      }),
    );
    aliceNode.store.dispatch(codaDrenata());
    await flushAsync();

    const nodes = [
      { id: aliceDev, store: aliceNode.store, mock: aliceRelay.inviaHandshake },
      { id: bobDev1, store: bobNode1.store, mock: bobRelay1.inviaHandshake },
      { id: bobDev2, store: bobNode2.store, mock: bobRelay2.inviaHandshake },
    ];
    for (let round = 0; round < 30; round += 1) {
      let progressed = false;
      for (const sender of nodes) {
        const calls = vi.mocked(sender.mock).mock.calls.splice(0);
        for (const [toId, body, toDeviceId] of calls) {
          progressed = true;
          const targets = nodes.filter(
            n =>
              n.id.tacitusId === toId &&
              (toDeviceId === undefined || n.id.deviceId === toDeviceId),
          );
          for (const target of targets) {
            memorizzaIdentitaLocale(target.id);
            target.store.dispatch(
              handshakeRicevuto({
                tacitusId: sender.id.tacitusId,
                fromDeviceId: sender.id.deviceId,
                body,
              }),
            );
            await flushAsync();
          }
        }
      }
      if (!progressed) {
        if (
          aliceNode.sessioni.dispositiviPronti(bob.tacitusId).length === 2 &&
          bobNode1.sessioni.pronta(alice.tacitusId) &&
          bobNode2.sessioni.pronta(alice.tacitusId) &&
          vi.mocked(aliceRelay.inviaMessaggio).mock.calls.length > 0
        ) {
          break;
        }
        await new Promise(resolveDelay => setTimeout(resolveDelay, 10));
      }
    }

    // Then la prima sessione pronta invia subito e la coda attende la conferma
    expect(aliceNode.store.getState().outbox.items).toHaveLength(1);
    aliceNode.store.dispatch(messaggioConfermatoRelay('req-outbox-flush'));
    expect(aliceNode.store.getState().outbox.items).toEqual([]);
    const flushedCalls = vi.mocked(aliceRelay.inviaMessaggio).mock.calls;
    expect(flushedCalls.length).toBeGreaterThanOrEqual(1);
    const firstFlushedCall = flushedCalls.find(
      c => c[2] === 'dev_b1' || c[2] === 'dev_b2',
    )!;
    const firstTargetDevice = firstFlushedCall[2] as 'dev_b1' | 'dev_b2';
    const cipherForFirstDev = firstFlushedCall[1];
    const firstBobDev = firstTargetDevice === 'dev_b1' ? bobDev1 : bobDev2;
    const firstBobNode = firstTargetDevice === 'dev_b1' ? bobNode1 : bobNode2;

    // When: entrambi i dispositivi dev_b1 e dev_b2 sono pronti e Alice invia un nuovo messaggio
    vi.mocked(aliceRelay.inviaMessaggio).mockClear();
    expect(aliceNode.sessioni.dispositiviPronti(bob.tacitusId).sort()).toEqual([
      'dev_b1',
      'dev_b2',
    ]);
    memorizzaIdentitaLocale(aliceDev);
    aliceNode.store.dispatch(
      bozzaAggiornata({ tacitusId: bob.tacitusId, bozza: 'Fanout doppio' }),
    );
    aliceNode.store.dispatch(invioMessaggioRichiesto(bob.tacitusId));
    const fanoutTargets = vi
      .mocked(aliceRelay.inviaMessaggio)
      .mock.calls.map(c => c[2]);
    expect(fanoutTargets.sort()).toEqual(['dev_b1', 'dev_b2']);

    // And: una seconda consegna duplicata con lo stesso message.id non duplica la bolla sul dispositivo destinatario
    const msgSecondCopy = aliceNode.sessioni.cifra(
      bob.tacitusId,
      'Secondo doppio',
      5000,
      'dedupFixedMsgId123456A',
      firstTargetDevice,
    );
    memorizzaIdentitaLocale(firstBobDev);
    firstBobNode.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: alice.tacitusId,
        fromDeviceId: 'dev_a1',
        body: cipherForFirstDev,
      }),
    );
    firstBobNode.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: alice.tacitusId,
        fromDeviceId: 'dev_a1',
        body: msgSecondCopy,
      }),
    );
    firstBobNode.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: alice.tacitusId,
        fromDeviceId: 'dev_a1',
        body: msgSecondCopy,
      }),
    );
    await flushAsync();

    const receivedTexts = firstBobNode.store
      .getState()
      .conversazioni.perContatto[alice.tacitusId].messaggi.map(m => m.testo);
    expect(receivedTexts).toEqual(['Primo offline', 'Secondo doppio']);

    aliceNode.sessioni.eliminaTutte();
    bobNode1.sessioni.eliminaTutte();
    bobNode2.sessioni.eliminaTutte();
  });

  it('verifica la ricevuta di riconnessione usando nicknamePeer immutabile anche dopo cambio nickname del contatto', async () => {
    // Given: Bob ha cambiato display nickname da 'bob_orig' a 'bob_display'
    const aliceOrig = await createIdentity('alice_orig');
    const bobOrig = await createIdentity('bob_orig');
    const bobDisplay = {
      ...bobOrig,
      nickname: 'bob_display',
      identityNickname: 'bob_orig',
    };
    const aliceRelay = createMockRelay();
    const bobRelay = createMockRelay();
    const aliceSessioni = createSessioniSicure((toId, body) =>
      aliceRelay.inviaHandshake(toId, body),
    );
    const bobSessioni = createSessioniSicure((toId, body) =>
      bobRelay.inviaHandshake(toId, body),
    );
    aliceSessioni.avvia(aliceOrig, bobOrig.tacitusId, { forza: true });
    const offerBody = vi.mocked(aliceRelay.inviaHandshake).mock.calls[0][1];
    await bobSessioni.ricevi(bobDisplay, aliceOrig.tacitusId, offerBody);
    const answerBody = vi.mocked(bobRelay.inviaHandshake).mock.calls[0][1];
    await aliceSessioni.ricevi(aliceOrig, bobOrig.tacitusId, answerBody);
    const confirmBody = vi.mocked(aliceRelay.inviaHandshake).mock.calls[1][1];
    await bobSessioni.ricevi(bobDisplay, aliceOrig.tacitusId, confirmBody);
    expect(aliceSessioni.pronta(bobOrig.tacitusId)).toBe(true);
    expect(bobSessioni.pronta(aliceOrig.tacitusId)).toBe(true);
    expect(aliceSessioni.nicknamePeer?.(bobOrig.tacitusId)).toBe('bob_orig');

    // When: Alice ha il contatto con nickname visualizzato 'bob_display' e riceve la ricevuta firmata da Bob
    memorizzaIdentitaLocale(aliceOrig);
    const middleware = createListenerMiddleware();
    registerMessaggiListeners(
      middleware.startListening as StartListening,
      aliceSessioni,
      () => aliceRelay,
    );
    const store = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
        sessioniSicure: sessioniSicureReducer,
      },
      middleware: getDefault => getDefault().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceOrig.nickname,
        tacitusId: aliceOrig.tacitusId,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: bobOrig.tacitusId,
        nickname: 'bob_display',
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );

    const receiptSig = toBase64Url(
      await sign(
        bobDisplay,
        reconnectReceiptPayload(aliceOrig.tacitusId, bobOrig.tacitusId),
      ),
    );
    const cipherReceipt = bobSessioni.cifraContenuto(
      aliceOrig.tacitusId,
      JSON.stringify({ type: 'reconnect.receipt', signature: receiptSig }),
      10_000,
    );
    store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bobOrig.tacitusId,
        body: cipherReceipt,
      }),
    );
    await flushAsync();

    // Then: la ricevuta viene verificata e salvata con signer.nickname === 'bob_orig' senza toccare 'bob_display'
    const storedContact =
      store.getState().relazioni.contatti[bobOrig.tacitusId];
    expect(storedContact.nickname).toBe('bob_display');
    expect(storedContact.ricevutaRiconnessione).toEqual({
      nickname: 'bob_orig',
      publicKey: toBase64Url(bobOrig.publicKey),
      signature: receiptSig,
    });
    expect(store.getState().feedback.errore).toBeUndefined();

    aliceSessioni.eliminaTutte();
    bobSessioni.eliminaTutte();
  });

  it('drena outbox su contattoAssociato offline per contatti offline_delivery pronti e ri-accoda su eccezione live', async () => {
    // Given
    const aliceDev = { ...alice, deviceId: 'dev_a1', label: 'A1' };
    memorizzaIdentitaLocale(aliceDev);
    const relay = createMockRelay();
    vi.mocked(relay.inviaMessaggio).mockReturnValue('req-offline-flush');
    const sessioni = createMockSessioni({
      pronta: vi.fn(() => true),
      dispositiviPronti: vi.fn(() => ['dev_b1']),
      cifra: vi.fn(() => 'cipher-1to1'),
      cifraContenuto: vi.fn(() => 'cipher-contact'),
    });
    const middleware = createListenerMiddleware();
    registerMessaggiListeners(
      middleware.startListening as StartListening,
      sessioni,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
        sessioniSicure: sessioniSicureReducer,
      },
      middleware: getDefault => getDefault().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceDev.nickname,
        tacitusId: aliceDev.tacitusId,
      }),
    );
    store.dispatch(relayConnesso());
    store.dispatch(
      outboxAccodata({
        id: 'msg-offline-cap-1',
        kind: 'contatto.messaggio',
        contattoId: bob.tacitusId,
        testo: 'ciao bob offline',
        creatoIl: 1_000,
      }),
    );

    // When: contattoAssociato arriva con online=false e peerFeatures offline_delivery
    store.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: false,
        peerFeatures: ['offline_delivery'],
        devices: ['dev_b1'],
      }),
    );
    await flushAsync();

    // Then la conferma libera la coda anche se il contatto è offline
    expect(relay.inviaMessaggio).toHaveBeenCalledTimes(1);
    expect(store.getState().outbox.items).toHaveLength(1);
    store.dispatch(messaggioConfermatoRelay('req-offline-flush'));
    expect(store.getState().outbox.items).toEqual([]);

    // When: invio dal vivo fallisce (es. throws durante inviaMessaggio) per messaggio e contatto condiviso
    vi.mocked(relay.inviaMessaggio).mockImplementation(() => {
      throw new Error('socket chiuso');
    });
    store.dispatch(
      bozzaAggiornata({ tacitusId: bob.tacitusId, bozza: 'salva in outbox' }),
    );
    store.dispatch(invioMessaggioRichiesto(bob.tacitusId));
    store.dispatch(
      invioContattoCondivisoRichiesto({
        tacitusId: bob.tacitusId,
        contatto: { tacitusId: alice.tacitusId, nickname: alice.nickname },
      }),
    );

    // Then: entrambi vengono accodati in outbox invece di restare messaggi non inviati
    expect(store.getState().outbox.items).toHaveLength(2);
  });

  it('mantiene il messaggio 1:1 su fallimento parziale multi-device, include target offline pronti e deduplica notifiche', async () => {
    // Given: contatto offline_delivery con dev_b1 online e dev_b2 pronto ma offline
    const aliceDev = { ...alice, deviceId: 'dev_a1', label: 'A1' };
    memorizzaIdentitaLocale(aliceDev);
    const relay = createMockRelay();
    let reqCounter = 0;
    vi.mocked(relay.inviaMessaggio).mockImplementation(() => {
      reqCounter += 1;
      return `req-fanout-${reqCounter}`;
    });
    const sessioni = createMockSessioni({
      pronta: vi.fn(() => true),
      dispositiviPronti: vi.fn(() => ['dev_b1', 'dev_b2']),
      cifra: vi.fn(() => 'cipher-fanout'),
      decifra: vi.fn(() => ({
        message_id: 'dup-msg-1',
        created_at: 2_000,
        text: 'messaggio duplicato',
      })),
    });
    const notifications: string[] = [];
    const middleware = createListenerMiddleware();
    registerMessaggiListeners(
      middleware.startListening as StartListening,
      sessioni,
      () => relay,
    );
    middleware.startListening({
      actionCreator: notificaMessaggioRichiesta,
      effect: ({ payload }) => {
        notifications.push(payload);
      },
    });
    const store = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
        sessioniSicure: sessioniSicureReducer,
      },
      middleware: getDefault => getDefault().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceDev.nickname,
        tacitusId: aliceDev.tacitusId,
      }),
    );
    store.dispatch(relayConnesso());
    store.dispatch(codaDrenata());
    store.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: true,
        peerFeatures: ['offline_delivery'],
        devices: ['dev_b1'],
      }),
    );

    // When: invia un messaggio -> fanout raggiunge sia dev_b1 (online) che dev_b2 (pronto offline)
    store.dispatch(
      bozzaAggiornata({ tacitusId: bob.tacitusId, bozza: 'multi target' }),
    );
    store.dispatch(invioMessaggioRichiesto(bob.tacitusId));
    expect(relay.inviaMessaggio).toHaveBeenCalledTimes(2);
    expect(vi.mocked(relay.inviaMessaggio).mock.calls.map(c => c[2])).toEqual([
      'dev_b1',
      'dev_b2',
    ]);

    // When: un dispositivo conferma e l'altro fallisce (fallimento parziale)
    store.dispatch(messaggioConfermatoRelay('req-fanout-1'));
    store.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'req-fanout-2',
        codice: 'contact_offline',
      }),
    );

    // Then: il messaggio NON viene annullato
    expect(
      store
        .getState()
        .conversazioni.perContatto[bob.tacitusId].messaggi.map(m => m.testo),
    ).toEqual(['multi target']);

    // When: in un secondo invio falliscono TUTTI i dispositivi
    store.dispatch(
      bozzaAggiornata({ tacitusId: bob.tacitusId, bozza: 'fallisce tutto' }),
    );
    store.dispatch(invioMessaggioRichiesto(bob.tacitusId));
    store.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'req-fanout-3',
        codice: 'contact_offline',
      }),
    );
    expect(
      store
        .getState()
        .conversazioni.perContatto[bob.tacitusId].messaggi.map(m => m.testo),
    ).toContain('fallisce tutto');
    store.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'req-fanout-4',
        codice: 'contact_offline',
      }),
    );

    // Then: il secondo messaggio viene rimosso solo quando tutti i target hanno fallito
    expect(
      store
        .getState()
        .conversazioni.perContatto[bob.tacitusId].messaggi.map(m => m.testo),
    ).toEqual(['multi target']);

    // When: lo stesso message_id arriva due volte da dispositivi diversi
    store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        fromDeviceId: 'dev_b1',
        body: 'cipher-dup-1',
      }),
    );
    store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: bob.tacitusId,
        fromDeviceId: 'dev_b2',
        body: 'cipher-dup-2',
      }),
    );
    await flushAsync();

    // Then: viene notificato una sola volta
    expect(notifications).toEqual([bob.tacitusId]);
  });

  it('annulla il messaggio ottimistico e ripristina la bozza se !canSend e state.outbox è assente', () => {
    // Given: store privo di outbox con sessione non pronta (canSend = false)
    const middleware = createListenerMiddleware();
    const sessioni = createMockSessioni({ pronta: vi.fn(() => false) });
    const relay = createMockRelay();
    registerMessaggiListeners(
      middleware.startListening as StartListening,
      sessioni,
      () => relay,
    );
    const store = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
        sessioniSicure: sessioniSicureReducer,
      },
      middleware: getDefault => getDefault().prepend(middleware.middleware),
    });
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: false,
      }),
    );
    store.dispatch(
      bozzaAggiornata({
        tacitusId: ALICE_ID,
        bozza: 'messaggio non inviabile',
      }),
    );

    // When: richiede invio senza possibilità di consegna né outbox disponibile
    store.dispatch(invioMessaggioRichiesto(ALICE_ID));

    // Then: il messaggio ottimistico viene annullato e la bozza ripristinata senza toast spurio
    expect(
      store.getState().conversazioni.perContatto[ALICE_ID].messaggi,
    ).toEqual([]);
    expect(store.getState().conversazioni.perContatto[ALICE_ID].bozza).toBe(
      'messaggio non inviabile',
    );
    expect(store.getState().feedback.errore).toBeUndefined();
    expect(relay.inviaMessaggio).not.toHaveBeenCalled();
  });

  it('invia e riceve chat.voice E2EE su Double Ratchet, notifica, fa rollback su errore relay e drena contatto.vocale da outbox', async () => {
    // Given: sessioni Double Ratchet reali tra Alice e Bob
    const vocale = {
      blobId: 'voice_dm_blob_0123456789abcdef',
      key: 'A'.repeat(43),
      iv: 'B'.repeat(16),
      sha256: 'C'.repeat(43),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 4_200,
      sizeBytes: 8_192,
      waveform: [10, 45, 90, 60, 20],
    };
    const { alicePeer, bobPeer } = await establishPair();
    let reqSeq = 0;
    vi.mocked(alicePeer.relay.inviaMessaggio).mockImplementation(() => {
      reqSeq += 1;
      return `voice-req-${reqSeq}`;
    });

    // When: Alice invia un messaggio vocale mentre Bob è online (preservando eventuale bozza in corso)
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      bozzaAggiornata({ tacitusId: bob.tacitusId, bozza: 'bozza intatta' }),
    );
    alicePeer.store.dispatch(
      messaggioVocaleRichiesto({ tacitusId: bob.tacitusId, vocale }),
    );
    await flushAsync();

    // Then: Alice vede il messaggio ottimistico con vocale e invia il frame cifrato chat.voice
    const aliceMsgs =
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggi;
    expect(aliceMsgs).toHaveLength(1);
    expect(aliceMsgs[0]).toMatchObject({
      direzione: 'inviato',
      testo: '',
      vocale,
    });
    expect(
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId].bozza,
    ).toBe('bozza intatta');
    expect(alicePeer.relay.inviaMessaggio).toHaveBeenCalledTimes(1);

    // When: Bob riceve il frame cifrato chat.voice
    const [, firstVoiceCipher] = vi.mocked(alicePeer.relay.inviaMessaggio).mock
      .calls[0];
    memorizzaIdentitaLocale(bob);
    bobPeer.store.dispatch(
      messaggioCifratoRicevuto({
        tacitusId: alice.tacitusId,
        body: firstVoiceCipher,
      }),
    );
    await flushAsync();

    // Then: Bob decodifica il messaggio vocale e attiva la notifica
    const bobMsgs =
      bobPeer.store.getState().conversazioni.perContatto[alice.tacitusId]
        .messaggi;
    expect(bobMsgs).toHaveLength(1);
    expect(bobMsgs[0]).toMatchObject({
      id: aliceMsgs[0].id,
      direzione: 'ricevuto',
      testo: '',
      vocale,
    });
    expect(bobPeer.notifications).toEqual([alice.tacitusId]);

    // When: il relay rifiuta un secondo invio vocale -> rollback ottimistico
    memorizzaIdentitaLocale(alice);
    alicePeer.store.dispatch(
      messaggioVocaleRichiesto({ tacitusId: bob.tacitusId, vocale }),
    );
    expect(
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggi,
    ).toHaveLength(2);
    alicePeer.store.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'voice-req-2',
        codice: 'contact_offline',
      }),
    );
    // Then: il secondo vocale viene rimosso al rifiuto del relay
    expect(
      alicePeer.store.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggi,
    ).toHaveLength(1);

    alicePeer.sessioni.eliminaTutte();
    bobPeer.sessioni.eliminaTutte();

    // Given: store con outbox abilitato e Bob temporaneamente offline
    const outboxRelay = createMockRelay();
    vi.mocked(outboxRelay.inviaMessaggio).mockReturnValue('voice-ack');
    const outboxSessioni = createMockSessioni({
      pronta: vi.fn(() => true),
      cifraContenuto: vi.fn(() => 'cipher-voice-outbox'),
    });
    const outboxMw = createListenerMiddleware();
    registerMessaggiListeners(
      outboxMw.startListening as StartListening,
      outboxSessioni,
      () => outboxRelay,
    );
    const outboxStore = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
        sessioniSicure: sessioniSicureReducer,
      },
      middleware: getDefault => getDefault().prepend(outboxMw.middleware),
    });
    memorizzaIdentitaLocale(alice);
    outboxStore.dispatch(
      identitaLocaleDisponibile({
        nickname: alice.nickname,
        tacitusId: alice.tacitusId,
      }),
    );
    outboxStore.dispatch(relayConnesso());
    outboxStore.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: false,
      }),
    );

    // When: Alice invia un vocale mentre Bob è offline -> accodato in outbox contatto.vocale
    outboxStore.dispatch(
      messaggioVocaleRichiesto({ tacitusId: bob.tacitusId, vocale }),
    );
    expect(outboxStore.getState().outbox.items).toEqual([
      expect.objectContaining({
        kind: 'contatto.vocale',
        contattoId: bob.tacitusId,
        vocale,
      }),
    ]);
    expect(outboxRelay.inviaMessaggio).not.toHaveBeenCalled();

    // When: Bob torna online -> outbox contatto.vocale viene drenata e cifrata come chat.voice
    outboxStore.dispatch(
      presenzaContattoCambiata({ tacitusId: bob.tacitusId, online: true }),
    );
    await flushAsync();

    // Then
    expect(outboxStore.getState().outbox.items).toHaveLength(1);
    outboxStore.dispatch(messaggioConfermatoRelay('voice-ack'));
    expect(outboxStore.getState().outbox.items).toEqual([]);
    expect(outboxSessioni.cifraContenuto).toHaveBeenCalledTimes(1);
    expect(outboxRelay.inviaMessaggio).toHaveBeenCalledWith(
      bob.tacitusId,
      'cipher-voice-outbox',
    );
  });

  it('salva previousPinned in outbox contatto.pin, sopravvive a snapshotCodec e ripristina lo stato pre-ottimistico su rifiuto relay dopo il drain', async () => {
    // Given: store con outbox, Bob temporaneamente offline e due messaggi (m-unpinned non fissato, m-pinned già fissato da Bob)
    const outboxRelay = createMockRelay();
    const outboxSessioni = createMockSessioni({
      pronta: vi.fn(() => true),
      cifraContenuto: vi.fn(() => 'cipher-pin-outbox'),
    });
    const outboxMw = createListenerMiddleware();
    registerMessaggiListeners(
      outboxMw.startListening as StartListening,
      outboxSessioni,
      () => outboxRelay,
    );
    const outboxStore = configureStore({
      reducer: {
        connessioneRelay: connessioneRelayReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        presenzeContatti: presenzeContattiReducer,
        relazioni: relazioniReducer,
        sessioniSicure: sessioniSicureReducer,
      },
      middleware: getDefault => getDefault().prepend(outboxMw.middleware),
    });
    memorizzaIdentitaLocale(alice);
    outboxStore.dispatch(
      identitaLocaleDisponibile({
        nickname: alice.nickname,
        tacitusId: alice.tacitusId,
      }),
    );
    outboxStore.dispatch(relayConnesso());
    outboxStore.dispatch(
      contattoAssociato({
        tacitusId: bob.tacitusId,
        nickname: bob.nickname,
        online: false,
      }),
    );
    outboxStore.dispatch(
      messaggioRicevuto({
        tacitusId: bob.tacitusId,
        messaggio: {
          id: 'm-unpinned',
          direzione: 'ricevuto',
          testo: 'Non fissato prima',
          creatoIl: 1_000,
        },
      }),
    );
    outboxStore.dispatch(
      messaggioRicevuto({
        tacitusId: bob.tacitusId,
        messaggio: {
          id: 'm-pinned',
          direzione: 'ricevuto',
          testo: 'Fissato da Bob prima',
          creatoIl: 1_001,
        },
      }),
    );
    outboxStore.dispatch(
      messaggioFissatoApplicato({
        tacitusId: bob.tacitusId,
        targetMessageId: 'm-pinned',
        fissato: true,
        fissatoIl: 1_234,
        fissatoDa: bob.tacitusId,
      }),
    );

    // When: mentre Bob è offline, Alice fissa m-unpinned e rimuove dai fissati m-pinned
    outboxStore.dispatch(
      messaggioFissatoRichiesto({
        tacitusId: bob.tacitusId,
        targetMessageId: 'm-unpinned',
        fissato: true,
      }),
    );
    outboxStore.dispatch(
      messaggioFissatoRichiesto({
        tacitusId: bob.tacitusId,
        targetMessageId: 'm-pinned',
        fissato: false,
      }),
    );

    // Then: gli elementi outbox catturano lo stato pre-ottimistico e sopravvivono al codec di persistenza
    const queuedItems = outboxStore.getState().outbox.items;
    expect(queuedItems).toEqual([
      expect.objectContaining({
        kind: 'contatto.pin',
        messageId: 'm-unpinned',
        pinned: true,
        previousPinned: null,
      }),
      expect.objectContaining({
        kind: 'contatto.pin',
        messageId: 'm-pinned',
        pinned: false,
        previousPinned: { fissatoIl: 1_234, fissatoDa: bob.tacitusId },
      }),
    ]);

    const parsedSnapshot = parsePersistedState({
      conversazioni: { perContatto: {} },
      relazioni: { blocchi: {}, intenti: {}, contatti: {}, relazioni: {} },
      outbox: queuedItems,
    });
    expect(parsedSnapshot.outbox).toEqual(queuedItems);
    expect(() =>
      parsePersistedState({
        conversazioni: { perContatto: {} },
        relazioni: { blocchi: {}, intenti: {}, contatti: {}, relazioni: {} },
        outbox: [
          {
            ...queuedItems[1],
            previousPinned: { fissatoIl: -1, fissatoDa: bob.tacitusId },
          },
        ],
      }),
    ).toThrow();

    // When: Bob torna online -> outbox drena entrambi i pin, ma il relay li rifiuta entrambi
    vi.mocked(outboxRelay.inviaMessaggio)
      .mockReturnValueOnce('req-drain-pin-1')
      .mockReturnValueOnce('req-drain-pin-2');
    outboxStore.dispatch(
      presenzaContattoCambiata({ tacitusId: bob.tacitusId, online: true }),
    );
    await flushAsync();
    expect(outboxStore.getState().outbox.items).toEqual([]);

    outboxStore.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'req-drain-pin-1',
        codice: 'contact_offline',
      }),
    );
    outboxStore.dispatch(
      erroreMessaggioRelayRicevuto({
        richiesta: 'req-drain-pin-2',
        codice: 'contact_offline',
      }),
    );

    // Then: rollback rimuove m-unpinned e ripristina m-pinned con timestamp e autore originali di Bob
    expect(
      outboxStore.getState().conversazioni.perContatto[bob.tacitusId]
        .messaggiFissati,
    ).toEqual([
      {
        messageId: 'm-pinned',
        fissatoIl: 1_234,
        fissatoDa: bob.tacitusId,
      },
    ]);
  });
});

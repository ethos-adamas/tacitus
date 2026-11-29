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
import {
  IdentityDocument,
  initSync,
  reconnectReceiptPayload,
  verifyReconnectReceipt,
} from '../../../generated/tacitus_protocol';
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
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { riceviAlbum } from '../../album/trasferimentiAlbum';
import { registerMessaggiListeners } from '../messaggiListeners';
import {
  bozzaAggiornata,
  conversazioniReducer,
} from '../../store/conversazioniSlice';
import {
  contattoAssociato,
  invioMessaggioRichiesto,
  messaggioCifratoRicevuto,
  notificaMessaggioRichiesta,
  sessioneSicuraStabilita,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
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
  elimina: vi.fn(),
  eliminaTutte: vi.fn(),
  pronta: vi.fn(() => true),
  ricevi: vi.fn(),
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
    );
    expect(relay.inviaMessaggio).toHaveBeenCalledWith(ALICE_ID, 'ciphertext');
    expect(store.getState().conversazioni.perContatto[ALICE_ID].bozza).toBe('');
    expect(
      store.getState().conversazioni.perContatto[ALICE_ID].messaggi,
    ).toHaveLength(1);
  });
});

const loadWasmBytes = (): Uint8Array => {
  const proc = (
    globalThis as {
      process?: {
        cwd: () => string;
        getBuiltinModule: (id: string) => {
          existsSync: (path: string) => boolean;
          readFileSync: (path: string) => Uint8Array;
        };
      };
    }
  ).process;
  if (!proc) throw new Error('Node process unavailable in test.');
  const fs = proc.getBuiltinModule('node:fs');
  const localPath = `${proc.cwd()}/src/generated/tacitus_protocol_bg.wasm`;
  const wasmPath = fs.existsSync(localPath)
    ? localPath
    : `${proc.cwd()}/frontend/src/generated/tacitus_protocol_bg.wasm`;
  return fs.readFileSync(wasmPath);
};

describe('ricevuta di riconnessione crittografica', () => {
  let ownIdentity: LocalIdentity;
  let aliceIdentity: LocalIdentity;
  let malloryIdentity: LocalIdentity;

  beforeAll(async () => {
    initSync({ module: loadWasmBytes() });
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
    await flushAsync();

    // Then
    expect(sessioni.cifraContenuto).toHaveBeenCalledTimes(1);
    expect(relay.inviaMessaggio).toHaveBeenCalledTimes(1);
    const [, sealedBody] = vi.mocked(relay.inviaMessaggio).mock.calls[0];
    expect(sealedBody.startsWith('sealed:')).toBe(true);
    const frame = JSON.parse(sealedBody.slice('sealed:'.length));
    expect(frame.type).toBe('reconnect.receipt');
    const ownDoc = new IdentityDocument(
      ownIdentity.nickname,
      ownIdentity.publicKey,
    );
    try {
      expect(() =>
        verifyReconnectReceipt(
          aliceIdentity.tacitusId,
          ownDoc,
          fromBase64Url(frame.signature),
        ),
      ).not.toThrow();
    } finally {
      ownDoc.free();
    }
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
    await flushAsync();

    // Then
    expect(riceviAlbum).toHaveBeenCalledWith(
      aliceIdentity.tacitusId,
      offerContent,
    );
  });
});

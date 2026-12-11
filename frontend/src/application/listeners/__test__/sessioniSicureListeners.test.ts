import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import type { LocalIdentity } from '../../../infrastructure/identity/identityProvider';
import type { GestoreSessioniSicure } from '../../../infrastructure/secure-session/sessioniSicure';
import { connessioneRelayReducer } from '../../store/connessioneRelaySlice';
import {
  codaDrenata,
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  handshakeRicevuto,
  presenzaContattoCambiata,
  relazioneDisattivata,
  relayConnesso,
  relayDisconnesso,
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
import { registerSessioniSicureListeners } from '../sessioniSicureListeners';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const CAROL_ID = parseTacitusId('4H4EY-7Q286-1QK7F-R48V1-R05ZKD');

const aliceIdentity: LocalIdentity = {
  provider: 'browser',
  nickname: 'alice',
  publicKey: new Uint8Array(32).fill(1),
  privateKey: {} as CryptoKey,
  storageKey: {} as CryptoKey,
  tacitusId: ALICE_ID,
  deviceId: 'dev_a1',
};

const flushAsync = () => new Promise(resolve => setTimeout(resolve));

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
  pronta: vi.fn(() => false),
  ricevi: vi.fn(async () => ({ pronta: true })),
  ripristinaStati: vi.fn(() => []),
  ...overrides,
});

const setupStore = (sessioni: GestoreSessioniSicure) => {
  memorizzaIdentitaLocale(aliceIdentity);
  const middleware = createListenerMiddleware();
  registerSessioniSicureListeners(
    middleware.startListening as StartListening,
    sessioni,
  );
  const store = configureStore({
    reducer: {
      connessioneRelay: connessioneRelayReducer,
      feedback: feedbackReducer,
      identitaLocale: identitaLocaleReducer,
      presenzeContatti: presenzeContattiReducer,
      relazioni: relazioniReducer,
      sessioniSicure: sessioniSicureReducer,
    },
    middleware: getDefault => getDefault().prepend(middleware.middleware),
  });
  store.dispatch(
    identitaLocaleDisponibile({
      nickname: aliceIdentity.nickname,
      tacitusId: aliceIdentity.tacitusId,
    }),
  );
  return store;
};

describe('sessioniSicureListeners', () => {
  afterEach(() => {
    rimuoviIdentitaLocale();
    vi.restoreAllMocks();
  });

  it('bufferizza handshake durante pre-drain, li elabora su codaDrenata e avvia la negoziazione dopo il drenaggio', async () => {
    // Given
    const sessioni = createMockSessioni();
    const store = setupStore(sessioni);
    store.dispatch(relayConnesso());
    store.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'bob',
        online: true,
        devices: ['dev_b1', 'dev_b2'],
      }),
    );

    // When: arriva un handshake prima di codaDrenata (fase pre-drain)
    store.dispatch(
      handshakeRicevuto({
        tacitusId: BOB_ID,
        fromDeviceId: 'dev_b1',
        body: 'hs-buffered',
      }),
    );
    await flushAsync();

    // Then: non ancora processato né avviato prima di codaDrenata
    expect(sessioni.ricevi).not.toHaveBeenCalled();
    expect(sessioni.avvia).not.toHaveBeenCalled();

    // When: scatta codaDrenata
    store.dispatch(codaDrenata());
    await vi.waitFor(() => {
      expect(sessioni.ricevi).toHaveBeenCalledWith(
        aliceIdentity,
        BOB_ID,
        'hs-buffered',
        'dev_b1',
      );
      expect(sessioni.avvia).toHaveBeenCalledTimes(2);
    });
    expect(store.getState().sessioniSicure[BOB_ID]).toBe('pronta');
  });

  it('preserva sessioni pronte offline_delivery su offline/disconnessione e azzera quelle non persistenti', () => {
    // Given: BOB_ID supporta offline_delivery ed è pronto; CAROL_ID non supporta offline_delivery
    const sessioni = createMockSessioni({
      pronta: vi.fn(id => id === BOB_ID || id === CAROL_ID),
      esportaStati: vi.fn(() => ({
        [BOB_ID]: 's-bob',
        [CAROL_ID]: 's-carol',
      })),
    });
    const store = setupStore(sessioni);
    store.dispatch(relayConnesso());
    store.dispatch(codaDrenata());
    store.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'bob',
        online: true,
        peerFeatures: ['offline_delivery'],
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: CAROL_ID,
        nickname: 'carol',
        online: true,
      }),
    );

    // When: entrambi vanno offline
    store.dispatch(
      presenzaContattoCambiata({ tacitusId: BOB_ID, online: false }),
    );
    store.dispatch(
      presenzaContattoCambiata({ tacitusId: CAROL_ID, online: false }),
    );

    // Then: BOB viene mantenuto, CAROL viene eliminato
    expect(sessioni.elimina).not.toHaveBeenCalledWith(BOB_ID);
    expect(sessioni.elimina).toHaveBeenCalledWith(CAROL_ID);

    // When: relayDisconnesso
    store.dispatch(relayDisconnesso());
    expect(sessioni.elimina).not.toHaveBeenCalledWith(BOB_ID);
  });

  it('scarta handshake pendenti su rimozione/blocco/disattivazione ed espone errore chiaro su ricevi fallito', async () => {
    // Given
    const sessioni = createMockSessioni({
      ricevi: vi.fn(async () => {
        throw new Error('firma corrotta');
      }),
    });
    const store = setupStore(sessioni);
    store.dispatch(relayConnesso());
    store.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'bob',
        online: true,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: CAROL_ID,
        nickname: 'carol',
        online: true,
      }),
    );
    store.dispatch(
      handshakeRicevuto({ tacitusId: CAROL_ID, body: 'hs-dropped' }),
    );

    // When: carol viene rimosso prima di codaDrenata, poi arriva codaDrenata e bob riceve un handshake corrotto
    store.dispatch(contattoRimosso(CAROL_ID));
    expect(sessioni.elimina).toHaveBeenCalledWith(CAROL_ID);
    store.dispatch(relazioneDisattivata(CAROL_ID));
    store.dispatch(contattoBloccato(CAROL_ID));

    store.dispatch(codaDrenata());
    store.dispatch(handshakeRicevuto({ tacitusId: BOB_ID, body: 'hs-bad' }));
    await vi.waitFor(() => {
      expect(sessioni.ricevi).toHaveBeenCalledTimes(1);
    });

    // Then: solo BOB è stato processato e l'errore esposto non contiene dettagli tecnici
    expect(sessioni.ricevi).toHaveBeenCalledWith(
      aliceIdentity,
      BOB_ID,
      'hs-bad',
      undefined,
    );
    expect(store.getState().feedback.errore).toBe(
      'Connessione protetta non riuscita.',
    );
  });

  it('recupera handshakeQueue dopo un errore transitorio in coda e continua a elaborare i handshake successivi', async () => {
    // Given: un contatto online con un handshake bufferizzato prima di codaDrenata;
    // durante il drenaggio `avvia` lancia un errore transitorio (es. disconnessione durante inviaHandshake)
    const avvia = vi.fn().mockImplementationOnce(() => {
      throw new Error('Relay non connesso');
    });
    const ricevi = vi
      .fn<GestoreSessioniSicure['ricevi']>()
      .mockResolvedValueOnce({ pronta: false })
      .mockResolvedValueOnce({ pronta: true });
    const sessioni = createMockSessioni({ avvia, ricevi });
    const store = setupStore(sessioni);
    store.dispatch(relayConnesso());
    store.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'bob',
        online: true,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: CAROL_ID,
        nickname: 'carol',
        online: true,
      }),
    );
    store.dispatch(handshakeRicevuto({ tacitusId: BOB_ID, body: 'hs-1' }));

    // When: codaDrenata esegue il buffer e incontra l'errore di avvia, poi arriva un secondo handshake
    store.dispatch(codaDrenata());
    await flushAsync();
    store.dispatch(handshakeRicevuto({ tacitusId: CAROL_ID, body: 'hs-2' }));

    // Then: la coda non resta avvelenata e il secondo handshake viene elaborato con successo
    await vi.waitFor(() => {
      expect(ricevi).toHaveBeenCalledWith(
        aliceIdentity,
        CAROL_ID,
        'hs-2',
        undefined,
      );
    });
    expect(store.getState().sessioniSicure[CAROL_ID]).toBe('pronta');
  });

  it('recupera handshakeQueue anche se il primo handshake in arrivo genera un rigetto inatteso', async () => {
    // Given: il primo handshake fallisce generando un errore anche nel gestore di fallback
    let failProntaOnce = false;
    const pronta = vi.fn(() => {
      if (failProntaOnce) {
        failProntaOnce = false;
        throw new Error('stato sessione corrotto');
      }
      return false;
    });
    const ricevi = vi
      .fn<GestoreSessioniSicure['ricevi']>()
      .mockRejectedValueOnce(new Error('errore transitorio'))
      .mockResolvedValueOnce({ pronta: true });
    const sessioni = createMockSessioni({ pronta, ricevi });
    const store = setupStore(sessioni);
    store.dispatch(relayConnesso());
    store.dispatch(codaDrenata());
    store.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'bob',
        online: true,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: CAROL_ID,
        nickname: 'carol',
        online: true,
      }),
    );

    // When: il primo handshake rigetta la promise in coda, poi arriva un secondo handshake
    failProntaOnce = true;
    store.dispatch(handshakeRicevuto({ tacitusId: BOB_ID, body: 'hs-fail' }));
    store.dispatch(handshakeRicevuto({ tacitusId: CAROL_ID, body: 'hs-ok' }));

    // Then: il secondo handshake viene comunque eseguito e porta la sessione a pronta
    await vi.waitFor(() => {
      expect(ricevi).toHaveBeenCalledWith(
        aliceIdentity,
        CAROL_ID,
        'hs-ok',
        undefined,
      );
    });
    expect(store.getState().sessioniSicure[CAROL_ID]).toBe('pronta');
  });

  it('usa elencaChiavi su relayDisconnesso senza serializzare le sessioni tramite esportaStati', () => {
    // Given
    const elencaChiavi = vi.fn(() => [
      `${BOB_ID}::dev_b1`,
      `${CAROL_ID}::legacy`,
    ]);
    const esportaStati = vi.fn(() => ({}));
    const sessioni = createMockSessioni({
      elencaChiavi,
      esportaStati,
      pronta: vi.fn(id => id === BOB_ID),
    });
    const store = setupStore(sessioni);
    store.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'bob',
        online: true,
        peerFeatures: ['offline_delivery'],
      }),
    );

    // When
    store.dispatch(relayDisconnesso());

    // Then: usa elencaChiavi e non invoca mai esportaStati
    expect(elencaChiavi).toHaveBeenCalledTimes(1);
    expect(esportaStati).not.toHaveBeenCalled();
    expect(sessioni.elimina).toHaveBeenCalledWith(CAROL_ID);
    expect(sessioni.elimina).not.toHaveBeenCalledWith(BOB_ID);
  });
});

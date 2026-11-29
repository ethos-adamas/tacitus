import { albumReducer } from '../../store/albumSlice';
import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  bozzaAggiornata,
  conversazioneSelezionata,
  conversazioniReducer,
} from '../../store/conversazioniSlice';
import {
  contattoAssociato,
  gruppoSelezionato,
  messaggioRicevuto,
  ricevutaRiconnessioneSalvata,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import {
  bozzaGruppoAggiornata,
  gruppiReducer,
  gruppoCreato,
} from '../../store/gruppiSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { relazioniReducer } from '../../store/relazioniSlice';
import { registerPersistenzaListeners } from '../persistenzaListeners';
import { enqueueStateSave } from '../../../infrastructure/persistence/localPersistence';

vi.mock('../../../infrastructure/identity/identitaLocaleCorrente', () => ({
  leggiIdentitaLocale: () => ({ provider: 'native' }),
}));

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  enqueueStateSave: vi.fn(() => Promise.resolve()),
}));

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('persistenza della Messaggistica', () => {
  it('salva l’azzeramento dei non letti senza lo stato UI transitorio', async () => {
    // Given
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        identitaLocale: identitaLocaleReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: ALICE_ID,
        messaggio: {
          id: 'message-one',
          direzione: 'ricevuto',
          testo: 'ciao',
          creatoIl: 1,
        },
      }),
    );
    vi.mocked(enqueueStateSave).mockClear();

    // When
    store.dispatch(conversazioneSelezionata(ALICE_ID));
    await Promise.resolve();

    // Then
    expect(enqueueStateSave).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        conversazioni: {
          perContatto: {
            [ALICE_ID]: expect.objectContaining({ nonLetti: 0 }),
          },
        },
      }),
    );
  });

  it('salva la bozza una sola volta dopo una pausa nella digitazione', async () => {
    // Given
    vi.useFakeTimers();
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        identitaLocale: identitaLocaleReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );
    vi.mocked(enqueueStateSave).mockClear();

    // When
    for (const bozza of ['c', 'ci', 'cia', 'ciao'])
      store.dispatch(bozzaAggiornata({ tacitusId: ALICE_ID, bozza }));
    await vi.advanceTimersByTimeAsync(100);

    // Then
    expect(enqueueStateSave).not.toHaveBeenCalled();

    // When
    await vi.advanceTimersByTimeAsync(1_000);

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(enqueueStateSave).mock.calls[0][1].conversazioni.perContatto[
        ALICE_ID
      ].bozza,
    ).toBe('ciao');
  });

  it('salva la ricevuta di riconnessione senza persistere peerFeatures', async () => {
    // Given
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        identitaLocale: identitaLocaleReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );
    vi.mocked(enqueueStateSave).mockClear();

    // When
    store.dispatch(
      ricevutaRiconnessioneSalvata({
        tacitusId: ALICE_ID,
        ricevuta: {
          nickname: 'alice',
          publicKey: 'pk-alice',
          signature: 'sig-alice',
        },
      }),
    );
    await Promise.resolve();

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    const saved = vi.mocked(enqueueStateSave).mock.calls[0][1];
    expect(saved.relazioni.contatti[ALICE_ID].ricevutaRiconnessione).toEqual({
      nickname: 'alice',
      publicKey: 'pk-alice',
      signature: 'sig-alice',
    });
    expect('peerFeatures' in saved.relazioni).toBe(false);
  });

  it('persiste gruppi.perGruppo con debounce sulla bozza e senza campi volatili', async () => {
    // Given
    vi.useFakeTimers();
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        identitaLocale: identitaLocaleReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Squadra',
        creatoreId: ALICE_ID,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'alice',
          creatorePublicKey: 'pk',
          epoca: 1,
          firma: 'sig',
        },
        membri: {
          [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(gruppoSelezionato(groupId));
    vi.mocked(enqueueStateSave).mockClear();

    // When
    store.dispatch(bozzaGruppoAggiornata({ groupId, bozza: 'ciao' }));
    await vi.advanceTimersByTimeAsync(100);
    expect(enqueueStateSave).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(600);

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    const saved = vi.mocked(enqueueStateSave).mock.calls[0][1];
    expect(saved.gruppi?.perGruppo[groupId].bozza).toBe('ciao');
    expect('idGruppoAttivo' in (saved.gruppi ?? {})).toBe(false);
    expect('presenzePerGruppo' in (saved.gruppi ?? {})).toBe(false);
    expect('prontiPerGruppo' in (saved.gruppi ?? {})).toBe(false);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

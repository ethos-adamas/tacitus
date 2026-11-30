import { albumReducer } from '../../store/albumSlice';
import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  bozzaAggiornata,
  conversazioneSelezionata,
  conversazioniReducer,
  reazioneNonLettaVisitata,
  rispostaImpostata,
} from '../../store/conversazioniSlice';
import {
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  gruppoSciolto,
  gruppoSelezionato,
  messaggioGruppoInviato,
  messaggioGruppoNonInviato,
  messaggioInviato,
  messaggioNonInviato,
  messaggioRicevuto,
  reazioneApplicata,
  reazioneGruppoApplicata,
  ricevutaRiconnessioneSalvata,
  sessioneSicuraAzzerata,
  sessioneSicuraStabilita,
  statoCrittograficoAggiornato,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import {
  bozzaGruppoAggiornata,
  gruppiReducer,
  gruppoCreato,
  reazioneGruppoNonLettaVisitata,
  rispostaGruppoImpostata,
} from '../../store/gruppiSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { relazioniReducer } from '../../store/relazioniSlice';
import { registerPersistenzaListeners } from '../persistenzaListeners';
import { enqueueStateSave } from '../../../infrastructure/persistence/localPersistence';
import type { GestoreSessioniGruppo } from '../../../infrastructure/secure-session/sessioniGruppo';
import type { GestoreSessioniSicure } from '../../../infrastructure/secure-session/sessioniSicure';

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

  it('salva sessioniSicure (solo offlineCapable) e sessioniGruppo su eventi crittografici ed elimina le chiavi su rimozione/blocco/scioglimento', async () => {
    // Given
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const secureStates: Record<string, string> = {
      [ALICE_ID]: JSON.stringify({ version: 1, peer: 'alice' }),
      [BOB_ID]: JSON.stringify({ version: 1, peer: 'bob-140' }),
    };
    const groupStates: Record<string, unknown> = {
      [groupId]: {
        pairwise: {},
        senderKey: JSON.stringify({ version: 1 }),
        distributedKeyIds: {},
        receiverKeys: {},
        lastSyncedPeers: [],
      },
    };
    const mockSecure: Pick<GestoreSessioniSicure, 'esportaStati'> = {
      esportaStati: vi.fn(() => ({ ...secureStates })),
    };
    const mockGroup: Pick<GestoreSessioniGruppo, 'esportaStati'> = {
      esportaStati: vi.fn(() => ({ ...groupStates }) as never),
    };
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(
      middleware.startListening as StartListening,
      mockSecure,
      mockGroup,
    );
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
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'local' }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
        peerFeatures: ['reconnect_receipt', 'groups', 'offline_delivery'],
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'bob',
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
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
    vi.mocked(enqueueStateSave).mockClear();

    // When
    store.dispatch(sessioneSicuraStabilita(ALICE_ID));
    store.dispatch(statoCrittograficoAggiornato());
    await Promise.resolve();

    // Then: solo ALICE_ID (offlineCapable) è incluso in sessioniSicure, più sessioniGruppo
    expect(enqueueStateSave).toHaveBeenCalledTimes(2);
    const firstSaved = vi.mocked(enqueueStateSave).mock.calls[0][1];
    expect(firstSaved.sessioniSicure).toEqual({
      [ALICE_ID]: secureStates[ALICE_ID],
    });
    expect(firstSaved.sessioniGruppo).toEqual(groupStates);

    // When: contatto rimosso e gruppo sciolto (simulando la pulizia in-memory eseguita prima dai rispettivi listener)
    vi.mocked(enqueueStateSave).mockClear();
    delete secureStates[ALICE_ID];
    delete groupStates[groupId];
    store.dispatch(contattoRimosso(ALICE_ID));
    store.dispatch(contattoBloccato(BOB_ID));
    store.dispatch(gruppoSciolto(groupId));
    await Promise.resolve();

    // Then
    const lastSaved =
      vi.mocked(enqueueStateSave).mock.calls[
        vi.mocked(enqueueStateSave).mock.calls.length - 1
      ][1];
    expect(lastSaved.sessioniSicure).toBeUndefined();
    expect(lastSaved.sessioniGruppo).toBeUndefined();
  });

  it('persiste il rollback su messaggioNonInviato, messaggioGruppoNonInviato e sessioneSicuraAzzerata', async () => {
    // Given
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
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'local' }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
        peerFeatures: ['reconnect_receipt', 'offline_delivery'],
      }),
    );
    store.dispatch(
      messaggioInviato({
        tacitusId: ALICE_ID,
        messaggio: {
          id: 'm-opt',
          direzione: 'inviato',
          testo: 'riprova',
          creatoIl: 1000,
        },
      }),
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
    store.dispatch(
      messaggioGruppoInviato({
        groupId,
        messaggio: {
          id: 'gm-opt',
          mittenteId: ALICE_ID,
          mittenteNickname: 'alice',
          direzione: 'inviato',
          testo: 'gruppo riprova',
          creatoIl: 1000,
        },
      }),
    );
    vi.mocked(enqueueStateSave).mockClear();

    // When
    store.dispatch(
      messaggioNonInviato({
        tacitusId: ALICE_ID,
        messageId: 'm-opt',
        testo: 'riprova',
      }),
    );
    store.dispatch(
      messaggioGruppoNonInviato({
        groupId,
        messageId: 'gm-opt',
        testo: 'gruppo riprova',
      }),
    );
    store.dispatch(sessioneSicuraAzzerata(ALICE_ID));
    await Promise.resolve();

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(3);
    const saved = vi.mocked(enqueueStateSave).mock.calls[2][1];
    expect(saved.conversazioni.perContatto[ALICE_ID].messaggi).toEqual([]);
    expect(saved.conversazioni.perContatto[ALICE_ID].bozza).toBe('riprova');
    expect(saved.gruppi?.perGruppo[groupId].messaggi).toEqual([]);
    expect(saved.gruppi?.perGruppo[groupId].bozza).toBe('gruppo riprova');
  });

  it('persiste reazioni e reazioniNonLette escludendo rispostaInCorso e rimuovendo array vuoti', async () => {
    // Given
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
          id: 'm-1',
          direzione: 'ricevuto',
          testo: 'ciao',
          creatoIl: 1,
        },
      }),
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
        messaggi: [
          {
            id: 'gm-1',
            mittenteId: ALICE_ID,
            mittenteNickname: 'alice',
            direzione: 'ricevuto',
            testo: 'salve',
            creatoIl: 2,
          },
        ],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(
      rispostaImpostata({
        tacitusId: ALICE_ID,
        rispostaA: { messageId: 'm-1', excerpt: 'ciao' },
      }),
    );
    store.dispatch(
      rispostaGruppoImpostata({
        groupId,
        rispostaA: { messageId: 'gm-1', excerpt: 'salve' },
      }),
    );
    vi.mocked(enqueueStateSave).mockClear();

    // When
    store.dispatch(
      reazioneApplicata({
        tacitusId: ALICE_ID,
        targetMessageId: 'm-1',
        autoreId: ALICE_ID,
        emoji: '🔥',
        ricevuta: true,
      }),
    );
    store.dispatch(
      reazioneGruppoApplicata({
        groupId,
        targetMessageId: 'gm-1',
        autoreId: ALICE_ID,
        emoji: '🎉',
        ricevuta: true,
      }),
    );
    await Promise.resolve();

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(2);
    const savedWithReactions = vi.mocked(enqueueStateSave).mock.calls[1][1];
    expect(
      'rispostaInCorso' in
        savedWithReactions.conversazioni.perContatto[ALICE_ID],
    ).toBe(false);
    expect(
      'rispostaInCorso' in
        (savedWithReactions.gruppi?.perGruppo[groupId] ?? {}),
    ).toBe(false);
    expect(
      savedWithReactions.conversazioni.perContatto[ALICE_ID].reazioniNonLette,
    ).toEqual(['m-1']);
    expect(
      savedWithReactions.gruppi?.perGruppo[groupId].reazioniNonLette,
    ).toEqual(['gm-1']);

    // When: visita reazioni
    vi.mocked(enqueueStateSave).mockClear();
    store.dispatch(
      reazioneNonLettaVisitata({ tacitusId: ALICE_ID, messageId: 'm-1' }),
    );
    store.dispatch(
      reazioneGruppoNonLettaVisitata({ groupId, messageId: 'gm-1' }),
    );
    await Promise.resolve();

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(2);
    const savedCleared = vi.mocked(enqueueStateSave).mock.calls[1][1];
    expect(
      savedCleared.conversazioni.perContatto[ALICE_ID].reazioniNonLette,
    ).toBeUndefined();
    expect(
      savedCleared.gruppi?.perGruppo[groupId].reazioniNonLette,
    ).toBeUndefined();
  });
});

afterEach(() => {
  vi.useRealTimers();
});

import { fotoProfiloReducer } from '../../store/fotoProfiloSlice';
import { albumReducer } from '../../store/albumSlice';
import {
  chatArchiviataAlternata,
  chatArchiviateReducer,
  chatArchiviateSincronizzateApplicate,
  rimuoviArchivioSuMessaggioImpostato,
} from '../../store/chatArchiviateSlice';
import {
  chatFissataAlternata,
  chatFissateReducer,
  chatFissateRiordinate,
  chatFissateSincronizzateApplicate,
} from '../../store/chatFissateSlice';
import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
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
  membroGruppoNicknameAggiornato,
  nicknameProprioInGruppiAggiornato,
  reazioneGruppoNonLettaVisitata,
  rispostaGruppoImpostata,
} from '../../store/gruppiSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
  nicknameLocaleAggiornato,
} from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import {
  contattoNicknameAggiornato,
  relazioniReducer,
} from '../../store/relazioniSlice';
import {
  clearActiveLockKey,
  setActiveLockKey,
} from '../../../infrastructure/security/appLock';
import {
  flushPendingPersistence,
  registerPersistenzaListeners,
} from '../persistenzaListeners';
import { enqueueStateSave } from '../../../infrastructure/persistence/localPersistence';
import type { GestoreSessioniGruppo } from '../../../infrastructure/secure-session/sessioniGruppo';
import type { GestoreSessioniSicure } from '../../../infrastructure/secure-session/sessioniSicure';
import {
  dispositiviReducer,
  dispositivoLocaleImpostato,
  operazioneSyncLocaleAccodata,
} from '../../store/dispositiviSlice';
import {
  outboxAccodata,
  outboxReducer,
  outboxRimossa,
} from '../../store/outboxSlice';

vi.mock('../../../infrastructure/identity/identitaLocaleCorrente', () => ({
  leggiIdentitaLocale: () => ({ provider: 'browser' }),
}));

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  enqueueStateSave: vi.fn(() => Promise.resolve()),
}));

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('persistenza della Messaggistica', () => {
  it('salva l’azzeramento dei non letti senza lo stato UI transitorio', async () => {
    // Given
    vi.useFakeTimers();
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        fotoProfilo: fotoProfiloReducer,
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
    await vi.advanceTimersByTimeAsync(200);
    vi.mocked(enqueueStateSave).mockClear();

    // When
    store.dispatch(conversazioneSelezionata(ALICE_ID));
    await vi.advanceTimersByTimeAsync(200);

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
        fotoProfilo: fotoProfiloReducer,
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
        fotoProfilo: fotoProfiloReducer,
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
        fotoProfilo: fotoProfiloReducer,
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
    await Promise.resolve();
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
    vi.useFakeTimers();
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
        fotoProfilo: fotoProfiloReducer,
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
    await vi.advanceTimersByTimeAsync(200);

    // Then: gli eventi crittografici ravvicinati coalescono in 1 salvataggio con solo ALICE_ID (offlineCapable) + sessioniGruppo
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    const firstSaved = vi.mocked(enqueueStateSave).mock.calls[0][1];
    expect(firstSaved.sessioniSicure).toEqual({
      [ALICE_ID]: secureStates[ALICE_ID],
    });
    expect(firstSaved.sessioniGruppo).toEqual(groupStates);

    // When: contatto rimosso e gruppo sciolto (immediati)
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
        fotoProfilo: fotoProfiloReducer,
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
    await vi.advanceTimersByTimeAsync(200);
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
    await vi.advanceTimersByTimeAsync(200);

    // Then: coalesced in 1 salvataggio con tutti i rollback
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    const saved = vi.mocked(enqueueStateSave).mock.calls[0][1];
    expect(saved.conversazioni.perContatto[ALICE_ID].messaggi).toEqual([]);
    expect(saved.conversazioni.perContatto[ALICE_ID].bozza).toBe('riprova');
    expect(saved.gruppi?.perGruppo[groupId].messaggi).toEqual([]);
    expect(saved.gruppi?.perGruppo[groupId].bozza).toBe('gruppo riprova');
  });

  it('persiste reazioni e reazioniNonLette escludendo rispostaInCorso e rimuovendo array vuoti', async () => {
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
        fotoProfilo: fotoProfiloReducer,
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
          direzione: 'inviato',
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
            direzione: 'inviato',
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
    await vi.advanceTimersByTimeAsync(200);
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
    await vi.advanceTimersByTimeAsync(200);

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    const savedWithReactions = vi.mocked(enqueueStateSave).mock.calls[0][1];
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
    await vi.advanceTimersByTimeAsync(200);

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    const savedCleared = vi.mocked(enqueueStateSave).mock.calls[0][1];
    expect(
      savedCleared.conversazioni.perContatto[ALICE_ID].reazioniNonLette,
    ).toBeUndefined();
    expect(
      savedCleared.gruppi?.perGruppo[groupId].reazioniNonLette,
    ).toBeUndefined();
  });

  it('persiste le modifiche a outbox e stato sync dispositivi tramite enqueueStateSave', async () => {
    // Given
    vi.useFakeTimers();
    const bobId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        conversazioni: conversazioniReducer,
        dispositivi: dispositiviReducer,
        feedback: feedbackReducer,
        fotoProfilo: fotoProfiloReducer,
        identitaLocale: identitaLocaleReducer,
        outbox: outboxReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    store.dispatch(dispositivoLocaleImpostato('dev_a1'));
    vi.mocked(enqueueStateSave).mockClear();

    // When
    store.dispatch(
      outboxAccodata({
        id: 'out-1',
        kind: 'contatto.messaggio',
        contattoId: bobId,
        testo: 'messaggio persistente',
        creatoIl: 4000,
      }),
    );
    store.dispatch(
      operazioneSyncLocaleAccodata({
        op: {
          kind: 'lettura.avanza',
          scopeKind: 'contatto',
          scopeId: bobId,
          lettoFinoA: 4000,
        },
        nowMs: 4000,
      }),
    );
    await vi.advanceTimersByTimeAsync(200);

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    const persisted = vi.mocked(enqueueStateSave).mock.calls[0][1];
    expect(persisted.outbox).toHaveLength(1);
    expect(persisted.outbox?.[0].id).toBe('out-1');
    expect(persisted.syncDispositivi?.logSync).toHaveLength(1);

    // When: rimozione da outbox persiste outbox vuota (omessa)
    vi.mocked(enqueueStateSave).mockClear();
    store.dispatch(outboxRimossa('out-1'));
    await vi.advanceTimersByTimeAsync(200);
    expect(vi.mocked(enqueueStateSave).mock.calls[0][1].outbox).toBeUndefined();
  });

  it('persiste snapshot cifrato su nicknameLocaleAggiornato, contattoNicknameAggiornato, membroGruppoNicknameAggiornato e nicknameProprioInGruppiAggiornato', async () => {
    // Given
    const bobId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        fotoProfilo: fotoProfiloReducer,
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
      contattoAssociato({ tacitusId: bobId, nickname: 'bob', online: true }),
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
          creatoreIdentityNickname: 'alice',
          creatorePublicKey: 'pk',
          epoca: 1,
          firma: 'sig',
        },
        membri: {
          [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
          [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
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
    store.dispatch(
      nicknameLocaleAggiornato({ nickname: 'alice_2', aggiornatoIl: 4_000 }),
    );
    store.dispatch(
      contattoNicknameAggiornato({ tacitusId: bobId, nickname: 'bob_2' }),
    );
    store.dispatch(
      membroGruppoNicknameAggiornato({
        groupId,
        tacitusId: bobId,
        nickname: 'bob_2',
      }),
    );
    store.dispatch(
      nicknameProprioInGruppiAggiornato({
        tacitusId: ALICE_ID,
        nickname: 'alice_2',
      }),
    );
    await Promise.resolve();

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(4);
    const saved = vi.mocked(enqueueStateSave).mock.calls[3][1];
    expect(saved.nicknameUpdatedAt).toBe(4_000);
    expect(saved.relazioni.contatti[bobId].nickname).toBe('bob_2');
    expect(saved.gruppi?.perGruppo[groupId].membri[ALICE_ID].nickname).toBe(
      'alice_2',
    );
    expect(saved.gruppi?.perGruppo[groupId].membri[bobId].nickname).toBe(
      'bob_2',
    );
  });

  it('coalesce burst di messaggi/crypto con micro-debounce e fa flush immediato su pagehide e flushPendingPersistence', async () => {
    // Given
    vi.useFakeTimers();
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        fotoProfilo: fotoProfiloReducer,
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

    // When: arrivano 5 messaggi ravvicinati + 3 aggiornamenti crittografici nello stesso tick
    for (let i = 1; i <= 5; i += 1) {
      store.dispatch(
        messaggioRicevuto({
          tacitusId: ALICE_ID,
          messaggio: {
            id: `m-${i}`,
            direzione: 'ricevuto',
            testo: `testo-${i}`,
            creatoIl: i,
          },
        }),
      );
      store.dispatch(statoCrittograficoAggiornato());
    }
    expect(enqueueStateSave).not.toHaveBeenCalled();

    // When: si completa il microtask (senza attendere timer lunghi che potrebbero perdere dati su reload)
    await Promise.resolve();

    // Then: 1 solo salvataggio immediato con tutti i 5 messaggi
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(enqueueStateSave).mock.calls[0][1].conversazioni.perContatto[
        ALICE_ID
      ].messaggi,
    ).toHaveLength(5);

    // When: nuovo messaggio pendente e arriva pagehide -> flush immediato sincrono
    vi.mocked(enqueueStateSave).mockClear();
    store.dispatch(
      messaggioRicevuto({
        tacitusId: ALICE_ID,
        messaggio: {
          id: 'm-6',
          direzione: 'ricevuto',
          testo: 'prima-di-pagehide',
          creatoIl: 6,
        },
      }),
    );
    expect(enqueueStateSave).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pagehide'));
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(enqueueStateSave).mock.calls[0][1].conversazioni.perContatto[
        ALICE_ID
      ].messaggi,
    ).toHaveLength(6);

    // When: altro messaggio pendente e flushPendingPersistence() (es. prima del blocco app)
    vi.mocked(enqueueStateSave).mockClear();
    store.dispatch(
      messaggioRicevuto({
        tacitusId: ALICE_ID,
        messaggio: {
          id: 'm-7',
          direzione: 'ricevuto',
          testo: 'prima-del-blocco',
          creatoIl: 7,
        },
      }),
    );
    expect(enqueueStateSave).not.toHaveBeenCalled();
    flushPendingPersistence();
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(enqueueStateSave).mock.calls[0][1].conversazioni.perContatto[
        ALICE_ID
      ].messaggi,
    ).toHaveLength(7);
  });

  it('persiste chatFissate su pin, riordino, rimozione ultimo pin e sync remoto', () => {
    // Given
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        chatFissate: chatFissateReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        fotoProfilo: fotoProfiloReducer,
        identitaLocale: identitaLocaleReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    vi.mocked(enqueueStateSave).mockClear();

    const kAlice = chiaveChatContatto(ALICE_ID);
    const kGroup = chiaveChatGruppo(groupId);

    // When: fissa due chat e riordina
    store.dispatch(
      chatFissataAlternata({ chiave: kAlice, aggiornatoIl: 1_000 }),
    );
    store.dispatch(
      chatFissataAlternata({ chiave: kGroup, aggiornatoIl: 1_100 }),
    );
    store.dispatch(
      chatFissateRiordinate({
        chiave: kAlice,
        nuovoIndice: 0,
        aggiornatoIl: 1_200,
      }),
    );

    // Then
    const calls = vi.mocked(enqueueStateSave).mock.calls;
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(calls[calls.length - 1][1].chatFissate).toEqual({
      ordine: [kAlice, kGroup],
      aggiornatoIl: 1_200,
    });

    // When: rimuove tutti i pin (mantiene aggiornatoIl per evitare resurrezione LWW al reload)
    vi.mocked(enqueueStateSave).mockClear();
    store.dispatch(
      chatFissateSincronizzateApplicate({ ordine: [], aggiornatoIl: 2_000 }),
    );

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    expect(vi.mocked(enqueueStateSave).mock.calls[0][1].chatFissate).toEqual({
      ordine: [],
      aggiornatoIl: 2_000,
    });
  });

  it('persiste chatArchiviate su archiviazione, preferenza rimuoviAllArrivoMessaggio e sync remoto', () => {
    // Given
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        chatArchiviate: chatArchiviateReducer,
        chatFissate: chatFissateReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        gruppi: gruppiReducer,
        fotoProfilo: fotoProfiloReducer,
        identitaLocale: identitaLocaleReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    vi.mocked(enqueueStateSave).mockClear();

    const kAlice = chiaveChatContatto(ALICE_ID);
    const kGroup = chiaveChatGruppo(groupId);

    // When
    store.dispatch(
      chatArchiviataAlternata({ chiave: kAlice, aggiornatoIl: 1_000 }),
    );
    store.dispatch(
      rimuoviArchivioSuMessaggioImpostato({
        valore: false,
        aggiornatoIl: 1_500,
      }),
    );

    // Then
    const calls = vi.mocked(enqueueStateSave).mock.calls;
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls[calls.length - 1][1].chatArchiviate).toEqual({
      chiavi: [kAlice],
      rimuoviAllArrivoMessaggio: false,
      aggiornatoIl: 1_500,
    });

    // When: sync remoto aggiorna archiviate
    vi.mocked(enqueueStateSave).mockClear();
    store.dispatch(
      chatArchiviateSincronizzateApplicate({
        chiavi: [kGroup],
        rimuoviAllArrivoMessaggio: true,
        aggiornatoIl: 2_500,
      }),
    );

    // Then
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    expect(vi.mocked(enqueueStateSave).mock.calls[0][1].chatArchiviate).toEqual(
      {
        chiavi: [kGroup],
        rimuoviAllArrivoMessaggio: true,
        aggiornatoIl: 2_500,
      },
    );
  });

  it('non invoca enqueueStateSave se appLockAttivo è true ma la lockKey in memoria è assente', async () => {
    // Given
    vi.useFakeTimers();
    clearActiveLockKey();
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(middleware.startListening as StartListening);
    const store = configureStore({
      reducer: {
        album: albumReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        fotoProfilo: fotoProfiloReducer,
        identitaLocale: identitaLocaleReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefaultMiddleware =>
        getDefaultMiddleware().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        appLockAttivo: true,
        autoLockMinutes: 5,
      }),
    );
    vi.mocked(enqueueStateSave).mockClear();

    // When: azione persistibile mentre activeLockKey è undefined
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );
    flushPendingPersistence();
    await vi.advanceTimersByTimeAsync(1_000);

    // Then: nessuna scrittura non cifrata avviata
    expect(enqueueStateSave).not.toHaveBeenCalled();

    // When: chiave attiva ripristinata
    const fakeKey = {} as CryptoKey;
    setActiveLockKey(fakeKey);
    store.dispatch(bozzaAggiornata({ tacitusId: ALICE_ID, bozza: 'ok' }));
    flushPendingPersistence();

    // Then: il salvataggio procede normalmente
    expect(enqueueStateSave).toHaveBeenCalledTimes(1);
    clearActiveLockKey();
  });
});

afterEach(() => {
  clearActiveLockKey();
  vi.useRealTimers();
});

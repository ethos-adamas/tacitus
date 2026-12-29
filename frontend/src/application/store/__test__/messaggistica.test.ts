import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { describe, expect, it, vi } from 'vitest';
import {
  contattoBloccato,
  contattoAssociato,
  contattoRimosso,
  intentoDiContattoAnnullato,
  intentoDiContattoCreato,
  messaggioInviato,
  messaggioNonInviato,
  messaggioRicevuto,
  presenzaContattoCambiata,
  reazioneApplicata,
  relazioneDisattivata,
  relayConnesso,
  relayDisconnesso,
  ricevutaRiconnessioneSalvata,
  richiestaContattoRicevuta,
  sessioneSicuraStabilita,
} from '../eventi';
import { createTestStore, type RootState } from '../store';
import { albumReducer } from '../albumSlice';
import { connessioneRelayReducer } from '../connessioneRelaySlice';
import {
  bozzaAggiornata,
  conversazioneSelezionata,
  conversazioniReducer,
  reazioneNonLettaVisitata,
  rispostaImpostata,
} from '../conversazioniSlice';
import { feedbackReducer } from '../feedbackSlice';
import {
  gruppiReducer,
  gruppoCreato,
  membroGruppoNicknameAggiornato,
  nicknameProprioInGruppiAggiornato,
} from '../gruppiSlice';
import { identitaLocaleReducer } from '../identitaLocaleSlice';
import type { StartListening } from '../listenerMiddleware';
import { navigazioneReducer } from '../navigazioneSlice';
import { notificheReducer } from '../notificheSlice';
import { presenzeContattiReducer } from '../presenzeContattiSlice';
import {
  contattiSincronizzatiUniti,
  contattoNicknameAggiornato,
  relazioneSincronizzataApplicata,
  relazioniCaricate,
  relazioniReducer,
} from '../relazioniSlice';
import {
  selectConversazione,
  selectElencoConversazioni,
  selectStatoContatto,
} from '../selectors';
import { sessioniSicureReducer } from '../sessioniSicureSlice';
import { temaReducer } from '../temaSlice';
import { registerMessaggiListeners } from '../../listeners/messaggiListeners';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import type { GestoreSessioniSicure } from '../../../infrastructure/secure-session/sessioniSicure';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const CAROL_ID = parseTacitusId('4G4DX-6P175-0PJ6E-Q37T0-Q94YJC');

const stato = (store: ReturnType<typeof createTestStore>): RootState =>
  store.getState();

const createListenerStore = (relay: RelayCommands) => {
  const middleware = createListenerMiddleware();
  const sessioni: GestoreSessioniSicure = {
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
    pronta: vi.fn(),
    ricevi: vi.fn(),
    ripristinaStati: vi.fn(() => []),
  };
  registerMessaggiListeners(
    middleware.startListening as StartListening,
    sessioni,
    () => relay,
  );
  return configureStore({
    reducer: {
      album: albumReducer,
      connessioneRelay: connessioneRelayReducer,
      conversazioni: conversazioniReducer,
      feedback: feedbackReducer,
      identitaLocale: identitaLocaleReducer,
      notifiche: notificheReducer,
      navigazione: navigazioneReducer,
      presenzeContatti: presenzeContattiReducer,
      relazioni: relazioniReducer,
      sessioniSicure: sessioniSicureReducer,
      tema: temaReducer,
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware().prepend(middleware.middleware),
  });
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

describe('Messaggistica privata', () => {
  it('trasforma un Intento reciproco in Contatto, Relazione e Conversazione', () => {
    // Given
    const store = createTestStore();
    store.dispatch(intentoDiContattoCreato(ALICE_ID));

    // When
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );

    // Then
    expect(stato(store).relazioni.intenti[ALICE_ID]).toBeUndefined();
    expect(stato(store).relazioni.contatti[ALICE_ID]).toEqual({
      tacitusId: ALICE_ID,
      nickname: 'alice',
    });
    expect(stato(store).relazioni.relazioni[ALICE_ID]).toEqual({
      tacitusId: ALICE_ID,
      stato: 'attiva',
    });
    expect(selectConversazione(stato(store), ALICE_ID)).toMatchObject({
      tacitusId: ALICE_ID,
      bozza: '',
      nonLetti: 0,
      messaggi: [],
    });
  });

  it('annulla un Intento senza rimuovere un Contatto', () => {
    // Given
    const store = createTestStore();
    store.dispatch(intentoDiContattoCreato(ALICE_ID));

    // When
    store.dispatch(intentoDiContattoAnnullato(ALICE_ID));
    store.dispatch(relazioneDisattivata(ALICE_ID));

    // Then
    expect(stato(store).relazioni.intenti[ALICE_ID]).toBeUndefined();
    expect(stato(store).relazioni.contatti).toEqual({});
  });

  it('mantiene la Conversazione separata da Presenza, Relazione e Sessione sicura', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );
    store.dispatch(sessioneSicuraStabilita(ALICE_ID));
    store.dispatch(
      messaggioRicevuto({
        tacitusId: ALICE_ID,
        messaggio: {
          id: 'one',
          direzione: 'ricevuto',
          testo: 'ciao',
          creatoIl: 1,
        },
      }),
    );

    // When
    store.dispatch(relayDisconnesso());
    store.dispatch(
      presenzaContattoCambiata({ tacitusId: ALICE_ID, online: true }),
    );
    store.dispatch(relazioneDisattivata(ALICE_ID));

    // Then
    expect(selectConversazione(stato(store), ALICE_ID)?.messaggi).toEqual([
      {
        id: 'one',
        direzione: 'ricevuto',
        testo: 'ciao',
        creatoIl: 1,
      },
    ]);
    expect(selectStatoContatto(stato(store), ALICE_ID)).toBe(
      'riattivazione-necessaria',
    );
  });

  it('richiede la riattivazione soltanto se il Relay non risincronizza la Relazione', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );

    // When
    store.dispatch(relayDisconnesso());

    // Then
    expect(stato(store).relazioni.relazioni[ALICE_ID].stato).toBe('attiva');

    // When
    store.dispatch(relayConnesso());

    // Then
    expect(stato(store).relazioni.relazioni[ALICE_ID].stato).toBe(
      'da-riattivare',
    );
  });

  it('ignora la selezione tardiva di una Conversazione rimossa', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );
    store.dispatch(contattoRimosso(ALICE_ID));

    // When
    store.dispatch(conversazioneSelezionata(ALICE_ID));

    // Then
    expect(stato(store).conversazioni.idConversazioneAttiva).toBeUndefined();
  });

  it('sposta un Contatto tra le Identità bloccate e rimuove la Conversazione', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );

    // When
    store.dispatch(contattoBloccato(ALICE_ID));

    // Then
    expect(stato(store).relazioni.blocchi[ALICE_ID]).toEqual({
      tacitusId: ALICE_ID,
    });
    expect(stato(store).relazioni.contatti[ALICE_ID]).toBeUndefined();
    expect(selectConversazione(stato(store), ALICE_ID)).toBeUndefined();
  });

  it('resetta peerFeatures su relayConnesso e conserva ricevutaRiconnessione alla riassociazione', () => {
    // Given
    const store = createTestStore();
    const ricevuta = {
      nickname: 'alice',
      publicKey: 'pk-alice',
      signature: 'sig-alice',
    };
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );
    store.dispatch(
      ricevutaRiconnessioneSalvata({ tacitusId: ALICE_ID, ricevuta }),
    );

    // When
    store.dispatch(relayConnesso());

    // Then
    expect(stato(store).relazioni.peerFeatures).toEqual({});
    expect(stato(store).relazioni.relazioni[ALICE_ID].stato).toBe(
      'da-riattivare',
    );
    expect(
      stato(store).relazioni.contatti[ALICE_ID].ricevutaRiconnessione,
    ).toEqual(ricevuta);

    // When
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
        peerFeatures: ['reconnect_receipt'],
      }),
    );

    // Then
    expect(
      stato(store).relazioni.contatti[ALICE_ID].ricevutaRiconnessione,
    ).toEqual(ricevuta);
    expect(stato(store).relazioni.peerFeatures[ALICE_ID]).toEqual([
      'reconnect_receipt',
    ]);
  });

  it('su relayConnesso invia contact.reconnect.sync per i Contatti con ricevuta e lascia i legacy in da-riattivare', () => {
    // Given
    const relay = createMockRelay();
    const store = createListenerStore(relay);
    const ricevutaAlice = {
      nickname: 'alice',
      publicKey: 'pk-alice',
      signature: 'sig-alice',
    };
    const ricevutaCarol = {
      nickname: 'carol',
      publicKey: 'pk-carol',
      signature: 'sig-carol',
    };
    store.dispatch(
      relazioniCaricate({
        blocchi: { [CAROL_ID]: { tacitusId: CAROL_ID } },
        intenti: {},
        contatti: {
          [ALICE_ID]: {
            tacitusId: ALICE_ID,
            nickname: 'alice',
            ricevutaRiconnessione: ricevutaAlice,
          },
          [BOB_ID]: {
            tacitusId: BOB_ID,
            nickname: 'bob',
          },
          [CAROL_ID]: {
            tacitusId: CAROL_ID,
            nickname: 'carol',
            ricevutaRiconnessione: ricevutaCarol,
          },
        },
        relazioni: {
          [ALICE_ID]: { tacitusId: ALICE_ID, stato: 'da-riattivare' },
          [BOB_ID]: { tacitusId: BOB_ID, stato: 'da-riattivare' },
        },
      }),
    );

    // When
    store.dispatch(relayConnesso());

    // Then
    expect(relay.sincronizzaRiconnessioni).toHaveBeenCalledTimes(1);
    expect(relay.sincronizzaRiconnessioni).toHaveBeenCalledWith([
      {
        tacitusId: ALICE_ID,
        nickname: 'alice',
        publicKey: 'pk-alice',
        signature: 'sig-alice',
      },
    ]);
    expect(store.getState().relazioni.relazioni[BOB_ID].stato).toBe(
      'da-riattivare',
    );
  });

  it('non invia contact.reconnect.sync senza ricevute salvate e assorbe disconnessioni del Relay', () => {
    // Given
    const relayVuoto = createMockRelay();
    const storeVuoto = createListenerStore(relayVuoto);
    storeVuoto.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'bob',
        online: true,
      }),
    );

    // When
    storeVuoto.dispatch(relayConnesso());

    // Then
    expect(relayVuoto.sincronizzaRiconnessioni).not.toHaveBeenCalled();

    // Given
    const relayDisconnesso = createMockRelay();
    vi.mocked(relayDisconnesso.sincronizzaRiconnessioni).mockImplementation(
      () => {
        throw new Error('Connessione non disponibile.');
      },
    );
    const storeErrore = createListenerStore(relayDisconnesso);
    storeErrore.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );
    storeErrore.dispatch(
      ricevutaRiconnessioneSalvata({
        tacitusId: ALICE_ID,
        ricevuta: {
          nickname: 'alice',
          publicKey: 'pk-alice',
          signature: 'sig-alice',
        },
      }),
    );

    // When / Then
    expect(() => storeErrore.dispatch(relayConnesso())).not.toThrow();
    expect(storeErrore.getState().feedback.errore).toBeUndefined();
  });

  it('traccia offlineCapable su Relazione e preserva la sessione sicura pronta quando un Contatto offlineCapable va offline', () => {
    // Given
    const store = createTestStore();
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
    store.dispatch(sessioneSicuraStabilita(ALICE_ID));
    store.dispatch(sessioneSicuraStabilita(BOB_ID));

    // When
    store.dispatch(
      presenzaContattoCambiata({
        tacitusId: ALICE_ID,
        online: false,
        offlineCapable: true,
      }),
    );
    store.dispatch(
      presenzaContattoCambiata({
        tacitusId: BOB_ID,
        online: false,
        offlineCapable: false,
      }),
    );

    // Then
    expect(stato(store).relazioni.relazioni[ALICE_ID].offlineCapable).toBe(
      true,
    );
    expect(
      stato(store).relazioni.relazioni[BOB_ID].offlineCapable,
    ).toBeUndefined();
    expect(stato(store).sessioniSicure[ALICE_ID]).toBe('pronta');
    expect(stato(store).sessioniSicure[BOB_ID]).toBe('assente');
    expect(selectStatoContatto(stato(store), ALICE_ID)).toBe('offline');

    // When: riassociazione da snapshot con offline: false preserva comunque 'pronta' per offlineCapable
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: false,
        peerFeatures: ['reconnect_receipt', 'groups', 'offline_delivery'],
      }),
    );

    // Then
    expect(stato(store).sessioniSicure[ALICE_ID]).toBe('pronta');
  });

  it('gestisce rispostaInCorso su impostazione, invio testo vs album e rollback messaggioNonInviato', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );
    const replyRef = {
      messageId: 'orig-1',
      senderId: ALICE_ID,
      excerpt: 'messaggio originale',
    };
    store.dispatch(bozzaAggiornata({ tacitusId: ALICE_ID, bozza: 'risposta' }));

    // When: imposta risposta e invia un album (non deve azzerare bozza o rispostaInCorso)
    store.dispatch(
      rispostaImpostata({ tacitusId: ALICE_ID, rispostaA: replyRef }),
    );
    expect(
      selectConversazione(stato(store), ALICE_ID)?.rispostaInCorso,
    ).toEqual(replyRef);
    store.dispatch(
      messaggioInviato({
        tacitusId: ALICE_ID,
        messaggio: {
          id: 'alb-1',
          direzione: 'inviato',
          testo: '',
          creatoIl: 10,
          album: { id: crypto.randomUUID(), count: 1 },
        },
      }),
    );

    // Then
    expect(selectConversazione(stato(store), ALICE_ID)?.bozza).toBe('risposta');
    expect(
      selectConversazione(stato(store), ALICE_ID)?.rispostaInCorso,
    ).toEqual(replyRef);

    // When: invia la risposta testuale e poi riceve rollback
    store.dispatch(
      messaggioInviato({
        tacitusId: ALICE_ID,
        messaggio: {
          id: 'rep-1',
          direzione: 'inviato',
          testo: 'risposta',
          creatoIl: 20,
          rispostaA: replyRef,
        },
      }),
    );
    expect(selectConversazione(stato(store), ALICE_ID)?.bozza).toBe('');
    expect(
      selectConversazione(stato(store), ALICE_ID)?.rispostaInCorso,
    ).toBeUndefined();

    store.dispatch(
      messaggioNonInviato({
        tacitusId: ALICE_ID,
        messageId: 'rep-1',
        testo: 'risposta',
        rispostaA: replyRef,
      }),
    );

    // Then: bozza e rispostaInCorso ripristinate
    expect(
      selectConversazione(stato(store), ALICE_ID)?.messaggi.map(m => m.id),
    ).toEqual(['alb-1']);
    expect(selectConversazione(stato(store), ALICE_ID)?.bozza).toBe('risposta');
    expect(
      selectConversazione(stato(store), ALICE_ID)?.rispostaInCorso,
    ).toEqual(replyRef);

    // When: annulla risposta manualmente
    store.dispatch(
      rispostaImpostata({ tacitusId: ALICE_ID, rispostaA: undefined }),
    );

    // Then
    expect(
      selectConversazione(stato(store), ALICE_ID)?.rispostaInCorso,
    ).toBeUndefined();
  });

  it('applica, sostituisce e rimuove reazioni 1-a-1 aggiornando nonLetti e reazioniNonLette solo per i propri messaggi', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );
    store.dispatch(
      messaggioInviato({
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
      messaggioInviato({
        tacitusId: ALICE_ID,
        messaggio: {
          id: 'm-2',
          direzione: 'inviato',
          testo: 'come va',
          creatoIl: 2,
        },
      }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: ALICE_ID,
        messaggio: {
          id: 'm-peer',
          direzione: 'ricevuto',
          testo: 'messaggio di alice',
          creatoIl: 3,
        },
      }),
    );
    expect(selectConversazione(stato(store), ALICE_ID)?.nonLetti).toBe(1);

    // When: arriva reazione su chat inattiva su propri messaggi e su messaggio altrui
    store.dispatch(
      reazioneApplicata({
        tacitusId: ALICE_ID,
        targetMessageId: 'm-1',
        autoreId: ALICE_ID,
        emoji: '👍',
        ricevuta: true,
      }),
    );
    store.dispatch(
      reazioneApplicata({
        tacitusId: ALICE_ID,
        targetMessageId: 'm-1',
        autoreId: ALICE_ID,
        emoji: '❤️',
        ricevuta: true,
      }),
    );
    store.dispatch(
      reazioneApplicata({
        tacitusId: ALICE_ID,
        targetMessageId: 'm-peer',
        autoreId: ALICE_ID,
        emoji: '😂',
        ricevuta: true,
      }),
    );

    // Then: 1 sola reazione per autore, nonLetti e coda aggiornati solo per m-1 (non per m-peer)
    expect(
      selectConversazione(stato(store), ALICE_ID)?.messaggi[0].reazioni,
    ).toEqual({
      [ALICE_ID]: '❤️',
    });
    expect(
      selectConversazione(stato(store), ALICE_ID)?.messaggi[2].reazioni,
    ).toEqual({
      [ALICE_ID]: '😂',
    });
    expect(selectConversazione(stato(store), ALICE_ID)?.nonLetti).toBe(3);
    expect(
      selectConversazione(stato(store), ALICE_ID)?.reazioniNonLette,
    ).toEqual(['m-1']);

    // When: chat aperta, arriva reazione su m-2 + reazione locale (ricevuta: false) + target mancante + rimozione
    store.dispatch(conversazioneSelezionata(ALICE_ID));
    expect(store.getState().conversazioni.primoNonLettoId).toBe('m-peer');
    store.dispatch(
      reazioneApplicata({
        tacitusId: ALICE_ID,
        targetMessageId: 'm-2',
        autoreId: ALICE_ID,
        emoji: '😂',
        ricevuta: true,
      }),
    );
    store.dispatch(
      reazioneApplicata({
        tacitusId: ALICE_ID,
        targetMessageId: 'm-1',
        autoreId: BOB_ID,
        emoji: '🔥',
        ricevuta: false,
      }),
    );
    store.dispatch(
      reazioneApplicata({
        tacitusId: ALICE_ID,
        targetMessageId: 'missing-id',
        autoreId: ALICE_ID,
        emoji: '🎉',
        ricevuta: true,
      }),
    );

    // Then: chat attiva non incrementa nonLetti ma accoda reazione ricevuta; locale e mancante non accodano
    expect(selectConversazione(stato(store), ALICE_ID)?.nonLetti).toBe(0);
    expect(
      selectConversazione(stato(store), ALICE_ID)?.reazioniNonLette,
    ).toEqual(['m-1', 'm-2']);
    expect(
      selectConversazione(stato(store), ALICE_ID)?.messaggi[0].reazioni,
    ).toEqual({
      [ALICE_ID]: '❤️',
      [BOB_ID]: '🔥',
    });

    // When: rimozione reazione e visita delle reazioni non lette
    store.dispatch(
      reazioneApplicata({
        tacitusId: ALICE_ID,
        targetMessageId: 'm-1',
        autoreId: ALICE_ID,
        emoji: null,
        ricevuta: true,
      }),
    );
    store.dispatch(
      reazioneApplicata({
        tacitusId: ALICE_ID,
        targetMessageId: 'm-1',
        autoreId: BOB_ID,
        emoji: null,
        ricevuta: false,
      }),
    );
    store.dispatch(
      reazioneNonLettaVisitata({ tacitusId: ALICE_ID, messageId: 'm-1' }),
    );

    // Then
    expect(
      selectConversazione(stato(store), ALICE_ID)?.messaggi[0].reazioni,
    ).toBeUndefined();
    expect(
      selectConversazione(stato(store), ALICE_ID)?.reazioniNonLette,
    ).toEqual(['m-2']);

    // When: visita ultima reazione non letta
    store.dispatch(
      reazioneNonLettaVisitata({ tacitusId: ALICE_ID, messageId: 'm-2' }),
    );

    // Then
    expect(
      selectConversazione(stato(store), ALICE_ID)?.reazioniNonLette,
    ).toBeUndefined();

    // When: arriva reazione in tempo reale su chat già aperta e visibile -> nessuna coda reazioniNonLette
    store.dispatch(
      reazioneApplicata({
        tacitusId: ALICE_ID,
        targetMessageId: 'm-1',
        autoreId: ALICE_ID,
        emoji: '🎉',
        ricevuta: true,
        vistaInTempoReale: true,
      }),
    );

    // Then
    expect(
      selectConversazione(stato(store), ALICE_ID)?.messaggi[0].reazioni,
    ).toEqual({ [ALICE_ID]: '🎉' });
    expect(
      selectConversazione(stato(store), ALICE_ID)?.reazioniNonLette,
    ).toBeUndefined();
    expect(selectConversazione(stato(store), ALICE_ID)?.nonLetti).toBe(0);
  });

  it('aggiorna nickname di contatti, richieste e membri gruppo preservando ricevutaRiconnessione e certificatoMembro', () => {
    // Given
    const store = createTestStore();
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const ricevuta = {
      nickname: 'alice_orig',
      publicKey: 'pk-alice',
      signature: 'sig-alice',
    };
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice_orig',
        online: true,
      }),
    );
    store.dispatch(
      ricevutaRiconnessioneSalvata({ tacitusId: ALICE_ID, ricevuta }),
    );
    store.dispatch(
      richiestaContattoRicevuta({
        tacitusId: CAROL_ID,
        nickname: 'carol_orig',
        creatoIl: 100,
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
          creatoreNickname: 'alice_orig',
          creatoreIdentityNickname: 'alice_orig',
          creatorePublicKey: 'pk-alice',
          epoca: 1,
          firma: 'sig-cert',
        },
        membri: {
          [ALICE_ID]: {
            tacitusId: ALICE_ID,
            nickname: 'alice_orig',
            epoca: 1,
          },
          [BOB_ID]: { tacitusId: BOB_ID, nickname: 'bob_orig', epoca: 1 },
        },
        invitatiInAttesa: {
          [CAROL_ID]: {
            tacitusId: CAROL_ID,
            nickname: 'carol_orig',
            epoca: 1,
            firma: 'sig-inv',
          },
        },
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch({
      type: 'gruppi/invitoGruppoRicevuto',
      payload: {
        groupId: parseGroupId('6G6DX-6P175-0PJ6E-Q37T0-Q94YJC'),
        nome: 'Invito',
        creatoreId: ALICE_ID,
        creatoreNickname: 'alice_orig',
        creatoreIdentityNickname: 'alice_orig',
        creatorePublicKey: 'pk-alice',
        epoca: 1,
        firma: 'sig-inc',
      },
    });

    // When
    store.dispatch(
      contattoNicknameAggiornato({ tacitusId: ALICE_ID, nickname: 'alice_2' }),
    );
    store.dispatch(
      contattoNicknameAggiornato({ tacitusId: CAROL_ID, nickname: 'carol_2' }),
    );
    store.dispatch(
      contattiSincronizzatiUniti([
        { tacitusId: ALICE_ID, nickname: 'alice_3' },
      ]),
    );
    store.dispatch(
      membroGruppoNicknameAggiornato({
        groupId,
        tacitusId: ALICE_ID,
        nickname: 'alice_3',
      }),
    );
    store.dispatch(
      membroGruppoNicknameAggiornato({
        groupId,
        tacitusId: CAROL_ID,
        nickname: 'carol_2',
      }),
    );
    store.dispatch(
      membroGruppoNicknameAggiornato({
        groupId: parseGroupId('6G6DX-6P175-0PJ6E-Q37T0-Q94YJC'),
        tacitusId: ALICE_ID,
        nickname: 'alice_3',
      }),
    );
    store.dispatch(
      nicknameProprioInGruppiAggiornato({
        tacitusId: BOB_ID,
        nickname: 'bob_2',
      }),
    );

    // Then: display nickname aggiornati, campi di verifica immutabili intatti
    expect(stato(store).relazioni.contatti[ALICE_ID].nickname).toBe('alice_3');
    expect(
      stato(store).relazioni.contatti[ALICE_ID].ricevutaRiconnessione,
    ).toEqual(ricevuta);
    expect(stato(store).relazioni.richiesteRicevute[CAROL_ID].nickname).toBe(
      'carol_2',
    );
    const gruppo = stato(store).gruppi.perGruppo[groupId];
    expect(gruppo.membri[ALICE_ID].nickname).toBe('alice_3');
    expect(gruppo.membri[BOB_ID].nickname).toBe('bob_2');
    expect(gruppo.invitatiInAttesa[CAROL_ID].nickname).toBe('carol_2');
    expect(gruppo.certificatoMembro.creatoreNickname).toBe('alice_3');
    expect(gruppo.certificatoMembro.creatoreIdentityNickname).toBe(
      'alice_orig',
    );
    const inv =
      stato(store).gruppi.invitiRicevuti[
        parseGroupId('6G6DX-6P175-0PJ6E-Q37T0-Q94YJC')
      ];
    expect(inv.creatoreNickname).toBe('alice_3');
    expect(inv.creatoreIdentityNickname).toBe('alice_orig');

    // When: l'utente locale è creatore di un altro gruppo e aggiorna il proprio nickname
    const ownGroupId = parseGroupId('7G7DX-6P175-0PJ6E-Q37T0-Q94YJC');
    store.dispatch(
      gruppoCreato({
        groupId: ownGroupId,
        nome: 'MioGruppo',
        creatoreId: BOB_ID,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'bob_2',
          creatoreIdentityNickname: 'bob_orig',
          creatorePublicKey: 'pk-bob',
          epoca: 1,
          firma: 'sig-own',
        },
        membri: {
          [BOB_ID]: { tacitusId: BOB_ID, nickname: 'bob_2', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(
      nicknameProprioInGruppiAggiornato({
        tacitusId: BOB_ID,
        nickname: 'bob_3',
      }),
    );
    const ownGroup = stato(store).gruppi.perGruppo[ownGroupId];
    expect(ownGroup.certificatoMembro.creatoreNickname).toBe('bob_3');
    expect(ownGroup.certificatoMembro.creatoreIdentityNickname).toBe(
      'bob_orig',
    );
    void gruppiReducer;
  });

  it('crea conversazioni vuote su contattiSincronizzatiUniti e relazioneSincronizzataApplicata senza far crashare selectElencoConversazioni', () => {
    // Given
    const store = createTestStore();

    // When: sincronizza un contatto senza messaggi (come durante una migrazione)
    store.dispatch(
      contattiSincronizzatiUniti([{ tacitusId: ALICE_ID, nickname: 'erica' }]),
    );
    store.dispatch(
      relazioneSincronizzataApplicata({
        contatto: { tacitusId: BOB_ID, nickname: 'toblavoro' },
        relazione: { tacitusId: BOB_ID, stato: 'da-riattivare' },
      }),
    );

    // Then: entrambi hanno la conversazione inizializzata e il selettore elenco non lancia eccezioni
    expect(selectConversazione(stato(store), ALICE_ID)).toEqual({
      tacitusId: ALICE_ID,
      messaggi: [],
      bozza: '',
      nonLetti: 0,
      messaggiFissati: [],
    });
    expect(selectConversazione(stato(store), BOB_ID)).toEqual({
      tacitusId: BOB_ID,
      messaggi: [],
      bozza: '',
      nonLetti: 0,
      messaggiFissati: [],
    });
    expect(selectElencoConversazioni(stato(store))).toEqual([
      {
        tipo: 'conversazione',
        tacitusId: ALICE_ID,
        nickname: 'erica',
        nicknameOriginale: 'erica',
        rinominato: false,
        nonLetti: 0,
        attiva: false,
        stato: 'riattivazione-necessaria',
      },
      {
        tipo: 'conversazione',
        tacitusId: BOB_ID,
        nickname: 'toblavoro',
        nicknameOriginale: 'toblavoro',
        rinominato: false,
        nonLetti: 0,
        attiva: false,
        stato: 'riattivazione-necessaria',
      },
    ]);
  });
});

it('conserva bozza e risposta privata mentre inoltra un contatto', () => {
  // Given
  const store = createTestStore();
  const rispostaA = { messageId: 'old', excerpt: 'ciao' };
  store.dispatch(bozzaAggiornata({ tacitusId: BOB_ID, bozza: 'privata' }));
  store.dispatch(rispostaImpostata({ tacitusId: BOB_ID, rispostaA }));
  // When
  store.dispatch(
    messaggioInviato({
      tacitusId: BOB_ID,
      messaggio: {
        id: 'shared',
        direzione: 'inviato',
        testo: '',
        creatoIl: 1000,
        contattoCondiviso: { tacitusId: CAROL_ID, nickname: 'carol' },
      },
    }),
  );
  // Then
  expect(store.getState().conversazioni.perContatto[BOB_ID]).toMatchObject({
    bozza: 'privata',
    rispostaInCorso: rispostaA,
  });
});

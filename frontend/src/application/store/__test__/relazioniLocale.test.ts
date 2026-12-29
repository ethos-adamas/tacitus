import { fotoProfiloReducer } from '../fotoProfiloSlice';
import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { Provider, type ProviderProps } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GroupId, Gruppo } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { enqueueStateSave } from '../../../infrastructure/persistence/localPersistence';
import { useRelazioni } from '../../hooks/useRelazioni';
import { useRicercaGlobale } from '../../hooks/useRicercaMessaggi';
import { registerPersistenzaListeners } from '../../listeners/persistenzaListeners';
import { albumReducer } from '../albumSlice';
import {
  conversazioniCaricate,
  conversazioniReducer,
} from '../conversazioniSlice';
import { contattoAssociato, relayConnesso } from '../eventi';
import { avvisoNascosto, feedbackReducer } from '../feedbackSlice';
import { gruppoCreato, gruppiReducer } from '../gruppiSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../identitaLocaleSlice';
import type { StartListening } from '../listenerMiddleware';
import {
  contattiSincronizzatiUniti,
  contattoNicknameAggiornato,
  contattoNicknameLocaleImpostato,
  contattoNicknameLocaleSincronizzato,
  relazioneSincronizzataApplicata,
  relazioniReducer,
} from '../relazioniSlice';
import { selectElencoConversazioni } from '../selectors';
import { createTestStore } from '../store';

vi.mock('../../../infrastructure/identity/identitaLocaleCorrente', () => ({
  leggiIdentitaLocale: () => ({ provider: 'browser' }),
}));

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  enqueueStateSave: vi.fn(() => Promise.resolve()),
}));

const ALICE_ID = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const BOB_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const CAROL_ID = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
const GROUP_ID = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;

const wrapWithStore =
  (store: ReturnType<typeof createTestStore>) =>
  ({ children }: { children: ReactNode }) => {
    const props: ProviderProps = { store, children };
    return createElement(Provider, props);
  };

describe('nickname locale dei contatti — store, selettori, hook, ricerca e persistenza', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('imposta, normalizza e ripristina nicknameLocale senza alterare il nickname canonico', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );

    // When: imposta un nome locale con spazi extra
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: BOB_ID,
        nicknameLocale: '  Roberto   Lavoro  ',
      }),
    );

    // Then: nickname canonico intatto e nicknameLocale normalizzato
    expect(store.getState().relazioni.contatti[BOB_ID]).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob',
      nicknameLocale: 'Roberto Lavoro',
    });

    // When: imposta un valore uguale al nickname canonico
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: BOB_ID,
        nicknameLocale: '  bob  ',
      }),
    );

    // Then: nicknameLocale rimosso
    expect(store.getState().relazioni.contatti[BOB_ID]).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob',
    });
    expect(
      'nicknameLocale' in store.getState().relazioni.contatti[BOB_ID],
    ).toBe(false);

    // When: reimposta poi svuota con stringa vuota e prova un contatto inesistente
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: BOB_ID,
        nicknameLocale: 'Collega',
      }),
    );
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: BOB_ID,
        nicknameLocale: '   ',
      }),
    );
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: CAROL_ID,
        nicknameLocale: 'Assente',
      }),
    );

    // Then
    expect(
      store.getState().relazioni.contatti[BOB_ID].nicknameLocale,
    ).toBeUndefined();
    expect(store.getState().relazioni.contatti[CAROL_ID]).toBeUndefined();
  });

  it('preserva nicknameLocale su contattoNicknameAggiornato, contattoAssociato, relazioneSincronizzataApplicata e contattiSincronizzatiUniti', () => {
    // Given: Bob ha un nickname locale e una ricevuta
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: BOB_ID,
        nicknameLocale: 'Roberto',
      }),
    );

    // When: Bob aggiorna il nickname canonico a un valore diverso
    store.dispatch(
      contattoNicknameAggiornato({ tacitusId: BOB_ID, nickname: 'bob_2' }),
    );

    // Then: nicknameLocale è preservato
    expect(store.getState().relazioni.contatti[BOB_ID]).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob_2',
      nicknameLocale: 'Roberto',
    });

    // When: arriva un nuovo contattoAssociato e una relazioneSincronizzataApplicata senza nicknameLocale
    store.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'bob_3',
        online: true,
      }),
    );
    store.dispatch(
      relazioneSincronizzataApplicata({
        contatto: { tacitusId: BOB_ID, nickname: 'bob_4' },
        relazione: { tacitusId: BOB_ID, stato: 'attiva' },
      }),
    );
    store.dispatch(
      contattiSincronizzatiUniti([{ tacitusId: BOB_ID, nickname: 'bob_5' }]),
    );

    // Then: nicknameLocale sopravvive a tutte le sincronizzazioni
    expect(store.getState().relazioni.contatti[BOB_ID]).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob_5',
      nicknameLocale: 'Roberto',
    });

    // When: il nickname canonico remoto diventa identico a nicknameLocale
    store.dispatch(
      contattoNicknameAggiornato({ tacitusId: BOB_ID, nickname: 'Roberto' }),
    );

    // Then: nicknameLocale ridondante viene rimosso
    expect(
      store.getState().relazioni.contatti[BOB_ID].nicknameLocale,
    ).toBeUndefined();
    expect(store.getState().relazioni.contatti[BOB_ID].nickname).toBe(
      'Roberto',
    );

    // When: contatto sincronizzato con nicknameLocale identico via contattiSincronizzatiUniti e contattoAssociato
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: BOB_ID,
        nicknameLocale: 'rob_ufficio',
      }),
    );
    store.dispatch(
      contattiSincronizzatiUniti([
        { tacitusId: BOB_ID, nickname: 'rob_ufficio' },
      ]),
    );
    expect(
      store.getState().relazioni.contatti[BOB_ID].nicknameLocale,
    ).toBeUndefined();

    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: BOB_ID,
        nicknameLocale: 'rob_casa',
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'rob_casa',
        online: true,
      }),
    );
    expect(
      store.getState().relazioni.contatti[BOB_ID].nicknameLocale,
    ).toBeUndefined();
  });

  it('espone nickname visualizzato, nicknameOriginale e rinominato in selectElencoConversazioni', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: CAROL_ID,
        nickname: 'carol',
        online: false,
      }),
    );

    // When
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: BOB_ID,
        nicknameLocale: 'Bob Ufficio',
      }),
    );
    const voci = selectElencoConversazioni(store.getState());

    // Then
    expect(voci).toEqual([
      {
        tipo: 'conversazione',
        tacitusId: BOB_ID,
        nickname: 'Bob Ufficio',
        nicknameOriginale: 'bob',
        rinominato: true,
        nonLetti: 0,
        attiva: false,
        stato: 'negoziazione',
      },
      {
        tipo: 'conversazione',
        tacitusId: CAROL_ID,
        nickname: 'carol',
        nicknameOriginale: 'carol',
        rinominato: false,
        nonLetti: 0,
        attiva: false,
        stato: 'offline',
      },
    ]);
  });

  it('valida, salva e ripristina il nome locale tramite useRelazioni().impostaNicknameLocale con feedback appropriato', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    const { result } = renderHook(() => useRelazioni(), {
      wrapper: wrapWithStore(store),
    });

    // When: input non valido lancia errore senza modificare stato o avvisi
    expect(() =>
      result.current.impostaNicknameLocale(BOB_ID, 'bob\nmalizioso'),
    ).toThrow('Il nome locale contiene caratteri non validi.');
    expect(store.getState().feedback.avviso).toBeUndefined();
    expect(
      store.getState().relazioni.contatti[BOB_ID].nicknameLocale,
    ).toBeUndefined();

    // When: svuota un contatto non rinominato -> nessun avviso di ripristino
    act(() => {
      result.current.impostaNicknameLocale(BOB_ID, '');
    });
    expect(store.getState().feedback.avviso).toBeUndefined();

    // When: salva un nome locale valido
    act(() => {
      result.current.impostaNicknameLocale(BOB_ID, '  Roberto   Rossi  ');
    });

    // Then
    expect(store.getState().relazioni.contatti[BOB_ID].nicknameLocale).toBe(
      'Roberto Rossi',
    );
    expect(store.getState().feedback.avviso).toBe('Nome locale salvato.');

    // When: ripristina il nickname originale svuotando il campo
    act(() => {
      store.dispatch(avvisoNascosto());
      result.current.impostaNicknameLocale(BOB_ID, '   ');
    });

    // Then
    expect(
      store.getState().relazioni.contatti[BOB_ID].nicknameLocale,
    ).toBeUndefined();
    expect(store.getState().feedback.avviso).toBe(
      'Nickname originale ripristinato.',
    );

    // When: ripristina passando il nickname canonico esatto
    act(() => {
      result.current.impostaNicknameLocale(BOB_ID, 'Collega');
      store.dispatch(avvisoNascosto());
    });
    act(() => {
      result.current.impostaNicknameLocale(BOB_ID, 'bob');
    });

    // Then
    expect(
      store.getState().relazioni.contatti[BOB_ID].nicknameLocale,
    ).toBeUndefined();
    expect(store.getState().feedback.avviso).toBe(
      'Nickname originale ripristinato.',
    );
  });

  it('trova i contatti rinominati per nome locale e per nickname originale e aggiorna i mittenti nei gruppi in useRicercaGlobale', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: ALICE_ID }),
    );
    store.dispatch(relayConnesso());
    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    store.dispatch(
      conversazioniCaricate({
        perContatto: {
          [BOB_ID]: {
            tacitusId: BOB_ID,
            bozza: '',
            nonLetti: 0,
            messaggi: [
              {
                id: 'm-1',
                direzione: 'ricevuto',
                testo: 'Ricetta segreta della focaccia',
                creatoIl: 1_700_000_001_000,
              },
            ],
          },
        },
      }),
    );
    const gruppo: Gruppo = {
      groupId: GROUP_ID,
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
        [BOB_ID]: { tacitusId: BOB_ID, nickname: 'bob', epoca: 1 },
      },
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [
        {
          id: 'gm-1',
          direzione: 'ricevuto',
          mittenteId: BOB_ID,
          mittenteNickname: 'bob',
          testo: 'Riunione di architettura',
          creatoIl: 1_700_000_002_000,
        },
      ],
      bozza: '',
      nonLetti: 0,
    };
    store.dispatch(gruppoCreato(gruppo));

    const { result, rerender } = renderHook(
      ({ query }: { query: string }) => useRicercaGlobale(query, true),
      {
        initialProps: { query: 'architettura' },
        wrapper: wrapWithStore(store),
      },
    );

    expect(result.current.messageHits[0]?.senderName).toBe('bob');

    // When: rinomina Bob localmente
    act(() => {
      store.dispatch(
        contattoNicknameLocaleImpostato({
          tacitusId: BOB_ID,
          nicknameLocale: 'Roberto Ufficio',
        }),
      );
    });

    // Then: il mittente del messaggio di gruppo usa subito il nome locale
    expect(result.current.messageHits[0]?.senderName).toBe('Roberto Ufficio');

    // When: cerca per nome locale
    rerender({ query: 'Roberto' });

    // Then
    expect(result.current.chatMatches).toEqual([
      {
        scopeId: BOB_ID,
        kind: 'contatto',
        title: 'Roberto Ufficio',
        originalNickname: 'bob',
        renamed: true,
      },
    ]);

    // When: cerca per nickname originale
    rerender({ query: 'bob' });

    // Then: trova comunque il contatto con originalNickname e renamed
    expect(result.current.chatMatches).toEqual([
      {
        scopeId: BOB_ID,
        kind: 'contatto',
        title: 'Roberto Ufficio',
        originalNickname: 'bob',
        renamed: true,
      },
    ]);

    // When: cerca un messaggio 1-a-1 di Bob
    rerender({ query: 'focaccia' });

    // Then: chatTitle e senderName usano il nome locale
    expect(result.current.messageHits[0]).toMatchObject({
      scopeId: BOB_ID,
      chatTitle: 'Roberto Ufficio',
      senderName: 'Roberto Ufficio',
    });
  });

  it('salva immediatamente lo snapshot cifrato su contattoNicknameLocaleImpostato', async () => {
    // Given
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
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    vi.mocked(enqueueStateSave).mockClear();

    // When: imposta e poi rimuove nicknameLocale
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: BOB_ID,
        nicknameLocale: 'Bob Casa',
      }),
    );
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId: BOB_ID,
        nicknameLocale: undefined,
      }),
    );
    await Promise.resolve();

    // Then: entrambi gli aggiornamenti attivano il salvataggio immediato
    expect(enqueueStateSave).toHaveBeenCalledTimes(2);
    expect(
      vi.mocked(enqueueStateSave).mock.calls[0][1].relazioni.contatti[BOB_ID],
    ).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob',
      nicknameLocale: 'Bob Casa',
    });
    expect(
      vi.mocked(enqueueStateSave).mock.calls[1][1].relazioni.contatti[BOB_ID],
    ).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob',
    });
  });

  it('imposta aggiuntoIl solo per contatti nuovi, lo preserva su riconnessione e fonde aggiuntoIl/nicknameLocale via sync', () => {
    // Given: Bob è aggiunto per la prima volta con associatoIl, Carol è legacy senza associatoIl
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'bob',
        online: true,
        associatoIl: 5_000,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: CAROL_ID,
        nickname: 'carol',
        online: true,
      }),
    );
    expect(store.getState().relazioni.contatti[BOB_ID].aggiuntoIl).toBe(5_000);
    expect(
      store.getState().relazioni.contatti[CAROL_ID].aggiuntoIl,
    ).toBeUndefined();

    // When: entrambi si riconnettono con nuovi associatoIl
    store.dispatch(
      contattoAssociato({
        tacitusId: BOB_ID,
        nickname: 'bob',
        online: true,
        associatoIl: 9_999,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: CAROL_ID,
        nickname: 'carol',
        online: true,
        associatoIl: 9_999,
      }),
    );

    // Then: Bob preserva 5_000 e Carol legacy resta undefined (nessun salto in cima su riconnessione)
    expect(store.getState().relazioni.contatti[BOB_ID].aggiuntoIl).toBe(5_000);
    expect(
      store.getState().relazioni.contatti[CAROL_ID].aggiuntoIl,
    ).toBeUndefined();

    // When: relazioneSincronizzataApplicata fonde aggiuntoIl con Math.min e aggiorna/pulisce nicknameLocale
    store.dispatch(
      relazioneSincronizzataApplicata({
        contatto: {
          tacitusId: BOB_ID,
          nickname: 'bob',
          aggiuntoIl: 3_000,
        },
        relazione: { tacitusId: BOB_ID, stato: 'attiva' },
        nicknameLocale: '  Rob  ',
      }),
    );
    expect(store.getState().relazioni.contatti[BOB_ID]).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob',
      nicknameLocale: 'Rob',
      aggiuntoIl: 3_000,
    });

    store.dispatch(
      relazioneSincronizzataApplicata({
        contatto: {
          tacitusId: BOB_ID,
          nickname: 'bob',
          aggiuntoIl: 7_000,
        },
        relazione: { tacitusId: BOB_ID, stato: 'attiva' },
        nicknameLocale: null,
      }),
    );
    expect(store.getState().relazioni.contatti[BOB_ID]).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob',
      aggiuntoIl: 3_000,
    });

    // When: contattoNicknameLocaleSincronizzato imposta e poi rimuove nicknameLocale
    store.dispatch(
      contattoNicknameLocaleSincronizzato({
        tacitusId: BOB_ID,
        nicknameLocale: 'Roberto Sync',
      }),
    );
    expect(store.getState().relazioni.contatti[BOB_ID].nicknameLocale).toBe(
      'Roberto Sync',
    );
    store.dispatch(
      contattoNicknameLocaleSincronizzato({
        tacitusId: BOB_ID,
        nicknameLocale: null,
      }),
    );
    expect(
      store.getState().relazioni.contatti[BOB_ID].nicknameLocale,
    ).toBeUndefined();

    // When: contattiSincronizzatiUniti unisce aggiuntoIl (Math.min) e nicknameLocale
    store.dispatch(
      contattiSincronizzatiUniti([
        {
          tacitusId: BOB_ID,
          nickname: 'bob',
          aggiuntoIl: 2_000,
          nicknameLocale: 'Bob Ufficio',
        },
        {
          tacitusId: CAROL_ID,
          nickname: 'carol',
          aggiuntoIl: 4_000,
        },
      ]),
    );
    expect(store.getState().relazioni.contatti[BOB_ID]).toEqual({
      tacitusId: BOB_ID,
      nickname: 'bob',
      nicknameLocale: 'Bob Ufficio',
      aggiuntoIl: 2_000,
    });
    expect(store.getState().relazioni.contatti[CAROL_ID].aggiuntoIl).toBe(
      4_000,
    );
  });
});

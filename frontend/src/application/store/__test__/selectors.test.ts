import { describe, expect, it } from 'vitest';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { anteprimaAlbumAggiornata } from '../albumSlice';
import {
  chatFissataAlternata,
  chatFissateRiordinate,
} from '../chatFissateSlice';
import { bozzaAggiornata } from '../conversazioniSlice';
import {
  contattoAssociato,
  intentoDiContattoCreato,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioRicevuto,
} from '../eventi';
import { bozzaGruppoAggiornata, gruppoCreato } from '../gruppiSlice';
import { identitaLocaleDisponibile } from '../identitaLocaleSlice';
import {
  selectElencoChatOrdinato,
  selectElencoConversazioni,
  selectElencoGruppi,
  selectSendingAlbumScopeId,
  selectTotalUnread,
} from '../selectors';
import { createTestStore } from '../store';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const CAROL_ID = parseTacitusId('4G4DX-6P175-0PJ6E-Q37T0-Q94YJC');
const DAVE_ID = parseTacitusId('7G7DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_B_ID = parseGroupId('6G6DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('selettori memoizzati hot-path', () => {
  it('evita la ricomputazione di selectElencoConversazioni, selectElencoGruppi e selectTotalUnread durante la digitazione della bozza', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    store.dispatch(
      gruppoCreato({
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
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    const initialConvList = selectElencoConversazioni(store.getState());
    const initialGroupList = selectElencoGruppi(store.getState());
    const initialUnread = selectTotalUnread(store.getState());
    const convRecomputationsBefore = selectElencoConversazioni.recomputations();
    const groupRecomputationsBefore = selectElencoGruppi.recomputations();
    const unreadRecomputationsBefore = selectTotalUnread.recomputations();

    // When: 10 pressioni di tasto su bozza contatto e bozza gruppo
    for (let i = 1; i <= 10; i += 1) {
      store.dispatch(bozzaAggiornata({ tacitusId: BOB_ID, bozza: `c${i}` }));
      store.dispatch(
        bozzaGruppoAggiornata({ groupId: GROUP_ID, bozza: `g${i}` }),
      );
      expect(selectElencoConversazioni(store.getState())).toBe(initialConvList);
      expect(selectElencoGruppi(store.getState())).toBe(initialGroupList);
      expect(selectTotalUnread(store.getState())).toBe(initialUnread);
    }

    // Then: zero ricomputazioni dei combiner sui tasti bozza
    expect(selectElencoConversazioni.recomputations()).toBe(
      convRecomputationsBefore,
    );
    expect(selectElencoGruppi.recomputations()).toBe(groupRecomputationsBefore);
    expect(selectTotalUnread.recomputations()).toBe(unreadRecomputationsBefore);
  });

  it('memoizza selectSendingAlbumScopeId su state.album.anteprime', () => {
    // Given
    const store = createTestStore();
    expect(selectSendingAlbumScopeId(store.getState())).toBeUndefined();
    const before = selectSendingAlbumScopeId.recomputations();

    // When: azione non correlata
    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    expect(selectSendingAlbumScopeId(store.getState())).toBeUndefined();
    expect(selectSendingAlbumScopeId.recomputations()).toBe(before);

    // When: invio album attivo su BOB_ID
    store.dispatch(
      anteprimaAlbumAggiornata({
        tacitusId: BOB_ID,
        anteprima: { fotoIds: ['f1'], preparazione: false, invio: true },
      }),
    );
    expect(selectSendingAlbumScopeId(store.getState())).toBe(BOB_ID);
  });

  it('ordina selectElencoChatOrdinato con fissate sopra recenti per ultimoMessaggioIl DESC, tie-breaker stabile e zero ricomputazioni su bozza', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
    store.dispatch(
      contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: CAROL_ID,
        nickname: 'carol',
        online: true,
      }),
    );
    store.dispatch(intentoDiContattoCreato(DAVE_ID));
    const buildGroup = (
      groupId: ReturnType<typeof parseGroupId>,
      nome: string,
    ) => ({
      groupId,
      nome,
      creatoreId: ALICE_ID,
      stato: 'attivo' as const,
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
    });
    store.dispatch(gruppoCreato(buildGroup(GROUP_ID, 'Squadra')));
    store.dispatch(gruppoCreato(buildGroup(GROUP_B_ID, 'Progetto')));

    // Then: senza messaggi, gruppi prima dei contatti in ordine di inserimento; gli intenti sono esclusi
    const emptyOrder = selectElencoChatOrdinato(store.getState());
    expect(emptyOrder.fissate).toEqual([]);
    expect(emptyOrder.recenti.map(v => v.chiave)).toEqual([
      chiaveChatGruppo(GROUP_ID),
      chiaveChatGruppo(GROUP_B_ID),
      chiaveChatContatto(BOB_ID),
      chiaveChatContatto(CAROL_ID),
    ]);

    // When: scambio messaggi (inviati e ricevuti) su contatti e gruppi
    store.dispatch(
      messaggioInviato({
        tacitusId: CAROL_ID,
        messaggio: {
          id: 'm-carol-1',
          direzione: 'inviato',
          testo: 'ciao carol',
          creatoIl: 2_000,
        },
      }),
    );
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId: GROUP_B_ID,
        messaggio: {
          id: 'gm-b-1',
          mittenteId: BOB_ID,
          mittenteNickname: 'bob',
          direzione: 'ricevuto',
          testo: 'update progetto',
          creatoIl: 4_000,
        },
      }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: BOB_ID,
        messaggio: {
          id: 'm-bob-1',
          direzione: 'ricevuto',
          testo: 'ciao bob',
          creatoIl: 3_000,
        },
      }),
    );

    // Then: ordinamento unificato per ultimoMessaggioIl DESC
    const byRecency = selectElencoChatOrdinato(store.getState());
    expect(byRecency.recenti.map(v => [v.chiave, v.ultimoMessaggioIl])).toEqual(
      [
        [chiaveChatGruppo(GROUP_B_ID), 4_000],
        [chiaveChatContatto(BOB_ID), 3_000],
        [chiaveChatContatto(CAROL_ID), 2_000],
        [chiaveChatGruppo(GROUP_ID), 0],
      ],
    );

    // When: fissa Carol e Squadra e li riordina; poi invia messaggio più recente in Progetto
    store.dispatch(
      chatFissataAlternata({
        chiave: chiaveChatContatto(CAROL_ID),
        aggiornatoIl: 100,
      }),
    );
    store.dispatch(
      chatFissataAlternata({
        chiave: chiaveChatGruppo(GROUP_ID),
        aggiornatoIl: 200,
      }),
    );
    store.dispatch(
      chatFissateRiordinate({
        chiave: chiaveChatContatto(CAROL_ID),
        nuovoIndice: 0,
        aggiornatoIl: 300,
      }),
    );
    store.dispatch(
      messaggioGruppoInviato({
        groupId: GROUP_B_ID,
        messaggio: {
          id: 'gm-b-2',
          mittenteId: ALICE_ID,
          mittenteNickname: 'alice',
          direzione: 'inviato',
          testo: 'nuovissimo',
          creatoIl: 9_000,
        },
      }),
    );

    // Then: fissate restano sopra recenti nell'ordine dell'utente
    const ordered = selectElencoChatOrdinato(store.getState());
    expect(ordered.fissate.map(v => [v.chiave, v.fissata])).toEqual([
      [chiaveChatContatto(CAROL_ID), true],
      [chiaveChatGruppo(GROUP_ID), true],
    ]);
    expect(
      ordered.recenti.map(v => [v.chiave, v.fissata, v.ultimoMessaggioIl]),
    ).toEqual([
      [chiaveChatGruppo(GROUP_B_ID), false, 9_000],
      [chiaveChatContatto(BOB_ID), false, 3_000],
    ]);

    // When: digitazione bozza (10 tasti su contatto e gruppo) -> stabilità referenziale totale
    const recomputationsBefore = selectElencoChatOrdinato.recomputations();
    for (let i = 1; i <= 10; i += 1) {
      store.dispatch(bozzaAggiornata({ tacitusId: BOB_ID, bozza: `b${i}` }));
      store.dispatch(
        bozzaGruppoAggiornata({ groupId: GROUP_B_ID, bozza: `gb${i}` }),
      );
      expect(selectElencoChatOrdinato(store.getState())).toBe(ordered);
    }

    // Then: zero ricomputazioni su bozza
    expect(selectElencoChatOrdinato.recomputations()).toBe(
      recomputationsBefore,
    );
  });
});

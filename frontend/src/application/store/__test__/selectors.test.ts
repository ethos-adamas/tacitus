import { describe, expect, it } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { anteprimaAlbumAggiornata } from '../albumSlice';
import { bozzaAggiornata } from '../conversazioniSlice';
import { contattoAssociato } from '../eventi';
import { bozzaGruppoAggiornata, gruppoCreato } from '../gruppiSlice';
import { identitaLocaleDisponibile } from '../identitaLocaleSlice';
import {
  selectElencoConversazioni,
  selectElencoGruppi,
  selectSendingAlbumScopeId,
  selectTotalUnread,
} from '../selectors';
import { createTestStore } from '../store';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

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
});

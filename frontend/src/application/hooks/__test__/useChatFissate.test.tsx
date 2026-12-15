import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it } from 'vitest';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { chatFissateCaricate } from '../../store/chatFissateSlice';
import { bozzaAggiornata } from '../../store/conversazioniSlice';
import { contattoAssociato, messaggioRicevuto } from '../../store/eventi';
import { gruppoCreato } from '../../store/gruppiSlice';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import { createTestStore } from '../../store/store';
import {
  useAzioniChatFissate,
  useChatFissate,
  useStatoChatFissata,
} from '../useChatFissate';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const CAROL_ID = parseTacitusId('4G4DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

const setupStore = () => {
  const store = createTestStore();
  store.dispatch(
    identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
  );
  store.dispatch(
    contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
  );
  store.dispatch(
    contattoAssociato({ tacitusId: CAROL_ID, nickname: 'carol', online: true }),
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
  return store;
};

describe('useChatFissate', () => {
  afterEach(() => {
    cleanup();
  });

  it('espone fissate, recenti, isChatFissata, alternaFissaChat e riordinaChatFissate mantenendo riferimenti stabili sulle bozze', () => {
    // Given
    const store = setupStore();
    store.dispatch(
      messaggioRicevuto({
        tacitusId: BOB_ID,
        messaggio: {
          id: 'm-bob',
          direzione: 'ricevuto',
          testo: 'ciao',
          creatoIl: 5_000,
        },
      }),
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    const kGroup = chiaveChatGruppo(GROUP_ID);

    // When: monta useChatFissate
    const { result } = renderHook(() => useChatFissate(), { wrapper });

    // Then: nessuna chat fissata, recenti con Bob in cima
    expect(result.current.chatFissate).toEqual([]);
    expect(result.current.fissate).toEqual([]);
    expect(result.current.recenti.map(v => v.chiave)).toEqual([
      kBob,
      kGroup,
      kCarol,
    ]);
    expect(result.current.isChatFissata(kCarol)).toBe(false);

    // When: fissa Carol e Gruppo, poi riordina Carol in testa
    act(() => {
      result.current.alternaFissaChat(kCarol);
      result.current.alternaFissaChat(kGroup);
    });
    expect(result.current.chatFissate).toEqual([kGroup, kCarol]);
    expect(result.current.fissate.map(v => v.chiave)).toEqual([kGroup, kCarol]);
    expect(result.current.recenti.map(v => v.chiave)).toEqual([kBob]);
    expect(result.current.isChatFissata(kCarol)).toBe(true);

    act(() => {
      result.current.riordinaChatFissate(kCarol, 0);
    });
    expect(result.current.fissate.map(v => v.chiave)).toEqual([kCarol, kGroup]);

    // When: digitazione bozza su Bob -> i riferimenti fissate e recenti restano identici
    const fissateBefore = result.current.fissate;
    const recentiBefore = result.current.recenti;
    act(() => {
      store.dispatch(
        bozzaAggiornata({ tacitusId: BOB_ID, bozza: 'sto scrivendo' }),
      );
    });
    expect(result.current.fissate).toBe(fissateBefore);
    expect(result.current.recenti).toBe(recentiBefore);

    // When: rimuove pin da Carol -> torna tra le recenti
    act(() => {
      result.current.alternaFissaChat(kCarol);
    });
    expect(result.current.isChatFissata(kCarol)).toBe(false);
    expect(result.current.fissate.map(v => v.chiave)).toEqual([kGroup]);
    expect(result.current.recenti.map(v => v.chiave)).toEqual([kBob, kCarol]);
  });

  it('useStatoChatFissata e useAzioniChatFissate isolano i re-render per i dialoghi impostazioni', () => {
    // Given
    const store = setupStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    let bobRenderCount = 0;

    const { result: bobStatus } = renderHook(
      () => {
        bobRenderCount += 1;
        return useStatoChatFissata(kBob);
      },
      { wrapper },
    );
    const { result: actions } = renderHook(() => useAzioniChatFissate(), {
      wrapper,
    });
    expect(bobStatus.current.fissata).toBe(false);
    const rendersBefore = bobRenderCount;

    // When: cambia un altro contatto (pin di Carol + nuovo messaggio su Carol)
    act(() => {
      actions.current.alternaFissaChat(kCarol);
      store.dispatch(
        messaggioRicevuto({
          tacitusId: CAROL_ID,
          messaggio: {
            id: 'm-carol',
            direzione: 'ricevuto',
            testo: 'hey',
            creatoIl: 6_000,
          },
        }),
      );
    });

    // Then: useStatoChatFissata(kBob) non si ri-renderizza
    expect(bobRenderCount).toBe(rendersBefore);

    // When: alterna Bob direttamente
    act(() => {
      bobStatus.current.alternaFissaChat();
    });

    // Then
    expect(bobStatus.current.fissata).toBe(true);
    expect(bobRenderCount).toBe(rendersBefore + 1);
  });

  it('riordinaChatFissate gestisce correttamente lo spostamento su/giù anche con chiavi orfane in state.chatFissate.ordine', () => {
    // Given: chatFissate contiene una chiave orfana in testa seguita da Bob e Carol visibili
    const store = setupStore();
    const kOrphan = chiaveChatGruppo(
      parseGroupId('7G7DX-6P175-0PJ6E-Q37T0-Q94YJC'),
    );
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    store.dispatch(
      chatFissateCaricate({
        ordine: [kOrphan, kBob, kCarol],
        aggiornatoIl: 1_000,
      }),
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useChatFissate(), { wrapper });
    expect(result.current.fissate.map(v => v.chiave)).toEqual([kBob, kCarol]);

    // When: trascina Bob (indice visibile 0) alla posizione visibile 1
    act(() => {
      result.current.riordinaChatFissate(kBob, 1);
    });

    // Then: Bob e Carol si scambiano preservando kOrphan
    expect(result.current.fissate.map(v => v.chiave)).toEqual([kCarol, kBob]);
    expect(result.current.chatFissate).toEqual([kOrphan, kCarol, kBob]);

    // When: riporta Bob (ora indice visibile 1) alla posizione visibile 0
    act(() => {
      result.current.riordinaChatFissate(kBob, 0);
    });

    // Then
    expect(result.current.fissate.map(v => v.chiave)).toEqual([kBob, kCarol]);
    expect(result.current.chatFissate).toEqual([kOrphan, kBob, kCarol]);
  });
});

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
import { bozzaAggiornata } from '../../store/conversazioniSlice';
import { contattoAssociato, messaggioRicevuto } from '../../store/eventi';
import { gruppoCreato } from '../../store/gruppiSlice';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import { createTestStore } from '../../store/store';
import {
  useAzioniChatArchiviate,
  useChatArchiviate,
  useStatoChatArchiviata,
} from '../useChatArchiviate';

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

describe('useChatArchiviate', () => {
  afterEach(() => {
    cleanup();
  });

  it('espone archiviate, riepilogo, preferenza e azioni con stabilità referenziale sulle bozze', () => {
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
    const kGroup = chiaveChatGruppo(GROUP_ID);

    // When
    const { result } = renderHook(() => useChatArchiviate(), { wrapper });

    // Then: iniziale vuoto
    expect(result.current.chatArchiviate).toEqual([]);
    expect(result.current.archiviate).toEqual([]);
    expect(result.current.rimuoviAllArrivoMessaggio).toBe(true);
    expect(result.current.archivioAperto).toBe(false);
    expect(result.current.riepilogo.count).toBe(0);

    // When: archivia Bob e Gruppo, apre vista archivio e disattiva rimozione su messaggio
    act(() => {
      result.current.alternaArchiviaChat(kBob);
      result.current.alternaArchiviaChat(kGroup);
      result.current.impostaVistaArchivio(true);
      result.current.impostaRimuoviSuMessaggio(false);
    });

    // Then
    expect(result.current.isChatArchiviata(kBob)).toBe(true);
    expect(result.current.archiviate.map(v => v.chiave)).toEqual([
      kBob,
      kGroup,
    ]);
    expect(result.current.riepilogo).toEqual({
      count: 2,
      anteprimaNomi: ['bob', 'Squadra'],
      nonLettiTotali: 1,
      tuttiNonLettiSilenziati: true,
    });
    expect(result.current.archivioAperto).toBe(true);
    expect(result.current.rimuoviAllArrivoMessaggio).toBe(false);

    // When: digitazione bozza -> riferimenti archiviate e riepilogo invariati
    const archiviateBefore = result.current.archiviate;
    const riepilogoBefore = result.current.riepilogo;
    act(() => {
      store.dispatch(bozzaAggiornata({ tacitusId: BOB_ID, bozza: 'draft' }));
    });
    expect(result.current.archiviate).toBe(archiviateBefore);
    expect(result.current.riepilogo).toBe(riepilogoBefore);

    // When: rimuove Bob dall'archivio
    act(() => {
      result.current.rimuoviDaArchivio(kBob);
    });
    expect(result.current.isChatArchiviata(kBob)).toBe(false);
    expect(result.current.archiviate.map(v => v.chiave)).toEqual([kGroup]);
  });

  it('useStatoChatArchiviata isola i re-render per una singola chat', () => {
    // Given
    const store = setupStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const kBob = chiaveChatContatto(BOB_ID);
    const kCarol = chiaveChatContatto(CAROL_ID);
    let bobRenders = 0;

    const { result: bobStatus } = renderHook(
      () => {
        bobRenders += 1;
        return useStatoChatArchiviata(kBob);
      },
      { wrapper },
    );
    const { result: actions } = renderHook(() => useAzioniChatArchiviate(), {
      wrapper,
    });
    expect(bobStatus.current.archiviata).toBe(false);
    const rendersBefore = bobRenders;

    // When: archivia un altro contatto (Carol)
    act(() => {
      actions.current.alternaArchiviaChat(kCarol);
    });

    // Then: Bob non si ri-renderizza
    expect(bobRenders).toBe(rendersBefore);

    // When: alterna Bob direttamente
    act(() => {
      bobStatus.current.alternaArchiviaChat();
    });
    expect(bobStatus.current.archiviata).toBe(true);
    expect(bobRenders).toBe(rendersBefore + 1);
  });
});

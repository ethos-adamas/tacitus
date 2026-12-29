import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import * as searchModule from '../../../infrastructure/search/messageSearchIndex';
import { conversazioniCaricate } from '../../store/conversazioniSlice';
import { contattoAssociato, messaggioRicevuto } from '../../store/eventi';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import { createTestStore } from '../../store/store';
import { useRicercaGlobale, useRicercaInChat } from '../useRicercaMessaggi';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('useRicercaMessaggi hooks', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('non invoca syncChats sui cambi di sola query in useRicercaGlobale e useRicercaInChat e aggiorna incrementalmente su nuovi messaggi', () => {
    // Given
    const syncCalls: number[] = [];
    const realCreate = searchModule.createMessageSearchIndex;
    vi.spyOn(searchModule, 'createMessageSearchIndex').mockImplementation(
      () => {
        const real = realCreate();
        return {
          ...real,
          syncChats: chats => {
            syncCalls.push(chats.length);
            real.syncChats(chats);
          },
        };
      },
    );

    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
    );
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
                id: 'm1',
                direzione: 'ricevuto',
                testo: 'Primo messaggio alfa',
                creatoIl: 1_000,
              },
            ],
          },
        },
      }),
    );

    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );

    const globalHook = renderHook(
      ({ query }: { query: string }) => useRicercaGlobale(query, true),
      { initialProps: { query: 'alfa' }, wrapper },
    );

    const initialMessages =
      store.getState().conversazioni.perContatto[BOB_ID].messaggi;
    const chatHook = renderHook(
      ({ query, msgs }: { query: string; msgs: typeof initialMessages }) =>
        useRicercaInChat(BOB_ID, 'contatto', 'bob', msgs, query, true),
      { initialProps: { query: 'alfa', msgs: initialMessages }, wrapper },
    );

    expect(globalHook.result.current.messageHits.map(h => h.messageId)).toEqual(
      ['m1'],
    );
    expect(chatHook.result.current.hits.map(h => h.messageId)).toEqual(['m1']);
    const syncCountAfterMount = syncCalls.length;

    // When: cambia solo la query più volte
    globalHook.rerender({ query: 'alf' });
    globalHook.rerender({ query: 'messaggio' });
    chatHook.rerender({ query: 'messaggio', msgs: initialMessages });
    chatHook.rerender({ query: 'primo', msgs: initialMessages });

    // Then: nessuna chiamata aggiuntiva a syncChats sui cambi di sola query
    expect(syncCalls.length).toBe(syncCountAfterMount);
    expect(globalHook.result.current.messageHits.map(h => h.messageId)).toEqual(
      ['m1'],
    );
    expect(chatHook.result.current.hits.map(h => h.messageId)).toEqual(['m1']);

    // When: arriva un nuovo messaggio in coda
    act(() => {
      store.dispatch(
        messaggioRicevuto({
          tacitusId: BOB_ID,
          messaggio: {
            id: 'm2',
            direzione: 'ricevuto',
            testo: 'Secondo messaggio beta',
            creatoIl: 2_000,
          },
        }),
      );
    });
    const updatedMessages =
      store.getState().conversazioni.perContatto[BOB_ID].messaggi;
    globalHook.rerender({ query: 'beta' });
    chatHook.rerender({ query: 'beta', msgs: updatedMessages });

    // Then: trova il nuovo messaggio
    expect(globalHook.result.current.messageHits.map(h => h.messageId)).toEqual(
      ['m2'],
    );
    expect(chatHook.result.current.hits.map(h => h.messageId)).toEqual(['m2']);
  });
});

it('rimuove il vecchio testo dall’indice globale e della chat anche con modifica e nuovo messaggio nello stesso aggiornamento', () => {
  // Given
  const store = createTestStore();
  const first = {
    id: 'm1',
    direzione: 'ricevuto' as const,
    testo: 'primo',
    creatoIl: 1,
  };
  const middle = { ...first, id: 'm2', testo: 'vecchio', creatoIl: 2 };
  const last = { ...first, id: 'm3', testo: 'ultimo', creatoIl: 3 };
  const chat = {
    tacitusId: BOB_ID,
    bozza: '',
    nonLetti: 0,
    messaggi: [first, middle, last],
  };
  store.dispatch(
    contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
  );
  store.dispatch(conversazioniCaricate({ perContatto: { [BOB_ID]: chat } }));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  const hook = renderHook(
    ({ query, messages }) => ({
      global: useRicercaGlobale(query, true).messageHits,
      local: useRicercaInChat(BOB_ID, 'contatto', 'Bob', messages, query, true)
        .hits,
    }),
    { wrapper, initialProps: { query: 'vecchio', messages: chat.messaggi } },
  );

  // When
  const messages = [
    first,
    { ...middle, testo: 'sostituito', modificatoIl: 8 },
    last,
    { ...first, id: 'm4', creatoIl: 9 },
  ];
  act(() => {
    store.dispatch(
      conversazioniCaricate({
        perContatto: { [BOB_ID]: { ...chat, messaggi: messages } },
      }),
    );
  });
  hook.rerender({ query: 'vecchio', messages });
  const stale = hook.result.current;
  hook.rerender({ query: 'sostituito', messages });

  // Then
  expect(stale).toEqual({ global: [], local: [] });
  expect(hook.result.current.global.map(hit => hit.messageId)).toEqual(['m2']);
  expect(hook.result.current.local.map(hit => hit.messageId)).toEqual(['m2']);
  hook.unmount();
});

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bozzaAggiornata } from '../../../application/store/conversazioniSlice';
import {
  contattoAssociato,
  relayConnesso,
  relayDisconnesso,
  sessioneSicuraStabilita,
} from '../../../application/store/eventi';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import ConversationList from '../ConversationList';

const { useRicercaGlobaleSpy } = vi.hoisted(() => ({
  useRicercaGlobaleSpy: vi.fn(),
}));

vi.mock('../../../application/hooks/useRicercaMessaggi', async () => {
  const actual = await vi.importActual<
    typeof import('../../../application/hooks/useRicercaMessaggi')
  >('../../../application/hooks/useRicercaMessaggi');
  return {
    ...actual,
    useRicercaGlobale: (
      ...args: Parameters<typeof actual.useRicercaGlobale>
    ) => {
      useRicercaGlobaleSpy(...args);
      return actual.useRicercaGlobale(...args);
    },
  };
});

const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('ConversationList render & listener isolation', () => {
  afterEach(() => {
    cleanup();
    useRicercaGlobaleSpy.mockReset();
    vi.restoreAllMocks();
  });

  it('non monta GlobalSearchPanel finché la ricerca globale resta chiusa, anche durante la digitazione in chat', () => {
    // Given: una lista conversazioni con un contatto attivo
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'bob', online: true }),
    );
    store.dispatch(sessioneSicuraStabilita(bobId));

    // When: monta ConversationList con ricerca chiusa e digita più caratteri nella bozza della chat
    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );
    act(() => {
      store.dispatch(bozzaAggiornata({ tacitusId: bobId, bozza: 'c' }));
      store.dispatch(bozzaAggiornata({ tacitusId: bobId, bozza: 'ci' }));
      store.dispatch(bozzaAggiornata({ tacitusId: bobId, bozza: 'ciao' }));
    });

    // Then: GlobalSearchPanel e useRicercaGlobale non sono mai stati montati né invocati
    expect(useRicercaGlobaleSpy).not.toHaveBeenCalled();

    // When: l'utente apre la ricerca globale
    fireEvent.click(
      screen.getByRole('button', { name: 'Cerca in tutte le chat' }),
    );

    // Then: ora GlobalSearchPanel è montato e useRicercaGlobale viene invocato
    expect(useRicercaGlobaleSpy).toHaveBeenCalled();
    expect(
      screen.getByRole('searchbox', { name: 'Cerca in tutte le chat' }),
    ).toBeDefined();

    // When: chiude la ricerca globale e digita ancora in chat
    fireEvent.click(
      screen.getByRole('button', { name: 'Chiudi ricerca globale' }),
    );
    useRicercaGlobaleSpy.mockClear();
    act(() => {
      store.dispatch(bozzaAggiornata({ tacitusId: bobId, bozza: 'ciao!' }));
    });

    // Then: smontato di nuovo -> 0 invocazioni
    expect(useRicercaGlobaleSpy).not.toHaveBeenCalled();
  });

  it('memoizza conversazioni evitando di staccare e riattaccare il listener hashchange ad ogni render', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'bob', online: true }),
    );
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    render(
      <Provider store={store}>
        <ConversationList />
      </Provider>,
    );
    const initialHashAdds = addSpy.mock.calls.filter(
      call => call[0] === 'hashchange',
    ).length;
    expect(initialHashAdds).toBe(1);
    addSpy.mockClear();
    removeSpy.mockClear();

    // When: lo stato della connessione cambia e fa ri-renderizzare ConversationList senza cambiare voci
    act(() => {
      store.dispatch(relayConnesso());
      store.dispatch(relayDisconnesso());
      store.dispatch(relayConnesso());
    });

    // Then: il listener hashchange non viene mai rimosso né ri-registrato
    expect(
      addSpy.mock.calls.filter(call => call[0] === 'hashchange'),
    ).toHaveLength(0);
    expect(
      removeSpy.mock.calls.filter(call => call[0] === 'hashchange'),
    ).toHaveLength(0);
  });
});

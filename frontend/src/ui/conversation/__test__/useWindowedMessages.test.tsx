import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  conversazioneSelezionata,
  conversazioniCaricate,
} from '../../../application/store/conversazioniSlice';
import {
  contattoAssociato,
  relayConnesso,
  sessioneSicuraStabilita,
} from '../../../application/store/eventi';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { createTestStore } from '../../../application/store/store';
import type { Messaggio } from '../../../domain/messaggi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  clearChatScrollPositions,
  saveChatScrollPosition,
} from '../../../infrastructure/layout/chatScrollPositions';
import Conversation from '../Conversation';
import {
  INITIAL_WINDOW_SIZE,
  MAX_WINDOW_SIZE,
  WINDOW_LOAD_STEP,
} from '../useWindowedMessages';

const { loadAlbum } = vi.hoisted(() => ({ loadAlbum: vi.fn() }));

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  loadAlbum,
  saveAlbum: vi.fn(),
  deleteAlbum: vi.fn(),
  deleteConversationAlbums: vi.fn(),
  saveSnapshot: vi.fn(),
  loadSnapshot: vi.fn(),
  clearLocalState: vi.fn(),
}));
vi.mock('../../../infrastructure/identity/identitaLocaleCorrente', () => ({
  leggiIdentitaLocale: vi.fn(() => ({ provider: 'browser' })),
}));

const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

const buildLargeHistory = (count: number): Messaggio[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `msg-${index}`,
    direzione: index % 2 === 0 ? 'ricevuto' : 'inviato',
    testo: `Messaggio numero ${index}`,
    creatoIl: 1_700_000_000_000 + index * 1000,
    ...(index % 40 === 0 ? { album: { id: `album-${index}`, count: 1 } } : {}),
  }));

const mountConversationWithMessages = (messages: Messaggio[]) => {
  const store = createTestStore();
  store.dispatch(
    identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
  );
  store.dispatch(relayConnesso());
  store.dispatch(
    contattoAssociato({
      tacitusId: bobId,
      nickname: 'Bob',
      online: true,
      peerFeatures: ['reconnect_receipt', 'groups', 'offline_delivery'],
    }),
  );
  store.dispatch(sessioneSicuraStabilita(bobId));
  store.dispatch(
    conversazioniCaricate({
      perContatto: {
        [bobId]: {
          tacitusId: bobId,
          messaggi: messages,
          bozza: '',
          nonLetti: 0,
        },
      },
    }),
  );
  store.dispatch(conversazioneSelezionata(bobId));
  return render(
    <Provider store={store}>
      <Conversation />
    </Provider>,
  );
};

describe('Windowed lazy loading in Conversation', () => {
  afterEach(() => {
    cleanup();
    clearChatScrollPositions();
    loadAlbum.mockReset();
  });

  it('monta solo la finestra iniziale (<= 60 messaggi) all apertura di una chat con 2240 messaggi e carica solo gli album visibili', async () => {
    // Given: una conversazione molto lunga (2240 messaggi e 56 album distribuiti nella cronologia)
    const messages = buildLargeHistory(2240);
    loadAlbum.mockResolvedValue(['data:image/webp;base64,PHOTO']);

    // When: si apre la conversazione
    mountConversationWithMessages(messages);

    // Then: nel DOM sono montati al massimo INITIAL_WINDOW_SIZE messaggi (apertura istantanea)
    const renderedArticles = document.querySelectorAll(
      'article[data-message-id]',
    );
    expect(renderedArticles).toHaveLength(INITIAL_WINDOW_SIZE);
    expect(renderedArticles[0].getAttribute('data-message-id')).toBe(
      `msg-${2240 - INITIAL_WINDOW_SIZE}`,
    );
    expect(
      renderedArticles[renderedArticles.length - 1].getAttribute(
        'data-message-id',
      ),
    ).toBe('msg-2239');

    // Then: vengono caricati da IndexedDB solo gli album nella finestra visibile (<= 2), non tutti i 56
    await waitFor(() => {
      expect(loadAlbum.mock.calls.length).toBeGreaterThan(0);
    });
    expect(loadAlbum.mock.calls.length).toBeLessThanOrEqual(2);
    expect(
      screen.getByRole('button', { name: 'Carica messaggi precedenti' }),
    ).toBeDefined();
  });

  it('carica messaggi precedenti a blocchi mantenendo il DOM sotto il tetto MAX_WINDOW_SIZE', () => {
    // Given: conversazione con 500 messaggi
    const messages = buildLargeHistory(500);
    loadAlbum.mockResolvedValue(['data:image/webp;base64,PHOTO']);
    mountConversationWithMessages(messages);

    // When: carica più volte blocchi precedenti fino a superare MAX_WINDOW_SIZE
    for (let step = 0; step < 5; step += 1) {
      fireEvent.click(
        screen.getByRole('button', { name: 'Carica messaggi precedenti' }),
      );
    }

    // Then: il numero di messaggi montati resta sempre limitato a MAX_WINDOW_SIZE
    const renderedArticles = document.querySelectorAll(
      'article[data-message-id]',
    );
    expect(renderedArticles.length).toBeLessThanOrEqual(MAX_WINDOW_SIZE);
    expect(renderedArticles.length).toBe(MAX_WINDOW_SIZE);
    // And: il primo messaggio montato è avanzato indietro di 5 * WINDOW_LOAD_STEP
    expect(renderedArticles[0].getAttribute('data-message-id')).toBe(
      `msg-${500 - INITIAL_WINDOW_SIZE - 5 * WINDOW_LOAD_STEP}`,
    );
    // And: essendo stati tagliati i messaggi più recenti, compare il controllo per scendere
    expect(
      screen.getByRole('button', { name: 'Carica messaggi successivi' }),
    ).toBeDefined();
  });

  it('inizializza la finestra attorno al messaggio salvato nella posizione di lettura senza montare l intera chat', () => {
    // Given: una chat da 1000 messaggi con posizione salvata sul messaggio 250
    const messages = buildLargeHistory(1000);
    loadAlbum.mockResolvedValue(['data:image/webp;base64,PHOTO']);
    saveChatScrollPosition(bobId, {
      atBottom: false,
      scrollTop: 5000,
      anchorMessageId: 'msg-250',
      anchorOffset: 12,
      lastSeenMessageId: 'msg-999',
    });

    // When: si riapre la chat
    mountConversationWithMessages(messages);

    // Then: monta una finestra di 60 messaggi centrata su msg-250
    const renderedArticles = document.querySelectorAll(
      'article[data-message-id]',
    );
    expect(renderedArticles).toHaveLength(INITIAL_WINDOW_SIZE);
    expect(
      document.querySelector('article[data-message-id="msg-250"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('article[data-message-id="msg-999"]'),
    ).toBeNull();
  });

  it('permette di saltare tramite ricerca a un messaggio molto vecchio fuori finestra centrando subito la finestra', async () => {
    // Given: chat da 1000 messaggi con parola unica sul messaggio #12
    const messages = buildLargeHistory(1000);
    messages[12] = {
      ...messages[12],
      testo: 'parola-univoca-vecchissima',
    };
    loadAlbum.mockResolvedValue(['data:image/webp;base64,PHOTO']);
    mountConversationWithMessages(messages);

    // Precondizione: msg-12 non è montato inizialmente
    expect(
      document.querySelector('article[data-message-id="msg-12"]'),
    ).toBeNull();

    // When: si apre la ricerca in chat e si cerca la parola del messaggio #12
    fireEvent.click(
      screen.getByRole('button', { name: 'Cerca nella conversazione' }),
    );
    fireEvent.change(
      screen.getByRole('searchbox', { name: 'Cerca nella conversazione' }),
      { target: { value: 'parola-univoca-vecchissima' } },
    );

    // Then: la finestra si ricentra attorno a msg-12 e lo evidenzia senza montare tutti i 1000 messaggi
    await waitFor(() => {
      const target = document.querySelector(
        'article[data-message-id="msg-12"]',
      );
      expect(target).not.toBeNull();
      expect(target?.className).toContain('message-highlighted');
    });
    expect(
      document.querySelectorAll('article[data-message-id]').length,
    ).toBeLessThanOrEqual(INITIAL_WINDOW_SIZE);
  });
});

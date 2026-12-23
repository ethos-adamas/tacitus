import { createRef } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { richiestaContattoRicevuta } from '../../../application/store/eventi';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  ConversationShell,
  type ConversationShellTimeline,
} from '../ConversationShell';
import { findMessageNode } from '../findMessageNode';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const makeTimeline = (
  overrides?: Partial<ConversationShellTimeline>,
): ConversationShellTimeline => ({
  messagesRef: createRef<HTMLDivElement>(),
  searchOpen: false,
  searchQuery: '',
  searchHitsCount: 0,
  boundedSearchIndex: 0,
  searchFocusTrigger: 0,
  openSearch: vi.fn(),
  closeSearch: vi.fn(),
  handleSearchQueryChange: vi.fn(),
  handleSearchPrevious: vi.fn(),
  handleSearchNext: vi.fn(),
  hasOlder: false,
  hasNewer: false,
  loadOlder: vi.fn(),
  loadNewer: vi.fn(),
  showScrollToBottom: false,
  newMessagesCount: 0,
  jumpToBottom: vi.fn(),
  activeTarget: undefined,
  closeMenu: vi.fn(),
  handleBackdropClick: vi.fn(),
  photos: [],
  selectedIndex: -1,
  showPhoto: vi.fn(),
  closePhoto: vi.fn(),
  ...overrides,
});

describe('ConversationShell', () => {
  it('renderizza fascia intestazione, controlli finestra cronologia, barra di ricerca, jump stack e slot compositore', () => {
    // Given
    const onBack = vi.fn();
    const onJumpUnreadReaction = vi.fn();
    const timeline = makeTimeline({
      searchOpen: true,
      searchQuery: 'ciao',
      searchHitsCount: 2,
      hasOlder: true,
      hasNewer: true,
      showScrollToBottom: true,
      newMessagesCount: 3,
    });

    // When
    const { container } = render(
      <ConversationShell
        headerField={2}
        onBack={onBack}
        avatar="A"
        titleTrigger={<button type="button">Alice</button>}
        subtitle={
          <small className="contact-state sessione-sicura">Online</small>
        }
        settingsTrigger={<button type="button">Opzioni</button>}
        emptyText="Vuoto"
        isEmpty={false}
        timeline={timeline}
        unreadReactionCount={1}
        onJumpUnreadReaction={onJumpUnreadReaction}
        history={<article data-message-id="m-1">Messaggio</article>}
        contextMenu={{
          theme: 'light',
          onReact: vi.fn(),
          onReply: vi.fn(),
        }}
        composerPrefix={<p role="status">Banner</p>}
        composer={<div>Compositore</div>}
      />,
    );

    // Then: struttura DOM coerente con tutti gli slot e i pulsanti funzionanti
    const header = container.querySelector('.conversation-title');
    expect(header?.getAttribute('data-field')).toBe('2');
    expect(screen.getByText('Messaggio')).toBeDefined();
    expect(screen.getByText('Banner')).toBeDefined();
    expect(screen.getByText('Compositore')).toBeDefined();
    expect(screen.getByRole('searchbox')).toBeDefined();

    fireEvent.click(
      screen.getByRole('button', { name: 'Torna alle conversazioni' }),
    );
    expect(onBack).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole('button', { name: 'Carica messaggi precedenti' }),
    );
    expect(timeline.loadOlder).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole('button', { name: 'Carica messaggi successivi' }),
    );
    expect(timeline.loadNewer).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole('button', { name: 'Cerca nella conversazione' }),
    );
    expect(timeline.openSearch).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole('button', { name: /Vai ai nuovi messaggi/i }),
    );
    expect(timeline.jumpToBottom).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /reazion/i }));
    expect(onJumpUnreadReaction).toHaveBeenCalledTimes(1);
  });

  it('registra onReply su timeline e inoltra clickedPhotoIndex e handleCopyFocusedImage a MessageContextMenu', () => {
    // Given
    const registerReplyHandler = vi.fn();
    const handleCopyFocusedImage = vi.fn();
    const onReply = vi.fn();
    const albumMessage = {
      id: 'm-album',
      direzione: 'ricevuto' as const,
      testo: '',
      creatoIl: 1_700_000_000_000,
      album: { id: 'alb-1', count: 2 },
    };
    const timeline = makeTimeline({
      activeTarget: {
        mode: 'desktop',
        messageId: 'm-album',
        x: 100,
        y: 120,
        openId: 1,
      },
      focusedPhotoIndex: 1,
      handleCopyFocusedImage,
      registerReplyHandler,
    });

    // When
    const { unmount } = render(
      <ConversationShell
        headerField={2}
        onBack={vi.fn()}
        avatar="A"
        titleTrigger={<button type="button">Alice</button>}
        subtitle={<small>Online</small>}
        settingsTrigger={<button type="button">Opzioni</button>}
        emptyText="Vuoto"
        isEmpty={false}
        timeline={timeline}
        history={<article data-message-id="m-album">Album</article>}
        contextMenu={{
          message: albumMessage,
          albumImages: ['blob:foto-1', 'blob:foto-2'],
          theme: 'light',
          onReact: vi.fn(),
          onReply,
        }}
        composer={<div>Compositore</div>}
      />,
    );

    // Then: registra il reply handler e Copia immagine copia la seconda foto tramite timeline
    expect(registerReplyHandler).toHaveBeenCalledWith(onReply);
    fireEvent.click(screen.getByRole('button', { name: 'Copia immagine' }));
    expect(handleCopyFocusedImage).toHaveBeenCalledWith('blob:foto-2');

    // When: smonta -> deregistra il reply handler
    unmount();
    expect(registerReplyHandler).toHaveBeenLastCalledWith(undefined);
  });

  it('renderizza lo slot callStage in .messages-area sopra pinnedBanner senza aggiungere DOM quando omesso', () => {
    // Given
    const timeline = makeTimeline();

    // When: callStage omesso
    const { container, rerender } = render(
      <ConversationShell
        headerField={2}
        onBack={vi.fn()}
        avatar="A"
        titleTrigger={<button type="button">Alice</button>}
        subtitle={<small>Online</small>}
        settingsTrigger={<button type="button">Opzioni</button>}
        pinnedBanner={<div data-testid="pinned-slot">Fissato</div>}
        emptyText="Vuoto"
        isEmpty={false}
        timeline={timeline}
        history={<article data-message-id="m-1">Messaggio</article>}
        contextMenu={{
          theme: 'light',
          onReact: vi.fn(),
          onReply: vi.fn(),
        }}
        composer={<div>Compositore</div>}
      />,
    );

    // Then: primo figlio di .messages-area è direttamente pinnedBanner
    const messagesArea = container.querySelector('.messages-area')!;
    expect(messagesArea.firstElementChild?.getAttribute('data-testid')).toBe(
      'pinned-slot',
    );

    // When: callStage valorizzato
    rerender(
      <ConversationShell
        headerField={2}
        onBack={vi.fn()}
        avatar="A"
        titleTrigger={<button type="button">Alice</button>}
        subtitle={<small>Online</small>}
        settingsTrigger={<button type="button">Opzioni</button>}
        callStage={<section data-testid="call-stage-slot">CallStage</section>}
        pinnedBanner={<div data-testid="pinned-slot">Fissato</div>}
        emptyText="Vuoto"
        isEmpty={false}
        timeline={timeline}
        history={<article data-message-id="m-1">Messaggio</article>}
        contextMenu={{
          theme: 'light',
          onReact: vi.fn(),
          onReply: vi.fn(),
        }}
        composer={<div>Compositore</div>}
      />,
    );

    // Then: callStage precede pinnedBanner dentro .messages-area
    const children = Array.from(messagesArea.children);
    expect(children[0]?.getAttribute('data-testid')).toBe('call-stage-slot');
    expect(children[1]?.getAttribute('data-testid')).toBe('pinned-slot');
  });

  it('mostra il contatore delle richieste di contatto pendenti sul pulsante Indietro mobile mantenendo aria-label stabile', () => {
    // Given
    const store = createTestStore();
    const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const timeline = makeTimeline();
    const { container } = render(
      <Provider store={store}>
        <ConversationShell
          headerField={2}
          onBack={vi.fn()}
          avatar="A"
          titleTrigger={<button type="button">Alice</button>}
          subtitle={<small>Online</small>}
          settingsTrigger={<button type="button">Opzioni</button>}
          emptyText="Vuoto"
          isEmpty={false}
          timeline={timeline}
          history={<article data-message-id="m-1">Messaggio</article>}
          contextMenu={{
            theme: 'light',
            onReact: vi.fn(),
            onReply: vi.fn(),
          }}
          composer={<div>Compositore</div>}
        />
      </Provider>,
    );

    // Then: nessun badge né descrizione screen-reader quando ci sono 0 richieste
    const backButton = screen.getByRole('button', {
      name: 'Torna alle conversazioni',
    });
    expect(container.querySelector('.back-requests-badge')).toBeNull();
    expect(backButton.getAttribute('aria-describedby')).toBeNull();

    // When: arriva una richiesta di contatto mentre la chat è aperta
    act(() => {
      store.dispatch(
        richiestaContattoRicevuta({
          tacitusId: bobId,
          nickname: 'bob',
          creatoIl: 1_700_000_000,
        }),
      );
    });

    // Then: mostra il contatore 1 sul pulsante Indietro, conserva aria-label esatta e collega la descrizione sr-only via aria-describedby
    expect(container.querySelector('.back-requests-badge')?.textContent).toBe(
      '1',
    );
    expect(backButton.getAttribute('aria-label')).toBe(
      'Torna alle conversazioni',
    );
    expect(backButton.getAttribute('title')).toContain(
      '1 richiesta di contatto',
    );
    const descId = backButton.getAttribute('aria-describedby');
    expect(descId).toBeTruthy();
    const srDesc = descId ? document.getElementById(descId) : null;
    expect(srDesc?.className).toContain('sr-only');
    expect(srDesc?.textContent).toBe(
      'Torna alle conversazioni (1 richiesta di contatto)',
    );
  });
});

describe('findMessageNode', () => {
  it('trova il nodo messaggio sia con CSS.escape sia con fallback quando CSS.escape è assente', () => {
    // Given
    const container = document.createElement('div');
    const special = document.createElement('article');
    special.dataset.messageId = 'msg:"special"[1]';
    container.appendChild(special);

    // When / Then: esecuzione standard (jsdom può avere o meno CSS.escape)
    expect(findMessageNode(container, 'msg:"special"[1]')).toBe(special);
    expect(findMessageNode(container, 'inesistente')).toBeUndefined();
    expect(findMessageNode(null, 'msg:"special"[1]')).toBeUndefined();

    // When / Then: fallback esplicito con CSS temporaneamente rimosso
    const originalCss = globalThis.CSS;
    try {
      Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        writable: true,
        value: undefined,
      });
      expect(findMessageNode(container, 'msg:"special"[1]')).toBe(special);
    } finally {
      Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        writable: true,
        value: originalCss,
      });
    }
  });
});

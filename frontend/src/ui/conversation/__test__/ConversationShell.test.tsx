import { createRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

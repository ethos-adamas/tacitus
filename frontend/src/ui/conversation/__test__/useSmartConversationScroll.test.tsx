import { useCallback, useRef, useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearChatScrollPositions,
  loadChatScrollPosition,
  saveChatScrollPosition,
} from '../../../infrastructure/layout/chatScrollPositions';
import {
  useSmartConversationScroll,
  type SmartScrollMessage,
} from '../useSmartConversationScroll';

type HarnessProps = {
  initialMessages: readonly SmartScrollMessage[];
  initialScopeKey?: string;
  initialClientHeight?: number;
  initialScrollHeight?: number;
  initialScrollTop?: number;
  onScrollToBottomSpy?: () => void;
};

const SmartScrollHarness = ({
  initialClientHeight = 500,
  initialMessages,
  initialScopeKey = 'chat-1',
  initialScrollHeight = 1000,
  initialScrollTop = 0,
  onScrollToBottomSpy,
}: HarnessProps) => {
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const metricsAttachedRef = useRef(false);
  const [messages, setMessages] = useState(initialMessages);
  const [scopeKey, setScopeKey] = useState(initialScopeKey);

  const scrollToBottom = () => {
    onScrollToBottomSpy?.();
    const container = messagesRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
  };

  const { jumpToBottom, newMessagesCount, showScrollToBottom } =
    useSmartConversationScroll({
      messagesRef,
      messages,
      scopeKey,
      scrollToBottom,
    });

  const attachMetrics = useCallback(
    (node: HTMLDivElement | null) => {
      messagesRef.current = node;
      if (node && !metricsAttachedRef.current) {
        metricsAttachedRef.current = true;
        Object.defineProperty(node, 'clientHeight', {
          configurable: true,
          value: initialClientHeight,
        });
        Object.defineProperty(node, 'scrollHeight', {
          configurable: true,
          value: initialScrollHeight,
        });
        node.scrollTop = initialScrollTop;
      }
    },
    [initialClientHeight, initialScrollHeight, initialScrollTop],
  );

  const handleAppendIncoming = () => {
    setMessages(prev => [
      ...prev,
      { id: `in-${prev.length + 1}`, direzione: 'ricevuto' },
    ]);
  };

  const handleAppendOutgoing = () => {
    setMessages(prev => [
      ...prev,
      { id: `out-${prev.length + 1}`, direzione: 'inviato' },
    ]);
  };

  const handleRollbackLast = () => {
    setMessages(prev => prev.slice(0, -1));
  };

  const handleSameMessages = () => {
    setMessages(prev => [...prev]);
  };

  const handleSwitchScope = () => {
    setScopeKey('chat-2');
    setMessages([{ id: 'other-1', direzione: 'ricevuto' }]);
  };

  return (
    <div>
      <div ref={attachMetrics} className="messages" data-testid="messages-box">
        {messages.map(message => (
          <article key={message.id} data-message-id={message.id}>
            <p>{message.id}</p>
          </article>
        ))}
      </div>
      <output data-testid="new-count">{newMessagesCount}</output>
      <output data-testid="show-scroll-btn">
        {showScrollToBottom ? 'yes' : 'no'}
      </output>
      <button type="button" onClick={jumpToBottom}>
        Jump
      </button>
      <button type="button" onClick={handleAppendIncoming}>
        Append Incoming
      </button>
      <button type="button" onClick={handleAppendOutgoing}>
        Append Outgoing
      </button>
      <button type="button" onClick={handleRollbackLast}>
        Rollback Last
      </button>
      <button type="button" onClick={handleSameMessages}>
        Same Messages
      </button>
      <button type="button" onClick={handleSwitchScope}>
        Switch Scope
      </button>
    </div>
  );
};

const setScrollHeight = (node: HTMLElement, value: number) => {
  Object.defineProperty(node, 'scrollHeight', {
    configurable: true,
    value,
  });
};

describe('useSmartConversationScroll', () => {
  beforeEach(() => {
    clearChatScrollPositions();
  });

  afterEach(() => {
    cleanup();
    clearChatScrollPositions();
    vi.restoreAllMocks();
  });

  it('scorre in fondo al mount iniziale e al cambio di scopeKey mantenendo il contatore a 0', () => {
    // Given
    const scrollSpy = vi.fn();
    render(
      <SmartScrollHarness
        initialMessages={[{ id: 'm1', direzione: 'ricevuto' }]}
        initialScrollHeight={1000}
        onScrollToBottomSpy={scrollSpy}
      />,
    );
    const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;

    // Then: scroll iniziale eseguito
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(messagesBox.scrollTop).toBe(1000);
    expect(screen.getByTestId('new-count').textContent).toBe('0');

    // When: l'utente scorre in alto, riceve un messaggio e poi cambia conversazione (scopeKey)
    messagesBox.scrollTop = 100;
    fireEvent.scroll(messagesBox);
    setScrollHeight(messagesBox, 1120);
    fireEvent.click(screen.getByRole('button', { name: 'Append Incoming' }));
    expect(screen.getByTestId('new-count').textContent).toBe('1');

    setScrollHeight(messagesBox, 900);
    fireEvent.click(screen.getByRole('button', { name: 'Switch Scope' }));

    // Then: nuovo scopeKey scorre in fondo e azzera il contatore
    expect(scrollSpy).toHaveBeenCalledTimes(2);
    expect(messagesBox.scrollTop).toBe(900);
    expect(screen.getByTestId('new-count').textContent).toBe('0');
  });

  it('auto-scorre in fondo su messaggio in ingresso quando l’utente è vicino al fondo (<= 80px)', () => {
    // Given: utente a 70px dal fondo (1000 - 500 - 430 = 70 <= 80)
    const scrollSpy = vi.fn();
    render(
      <SmartScrollHarness
        initialMessages={[{ id: 'm1', direzione: 'ricevuto' }]}
        initialClientHeight={500}
        initialScrollHeight={1000}
        onScrollToBottomSpy={scrollSpy}
      />,
    );
    const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;
    messagesBox.scrollTop = 430;
    fireEvent.scroll(messagesBox);
    scrollSpy.mockClear();

    // When: arriva un messaggio molto alto che spinge scrollHeight ben oltre 80px prima del commit
    setScrollHeight(messagesBox, 1450);
    fireEvent.click(screen.getByRole('button', { name: 'Append Incoming' }));

    // Then: ricorda che era vicino al fondo, scorre in fondo e lascia contatore a 0
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(messagesBox.scrollTop).toBe(1450);
    expect(screen.getByTestId('new-count').textContent).toBe('0');
  });

  it('mantiene scrollTop fermo e incrementa newMessagesCount su messaggi in ingresso quando si è lontani dal fondo (> 80px)', () => {
    // Given: utente scrollato in alto (1000 - 500 - 100 = 400 > 80)
    const scrollSpy = vi.fn();
    render(
      <SmartScrollHarness
        initialMessages={[{ id: 'm1', direzione: 'ricevuto' }]}
        initialClientHeight={500}
        initialScrollHeight={1000}
        onScrollToBottomSpy={scrollSpy}
      />,
    );
    const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;
    messagesBox.scrollTop = 100;
    fireEvent.scroll(messagesBox);
    scrollSpy.mockClear();

    // When: arrivano due messaggi in ingresso consecutivi
    setScrollHeight(messagesBox, 1100);
    fireEvent.click(screen.getByRole('button', { name: 'Append Incoming' }));
    expect(messagesBox.scrollTop).toBe(100);
    expect(screen.getByTestId('new-count').textContent).toBe('1');

    setScrollHeight(messagesBox, 1200);
    fireEvent.click(screen.getByRole('button', { name: 'Append Incoming' }));

    // Then: scrollTop invariato, nessun auto-scroll, contatore a 2
    expect(scrollSpy).not.toHaveBeenCalled();
    expect(messagesBox.scrollTop).toBe(100);
    expect(screen.getByTestId('new-count').textContent).toBe('2');

    // When: ri-render senza crescita (reazione) o rollback di un invio fallito -> nessuna variazione
    fireEvent.click(screen.getByRole('button', { name: 'Same Messages' }));
    expect(screen.getByTestId('new-count').textContent).toBe('2');
    fireEvent.click(screen.getByRole('button', { name: 'Rollback Last' }));
    expect(scrollSpy).not.toHaveBeenCalled();
    expect(messagesBox.scrollTop).toBe(100);
    expect(screen.getByTestId('new-count').textContent).toBe('2');
  });

  it('scorre in fondo e azzera newMessagesCount quando l’utente invia un proprio messaggio anche se scrollato in alto', () => {
    // Given
    const scrollSpy = vi.fn();
    render(
      <SmartScrollHarness
        initialMessages={[{ id: 'm1', direzione: 'ricevuto' }]}
        initialClientHeight={500}
        initialScrollHeight={1000}
        onScrollToBottomSpy={scrollSpy}
      />,
    );
    const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;
    messagesBox.scrollTop = 100;
    fireEvent.scroll(messagesBox);
    setScrollHeight(messagesBox, 1100);
    fireEvent.click(screen.getByRole('button', { name: 'Append Incoming' }));
    expect(screen.getByTestId('new-count').textContent).toBe('1');
    scrollSpy.mockClear();

    // When: utente invia un messaggio (direzione: 'inviato')
    setScrollHeight(messagesBox, 1220);
    fireEvent.click(screen.getByRole('button', { name: 'Append Outgoing' }));

    // Then
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(messagesBox.scrollTop).toBe(1220);
    expect(screen.getByTestId('new-count').textContent).toBe('0');
  });

  it('jumpToBottom scorre fluidamente con scrollTo (e fallback scrollTop) e azzera newMessagesCount', () => {
    // Given: scrollato in alto con 1 nuovo messaggio e scrollTo disponibile
    render(
      <SmartScrollHarness
        initialMessages={[{ id: 'm1', direzione: 'ricevuto' }]}
        initialClientHeight={500}
        initialScrollHeight={1000}
      />,
    );
    const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;
    const scrollToSpy = vi.fn();
    messagesBox.scrollTo = scrollToSpy;
    messagesBox.scrollTop = 100;
    fireEvent.scroll(messagesBox);
    setScrollHeight(messagesBox, 1150);
    fireEvent.click(screen.getByRole('button', { name: 'Append Incoming' }));
    expect(screen.getByTestId('new-count').textContent).toBe('1');

    // When: jumpToBottom con scrollTo presente
    fireEvent.click(screen.getByRole('button', { name: 'Jump' }));

    // Then: usa smooth scroll e azzera contatore
    expect(scrollToSpy).toHaveBeenCalledWith({
      top: 1150,
      behavior: 'smooth',
    });
    expect(screen.getByTestId('new-count').textContent).toBe('0');

    // When: durante animazione smooth scroll arrivano frame intermedi prima del fondo e poi un messaggio
    act(() => {
      messagesBox.scrollTop = 320;
      fireEvent.scroll(messagesBox);
    });
    setScrollHeight(messagesBox, 1250);
    fireEvent.click(screen.getByRole('button', { name: 'Append Incoming' }));
    expect(screen.getByTestId('new-count').textContent).toBe('0');

    // Given: jsdom senza scrollTo -> fallback su scrollTop = scrollHeight
    Object.defineProperty(messagesBox, 'scrollTo', {
      configurable: true,
      value: undefined,
    });
    messagesBox.scrollTop = 100;
    fireEvent.scroll(messagesBox);
    setScrollHeight(messagesBox, 1300);
    fireEvent.click(screen.getByRole('button', { name: 'Append Incoming' }));
    expect(screen.getByTestId('new-count').textContent).toBe('1');

    // When
    fireEvent.click(screen.getByRole('button', { name: 'Jump' }));

    // Then
    expect(messagesBox.scrollTop).toBe(1300);
    expect(screen.getByTestId('new-count').textContent).toBe('0');
  });

  it('azzera newMessagesCount quando l’utente scorre manualmente entro <= 80px dal fondo', () => {
    // Given
    render(
      <SmartScrollHarness
        initialMessages={[{ id: 'm1', direzione: 'ricevuto' }]}
        initialClientHeight={500}
        initialScrollHeight={1000}
      />,
    );
    const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;
    messagesBox.scrollTop = 100;
    fireEvent.scroll(messagesBox);
    setScrollHeight(messagesBox, 1100);
    fireEvent.click(screen.getByRole('button', { name: 'Append Incoming' }));
    expect(screen.getByTestId('new-count').textContent).toBe('1');

    // When: l'utente scorre manualmente fino a 90px dal fondo (> 80px) -> resta 1
    messagesBox.scrollTop = 510;
    fireEvent.scroll(messagesBox);
    expect(screen.getByTestId('new-count').textContent).toBe('1');

    // When: l'utente scorre manualmente entro 80px dal fondo (1100 - 500 - 520 = 80 <= 80)
    messagesBox.scrollTop = 520;
    fireEvent.scroll(messagesBox);

    // Then
    expect(screen.getByTestId('new-count').textContent).toBe('0');
  });

  it('mostra showScrollToBottom quando si scorre in alto senza nuovi messaggi e lo nasconde su jumpToBottom', () => {
    // Given
    render(
      <SmartScrollHarness
        initialMessages={[{ id: 'm1', direzione: 'ricevuto' }]}
        initialClientHeight={500}
        initialScrollHeight={1000}
      />,
    );
    const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;
    expect(screen.getByTestId('show-scroll-btn').textContent).toBe('no');

    // When: l'utente scorre in alto oltre la soglia di 80px senza nuovi messaggi
    messagesBox.scrollTop = 180;
    fireEvent.scroll(messagesBox);

    // Then
    expect(screen.getByTestId('new-count').textContent).toBe('0');
    expect(screen.getByTestId('show-scroll-btn').textContent).toBe('yes');

    // When: clicca Torna in fondo
    fireEvent.click(screen.getByRole('button', { name: 'Jump' }));

    // Then
    expect(messagesBox.scrollTop).toBe(1000);
    expect(screen.getByTestId('show-scroll-btn').textContent).toBe('no');
  });

  it('salva e ripristina localmente la posizione di scroll per chat al remount e conta i nuovi messaggi arrivati nel frattempo', () => {
    // Given: chat-1 scrollata a 180px con due messaggi
    const { unmount } = render(
      <SmartScrollHarness
        initialScopeKey="chat-persist"
        initialMessages={[
          { id: 'm1', direzione: 'ricevuto' },
          { id: 'm2', direzione: 'inviato' },
        ]}
        initialClientHeight={500}
        initialScrollHeight={1200}
      />,
    );
    const firstBox = screen.getByTestId('messages-box') as HTMLDivElement;
    firstBox.scrollTop = 180;
    fireEvent.scroll(firstBox);

    // When: l'utente lascia la chat (unmount salva posizione e ultimo messaggio visto)
    unmount();

    // And: riapre la stessa chat dopo che sono arrivati 2 nuovi messaggi ricevuti
    const scrollSpy = vi.fn();
    render(
      <SmartScrollHarness
        initialScopeKey="chat-persist"
        initialMessages={[
          { id: 'm1', direzione: 'ricevuto' },
          { id: 'm2', direzione: 'inviato' },
          { id: 'm3', direzione: 'ricevuto' },
          { id: 'm4', direzione: 'ricevuto' },
        ]}
        initialClientHeight={500}
        initialScrollHeight={1500}
        onScrollToBottomSpy={scrollSpy}
      />,
    );
    const restoredBox = screen.getByTestId('messages-box') as HTMLDivElement;

    // Then: la posizione salvata è ripristinata, non fa auto-scroll in fondo, e indica 2 nuovi messaggi
    expect(scrollSpy).not.toHaveBeenCalled();
    expect(restoredBox.scrollTop).toBe(180);
    expect(screen.getByTestId('show-scroll-btn').textContent).toBe('yes');
    expect(screen.getByTestId('new-count').textContent).toBe('2');
  });

  it('non sovrascrive con atBottom=true se il contenitore viene scollegato o azzerato durante lo smontaggio', () => {
    // Given: chat scrollata in cima (scrollTop = 0)
    const { unmount } = render(
      <SmartScrollHarness
        initialScopeKey="chat-detached"
        initialMessages={[
          { id: 'm1', direzione: 'ricevuto' },
          { id: 'm2', direzione: 'inviato' },
        ]}
        initialClientHeight={500}
        initialScrollHeight={1200}
      />,
    );
    const firstBox = screen.getByTestId('messages-box') as HTMLDivElement;
    firstBox.scrollTop = 0;
    fireEvent.scroll(firstBox);
    expect(screen.getByTestId('show-scroll-btn').textContent).toBe('yes');

    // When: il browser azzera le metriche del nodo scollegato durante lo smontaggio
    Object.defineProperty(firstBox, 'clientHeight', {
      configurable: true,
      value: 0,
    });
    Object.defineProperty(firstBox, 'scrollHeight', {
      configurable: true,
      value: 0,
    });
    unmount();

    // And: si riapre la stessa chat
    const scrollSpy = vi.fn();
    render(
      <SmartScrollHarness
        initialScopeKey="chat-detached"
        initialMessages={[
          { id: 'm1', direzione: 'ricevuto' },
          { id: 'm2', direzione: 'inviato' },
        ]}
        initialClientHeight={500}
        initialScrollHeight={1200}
        onScrollToBottomSpy={scrollSpy}
      />,
    );
    const restoredBox = screen.getByTestId('messages-box') as HTMLDivElement;

    // Then: resta in cima (scrollTop = 0) senza saltare in fondo
    expect(scrollSpy).not.toHaveBeenCalled();
    expect(restoredBox.scrollTop).toBe(0);
    expect(screen.getByTestId('show-scroll-btn').textContent).toBe('yes');
  });

  it('non sovrascrive la posizione salvata se inizialmente non c’è overflow prima del caricamento foto e la ripristina appena le foto caricano', () => {
    // Given: posizione salvata a scrollTop = 620 in una chat con foto
    saveChatScrollPosition('chat-albums-overflow', {
      atBottom: false,
      scrollTop: 620,
      lastSeenMessageId: 'm4',
    });

    // When: la chat si monta con scrollHeight iniziale <= clientHeight (AlbumGallery ancora a 0px)
    const scrollSpy = vi.fn();
    render(
      <SmartScrollHarness
        initialScopeKey="chat-albums-overflow"
        initialMessages={[
          { id: 'm1', direzione: 'ricevuto' },
          { id: 'm2', direzione: 'inviato' },
          { id: 'm3', direzione: 'ricevuto' },
          { id: 'm4', direzione: 'inviato' },
        ]}
        initialClientHeight={500}
        initialScrollHeight={400}
        onScrollToBottomSpy={scrollSpy}
      />,
    );
    const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;

    // Then: NON deve aver sovrascritto localStorage con atBottom = true né chiamato scrollToBottom
    expect(scrollSpy).not.toHaveBeenCalled();
    expect(loadChatScrollPosition('chat-albums-overflow')?.atBottom).toBe(
      false,
    );

    // When: un'immagine dell'album completa il caricamento e lo scrollHeight cresce a 1600
    setScrollHeight(messagesBox, 1600);
    const img = document.createElement('img');
    messagesBox.appendChild(img);
    fireEvent.load(img);

    // Then: ripristina esattamente 620 e mostra il bottone Torna in fondo
    expect(messagesBox.scrollTop).toBe(620);
    expect(screen.getByTestId('show-scroll-btn').textContent).toBe('yes');
  });

  it('ancora lo scroll al messaggio visibile quando le foto sopra crescono di altezza dopo il mount', () => {
    // Given: chat con 4 messaggi; con album caricato m3 era visibile a +10px dal top (scrollTop = 500)
    const messages: SmartScrollMessage[] = [
      { id: 'm1', direzione: 'ricevuto' },
      { id: 'm2', direzione: 'inviato' },
      { id: 'm3', direzione: 'ricevuto' },
      { id: 'm4', direzione: 'inviato' },
    ];
    let phase: 'initial' | 'before-album' | 'after-album-taller' = 'initial';
    const mockLayout = (container: HTMLDivElement) => {
      const containerTop = 100;
      const contentTops = () =>
        phase === 'initial'
          ? { m1: 0, m2: 400, m3: 510, m4: 700 }
          : phase === 'before-album'
            ? { m1: 0, m2: 80, m3: 190, m4: 380 }
            : { m1: 0, m2: 480, m3: 590, m4: 780 };
      container.getBoundingClientRect = () =>
        ({
          top: containerTop,
          bottom: containerTop + 500,
          left: 0,
          right: 400,
          width: 400,
          height: 500,
          x: 0,
          y: containerTop,
          toJSON: () => ({}),
        }) as DOMRect;
      for (const id of ['m1', 'm2', 'm3', 'm4'] as const) {
        const node = container.querySelector(
          `[data-message-id="${id}"]`,
        ) as HTMLElement;
        node.getBoundingClientRect = () => {
          const top = containerTop + contentTops()[id] - container.scrollTop;
          const height =
            id === 'm1' && phase !== 'before-album'
              ? phase === 'initial'
                ? 380
                : 460
              : 80;
          return {
            top,
            bottom: top + height,
            left: 0,
            right: 400,
            width: 400,
            height,
            x: 0,
            y: top,
            toJSON: () => ({}),
          } as DOMRect;
        };
      }
    };

    const { unmount } = render(
      <SmartScrollHarness
        initialScopeKey="chat-albums-anchor"
        initialMessages={messages}
        initialClientHeight={500}
        initialScrollHeight={1600}
      />,
    );
    const firstBox = screen.getByTestId('messages-box') as HTMLDivElement;
    mockLayout(firstBox);
    firstBox.scrollTop = 500;
    fireEvent.scroll(firstBox);
    unmount();

    // When: si riapre la chat mentre l'album m1 non è ancora caricato (scrollHeight = 700 -> maxScrollTop = 200)
    phase = 'before-album';
    render(
      <SmartScrollHarness
        initialScopeKey="chat-albums-anchor"
        initialMessages={messages}
        initialClientHeight={500}
        initialScrollHeight={700}
      />,
    );
    const restoredBox = screen.getByTestId('messages-box') as HTMLDivElement;
    mockLayout(restoredBox);

    // And: poi l'album m1 carica e spinge m3 fino a 590px dal top (scrollHeight = 1680)
    phase = 'after-album-taller';
    setScrollHeight(restoredBox, 1680);
    const img = document.createElement('img');
    restoredBox.appendChild(img);
    fireEvent.load(img);

    // Then: m3 viene ri-ancorato esattamente a +10px dal top (scrollTop = 580, non 200 né 500)
    expect(restoredBox.scrollTop).toBe(580);
    expect(screen.getByTestId('show-scroll-btn').textContent).toBe('yes');
  });

  it('mantiene lo scroll in fondo quando le foto caricano asincronamente in una chat salvata atBottom=true', () => {
    // Given: chat salvata in fondo
    saveChatScrollPosition('chat-albums-bottom', {
      atBottom: true,
      scrollTop: 1500,
      lastSeenMessageId: 'm2',
    });
    render(
      <SmartScrollHarness
        initialScopeKey="chat-albums-bottom"
        initialMessages={[
          { id: 'm1', direzione: 'ricevuto' },
          { id: 'm2', direzione: 'inviato' },
        ]}
        initialClientHeight={500}
        initialScrollHeight={900}
      />,
    );
    const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;
    expect(messagesBox.scrollTop).toBe(900);

    // When: le foto caricano e scrollHeight cresce a 1800
    setScrollHeight(messagesBox, 1800);
    const img = document.createElement('img');
    messagesBox.appendChild(img);
    fireEvent.load(img);

    // Then: resta ancorata al nuovo fondo (1800) senza mostrare Torna in fondo
    expect(messagesBox.scrollTop).toBe(1800);
    expect(screen.getByTestId('show-scroll-btn').textContent).toBe('no');
  });

  it('annulla il ripristino pendente appena l’utente interagisce manualmente così non combatte lo scroll utente', () => {
    // Given: chat con posizione salvata a 600
    saveChatScrollPosition('chat-user-override', {
      atBottom: false,
      scrollTop: 600,
      lastSeenMessageId: 'm2',
    });
    render(
      <SmartScrollHarness
        initialScopeKey="chat-user-override"
        initialMessages={[
          { id: 'm1', direzione: 'ricevuto' },
          { id: 'm2', direzione: 'inviato' },
        ]}
        initialClientHeight={500}
        initialScrollHeight={1400}
      />,
    );
    const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;
    expect(messagesBox.scrollTop).toBe(600);

    // When: l'utente scorre manualmente a 100 prima che carichino le foto
    fireEvent.wheel(messagesBox);
    messagesBox.scrollTop = 100;
    fireEvent.scroll(messagesBox);

    // And: subito dopo una foto carica e cambia lo scrollHeight
    setScrollHeight(messagesBox, 1800);
    const img = document.createElement('img');
    messagesBox.appendChild(img);
    fireEvent.load(img);

    // Then: resta a 100 dove l'utente ha scelto di stare
    expect(messagesBox.scrollTop).toBe(100);
  });

  it('salva subito la posizione su visibilitychange hidden senza attendere il debounce', () => {
    // Given: chat scrollata a 240ms=0 (prima dello scadere del debounce di 120ms)
    vi.useFakeTimers();
    try {
      render(
        <SmartScrollHarness
          initialScopeKey="chat-visibility"
          initialMessages={[
            { id: 'm1', direzione: 'ricevuto' },
            { id: 'm2', direzione: 'inviato' },
          ]}
          initialClientHeight={500}
          initialScrollHeight={1400}
        />,
      );
      const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;
      messagesBox.scrollTop = 240;
      fireEvent.scroll(messagesBox);

      // When: la PWA/scheda passa in background (visibilityState = hidden)
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));

      // Then: la posizione 240 è già salvata in storage
      expect(loadChatScrollPosition('chat-visibility')).toMatchObject({
        atBottom: false,
        scrollTop: 240,
      });
    } finally {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      vi.useRealTimers();
    }
  });

  it('differisce captureAnchor (getBoundingClientRect) fuori da handleScroll durante scroll rapidi e lo esegue al debounce', () => {
    // Given: chat con 3 messaggi e timer controllati
    vi.useFakeTimers();
    try {
      render(
        <SmartScrollHarness
          initialScopeKey="chat-scroll-debounce-anchor"
          initialMessages={[
            { id: 'm1', direzione: 'ricevuto' },
            { id: 'm2', direzione: 'inviato' },
            { id: 'm3', direzione: 'ricevuto' },
          ]}
          initialClientHeight={500}
          initialScrollHeight={1400}
        />,
      );
      const messagesBox = screen.getByTestId('messages-box') as HTMLDivElement;
      const rectSpy = vi.fn(
        () =>
          ({
            top: 0,
            bottom: 500,
            left: 0,
            right: 400,
            width: 400,
            height: 500,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }) as DOMRect,
      );
      messagesBox.getBoundingClientRect = rectSpy;
      const m2 = messagesBox.querySelector(
        '[data-message-id="m2"]',
      ) as HTMLElement;
      m2.getBoundingClientRect = () =>
        ({
          top: 25,
          bottom: 105,
          left: 0,
          right: 400,
          width: 400,
          height: 80,
          x: 0,
          y: 25,
          toJSON: () => ({}),
        }) as DOMRect;
      rectSpy.mockClear();

      // When: l'utente genera 10 eventi scroll rapidi lontano dal fondo prima dei 120ms
      for (let step = 1; step <= 10; step += 1) {
        messagesBox.scrollTop = 100 + step * 10;
        fireEvent.scroll(messagesBox);
      }

      // Then: ZERO chiamate sincrone a getBoundingClientRect durante gli eventi scroll
      expect(rectSpy).not.toHaveBeenCalled();

      // When: scade il debounce di 120ms
      act(() => {
        vi.advanceTimersByTime(120);
      });

      // Then: captureAnchor viene eseguito una sola volta e salva anchorMessageId/anchorOffset
      expect(rectSpy).toHaveBeenCalledTimes(1);
      expect(
        loadChatScrollPosition('chat-scroll-debounce-anchor'),
      ).toMatchObject({
        atBottom: false,
        scrollTop: 200,
        anchorMessageId: 'm2',
        anchorOffset: 25,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('disconnette MutationObserver e ResizeObserver subito alla cancellazione del ripristino o allo scadere della finestra di 2.5s', () => {
    // Given: stub di MutationObserver e ResizeObserver per osservare le disconnessioni
    vi.useFakeTimers();
    const mutationDisconnects: ReturnType<typeof vi.fn>[] = [];
    const resizeDisconnects: ReturnType<typeof vi.fn>[] = [];
    const OriginalMutationObserver = globalThis.MutationObserver;
    const OriginalResizeObserver = globalThis.ResizeObserver;

    class SpyMutationObserver {
      observe = vi.fn();
      disconnect = vi.fn();
      takeRecords = vi.fn(() => []);
      constructor() {
        mutationDisconnects.push(this.disconnect);
      }
    }
    class SpyResizeObserver {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
      constructor() {
        resizeDisconnects.push(this.disconnect);
      }
    }

    vi.stubGlobal('MutationObserver', SpyMutationObserver);
    vi.stubGlobal('ResizeObserver', SpyResizeObserver);

    try {
      // Scenario 1: interazione utente prima dei 2.5s disconnette subito entrambi gli observer
      const first = render(
        <SmartScrollHarness
          initialScopeKey="chat-observers-cancel"
          initialMessages={[{ id: 'm1', direzione: 'ricevuto' }]}
          initialClientHeight={500}
          initialScrollHeight={1200}
        />,
      );
      expect(mutationDisconnects).toHaveLength(1);
      expect(resizeDisconnects).toHaveLength(1);
      expect(mutationDisconnects[0]).not.toHaveBeenCalled();
      expect(resizeDisconnects[0]).not.toHaveBeenCalled();

      fireEvent.wheel(screen.getByTestId('messages-box'));
      expect(mutationDisconnects[0]).toHaveBeenCalledTimes(1);
      expect(resizeDisconnects[0]).toHaveBeenCalledTimes(1);
      first.unmount();

      // Scenario 2: nessuna interazione -> allo scadere dei 2500ms entrambi gli observer si disconnettono automaticamente
      render(
        <SmartScrollHarness
          initialScopeKey="chat-observers-timeout"
          initialMessages={[{ id: 'm1', direzione: 'ricevuto' }]}
          initialClientHeight={500}
          initialScrollHeight={1200}
        />,
      );
      const secondMutationDisconnect = mutationDisconnects[1];
      const secondResizeDisconnect = resizeDisconnects[1];
      expect(secondMutationDisconnect).not.toHaveBeenCalled();
      expect(secondResizeDisconnect).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(2500);
      });
      expect(secondMutationDisconnect).toHaveBeenCalledTimes(1);
      expect(secondResizeDisconnect).toHaveBeenCalledTimes(1);
    } finally {
      vi.stubGlobal('MutationObserver', OriginalMutationObserver);
      vi.stubGlobal('ResizeObserver', OriginalResizeObserver);
      vi.useRealTimers();
    }
  });
});

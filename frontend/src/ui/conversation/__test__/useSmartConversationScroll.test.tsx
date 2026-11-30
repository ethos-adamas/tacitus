import { useCallback, useRef, useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearChatScrollPositions } from '../../../infrastructure/layout/chatScrollPositions';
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
      <div
        ref={attachMetrics}
        className="messages"
        data-testid="messages-box"
      />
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
});

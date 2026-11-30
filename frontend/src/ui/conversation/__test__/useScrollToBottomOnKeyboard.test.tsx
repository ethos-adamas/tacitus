import { useRef } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useScrollToBottomOnKeyboard } from '../useScrollToBottomOnKeyboard';

type ResizeObserverInstance = {
  callback: ResizeObserverCallback;
  observed: Element[];
};

const observerInstances: ResizeObserverInstance[] = [];

class FakeResizeObserver implements ResizeObserver {
  private readonly instance: ResizeObserverInstance;

  constructor(callback: ResizeObserverCallback) {
    this.instance = { callback, observed: [] };
    observerInstances.push(this.instance);
  }

  disconnect = () => {
    this.instance.observed = [];
  };

  observe = (target: Element) => {
    this.instance.observed.push(target);
  };

  unobserve = (target: Element) => {
    this.instance.observed = this.instance.observed.filter(el => el !== target);
  };
}

const triggerResize = (
  target: HTMLElement,
  height: number,
  contentHeight = height,
) => {
  Object.defineProperty(target, 'clientHeight', {
    configurable: true,
    value: height,
  });
  for (const instance of observerInstances) {
    if (instance.observed.includes(target)) {
      instance.callback(
        [
          {
            target,
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
            contentRect: {
              x: 0,
              y: 0,
              width: 320,
              height: contentHeight,
              top: 0,
              right: 320,
              bottom: contentHeight,
              left: 0,
              toJSON: () => ({}),
            },
          },
        ],
        {} as ResizeObserver,
      );
    }
  }
};

type HarnessProps = {
  initialClientHeight?: number;
  initialScrollHeight?: number;
  initialScrollTop?: number;
};

const ScrollHarness = ({
  initialClientHeight = 500,
  initialScrollHeight = 1000,
  initialScrollTop = 0,
}: HarnessProps) => {
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const { handleComposerFocus } = useScrollToBottomOnKeyboard(messagesRef);

  const attachMetrics = (node: HTMLDivElement | null) => {
    messagesRef.current = node;
    if (!node) return;
    Object.defineProperty(node, 'clientHeight', {
      configurable: true,
      value: initialClientHeight,
    });
    Object.defineProperty(node, 'scrollHeight', {
      configurable: true,
      value: initialScrollHeight,
    });
    node.scrollTop = initialScrollTop;
  };

  return (
    <div>
      <div
        ref={attachMetrics}
        className="messages"
        data-testid="messages-box"
      />
      <div className="conversation-composer">
        <textarea aria-label="Messaggio" onFocus={handleComposerFocus} />
      </div>
    </div>
  );
};

describe('useScrollToBottomOnKeyboard', () => {
  let rafQueue: FrameRequestCallback[];
  let nextRafId: number;

  beforeEach(() => {
    observerInstances.length = 0;
    rafQueue = [];
    nextRafId = 1;
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return nextRafId++;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const flushRaf = () => {
    const pending = [...rafQueue];
    rafQueue = [];
    for (const cb of pending) cb(performance.now());
  };

  it('porta scrollTop a scrollHeight subito e al frame successivo su handleComposerFocus', () => {
    // Given
    render(
      <ScrollHarness
        initialClientHeight={500}
        initialScrollHeight={1000}
        initialScrollTop={120}
      />,
    );
    const messages = screen.getByTestId('messages-box') as HTMLDivElement;
    const textarea = screen.getByLabelText('Messaggio');

    // When: focus sul composer
    fireEvent.focus(textarea);

    // Then: scroll immediato
    expect(messages.scrollTop).toBe(1000);

    // When: scrollHeight cresce prima del frame successivo (es. layout tastiera)
    Object.defineProperty(messages, 'scrollHeight', {
      configurable: true,
      value: 1180,
    });
    act(() => flushRaf());

    // Then: riallinea al frame successivo
    expect(messages.scrollTop).toBe(1180);
  });

  it('scorre in fondo quando ResizeObserver riduce altezza .messages mentre il composer ha focus', () => {
    // Given: utente lontano dal fondo ma con focus nel composer
    render(
      <ScrollHarness
        initialClientHeight={500}
        initialScrollHeight={1000}
        initialScrollTop={100}
      />,
    );
    const messages = screen.getByTestId('messages-box') as HTMLDivElement;
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    textarea.focus();
    messages.scrollTop = 100;

    // When: la tastiera riduce .messages da 500px a 260px
    act(() => triggerResize(messages, 260));

    // Then
    expect(messages.scrollTop).toBe(1000);
  });

  it('smette di forzare lo scroll dopo blur del composer quando non si è vicini al fondo', () => {
    // Given
    render(
      <ScrollHarness
        initialClientHeight={500}
        initialScrollHeight={1000}
        initialScrollTop={100}
      />,
    );
    const messages = screen.getByTestId('messages-box') as HTMLDivElement;
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    textarea.focus();
    messages.scrollTop = 100;
    textarea.blur();
    expect(document.activeElement).not.toBe(textarea);

    // When
    act(() => triggerResize(messages, 260));

    // Then
    expect(messages.scrollTop).toBe(100);
  });

  it('scorre in fondo quando ResizeObserver riduce altezza .messages e l’utente era vicino al fondo (<= 80px)', () => {
    // Given: 70px dal fondo (1000 - 500 - 430 = 70 <= 80), senza focus nel composer
    render(
      <ScrollHarness
        initialClientHeight={500}
        initialScrollHeight={1000}
        initialScrollTop={430}
      />,
    );
    const messages = screen.getByTestId('messages-box') as HTMLDivElement;

    // When
    act(() => triggerResize(messages, 260));

    // Then
    expect(messages.scrollTop).toBe(1000);
  });

  it('usa clientHeight anziché contentRect.height con padding verticale per rilevare la soglia <= 80px', () => {
    // Given: .messages ha 32px di padding verticale (clientHeight=500, contentRect.height=468)
    render(
      <ScrollHarness
        initialClientHeight={500}
        initialScrollHeight={1000}
        initialScrollTop={100}
      />,
    );
    const messages = screen.getByTestId('messages-box') as HTMLDivElement;

    // When: prima osservazione iniziale ResizeObserver (nessuna riduzione di clientHeight)
    act(() => triggerResize(messages, 500, 468));

    // Then: nessun falso scroll
    expect(messages.scrollTop).toBe(100);

    // When: l’utente scorre entro 70px dal fondo (1000 - 500 - 430 = 70 <= 80) e si apre la tastiera
    messages.scrollTop = 430;
    act(() => triggerResize(messages, 260, 228));

    // Then: deve scorrere in fondo usando clientHeight (500) e non contentRect.height (468)
    expect(messages.scrollTop).toBe(1000);
  });

  it('non scatena un falso shrink alla prima osservazione ResizeObserver quando clientHeight include padding', () => {
    // Given: utente già entro 70px dal fondo al mount (clientHeight=500, contentRect.height=468)
    render(
      <ScrollHarness
        initialClientHeight={500}
        initialScrollHeight={1000}
        initialScrollTop={430}
      />,
    );
    const messages = screen.getByTestId('messages-box') as HTMLDivElement;

    // When: prima osservazione iniziale con contentRect.height inferiore a clientHeight per via del padding
    act(() => triggerResize(messages, 500, 468));

    // Then: clientHeight è rimasto 500, quindi non deve scorrere
    expect(messages.scrollTop).toBe(430);
  });

  it('non scorre quando l’utente è lontano dal fondo (> 80px) e il composer non ha focus', () => {
    // Given: 400px dal fondo (1000 - 500 - 100 = 400 > 80)
    render(
      <ScrollHarness
        initialClientHeight={500}
        initialScrollHeight={1000}
        initialScrollTop={100}
      />,
    );
    const messages = screen.getByTestId('messages-box') as HTMLDivElement;

    // When
    act(() => triggerResize(messages, 260));

    // Then
    expect(messages.scrollTop).toBe(100);
  });

  it('non scorre quando l’altezza di .messages aumenta (chiusura tastiera)', () => {
    // Given
    render(
      <ScrollHarness
        initialClientHeight={260}
        initialScrollHeight={1000}
        initialScrollTop={200}
      />,
    );
    const messages = screen.getByTestId('messages-box') as HTMLDivElement;
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    textarea.focus();
    messages.scrollTop = 200;

    // When
    act(() => triggerResize(messages, 500));

    // Then
    expect(messages.scrollTop).toBe(200);
  });

  it('reagisce a window.visualViewport resize quando la viewport si riduce con focus nel composer', () => {
    // Given
    let viewportResize: (() => void) | undefined;
    const fakeViewport = {
      height: 850,
      addEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'resize') viewportResize = listener;
      }),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal('visualViewport', fakeViewport);
    render(
      <ScrollHarness
        initialClientHeight={500}
        initialScrollHeight={1000}
        initialScrollTop={100}
      />,
    );
    const messages = screen.getByTestId('messages-box') as HTMLDivElement;
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    textarea.focus();
    messages.scrollTop = 100;

    // When: visualViewport si riduce (apertura tastiera iOS Safari PWA)
    fakeViewport.height = 510;
    Object.defineProperty(messages, 'clientHeight', {
      configurable: true,
      value: 260,
    });
    act(() => {
      viewportResize?.();
    });

    // Then
    expect(messages.scrollTop).toBe(1000);
  });
});

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Profiler,
  useCallback,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  chiaveChatContatto,
  type ChiaveChat,
} from '../../../domain/elencoChat';
import { parseTacitusId } from '../../../domain/tacitusId';
import { usePinnedChatDrag } from '../usePinnedChatDrag';

const aliceKey = chiaveChatContatto(
  parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB'),
);
const bobKey = chiaveChatContatto(
  parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC'),
);
const carolKey = chiaveChatContatto(
  parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD'),
);

type TestRowProps = {
  chiave: ChiaveChat;
  label: string;
  registerItemRef: (chiave: ChiaveChat, el: HTMLElement | null) => void;
  onPointerDown: (
    chiave: ChiaveChat,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  onKeyDown: (
    chiave: ChiaveChat,
    event: ReactKeyboardEvent<HTMLElement>,
  ) => void;
  onSelect: (chiave: ChiaveChat) => void;
};

const TestRow = ({
  chiave,
  label,
  onKeyDown,
  onPointerDown,
  onSelect,
  registerItemRef,
}: TestRowProps) => {
  const setRef = useCallback(
    (el: HTMLDivElement | null) => registerItemRef(chiave, el),
    [chiave, registerItemRef],
  );
  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => onPointerDown(chiave, event),
    [chiave, onPointerDown],
  );
  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => onKeyDown(chiave, event),
    [chiave, onKeyDown],
  );
  const handleClick = useCallback(() => onSelect(chiave), [chiave, onSelect]);

  return (
    <div
      ref={setRef}
      className="pinned-chat-item"
      role="listitem"
      data-chat-key={chiave}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}>
      <button type="button" className="contact" onClick={handleClick}>
        {label}
      </button>
      <button
        type="button"
        className="pinned-drag-handle"
        aria-label={`Riordina ${label}`}>
        ::
      </button>
    </div>
  );
};

type HarnessProps = {
  keys: readonly ChiaveChat[];
  disabled?: boolean;
  onReorder: (chiave: ChiaveChat, nuovoIndice: number) => void;
  onSelect?: (chiave: ChiaveChat) => void;
  onDragStart?: () => void;
  onExposeIsDragging?: (fn: () => boolean) => void;
};

const LABELS: Record<ChiaveChat, string> = {
  [aliceKey]: 'Alice',
  [bobKey]: 'Bob',
  [carolKey]: 'Carol',
};

const DragHarness = ({
  disabled = false,
  keys,
  onDragStart,
  onExposeIsDragging,
  onReorder,
  onSelect = vi.fn(),
}: HarnessProps) => {
  const {
    announcement,
    handleItemKeyDown,
    handleItemPointerDown,
    isDragging,
    listRef,
    registerItemRef,
  } = usePinnedChatDrag({
    disabled,
    keys,
    onReorder,
    onDragStart,
  });

  onExposeIsDragging?.(isDragging);

  return (
    <div className="conversation-list">
      <div
        ref={listRef}
        className="pinned-chat-list"
        role="list"
        aria-label="Chat fissate">
        {keys.map(chiave => (
          <TestRow
            key={chiave}
            chiave={chiave}
            label={LABELS[chiave] ?? chiave}
            registerItemRef={registerItemRef}
            onPointerDown={handleItemPointerDown}
            onKeyDown={handleItemKeyDown}
            onSelect={onSelect}
          />
        ))}
      </div>
      <div role="status" aria-live="polite">
        {announcement}
      </div>
    </div>
  );
};

const mockItemRects = (
  container: HTMLElement,
  itemHeight = 60,
  gap = 2,
): HTMLElement[] => {
  const items = Array.from(
    container.querySelectorAll<HTMLElement>('.pinned-chat-item'),
  );
  items.forEach((item, index) => {
    const top = index * (itemHeight + gap);
    const rect: DOMRect = {
      x: 0,
      y: top,
      top,
      left: 0,
      width: 300,
      height: itemHeight,
      right: 300,
      bottom: top + itemHeight,
      toJSON: () => ({}),
    };
    vi.spyOn(item, 'getBoundingClientRect').mockReturnValue(rect);
  });
  return items;
};

describe('usePinnedChatDrag', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('non avvia il drag sotto la soglia di 6px e consente il normale click sulla chat', () => {
    // Given
    const onReorder = vi.fn();
    const onSelect = vi.fn();
    const { container } = render(
      <DragHarness
        keys={[aliceKey, bobKey, carolKey]}
        onReorder={onReorder}
        onSelect={onSelect}
      />,
    );
    const items = mockItemRects(container);
    const list = screen.getByRole('list', { name: 'Chat fissate' });

    // When: piccolo movimento verticale sotto soglia (4px) seguito da rilascio e click
    fireEvent.pointerDown(items[0], {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: 'mouse',
      clientY: 34,
    });
    fireEvent.pointerUp(window, {
      pointerId: 1,
      pointerType: 'mouse',
      clientY: 34,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Alice' }));

    // Then
    expect(list.getAttribute('data-reordering')).toBeNull();
    expect(items[0].getAttribute('data-dragging')).toBeNull();
    expect(onReorder).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith(aliceKey);
  });

  it('trasla i fratelli con translate3d durante il trascinamento, committa onReorder al rilascio e sopprime il click residuo', () => {
    // Given
    const onReorder = vi.fn();
    const onSelect = vi.fn();
    const onDragStart = vi.fn();
    const { container } = render(
      <DragHarness
        keys={[aliceKey, bobKey, carolKey]}
        onReorder={onReorder}
        onSelect={onSelect}
        onDragStart={onDragStart}
      />,
    );
    const items = mockItemRects(container);
    const list = screen.getByRole('list', { name: 'Chat fissate' });

    // When: trascina Alice (index 0) oltre Carol (index 2)
    fireEvent.pointerDown(items[0], {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: 'mouse',
      clientY: 130,
    });

    // Then: attributi attivi e trasformazioni GPU applicate dal vivo senza re-render
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(list.getAttribute('data-reordering')).toBe('true');
    expect(items[0].getAttribute('data-dragging')).toBe('true');
    expect(items[0].style.transform).toBe('translate3d(0px, 100px, 0px)');
    expect(items[1].style.transform).toBe('translate3d(0px, -62px, 0px)');
    expect(items[2].style.transform).toBe('translate3d(0px, -62px, 0px)');

    // When: rilascia il puntatore e arriva il click residuo del browser
    fireEvent.pointerUp(window, {
      pointerId: 1,
      pointerType: 'mouse',
      clientY: 130,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Alice' }));

    // Then: onReorder viene chiamato con indice 2, click soppresso, attributi e stili ripuliti
    expect(onReorder).toHaveBeenCalledTimes(1);
    expect(onReorder).toHaveBeenCalledWith(aliceKey, 2);
    expect(onSelect).not.toHaveBeenCalled();
    expect(list.getAttribute('data-reordering')).toBeNull();
    expect(items[0].getAttribute('data-dragging')).toBeNull();
    expect(items[1].style.transform).toBe('');
    expect(items[2].style.transform).toBe('');
  });

  it('ignora il drag touch sulla riga per non interferire con lo scroll ma lo attiva dalla maniglia', () => {
    // Given
    const onReorder = vi.fn();
    const { container } = render(
      <DragHarness keys={[aliceKey, bobKey]} onReorder={onReorder} />,
    );
    const items = mockItemRects(container);
    const aliceButton = screen.getByRole('button', { name: 'Alice' });
    const aliceHandle = screen.getByRole('button', { name: 'Riordina Alice' });

    // When: drag touch direttamente sulla riga
    fireEvent.pointerDown(aliceButton, {
      pointerId: 2,
      pointerType: 'touch',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 2,
      pointerType: 'touch',
      clientY: 95,
    });
    fireEvent.pointerUp(window, {
      pointerId: 2,
      pointerType: 'touch',
      clientY: 95,
    });

    // Then: nessun drag avviato
    expect(onReorder).not.toHaveBeenCalled();

    // When: drag touch sulla maniglia (.pinned-drag-handle) con movimento > 3px
    fireEvent.pointerDown(aliceHandle, {
      pointerId: 3,
      pointerType: 'touch',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 3,
      pointerType: 'touch',
      clientY: 92,
    });
    expect(items[0].getAttribute('data-dragging')).toBe('true');
    fireEvent.pointerUp(window, {
      pointerId: 3,
      pointerType: 'touch',
      clientY: 92,
    });

    // Then: riordino committato
    expect(onReorder).toHaveBeenCalledTimes(1);
    expect(onReorder).toHaveBeenCalledWith(aliceKey, 1);
  });

  it('annulla il drag su Escape o pointercancel senza chiamare onReorder', () => {
    // Given
    const onReorder = vi.fn();
    const { container } = render(
      <DragHarness keys={[aliceKey, bobKey, carolKey]} onReorder={onReorder} />,
    );
    const items = mockItemRects(container);
    const list = screen.getByRole('list', { name: 'Chat fissate' });

    // When: avvia il drag e preme Escape
    fireEvent.pointerDown(items[0], {
      pointerId: 4,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 4,
      pointerType: 'mouse',
      clientY: 110,
    });
    expect(items[0].getAttribute('data-dragging')).toBe('true');
    fireEvent.keyDown(window, { key: 'Escape' });

    // Then: annullato senza onReorder e stato ripulito
    expect(onReorder).not.toHaveBeenCalled();
    expect(list.getAttribute('data-reordering')).toBeNull();
    expect(items[0].getAttribute('data-dragging')).toBeNull();

    // When: avvia un secondo drag e riceve pointercancel
    fireEvent.pointerDown(items[2], {
      pointerId: 5,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 150,
    });
    fireEvent.pointerMove(window, {
      pointerId: 5,
      pointerType: 'mouse',
      clientY: 60,
    });
    expect(items[2].getAttribute('data-dragging')).toBe('true');
    fireEvent.pointerCancel(window, {
      pointerId: 5,
      pointerType: 'mouse',
      clientY: 60,
    });

    // Then: annullato senza onReorder
    expect(onReorder).not.toHaveBeenCalled();
    expect(list.getAttribute('data-reordering')).toBeNull();
    expect(items[2].getAttribute('data-dragging')).toBeNull();
  });

  it('riordina da tastiera con Alt+ArrowUp/Alt+ArrowDown sulla riga e ArrowUp/ArrowDown sulla maniglia aggiornando aria-live', () => {
    // Given
    const onReorder = vi.fn();
    render(
      <DragHarness keys={[aliceKey, bobKey, carolKey]} onReorder={onReorder} />,
    );
    const bobButton = screen.getByRole('button', { name: 'Bob' });
    const bobHandle = screen.getByRole('button', { name: 'Riordina Bob' });

    // When: Alt+ArrowUp sulla riga di Bob (index 1 -> 0)
    fireEvent.keyDown(bobButton, { key: 'ArrowUp', altKey: true });

    // Then
    expect(onReorder).toHaveBeenCalledWith(bobKey, 0);
    expect(screen.getByRole('status').textContent).toBe(
      'Chat spostata in posizione 1 di 3',
    );

    // When: ArrowDown sulla maniglia di Bob (index 1 -> 2)
    onReorder.mockClear();
    fireEvent.keyDown(bobHandle, { key: 'ArrowDown' });

    // Then
    expect(onReorder).toHaveBeenCalledWith(bobKey, 2);
    expect(screen.getByRole('status').textContent).toBe(
      'Chat spostata in posizione 3 di 3',
    );

    // When: ArrowUp semplice sulla riga senza Alt non riordina
    onReorder.mockClear();
    fireEvent.keyDown(bobButton, { key: 'ArrowUp' });
    expect(onReorder).not.toHaveBeenCalled();
  });

  it('non causa re-render React durante pointermove, limita il movimento ai confini della lista e riordina verso l’alto', () => {
    // Given
    const onReorder = vi.fn();
    const onRender = vi.fn();
    const { container } = render(
      <Profiler id="pinned-drag" onRender={onRender}>
        <DragHarness
          keys={[aliceKey, bobKey, carolKey]}
          onReorder={onReorder}
        />
      </Profiler>,
    );
    const items = mockItemRects(container);
    onRender.mockClear();

    // When: trascina Carol (index 2) ben oltre il limite superiore della lista
    fireEvent.pointerDown(items[2], {
      pointerId: 9,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 150,
    });
    fireEvent.pointerMove(window, {
      pointerId: 9,
      pointerType: 'mouse',
      clientY: 100,
    });
    fireEvent.pointerMove(window, {
      pointerId: 9,
      pointerType: 'mouse',
      clientY: 50,
    });
    fireEvent.pointerMove(window, {
      pointerId: 9,
      pointerType: 'mouse',
      clientY: -200,
    });

    // Then: 0 re-render durante tutti i frame di pointermove, deltaY clampato a -124px, fratelli traslati in basso di +62px
    expect(onRender).not.toHaveBeenCalled();
    expect(items[2].style.transform).toBe('translate3d(0px, -124px, 0px)');
    expect(items[0].style.transform).toBe('translate3d(0px, 62px, 0px)');
    expect(items[1].style.transform).toBe('translate3d(0px, 62px, 0px)');

    // When: rilascia
    fireEvent.pointerUp(window, {
      pointerId: 9,
      pointerType: 'mouse',
      clientY: -200,
    });

    // Then
    expect(onReorder).toHaveBeenCalledWith(carolKey, 0);
  });

  it('annulla il drag attivo e rimuove attributi, transform e listener quando keys cambia o disabled diventa true', () => {
    // Given
    const onReorder = vi.fn();
    const { container, rerender } = render(
      <DragHarness keys={[aliceKey, bobKey, carolKey]} onReorder={onReorder} />,
    );
    const items = mockItemRects(container);
    const list = screen.getByRole('list', { name: 'Chat fissate' });

    // When: avvia il drag su Alice e cambia keys mentre il drag è attivo
    fireEvent.pointerDown(items[0], {
      pointerId: 11,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 11,
      pointerType: 'mouse',
      clientY: 110,
    });
    expect(list.getAttribute('data-reordering')).toBe('true');
    expect(items[0].getAttribute('data-dragging')).toBe('true');

    rerender(<DragHarness keys={[aliceKey, bobKey]} onReorder={onReorder} />);
    fireEvent.pointerUp(window, {
      pointerId: 11,
      pointerType: 'mouse',
      clientY: 110,
    });

    // Then: stato drag azzerato senza chiamare onReorder
    expect(list.getAttribute('data-reordering')).toBeNull();
    expect(items[0].getAttribute('data-dragging')).toBeNull();
    expect(items[0].style.transform).toBe('');
    expect(items[1].style.transform).toBe('');
    expect(onReorder).not.toHaveBeenCalled();

    // When: avvia un nuovo drag e disabled passa a true
    const nextItems = mockItemRects(container);
    fireEvent.pointerDown(nextItems[0], {
      pointerId: 12,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 12,
      pointerType: 'mouse',
      clientY: 95,
    });
    expect(list.getAttribute('data-reordering')).toBe('true');

    rerender(
      <DragHarness
        keys={[aliceKey, bobKey]}
        disabled={true}
        onReorder={onReorder}
      />,
    );
    fireEvent.pointerUp(window, {
      pointerId: 12,
      pointerType: 'mouse',
      clientY: 95,
    });

    // Then: annullato pulitamente
    expect(list.getAttribute('data-reordering')).toBeNull();
    expect(nextItems[0].getAttribute('data-dragging')).toBeNull();
    expect(nextItems[0].style.transform).toBe('');
    expect(onReorder).not.toHaveBeenCalled();
  });

  it('annulla il drag attivo su window blur, contextmenu e lostpointercapture', () => {
    // Given
    const onReorder = vi.fn();
    let getIsDragging: () => boolean = () => false;
    const captureIsDragging = (fn: () => boolean) => {
      getIsDragging = fn;
    };
    const { container } = render(
      <DragHarness
        keys={[aliceKey, bobKey, carolKey]}
        onReorder={onReorder}
        onExposeIsDragging={captureIsDragging}
      />,
    );
    const items = mockItemRects(container);
    const list = screen.getByRole('list', { name: 'Chat fissate' });

    // When: drag interrotto da window blur
    fireEvent.pointerDown(items[0], {
      pointerId: 21,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 21,
      pointerType: 'mouse',
      clientY: 100,
    });
    expect(getIsDragging()).toBe(true);
    fireEvent.blur(window);

    // Then
    expect(getIsDragging()).toBe(false);
    expect(list.getAttribute('data-reordering')).toBeNull();
    expect(items[0].getAttribute('data-dragging')).toBeNull();
    expect(onReorder).not.toHaveBeenCalled();

    // When: drag interrotto da contextmenu
    fireEvent.pointerDown(items[0], {
      pointerId: 22,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 22,
      pointerType: 'mouse',
      clientY: 100,
    });
    expect(getIsDragging()).toBe(true);
    const ctxEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
    });
    items[0].dispatchEvent(ctxEvent);

    // Then: contextmenu prevenuto e drag annullato
    expect(ctxEvent.defaultPrevented).toBe(true);
    expect(getIsDragging()).toBe(false);
    expect(list.getAttribute('data-reordering')).toBeNull();
    expect(onReorder).not.toHaveBeenCalled();

    // When: drag interrotto da lostpointercapture
    fireEvent.pointerDown(items[0], {
      pointerId: 23,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 23,
      pointerType: 'mouse',
      clientY: 100,
    });
    expect(getIsDragging()).toBe(true);
    const lostCaptureEvent = new Event('lostpointercapture', {
      bubbles: true,
    });
    Object.defineProperty(lostCaptureEvent, 'pointerId', { value: 23 });
    items[0].dispatchEvent(lostCaptureEvent);

    // Then
    expect(getIsDragging()).toBe(false);
    expect(list.getAttribute('data-reordering')).toBeNull();
    expect(items[0].getAttribute('data-dragging')).toBeNull();
    expect(onReorder).not.toHaveBeenCalled();

    // When: su touch il trasferimento di implicit pointer capture da .pinned-drag-handle a .pinned-chat-item emette lostpointercapture con bubbling dal figlio
    const handle = items[0].querySelector('.pinned-drag-handle') as HTMLElement;
    fireEvent.pointerDown(handle, {
      pointerId: 24,
      pointerType: 'touch',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 24,
      pointerType: 'touch',
      clientY: 100,
    });
    expect(getIsDragging()).toBe(true);
    const childLostCapture = new Event('lostpointercapture', { bubbles: true });
    Object.defineProperty(childLostCapture, 'pointerId', { value: 24 });
    handle.dispatchEvent(childLostCapture);

    // Then: il bubbling dal figlio NON annulla il drag attivo e il rilascio completa il riordino
    expect(getIsDragging()).toBe(true);
    expect(items[0].getAttribute('data-dragging')).toBe('true');
    fireEvent.pointerUp(window, {
      pointerId: 24,
      pointerType: 'touch',
      clientY: 100,
    });
    expect(onReorder).toHaveBeenCalledWith(aliceKey, 1);
  });

  it('compensa lo scroll del contenitore .conversation-list durante il drag aggiornando transform e indice target', () => {
    // Given
    const onReorder = vi.fn();
    const { container } = render(
      <DragHarness keys={[aliceKey, bobKey, carolKey]} onReorder={onReorder} />,
    );
    const scrollContainer = container.querySelector(
      '.conversation-list',
    ) as HTMLElement;
    scrollContainer.scrollTop = 10;
    const items = mockItemRects(container);

    // When: avvia il drag su Alice con piccolo movimento (10px) e poi scorre .conversation-list di +90px tenendo fermo il puntatore
    fireEvent.pointerDown(items[0], {
      pointerId: 31,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 31,
      pointerType: 'mouse',
      clientY: 40,
    });
    expect(items[0].style.transform).toBe('translate3d(0px, 10px, 0px)');

    scrollContainer.scrollTop = 100;
    fireEvent.scroll(scrollContainer);

    // Then: rawDeltaY include scrollDelta (+90) -> totale 100px e fratelli traslati per targetIndex 2
    expect(items[0].style.transform).toBe('translate3d(0px, 100px, 0px)');
    expect(items[1].style.transform).toBe('translate3d(0px, -62px, 0px)');
    expect(items[2].style.transform).toBe('translate3d(0px, -62px, 0px)');

    // When: rilascia
    fireEvent.pointerUp(window, {
      pointerId: 31,
      pointerType: 'mouse',
      clientY: 40,
    });

    // Then: onReorder riceve l'indice target compensato dallo scroll (2)
    expect(onReorder).toHaveBeenCalledWith(aliceKey, 2);
  });

  it('esegue flush di layout prima della transizione FLIP e scarta un settle pendente se sovrascritto prima del cambio keys', () => {
    // Given
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const onReorder = vi.fn();
    const { container, rerender } = render(
      <DragHarness keys={[aliceKey, bobKey, carolKey]} onReorder={onReorder} />,
    );
    const items = mockItemRects(container);
    const rectSpy = vi.spyOn(items[0], 'getBoundingClientRect');

    // When: trascina Alice a deltaY=100 (settledDeltaY=124 -> invertDeltaY=-24) e rilascia
    fireEvent.pointerDown(items[0], {
      pointerId: 41,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 41,
      pointerType: 'mouse',
      clientY: 100,
    });
    // deltaY = 70 -> targetIndex = 1 (settledDeltaY = 62 -> invertDeltaY = 8)
    fireEvent.pointerUp(window, {
      pointerId: 41,
      pointerType: 'mouse',
      clientY: 100,
    });
    expect(onReorder).toHaveBeenCalledWith(aliceKey, 1);

    rectSpy.mockClear();

    // When: React committa il nuovo ordine keys -> parte animateElementSettle
    rerender(
      <DragHarness keys={[bobKey, aliceKey, carolKey]} onReorder={onReorder} />,
    );

    // Then: invert transform applicato e layout flushato con getBoundingClientRect prima del rAF
    expect(items[0].getAttribute('data-settling')).toBe('true');
    expect(items[0].style.transition).toBe('none');
    expect(items[0].style.transform).toBe('translate3d(0px, 8px, 0px)');
    expect(rectSpy).toHaveBeenCalled();

    // When: il frame rAF scatta -> attiva la transizione verso translate3d(0, 0, 0)
    rafCallbacks.forEach(cb => cb(16));
    expect(items[0].style.transition).toContain('transform 160ms');
    expect(items[0].style.transform).toBe('translate3d(0px, 0px, 0px)');

    // When: nuovo drag lascia un pendingSettle, ma un nuovo pointerDown lo sovrascrive prima che keys cambi
    const reorderedItems = mockItemRects(container);
    fireEvent.pointerDown(reorderedItems[0], {
      pointerId: 42,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerMove(window, {
      pointerId: 42,
      pointerType: 'mouse',
      clientY: 100,
    });
    fireEvent.pointerUp(window, {
      pointerId: 42,
      pointerType: 'mouse',
      clientY: 100,
    });
    // Nuova interazione prima del re-render di keys
    fireEvent.pointerDown(reorderedItems[0], {
      pointerId: 43,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      clientY: 30,
    });
    fireEvent.pointerUp(window, {
      pointerId: 43,
      pointerType: 'mouse',
      clientY: 30,
    });

    // When: keys cambia in seguito
    rerender(
      <DragHarness keys={[aliceKey, bobKey, carolKey]} onReorder={onReorder} />,
    );

    // Then: il vecchio pendingSettle era stato scartato e nessun elemento entra in data-settling
    expect(container.querySelector('[data-settling="true"]')).toBeNull();
  });
});

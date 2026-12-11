import { useLayoutEffect, useRef } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearChatScrollPositions,
  loadChatScrollPosition,
  type ChatScrollPosition,
} from '../../../infrastructure/layout/chatScrollPositions';
import { useScrollPositionPersistence } from '../useScrollPositionPersistence';

type HarnessProps = {
  scopeKey: string;
  latestMessageId?: string;
  lastSeenMessageId?: string;
  jumpingToBottom?: boolean;
  pendingRestoreTarget?: ChatScrollPosition;
  initialScrollTop?: number;
  clientHeight?: number;
  scrollHeight?: number;
};

const PersistenceHarness = ({
  clientHeight = 500,
  initialScrollTop = 0,
  jumpingToBottom = false,
  lastSeenMessageId = 'm2',
  latestMessageId = 'm3',
  pendingRestoreTarget,
  scopeKey,
  scrollHeight = 1400,
}: HarnessProps) => {
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const lastSeenMessageIdRef = useRef<string | undefined>(lastSeenMessageId);
  const jumpingToBottomRef = useRef(jumpingToBottom);
  const hasNewerRef = useRef(false);
  const initializedRef = useRef(false);

  useLayoutEffect(() => {
    lastSeenMessageIdRef.current = lastSeenMessageId;
    jumpingToBottomRef.current = jumpingToBottom;
  }, [jumpingToBottom, lastSeenMessageId]);

  const { persistBottomPosition, schedulePersist } =
    useScrollPositionPersistence({
      scopeKey,
      messagesRef,
      lastSeenMessageIdRef,
      hasNewerRef,
      jumpingToBottomRef,
      getLatestMessageId: () => latestMessageId,
      getPendingRestoreTarget: () => pendingRestoreTarget,
    });

  const attachContainer = (node: HTMLDivElement | null) => {
    messagesRef.current = node;
    if (node && !initializedRef.current) {
      initializedRef.current = true;
      Object.defineProperty(node, 'clientHeight', {
        configurable: true,
        value: clientHeight,
      });
      Object.defineProperty(node, 'scrollHeight', {
        configurable: true,
        value: scrollHeight,
      });
      node.scrollTop = initialScrollTop;
    }
  };

  const handleScheduleAnchored = () => {
    const container = messagesRef.current;
    if (!container) return;
    schedulePersist(
      {
        atBottom: false,
        scrollTop: container.scrollTop,
        lastSeenMessageId: lastSeenMessageIdRef.current,
      },
      true,
    );
  };

  const handlePersistBottom = () => {
    const container = messagesRef.current;
    if (!container) return;
    persistBottomPosition(container.scrollTop, latestMessageId);
  };

  return (
    <div>
      <div ref={attachContainer} data-testid="scroll-box">
        <article data-message-id="m1">m1</article>
        <article data-message-id="m2">m2</article>
        <article data-message-id="m3">m3</article>
      </div>
      <button type="button" onClick={handleScheduleAnchored}>
        Schedule Anchored
      </button>
      <button type="button" onClick={handlePersistBottom}>
        Persist Bottom
      </button>
    </div>
  );
};

const mockRect = (top: number, height: number): DOMRect =>
  ({
    top,
    bottom: top + height,
    left: 0,
    right: 400,
    width: 400,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

describe('useScrollPositionPersistence', () => {
  beforeEach(() => {
    clearChatScrollPositions();
  });

  afterEach(() => {
    cleanup();
    clearChatScrollPositions();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('esegue il debounce del salvataggio e cattura l ancora visibile al commit', () => {
    // Given: un contenitore scrollato con un messaggio visibile m2 a +18px dal top
    vi.useFakeTimers();
    render(
      <PersistenceHarness
        scopeKey="persist-debounce"
        initialScrollTop={220}
        lastSeenMessageId="m2"
      />,
    );
    const box = screen.getByTestId('scroll-box') as HTMLDivElement;
    box.getBoundingClientRect = () => mockRect(100, 500);
    const m1 = box.querySelector('[data-message-id="m1"]') as HTMLElement;
    const m2 = box.querySelector('[data-message-id="m2"]') as HTMLElement;
    m1.getBoundingClientRect = () => mockRect(10, 80);
    m2.getBoundingClientRect = () => mockRect(118, 80);

    // When: vengono programmati due salvataggi ravvicinati prima dei 120ms
    act(() => {
      box.scrollTop = 220;
      screen.getByRole('button', { name: 'Schedule Anchored' }).click();
    });
    act(() => {
      vi.advanceTimersByTime(60);
      box.scrollTop = 260;
      screen.getByRole('button', { name: 'Schedule Anchored' }).click();
    });

    // Then: nulla è stato salvato prima della scadenza del debounce
    expect(loadChatScrollPosition('persist-debounce')).toBeUndefined();

    // When: scadono i 120ms dall'ultimo evento
    act(() => {
      vi.advanceTimersByTime(120);
    });

    // Then: salva una sola volta con scrollTop aggiornato e ancora m2 (+18px)
    expect(loadChatScrollPosition('persist-debounce')).toEqual({
      atBottom: false,
      scrollTop: 260,
      lastSeenMessageId: 'm2',
      anchorMessageId: 'm2',
      anchorOffset: 18,
    });
  });

  it('esegue il flush sincrono di ancora e posizione in fondo su pagehide senza attendere il debounce', () => {
    // Given: una posizione non in fondo schedulata con debounce pendente
    vi.useFakeTimers();
    render(
      <PersistenceHarness
        scopeKey="persist-pagehide-anchor"
        initialScrollTop={310}
        lastSeenMessageId="m2"
      />,
    );
    const box = screen.getByTestId('scroll-box') as HTMLDivElement;
    box.getBoundingClientRect = () => mockRect(0, 500);
    const m1 = box.querySelector('[data-message-id="m1"]') as HTMLElement;
    const m2 = box.querySelector('[data-message-id="m2"]') as HTMLElement;
    m1.getBoundingClientRect = () => mockRect(-90, 80);
    m2.getBoundingClientRect = () => mockRect(14, 80);

    act(() => {
      screen.getByRole('button', { name: 'Schedule Anchored' }).click();
    });
    expect(loadChatScrollPosition('persist-pagehide-anchor')).toBeUndefined();

    // When: scatta pagehide prima dello scadere del debounce
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });

    // Then: la posizione con ancora viene salvata immediatamente
    expect(loadChatScrollPosition('persist-pagehide-anchor')).toEqual({
      atBottom: false,
      scrollTop: 310,
      lastSeenMessageId: 'm2',
      anchorMessageId: 'm2',
      anchorOffset: 14,
    });
  });

  it('persiste correttamente la posizione atBottom tramite helper dedicato e su pagehide durante jumpToBottom', () => {
    // Given: contenitore con salto al fondo attivo
    render(
      <PersistenceHarness
        scopeKey="persist-bottom"
        initialScrollTop={100}
        clientHeight={500}
        scrollHeight={1400}
        latestMessageId="m3"
        jumpingToBottom={true}
      />,
    );

    // When: scatta pagehide mentre jumpingToBottom è attivo
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });

    // Then: salva atBottom=true con scrollTop al fondo (1400 - 500 = 900) e ultimo messaggio visto
    expect(loadChatScrollPosition('persist-bottom')).toEqual({
      atBottom: true,
      scrollTop: 900,
      lastSeenMessageId: 'm3',
    });

    // When: viene invocato direttamente persistBottomPosition
    const box = screen.getByTestId('scroll-box') as HTMLDivElement;
    box.scrollTop = 950;
    act(() => {
      screen.getByRole('button', { name: 'Persist Bottom' }).click();
    });

    // Then: salva atBottom=true con lo scrollTop passato
    expect(loadChatScrollPosition('persist-bottom')).toEqual({
      atBottom: true,
      scrollTop: 950,
      lastSeenMessageId: 'm3',
    });
  });
});

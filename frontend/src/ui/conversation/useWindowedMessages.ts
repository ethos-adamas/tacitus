import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { loadChatScrollPosition } from '../../infrastructure/layout/chatScrollPositions';

export const INITIAL_WINDOW_SIZE = 60;
export const WINDOW_LOAD_STEP = 40;
export const MAX_WINDOW_SIZE = 160;
const EDGE_THRESHOLD_PX = 240;

type WindowedMessage = Readonly<{ id: string }>;

type MessageWindowState = {
  scopeKey: string;
  start: number;
  end: number;
  pinnedToTail: boolean;
  initializedWithMessages: boolean;
};

type ScrollCompensationAnchor = {
  direction: 'older' | 'newer';
  anchorId?: string;
  anchorTopOffset: number;
  prevScrollHeight: number;
  prevScrollTop: number;
};

const computeCenteredWindow = (
  total: number,
  targetIndex: number,
  scopeKey: string,
): MessageWindowState => {
  if (total <= INITIAL_WINDOW_SIZE) {
    return {
      scopeKey,
      start: 0,
      end: total,
      pinnedToTail: true,
      initializedWithMessages: total > 0,
    };
  }
  const half = Math.floor(INITIAL_WINDOW_SIZE / 2);
  const end = Math.min(
    total,
    Math.max(INITIAL_WINDOW_SIZE, targetIndex + half),
  );
  const start = Math.max(0, end - INITIAL_WINDOW_SIZE);
  return {
    scopeKey,
    start,
    end,
    pinnedToTail: end >= total,
    initializedWithMessages: true,
  };
};

const computeInitialWindow = <T extends WindowedMessage>(
  messages: readonly T[],
  scopeKey: string,
  pendingJumpMessageId?: string,
): MessageWindowState => {
  const total = messages.length;
  if (total <= INITIAL_WINDOW_SIZE) {
    return {
      scopeKey,
      start: 0,
      end: total,
      pinnedToTail: true,
      initializedWithMessages: total > 0,
    };
  }

  if (pendingJumpMessageId) {
    const idx = messages.findIndex(item => item.id === pendingJumpMessageId);
    if (idx >= 0) {
      return computeCenteredWindow(total, idx, scopeKey);
    }
  }

  const saved = loadChatScrollPosition(scopeKey);
  if (saved && !saved.atBottom && saved.anchorMessageId) {
    const idx = messages.findIndex(item => item.id === saved.anchorMessageId);
    if (idx >= 0) {
      return computeCenteredWindow(total, idx, scopeKey);
    }
  }

  return {
    scopeKey,
    start: Math.max(0, total - INITIAL_WINDOW_SIZE),
    end: total,
    pinnedToTail: true,
    initializedWithMessages: true,
  };
};

const captureCompensationAnchor = (
  container: HTMLElement | null,
  direction: 'older' | 'newer',
): ScrollCompensationAnchor | undefined => {
  if (!container) return undefined;
  const containerRect = container.getBoundingClientRect();
  const nodes = container.querySelectorAll<HTMLElement>('[data-message-id]');
  let anchorNode: HTMLElement | undefined;
  if (containerRect.height > 0 && nodes.length > 0) {
    if (direction === 'older') {
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.bottom > containerRect.top + 1) {
          anchorNode = node;
          break;
        }
      }
    } else {
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        const node = nodes[i];
        const rect = node.getBoundingClientRect();
        if (rect.top < containerRect.bottom - 1) {
          anchorNode = node;
          break;
        }
      }
    }
  }
  const anchorRect = anchorNode?.getBoundingClientRect();
  return {
    direction,
    anchorId: anchorNode?.dataset.messageId,
    anchorTopOffset: anchorRect ? anchorRect.top - containerRect.top : 0,
    prevScrollHeight: container.scrollHeight,
    prevScrollTop: container.scrollTop,
  };
};

const findMessageElement = (
  container: HTMLElement,
  messageId: string,
): HTMLElement | undefined => {
  const nodes = container.querySelectorAll<HTMLElement>('[data-message-id]');
  for (const node of nodes) {
    if (node.dataset.messageId === messageId) return node;
  }
  return undefined;
};

type UseWindowedMessagesParams<T extends WindowedMessage> = {
  messages: readonly T[];
  messagesRef: RefObject<HTMLDivElement | null>;
  scopeKey: string;
  pendingJumpMessageId?: string;
};

export type RevealMessageResult = 'visible' | 'pending' | 'missing';

export const useWindowedMessages = <T extends WindowedMessage>({
  messages,
  messagesRef,
  pendingJumpMessageId,
  scopeKey,
}: UseWindowedMessagesParams<T>) => {
  const [windowState, setWindowState] = useState<MessageWindowState>(() =>
    computeInitialWindow(messages, scopeKey, pendingJumpMessageId),
  );

  if (
    windowState.scopeKey !== scopeKey ||
    (!windowState.initializedWithMessages && messages.length > 0)
  ) {
    setWindowState(
      computeInitialWindow(messages, scopeKey, pendingJumpMessageId),
    );
  }

  const total = messages.length;
  const effectiveEnd =
    windowState.scopeKey === scopeKey && windowState.pinnedToTail
      ? total
      : Math.min(windowState.end, total);
  const rawStart =
    windowState.scopeKey === scopeKey
      ? Math.min(windowState.start, effectiveEnd)
      : Math.max(0, total - INITIAL_WINDOW_SIZE);
  const effectiveStart =
    windowState.pinnedToTail && effectiveEnd - rawStart > MAX_WINDOW_SIZE
      ? effectiveEnd - MAX_WINDOW_SIZE
      : rawStart;

  const hasOlder = effectiveStart > 0;
  const hasNewer = effectiveEnd < total;

  const visibleMessages = useMemo(
    () => messages.slice(effectiveStart, effectiveEnd),
    [effectiveEnd, effectiveStart, messages],
  );

  const previousBoundaryMessage =
    effectiveStart > 0 ? messages[effectiveStart - 1] : undefined;
  const nextBoundaryMessage =
    effectiveEnd < total ? messages[effectiveEnd] : undefined;

  const pendingAnchorRef = useRef<ScrollCompensationAnchor | undefined>(
    undefined,
  );
  const isCompensatingScrollRef = useRef(false);
  const compensationFrameRef = useRef<number | undefined>(undefined);
  const latestStateRef = useRef({
    messages,
    effectiveStart,
    effectiveEnd,
    hasOlder,
    hasNewer,
    scopeKey,
  });

  useEffect(() => {
    latestStateRef.current = {
      messages,
      effectiveStart,
      effectiveEnd,
      hasOlder,
      hasNewer,
      scopeKey,
    };
  }, [effectiveEnd, effectiveStart, hasNewer, hasOlder, messages, scopeKey]);

  const loadOlder = useCallback(() => {
    const current = latestStateRef.current;
    if (!current.hasOlder) return;
    pendingAnchorRef.current = captureCompensationAnchor(
      messagesRef.current,
      'older',
    );
    const nextStart = Math.max(0, current.effectiveStart - WINDOW_LOAD_STEP);
    const nextEnd = Math.min(current.effectiveEnd, nextStart + MAX_WINDOW_SIZE);
    setWindowState({
      scopeKey: current.scopeKey,
      start: nextStart,
      end: nextEnd,
      pinnedToTail: nextEnd >= current.messages.length,
      initializedWithMessages: current.messages.length > 0,
    });
  }, [messagesRef]);

  const loadNewer = useCallback(() => {
    const current = latestStateRef.current;
    if (!current.hasNewer) return;
    pendingAnchorRef.current = captureCompensationAnchor(
      messagesRef.current,
      'newer',
    );
    const nextEnd = Math.min(
      current.messages.length,
      current.effectiveEnd + WINDOW_LOAD_STEP,
    );
    const nextStart = Math.max(
      current.effectiveStart,
      nextEnd - MAX_WINDOW_SIZE,
    );
    setWindowState({
      scopeKey: current.scopeKey,
      start: nextStart,
      end: nextEnd,
      pinnedToTail: nextEnd >= current.messages.length,
      initializedWithMessages: current.messages.length > 0,
    });
  }, [messagesRef]);

  const snapToTail = useCallback(() => {
    const current = latestStateRef.current;
    const len = current.messages.length;
    pendingAnchorRef.current = undefined;
    setWindowState({
      scopeKey: current.scopeKey,
      start: Math.max(0, len - INITIAL_WINDOW_SIZE),
      end: len,
      pinnedToTail: true,
      initializedWithMessages: len > 0,
    });
  }, []);

  const revealMessage = useCallback(
    (messageId: string): RevealMessageResult => {
      const current = latestStateRef.current;
      const idx = current.messages.findIndex(item => item.id === messageId);
      if (idx < 0) return 'missing';
      if (idx >= current.effectiveStart && idx < current.effectiveEnd) {
        return 'visible';
      }
      pendingAnchorRef.current = undefined;
      setWindowState(
        computeCenteredWindow(current.messages.length, idx, current.scopeKey),
      );
      return 'pending';
    },
    [],
  );

  // Restore scroll position synchronously before browser paint after prepending/trimming messages.
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    const container = messagesRef.current;
    if (!anchor || !container) return;
    pendingAnchorRef.current = undefined;
    isCompensatingScrollRef.current = true;

    const containerRect = container.getBoundingClientRect();
    const anchorNode = anchor.anchorId
      ? findMessageElement(container, anchor.anchorId)
      : undefined;
    const nodeRect = anchorNode?.getBoundingClientRect();

    if (
      containerRect.height > 0 &&
      nodeRect &&
      (nodeRect.height > 0 || nodeRect.width > 0)
    ) {
      const delta = nodeRect.top - containerRect.top - anchor.anchorTopOffset;
      if (Math.abs(delta) > 0.5) {
        container.scrollTop += delta;
      }
    } else if (anchor.direction === 'older') {
      const heightDiff = container.scrollHeight - anchor.prevScrollHeight;
      if (heightDiff !== 0) {
        container.scrollTop = Math.max(0, anchor.prevScrollTop + heightDiff);
      }
    }

    if (compensationFrameRef.current !== undefined) {
      cancelAnimationFrame(compensationFrameRef.current);
    }
    compensationFrameRef.current = requestAnimationFrame(() => {
      compensationFrameRef.current = undefined;
      isCompensatingScrollRef.current = false;
    });
  }, [effectiveEnd, effectiveStart, messagesRef, scopeKey]);

  useEffect(
    () => () => {
      if (compensationFrameRef.current !== undefined) {
        cancelAnimationFrame(compensationFrameRef.current);
        compensationFrameRef.current = undefined;
      }
      isCompensatingScrollRef.current = false;
    },
    [scopeKey],
  );

  useEffect(() => {
    const container = messagesRef.current;
    if (!container) return undefined;
    const handleScroll = () => {
      if (
        isCompensatingScrollRef.current ||
        !container.isConnected ||
        container.clientHeight <= 0
      ) {
        return;
      }
      const current = latestStateRef.current;
      if (current.hasOlder && container.scrollTop <= EDGE_THRESHOLD_PX) {
        loadOlder();
        return;
      }
      if (current.hasNewer) {
        const distanceFromBottom =
          container.scrollHeight - container.clientHeight - container.scrollTop;
        if (distanceFromBottom <= EDGE_THRESHOLD_PX) {
          loadNewer();
        }
      }
    };
    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
    };
  }, [loadNewer, loadOlder, messagesRef, scopeKey]);

  return {
    visibleMessages,
    startIndex: effectiveStart,
    endIndex: effectiveEnd,
    hasOlder,
    hasNewer,
    previousBoundaryMessage,
    nextBoundaryMessage,
    loadOlder,
    loadNewer,
    snapToTail,
    revealMessage,
    isCompensatingScrollRef,
  };
};

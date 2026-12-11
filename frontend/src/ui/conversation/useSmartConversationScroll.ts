import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  type ChatScrollPosition,
  loadChatScrollPosition,
  saveChatScrollPosition,
} from '../../infrastructure/layout/chatScrollPositions';

const NEAR_BOTTOM_THRESHOLD_PX = 80;
const SAVE_DEBOUNCE_MS = 120;
const RESTORE_SETTLE_WINDOW_MS = 2500;

export type SmartScrollMessage = {
  id: string;
  direzione: 'ricevuto' | 'inviato';
};

type UseSmartConversationScrollParams = {
  messagesRef: RefObject<HTMLDivElement | null>;
  messages: readonly SmartScrollMessage[];
  scopeKey: string;
  scrollToBottom: () => void;
  hasNewer?: boolean;
  onSnapToTail?: () => void;
  isAdjustingScrollRef?: RefObject<boolean>;
};

type NewMessagesState = {
  scopeKey: string;
  count: number;
};

type ScrolledUpState = {
  scopeKey: string;
  scrolledUp: boolean;
};

type MessageSnapshot = {
  scopeKey: string;
  count: number;
  lastId: string | undefined;
};

type PendingRestore = {
  scopeKey: string;
  target: ChatScrollPosition;
  settleUntil: number;
};

type RestoreOutcome = {
  nearBottom: boolean;
  incomplete: boolean;
};

const isContainerNearBottom = (container: HTMLElement): boolean =>
  container.scrollHeight - container.clientHeight - container.scrollTop <=
  NEAR_BOTTOM_THRESHOLD_PX;

const captureAnchor = (
  container: HTMLElement,
): { anchorMessageId: string; anchorOffset: number } | undefined => {
  const nodes = container.querySelectorAll<HTMLElement>('[data-message-id]');
  if (nodes.length === 0) return undefined;
  const containerRect = container.getBoundingClientRect();
  if (containerRect.height <= 0) return undefined;
  for (const node of nodes) {
    const id = node.dataset.messageId;
    if (!id) continue;
    const rect = node.getBoundingClientRect();
    if (rect.height <= 0 && rect.width <= 0) continue;
    if (rect.bottom > containerRect.top + 1) {
      return {
        anchorMessageId: id,
        anchorOffset: Math.round(rect.top - containerRect.top),
      };
    }
  }
  return undefined;
};

const findMessageNode = (
  container: HTMLElement,
  messageId: string,
): HTMLElement | undefined => {
  const nodes = container.querySelectorAll<HTMLElement>('[data-message-id]');
  for (const node of nodes) {
    if (node.dataset.messageId === messageId) return node;
  }
  return undefined;
};

const readLivePosition = (
  container: HTMLElement | null,
  lastSeenMessageId: string | undefined,
  hasNewer = false,
): ChatScrollPosition | undefined => {
  if (!container || !container.isConnected || container.clientHeight <= 0) {
    return undefined;
  }
  const nearBottom = !hasNewer && isContainerNearBottom(container);
  const anchor = nearBottom ? undefined : captureAnchor(container);
  return {
    atBottom: nearBottom,
    scrollTop: container.scrollTop,
    lastSeenMessageId,
    ...(anchor ?? {}),
  };
};

const applySavedPosition = (
  container: HTMLElement,
  target: ChatScrollPosition,
  scrollToBottom: () => void,
): RestoreOutcome => {
  if (target.atBottom) {
    scrollToBottom();
    return { nearBottom: true, incomplete: false };
  }

  const maxScrollTop = Math.max(
    0,
    container.scrollHeight - container.clientHeight,
  );
  if (maxScrollTop <= 0) {
    return { nearBottom: false, incomplete: true };
  }

  let desiredTop = target.scrollTop;
  if (target.anchorMessageId) {
    const node = findMessageNode(container, target.anchorMessageId);
    if (node) {
      const containerRect = container.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      if (
        containerRect.height > 0 &&
        (nodeRect.height > 0 || nodeRect.width > 0)
      ) {
        desiredTop =
          container.scrollTop +
          (nodeRect.top - containerRect.top) -
          (target.anchorOffset ?? 0);
      }
    }
  }

  const clampedTop = Math.min(Math.max(0, desiredTop), maxScrollTop);
  const clampedAtBottom = desiredTop > maxScrollTop + 1;
  container.scrollTop = clampedTop;
  const nearBottom = !clampedAtBottom && isContainerNearBottom(container);
  return { nearBottom, incomplete: clampedAtBottom };
};

const collectAppendedMessages = (
  messages: readonly SmartScrollMessage[],
  previous: MessageSnapshot,
): readonly SmartScrollMessage[] => {
  if (messages.length <= previous.count) return [];
  if (previous.count === 0) return messages;
  const previousLastIndex =
    previous.lastId !== undefined
      ? messages.findLastIndex(message => message.id === previous.lastId)
      : -1;
  return previousLastIndex >= 0
    ? messages.slice(previousLastIndex + 1)
    : messages.slice(previous.count);
};

const countIncomingAfter = (
  messages: readonly SmartScrollMessage[],
  lastSeenMessageId: string | undefined,
): number => {
  if (!lastSeenMessageId) return 0;
  const index = messages.findLastIndex(
    message => message.id === lastSeenMessageId,
  );
  if (index < 0 || index >= messages.length - 1) return 0;
  return messages
    .slice(index + 1)
    .filter(message => message.direzione === 'ricevuto').length;
};

export const useSmartConversationScroll = ({
  hasNewer = false,
  isAdjustingScrollRef,
  messages,
  messagesRef,
  onSnapToTail,
  scopeKey,
  scrollToBottom,
}: UseSmartConversationScrollParams): {
  newMessagesCount: number;
  showScrollToBottom: boolean;
  jumpToBottom: () => void;
  cancelPendingRestore: () => void;
} => {
  const [trackedScopeKey, setTrackedScopeKey] = useState(scopeKey);
  const [newMessagesState, setNewMessagesState] = useState<NewMessagesState>({
    scopeKey,
    count: 0,
  });
  const [scrolledUpState, setScrolledUpState] = useState<ScrolledUpState>({
    scopeKey,
    scrolledUp: false,
  });

  if (trackedScopeKey !== scopeKey) {
    setTrackedScopeKey(scopeKey);
    setNewMessagesState({ scopeKey, count: 0 });
    setScrolledUpState({ scopeKey, scrolledUp: false });
  }

  const wasNearBottomRef = useRef(true);
  const jumpingToBottomRef = useRef(false);
  const pendingTailScrollRef = useRef(false);
  const lastJumpScrollTopRef = useRef(0);
  const previousSnapshotRef = useRef<MessageSnapshot | undefined>(undefined);
  const latestMessagesRef = useRef(messages);
  const hasNewerRef = useRef(hasNewer);
  const lastSeenMessageIdRef = useRef<string | undefined>(messages.at(-1)?.id);
  const lastLivePositionRef = useRef<ChatScrollPosition | undefined>(undefined);
  const pendingRestoreRef = useRef<PendingRestore | undefined>(undefined);
  const programmaticScrollTopRef = useRef<number | undefined>(undefined);
  const disconnectRestoreObserversRef = useRef<(() => void) | undefined>(
    undefined,
  );
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  useEffect(() => {
    latestMessagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    hasNewerRef.current = hasNewer;
  }, [hasNewer]);

  useLayoutEffect(() => {
    if (!pendingTailScrollRef.current || hasNewer) return;
    pendingTailScrollRef.current = false;
    const container = messagesRef.current;
    scrollToBottom();
    if (container && container.isConnected && container.clientHeight > 0) {
      programmaticScrollTopRef.current = container.scrollTop;
      const latestId = latestMessagesRef.current.at(-1)?.id;
      const bottomPosition: ChatScrollPosition = {
        atBottom: true,
        scrollTop: container.scrollTop,
        lastSeenMessageId: latestId,
      };
      lastLivePositionRef.current = bottomPosition;
      saveChatScrollPosition(scopeKey, bottomPosition);
    }
  }, [hasNewer, messagesRef, scopeKey, scrollToBottom]);

  const setScrolledUp = useCallback(
    (scrolledUp: boolean) => {
      setScrolledUpState(current =>
        current.scopeKey === scopeKey && current.scrolledUp === scrolledUp
          ? current
          : { scopeKey, scrolledUp },
      );
    },
    [scopeKey],
  );

  const resetNewMessages = useCallback(() => {
    setNewMessagesState(current =>
      current.scopeKey === scopeKey && current.count === 0
        ? current
        : { scopeKey, count: 0 },
    );
  }, [scopeKey]);

  const cancelPendingRestore = useCallback(() => {
    pendingRestoreRef.current = undefined;
    programmaticScrollTopRef.current = undefined;
    disconnectRestoreObserversRef.current?.();
  }, []);

  const flushSavedPosition = useCallback(
    (container: HTMLElement | null) => {
      if (saveTimerRef.current !== undefined) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = undefined;
      }
      if (jumpingToBottomRef.current) {
        const atBottomPosition: ChatScrollPosition = {
          atBottom: true,
          scrollTop:
            container && container.isConnected && container.clientHeight > 0
              ? Math.max(0, container.scrollHeight - container.clientHeight)
              : (lastLivePositionRef.current?.scrollTop ?? 0),
          lastSeenMessageId: latestMessagesRef.current.at(-1)?.id,
        };
        lastLivePositionRef.current = atBottomPosition;
        saveChatScrollPosition(scopeKey, atBottomPosition);
        return;
      }
      const pending = pendingRestoreRef.current;
      if (
        pending &&
        pending.scopeKey === scopeKey &&
        !pending.target.atBottom
      ) {
        lastLivePositionRef.current = pending.target;
        saveChatScrollPosition(scopeKey, pending.target);
        return;
      }
      const live = readLivePosition(
        container,
        lastSeenMessageIdRef.current,
        hasNewerRef.current,
      );
      const toSave = live ?? lastLivePositionRef.current;
      if (!toSave) return;
      if (live) {
        lastLivePositionRef.current = live;
      }
      saveChatScrollPosition(scopeKey, toSave);
    },
    [scopeKey],
  );

  // Flush synchronously BEFORE React detaches the DOM node on unmount or scope change.
  useLayoutEffect(() => {
    const container = messagesRef.current;
    return () => {
      flushSavedPosition(container);
    };
  }, [flushSavedPosition, messagesRef]);

  useEffect(() => {
    const container = messagesRef.current;
    if (!container) return undefined;

    const schedulePersist = (
      position: ChatScrollPosition,
      captureAnchorOnCommit = false,
    ) => {
      lastLivePositionRef.current = position;
      if (saveTimerRef.current !== undefined) {
        clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = undefined;
        const resolved: ChatScrollPosition =
          captureAnchorOnCommit &&
          container.isConnected &&
          container.clientHeight > 0
            ? {
                ...position,
                scrollTop: container.scrollTop,
                ...(captureAnchor(container) ?? {}),
              }
            : position;
        lastLivePositionRef.current = resolved;
        saveChatScrollPosition(scopeKey, resolved);
      }, SAVE_DEBOUNCE_MS);
    };

    let observersConnected = false;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let mutationObserver: MutationObserver | undefined;
    let resizeObserver: ResizeObserver | undefined;

    const disconnectObservers = () => {
      if (settleTimer !== undefined) {
        clearTimeout(settleTimer);
        settleTimer = undefined;
      }
      if (!observersConnected) return;
      observersConnected = false;
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
    };
    disconnectRestoreObserversRef.current = disconnectObservers;

    const reapplyPendingRestore = () => {
      const pending = pendingRestoreRef.current;
      if (!pending || pending.scopeKey !== scopeKey) {
        disconnectObservers();
        return;
      }
      if (Date.now() > pending.settleUntil) {
        pendingRestoreRef.current = undefined;
        programmaticScrollTopRef.current = undefined;
        disconnectObservers();
        return;
      }
      if (!container.isConnected || container.clientHeight <= 0) return;

      const outcome = applySavedPosition(
        container,
        pending.target,
        scrollToBottom,
      );
      programmaticScrollTopRef.current = container.scrollTop;

      if (pending.target.atBottom) {
        wasNearBottomRef.current = true;
        setScrolledUp(false);
        const latestId = latestMessagesRef.current.at(-1)?.id;
        lastSeenMessageIdRef.current = latestId;
        lastLivePositionRef.current = {
          atBottom: true,
          scrollTop: container.scrollTop,
          lastSeenMessageId: latestId,
        };
        return;
      }

      wasNearBottomRef.current = outcome.nearBottom;
      setScrolledUp(!outcome.nearBottom);
      const latestId = latestMessagesRef.current.at(-1)?.id;
      const effectiveSeenId = outcome.nearBottom
        ? latestId
        : (pending.target.lastSeenMessageId ?? latestId);
      lastSeenMessageIdRef.current = effectiveSeenId;
      if (!outcome.incomplete) {
        const anchor = outcome.nearBottom
          ? undefined
          : (captureAnchor(container) ??
            (pending.target.anchorMessageId
              ? {
                  anchorMessageId: pending.target.anchorMessageId,
                  ...(pending.target.anchorOffset !== undefined
                    ? { anchorOffset: pending.target.anchorOffset }
                    : {}),
                }
              : undefined));
        lastLivePositionRef.current = {
          atBottom: outcome.nearBottom,
          scrollTop: container.scrollTop,
          lastSeenMessageId: effectiveSeenId,
          ...(anchor ?? {}),
        };
      }
    };

    const handleUserInteraction = () => {
      cancelPendingRestore();
    };

    const handleScroll = () => {
      if (isAdjustingScrollRef?.current) return;
      if (!container.isConnected || container.clientHeight <= 0) return;
      if (
        programmaticScrollTopRef.current !== undefined &&
        Math.abs(container.scrollTop - programmaticScrollTopRef.current) <= 2
      ) {
        programmaticScrollTopRef.current = undefined;
        return;
      }
      cancelPendingRestore();

      const nearBottom =
        !hasNewerRef.current && isContainerNearBottom(container);
      if (nearBottom) {
        jumpingToBottomRef.current = false;
        wasNearBottomRef.current = true;
        const latestId = latestMessagesRef.current.at(-1)?.id;
        lastSeenMessageIdRef.current = latestId;
        setScrolledUp(false);
        resetNewMessages();
        schedulePersist({
          atBottom: true,
          scrollTop: container.scrollTop,
          lastSeenMessageId: latestId,
        });
        return;
      }

      if (
        jumpingToBottomRef.current &&
        container.scrollTop >= lastJumpScrollTopRef.current
      ) {
        lastJumpScrollTopRef.current = container.scrollTop;
        wasNearBottomRef.current = true;
        return;
      }

      jumpingToBottomRef.current = false;
      wasNearBottomRef.current = false;
      setScrolledUp(true);
      schedulePersist(
        {
          atBottom: false,
          scrollTop: container.scrollTop,
          lastSeenMessageId: lastSeenMessageIdRef.current,
        },
        true,
      );
    };

    const handlePageHide = () => {
      flushSavedPosition(container);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushSavedPosition(container);
      }
    };

    let active = true;
    const handleFontsReady = () => {
      if (active) reapplyPendingRestore();
    };
    void document.fonts?.ready.then(handleFontsReady);

    const initialPending = pendingRestoreRef.current;
    if (initialPending && initialPending.scopeKey === scopeKey) {
      const remainingMs = Math.max(0, initialPending.settleUntil - Date.now());
      if (remainingMs > 0) {
        mutationObserver =
          typeof MutationObserver === 'undefined'
            ? undefined
            : new MutationObserver(() => {
                reapplyPendingRestore();
              });
        resizeObserver =
          typeof ResizeObserver === 'undefined'
            ? undefined
            : new ResizeObserver(() => {
                reapplyPendingRestore();
              });
        observersConnected = true;
        mutationObserver?.observe(container, {
          childList: true,
          subtree: true,
        });
        resizeObserver?.observe(container);
        settleTimer = setTimeout(() => {
          settleTimer = undefined;
          if (pendingRestoreRef.current?.scopeKey === scopeKey) {
            pendingRestoreRef.current = undefined;
            programmaticScrollTopRef.current = undefined;
          }
          disconnectObservers();
        }, remainingMs);
      } else {
        pendingRestoreRef.current = undefined;
        programmaticScrollTopRef.current = undefined;
      }
    }

    container.addEventListener('scroll', handleScroll, { passive: true });
    container.addEventListener('load', reapplyPendingRestore, true);
    container.addEventListener('wheel', handleUserInteraction, {
      passive: true,
    });
    container.addEventListener('touchstart', handleUserInteraction, {
      passive: true,
    });
    container.addEventListener('pointerdown', handleUserInteraction, {
      passive: true,
    });
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      active = false;
      disconnectObservers();
      if (disconnectRestoreObserversRef.current === disconnectObservers) {
        disconnectRestoreObserversRef.current = undefined;
      }
      container.removeEventListener('scroll', handleScroll);
      container.removeEventListener('load', reapplyPendingRestore, true);
      container.removeEventListener('wheel', handleUserInteraction);
      container.removeEventListener('touchstart', handleUserInteraction);
      container.removeEventListener('pointerdown', handleUserInteraction);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (saveTimerRef.current !== undefined) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = undefined;
      }
    };
  }, [
    cancelPendingRestore,
    flushSavedPosition,
    isAdjustingScrollRef,
    messagesRef,
    resetNewMessages,
    scopeKey,
    scrollToBottom,
    setScrolledUp,
  ]);

  useLayoutEffect(() => {
    const previous = previousSnapshotRef.current;
    const lastId = messages.at(-1)?.id;
    previousSnapshotRef.current = {
      scopeKey,
      count: messages.length,
      lastId,
    };

    if (!previous || previous.scopeKey !== scopeKey) {
      jumpingToBottomRef.current = false;
      lastLivePositionRef.current = undefined;
      const container = messagesRef.current;
      const saved = loadChatScrollPosition(scopeKey);
      if (container && saved && !saved.atBottom) {
        pendingRestoreRef.current = {
          scopeKey,
          target: saved,
          settleUntil: Date.now() + RESTORE_SETTLE_WINDOW_MS,
        };
        const outcome = applySavedPosition(container, saved, scrollToBottom);
        programmaticScrollTopRef.current = container.scrollTop;
        wasNearBottomRef.current = outcome.nearBottom;
        setScrolledUp(!outcome.nearBottom);
        const unseenIncoming = outcome.nearBottom
          ? 0
          : countIncomingAfter(messages, saved.lastSeenMessageId);
        setNewMessagesState({ scopeKey, count: unseenIncoming });
        const effectiveSeenId = outcome.nearBottom
          ? lastId
          : (saved.lastSeenMessageId ?? lastId);
        lastSeenMessageIdRef.current = effectiveSeenId;
        lastLivePositionRef.current = outcome.incomplete
          ? saved
          : {
              atBottom: outcome.nearBottom,
              scrollTop: container.scrollTop,
              lastSeenMessageId: effectiveSeenId,
              ...(saved.anchorMessageId
                ? {
                    anchorMessageId: saved.anchorMessageId,
                    ...(saved.anchorOffset !== undefined
                      ? { anchorOffset: saved.anchorOffset }
                      : {}),
                  }
                : {}),
            };
        return;
      }
      pendingRestoreRef.current = {
        scopeKey,
        target: {
          atBottom: true,
          scrollTop: container?.scrollHeight ?? 0,
          lastSeenMessageId: lastId,
        },
        settleUntil: Date.now() + RESTORE_SETTLE_WINDOW_MS,
      };
      wasNearBottomRef.current = true;
      lastSeenMessageIdRef.current = lastId;
      setScrolledUp(false);
      resetNewMessages();
      scrollToBottom();
      if (container) {
        programmaticScrollTopRef.current = container.scrollTop;
      }
      if (
        container &&
        container.isConnected &&
        container.clientHeight > 0 &&
        !(saved && !saved.atBottom && messages.length === 0)
      ) {
        const bottomPosition: ChatScrollPosition = {
          atBottom: true,
          scrollTop: container.scrollTop,
          lastSeenMessageId: lastId,
        };
        lastLivePositionRef.current = bottomPosition;
        saveChatScrollPosition(scopeKey, bottomPosition);
      }
      return;
    }

    const appended = collectAppendedMessages(messages, previous);
    if (appended.length === 0) return;

    const hasOwnMessage = appended.some(
      message => message.direzione === 'inviato',
    );
    if (hasOwnMessage) {
      cancelPendingRestore();
      jumpingToBottomRef.current = false;
      wasNearBottomRef.current = true;
      lastSeenMessageIdRef.current = lastId;
      setScrolledUp(false);
      resetNewMessages();
      if (hasNewerRef.current) {
        pendingTailScrollRef.current = true;
        onSnapToTail?.();
        return;
      }
      scrollToBottom();
      const container = messagesRef.current;
      if (container && container.isConnected && container.clientHeight > 0) {
        programmaticScrollTopRef.current = container.scrollTop;
        const bottomPosition: ChatScrollPosition = {
          atBottom: true,
          scrollTop: container.scrollTop,
          lastSeenMessageId: lastId,
        };
        lastLivePositionRef.current = bottomPosition;
        saveChatScrollPosition(scopeKey, bottomPosition);
      }
      return;
    }

    const container = messagesRef.current;
    const nearBottom =
      !hasNewerRef.current &&
      (wasNearBottomRef.current ||
        (container !== null &&
          container.isConnected &&
          container.clientHeight > 0 &&
          isContainerNearBottom(container)));

    if (nearBottom) {
      jumpingToBottomRef.current = false;
      wasNearBottomRef.current = true;
      lastSeenMessageIdRef.current = lastId;
      setScrolledUp(false);
      resetNewMessages();
      scrollToBottom();
      if (container && container.isConnected && container.clientHeight > 0) {
        programmaticScrollTopRef.current = container.scrollTop;
        const bottomPosition: ChatScrollPosition = {
          atBottom: true,
          scrollTop: container.scrollTop,
          lastSeenMessageId: lastId,
        };
        lastLivePositionRef.current = bottomPosition;
        saveChatScrollPosition(scopeKey, bottomPosition);
      }
      return;
    }

    setScrolledUp(true);
    setNewMessagesState(current => ({
      scopeKey,
      count:
        (current.scopeKey === scopeKey ? current.count : 0) + appended.length,
    }));
  }, [
    cancelPendingRestore,
    messages,
    messagesRef,
    onSnapToTail,
    resetNewMessages,
    scopeKey,
    scrollToBottom,
    setScrolledUp,
  ]);

  const jumpToBottom = useCallback(() => {
    cancelPendingRestore();
    const container = messagesRef.current;
    const latestId = latestMessagesRef.current.at(-1)?.id;
    lastSeenMessageIdRef.current = latestId;
    if (hasNewerRef.current) {
      pendingTailScrollRef.current = true;
      onSnapToTail?.();
      wasNearBottomRef.current = true;
      setScrolledUp(false);
      resetNewMessages();
      return;
    }
    if (container) {
      const reducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!reducedMotion && typeof container.scrollTo === 'function') {
        jumpingToBottomRef.current = !isContainerNearBottom(container);
        lastJumpScrollTopRef.current = container.scrollTop;
        container.scrollTo({
          top: container.scrollHeight,
          behavior: 'smooth',
        });
      } else {
        jumpingToBottomRef.current = false;
        container.scrollTop = container.scrollHeight;
      }
      const bottomPosition: ChatScrollPosition = {
        atBottom: true,
        scrollTop: Math.max(0, container.scrollHeight - container.clientHeight),
        lastSeenMessageId: latestId,
      };
      lastLivePositionRef.current = bottomPosition;
      saveChatScrollPosition(scopeKey, bottomPosition);
    }
    wasNearBottomRef.current = true;
    setScrolledUp(false);
    resetNewMessages();
  }, [
    cancelPendingRestore,
    messagesRef,
    onSnapToTail,
    resetNewMessages,
    scopeKey,
    setScrolledUp,
  ]);

  const newMessagesCount =
    newMessagesState.scopeKey === scopeKey ? newMessagesState.count : 0;
  const isScrolledUp =
    hasNewer ||
    (scrolledUpState.scopeKey === scopeKey
      ? scrolledUpState.scrolledUp
      : false);
  const showScrollToBottom = isScrolledUp || newMessagesCount > 0;

  return {
    newMessagesCount,
    showScrollToBottom,
    jumpToBottom,
    cancelPendingRestore,
  };
};

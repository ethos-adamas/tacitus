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
} from '../../infrastructure/layout/chatScrollPositions';
import {
  captureAnchor,
  isContainerNearBottom,
  useScrollPositionPersistence,
} from './useScrollPositionPersistence';
import {
  applySavedPosition,
  type AppliedRestoreInfo,
  useScrollRestoreSettler,
} from './useScrollRestoreSettler';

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

  useEffect(() => {
    latestMessagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    hasNewerRef.current = hasNewer;
  }, [hasNewer]);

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

  const getLatestMessageId = useCallback(
    () => latestMessagesRef.current.at(-1)?.id,
    [],
  );

  const setLastLivePositionRef = useRef<
    (position: ChatScrollPosition | undefined) => void
  >(() => {});

  const handleAppliedRestore = useCallback(
    ({ container, outcome, target }: AppliedRestoreInfo) => {
      const latestId = latestMessagesRef.current.at(-1)?.id;
      if (target.atBottom) {
        wasNearBottomRef.current = true;
        setScrolledUp(false);
        lastSeenMessageIdRef.current = latestId;
        setLastLivePositionRef.current({
          atBottom: true,
          scrollTop: container.scrollTop,
          lastSeenMessageId: latestId,
        });
        return;
      }

      wasNearBottomRef.current = outcome.nearBottom;
      setScrolledUp(!outcome.nearBottom);
      const effectiveSeenId = outcome.nearBottom
        ? latestId
        : (target.lastSeenMessageId ?? latestId);
      lastSeenMessageIdRef.current = effectiveSeenId;
      if (!outcome.incomplete) {
        const anchor = outcome.nearBottom
          ? undefined
          : (captureAnchor(container) ??
            (target.anchorMessageId
              ? {
                  anchorMessageId: target.anchorMessageId,
                  ...(target.anchorOffset !== undefined
                    ? { anchorOffset: target.anchorOffset }
                    : {}),
                }
              : undefined));
        setLastLivePositionRef.current({
          atBottom: outcome.nearBottom,
          scrollTop: container.scrollTop,
          lastSeenMessageId: effectiveSeenId,
          ...(anchor ?? {}),
        });
      }
    },
    [setScrolledUp],
  );

  const {
    beginRestore,
    cancelPendingRestore,
    consumeProgrammaticScroll,
    getPendingRestoreTarget,
    markProgrammaticScroll,
  } = useScrollRestoreSettler({
    scopeKey,
    messagesRef,
    scrollToBottom,
    onAppliedRestore: handleAppliedRestore,
  });

  const { persistBottomPosition, schedulePersist, setLastLivePosition } =
    useScrollPositionPersistence({
      scopeKey,
      messagesRef,
      lastSeenMessageIdRef,
      hasNewerRef,
      jumpingToBottomRef,
      getLatestMessageId,
      getPendingRestoreTarget,
    });

  useLayoutEffect(() => {
    setLastLivePositionRef.current = setLastLivePosition;
  }, [setLastLivePosition]);

  const scrollAndPersistBottom = useCallback(
    (container: HTMLElement | null, lastSeenMessageId?: string) => {
      scrollToBottom();
      if (container && container.isConnected && container.clientHeight > 0) {
        markProgrammaticScroll(container.scrollTop);
        persistBottomPosition(container.scrollTop, lastSeenMessageId);
      }
    },
    [markProgrammaticScroll, persistBottomPosition, scrollToBottom],
  );

  useLayoutEffect(() => {
    if (!pendingTailScrollRef.current || hasNewer) return;
    pendingTailScrollRef.current = false;
    scrollAndPersistBottom(messagesRef.current);
  }, [hasNewer, messagesRef, scrollAndPersistBottom]);

  useEffect(() => {
    const container = messagesRef.current;
    if (!container) return undefined;

    const handleScroll = () => {
      if (isAdjustingScrollRef?.current) return;
      if (!container.isConnected || container.clientHeight <= 0) return;
      if (consumeProgrammaticScroll(container.scrollTop)) return;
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

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
    };
  }, [
    cancelPendingRestore,
    consumeProgrammaticScroll,
    isAdjustingScrollRef,
    messagesRef,
    resetNewMessages,
    schedulePersist,
    scopeKey,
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
      setLastLivePosition(undefined);
      const container = messagesRef.current;
      const saved = loadChatScrollPosition(scopeKey);
      if (container && saved && !saved.atBottom) {
        beginRestore(saved);
        const outcome = applySavedPosition(container, saved, scrollToBottom);
        markProgrammaticScroll(container.scrollTop);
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
        setLastLivePosition(
          outcome.incomplete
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
              },
        );
        return;
      }
      beginRestore({
        atBottom: true,
        scrollTop: container?.scrollHeight ?? 0,
        lastSeenMessageId: lastId,
      });
      wasNearBottomRef.current = true;
      lastSeenMessageIdRef.current = lastId;
      setScrolledUp(false);
      resetNewMessages();
      scrollToBottom();
      if (container) {
        markProgrammaticScroll(container.scrollTop);
      }
      if (
        container &&
        container.isConnected &&
        container.clientHeight > 0 &&
        !(saved && !saved.atBottom && messages.length === 0)
      ) {
        persistBottomPosition(container.scrollTop, lastId);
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
      scrollAndPersistBottom(messagesRef.current, lastId);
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
      scrollAndPersistBottom(container, lastId);
      return;
    }

    setScrolledUp(true);
    setNewMessagesState(current => ({
      scopeKey,
      count:
        (current.scopeKey === scopeKey ? current.count : 0) + appended.length,
    }));
  }, [
    beginRestore,
    cancelPendingRestore,
    markProgrammaticScroll,
    messages,
    messagesRef,
    onSnapToTail,
    persistBottomPosition,
    resetNewMessages,
    scopeKey,
    scrollAndPersistBottom,
    scrollToBottom,
    setLastLivePosition,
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
      persistBottomPosition(
        Math.max(0, container.scrollHeight - container.clientHeight),
        latestId,
      );
    }
    wasNearBottomRef.current = true;
    setScrolledUp(false);
    resetNewMessages();
  }, [
    cancelPendingRestore,
    messagesRef,
    onSnapToTail,
    persistBottomPosition,
    resetNewMessages,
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

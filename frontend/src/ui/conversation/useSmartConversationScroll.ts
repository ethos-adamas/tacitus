import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  loadChatScrollPosition,
  saveChatScrollPosition,
} from '../../infrastructure/layout/chatScrollPositions';

const NEAR_BOTTOM_THRESHOLD_PX = 80;
const SAVE_DEBOUNCE_MS = 120;

export type SmartScrollMessage = {
  id: string;
  direzione: 'ricevuto' | 'inviato';
};

type UseSmartConversationScrollParams = {
  messagesRef: RefObject<HTMLDivElement | null>;
  messages: readonly SmartScrollMessage[];
  scopeKey: string;
  scrollToBottom: () => void;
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

const isContainerNearBottom = (container: HTMLElement): boolean =>
  container.scrollHeight - container.clientHeight - container.scrollTop <=
  NEAR_BOTTOM_THRESHOLD_PX;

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
  messages,
  messagesRef,
  scopeKey,
  scrollToBottom,
}: UseSmartConversationScrollParams): {
  newMessagesCount: number;
  showScrollToBottom: boolean;
  jumpToBottom: () => void;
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
  const lastJumpScrollTopRef = useRef(0);
  const previousSnapshotRef = useRef<MessageSnapshot | undefined>(undefined);
  const latestMessagesRef = useRef(messages);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  useEffect(() => {
    latestMessagesRef.current = messages;
  }, [messages]);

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

  const persistCurrentPosition = useCallback(
    (container: HTMLElement | null) => {
      if (!container) return;
      const nearBottom = isContainerNearBottom(container);
      saveChatScrollPosition(scopeKey, {
        atBottom: nearBottom,
        scrollTop: container.scrollTop,
        lastSeenMessageId: latestMessagesRef.current.at(-1)?.id,
      });
    },
    [scopeKey],
  );

  useEffect(() => {
    const container = messagesRef.current;
    if (!container) return undefined;

    const schedulePersist = () => {
      if (saveTimerRef.current !== undefined) {
        clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = undefined;
        persistCurrentPosition(container);
      }, SAVE_DEBOUNCE_MS);
    };

    const handleScroll = () => {
      const nearBottom = isContainerNearBottom(container);
      if (nearBottom) {
        jumpingToBottomRef.current = false;
        wasNearBottomRef.current = true;
        setScrolledUp(false);
        resetNewMessages();
        schedulePersist();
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
      schedulePersist();
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      if (saveTimerRef.current !== undefined) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = undefined;
      }
      persistCurrentPosition(container);
    };
  }, [
    messagesRef,
    persistCurrentPosition,
    resetNewMessages,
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
      const container = messagesRef.current;
      const saved = loadChatScrollPosition(scopeKey);
      if (
        container &&
        saved &&
        !saved.atBottom &&
        container.scrollHeight > container.clientHeight
      ) {
        const maxScrollTop = Math.max(
          0,
          container.scrollHeight - container.clientHeight,
        );
        container.scrollTop = Math.min(saved.scrollTop, maxScrollTop);
        const restoredNearBottom = isContainerNearBottom(container);
        wasNearBottomRef.current = restoredNearBottom;
        setScrolledUp(!restoredNearBottom);
        const unseenIncoming = restoredNearBottom
          ? 0
          : countIncomingAfter(messages, saved.lastSeenMessageId);
        setNewMessagesState({ scopeKey, count: unseenIncoming });
        return;
      }
      wasNearBottomRef.current = true;
      setScrolledUp(false);
      resetNewMessages();
      scrollToBottom();
      if (container) {
        saveChatScrollPosition(scopeKey, {
          atBottom: true,
          scrollTop: container.scrollTop,
          lastSeenMessageId: lastId,
        });
      }
      return;
    }

    const appended = collectAppendedMessages(messages, previous);
    if (appended.length === 0) return;

    const hasOwnMessage = appended.some(
      message => message.direzione === 'inviato',
    );
    if (hasOwnMessage) {
      jumpingToBottomRef.current = false;
      wasNearBottomRef.current = true;
      setScrolledUp(false);
      resetNewMessages();
      scrollToBottom();
      const container = messagesRef.current;
      if (container) {
        saveChatScrollPosition(scopeKey, {
          atBottom: true,
          scrollTop: container.scrollTop,
          lastSeenMessageId: lastId,
        });
      }
      return;
    }

    const container = messagesRef.current;
    const nearBottom =
      wasNearBottomRef.current ||
      (container !== null && isContainerNearBottom(container));

    if (nearBottom) {
      jumpingToBottomRef.current = false;
      wasNearBottomRef.current = true;
      setScrolledUp(false);
      resetNewMessages();
      scrollToBottom();
      if (container) {
        saveChatScrollPosition(scopeKey, {
          atBottom: true,
          scrollTop: container.scrollTop,
          lastSeenMessageId: lastId,
        });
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
    messages,
    messagesRef,
    resetNewMessages,
    scopeKey,
    scrollToBottom,
    setScrolledUp,
  ]);

  const jumpToBottom = useCallback(() => {
    const container = messagesRef.current;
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
      saveChatScrollPosition(scopeKey, {
        atBottom: true,
        scrollTop: Math.max(0, container.scrollHeight - container.clientHeight),
        lastSeenMessageId: latestMessagesRef.current.at(-1)?.id,
      });
    }
    wasNearBottomRef.current = true;
    setScrolledUp(false);
    resetNewMessages();
  }, [messagesRef, resetNewMessages, scopeKey, setScrolledUp]);

  const newMessagesCount =
    newMessagesState.scopeKey === scopeKey ? newMessagesState.count : 0;
  const isScrolledUp =
    scrolledUpState.scopeKey === scopeKey ? scrolledUpState.scrolledUp : false;
  const showScrollToBottom = isScrolledUp || newMessagesCount > 0;

  return { newMessagesCount, showScrollToBottom, jumpToBottom };
};

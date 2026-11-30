import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

const NEAR_BOTTOM_THRESHOLD_PX = 80;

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

export const useSmartConversationScroll = ({
  messages,
  messagesRef,
  scopeKey,
  scrollToBottom,
}: UseSmartConversationScrollParams): {
  newMessagesCount: number;
  jumpToBottom: () => void;
} => {
  const [trackedScopeKey, setTrackedScopeKey] = useState(scopeKey);
  const [newMessagesState, setNewMessagesState] = useState<NewMessagesState>({
    scopeKey,
    count: 0,
  });

  if (trackedScopeKey !== scopeKey) {
    setTrackedScopeKey(scopeKey);
    setNewMessagesState({ scopeKey, count: 0 });
  }

  const wasNearBottomRef = useRef(true);
  const jumpingToBottomRef = useRef(false);
  const lastJumpScrollTopRef = useRef(0);
  const previousSnapshotRef = useRef<MessageSnapshot | undefined>(undefined);

  const resetNewMessages = useCallback(() => {
    setNewMessagesState(current =>
      current.scopeKey === scopeKey && current.count === 0
        ? current
        : { scopeKey, count: 0 },
    );
  }, [scopeKey]);

  useEffect(() => {
    const container = messagesRef.current;
    if (!container) return undefined;

    const handleScroll = () => {
      const nearBottom = isContainerNearBottom(container);
      if (nearBottom) {
        jumpingToBottomRef.current = false;
        wasNearBottomRef.current = true;
        resetNewMessages();
        return;
      }

      if (
        jumpingToBottomRef.current &&
        container.scrollTop > lastJumpScrollTopRef.current
      ) {
        lastJumpScrollTopRef.current = container.scrollTop;
        wasNearBottomRef.current = true;
        return;
      }

      jumpingToBottomRef.current = false;
      wasNearBottomRef.current = false;
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
    };
  }, [messagesRef, resetNewMessages, scopeKey]);

  useEffect(() => {
    const previous = previousSnapshotRef.current;
    const lastId = messages.at(-1)?.id;
    previousSnapshotRef.current = {
      scopeKey,
      count: messages.length,
      lastId,
    };

    if (!previous || previous.scopeKey !== scopeKey) {
      jumpingToBottomRef.current = false;
      wasNearBottomRef.current = true;
      resetNewMessages();
      scrollToBottom();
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
      resetNewMessages();
      scrollToBottom();
      return;
    }

    const container = messagesRef.current;
    const nearBottom =
      wasNearBottomRef.current ||
      (container !== null && isContainerNearBottom(container));

    if (nearBottom) {
      jumpingToBottomRef.current = false;
      wasNearBottomRef.current = true;
      resetNewMessages();
      scrollToBottom();
      return;
    }

    setNewMessagesState(current => ({
      scopeKey,
      count:
        (current.scopeKey === scopeKey ? current.count : 0) + appended.length,
    }));
  }, [messages, messagesRef, resetNewMessages, scopeKey, scrollToBottom]);

  const jumpToBottom = useCallback(() => {
    const container = messagesRef.current;
    if (container) {
      if (typeof container.scrollTo === 'function') {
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
    }
    wasNearBottomRef.current = true;
    resetNewMessages();
  }, [messagesRef, resetNewMessages]);

  const newMessagesCount =
    newMessagesState.scopeKey === scopeKey ? newMessagesState.count : 0;

  return { newMessagesCount, jumpToBottom };
};

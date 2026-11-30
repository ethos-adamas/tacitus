import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

const HIGHLIGHT_DURATION_MS = 1200;

export const useMessageJump = (
  messagesRef: RefObject<HTMLDivElement | null>,
  scopeKey?: string,
) => {
  const [highlightState, setHighlightState] = useState<
    { scopeKey?: string; messageId: string } | undefined
  >(undefined);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clearHighlightTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

  useEffect(() => {
    clearHighlightTimer();
    return clearHighlightTimer;
  }, [clearHighlightTimer, scopeKey]);

  const jumpToMessage = useCallback(
    (messageId: string): boolean => {
      const container = messagesRef.current;
      if (!container) return false;
      const elements = container.querySelectorAll('[data-message-id]');
      let target: HTMLElement | undefined;
      for (const element of elements) {
        if (
          element instanceof HTMLElement &&
          element.getAttribute('data-message-id') === messageId
        ) {
          target = element;
          break;
        }
      }
      if (!target) return false;
      target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      clearHighlightTimer();
      setHighlightState({ scopeKey, messageId });
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined;
        setHighlightState(undefined);
      }, HIGHLIGHT_DURATION_MS);
      return true;
    },
    [clearHighlightTimer, messagesRef, scopeKey],
  );

  const highlightedMessageId =
    highlightState !== undefined && highlightState.scopeKey === scopeKey
      ? highlightState.messageId
      : undefined;

  const jumpToNextUnreadReaction = useCallback(
    (unreadIds: readonly string[], onVisit: (messageId: string) => void) => {
      for (const messageId of unreadIds) {
        onVisit(messageId);
        if (jumpToMessage(messageId)) {
          break;
        }
      }
    },
    [jumpToMessage],
  );

  return {
    highlightedMessageId,
    jumpToMessage,
    jumpToNextUnreadReaction,
  };
};

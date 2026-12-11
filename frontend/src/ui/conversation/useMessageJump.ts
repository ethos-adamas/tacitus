import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { RevealMessageResult } from './useWindowedMessages';

const HIGHLIGHT_DURATION_MS = 1200;

const findMessageNode = (
  container: HTMLElement | null,
  messageId: string,
): HTMLElement | undefined => {
  if (!container) return undefined;
  const elements = container.querySelectorAll('[data-message-id]');
  for (const element of elements) {
    if (
      element instanceof HTMLElement &&
      element.getAttribute('data-message-id') === messageId
    ) {
      return element;
    }
  }
  return undefined;
};

export const useMessageJump = (
  messagesRef: RefObject<HTMLDivElement | null>,
  scopeKey?: string,
  revealMessage?: (messageId: string) => RevealMessageResult,
) => {
  const [highlightState, setHighlightState] = useState<
    { scopeKey?: string; messageId: string } | undefined
  >(undefined);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingScrollRef = useRef<
    { scopeKey?: string; messageId: string } | undefined
  >(undefined);

  const clearHighlightTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

  useEffect(() => {
    clearHighlightTimer();
    pendingScrollRef.current = undefined;
    return clearHighlightTimer;
  }, [clearHighlightTimer, scopeKey]);

  const startHighlight = useCallback(
    (messageId: string) => {
      clearHighlightTimer();
      setHighlightState({ scopeKey, messageId });
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined;
        setHighlightState(undefined);
      }, HIGHLIGHT_DURATION_MS);
    },
    [clearHighlightTimer, scopeKey],
  );

  // Scroll to a deferred target right after React mounts its windowed slice (no setState in effect).
  useLayoutEffect(() => {
    const pending = pendingScrollRef.current;
    if (!pending || pending.scopeKey !== scopeKey) return;
    const target = findMessageNode(messagesRef.current, pending.messageId);
    if (!target) return;
    pendingScrollRef.current = undefined;
    target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, [highlightState, messagesRef, scopeKey]);

  const jumpToMessage = useCallback(
    (messageId: string): boolean => {
      if (revealMessage) {
        const status = revealMessage(messageId);
        if (status === 'missing') return false;
        if (status === 'pending') {
          pendingScrollRef.current = { scopeKey, messageId };
          startHighlight(messageId);
          return true;
        }
      }
      const target = findMessageNode(messagesRef.current, messageId);
      if (!target) return false;
      pendingScrollRef.current = undefined;
      target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      startHighlight(messageId);
      return true;
    },
    [messagesRef, revealMessage, scopeKey, startHighlight],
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

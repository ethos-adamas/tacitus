import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { RevealMessageResult } from './useWindowedMessages';
import { findMessageNode } from './findMessageNode';

const HIGHLIGHT_DURATION_MS = 1200;

export const useMessageJump = (
  messagesRef: RefObject<HTMLDivElement | null>,
  scopeKey?: string,
  revealMessage?: (messageId: string) => RevealMessageResult,
) => {
  const [highlightState, setHighlightState] = useState<
    { scopeKey?: string; messageId: string } | undefined
  >(undefined);
  const [origin, setOrigin] = useState<{
    scopeKey?: string;
    messageId: string;
    offset: number;
  }>();
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingScrollRef = useRef<
    { scopeKey?: string; messageId: string; offset?: number } | undefined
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
    if (pending.offset !== undefined && messagesRef.current) {
      const container = messagesRef.current;
      container.scrollTop +=
        target.getBoundingClientRect().top -
        container.getBoundingClientRect().top -
        pending.offset;
    } else target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, [highlightState, messagesRef, scopeKey]);

  const jumpToMessage = useCallback(
    (messageId: string): boolean => {
      const container = messagesRef.current;
      const bounds = container?.getBoundingClientRect();
      let previous: typeof origin;
      if (container && bounds) {
        for (const node of container.querySelectorAll<HTMLElement>(
          '[data-message-id]',
        )) {
          const rect = node.getBoundingClientRect();
          if (
            rect.bottom > bounds.top &&
            rect.top < bounds.bottom &&
            node.dataset.messageId
          ) {
            previous = {
              scopeKey,
              messageId: node.dataset.messageId,
              offset: rect.top - bounds.top,
            };
            break;
          }
        }
      }
      if (revealMessage) {
        const status = revealMessage(messageId);
        if (status === 'missing') return false;
        if (status === 'pending') {
          if (previous) setOrigin(previous);
          pendingScrollRef.current = { scopeKey, messageId };
          startHighlight(messageId);
          return true;
        }
      }
      const target = findMessageNode(messagesRef.current, messageId);
      if (!target) return false;
      if (previous) setOrigin(previous);
      pendingScrollRef.current = undefined;
      target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      startHighlight(messageId);
      return true;
    },
    [messagesRef, revealMessage, scopeKey, startHighlight],
  );

  const goBack = useCallback(() => {
    if (!origin || origin.scopeKey !== scopeKey) return;
    setOrigin(undefined);
    if (revealMessage?.(origin.messageId) === 'missing') return;
    pendingScrollRef.current = origin;
    startHighlight(origin.messageId);
  }, [origin, scopeKey, revealMessage, startHighlight]);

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
    returnToPosition:
      origin && origin.scopeKey === scopeKey ? goBack : undefined,
    highlightedMessageId,
    jumpToMessage,
    jumpToNextUnreadReaction,
  };
};

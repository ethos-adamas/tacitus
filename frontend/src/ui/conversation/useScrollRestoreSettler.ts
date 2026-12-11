import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';
import type { ChatScrollPosition } from '../../infrastructure/layout/chatScrollPositions';
import { findMessageNode } from './findMessageNode';
import { isContainerNearBottom } from './useScrollPositionPersistence';

const RESTORE_SETTLE_WINDOW_MS = 2500;

type PendingRestore = {
  scopeKey: string;
  target: ChatScrollPosition;
  settleUntil: number;
};

export type RestoreOutcome = {
  nearBottom: boolean;
  incomplete: boolean;
};

export type AppliedRestoreInfo = {
  container: HTMLElement;
  target: ChatScrollPosition;
  outcome: RestoreOutcome;
};

export const applySavedPosition = (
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

type UseScrollRestoreSettlerParams = {
  scopeKey: string;
  messagesRef: RefObject<HTMLDivElement | null>;
  scrollToBottom: () => void;
  onAppliedRestore: (info: AppliedRestoreInfo) => void;
};

export const useScrollRestoreSettler = ({
  messagesRef,
  onAppliedRestore,
  scopeKey,
  scrollToBottom,
}: UseScrollRestoreSettlerParams): {
  beginRestore: (target: ChatScrollPosition) => void;
  cancelPendingRestore: () => void;
  getPendingRestoreTarget: () => ChatScrollPosition | undefined;
  markProgrammaticScroll: (scrollTop: number) => void;
  consumeProgrammaticScroll: (scrollTop: number) => boolean;
} => {
  const pendingRestoreRef = useRef<PendingRestore | undefined>(undefined);
  const programmaticScrollTopRef = useRef<number | undefined>(undefined);
  const disconnectObserversRef = useRef<(() => void) | undefined>(undefined);
  const scrollToBottomRef = useRef(scrollToBottom);
  const onAppliedRestoreRef = useRef(onAppliedRestore);

  useLayoutEffect(() => {
    scrollToBottomRef.current = scrollToBottom;
    onAppliedRestoreRef.current = onAppliedRestore;
  });

  const beginRestore = useCallback(
    (target: ChatScrollPosition) => {
      pendingRestoreRef.current = {
        scopeKey,
        target,
        settleUntil: Date.now() + RESTORE_SETTLE_WINDOW_MS,
      };
    },
    [scopeKey],
  );

  const cancelPendingRestore = useCallback(() => {
    pendingRestoreRef.current = undefined;
    programmaticScrollTopRef.current = undefined;
    disconnectObserversRef.current?.();
  }, []);

  const getPendingRestoreTarget = useCallback(():
    ChatScrollPosition | undefined => {
    const pending = pendingRestoreRef.current;
    return pending && pending.scopeKey === scopeKey
      ? pending.target
      : undefined;
  }, [scopeKey]);

  const markProgrammaticScroll = useCallback((scrollTop: number) => {
    programmaticScrollTopRef.current = scrollTop;
  }, []);

  const consumeProgrammaticScroll = useCallback(
    (scrollTop: number): boolean => {
      if (
        programmaticScrollTopRef.current !== undefined &&
        Math.abs(scrollTop - programmaticScrollTopRef.current) <= 2
      ) {
        programmaticScrollTopRef.current = undefined;
        return true;
      }
      return false;
    },
    [],
  );

  useEffect(() => {
    const container = messagesRef.current;
    if (!container) return undefined;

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
    disconnectObserversRef.current = disconnectObservers;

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
        scrollToBottomRef.current,
      );
      programmaticScrollTopRef.current = container.scrollTop;
      onAppliedRestoreRef.current({
        container,
        target: pending.target,
        outcome,
      });
    };

    const handleUserInteraction = () => {
      cancelPendingRestore();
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
    return () => {
      active = false;
      disconnectObservers();
      if (disconnectObserversRef.current === disconnectObservers) {
        disconnectObserversRef.current = undefined;
      }
      container.removeEventListener('load', reapplyPendingRestore, true);
      container.removeEventListener('wheel', handleUserInteraction);
      container.removeEventListener('touchstart', handleUserInteraction);
      container.removeEventListener('pointerdown', handleUserInteraction);
    };
  }, [cancelPendingRestore, messagesRef, scopeKey]);

  return {
    beginRestore,
    cancelPendingRestore,
    getPendingRestoreTarget,
    markProgrammaticScroll,
    consumeProgrammaticScroll,
  };
};

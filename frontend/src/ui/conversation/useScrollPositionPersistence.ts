import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';
import {
  type ChatScrollPosition,
  saveChatScrollPosition,
} from '../../infrastructure/layout/chatScrollPositions';

export const NEAR_BOTTOM_THRESHOLD_PX = 80;
const SAVE_DEBOUNCE_MS = 120;

export const isContainerNearBottom = (container: HTMLElement): boolean =>
  container.scrollHeight - container.clientHeight - container.scrollTop <=
  NEAR_BOTTOM_THRESHOLD_PX;

export const captureAnchor = (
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

export const readLivePosition = (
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

export type UseScrollPositionPersistenceParams = {
  scopeKey: string;
  messagesRef: RefObject<HTMLDivElement | null>;
  lastSeenMessageIdRef: RefObject<string | undefined>;
  hasNewerRef?: RefObject<boolean>;
  jumpingToBottomRef?: RefObject<boolean>;
  getLatestMessageId: () => string | undefined;
  getPendingRestoreTarget?: () => ChatScrollPosition | undefined;
};

export const useScrollPositionPersistence = ({
  getLatestMessageId,
  getPendingRestoreTarget,
  hasNewerRef,
  jumpingToBottomRef,
  lastSeenMessageIdRef,
  messagesRef,
  scopeKey,
}: UseScrollPositionPersistenceParams): {
  persistBottomPosition: (
    scrollTop: number,
    lastSeenMessageId?: string,
  ) => void;
  schedulePersist: (
    position: ChatScrollPosition,
    captureAnchorOnCommit?: boolean,
  ) => void;
  flushSavedPosition: (container: HTMLElement | null) => void;
  setLastLivePosition: (position: ChatScrollPosition | undefined) => void;
} => {
  const lastLivePositionRef = useRef<ChatScrollPosition | undefined>(undefined);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const getLatestMessageIdRef = useRef(getLatestMessageId);
  const getPendingRestoreTargetRef = useRef(getPendingRestoreTarget);

  useLayoutEffect(() => {
    getLatestMessageIdRef.current = getLatestMessageId;
    getPendingRestoreTargetRef.current = getPendingRestoreTarget;
  });

  const setLastLivePosition = useCallback(
    (position: ChatScrollPosition | undefined) => {
      lastLivePositionRef.current = position;
    },
    [],
  );

  const persistBottomPosition = useCallback(
    (scrollTop: number, lastSeenMessageId?: string) => {
      const bottomPosition: ChatScrollPosition = {
        atBottom: true,
        scrollTop,
        lastSeenMessageId: lastSeenMessageId ?? getLatestMessageIdRef.current(),
      };
      lastLivePositionRef.current = bottomPosition;
      saveChatScrollPosition(scopeKey, bottomPosition);
    },
    [scopeKey],
  );

  const schedulePersist = useCallback(
    (position: ChatScrollPosition, captureAnchorOnCommit = false) => {
      lastLivePositionRef.current = position;
      if (saveTimerRef.current !== undefined) {
        clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = undefined;
        const container = messagesRef.current;
        const resolved: ChatScrollPosition =
          captureAnchorOnCommit &&
          container &&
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
    },
    [messagesRef, scopeKey],
  );

  const flushSavedPosition = useCallback(
    (container: HTMLElement | null) => {
      if (saveTimerRef.current !== undefined) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = undefined;
      }
      if (jumpingToBottomRef?.current) {
        const bottomScrollTop =
          container && container.isConnected && container.clientHeight > 0
            ? Math.max(0, container.scrollHeight - container.clientHeight)
            : (lastLivePositionRef.current?.scrollTop ?? 0);
        persistBottomPosition(bottomScrollTop);
        return;
      }
      const pendingTarget = getPendingRestoreTargetRef.current?.();
      if (pendingTarget && !pendingTarget.atBottom) {
        lastLivePositionRef.current = pendingTarget;
        saveChatScrollPosition(scopeKey, pendingTarget);
        return;
      }
      const live = readLivePosition(
        container,
        lastSeenMessageIdRef.current,
        hasNewerRef?.current ?? false,
      );
      const toSave = live ?? lastLivePositionRef.current;
      if (!toSave) return;
      if (live) {
        lastLivePositionRef.current = live;
      }
      saveChatScrollPosition(scopeKey, toSave);
    },
    [
      hasNewerRef,
      jumpingToBottomRef,
      lastSeenMessageIdRef,
      persistBottomPosition,
      scopeKey,
    ],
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

    const handlePageHide = () => {
      flushSavedPosition(container);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushSavedPosition(container);
      }
    };

    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (saveTimerRef.current !== undefined) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = undefined;
      }
    };
  }, [flushSavedPosition, messagesRef, scopeKey]);

  return {
    persistBottomPosition,
    schedulePersist,
    flushSavedPosition,
    setLastLivePosition,
  };
};

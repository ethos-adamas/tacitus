import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';

export const ARCHIVE_PULL_THRESHOLD_PX = 56;
export const ARCHIVE_PULL_MAX_HEIGHT_PX = 84;
export const ARCHIVE_SCROLL_COLLAPSE_PX = 40;
const ARCHIVE_PULL_VERTICAL_RATIO = 1.2;
const ARCHIVE_PULL_LOCK_DISTANCE_PX = 8;

const IGNORED_PULL_TARGET_SELECTOR =
  '.pinned-drag-handle, [data-reordering="true"], input, textarea, select, [role="dialog"], [role="alertdialog"], .chat-context-menu';

type PullGesture = {
  startX: number;
  startY: number;
  locked?: 'pull' | 'ignore';
  distance: number;
};

const isIgnoredPullTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof Element)) return false;
  return target.closest(IGNORED_PULL_TARGET_SELECTOR) !== null;
};

export type UseArchivePullRevealOptions = {
  containerRef: RefObject<HTMLElement | null>;
  enabled: boolean;
};

export type ArchivePullRevealState = {
  revealed: boolean;
  pulling: boolean;
  readyToReveal: boolean;
  pullDistance: number;
  resetReveal: () => void;
};

export const useArchivePullReveal = ({
  containerRef,
  enabled,
}: UseArchivePullRevealOptions): ArchivePullRevealState => {
  const [revealed, setRevealed] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [pullDistance, setPullDistance] = useState(0);
  const revealedRef = useRef(false);
  const gestureRef = useRef<PullGesture | undefined>(undefined);

  const setPullHeightVar = useCallback(
    (px: number) => {
      const container = containerRef.current;
      if (!container) return;
      if (px > 0) {
        container.style.setProperty('--archive-pull-height', `${px}px`);
      } else {
        container.style.removeProperty('--archive-pull-height');
      }
    },
    [containerRef],
  );

  const resetReveal = useCallback(() => {
    gestureRef.current = undefined;
    revealedRef.current = false;
    setPullHeightVar(0);
    setRevealed(false);
    setPulling(false);
    setPullDistance(0);
  }, [setPullHeightVar]);

  useEffect(() => {
    revealedRef.current = enabled && revealed;
  }, [enabled, revealed]);

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) {
      gestureRef.current = undefined;
      revealedRef.current = false;
      setPullHeightVar(0);
      return;
    }

    const cancelPull = () => {
      gestureRef.current = undefined;
      setPullHeightVar(0);
      setPulling(false);
      setPullDistance(0);
    };

    const handleTouchStart = (event: TouchEvent) => {
      if (revealedRef.current) return;
      if (event.touches.length !== 1) return;
      if (container.scrollTop > 0) return;
      if (isIgnoredPullTarget(event.target)) return;
      const touch = event.touches[0];
      gestureRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        distance: 0,
      };
    };

    const handleTouchMove = (event: TouchEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || event.touches.length !== 1) return;
      if (container.scrollTop > 0) {
        cancelPull();
        return;
      }

      const touch = event.touches[0];
      const dx = touch.clientX - gesture.startX;
      const dy = touch.clientY - gesture.startY;

      if (!gesture.locked) {
        if (
          Math.abs(dx) < ARCHIVE_PULL_LOCK_DISTANCE_PX &&
          Math.abs(dy) < ARCHIVE_PULL_LOCK_DISTANCE_PX
        ) {
          return;
        }
        if (dy > 0 && dy > Math.abs(dx) * ARCHIVE_PULL_VERTICAL_RATIO) {
          gesture.locked = 'pull';
        } else {
          gesture.locked = 'ignore';
          gestureRef.current = undefined;
          return;
        }
      }

      if (gesture.locked !== 'pull') return;

      if (dy <= 0) {
        gesture.distance = 0;
        setPullHeightVar(0);
        setPulling(false);
        setPullDistance(0);
        return;
      }

      if (event.cancelable) {
        event.preventDefault();
      }
      const clamped = Math.min(ARCHIVE_PULL_MAX_HEIGHT_PX, Math.round(dy));
      gesture.distance = clamped;
      setPullHeightVar(clamped);
      setPulling(true);
      setPullDistance(clamped);
    };

    const handleTouchEnd = () => {
      const gesture = gestureRef.current;
      gestureRef.current = undefined;
      setPullHeightVar(0);
      setPulling(false);
      setPullDistance(0);
      if (
        gesture?.locked === 'pull' &&
        gesture.distance >= ARCHIVE_PULL_THRESHOLD_PX
      ) {
        revealedRef.current = true;
        setRevealed(true);
      }
    };

    const handleTouchCancel = () => {
      cancelPull();
    };

    const handleScroll = () => {
      if (
        revealedRef.current &&
        container.scrollTop > ARCHIVE_SCROLL_COLLAPSE_PX
      ) {
        revealedRef.current = false;
        setRevealed(false);
      }
    };

    container.addEventListener('touchstart', handleTouchStart, {
      passive: true,
    });
    container.addEventListener('touchmove', handleTouchMove, {
      passive: false,
    });
    container.addEventListener('touchend', handleTouchEnd, { passive: true });
    container.addEventListener('touchcancel', handleTouchCancel, {
      passive: true,
    });
    container.addEventListener('scroll', handleScroll, { passive: true });

    return () => {
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('touchcancel', handleTouchCancel);
      container.removeEventListener('scroll', handleScroll);
      gestureRef.current = undefined;
      setPullHeightVar(0);
    };
  }, [containerRef, enabled, setPullHeightVar]);

  const effectiveRevealed = enabled && revealed;
  const effectivePulling = enabled && pulling;
  const effectiveDistance = enabled ? pullDistance : 0;

  return {
    revealed: effectiveRevealed,
    pulling: effectivePulling,
    readyToReveal: effectiveDistance >= ARCHIVE_PULL_THRESHOLD_PX,
    pullDistance: effectiveDistance,
    resetReveal,
  };
};

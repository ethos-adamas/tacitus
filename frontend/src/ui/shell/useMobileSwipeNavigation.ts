import {
  useCallback,
  useEffect,
  useRef,
  type RefObject,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { MOBILE_MAX_WIDTH_PX } from './useVisualViewportLayout';

export type MobileChatScope =
  | { kind: 'contatto'; id: TacitusId }
  | { kind: 'gruppo'; id: GroupId }
  | { kind: 'salvati' };

const LOCK_DISTANCE_PX = 16;
const HORIZONTAL_RATIO = 1.4;
const COMMIT_DISTANCE_PX = 70;
const FAST_SWIPE_DISTANCE_PX = 45;
const FAST_SWIPE_VELOCITY_PX_PER_MS = 0.35;
const MAX_VISUAL_OFFSET_PX = 120;

const IGNORED_SELECTOR =
  '.photo-viewer, .settings-panel, [role="dialog"], [role="alertdialog"], .message-context-backdrop, .emoji-picker-panel, .album-preview-list, .voice-player-waveform, .voice-mic-control, .voice-recorder-bar, .call-spotlight-strip, input, textarea, select';

type TouchTrack = {
  startX: number;
  startY: number;
  startTime: number;
  direction?: 'horizontal' | 'vertical';
  mode: 'close' | 'reopen';
};

const isIgnoredTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof Element)) return false;
  return target.closest(IGNORED_SELECTOR) !== null;
};

type UseMobileSwipeNavigationParams = {
  activeScope?: MobileChatScope;
  targetRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onReopen: (scope: MobileChatScope) => void;
};

export const useMobileSwipeNavigation = ({
  activeScope,
  onClose,
  onReopen,
  targetRef,
}: UseMobileSwipeNavigationParams) => {
  const lastOpenedRef = useRef<MobileChatScope | undefined>(activeScope);
  const trackRef = useRef<TouchTrack | undefined>(undefined);

  const setSwipeVisualOffset = useCallback(
    (offsetX: number) => {
      const element = targetRef.current;
      if (!element) return;
      if (offsetX > 0) {
        element.style.setProperty('--swipe-offset-x', `${offsetX}px`);
        element.dataset.swiping = 'true';
      } else {
        element.style.removeProperty('--swipe-offset-x');
        delete element.dataset.swiping;
      }
    },
    [targetRef],
  );

  useEffect(() => {
    if (activeScope) {
      lastOpenedRef.current = activeScope;
    }
  }, [activeScope]);

  useEffect(() => {
    return () => {
      setSwipeVisualOffset(0);
    };
  }, [setSwipeVisualOffset]);

  const handleTouchStart = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      if (window.innerWidth > MOBILE_MAX_WIDTH_PX) return;
      if (event.touches.length !== 1) return;
      if (isIgnoredTarget(event.target)) return;
      const touch = event.touches[0];
      if (
        touch.clientX >= 32 &&
        event.target instanceof Element &&
        event.target.closest('.message[data-message-id]')
      )
        return;
      const mode: 'close' | 'reopen' | undefined = activeScope
        ? 'close'
        : lastOpenedRef.current
          ? 'reopen'
          : undefined;
      if (!mode) return;
      trackRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: Date.now(),
        mode,
      };
    },
    [activeScope],
  );

  const handleTouchMove = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      const track = trackRef.current;
      if (!track || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dx = touch.clientX - track.startX;
      const dy = touch.clientY - track.startY;
      if (!track.direction) {
        if (
          Math.abs(dx) < LOCK_DISTANCE_PX &&
          Math.abs(dy) < LOCK_DISTANCE_PX
        ) {
          return;
        }
        if (Math.abs(dx) > Math.abs(dy) * HORIZONTAL_RATIO) {
          track.direction = 'horizontal';
        } else {
          track.direction = 'vertical';
          trackRef.current = undefined;
          setSwipeVisualOffset(0);
          return;
        }
      }
      if (track.direction !== 'horizontal') return;
      if (track.mode === 'close' && dx > 0) {
        setSwipeVisualOffset(
          Math.min(MAX_VISUAL_OFFSET_PX, Math.round(dx * 0.5)),
        );
      } else {
        setSwipeVisualOffset(0);
      }
    },
    [setSwipeVisualOffset],
  );

  const handleTouchEnd = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      const track = trackRef.current;
      trackRef.current = undefined;
      setSwipeVisualOffset(0);
      if (!track) return;
      const touch = event.changedTouches[0];
      if (!touch) return;
      const dx = touch.clientX - track.startX;
      const dy = touch.clientY - track.startY;
      if (Math.abs(dx) <= Math.abs(dy) * HORIZONTAL_RATIO) return;
      const elapsed = Math.max(1, Date.now() - track.startTime);
      const velocity = Math.abs(dx) / elapsed;
      const fastEnough =
        Math.abs(dx) >= FAST_SWIPE_DISTANCE_PX &&
        velocity >= FAST_SWIPE_VELOCITY_PX_PER_MS;

      if (
        track.mode === 'close' &&
        (dx >= COMMIT_DISTANCE_PX || (dx > 0 && fastEnough))
      ) {
        onClose();
      } else if (
        track.mode === 'reopen' &&
        lastOpenedRef.current &&
        (dx <= -COMMIT_DISTANCE_PX || (dx < 0 && fastEnough))
      ) {
        onReopen(lastOpenedRef.current);
      }
    },
    [onClose, onReopen, setSwipeVisualOffset],
  );

  const handleTouchCancel = useCallback(() => {
    trackRef.current = undefined;
    setSwipeVisualOffset(0);
  }, [setSwipeVisualOffset]);

  return {
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleTouchCancel,
  };
};

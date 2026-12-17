import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type TouchEvent as ReactTouchEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  clampCallStageHeight,
  DEFAULT_CALL_STAGE_HEIGHT,
  DEFAULT_MOBILE_CALL_STAGE_HEIGHT,
  MAX_CALL_STAGE_HEIGHT,
  MIN_CALL_STAGE_HEIGHT,
  readCallStageHeight,
  writeCallStageHeight,
} from '../../infrastructure/layout/callStageHeight';

const RESERVED_CONVERSATION_HEIGHT = 240;
const CALL_STAGE_KEYBOARD_STEP = 16;

type DragState = {
  pointerId: number;
  startY: number;
  startHeight: number;
  currentHeight: number;
};

export type UseCallStageResizerParams = {
  stageRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  isMobile?: boolean;
};

const resolveMaxAvailableHeight = (
  stageElement: HTMLElement | null,
): number => {
  const messagesArea = stageElement?.closest('.messages-area');
  const containerHeight =
    messagesArea instanceof HTMLElement ? messagesArea.clientHeight : 0;
  if (!Number.isFinite(containerHeight) || containerHeight <= 0) {
    return MAX_CALL_STAGE_HEIGHT;
  }
  return clampCallStageHeight(
    containerHeight - RESERVED_CONVERSATION_HEIGHT,
    MAX_CALL_STAGE_HEIGHT,
  );
};

export const useCallStageResizer = ({
  enabled,
  isMobile = false,
  stageRef,
}: UseCallStageResizerParams) => {
  const defaultHeight = isMobile
    ? DEFAULT_MOBILE_CALL_STAGE_HEIGHT
    : DEFAULT_CALL_STAGE_HEIGHT;

  const [storedHeight, setStoredHeight] = useState<number>(() =>
    readCallStageHeight(defaultHeight),
  );
  const [maxHeight, setMaxHeight] = useState<number>(MAX_CALL_STAGE_HEIGHT);
  const [isDragging, setIsDragging] = useState(false);
  const latestHeightRef = useRef<number>(storedHeight);
  const dragRef = useRef<DragState | null>(null);

  if (!enabled && isDragging) {
    setIsDragging(false);
  }

  const resizing = enabled && isDragging;
  const height = clampCallStageHeight(storedHeight, maxHeight);

  useEffect(() => {
    if (!enabled) {
      dragRef.current = null;
      return;
    }

    const syncMaxHeight = () => {
      const nextMax = resolveMaxAvailableHeight(stageRef.current);
      setMaxHeight(current => (current === nextMax ? current : nextMax));
    };

    syncMaxHeight();

    const messagesArea = stageRef.current?.closest('.messages-area');
    let observer: ResizeObserver | undefined;
    if (
      messagesArea instanceof HTMLElement &&
      typeof ResizeObserver === 'function'
    ) {
      observer = new ResizeObserver(syncMaxHeight);
      observer.observe(messagesArea);
    }
    window.addEventListener('resize', syncMaxHeight);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', syncMaxHeight);
    };
  }, [enabled, stageRef]);

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    if (!enabled) {
      element.style.removeProperty('--call-grid-height');
      return;
    }
    element.style.setProperty('--call-grid-height', `${height}px`);
  }, [enabled, height, stageRef]);

  const applyHeight = (nextHeight: number, persist: boolean) => {
    const liveMax = resolveMaxAvailableHeight(stageRef.current);
    const clamped = clampCallStageHeight(nextHeight, liveMax);
    latestHeightRef.current = clamped;
    setMaxHeight(current => (current === liveMax ? current : liveMax));
    setStoredHeight(clamped);
    stageRef.current?.style.setProperty('--call-grid-height', `${clamped}px`);
    if (persist) {
      writeCallStageHeight(clamped);
    }
    return clamped;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!enabled) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const liveMax = resolveMaxAvailableHeight(stageRef.current);
    const startHeight = clampCallStageHeight(latestHeightRef.current, liveMax);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight,
      currentHeight: startHeight,
    };
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignora errori di cattura su eventi puntatore sintetici o già terminati.
    }
    setIsDragging(true);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const liveMax = resolveMaxAvailableHeight(stageRef.current);
    const nextHeight = clampCallStageHeight(
      drag.startHeight + (event.clientY - drag.startY),
      liveMax,
    );
    drag.currentHeight = nextHeight;
    stageRef.current?.style.setProperty(
      '--call-grid-height',
      `${nextHeight}px`,
    );
    event.currentTarget.setAttribute('aria-valuenow', String(nextHeight));
  };

  const finishDrag = (
    event: ReactPointerEvent<HTMLElement>,
    commit: boolean,
  ) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const hasCapture =
      typeof event.currentTarget.hasPointerCapture === 'function'
        ? event.currentTarget.hasPointerCapture(event.pointerId)
        : true;
    if (hasCapture) {
      try {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      } catch {
        // Ignora se la cattura del puntatore è già stata rilasciata dal browser.
      }
    }
    if (commit) {
      applyHeight(drag.currentHeight, true);
    } else {
      stageRef.current?.style.setProperty(
        '--call-grid-height',
        `${drag.startHeight}px`,
      );
      event.currentTarget.setAttribute(
        'aria-valuenow',
        String(drag.startHeight),
      );
      latestHeightRef.current = drag.startHeight;
      setStoredHeight(drag.startHeight);
    }
    dragRef.current = null;
    setIsDragging(false);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) =>
    finishDrag(event, true);

  const onPointerCancel = (event: ReactPointerEvent<HTMLElement>) =>
    finishDrag(event, false);

  const onDoubleClick = () => {
    if (!enabled) return;
    applyHeight(defaultHeight, true);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!enabled) return;
    const liveMax = resolveMaxAvailableHeight(stageRef.current);
    const currentHeight = clampCallStageHeight(
      latestHeightRef.current,
      liveMax,
    );
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      applyHeight(currentHeight + CALL_STAGE_KEYBOARD_STEP, true);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      applyHeight(currentHeight - CALL_STAGE_KEYBOARD_STEP, true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      applyHeight(defaultHeight, true);
    }
  };

  const onTouchStart = (event: ReactTouchEvent<HTMLElement>) => {
    if (!enabled) return;
    event.stopPropagation();
  };

  return {
    height,
    resizing,
    minHeight: MIN_CALL_STAGE_HEIGHT,
    maxHeight,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onKeyDown,
      onDoubleClick,
      onTouchStart,
    },
  };
};

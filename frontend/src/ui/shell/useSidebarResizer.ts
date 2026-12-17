import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useRef,
  useState,
} from 'react';
import {
  clampSidebarWidth,
  DEFAULT_SIDEBAR_WIDTH,
  loadPreferredSidebarWidth,
  maxSidebarWidth,
  MIN_SIDEBAR_WIDTH,
  saveSidebarWidth,
} from '../../infrastructure/layout/sidebarWidth';

const SIDEBAR_KEYBOARD_STEP = 16;

type DragState = {
  pointerId: number;
  startX: number;
  startWidth: number;
  currentWidth: number;
};

type UseSidebarResizerParams = {
  shellRef: RefObject<HTMLElement | null>;
  viewportWidth: number;
};

export const useSidebarResizer = ({
  shellRef,
  viewportWidth,
}: UseSidebarResizerParams) => {
  const [sidebarWidth, setSidebarWidth] = useState(loadPreferredSidebarWidth);
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<DragState | null>(null);

  const effectiveSidebarWidth = clampSidebarWidth(sidebarWidth, viewportWidth);
  const maxWidth = maxSidebarWidth(viewportWidth);

  const applySidebarWidth = (nextWidth: number, persist: boolean) => {
    const clamped = clampSidebarWidth(nextWidth, window.innerWidth);
    setSidebarWidth(clamped);
    if (persist) saveSidebarWidth(clamped);
    return clamped;
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: effectiveSidebarWidth,
      currentWidth: effectiveSidebarWidth,
    };
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignora errori di cattura su eventi puntatore sintetici o già terminati.
    }
    setIsDragging(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const nextWidth = clampSidebarWidth(
      drag.startWidth + (event.clientX - drag.startX),
      window.innerWidth,
    );
    drag.currentWidth = nextWidth;
    shellRef.current?.style.setProperty('--sidebar-width', `${nextWidth}px`);
    event.currentTarget.setAttribute('aria-valuenow', String(nextWidth));
  };

  const finishDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    commit: boolean,
  ) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      } catch {
        // Ignora se la cattura del puntatore è già stata rilasciata dal browser.
      }
    }
    if (commit) {
      applySidebarWidth(drag.currentWidth, true);
    } else {
      shellRef.current?.style.setProperty(
        '--sidebar-width',
        `${drag.startWidth}px`,
      );
      event.currentTarget.setAttribute(
        'aria-valuenow',
        String(drag.startWidth),
      );
      setSidebarWidth(drag.startWidth);
    }
    dragRef.current = null;
    setIsDragging(false);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) =>
    finishDrag(event, true);

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) =>
    finishDrag(event, false);

  const handleDoubleClick = () => {
    applySidebarWidth(DEFAULT_SIDEBAR_WIDTH, true);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      applySidebarWidth(effectiveSidebarWidth - SIDEBAR_KEYBOARD_STEP, true);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      applySidebarWidth(effectiveSidebarWidth + SIDEBAR_KEYBOARD_STEP, true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      applySidebarWidth(DEFAULT_SIDEBAR_WIDTH, true);
    }
  };

  return {
    effectiveSidebarWidth,
    minWidth: MIN_SIDEBAR_WIDTH,
    maxWidth,
    isDragging,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
    handleDoubleClick,
    handleKeyDown,
  };
};

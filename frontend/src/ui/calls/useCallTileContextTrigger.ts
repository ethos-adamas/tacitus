import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

const LONG_PRESS_DELAY_MS = 450;
const LONG_PRESS_MOVE_LIMIT_PX = 8;
const GHOST_CLICK_SUPPRESS_MS = 400;
const IGNORED_TRIGGER_ANCESTOR_SELECTOR =
  '.call-tile-actions, .call-tile-context-menu';

export type CallTileContextTarget = {
  chiave: string;
  clientX: number;
  clientY: number;
  triggerEl: HTMLElement | null;
  openId: number;
};

type TouchGesture = {
  pointerId: number;
  startX: number;
  startY: number;
  chiave: string;
  triggerEl: HTMLElement | null;
};

type UseCallTileContextTriggerOptions = {
  scopeKey?: string;
  onBeforeOpen?: () => void;
};

export const useCallTileContextTrigger = ({
  onBeforeOpen,
  scopeKey,
}: UseCallTileContextTriggerOptions) => {
  const [activeState, setActiveState] = useState<
    { scopeKey?: string; target: CallTileContextTarget } | undefined
  >(undefined);
  const [prevScopeKey, setPrevScopeKey] = useState(scopeKey);
  if (prevScopeKey !== scopeKey) {
    setPrevScopeKey(scopeKey);
    setActiveState(undefined);
  }

  const nextOpenIdRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ghostResetTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const gestureRef = useRef<TouchGesture | undefined>(undefined);
  const activeLongPressPointerRef = useRef<number | undefined>(undefined);
  const suppressGhostClickRef = useRef(false);
  const onBeforeOpenRef = useRef(onBeforeOpen);
  useEffect(() => {
    onBeforeOpenRef.current = onBeforeOpen;
  }, [onBeforeOpen]);

  const activeTarget =
    activeState !== undefined && activeState.scopeKey === scopeKey
      ? activeState.target
      : undefined;

  const clearLongPressTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    gestureRef.current = undefined;
  }, []);

  const clearGhostTimer = useCallback(() => {
    if (ghostResetTimerRef.current !== undefined) {
      clearTimeout(ghostResetTimerRef.current);
      ghostResetTimerRef.current = undefined;
    }
  }, []);

  const closeMenu = useCallback(() => {
    setActiveState(undefined);
  }, []);

  const openForTile = useCallback(
    (
      chiave: string,
      clientX: number,
      clientY: number,
      triggerEl: HTMLElement | null,
    ) => {
      onBeforeOpenRef.current?.();
      setActiveState({
        scopeKey,
        target: {
          chiave,
          clientX,
          clientY,
          triggerEl,
          openId: ++nextOpenIdRef.current,
        },
      });
    },
    [scopeKey],
  );

  useEffect(() => {
    clearLongPressTimer();
    activeLongPressPointerRef.current = undefined;
    suppressGhostClickRef.current = false;
    clearGhostTimer();
  }, [clearGhostTimer, clearLongPressTimer, scopeKey]);

  useEffect(() => {
    const handleDocumentPointerDown = () => {
      suppressGhostClickRef.current = false;
      clearGhostTimer();
    };

    const handleDocumentPointerEnd = (event: PointerEvent) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        clearLongPressTimer();
      }
      if (activeLongPressPointerRef.current === event.pointerId) {
        activeLongPressPointerRef.current = undefined;
        suppressGhostClickRef.current = true;
        clearGhostTimer();
        ghostResetTimerRef.current = setTimeout(() => {
          suppressGhostClickRef.current = false;
          ghostResetTimerRef.current = undefined;
        }, GHOST_CLICK_SUPPRESS_MS);
      }
    };

    const handleDocumentClick = (event: MouseEvent) => {
      if (!suppressGhostClickRef.current) return;
      suppressGhostClickRef.current = false;
      clearGhostTimer();
      event.preventDefault();
      event.stopPropagation();
    };

    document.addEventListener('pointerdown', handleDocumentPointerDown, true);
    document.addEventListener('pointerup', handleDocumentPointerEnd, true);
    document.addEventListener('pointercancel', handleDocumentPointerEnd, true);
    document.addEventListener('click', handleDocumentClick, true);
    return () => {
      document.removeEventListener(
        'pointerdown',
        handleDocumentPointerDown,
        true,
      );
      document.removeEventListener('pointerup', handleDocumentPointerEnd, true);
      document.removeEventListener(
        'pointercancel',
        handleDocumentPointerEnd,
        true,
      );
      document.removeEventListener('click', handleDocumentClick, true);
      clearLongPressTimer();
      clearGhostTimer();
    };
  }, [clearGhostTimer, clearLongPressTimer]);

  const handleTileContextMenu = useCallback(
    (chiave: string, event: ReactMouseEvent<HTMLDivElement>) => {
      if (
        event.target instanceof Element &&
        event.target.closest(IGNORED_TRIGGER_ANCESTOR_SELECTOR)
      ) {
        return;
      }
      const nativePointerType = (
        event.nativeEvent as MouseEvent & { pointerType?: string }
      ).pointerType;
      if (
        nativePointerType === 'touch' ||
        activeLongPressPointerRef.current !== undefined
      ) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      const triggerEl =
        event.currentTarget.querySelector<HTMLElement>('.call-tile-trigger') ??
        event.currentTarget;
      openForTile(chiave, event.clientX, event.clientY, triggerEl);
    },
    [openForTile],
  );

  const handleTilePointerDown = useCallback(
    (chiave: string, event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType !== 'touch') return;
      if (event.isPrimary === false) {
        clearLongPressTimer();
        return;
      }
      if (
        event.target instanceof Element &&
        event.target.closest(IGNORED_TRIGGER_ANCESTOR_SELECTOR)
      ) {
        return;
      }
      clearLongPressTimer();
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const triggerEl =
        event.currentTarget.querySelector<HTMLElement>('.call-tile-trigger') ??
        event.currentTarget;
      gestureRef.current = {
        pointerId,
        startX,
        startY,
        chiave,
        triggerEl,
      };
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined;
        const currentGesture = gestureRef.current;
        gestureRef.current = undefined;
        if (!currentGesture) return;
        activeLongPressPointerRef.current = currentGesture.pointerId;
        navigator.vibrate?.(10);
        openForTile(
          currentGesture.chiave,
          currentGesture.startX,
          currentGesture.startY,
          currentGesture.triggerEl,
        );
      }, LONG_PRESS_DELAY_MS);
    },
    [clearLongPressTimer, openForTile],
  );

  const handleTilePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (
        Math.hypot(
          event.clientX - gesture.startX,
          event.clientY - gesture.startY,
        ) > LONG_PRESS_MOVE_LIMIT_PX
      ) {
        clearLongPressTimer();
      }
    },
    [clearLongPressTimer],
  );

  const handleTilePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        clearLongPressTimer();
      }
    },
    [clearLongPressTimer],
  );

  const handleTilePointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        clearLongPressTimer();
      }
    },
    [clearLongPressTimer],
  );

  const handleTriggerKeyDown = useCallback(
    (chiave: string, event: ReactKeyboardEvent<HTMLButtonElement>) => {
      const isContextKey =
        event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
      if (!isContextKey) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      openForTile(
        chiave,
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
        event.currentTarget,
      );
    },
    [openForTile],
  );

  const handleOpenContextMenuButton = useCallback(
    (chiave: string, buttonEl: HTMLButtonElement) => {
      if (
        activeTarget?.chiave === chiave &&
        activeTarget.triggerEl === buttonEl
      ) {
        closeMenu();
        return;
      }
      const rect = buttonEl.getBoundingClientRect();
      openForTile(chiave, rect.right, rect.bottom + 4, buttonEl);
    },
    [activeTarget, closeMenu, openForTile],
  );

  return {
    activeTarget,
    closeMenu,
    handleTileContextMenu,
    handleTilePointerDown,
    handleTilePointerMove,
    handleTilePointerUp,
    handleTilePointerCancel,
    handleTriggerKeyDown,
    handleOpenContextMenuButton,
  };
};

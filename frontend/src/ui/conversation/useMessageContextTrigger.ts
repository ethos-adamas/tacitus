import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

const LONG_PRESS_DELAY_MS = 420;
const LONG_PRESS_MOVE_LIMIT_PX = 10;
const GHOST_CLICK_SUPPRESS_MS = 400;

export type MessageContextTarget =
  | { mode: 'desktop'; messageId: string; x: number; y: number; openId: number }
  | { mode: 'mobile'; messageId: string; openId: number };

type TouchGesture = {
  pointerId: number;
  startX: number;
  startY: number;
  messageId: string;
};

type UseMessageContextTriggerOptions = {
  disabled: boolean;
  scopeKey?: string;
};

export const useMessageContextTrigger = ({
  disabled,
  scopeKey,
}: UseMessageContextTriggerOptions) => {
  const [activeState, setActiveState] = useState<
    { scopeKey?: string; target: MessageContextTarget } | undefined
  >(undefined);
  const [prevScope, setPrevScope] = useState({ disabled, scopeKey });
  if (prevScope.disabled !== disabled || prevScope.scopeKey !== scopeKey) {
    setPrevScope({ disabled, scopeKey });
    if (disabled || prevScope.scopeKey !== scopeKey) {
      setActiveState(undefined);
    }
  }
  const nextOpenIdRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ghostResetTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const gestureRef = useRef<TouchGesture | undefined>(undefined);
  const activeLongPressPointerRef = useRef<number | undefined>(undefined);
  const suppressGhostBackdropClickRef = useRef(false);

  const activeTarget =
    !disabled && activeState !== undefined && activeState.scopeKey === scopeKey
      ? activeState.target
      : undefined;
  const activeTargetModeRef = useRef(activeTarget?.mode);

  useEffect(() => {
    activeTargetModeRef.current = activeTarget?.mode;
  }, [activeTarget?.mode]);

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

  const handleBackdropClick = useCallback(
    (isTrusted: boolean) => {
      if (isTrusted && suppressGhostBackdropClickRef.current) {
        suppressGhostBackdropClickRef.current = false;
        clearGhostTimer();
        return;
      }
      setActiveState(undefined);
    },
    [clearGhostTimer],
  );

  useEffect(() => {
    clearLongPressTimer();
    activeLongPressPointerRef.current = undefined;
    suppressGhostBackdropClickRef.current = false;
    clearGhostTimer();
  }, [clearGhostTimer, clearLongPressTimer, disabled, scopeKey]);

  useEffect(() => {
    const handleDocumentPointerDown = () => {
      suppressGhostBackdropClickRef.current = false;
      clearGhostTimer();
    };

    const handleDocumentPointerEnd = (event: PointerEvent) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        clearLongPressTimer();
      }
      if (activeLongPressPointerRef.current === event.pointerId) {
        activeLongPressPointerRef.current = undefined;
        suppressGhostBackdropClickRef.current = true;
        clearGhostTimer();
        ghostResetTimerRef.current = setTimeout(() => {
          suppressGhostBackdropClickRef.current = false;
          ghostResetTimerRef.current = undefined;
        }, GHOST_CLICK_SUPPRESS_MS);
      }
    };

    const handleDocumentClick = (event: MouseEvent) => {
      if (!suppressGhostBackdropClickRef.current) return;
      suppressGhostBackdropClickRef.current = false;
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

  const handleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (disabled) return;
      const nativePointerType = (
        event.nativeEvent as MouseEvent & { pointerType?: string }
      ).pointerType;
      if (
        nativePointerType === 'touch' ||
        activeLongPressPointerRef.current !== undefined ||
        activeTargetModeRef.current === 'mobile'
      ) {
        event.preventDefault();
        return;
      }
      const selectedText = window.getSelection()?.toString().trim() ?? '';
      if (selectedText.length > 0) return;

      const messageId = event.currentTarget.dataset.messageId;
      if (!messageId) return;
      event.preventDefault();
      setActiveState({
        scopeKey,
        target: {
          mode: 'desktop',
          messageId,
          x: event.clientX,
          y: event.clientY,
          openId: ++nextOpenIdRef.current,
        },
      });
    },
    [disabled, scopeKey],
  );

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (disabled || event.pointerType !== 'touch') return;
      if (event.isPrimary === false) {
        clearLongPressTimer();
        return;
      }
      if (
        event.target instanceof Element &&
        event.target.closest('.message-reactions')
      ) {
        return;
      }
      const messageId = event.currentTarget.dataset.messageId;
      if (!messageId) return;

      clearLongPressTimer();
      const pointerId = event.pointerId;
      gestureRef.current = {
        pointerId,
        startX: event.clientX,
        startY: event.clientY,
        messageId,
      };
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined;
        gestureRef.current = undefined;
        activeLongPressPointerRef.current = pointerId;
        navigator.vibrate?.(10);
        setActiveState({
          scopeKey,
          target: {
            mode: 'mobile',
            messageId,
            openId: ++nextOpenIdRef.current,
          },
        });
      }, LONG_PRESS_DELAY_MS);
    },
    [clearLongPressTimer, disabled, scopeKey],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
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

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        clearLongPressTimer();
      }
    },
    [clearLongPressTimer],
  );

  const handlePointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        clearLongPressTimer();
      }
    },
    [clearLongPressTimer],
  );

  return {
    activeTarget,
    closeMenu,
    handleBackdropClick,
    handleContextMenu,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
  };
};

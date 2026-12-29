import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { VoceChatElenco } from '../../application/store/selectors';
import type { ChiaveChat } from '../../domain/elencoChat';
import type { ChatContextTarget } from './ChatContextMenu';

const LONG_PRESS_DELAY_MS = 450;
const LONG_PRESS_MOVE_LIMIT_PX = 8;
const GHOST_CLICK_SUPPRESS_MS = 400;
const KEYBOARD_MENU_ANCHOR_OFFSET_X = 24;
const REORDERING_LIST_SELECTOR = '.pinned-chat-list[data-reordering="true"]';

type OpenContextState = {
  chiave: ChiaveChat;
  x: number;
  y: number;
  triggerEl: HTMLElement | null;
};

type RowPress = {
  pointerId: number;
  startX: number;
  startY: number;
};

const voceLabel = (voce: VoceChatElenco): string =>
  voce.tipo === 'gruppo' ? voce.nome : voce.nickname;

const EMPTY_ARCHIVED: readonly VoceChatElenco[] = [];

type UseChatContextTriggerOptions = {
  fissate: readonly VoceChatElenco[];
  recenti: readonly VoceChatElenco[];
  archiviate?: readonly VoceChatElenco[];
  isDragActive?: () => boolean;
  onLongPress: (chiave: ChiaveChat) => void;
};

export const useChatContextTrigger = ({
  archiviate = EMPTY_ARCHIVED,
  fissate,
  isDragActive,
  onLongPress,
  recenti,
}: UseChatContextTriggerOptions) => {
  const [openState, setOpenState] = useState<OpenContextState | undefined>(
    undefined,
  );
  const fissateRef = useRef(fissate);
  const recentiRef = useRef(recenti);
  const archiviateRef = useRef(archiviate);
  const isDragActiveRef = useRef(isDragActive);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ghostTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const gestureRef = useRef<RowPress | undefined>(undefined);
  const activeLongPressPointerRef = useRef<number | undefined>(undefined);
  const suppressGhostClickRef = useRef(false);

  useLayoutEffect(() => {
    fissateRef.current = fissate;
    recentiRef.current = recenti;
    archiviateRef.current = archiviate;
    isDragActiveRef.current = isDragActive;
  });

  const cancelLongPress = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    gestureRef.current = undefined;
  }, []);

  const clearGhostTimer = useCallback(() => {
    if (ghostTimerRef.current !== undefined) {
      clearTimeout(ghostTimerRef.current);
      ghostTimerRef.current = undefined;
    }
  }, []);

  const closeMenu = useCallback(() => {
    setOpenState(undefined);
  }, []);

  useEffect(() => {
    const handleWindowPointerDown = () => {
      cancelLongPress();
      activeLongPressPointerRef.current = undefined;
      suppressGhostClickRef.current = false;
      clearGhostTimer();
    };

    const handleWindowPointerEnd = (event: PointerEvent) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        cancelLongPress();
      }
      if (
        activeLongPressPointerRef.current !== undefined &&
        activeLongPressPointerRef.current === event.pointerId
      ) {
        activeLongPressPointerRef.current = undefined;
        suppressGhostClickRef.current = true;
        clearGhostTimer();
        ghostTimerRef.current = setTimeout(() => {
          suppressGhostClickRef.current = false;
          ghostTimerRef.current = undefined;
        }, GHOST_CLICK_SUPPRESS_MS);
      }
    };

    const handleWindowClick = (event: MouseEvent) => {
      if (!suppressGhostClickRef.current) return;
      suppressGhostClickRef.current = false;
      clearGhostTimer();
      if (
        event.target instanceof Element &&
        !event.target.closest('[data-chat-row]')
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    };

    window.addEventListener('pointerdown', handleWindowPointerDown, true);
    window.addEventListener('pointerup', handleWindowPointerEnd, true);
    window.addEventListener('pointercancel', handleWindowPointerEnd, true);
    window.addEventListener('click', handleWindowClick, true);
    window.addEventListener('scroll', cancelLongPress, true);
    window.addEventListener('blur', cancelLongPress);

    return () => {
      window.removeEventListener('pointerdown', handleWindowPointerDown, true);
      window.removeEventListener('pointerup', handleWindowPointerEnd, true);
      window.removeEventListener('pointercancel', handleWindowPointerEnd, true);
      window.removeEventListener('click', handleWindowClick, true);
      window.removeEventListener('scroll', cancelLongPress, true);
      window.removeEventListener('blur', cancelLongPress);
      cancelLongPress();
      clearGhostTimer();
    };
  }, [cancelLongPress, clearGhostTimer]);

  const handleRowContextMenu = useCallback(
    (chiave: ChiaveChat, event: ReactMouseEvent<HTMLElement>) => {
      if (
        event.defaultPrevented ||
        isDragActiveRef.current?.() ||
        event.currentTarget.closest(REORDERING_LIST_SELECTOR) !== null
      ) {
        event.preventDefault();
        return;
      }

      const nativePointerType = (
        event.nativeEvent as MouseEvent & { pointerType?: string }
      ).pointerType;
      if (
        nativePointerType === 'touch' ||
        gestureRef.current !== undefined ||
        activeLongPressPointerRef.current !== undefined
      ) {
        event.preventDefault();
        return;
      }

      const exists =
        fissateRef.current.some(item => item.chiave === chiave) ||
        recentiRef.current.some(item => item.chiave === chiave) ||
        archiviateRef.current.some(item => item.chiave === chiave);
      if (!exists) return;

      event.preventDefault();
      let x = event.clientX;
      let y = event.clientY;
      if (x === 0 && y === 0) {
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          x = rect.left + KEYBOARD_MENU_ANCHOR_OFFSET_X;
          y = rect.bottom;
        }
      }

      setOpenState({
        chiave,
        x,
        y,
        triggerEl: event.currentTarget,
      });
    },
    [],
  );

  const handleRowPointerDown = useCallback(
    (chiave: ChiaveChat, event: ReactPointerEvent<HTMLElement>) => {
      if (
        event.button !== 0 ||
        event.isPrimary === false ||
        isDragActiveRef.current?.() ||
        event.currentTarget.closest(REORDERING_LIST_SELECTOR) !== null
      ) {
        cancelLongPress();
        return;
      }

      cancelLongPress();
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const triggerEl = event.currentTarget;

      gestureRef.current = { pointerId, startX, startY };
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined;
        gestureRef.current = undefined;
        if (!triggerEl.isConnected || isDragActiveRef.current?.()) return;
        activeLongPressPointerRef.current = pointerId;
        if (event.pointerType === 'touch') navigator.vibrate?.(10);
        onLongPress(chiave);
      }, LONG_PRESS_DELAY_MS);
    },
    [cancelLongPress, onLongPress],
  );

  const handleRowPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (
        Math.hypot(
          event.clientX - gesture.startX,
          event.clientY - gesture.startY,
        ) > LONG_PRESS_MOVE_LIMIT_PX
      ) {
        cancelLongPress();
      }
    },
    [cancelLongPress],
  );

  const handleRowPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        cancelLongPress();
      }
    },
    [cancelLongPress],
  );

  const handleRowPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        cancelLongPress();
      }
    },
    [cancelLongPress],
  );

  const activeTarget = useMemo<ChatContextTarget | undefined>(() => {
    if (!openState) return undefined;
    const pinnedIndex = fissate.findIndex(
      item => item.chiave === openState.chiave,
    );
    if (pinnedIndex !== -1) {
      return {
        chiave: openState.chiave,
        label: voceLabel(fissate[pinnedIndex]),
        fissata: true,
        archiviata: false,
        pinnedIndex,
        pinnedCount: fissate.length,
        x: openState.x,
        y: openState.y,
        triggerEl: openState.triggerEl,
      };
    }
    const recentMatch = recenti.find(item => item.chiave === openState.chiave);
    if (recentMatch) {
      return {
        chiave: openState.chiave,
        label: voceLabel(recentMatch),
        fissata: false,
        archiviata: false,
        pinnedIndex: -1,
        pinnedCount: fissate.length,
        x: openState.x,
        y: openState.y,
        triggerEl: openState.triggerEl,
      };
    }
    const archivedMatch = archiviate.find(
      item => item.chiave === openState.chiave,
    );
    if (!archivedMatch) return undefined;
    return {
      chiave: openState.chiave,
      label: voceLabel(archivedMatch),
      fissata: false,
      archiviata: true,
      pinnedIndex: -1,
      pinnedCount: fissate.length,
      x: openState.x,
      y: openState.y,
      triggerEl: openState.triggerEl,
    };
  }, [archiviate, fissate, openState, recenti]);

  return {
    activeTarget,
    cancelLongPress,
    closeMenu,
    handleRowContextMenu,
    handleRowPointerCancel,
    handleRowPointerDown,
    handleRowPointerMove,
    handleRowPointerUp,
  };
};

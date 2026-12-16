import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Archive, EyeOff, Maximize2, Minimize2 } from 'lucide-react';
import type { RiepilogoArchivio } from '../../application/store/selectors';
import { Button } from '../kit/Button';

const VIEWPORT_MARGIN_PX = 12;
const FALLBACK_MENU_WIDTH = 224;
const FALLBACK_MENU_HEIGHT = 56;
const LONG_PRESS_DELAY_MS = 450;
const LONG_PRESS_MOVE_LIMIT_PX = 8;
const GHOST_CLICK_SUPPRESS_MS = 400;
const KEYBOARD_MENU_ANCHOR_OFFSET_X = 24;

type ArchiveMenuState = {
  x: number;
  y: number;
  triggerEl: HTMLElement | null;
};

type TouchGesture = {
  pointerId: number;
  startX: number;
  startY: number;
  triggerEl: HTMLElement;
};

export type ArchivedChatsRowProps = {
  riepilogo: RiepilogoArchivio;
  archivioRidotto: boolean;
  isMobile: boolean;
  mobileRevealed: boolean;
  pulling: boolean;
  readyToReveal: boolean;
  onOpenArchive: () => void;
  onToggleCollapsed: () => void;
};

const ArchivedChatsRow = ({
  archivioRidotto,
  isMobile,
  mobileRevealed,
  onOpenArchive,
  onToggleCollapsed,
  pulling,
  readyToReveal,
  riepilogo,
}: ArchivedChatsRowProps) => {
  const [menuState, setMenuState] = useState<ArchiveMenuState | undefined>(
    undefined,
  );
  const [coords, setCoords] = useState<{ left: number; top: number }>({
    left: VIEWPORT_MARGIN_PX,
    top: VIEWPORT_MARGIN_PX,
  });
  const menuRef = useRef<HTMLDivElement>(null);
  const menuStateRef = useRef<ArchiveMenuState | undefined>(menuState);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ghostTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const gestureRef = useRef<TouchGesture | undefined>(undefined);
  const activeLongPressPointerRef = useRef<number | undefined>(undefined);
  const suppressGhostClickRef = useRef(false);

  useLayoutEffect(() => {
    menuStateRef.current = menuState;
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
    setMenuState(undefined);
  }, []);

  const restoreFocus = useCallback((triggerEl: HTMLElement | null) => {
    if (triggerEl && triggerEl.isConnected) {
      triggerEl.focus({ preventScroll: true });
    }
  }, []);

  useEffect(() => {
    const handleWindowPointerDown = () => {
      suppressGhostClickRef.current = false;
      clearGhostTimer();
    };

    const handleWindowPointerEnd = (event: PointerEvent) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        cancelLongPress();
      }
      if (activeLongPressPointerRef.current === event.pointerId) {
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
        event.target.closest('.chat-context-menu')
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

    return () => {
      window.removeEventListener('pointerdown', handleWindowPointerDown, true);
      window.removeEventListener('pointerup', handleWindowPointerEnd, true);
      window.removeEventListener('pointercancel', handleWindowPointerEnd, true);
      window.removeEventListener('click', handleWindowClick, true);
      cancelLongPress();
      clearGhostTimer();
    };
  }, [cancelLongPress, clearGhostTimer]);

  const menuOpen = menuState !== undefined;
  const menuX = menuState?.x;
  const menuY = menuState?.y;

  useLayoutEffect(() => {
    if (!menuOpen || menuX === undefined || menuY === undefined) return;
    const rect = menuRef.current?.getBoundingClientRect();
    const width = rect?.width || FALLBACK_MENU_WIDTH;
    const height = rect?.height || FALLBACK_MENU_HEIGHT;
    const maxLeft = Math.max(
      VIEWPORT_MARGIN_PX,
      window.innerWidth - width - VIEWPORT_MARGIN_PX,
    );
    const maxTop = Math.max(
      VIEWPORT_MARGIN_PX,
      window.innerHeight - height - VIEWPORT_MARGIN_PX,
    );
    setCoords({
      left: Math.min(Math.max(VIEWPORT_MARGIN_PX, menuX), maxLeft),
      top: Math.min(Math.max(VIEWPORT_MARGIN_PX, menuY), maxTop),
    });
  }, [menuOpen, menuX, menuY]);

  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current?.focus({ preventScroll: true });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      restoreFocus(menuStateRef.current?.triggerEl ?? null);
      closeMenu();
    };

    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        menuRef.current?.contains(event.target)
      ) {
        return;
      }
      closeMenu();
    };

    const handleScroll = (event: Event) => {
      if (
        event.target instanceof Node &&
        menuRef.current?.contains(event.target)
      ) {
        return;
      }
      closeMenu();
    };

    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    window.addEventListener('scroll', handleScroll, true);

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener(
        'pointerdown',
        handleOutsidePointerDown,
        true,
      );
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [closeMenu, menuOpen, restoreFocus]);

  const handleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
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
      let x = event.clientX;
      let y = event.clientY;
      if (x === 0 && y === 0) {
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          x = rect.left + KEYBOARD_MENU_ANCHOR_OFFSET_X;
          y = rect.bottom;
        }
      }
      setMenuState({ x, y, triggerEl: event.currentTarget });
    },
    [],
  );

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType !== 'touch') return;
      if (event.isPrimary === false) {
        cancelLongPress();
        return;
      }
      cancelLongPress();
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const triggerEl = event.currentTarget;
      gestureRef.current = { pointerId, startX, startY, triggerEl };
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined;
        gestureRef.current = undefined;
        activeLongPressPointerRef.current = pointerId;
        navigator.vibrate?.(10);
        setMenuState({ x: startX, y: startY, triggerEl });
      }, LONG_PRESS_DELAY_MS);
    },
    [cancelLongPress],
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
        cancelLongPress();
      }
    },
    [cancelLongPress],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        cancelLongPress();
      }
    },
    [cancelLongPress],
  );

  const handlePointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (gestureRef.current?.pointerId === event.pointerId) {
        cancelLongPress();
      }
    },
    [cancelLongPress],
  );

  const handleMenuKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const container = menuRef.current;
      if (!container) return;
      const items = Array.from(
        container.querySelectorAll<HTMLButtonElement>(
          '[role="menuitem"]:not(:disabled)',
        ),
      );
      if (items.length === 0) return;
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Home' ||
        event.key === 'End'
      ) {
        event.preventDefault();
        items[0].focus();
      }
    },
    [],
  );

  const handleToggleCollapsedFromMenu = useCallback(() => {
    const trigger = menuStateRef.current?.triggerEl ?? null;
    onToggleCollapsed();
    restoreFocus(trigger);
    closeMenu();
  }, [closeMenu, onToggleCollapsed, restoreFocus]);

  const previewText = riepilogo.anteprimaNomi.join(', ');
  const countLabel =
    riepilogo.count === 1 ? '1 chat' : `${riepilogo.count} chat`;
  const unreadSuffix =
    riepilogo.nonLettiTotali > 0
      ? `, ${riepilogo.nonLettiTotali} non letti`
      : '';
  const ariaLabel = `Chat archiviate, ${countLabel}${previewText ? `: ${previewText}` : ''}${unreadSuffix}`;
  const titleLabel = `Chat archiviate · ${countLabel}${previewText ? ` · ${previewText}` : ''}`;

  const menuActionLabel = archivioRidotto
    ? "Mostra nell'elenco principale"
    : isMobile
      ? "Nascondi dall'elenco"
      : 'Riduci in alto';

  const menuStyle: CSSProperties = {
    left: `${coords.left}px`,
    top: `${coords.top}px`,
  };

  const contextMenuPortal = menuOpen
    ? createPortal(
        <div
          ref={menuRef}
          className="chat-context-menu"
          role="menu"
          aria-label="Azioni per Chat archiviate"
          tabIndex={-1}
          style={menuStyle}
          onKeyDown={handleMenuKeyDown}>
          <Button
            type="button"
            variant="ghost"
            role="menuitem"
            className="chat-context-menu-item"
            onClick={handleToggleCollapsedFromMenu}>
            {archivioRidotto ? (
              <Maximize2 size={16} aria-hidden="true" />
            ) : isMobile ? (
              <EyeOff size={16} aria-hidden="true" />
            ) : (
              <Minimize2 size={16} aria-hidden="true" />
            )}
            <span>{menuActionLabel}</span>
          </Button>
        </div>,
        document.body,
      )
    : null;

  if (archivioRidotto && isMobile && !mobileRevealed) {
    return (
      <>
        <div
          className="archived-pull-slot"
          data-pulling={pulling ? 'true' : undefined}
          data-ready={readyToReveal ? 'true' : undefined}
          aria-hidden={!pulling}>
          <Archive size={16} aria-hidden="true" />
          <span>
            {readyToReveal
              ? "Rilascia per mostrare l'archivio"
              : "Trascina per l'archivio"}
          </span>
        </div>
        <button type="button" className="sr-only" onClick={onOpenArchive}>
          Apri chat archiviate
        </button>
      </>
    );
  }

  if (archivioRidotto && !isMobile) {
    return (
      <>
        <Button
          type="button"
          variant="ghost"
          className="archived-chats-strip"
          aria-label={ariaLabel}
          title={titleLabel}
          onClick={onOpenArchive}
          onContextMenu={handleContextMenu}>
          <Archive
            size={16}
            className="archived-chats-strip-icon"
            aria-hidden="true"
          />
          <span className="archived-chats-strip-label">Chat archiviate</span>
          {riepilogo.nonLettiTotali > 0 && (
            <b className="unread muted archived-chats-strip-badge">
              {riepilogo.nonLettiTotali}
            </b>
          )}
        </Button>
        {contextMenuPortal}
      </>
    );
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className="contact archived-chats-row"
        aria-label={ariaLabel}
        title={titleLabel}
        onClick={onOpenArchive}
        onContextMenu={handleContextMenu}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}>
        <span className="avatar archive-avatar" aria-hidden="true">
          <Archive size={20} />
        </span>
        <span>
          <strong className="archived-chats-title">Chat archiviate</strong>
          <small className="archived-chats-preview">{previewText}</small>
        </span>
        {riepilogo.nonLettiTotali > 0 && (
          <b className="unread muted">{riepilogo.nonLettiTotali}</b>
        )}
      </Button>
      {contextMenuPortal}
    </>
  );
};

export default ArchivedChatsRow;

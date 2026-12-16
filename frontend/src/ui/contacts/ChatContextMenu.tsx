import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Pin,
  PinOff,
} from 'lucide-react';
import type { ChiaveChat } from '../../domain/elencoChat';
import { Button } from '../kit/Button';

const VIEWPORT_MARGIN_PX = 12;
const FALLBACK_MENU_WIDTH = 216;
const FALLBACK_MENU_HEIGHT = 148;

export type ChatContextTarget = {
  chiave: ChiaveChat;
  label: string;
  fissata: boolean;
  archiviata?: boolean;
  pinnedIndex: number;
  pinnedCount: number;
  x: number;
  y: number;
  triggerEl: HTMLElement | null;
};

type ChatContextMenuProps = {
  target: ChatContextTarget | undefined;
  onTogglePin: (chiave: ChiaveChat) => void;
  onToggleArchive?: (chiave: ChiaveChat) => void;
  onReorder: (chiave: ChiaveChat, nuovoIndice: number) => void;
  onClose: () => void;
};

const focusChatRow = (chiave: ChiaveChat, triggerEl: HTMLElement | null) => {
  if (triggerEl && triggerEl.isConnected) {
    triggerEl.focus({ preventScroll: true });
    return;
  }
  const movedRow = document.querySelector<HTMLElement>(
    `[data-chat-row="${chiave}"]`,
  );
  movedRow?.focus({ preventScroll: true });
};

const ChatContextMenu = ({
  onClose,
  onReorder,
  onToggleArchive,
  onTogglePin,
  target,
}: ChatContextMenuProps) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef<ChatContextTarget | undefined>(target);
  const [coords, setCoords] = useState<{ left: number; top: number }>({
    left: VIEWPORT_MARGIN_PX,
    top: VIEWPORT_MARGIN_PX,
  });

  useLayoutEffect(() => {
    targetRef.current = target;
  });

  const open = target !== undefined;
  const targetChiave = target?.chiave;
  const targetX = target?.x;
  const targetY = target?.y;
  const targetPinned = target?.fissata;
  const targetArchived = Boolean(target?.archiviata);
  const targetPinnedCount = target?.pinnedCount;

  const restoreFocusToRow = useCallback((current: ChatContextTarget) => {
    focusChatRow(current.chiave, current.triggerEl);
    queueMicrotask(() => {
      if (
        current.triggerEl &&
        !current.triggerEl.isConnected &&
        document.activeElement === document.body
      ) {
        focusChatRow(current.chiave, null);
      }
    });
  }, []);

  useLayoutEffect(() => {
    if (!open || targetX === undefined || targetY === undefined) return;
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
      left: Math.min(Math.max(VIEWPORT_MARGIN_PX, targetX), maxLeft),
      top: Math.min(Math.max(VIEWPORT_MARGIN_PX, targetY), maxTop),
    });
  }, [
    open,
    targetArchived,
    targetChiave,
    targetPinned,
    targetPinnedCount,
    targetX,
    targetY,
  ]);

  // Focus menu only when opening (or switching target chat), never on background sidebar updates.
  useEffect(() => {
    if (!targetChiave) return;
    menuRef.current?.focus({ preventScroll: true });
  }, [targetChiave]);

  useEffect(() => {
    if (!open) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      const currentTarget = targetRef.current;
      if (currentTarget) {
        restoreFocusToRow(currentTarget);
      }
      onClose();
    };

    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        menuRef.current?.contains(event.target)
      ) {
        return;
      }
      onClose();
    };

    const handleScroll = (event: Event) => {
      if (
        event.target instanceof Node &&
        menuRef.current?.contains(event.target)
      ) {
        return;
      }
      onClose();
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
  }, [onClose, open, restoreFocusToRow]);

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

      const activeIndex = items.findIndex(
        item => item === document.activeElement,
      );

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        const nextIndex =
          activeIndex < 0 ? 0 : (activeIndex + 1) % items.length;
        items[nextIndex].focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const nextIndex = activeIndex <= 0 ? items.length - 1 : activeIndex - 1;
        items[nextIndex].focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        items[0].focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1].focus();
      }
    },
    [],
  );

  const handleTogglePin = useCallback(() => {
    const current = targetRef.current;
    if (!current) return;
    onTogglePin(current.chiave);
    restoreFocusToRow(current);
    onClose();
  }, [onClose, onTogglePin, restoreFocusToRow]);

  const handleToggleArchive = useCallback(() => {
    const current = targetRef.current;
    if (!current || !onToggleArchive) return;
    onToggleArchive(current.chiave);
    restoreFocusToRow(current);
    onClose();
  }, [onClose, onToggleArchive, restoreFocusToRow]);

  const handleMoveUp = useCallback(() => {
    const current = targetRef.current;
    if (!current || current.pinnedIndex <= 0) return;
    onReorder(current.chiave, current.pinnedIndex - 1);
    restoreFocusToRow(current);
    onClose();
  }, [onClose, onReorder, restoreFocusToRow]);

  const handleMoveDown = useCallback(() => {
    const current = targetRef.current;
    if (!current || current.pinnedIndex >= current.pinnedCount - 1) return;
    onReorder(current.chiave, current.pinnedIndex + 1);
    restoreFocusToRow(current);
    onClose();
  }, [onClose, onReorder, restoreFocusToRow]);

  if (!open || !target) return null;

  const isArchived = Boolean(target.archiviata);
  const showReorderActions =
    !isArchived && target.fissata && target.pinnedCount > 1;
  const menuStyle: CSSProperties = {
    left: `${coords.left}px`,
    top: `${coords.top}px`,
  };

  return createPortal(
    <div
      ref={menuRef}
      className="chat-context-menu"
      role="menu"
      aria-label={`Azioni per ${target.label}`}
      tabIndex={-1}
      style={menuStyle}
      onKeyDown={handleMenuKeyDown}>
      {!isArchived && (
        <Button
          type="button"
          variant="ghost"
          role="menuitem"
          className="chat-context-menu-item"
          onClick={handleTogglePin}>
          {target.fissata ? (
            <>
              <PinOff size={16} aria-hidden="true" />
              <span>Rimuovi dai fissati</span>
            </>
          ) : (
            <>
              <Pin size={16} aria-hidden="true" />
              <span>Fissa in alto</span>
            </>
          )}
        </Button>
      )}
      {showReorderActions && (
        <>
          <Button
            type="button"
            variant="ghost"
            role="menuitem"
            className="chat-context-menu-item"
            disabled={target.pinnedIndex <= 0}
            onClick={handleMoveUp}>
            <ArrowUp size={16} aria-hidden="true" />
            <span>Sposta su</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            role="menuitem"
            className="chat-context-menu-item"
            disabled={target.pinnedIndex >= target.pinnedCount - 1}
            onClick={handleMoveDown}>
            <ArrowDown size={16} aria-hidden="true" />
            <span>Sposta giù</span>
          </Button>
        </>
      )}
      {onToggleArchive && (
        <Button
          type="button"
          variant="ghost"
          role="menuitem"
          className="chat-context-menu-item"
          onClick={handleToggleArchive}>
          {isArchived ? (
            <>
              <ArchiveRestore size={16} aria-hidden="true" />
              <span>Rimuovi dall&apos;archivio</span>
            </>
          ) : (
            <>
              <Archive size={16} aria-hidden="true" />
              <span>Archivia chat</span>
            </>
          )}
        </Button>
      )}
    </div>,
    document.body,
  );
};

export default ChatContextMenu;

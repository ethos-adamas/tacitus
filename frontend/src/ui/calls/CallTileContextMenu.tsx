import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { Expand, Shrink } from 'lucide-react';
import type { AdattamentoVideoChiamata } from '../../domain/chiamate';
import { Button } from '../kit/Button';
import type { CallTileContextTarget } from './useCallTileContextTrigger';

const STAGE_MARGIN_PX = 8;
const FALLBACK_MENU_WIDTH = 208;
const FALLBACK_MENU_HEIGHT = 54;

export type CallTileContextMenuProps = {
  target: CallTileContextTarget | undefined;
  participantName: string | undefined;
  effectiveFit: AdattamentoVideoChiamata;
  stageRef: RefObject<HTMLElement | null>;
  onChangeFit: (chiave: string, adattamento: AdattamentoVideoChiamata) => void;
  onClose: () => void;
};

const restoreFocus = (triggerEl: HTMLElement | null): void => {
  if (triggerEl && triggerEl.isConnected) {
    triggerEl.focus({ preventScroll: true });
  }
};

export const CallTileContextMenu = ({
  effectiveFit,
  onChangeFit,
  onClose,
  participantName,
  stageRef,
  target,
}: CallTileContextMenuProps) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const targetRef = useRef<CallTileContextTarget | undefined>(target);
  const [coords, setCoords] = useState<{ left: number; top: number }>({
    left: STAGE_MARGIN_PX,
    top: STAGE_MARGIN_PX,
  });

  useLayoutEffect(() => {
    targetRef.current = target;
  });

  const open = target !== undefined && participantName !== undefined;
  const openId = target?.openId;
  const targetClientX = target?.clientX;
  const targetClientY = target?.clientY;

  useLayoutEffect(() => {
    if (!open || targetClientX === undefined || targetClientY === undefined) {
      return;
    }
    const stageRect = stageRef.current?.getBoundingClientRect();
    const stageWidth = stageRect?.width || window.innerWidth;
    const stageHeight = stageRect?.height || window.innerHeight;
    const stageLeft = stageRect?.left ?? 0;
    const stageTop = stageRect?.top ?? 0;

    const menuRect = menuRef.current?.getBoundingClientRect();
    const menuWidth = menuRect?.width || FALLBACK_MENU_WIDTH;
    const menuHeight = menuRect?.height || FALLBACK_MENU_HEIGHT;

    const rawLeft = targetClientX - stageLeft;
    const rawTop = targetClientY - stageTop;
    const maxLeft = Math.max(
      STAGE_MARGIN_PX,
      stageWidth - menuWidth - STAGE_MARGIN_PX,
    );
    const maxTop = Math.max(
      STAGE_MARGIN_PX,
      stageHeight - menuHeight - STAGE_MARGIN_PX,
    );

    setCoords({
      left: Math.min(Math.max(STAGE_MARGIN_PX, rawLeft), maxLeft),
      top: Math.min(Math.max(STAGE_MARGIN_PX, rawTop), maxTop),
    });
  }, [effectiveFit, open, openId, stageRef, targetClientX, targetClientY]);

  useEffect(() => {
    if (!open || openId === undefined) return;
    menuRef.current?.focus({ preventScroll: true });
  }, [open, openId]);

  useEffect(() => {
    if (!open) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      const current = targetRef.current;
      if (current) {
        restoreFocus(current.triggerEl);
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
      if (
        event.target instanceof Element &&
        event.target.closest('.call-tile-menu-trigger')
      ) {
        return;
      }
      onClose();
    };

    const handleScroll = (event: Event) => {
      const origin = event.target;
      const stage = stageRef.current;
      if (
        origin instanceof Node &&
        (menuRef.current?.contains(origin) ||
          (stage && !origin.contains(stage) && !stage.contains(origin)))
      )
        return;
      onClose();
    };

    const handleResize = () => {
      onClose();
    };

    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener(
        'pointerdown',
        handleOutsidePointerDown,
        true,
      );
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [onClose, open, stageRef]);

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

  const handleToggleVideoFit = useCallback(() => {
    const current = targetRef.current;
    if (!current) return;
    const nextFit: AdattamentoVideoChiamata =
      effectiveFit === 'contain' ? 'cover' : 'contain';
    onChangeFit(current.chiave, nextFit);
    restoreFocus(current.triggerEl);
    onClose();
  }, [effectiveFit, onChangeFit, onClose]);

  if (!open || !target || !participantName) {
    return null;
  }

  const menuStyle: CSSProperties = {
    left: `${coords.left}px`,
    top: `${coords.top}px`,
  };

  return (
    <div
      ref={menuRef}
      className="call-tile-context-menu"
      role="menu"
      aria-label={`Opzioni riquadro di ${participantName}`}
      tabIndex={-1}
      style={menuStyle}
      onKeyDown={handleMenuKeyDown}>
      <Button
        type="button"
        variant="ghost"
        role="menuitem"
        className="call-tile-context-menu-item"
        onClick={handleToggleVideoFit}>
        {effectiveFit === 'contain' ? (
          <>
            <Expand size={16} aria-hidden="true" />
            <span>Riempi riquadro</span>
          </>
        ) : (
          <>
            <Shrink size={16} aria-hidden="true" />
            <span>Adatta al riquadro</span>
          </>
        )}
      </Button>
    </div>
  );
};

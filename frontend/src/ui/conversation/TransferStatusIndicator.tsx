import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Loader2,
  Pause,
  Play,
} from 'lucide-react';
import {
  annullaAllegato,
  riprendiAllegato,
} from '../../application/transfers/allegati';
import { annullaAlbum } from '../../application/album/trasferimentiAlbum';
import { annullaAlbumGruppo } from '../../application/album/trasferimentiAlbumGruppo';
import { annullaFile } from '../../application/files/trasferimentiFile';
import { useSelector } from '../../application/store/hooks';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { Button } from '../kit/Button';

const HOVER_CLOSE_DELAY_MS = 140;
const RING_RADIUS = 12;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const INDETERMINATE_ARC_OFFSET = RING_CIRCUMFERENCE * 0.68;

type TransferDirection = 'incoming' | 'outgoing' | 'pending';

type TransferVisualState = Readonly<{
  direction: TransferDirection;
  percent: number | undefined;
  cancelLabel: string;
}>;

const parseTransferVisualState = (progress: string): TransferVisualState => {
  const direction: TransferDirection = /^ricezione/i.test(progress)
    ? 'incoming'
    : /^invio/i.test(progress)
      ? 'outgoing'
      : 'pending';
  const percentMatch = progress.match(/(\d{1,3})\s*%/);
  const percent = percentMatch
    ? Math.max(0, Math.min(100, Number(percentMatch[1])))
    : undefined;
  const cancelLabel = /album|foto/i.test(progress)
    ? 'Interrompi album'
    : 'Interrompi trasferimento';
  return { direction, percent, cancelLabel };
};

const renderDirectionIcon = (direction: TransferDirection, size: number) => {
  if (direction === 'incoming') {
    return <ArrowDownToLine size={size} aria-hidden="true" />;
  }
  if (direction === 'outgoing') {
    return <ArrowUpFromLine size={size} aria-hidden="true" />;
  }
  return <Loader2 size={size} aria-hidden="true" />;
};

export type TransferStatusIndicatorProps =
  | { scope?: 'contatto'; tacitusId: TacitusId }
  | { scope: 'gruppo'; tacitusId: GroupId };

const TransferStatusIndicator = (props: TransferStatusIndicatorProps) => {
  const panelId = useId();
  const statusId = useId();
  const progress = useSelector(state => state.album.progresso[props.tacitusId]);
  const paused = useSelector(state => state.album.sospesi?.[props.tacitusId]);
  const hasProgress = Boolean(progress);

  const [open, setOpen] = useState(false);
  const [prevHasProgress, setPrevHasProgress] = useState(hasProgress);
  if (prevHasProgress !== hasProgress) {
    setPrevHasProgress(hasProgress);
    if (!hasProgress && open) {
      setOpen(false);
    }
  }

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | undefined>(undefined);
  const openedByHoverRef = useRef(false);
  const pinnedOpenRef = useRef(false);
  const pointerDownInsideRef = useRef(false);
  const suppressFocusOpenRef = useRef(false);
  const lastTriggerPointerTypeRef = useRef<string | undefined>(undefined);

  const popoverOpen = open && hasProgress;

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== undefined) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
  }, []);

  const closePopover = useCallback(() => {
    clearCloseTimer();
    openedByHoverRef.current = false;
    pinnedOpenRef.current = false;
    pointerDownInsideRef.current = false;
    setOpen(false);
  }, [clearCloseTimer]);

  const scheduleHoverClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = undefined;
      openedByHoverRef.current = false;
      pinnedOpenRef.current = false;
      setOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  useEffect(() => {
    if (hasProgress) return;
    clearCloseTimer();
    openedByHoverRef.current = false;
    pinnedOpenRef.current = false;
    pointerDownInsideRef.current = false;
    suppressFocusOpenRef.current = false;
    lastTriggerPointerTypeRef.current = undefined;
  }, [clearCloseTimer, hasProgress]);

  useEffect(() => {
    if (!popoverOpen) return undefined;

    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !containerRef.current?.contains(event.target)
      ) {
        closePopover();
      }
    };

    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const focusInside =
        document.activeElement instanceof Node &&
        Boolean(containerRef.current?.contains(document.activeElement));
      event.preventDefault();
      event.stopPropagation();
      closePopover();
      if (focusInside) {
        suppressFocusOpenRef.current = true;
        triggerRef.current?.focus({ preventScroll: true });
      }
    };

    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    document.addEventListener('keydown', handleDocumentKeyDown, true);
    return () => {
      document.removeEventListener(
        'pointerdown',
        handleOutsidePointerDown,
        true,
      );
      document.removeEventListener('keydown', handleDocumentKeyDown, true);
    };
  }, [closePopover, popoverOpen]);

  if (!progress) return null;

  const { cancelLabel, direction, percent } =
    parseTransferVisualState(progress);
  const arcOffset =
    percent !== undefined
      ? RING_CIRCUMFERENCE * (1 - Math.max(0.05, percent / 100))
      : INDETERMINATE_ARC_OFFSET;

  const handlePointerEnter = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    clearCloseTimer();
    if (!popoverOpen) {
      openedByHoverRef.current = true;
      pinnedOpenRef.current = false;
      setOpen(true);
    }
  };

  const handlePointerLeave = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    if (!popoverOpen || pinnedOpenRef.current) return;
    if (
      document.activeElement instanceof Node &&
      containerRef.current?.contains(document.activeElement)
    ) {
      return;
    }
    scheduleHoverClose();
  };

  const handleContainerFocus = () => {
    clearCloseTimer();
    if (suppressFocusOpenRef.current) {
      suppressFocusOpenRef.current = false;
      return;
    }
    if (pointerDownInsideRef.current) {
      return;
    }
    if (!popoverOpen) {
      openedByHoverRef.current = false;
      pinnedOpenRef.current = false;
      setOpen(true);
    }
  };

  const handleContainerBlur = (event: ReactFocusEvent<HTMLDivElement>) => {
    pointerDownInsideRef.current = false;
    if (
      popoverOpen &&
      event.relatedTarget instanceof Node &&
      !containerRef.current?.contains(event.relatedTarget)
    ) {
      closePopover();
    }
  };

  const handleTriggerPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    pointerDownInsideRef.current = true;
    lastTriggerPointerTypeRef.current = event.pointerType;
  };

  const handleTriggerPointerCancel = () => {
    pointerDownInsideRef.current = false;
  };

  const handleTriggerClick = () => {
    const pointerType = lastTriggerPointerTypeRef.current;
    lastTriggerPointerTypeRef.current = undefined;
    pointerDownInsideRef.current = false;
    if (popoverOpen) {
      if (openedByHoverRef.current && pointerType !== 'touch') {
        clearCloseTimer();
        openedByHoverRef.current = false;
        pinnedOpenRef.current = true;
        return;
      }
      closePopover();
      return;
    }
    clearCloseTimer();
    openedByHoverRef.current = false;
    pinnedOpenRef.current = true;
    setOpen(true);
  };

  const handleTriggerKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (popoverOpen) {
      closePopover();
    } else {
      clearCloseTimer();
      openedByHoverRef.current = false;
      pinnedOpenRef.current = true;
      setOpen(true);
    }
  };

  const handleCancelTransfer = () => {
    closePopover();
    if (annullaAllegato(props.tacitusId)) return;
    annullaFile(props.tacitusId);
    if (props.scope === 'gruppo') annullaAlbumGruppo(props.tacitusId);
    else annullaAlbum(props.tacitusId);
  };

  const handleResumeTransfer = () => {
    closePopover();
    riprendiAllegato(props.tacitusId);
  };

  return (
    <div
      ref={containerRef}
      className="transfer-status-indicator"
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocus={handleContainerFocus}
      onBlur={handleContainerBlur}>
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        className="icon-button transfer-status-trigger"
        aria-label={progress}
        aria-expanded={popoverOpen}
        aria-controls={popoverOpen ? panelId : undefined}
        aria-describedby={statusId}
        title={progress}
        onPointerDown={handleTriggerPointerDown}
        onPointerCancel={handleTriggerPointerCancel}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}>
        <svg
          className="transfer-status-ring"
          viewBox="0 0 28 28"
          aria-hidden="true">
          <circle
            className="transfer-status-ring-track"
            cx="14"
            cy="14"
            r={RING_RADIUS}
          />
          <circle
            className={
              percent === undefined
                ? 'transfer-status-ring-arc is-indeterminate'
                : 'transfer-status-ring-arc'
            }
            cx="14"
            cy="14"
            r={RING_RADIUS}
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={arcOffset}
          />
        </svg>
        <span className="transfer-status-icon" aria-hidden="true">
          {paused ? (
            <Pause size={15} aria-hidden="true" />
          ) : (
            renderDirectionIcon(direction, 15)
          )}
        </span>
      </Button>

      {!popoverOpen && (
        <span id={statusId} role="status" className="sr-only">
          {progress}
        </span>
      )}

      {popoverOpen && (
        <div
          ref={popoverRef}
          id={panelId}
          role="status"
          aria-live="polite"
          className="transfer-status-popover album-progress">
          <span className="transfer-status-popover-icon" aria-hidden="true">
            {renderDirectionIcon(direction, 16)}
          </span>
          <span id={statusId} className="transfer-status-text">
            {progress}
          </span>
          {paused && (
            <Button
              type="button"
              aria-label="Riprendi trasferimento"
              title="Riprendi trasferimento"
              className="icon-button"
              onClick={handleResumeTransfer}>
              <Play size={16} aria-hidden="true" />
            </Button>
          )}
          <Button
            type="button"
            variant="danger"
            className="transfer-status-cancel"
            onClick={handleCancelTransfer}>
            {cancelLabel}
          </Button>
        </div>
      )}
    </div>
  );
};

export default TransferStatusIndicator;

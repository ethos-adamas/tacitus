import { useCallback, useMemo, useState } from 'react';
import { List, X } from 'lucide-react';
import type { MessaggioGruppo } from '../../domain/gruppi';
import {
  estrattoRisposta,
  type Messaggio,
  type MessaggioFissato,
} from '../../domain/messaggi';
import { Button } from '../kit/Button';
import PinnedMessagesDialog, {
  type ResolvedPinnedMessage,
} from './PinnedMessagesDialog';

const MAX_VISIBLE_BARS = 4;

const sameIdList = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const computeNextActiveIndex = (
  prevIndex: number,
  prevIds: readonly string[],
  nextIds: readonly string[],
): number => {
  if (nextIds.length === 0) return 0;
  const newestId = nextIds[nextIds.length - 1];
  if (prevIds.length === 0 || !prevIds.includes(newestId)) {
    return nextIds.length - 1;
  }
  const prevActiveId = prevIds[prevIndex];
  if (prevActiveId !== undefined) {
    const preservedIndex = nextIds.indexOf(prevActiveId);
    if (preservedIndex >= 0) {
      return preservedIndex;
    }
  }
  return Math.min(Math.max(0, prevIndex), nextIds.length - 1);
};

export type PinnedMessageBannerProps = {
  headerField?: number;
  pinnedMessages: readonly MessaggioFissato[];
  messagesById: ReadonlyMap<string, Messaggio | MessaggioGruppo>;
  disabled?: boolean;
  onJumpToMessage: (messageId: string) => void;
  onUnpin: (messageId: string) => void;
  resolveAuthorName?: (
    message: Messaggio | MessaggioGruppo,
  ) => string | undefined;
};

export const PinnedMessageBanner = ({
  disabled = false,
  headerField,
  messagesById,
  onJumpToMessage,
  onUnpin,
  pinnedMessages,
  resolveAuthorName,
}: PinnedMessageBannerProps) => {
  const resolvedItems = useMemo<ResolvedPinnedMessage[]>(() => {
    const items: ResolvedPinnedMessage[] = [];
    for (const pin of pinnedMessages) {
      const message = messagesById.get(pin.messageId);
      if (message) {
        items.push({ pin, message });
      }
    }
    return items;
  }, [messagesById, pinnedMessages]);

  const currentIds = useMemo(
    () => resolvedItems.map(item => item.pin.messageId),
    [resolvedItems],
  );

  const [selection, setSelection] = useState<{
    index: number;
    trackedIds: readonly string[];
  }>(() => ({
    index: Math.max(0, currentIds.length - 1),
    trackedIds: currentIds,
  }));
  const [dialogOpen, setDialogOpen] = useState(false);

  if (!sameIdList(selection.trackedIds, currentIds)) {
    setSelection({
      index: computeNextActiveIndex(
        selection.index,
        selection.trackedIds,
        currentIds,
      ),
      trackedIds: currentIds,
    });
  }

  const total = resolvedItems.length;
  const activeIndex =
    total === 0 ? 0 : Math.min(Math.max(0, selection.index), total - 1);
  const current = total > 0 ? resolvedItems[activeIndex] : undefined;

  const handleCycleJump = useCallback(() => {
    if (!current || total === 0) return;
    onJumpToMessage(current.pin.messageId);
    const nextIndex = activeIndex > 0 ? activeIndex - 1 : total - 1;
    setSelection(prev => ({ ...prev, index: nextIndex }));
  }, [activeIndex, current, onJumpToMessage, total]);

  const handleOpenDialog = useCallback(() => {
    setDialogOpen(true);
  }, []);

  const handleUnpinCurrent = useCallback(() => {
    if (!current || disabled) return;
    onUnpin(current.pin.messageId);
  }, [current, disabled, onUnpin]);

  const handleJumpFromDialog = useCallback(
    (messageId: string) => {
      const idx = currentIds.indexOf(messageId);
      if (idx >= 0) {
        setSelection(prev => ({ ...prev, index: idx }));
      }
      onJumpToMessage(messageId);
    },
    [currentIds, onJumpToMessage],
  );

  if (!current || total === 0) return null;

  const visibleBarCount = Math.min(total, MAX_VISIBLE_BARS);
  const windowStart =
    total <= MAX_VISIBLE_BARS
      ? 0
      : Math.min(
          Math.max(0, activeIndex - (MAX_VISIBLE_BARS - 1) + 1),
          total - MAX_VISIBLE_BARS,
        );
  const activeBarSlot = activeIndex - windowStart;
  const label =
    total > 1
      ? `Messaggio fissato #${activeIndex + 1}/${total}`
      : 'Messaggio fissato';
  const excerpt = estrattoRisposta(current.message) || 'Messaggio';

  return (
    <>
      <div
        className="pinned-message-banner"
        data-field={headerField}
        role="region"
        aria-label="Messaggi fissati">
        <button
          type="button"
          data-private
          className="pinned-banner-main"
          onClick={handleCycleJump}
          aria-label={`${label}: ${excerpt}`}>
          <span className="pinned-banner-bars" aria-hidden="true">
            {Array.from({ length: visibleBarCount }, (_, slot) => (
              <span
                key={slot}
                className={`pinned-banner-bar${slot === activeBarSlot ? ' active' : ''}`}
              />
            ))}
          </span>
          <span className="pinned-banner-text">
            <span className="pinned-banner-label">{label}</span>
            <span className="pinned-banner-excerpt">{excerpt}</span>
          </span>
        </button>
        <div className="pinned-banner-actions">
          <Button
            type="button"
            variant="ghost"
            className="icon-button"
            aria-label="Mostra tutti i messaggi fissati"
            title="Tutti i messaggi fissati"
            onClick={handleOpenDialog}>
            <List size={16} aria-hidden="true" />
          </Button>
          {!disabled && (
            <Button
              type="button"
              variant="ghost"
              className="icon-button"
              aria-label="Rimuovi messaggio fissato"
              title="Rimuovi dai fissati"
              onClick={handleUnpinCurrent}>
              <X size={16} aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      {dialogOpen && (
        <PinnedMessagesDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          items={resolvedItems}
          disabled={disabled}
          onJumpToMessage={handleJumpFromDialog}
          onUnpin={onUnpin}
          resolveAuthorName={resolveAuthorName}
        />
      )}
    </>
  );
};

export default PinnedMessageBanner;

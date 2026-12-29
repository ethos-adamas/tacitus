import { useMemo } from 'react';
import { PinOff } from 'lucide-react';
import type { MessaggioGruppo } from '../../domain/gruppi';
import {
  estrattoRisposta,
  type Messaggio,
  type MessaggioFissato,
} from '../../domain/messaggi';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';
import { formatMessageTime } from './formatMessageTime';

export type ResolvedPinnedMessage = Readonly<{
  pin: MessaggioFissato;
  message: Messaggio | MessaggioGruppo;
}>;

type PinnedDialogRowProps = {
  item: ResolvedPinnedMessage;
  authorName?: string;
  disabled?: boolean;
  onJump: (messageId: string) => void;
  onUnpin: (messageId: string) => void;
};

const PinnedDialogRow = ({
  authorName,
  disabled = false,
  item,
  onJump,
  onUnpin,
}: PinnedDialogRowProps) => {
  const { message } = item;
  const excerpt = estrattoRisposta(message) || 'Messaggio';
  const timeLabel = formatMessageTime(message.creatoIl);

  const handleJump = () => {
    onJump(message.id);
  };

  const handleUnpin = () => {
    onUnpin(message.id);
  };

  return (
    <li className="pinned-dialog-item">
      <button
        type="button"
        data-private
        className="pinned-dialog-jump"
        onClick={handleJump}>
        <span className="pinned-dialog-meta">
          <span className="pinned-dialog-author">
            {authorName ??
              (message.direzione === 'inviato' ? 'Tu' : 'Contatto')}
          </span>
          <time
            className="pinned-dialog-time"
            dateTime={new Date(message.creatoIl).toISOString()}>
            {timeLabel}
          </time>
        </span>
        <span className="pinned-dialog-excerpt">{excerpt}</span>
      </button>
      {!disabled && (
        <Button
          type="button"
          variant="ghost"
          className="icon-button pinned-dialog-unpin"
          aria-label="Rimuovi dai fissati"
          title="Rimuovi dai fissati"
          onClick={handleUnpin}>
          <PinOff size={16} aria-hidden="true" />
        </Button>
      )}
    </li>
  );
};

export type PinnedMessagesDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly ResolvedPinnedMessage[];
  disabled?: boolean;
  onJumpToMessage: (messageId: string) => void;
  onUnpin: (messageId: string) => void;
  resolveAuthorName?: (
    message: Messaggio | MessaggioGruppo,
  ) => string | undefined;
};

export const PinnedMessagesDialog = ({
  disabled = false,
  items,
  onJumpToMessage,
  onOpenChange,
  onUnpin,
  open,
  resolveAuthorName,
}: PinnedMessagesDialogProps) => {
  const newestFirst = useMemo(() => [...items].reverse(), [items]);

  const handleJump = (messageId: string) => {
    onOpenChange(false);
    onJumpToMessage(messageId);
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={`Messaggi fissati (${items.length})`}>
      {newestFirst.length === 0 ? (
        <p className="pinned-dialog-empty">Nessun messaggio fissato.</p>
      ) : (
        <ul className="pinned-dialog-list">
          {newestFirst.map(item => (
            <PinnedDialogRow
              key={item.pin.messageId}
              item={item}
              authorName={resolveAuthorName?.(item.message)}
              disabled={disabled}
              onJump={handleJump}
              onUnpin={onUnpin}
            />
          ))}
        </ul>
      )}
    </Modal>
  );
};

export default PinnedMessagesDialog;

import { useState } from 'react';
import type { TacitusId } from '../../domain/tacitusId';
import { Button } from '../kit/Button';
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverPortal,
  PopoverTrigger,
} from '../kit/Popover';

type GroupedReaction = {
  emoji: string;
  count: number;
  isOwn: boolean;
  reactorIds: TacitusId[];
};

const groupReactions = (
  reactions: Readonly<Record<TacitusId, string>>,
  ownId?: TacitusId,
): GroupedReaction[] => {
  const ownEmoji = ownId ? reactions[ownId] : undefined;
  const reactorsByEmoji = new Map<string, TacitusId[]>();
  for (const [reactorId, emoji] of Object.entries(reactions) as [
    TacitusId,
    string,
  ][]) {
    const existing = reactorsByEmoji.get(emoji);
    if (existing) {
      if (ownId && reactorId === ownId) {
        existing.unshift(reactorId);
      } else {
        existing.push(reactorId);
      }
    } else {
      reactorsByEmoji.set(emoji, [reactorId]);
    }
  }
  return Array.from(reactorsByEmoji.entries(), ([emoji, reactorIds]) => ({
    emoji,
    count: reactorIds.length,
    isOwn: ownEmoji === emoji,
    reactorIds,
  }));
};

const pillLabel = (reaction: GroupedReaction): string =>
  reaction.count > 1 ? `${reaction.emoji} ${reaction.count}` : reaction.emoji;

type ReactionPillProps = {
  messageId: string;
  reaction: GroupedReaction;
  disabled: boolean;
  onToggle: (messageId: string, emoji: string) => void;
};

const ReactionPill = ({
  disabled,
  messageId,
  onToggle,
  reaction,
}: ReactionPillProps) => {
  const handleToggle = () => onToggle(messageId, reaction.emoji);

  return (
    <Button
      type="button"
      variant="ghost"
      className={`reaction-pill${reaction.isOwn ? ' active' : ''}`}
      aria-pressed={reaction.isOwn}
      aria-label={pillLabel(reaction)}
      disabled={disabled}
      onClick={handleToggle}>
      <span>{reaction.emoji}</span>
      {reaction.count > 1 && (
        <span className="reaction-count">{reaction.count}</span>
      )}
    </Button>
  );
};

type GroupReactionPillProps = {
  messageId: string;
  reaction: GroupedReaction;
  allGroups: readonly GroupedReaction[];
  disabled: boolean;
  resolveAuthorName: (tacitusId: TacitusId) => string;
  onToggle: (messageId: string, emoji: string) => void;
};

const GroupReactionPill = ({
  allGroups,
  disabled,
  messageId,
  onToggle,
  reaction,
  resolveAuthorName,
}: GroupReactionPillProps) => {
  const [open, setOpen] = useState(false);

  const orderedGroups = open
    ? [reaction, ...allGroups.filter(item => item.emoji !== reaction.emoji)]
    : undefined;

  const handleToggleOwnReaction = () => {
    onToggle(messageId, reaction.emoji);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          className={`reaction-pill${reaction.isOwn ? ' active' : ''}`}
          aria-pressed={reaction.isOwn}
          aria-label={pillLabel(reaction)}>
          <span>{reaction.emoji}</span>
          {reaction.count > 1 && (
            <span className="reaction-count">{reaction.count}</span>
          )}
        </Button>
      </PopoverTrigger>
      {open && orderedGroups && (
        <PopoverPortal>
          <PopoverContent
            sideOffset={6}
            collisionPadding={12}
            className="reaction-details-popover">
            <PopoverHeader className="reaction-details-heading">
              Reazioni
            </PopoverHeader>
            <div className="reaction-details-list">
              {orderedGroups.map(group => (
                <div
                  key={group.emoji}
                  className={`reaction-details-group${group.emoji === reaction.emoji ? ' active' : ''}`}>
                  <div className="reaction-details-emoji-row">
                    <span className="reaction-details-emoji">
                      {group.emoji}
                    </span>
                    <span className="reaction-details-count">
                      {group.count}
                    </span>
                  </div>
                  <ul className="reaction-details-authors">
                    {group.reactorIds.map(id => (
                      <li data-private key={id}>
                        {resolveAuthorName(id)}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <Button
              type="button"
              variant={reaction.isOwn ? 'secondary' : 'primary'}
              className="reaction-details-toggle"
              disabled={disabled}
              onClick={handleToggleOwnReaction}>
              {reaction.isOwn
                ? 'Rimuovi la tua reazione'
                : `Reagisci con ${reaction.emoji}`}
            </Button>
          </PopoverContent>
        </PopoverPortal>
      )}
    </Popover>
  );
};

type MessageReactionsProps = {
  messageId: string;
  reactions?: Readonly<Record<TacitusId, string>>;
  ownId?: TacitusId;
  disabled?: boolean;
  resolveAuthorName?: (tacitusId: TacitusId) => string;
  onToggle: (messageId: string, emoji: string) => void;
};

const MessageReactions = ({
  disabled = false,
  messageId,
  onToggle,
  ownId,
  reactions,
  resolveAuthorName,
}: MessageReactionsProps) => {
  if (!reactions) return null;
  const grouped = groupReactions(reactions, ownId);
  if (grouped.length === 0) return null;

  return (
    <div className="message-reactions" role="group" aria-label="Reazioni">
      {grouped.map(reaction =>
        resolveAuthorName ? (
          <GroupReactionPill
            key={reaction.emoji}
            messageId={messageId}
            reaction={reaction}
            allGroups={grouped}
            disabled={disabled}
            resolveAuthorName={resolveAuthorName}
            onToggle={onToggle}
          />
        ) : (
          <ReactionPill
            key={reaction.emoji}
            messageId={messageId}
            reaction={reaction}
            disabled={disabled}
            onToggle={onToggle}
          />
        ),
      )}
    </div>
  );
};

export default MessageReactions;

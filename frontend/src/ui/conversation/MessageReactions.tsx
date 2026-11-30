import type { TacitusId } from '../../domain/tacitusId';
import { Button } from '../kit/Button';

type GroupedReaction = {
  emoji: string;
  count: number;
  isOwn: boolean;
};

const groupReactions = (
  reactions: Readonly<Record<TacitusId, string>>,
  ownId?: TacitusId,
): GroupedReaction[] => {
  const ownEmoji = ownId ? reactions[ownId] : undefined;
  const counts = new Map<string, number>();
  for (const emoji of Object.values(reactions)) {
    counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
  }
  return Array.from(counts.entries(), ([emoji, count]) => ({
    emoji,
    count,
    isOwn: ownEmoji === emoji,
  }));
};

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
  const label =
    reaction.count > 1 ? `${reaction.emoji} ${reaction.count}` : reaction.emoji;

  return (
    <Button
      type="button"
      variant="ghost"
      className={`reaction-pill${reaction.isOwn ? ' active' : ''}`}
      aria-pressed={reaction.isOwn}
      aria-label={label}
      disabled={disabled}
      onClick={handleToggle}>
      <span>{reaction.emoji}</span>
      {reaction.count > 1 && (
        <span className="reaction-count">{reaction.count}</span>
      )}
    </Button>
  );
};

type MessageReactionsProps = {
  messageId: string;
  reactions?: Readonly<Record<TacitusId, string>>;
  ownId?: TacitusId;
  disabled?: boolean;
  onToggle: (messageId: string, emoji: string) => void;
};

const MessageReactions = ({
  disabled = false,
  messageId,
  onToggle,
  ownId,
  reactions,
}: MessageReactionsProps) => {
  if (!reactions) return null;
  const grouped = groupReactions(reactions, ownId);
  if (grouped.length === 0) return null;

  return (
    <div className="message-reactions" role="group" aria-label="Reazioni">
      {grouped.map(reaction => (
        <ReactionPill
          key={reaction.emoji}
          messageId={messageId}
          reaction={reaction}
          disabled={disabled}
          onToggle={onToggle}
        />
      ))}
    </div>
  );
};

export default MessageReactions;

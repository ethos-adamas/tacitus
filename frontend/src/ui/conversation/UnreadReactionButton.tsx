import { Heart } from 'lucide-react';
import { Button } from '../kit/Button';

type UnreadReactionButtonProps = {
  count: number;
  onClick: () => void;
};

const UnreadReactionButton = ({
  count,
  onClick,
}: UnreadReactionButtonProps) => {
  if (count <= 0) return null;

  return (
    <Button
      type="button"
      variant="secondary"
      className="unread-reaction-jump"
      aria-label="Vai al messaggio con nuova reazione"
      title="Vai al messaggio con nuova reazione"
      onClick={onClick}>
      <Heart size={20} aria-hidden="true" />
      <span className="unread-reaction-count">{count}</span>
    </Button>
  );
};

export default UnreadReactionButton;

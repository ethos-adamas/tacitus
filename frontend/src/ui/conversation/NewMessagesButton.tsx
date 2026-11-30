import { ChevronDown } from 'lucide-react';
import { Button } from '../kit/Button';

type NewMessagesButtonProps = {
  count: number;
  onClick: () => void;
};

const NewMessagesButton = ({ count, onClick }: NewMessagesButtonProps) => {
  if (count <= 0) return null;

  return (
    <Button
      type="button"
      variant="secondary"
      className="new-messages-jump"
      aria-label="Vai ai nuovi messaggi"
      title="Vai ai nuovi messaggi"
      onClick={onClick}>
      <ChevronDown size={20} aria-hidden="true" />
      <span className="new-messages-count">{count}</span>
    </Button>
  );
};

export default NewMessagesButton;

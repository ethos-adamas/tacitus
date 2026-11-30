import { ChevronDown } from 'lucide-react';
import { Button } from '../kit/Button';

type NewMessagesButtonProps = {
  count: number;
  visible?: boolean;
  onClick: () => void;
};

const NewMessagesButton = ({
  count,
  onClick,
  visible = false,
}: NewMessagesButtonProps) => {
  if (!visible && count <= 0) return null;

  const label = count > 0 ? 'Vai ai nuovi messaggi' : 'Torna in fondo';

  return (
    <Button
      type="button"
      variant="secondary"
      className="new-messages-jump"
      aria-label={label}
      title={label}
      onClick={onClick}>
      <ChevronDown size={20} aria-hidden="true" />
      {count > 0 && <span className="new-messages-count">{count}</span>}
    </Button>
  );
};

export default NewMessagesButton;

import type { RiferimentoRisposta } from '../../domain/messaggi';
import { contactField } from '../contacts/contactField';

type ReplyQuoteProps = {
  replyTo: RiferimentoRisposta;
  authorName: string;
  onJump?: (messageId: string) => void;
};

const ReplyQuote = ({ authorName, onJump, replyTo }: ReplyQuoteProps) => {
  const handleJump = () => onJump?.(replyTo.messageId);

  return (
    <button
      type="button"
      className="reply-quote"
      data-field={replyTo.senderId ? contactField(replyTo.senderId) : undefined}
      disabled={!onJump}
      onClick={handleJump}>
      <span className="reply-quote-bar" aria-hidden="true" />
      <span className="reply-quote-content">
        <strong className="reply-quote-author">{authorName}</strong>
        <span className="reply-quote-excerpt">
          {replyTo.excerpt || 'Messaggio'}
        </span>
      </span>
    </button>
  );
};

export default ReplyQuote;

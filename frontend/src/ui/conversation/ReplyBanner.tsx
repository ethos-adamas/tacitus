import { X } from 'lucide-react';
import type { RiferimentoRisposta } from '../../domain/messaggi';
import { contactField } from '../contacts/contactField';
import { Button } from '../kit/Button';

type ReplyBannerProps = {
  replyTo: RiferimentoRisposta;
  authorName: string;
  onCancel: () => void;
};

const ReplyBanner = ({ authorName, onCancel, replyTo }: ReplyBannerProps) => (
  <div
    className="reply-banner"
    role="region"
    aria-label="Risposta al messaggio"
    data-field={replyTo.senderId ? contactField(replyTo.senderId) : undefined}>
    <span className="reply-banner-bar" aria-hidden="true" />
    <div data-private className="reply-banner-content">
      <strong className="reply-banner-title">Rispondi a {authorName}</strong>
      <p className="reply-banner-excerpt">{replyTo.excerpt || 'Messaggio'}</p>
    </div>
    <Button
      type="button"
      variant="ghost"
      className="icon-button reply-banner-cancel"
      aria-label="Annulla risposta"
      title="Annulla risposta"
      onClick={onCancel}>
      <X size={18} aria-hidden="true" />
    </Button>
  </div>
);

export default ReplyBanner;

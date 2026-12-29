import { Phone, PhoneOff, Video } from 'lucide-react';
import type { ChiamataInArrivo } from '../../domain/chiamate';
import { contactField } from '../contacts/contactField';
import { AvatarInitial, type AvatarComponent } from '../identity/AvatarInitial';
import { Button } from '../kit/Button';

export type IncomingCallBannerProps = {
  Avatar?: AvatarComponent;
  chiamataInArrivo: ChiamataInArrivo;
  nomeChiamante: string;
  onAcceptAudio: () => void;
  onAcceptVideo: () => void;
  onDecline: () => void;
};

const IncomingCallBanner = ({
  Avatar = AvatarInitial,
  chiamataInArrivo,
  nomeChiamante,
  onAcceptAudio,
  onAcceptVideo,
  onDecline,
}: IncomingCallBannerProps) => {
  const isVideoCall = chiamataInArrivo.video;
  const subtitle = isVideoCall
    ? 'Chiamata video in arrivo'
    : 'Chiamata vocale in arrivo';

  return (
    <div
      className="incoming-call-banner"
      role="alertdialog"
      aria-label="Chiamata in arrivo"
      aria-modal="false">
      <div data-private className="incoming-call-info">
        <span
          className="avatar incoming-call-avatar"
          data-field={contactField(chiamataInArrivo.fromId)}
          aria-hidden="true">
          <Avatar tacitusId={chiamataInArrivo.fromId} name={nomeChiamante} />
        </span>
        <div className="incoming-call-meta">
          <strong className="incoming-call-name">{nomeChiamante}</strong>
          <span className="incoming-call-subtitle">{subtitle}</span>
        </div>
      </div>

      <div className="incoming-call-actions">
        {isVideoCall ? (
          <>
            <Button
              type="button"
              variant="primary"
              className="incoming-call-accept"
              aria-label="Accetta videochiamata"
              onClick={onAcceptVideo}>
              <Video size={16} aria-hidden="true" />
              <span>Accetta</span>
            </Button>

            <Button
              type="button"
              variant="secondary"
              className="incoming-call-video"
              onClick={onAcceptAudio}>
              <Phone size={16} aria-hidden="true" />
              <span>Solo audio</span>
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="primary"
              className="incoming-call-accept"
              onClick={onAcceptAudio}>
              <Phone size={16} aria-hidden="true" />
              <span>Accetta</span>
            </Button>

            <Button
              type="button"
              variant="secondary"
              className="incoming-call-video"
              onClick={onAcceptVideo}>
              <Video size={16} aria-hidden="true" />
              <span>Video</span>
            </Button>
          </>
        )}

        <Button
          type="button"
          variant="danger"
          className="incoming-call-decline"
          onClick={onDecline}>
          <PhoneOff size={16} aria-hidden="true" />
          <span>Rifiuta</span>
        </Button>
      </div>
    </div>
  );
};

export default IncomingCallBanner;

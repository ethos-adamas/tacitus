import { Phone, Video } from 'lucide-react';
import type { PartecipanteGruppoOnlineChiamata } from '../../domain/chiamate';
import { Button } from '../kit/Button';

export type GroupCallActiveBarProps = {
  partecipanti: readonly PartecipanteGruppoOnlineChiamata[];
  disabled?: boolean;
  onJoinAudio: () => void;
  onJoinVideo: () => void;
};

const GroupCallActiveBar = ({
  disabled = false,
  onJoinAudio,
  onJoinVideo,
  partecipanti,
}: GroupCallActiveBarProps) => {
  if (partecipanti.length === 0) return null;

  const count = partecipanti.length;
  const countLabel = count === 1 ? '1 partecipante' : `${count} partecipanti`;

  return (
    <div
      className="group-call-active-bar"
      role="region"
      aria-label="Chiamata vocale attiva nel gruppo">
      <div className="group-call-active-info">
        <span className="group-call-dot" aria-hidden="true" />
        <span className="group-call-active-text">
          Chiamata vocale attiva · {countLabel}
        </span>
      </div>

      <div className="group-call-active-actions">
        <Button
          type="button"
          variant="primary"
          className="group-call-join-button"
          disabled={disabled}
          onClick={onJoinAudio}>
          <Phone size={15} aria-hidden="true" />
          <span>Unisciti</span>
        </Button>

        <Button
          type="button"
          variant="secondary"
          className="group-call-video-button"
          disabled={disabled}
          onClick={onJoinVideo}>
          <Video size={15} aria-hidden="true" />
          <span>Con video</span>
        </Button>
      </div>
    </div>
  );
};

export default GroupCallActiveBar;

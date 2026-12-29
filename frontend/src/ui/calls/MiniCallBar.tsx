import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Lock,
  Mic,
  MicOff,
  MonitorUp,
  PhoneOff,
  Video,
  VideoOff,
} from 'lucide-react';
import {
  formatDurataChiamata,
  type ChiamataAttiva,
} from '../../domain/chiamate';
import { Button } from '../kit/Button';

export type MiniCallBarProps = {
  chiamata: ChiamataAttiva;
  titolo: string;
  onReturnToCall: () => void;
  onToggleMute: () => void;
  onToggleVideo: () => void;
  onHangUp: () => void;
  nowMs?: number;
};

const MiniCallBar = ({
  chiamata,
  nowMs,
  onHangUp,
  onReturnToCall,
  onToggleMute,
  onToggleVideo,
  titolo,
}: MiniCallBarProps) => {
  const [tickNow, setTickNow] = useState<number>(() => Date.now());

  useEffect(() => {
    if (
      nowMs !== undefined ||
      chiamata.stato !== 'attiva' ||
      chiamata.connessaIl === undefined
    ) {
      return;
    }
    const timer = setInterval(() => {
      setTickNow(Date.now());
    }, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [chiamata.connessaIl, chiamata.stato, nowMs]);

  const elapsedMs =
    chiamata.stato === 'attiva' && chiamata.connessaIl !== undefined
      ? Math.max(0, (nowMs ?? tickNow) - chiamata.connessaIl)
      : 0;
  const durationLabel =
    chiamata.stato === 'attiva' ? formatDurataChiamata(elapsedMs) : 'In corso…';

  return (
    <div
      className="mini-call-bar"
      role="region"
      aria-label={`Chiamata attiva con ${titolo}`}>
      <button
        type="button"
        data-private
        className="mini-call-return-trigger"
        aria-label={`Torna alla chiamata: ${titolo}`}
        onClick={onReturnToCall}>
        <Lock size={14} className="mini-call-lock" aria-hidden="true" />
        <span className="mini-call-dot" aria-hidden="true" />
        <span className="mini-call-summary">
          In chiamata · {titolo} ·{' '}
          <time className="mini-call-duration">{durationLabel}</time>
        </span>
        {chiamata.condivisioneSchermoLocale && (
          <MonitorUp
            size={14}
            className="mini-call-screen-icon"
            aria-label="Condivisione schermo attiva"
          />
        )}
        <ArrowUpRight
          size={14}
          className="mini-call-return-icon"
          aria-hidden="true"
        />
      </button>

      <div className="mini-call-actions">
        <Button
          type="button"
          variant="ghost"
          className={`icon-button mini-call-icon ${chiamata.audioMuto ? 'is-off' : ''}`}
          aria-pressed={chiamata.audioMuto}
          aria-label={
            chiamata.audioMuto ? 'Attiva microfono' : 'Disattiva microfono'
          }
          title={
            chiamata.audioMuto ? 'Attiva microfono' : 'Disattiva microfono'
          }
          onClick={onToggleMute}>
          {chiamata.audioMuto ? (
            <MicOff size={16} aria-hidden="true" />
          ) : (
            <Mic size={16} aria-hidden="true" />
          )}
        </Button>

        <Button
          type="button"
          variant="ghost"
          className={`icon-button mini-call-icon ${chiamata.videoLocale ? 'is-active' : ''}`}
          aria-pressed={chiamata.videoLocale}
          aria-label={
            chiamata.videoLocale ? 'Disattiva fotocamera' : 'Attiva fotocamera'
          }
          title={
            chiamata.videoLocale ? 'Disattiva fotocamera' : 'Attiva fotocamera'
          }
          onClick={onToggleVideo}>
          {chiamata.videoLocale ? (
            <Video size={16} aria-hidden="true" />
          ) : (
            <VideoOff size={16} aria-hidden="true" />
          )}
        </Button>

        <Button
          type="button"
          variant="danger"
          className="icon-button mini-call-icon mini-call-hangup"
          aria-label="Termina chiamata"
          title="Termina chiamata"
          onClick={onHangUp}>
          <PhoneOff size={16} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
};

export default MiniCallBar;

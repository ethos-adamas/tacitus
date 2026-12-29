import { useId } from 'react';
import { MonitorSmartphone, PhoneCall, PhoneForwarded } from 'lucide-react';
import { Button } from '../kit/Button';

export type SiblingCallBannerProps = {
  titoloChat?: string;
  nomeDispositivo?: string;
  numeroPartecipanti?: number;
  variant?: 'inline' | 'global';
  disabled?: boolean;
  onTransfer: () => void;
  onJoinCompanion: () => void;
};

const SiblingCallBanner = ({
  disabled = false,
  nomeDispositivo,
  numeroPartecipanti,
  onJoinCompanion,
  onTransfer,
  titoloChat,
  variant = 'inline',
}: SiblingCallBannerProps) => {
  const companionHintId = useId();
  const normalizedDevice = nomeDispositivo?.trim();
  const baseLabel = normalizedDevice
    ? `Chiamata attiva su ${normalizedDevice}`
    : 'Chiamata attiva su un altro dispositivo';

  const parts: string[] = [baseLabel];
  if (titoloChat) {
    parts.push(titoloChat);
  }
  if (numeroPartecipanti !== undefined && numeroPartecipanti > 0) {
    parts.push(
      numeroPartecipanti === 1
        ? '1 partecipante'
        : `${numeroPartecipanti} partecipanti`,
    );
  }
  const summaryLabel = parts.join(' · ');

  const ariaLabel = titoloChat ? `${baseLabel} con ${titoloChat}` : baseLabel;

  const className =
    variant === 'global'
      ? 'sibling-call-banner is-global'
      : 'sibling-call-banner';

  return (
    <div className={className} role="region" aria-label={ariaLabel}>
      <div className="sibling-call-info">
        <PhoneCall size={16} className="sibling-call-icon" aria-hidden="true" />
        <span data-private className="sibling-call-text" title={summaryLabel}>
          {summaryLabel}
        </span>
      </div>

      <div className="sibling-call-actions">
        <Button
          type="button"
          variant="primary"
          className="sibling-call-transfer-button"
          disabled={disabled}
          onClick={onTransfer}>
          <PhoneForwarded size={15} aria-hidden="true" />
          <span>Trasferisci su questo dispositivo</span>
        </Button>

        <Button
          type="button"
          variant="secondary"
          className="sibling-call-companion-button"
          disabled={disabled}
          title="Microfono e fotocamera disattivati"
          aria-describedby={companionHintId}
          onClick={onJoinCompanion}>
          <MonitorSmartphone size={15} aria-hidden="true" />
          <span>Aggiungi questo dispositivo</span>
        </Button>
        <span id={companionHintId} className="sr-only">
          Microfono e fotocamera disattivati
        </span>
      </div>
    </div>
  );
};

export default SiblingCallBanner;

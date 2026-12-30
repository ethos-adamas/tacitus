import {
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  PhoneOff,
  Video,
  VideoOff,
} from 'lucide-react';
import type { MediaDeviceOption } from '../../infrastructure/calls/webrtcAdapter';
import { Button } from '../kit/Button';
import { CallDeviceSettingsPopover } from './CallDeviceSettingsPopover';

export type CallControlsBarProps = {
  audioMuto: boolean;
  videoLocale: boolean;
  condivisioneSchermoLocale: boolean;
  supportsScreenShare: boolean;
  hasDevicesMenu: boolean;
  devicesOpen: boolean;
  devicesLoading?: boolean;
  audioInputs: readonly MediaDeviceOption[];
  videoInputs: readonly MediaDeviceOption[];
  selectedAudioDeviceId?: string;
  selectedVideoDeviceId?: string;
  onToggleMute: () => void;
  onToggleVideo: () => void;
  onToggleScreenShare?: () => void;
  onDevicesOpenChange: (open: boolean) => void;
  onSelectAudioDevice?: (deviceId: string) => void;
  onSelectVideoDevice?: (deviceId: string) => void;
  onHangUp: () => void;
};

export const CallControlsBar = ({
  audioInputs,
  audioMuto,
  condivisioneSchermoLocale,
  devicesLoading,
  devicesOpen,
  hasDevicesMenu,
  onDevicesOpenChange,
  onHangUp,
  onSelectAudioDevice,
  onSelectVideoDevice,
  onToggleMute,
  onToggleScreenShare,
  onToggleVideo,
  selectedAudioDeviceId,
  selectedVideoDeviceId,
  supportsScreenShare,
  videoInputs,
  videoLocale,
}: CallControlsBarProps) => (
  <div className="call-controls" role="toolbar" aria-label="Controlli chiamata">
    <Button
      type="button"
      variant="secondary"
      className={
        audioMuto
          ? 'icon-button call-control-button is-off'
          : 'icon-button call-control-button'
      }
      data-off={audioMuto ? 'true' : 'false'}
      aria-pressed={audioMuto}
      aria-label={audioMuto ? 'Attiva microfono' : 'Disattiva microfono'}
      title={audioMuto ? 'Attiva microfono' : 'Disattiva microfono'}
      onClick={onToggleMute}>
      {audioMuto ? (
        <MicOff size={20} aria-hidden="true" />
      ) : (
        <Mic size={20} aria-hidden="true" />
      )}
    </Button>

    <Button
      type="button"
      variant="secondary"
      className={
        videoLocale
          ? 'icon-button call-control-button is-active'
          : 'icon-button call-control-button'
      }
      data-active={videoLocale ? 'true' : 'false'}
      aria-pressed={videoLocale}
      aria-label={videoLocale ? 'Disattiva fotocamera' : 'Attiva fotocamera'}
      title={videoLocale ? 'Disattiva fotocamera' : 'Attiva fotocamera'}
      onClick={onToggleVideo}>
      {videoLocale ? (
        <Video size={20} aria-hidden="true" />
      ) : (
        <VideoOff size={20} aria-hidden="true" />
      )}
    </Button>

    {supportsScreenShare && onToggleScreenShare && (
      <Button
        type="button"
        variant="secondary"
        className={
          condivisioneSchermoLocale
            ? 'icon-button call-control-button is-active'
            : 'icon-button call-control-button'
        }
        data-active={condivisioneSchermoLocale ? 'true' : 'false'}
        aria-pressed={condivisioneSchermoLocale}
        aria-label={
          condivisioneSchermoLocale
            ? 'Interrompi condivisione schermo'
            : 'Condividi schermo'
        }
        title={
          condivisioneSchermoLocale
            ? 'Interrompi condivisione schermo'
            : 'Condividi schermo'
        }
        onClick={onToggleScreenShare}>
        {condivisioneSchermoLocale ? (
          <MonitorOff size={20} aria-hidden="true" />
        ) : (
          <MonitorUp size={20} aria-hidden="true" />
        )}
      </Button>
    )}

    {hasDevicesMenu && (
      <CallDeviceSettingsPopover
        open={devicesOpen}
        loading={devicesLoading}
        audioInputs={audioInputs}
        videoInputs={videoInputs}
        selectedAudioDeviceId={selectedAudioDeviceId}
        selectedVideoDeviceId={selectedVideoDeviceId}
        onOpenChange={onDevicesOpenChange}
        onSelectAudioDevice={onSelectAudioDevice}
        onSelectVideoDevice={onSelectVideoDevice}
      />
    )}

    <Button
      type="button"
      variant="danger"
      className="icon-button call-control-button call-hangup-button"
      aria-label="Termina chiamata"
      title="Termina chiamata"
      onClick={onHangUp}>
      <PhoneOff size={20} aria-hidden="true" />
    </Button>
  </div>
);

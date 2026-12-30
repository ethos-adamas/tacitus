import { useCallback } from 'react';
import { Check, Settings2 } from 'lucide-react';
import type { MediaDeviceOption } from '../../infrastructure/calls/webrtcAdapter';
import { Button } from '../kit/Button';
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverPortal,
  PopoverTrigger,
} from '../kit/Popover';

type DeviceOptionButtonProps = {
  device: MediaDeviceOption;
  selected: boolean;
  onSelect: (deviceId: string) => void;
};

const DeviceOptionButton = ({
  device,
  onSelect,
  selected,
}: DeviceOptionButtonProps) => {
  const handleSelect = useCallback(() => {
    onSelect(device.deviceId);
  }, [device.deviceId, onSelect]);

  return (
    <button
      type="button"
      className={`call-device-option ${selected ? 'selected' : ''}`}
      aria-pressed={selected}
      onClick={handleSelect}>
      <span className="call-device-option-label">{device.label}</span>
      {selected && <Check size={14} aria-hidden="true" />}
    </button>
  );
};

export type CallDeviceSettingsPopoverProps = {
  open: boolean;
  loading?: boolean;
  audioInputs: readonly MediaDeviceOption[];
  videoInputs: readonly MediaDeviceOption[];
  selectedAudioDeviceId?: string;
  selectedVideoDeviceId?: string;
  onOpenChange: (open: boolean) => void;
  onSelectAudioDevice?: (deviceId: string) => void;
  onSelectVideoDevice?: (deviceId: string) => void;
};

const keepFocusOnTrigger = (event: Event) => event.preventDefault();

export const CallDeviceSettingsPopover = ({
  audioInputs,
  loading = false,
  onOpenChange,
  onSelectAudioDevice,
  onSelectVideoDevice,
  open,
  selectedAudioDeviceId,
  selectedVideoDeviceId,
  videoInputs,
}: CallDeviceSettingsPopoverProps) => (
  <Popover open={open} onOpenChange={onOpenChange}>
    <PopoverTrigger asChild>
      <Button
        type="button"
        variant="secondary"
        className="icon-button call-control-button"
        aria-busy={open && loading}
        aria-label="Dispositivi audio e video"
        title="Dispositivi audio e video">
        <Settings2 size={20} aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    {/* Position the complete list from scratch instead of growing the
        loading panel at coordinates measured for a single line of text. */}
    <PopoverPortal key={loading ? 'loading' : 'devices'}>
      <PopoverContent
        className="call-device-popover"
        aria-label="Dispositivi"
        onOpenAutoFocus={loading ? keepFocusOnTrigger : undefined}
        onCloseAutoFocus={loading ? keepFocusOnTrigger : undefined}
        side="top"
        sideOffset={8}
        align="center">
        <PopoverHeader>Dispositivi</PopoverHeader>
        {audioInputs.length > 0 && onSelectAudioDevice && (
          <div className="call-device-group">
            <span className="call-device-group-label">Microfono</span>
            {audioInputs.map(device => (
              <DeviceOptionButton
                key={device.deviceId}
                device={device}
                selected={selectedAudioDeviceId === device.deviceId}
                onSelect={onSelectAudioDevice}
              />
            ))}
          </div>
        )}
        {videoInputs.length > 0 && onSelectVideoDevice && (
          <div className="call-device-group">
            <span className="call-device-group-label">Fotocamera</span>
            {videoInputs.map(device => (
              <DeviceOptionButton
                key={device.deviceId}
                device={device}
                selected={selectedVideoDeviceId === device.deviceId}
                onSelect={onSelectVideoDevice}
              />
            ))}
          </div>
        )}
        {loading && (
          <p className="call-device-empty" role="status">
            Ricerca dispositivi…
          </p>
        )}
        {!loading && audioInputs.length === 0 && videoInputs.length === 0 && (
          <p className="call-device-empty">
            Nessun dispositivo aggiuntivo rilevato.
          </p>
        )}
      </PopoverContent>
    </PopoverPortal>
  </Popover>
);

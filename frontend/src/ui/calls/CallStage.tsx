import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  PhoneOff,
  Settings2,
  ShieldCheck,
  Users,
  Video,
  VideoOff,
} from 'lucide-react';
import {
  contaPartecipantiChiamata,
  formatDurataChiamata,
  type ChiamataAttiva,
} from '../../domain/chiamate';
import type { TacitusId } from '../../domain/tacitusId';
import type {
  AvailableMediaDevices,
  MediaDeviceOption,
} from '../../infrastructure/calls/webrtcAdapter';
import { contactField } from '../contacts/contactField';
import { Button } from '../kit/Button';
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverPortal,
  PopoverTrigger,
} from '../kit/Popover';

export type CallParticipantTileData = {
  chiave: string;
  tacitusId: TacitusId;
  nome: string;
  isLocale: boolean;
  video: boolean;
  audioMuto: boolean;
  parlando: boolean;
  connesso: boolean;
  stream?: MediaStream;
};

export type CallStageProps = {
  chiamata: ChiamataAttiva;
  titolo: string;
  localTacitusId: TacitusId;
  localNome: string;
  localStream?: MediaStream;
  resolveParticipantName: (tacitusId: TacitusId) => string;
  getRemoteStream: (chiave: string) => MediaStream | undefined;
  availableDevices?: AvailableMediaDevices;
  selectedAudioDeviceId?: string;
  selectedVideoDeviceId?: string;
  onToggleMute: () => void;
  onToggleVideo: () => void;
  onHangUp: () => void;
  onToggleExpand: () => void;
  onRequestDevices?: () => void;
  onSelectAudioDevice?: (deviceId: string) => void;
  onSelectVideoDevice?: (deviceId: string) => void;
  nowMs?: number;
};

const hasActiveVideoTrack = (stream?: MediaStream): boolean => {
  if (!stream || typeof stream.getVideoTracks !== 'function') return false;
  return stream.getVideoTracks().some(track => track.readyState !== 'ended');
};

const initialOf = (name: string): string => {
  const trimmed = name.trim();
  return (trimmed[0] ?? '?').toUpperCase();
};

const playMediaElement = (element: HTMLMediaElement): void => {
  if (typeof element.play !== 'function') return;
  try {
    const result: unknown = element.play();
    if (
      typeof result === 'object' &&
      result !== null &&
      'catch' in result &&
      typeof (result as Promise<unknown>).catch === 'function'
    ) {
      void (result as Promise<unknown>).catch(() => {});
    }
  } catch {
    // Autoplay may be blocked before user gesture.
  }
};

type CallParticipantTileProps = {
  participant: CallParticipantTileData;
  isSpotlight: boolean;
  onToggleSpotlight: (chiave: string) => void;
};

const CallParticipantTile = ({
  isSpotlight,
  onToggleSpotlight,
  participant,
}: CallParticipantTileProps) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const showVideo =
    participant.video && hasActiveVideoTrack(participant.stream);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !showVideo) return;
    el.srcObject = participant.stream ?? null;
    if (participant.stream) {
      playMediaElement(el);
    }
    return () => {
      el.srcObject = null;
    };
  }, [participant.stream, showVideo]);

  const handleTileClick = useCallback(() => {
    onToggleSpotlight(participant.chiave);
  }, [onToggleSpotlight, participant.chiave]);

  const tileClasses = [
    'call-tile',
    participant.parlando ? 'speaking' : '',
    isSpotlight ? 'spotlight' : '',
    showVideo ? 'has-video' : 'audio-only',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      className={tileClasses}
      aria-pressed={isSpotlight}
      aria-label={
        isSpotlight
          ? `Riduci riquadro di ${participant.nome}`
          : `Metti in evidenza ${participant.nome}`
      }
      onClick={handleTileClick}>
      {showVideo ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={
            participant.isLocale ? 'call-video local-mirror' : 'call-video'
          }
        />
      ) : (
        <span
          className="avatar call-tile-avatar"
          data-field={contactField(participant.tacitusId)}
          aria-hidden="true">
          {initialOf(participant.nome)}
        </span>
      )}
      <span className="call-tile-pill">
        <span className="call-tile-name">{participant.nome}</span>
        {participant.audioMuto && (
          <MicOff
            size={14}
            className="call-tile-muted-icon"
            aria-label="Microfono disattivato"
          />
        )}
      </span>
    </button>
  );
};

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

const CallStage = ({
  availableDevices,
  chiamata,
  getRemoteStream,
  localNome,
  localStream,
  localTacitusId,
  nowMs,
  onHangUp,
  onRequestDevices,
  onSelectAudioDevice,
  onSelectVideoDevice,
  onToggleExpand,
  onToggleMute,
  onToggleVideo,
  resolveParticipantName,
  selectedAudioDeviceId,
  selectedVideoDeviceId,
  titolo,
}: CallStageProps) => {
  const [spotlightKey, setSpotlightKey] = useState<string | undefined>(
    undefined,
  );
  const [devicesOpen, setDevicesOpen] = useState(false);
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

  const participants = useMemo<CallParticipantTileData[]>(() => {
    const list: CallParticipantTileData[] = [
      {
        chiave: 'local',
        tacitusId: localTacitusId,
        nome: `${localNome} (Tu)`,
        isLocale: true,
        video: chiamata.videoLocale,
        audioMuto: chiamata.audioMuto,
        parlando: chiamata.parlandoLocale,
        connesso: true,
        stream: localStream,
      },
    ];
    for (const remote of Object.values(chiamata.partecipanti)) {
      list.push({
        chiave: remote.chiave,
        tacitusId: remote.tacitusId,
        nome: resolveParticipantName(remote.tacitusId),
        isLocale: false,
        video: remote.video,
        audioMuto: remote.audioMuto,
        parlando: remote.parlando,
        connesso: remote.connesso,
        stream: getRemoteStream(remote.chiave),
      });
    }
    return list;
  }, [
    chiamata.audioMuto,
    chiamata.parlandoLocale,
    chiamata.partecipanti,
    chiamata.videoLocale,
    getRemoteStream,
    localNome,
    localStream,
    localTacitusId,
    resolveParticipantName,
  ]);

  const activeSpotlight =
    spotlightKey && participants.some(p => p.chiave === spotlightKey)
      ? spotlightKey
      : undefined;

  const handleToggleSpotlight = useCallback((chiave: string) => {
    setSpotlightKey(current => (current === chiave ? undefined : chiave));
  }, []);

  const handleDevicesOpenChange = useCallback(
    (open: boolean) => {
      setDevicesOpen(open);
      if (open) {
        onRequestDevices?.();
      }
    },
    [onRequestDevices],
  );

  const handleSelectAudio = useCallback(
    (deviceId: string) => {
      onSelectAudioDevice?.(deviceId);
      setDevicesOpen(false);
    },
    [onSelectAudioDevice],
  );

  const handleSelectVideo = useCallback(
    (deviceId: string) => {
      onSelectVideoDevice?.(deviceId);
      setDevicesOpen(false);
    },
    [onSelectVideoDevice],
  );

  const participantCount = contaPartecipantiChiamata(chiamata);
  const elapsedMs =
    chiamata.stato === 'attiva' && chiamata.connessaIl !== undefined
      ? Math.max(0, (nowMs ?? tickNow) - chiamata.connessaIl)
      : 0;
  const statusLabel =
    chiamata.stato === 'in-uscita'
      ? 'Chiamata in corso…'
      : chiamata.stato === 'connessione'
        ? 'Connessione…'
        : formatDurataChiamata(elapsedMs);

  const e2eeTooltip =
    chiamata.modalitaE2ee === 'sframe-dtls'
      ? 'Crittografia end-to-end attiva: SFrame AES-128-GCM + DTLS verificato'
      : 'Crittografia end-to-end attiva: DTLS con impronta verificata';

  const audioInputs = availableDevices?.audioInputs ?? [];
  const videoInputs = availableDevices?.videoInputs ?? [];
  const hasDevicesMenu =
    (onSelectAudioDevice !== undefined || onSelectVideoDevice !== undefined) &&
    (audioInputs.length > 0 ||
      videoInputs.length > 0 ||
      onRequestDevices !== undefined);

  const stageMarkup = (
    <section
      className={`call-stage ${chiamata.vistaEspansaMobile ? 'expanded' : ''}`}
      aria-label={`Chiamata con ${titolo}`}>
      <header className="call-stage-header">
        <div className="call-stage-status">
          <span className="call-e2ee-badge" title={e2eeTooltip}>
            <ShieldCheck size={15} aria-hidden="true" />
            <span>Crittografata E2E</span>
          </span>
          <time className="call-stage-duration" aria-live="off">
            {statusLabel}
          </time>
          <span
            className="call-stage-count"
            aria-label={`${participantCount} partecipanti`}>
            <Users size={14} aria-hidden="true" />
            <span>{participantCount}</span>
          </span>
        </div>

        <Button
          type="button"
          variant="ghost"
          className="icon-button call-expand-button"
          aria-label={
            chiamata.vistaEspansaMobile
              ? 'Riduci schermata chiamata'
              : 'Espandi schermata chiamata'
          }
          title={chiamata.vistaEspansaMobile ? 'Riduci' : 'Espandi'}
          onClick={onToggleExpand}>
          {chiamata.vistaEspansaMobile ? (
            <Minimize2 size={18} aria-hidden="true" />
          ) : (
            <Maximize2 size={18} aria-hidden="true" />
          )}
        </Button>
      </header>

      <div className="call-grid-scroll">
        <div
          className={`call-grid ${activeSpotlight ? 'has-spotlight' : ''}`}
          data-count={Math.min(participants.length, 8)}>
          {participants.map(participant => (
            <CallParticipantTile
              key={participant.chiave}
              participant={participant}
              isSpotlight={activeSpotlight === participant.chiave}
              onToggleSpotlight={handleToggleSpotlight}
            />
          ))}
        </div>
      </div>

      <div
        className="call-controls"
        role="toolbar"
        aria-label="Controlli chiamata">
        <Button
          type="button"
          variant="secondary"
          className={`icon-button call-control-button ${chiamata.audioMuto ? 'is-off' : ''}`}
          aria-pressed={chiamata.audioMuto}
          aria-label={
            chiamata.audioMuto ? 'Attiva microfono' : 'Disattiva microfono'
          }
          title={
            chiamata.audioMuto ? 'Attiva microfono' : 'Disattiva microfono'
          }
          onClick={onToggleMute}>
          {chiamata.audioMuto ? (
            <MicOff size={20} aria-hidden="true" />
          ) : (
            <Mic size={20} aria-hidden="true" />
          )}
        </Button>

        <Button
          type="button"
          variant="secondary"
          className={`icon-button call-control-button ${chiamata.videoLocale ? 'is-active' : ''}`}
          aria-pressed={chiamata.videoLocale}
          aria-label={
            chiamata.videoLocale ? 'Disattiva fotocamera' : 'Attiva fotocamera'
          }
          title={
            chiamata.videoLocale ? 'Disattiva fotocamera' : 'Attiva fotocamera'
          }
          onClick={onToggleVideo}>
          {chiamata.videoLocale ? (
            <Video size={20} aria-hidden="true" />
          ) : (
            <VideoOff size={20} aria-hidden="true" />
          )}
        </Button>

        {hasDevicesMenu && (
          <Popover open={devicesOpen} onOpenChange={handleDevicesOpenChange}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="secondary"
                className="icon-button call-control-button"
                aria-label="Dispositivi audio e video"
                title="Dispositivi audio e video">
                <Settings2 size={20} aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverPortal>
              <PopoverContent
                className="call-device-popover"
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
                        onSelect={handleSelectAudio}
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
                        onSelect={handleSelectVideo}
                      />
                    ))}
                  </div>
                )}
                {audioInputs.length === 0 && videoInputs.length === 0 && (
                  <p className="call-device-empty">
                    Nessun dispositivo aggiuntivo rilevato.
                  </p>
                )}
              </PopoverContent>
            </PopoverPortal>
          </Popover>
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
    </section>
  );

  return chiamata.vistaEspansaMobile
    ? createPortal(stageMarkup, document.body)
    : stageMarkup;
};

export default CallStage;

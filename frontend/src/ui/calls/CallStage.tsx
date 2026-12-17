import {
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, Users } from 'lucide-react';
import {
  clampVolumePartecipante,
  contaPartecipantiChiamata,
  DEFAULT_VOLUME_PARTECIPANTE,
  formatDurataChiamata,
  raggruppaPartecipantiPerIdentita,
  type ChiamataAttiva,
} from '../../domain/chiamate';
import type { TacitusId } from '../../domain/tacitusId';
import type { AvailableMediaDevices } from '../../infrastructure/calls/webrtcAdapter';
import { Button } from '../kit/Button';
import { CallControlsBar } from './CallControlsBar';
import {
  CallParticipantTile,
  type CallParticipantTileData,
} from './CallParticipantTile';
import { pickLiveVideoTrack } from './callVideoTracks';
import { useCallStageResizer } from './useCallStageResizer';

export type { CallParticipantTileData };

const MOBILE_MAX_WIDTH_PX = 720;

const readIsMobileViewport = (): boolean =>
  typeof window !== 'undefined' && window.innerWidth <= MOBILE_MAX_WIDTH_PX;

export type CallStageProps = {
  chiamata: ChiamataAttiva;
  titolo: string;
  localTacitusId: TacitusId;
  localNome: string;
  localStream?: MediaStream;
  streamsVersion?: number;
  resolveParticipantName: (tacitusId: TacitusId) => string;
  getRemoteStream: (chiave: string) => MediaStream | undefined;
  availableDevices?: AvailableMediaDevices;
  selectedAudioDeviceId?: string;
  selectedVideoDeviceId?: string;
  supportsScreenShare?: boolean;
  volumiPartecipanti?: Readonly<Record<string, number>>;
  onToggleMute: () => void;
  onToggleVideo: () => void;
  onToggleScreenShare?: () => void;
  onHangUp: () => void;
  onToggleExpand: () => void;
  onRequestDevices?: () => void;
  onSelectAudioDevice?: (deviceId: string) => void;
  onSelectVideoDevice?: (deviceId: string) => void;
  onChangeParticipantVolume?: (chiave: string, volume: number) => void;
  nowMs?: number;
};

const CallStage = ({
  availableDevices,
  chiamata,
  getRemoteStream,
  localNome,
  localStream,
  localTacitusId,
  nowMs,
  onChangeParticipantVolume,
  onHangUp,
  onRequestDevices,
  onSelectAudioDevice,
  onSelectVideoDevice,
  onToggleExpand,
  onToggleMute,
  onToggleScreenShare,
  onToggleVideo,
  resolveParticipantName,
  selectedAudioDeviceId,
  selectedVideoDeviceId,
  streamsVersion = 0,
  supportsScreenShare = false,
  titolo,
  volumiPartecipanti,
}: CallStageProps) => {
  const stageRef = useRef<HTMLElement | null>(null);
  const [spotlightKey, setSpotlightKey] = useState<string | undefined>(
    undefined,
  );
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [openVolumeKey, setOpenVolumeKey] = useState<string | undefined>(
    undefined,
  );
  const [tickNow, setTickNow] = useState<number>(() => Date.now());
  const [isMobile, setIsMobile] = useState<boolean>(readIsMobileViewport);
  const prevRemoteScreenShareRef = useRef<Map<string, boolean> | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleViewportResize = () => {
      const next = readIsMobileViewport();
      setIsMobile(current => (current === next ? current : next));
    };
    window.addEventListener('resize', handleViewportResize);
    return () => {
      window.removeEventListener('resize', handleViewportResize);
    };
  }, []);

  const resizer = useCallStageResizer({
    stageRef,
    enabled: !chiamata.vistaEspansaMobile,
    isMobile,
  });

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

  const { ownSiblings, remoteGroups } = useMemo(() => {
    const entries = Object.values(chiamata.partecipanti);
    const own: typeof entries = [];
    const remote: typeof entries = [];
    for (const entry of entries) {
      if (entry.tacitusId === localTacitusId) {
        own.push(entry);
      } else {
        remote.push(entry);
      }
    }
    return {
      ownSiblings: own,
      remoteGroups: raggruppaPartecipantiPerIdentita(remote),
    };
  }, [chiamata.partecipanti, localTacitusId]);

  useEffect(() => {
    const next = new Map<string, boolean>();
    for (const group of remoteGroups) {
      next.set(group.tacitusId, group.haCondivisioneSchermo);
    }
    if (prevRemoteScreenShareRef.current === null) {
      prevRemoteScreenShareRef.current = next;
      return;
    }
    let newlySharingKey: string | undefined;
    for (const [chiave, isSharing] of next.entries()) {
      if (isSharing && prevRemoteScreenShareRef.current.get(chiave) !== true) {
        newlySharingKey = chiave;
      }
    }
    prevRemoteScreenShareRef.current = next;
    if (newlySharingKey !== undefined) {
      setSpotlightKey(newlySharingKey);
    }
  }, [remoteGroups]);

  const participants = useMemo<CallParticipantTileData[]>(() => {
    const localHasOwnVideo =
      chiamata.videoLocale || Boolean(chiamata.condivisioneSchermoLocale);
    let selfVideo = chiamata.videoLocale;
    let selfScreenShare = Boolean(chiamata.condivisioneSchermoLocale);
    let selfStream = localStream;
    let selfIsLocalPreview = true;
    let selfMirrorVideo = !selfScreenShare;

    if (!localHasOwnVideo && ownSiblings.length > 0) {
      const ownGroup = raggruppaPartecipantiPerIdentita(ownSiblings)[0];
      const orderedSiblings = ownGroup
        ? [
            ownGroup.principale,
            ...ownGroup.dispositivi.filter(
              item => item !== ownGroup.principale,
            ),
          ]
        : ownSiblings;
      const siblingWithVideo = orderedSiblings.find(sibling => {
        if (!sibling.video && !sibling.condivisioneSchermo) return false;
        const siblingStream = getRemoteStream(sibling.chiave);
        return pickLiveVideoTrack(siblingStream) !== undefined;
      });
      if (siblingWithVideo) {
        selfVideo = siblingWithVideo.video;
        selfScreenShare = Boolean(siblingWithVideo.condivisioneSchermo);
        selfStream = getRemoteStream(siblingWithVideo.chiave);
        selfIsLocalPreview = false;
        selfMirrorVideo = false;
      }
    }

    const list: CallParticipantTileData[] = [
      {
        chiave: 'local',
        tacitusId: localTacitusId,
        nome: `${localNome} (Tu)`,
        isLocale: true,
        isLocalPreview: selfIsLocalPreview,
        mirrorVideo: selfMirrorVideo,
        video: selfVideo,
        condivisioneSchermo: selfScreenShare,
        audioMuto:
          chiamata.audioMuto && ownSiblings.every(sibling => sibling.audioMuto),
        parlando:
          chiamata.parlandoLocale ||
          ownSiblings.some(sibling => sibling.parlando),
        connesso: true,
        stream: selfStream,
        streamVersion: streamsVersion,
      },
    ];

    for (const group of remoteGroups) {
      const orderedDevices = [
        group.principale,
        ...group.dispositivi.filter(device => device !== group.principale),
      ];
      let selectedStream = getRemoteStream(group.principale.chiave);
      if (
        (group.haVideo || group.haCondivisioneSchermo) &&
        pickLiveVideoTrack(selectedStream) === undefined
      ) {
        const deviceWithVideo = orderedDevices.find(device => {
          if (!device.video && !device.condivisioneSchermo) return false;
          return (
            pickLiveVideoTrack(getRemoteStream(device.chiave)) !== undefined
          );
        });
        if (deviceWithVideo) {
          selectedStream = getRemoteStream(deviceWithVideo.chiave);
        }
      }

      list.push({
        chiave: group.tacitusId,
        tacitusId: group.tacitusId,
        nome: resolveParticipantName(group.tacitusId),
        isLocale: false,
        isLocalPreview: false,
        mirrorVideo: false,
        video: group.haVideo,
        condivisioneSchermo: group.haCondivisioneSchermo,
        audioMuto: group.audioMuto,
        parlando: group.parlando,
        connesso: group.connesso,
        stream: selectedStream,
        streamVersion: streamsVersion,
        fallbackVolumeKeys: group.dispositivi.map(device => device.chiave),
      });
    }
    return list;
  }, [
    chiamata.audioMuto,
    chiamata.condivisioneSchermoLocale,
    chiamata.parlandoLocale,
    chiamata.videoLocale,
    getRemoteStream,
    localNome,
    localStream,
    localTacitusId,
    ownSiblings,
    remoteGroups,
    resolveParticipantName,
    streamsVersion,
  ]);

  const activeSpotlight =
    spotlightKey && participants.some(p => p.chiave === spotlightKey)
      ? spotlightKey
      : undefined;

  const activeOpenVolumeKey =
    openVolumeKey &&
    participants.some(p => !p.isLocale && p.chiave === openVolumeKey)
      ? openVolumeKey
      : undefined;

  useEffect(() => {
    if (!chiamata.vistaEspansaMobile) return;
    const handleEscapeKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented) return;
      if (devicesOpen || activeOpenVolumeKey !== undefined) return;
      event.preventDefault();
      onToggleExpand();
    };
    window.addEventListener('keydown', handleEscapeKey);
    return () => {
      window.removeEventListener('keydown', handleEscapeKey);
    };
  }, [
    activeOpenVolumeKey,
    chiamata.vistaEspansaMobile,
    devicesOpen,
    onToggleExpand,
  ]);

  const handleToggleSpotlight = useCallback((chiave: string) => {
    setSpotlightKey(current => (current === chiave ? undefined : chiave));
  }, []);

  const handleVolumePopoverOpenChange = useCallback(
    (chiave: string, open: boolean) => {
      setOpenVolumeKey(current => {
        if (open) return chiave;
        return current === chiave ? undefined : current;
      });
    },
    [],
  );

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

  const participantCount = contaPartecipantiChiamata(chiamata, localTacitusId);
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

  const audioInputs = availableDevices?.audioInputs ?? [];
  const videoInputs = availableDevices?.videoInputs ?? [];
  const hasDevicesMenu =
    (onSelectAudioDevice !== undefined || onSelectVideoDevice !== undefined) &&
    (audioInputs.length > 0 ||
      videoInputs.length > 0 ||
      onRequestDevices !== undefined);

  const spotlightParticipant = activeSpotlight
    ? participants.find(p => p.chiave === activeSpotlight)
    : undefined;
  const stripParticipants = spotlightParticipant
    ? participants.filter(p => p.chiave !== spotlightParticipant.chiave)
    : [];

  const stageStyle = !chiamata.vistaEspansaMobile
    ? ({ '--call-grid-height': `${resizer.height}px` } as CSSProperties)
    : undefined;

  const stageClasses = [
    'call-stage',
    chiamata.vistaEspansaMobile ? 'expanded' : '',
    resizer.resizing ? 'resizing' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const renderTile = (
    participant: CallParticipantTileData,
    isSpotlight: boolean,
  ) => {
    const resolvedVolume =
      volumiPartecipanti?.[participant.chiave] ??
      participant.fallbackVolumeKeys
        ?.map(key => volumiPartecipanti?.[key])
        .find(value => value !== undefined) ??
      DEFAULT_VOLUME_PARTECIPANTE;
    return (
      <CallParticipantTile
        key={participant.chiave}
        participant={participant}
        isSpotlight={isSpotlight}
        volume={clampVolumePartecipante(resolvedVolume)}
        volumePopoverOpen={activeOpenVolumeKey === participant.chiave}
        onToggleSpotlight={handleToggleSpotlight}
        onVolumePopoverOpenChange={handleVolumePopoverOpenChange}
        onChangeVolume={onChangeParticipantVolume}
      />
    );
  };

  const stageMarkup = (
    <section
      ref={stageRef}
      className={stageClasses}
      style={stageStyle}
      aria-label={`Chiamata con ${titolo}`}>
      <header className="call-stage-header">
        <div className="call-stage-status">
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

      <div
        className={`call-grid-scroll ${spotlightParticipant ? 'is-spotlight' : ''}`.trim()}>
        {spotlightParticipant ? (
          <div className="call-spotlight-layout">
            <div className="call-spotlight-main">
              {renderTile(spotlightParticipant, true)}
            </div>
            {stripParticipants.length > 0 && (
              <div
                className="call-spotlight-strip"
                aria-label="Altri partecipanti">
                {stripParticipants.map(participant =>
                  renderTile(participant, false),
                )}
              </div>
            )}
          </div>
        ) : (
          <div
            className="call-grid"
            data-count={Math.min(participants.length, 8)}>
            {participants.map(participant => renderTile(participant, false))}
          </div>
        )}
      </div>

      <CallControlsBar
        audioMuto={chiamata.audioMuto}
        videoLocale={chiamata.videoLocale}
        condivisioneSchermoLocale={Boolean(chiamata.condivisioneSchermoLocale)}
        supportsScreenShare={supportsScreenShare}
        hasDevicesMenu={hasDevicesMenu}
        devicesOpen={devicesOpen}
        audioInputs={audioInputs}
        videoInputs={videoInputs}
        selectedAudioDeviceId={selectedAudioDeviceId}
        selectedVideoDeviceId={selectedVideoDeviceId}
        onToggleMute={onToggleMute}
        onToggleVideo={onToggleVideo}
        onToggleScreenShare={onToggleScreenShare}
        onDevicesOpenChange={handleDevicesOpenChange}
        onSelectAudioDevice={
          onSelectAudioDevice ? handleSelectAudio : undefined
        }
        onSelectVideoDevice={
          onSelectVideoDevice ? handleSelectVideo : undefined
        }
        onHangUp={onHangUp}
      />

      {!chiamata.vistaEspansaMobile && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-label="Ridimensiona finestra video"
          aria-valuemin={resizer.minHeight}
          aria-valuemax={resizer.maxHeight}
          aria-valuenow={resizer.height}
          data-dragging={resizer.resizing ? 'true' : undefined}
          className="call-stage-resizer"
          onPointerDown={resizer.handlers.onPointerDown}
          onPointerMove={resizer.handlers.onPointerMove}
          onPointerUp={resizer.handlers.onPointerUp}
          onPointerCancel={resizer.handlers.onPointerCancel}
          onKeyDown={resizer.handlers.onKeyDown}
          onDoubleClick={resizer.handlers.onDoubleClick}
          onTouchStart={resizer.handlers.onTouchStart}
        />
      )}
    </section>
  );

  return chiamata.vistaEspansaMobile
    ? createPortal(stageMarkup, document.body)
    : stageMarkup;
};

export default CallStage;

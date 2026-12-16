import {
  type ChangeEvent,
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorOff,
  MonitorUp,
  PhoneOff,
  Settings2,
  Users,
  Video,
  VideoOff,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  clampVolumePartecipante,
  contaPartecipantiChiamata,
  DEFAULT_VOLUME_PARTECIPANTE,
  formatDurataChiamata,
  MAX_VOLUME_PARTECIPANTE,
  MIN_VOLUME_PARTECIPANTE,
  raggruppaPartecipantiPerIdentita,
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
import { useCallStageResizer } from './useCallStageResizer';

const MOBILE_MAX_WIDTH_PX = 720;

const readIsMobileViewport = (): boolean =>
  typeof window !== 'undefined' && window.innerWidth <= MOBILE_MAX_WIDTH_PX;

export type CallParticipantTileData = {
  chiave: string;
  tacitusId: TacitusId;
  nome: string;
  isLocale: boolean;
  isLocalPreview?: boolean;
  mirrorVideo?: boolean;
  video: boolean;
  condivisioneSchermo: boolean;
  audioMuto: boolean;
  parlando: boolean;
  connesso: boolean;
  stream?: MediaStream;
  streamVersion: number;
  fallbackVolumeKeys?: readonly string[];
};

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

const pickLiveVideoTrack = (
  stream?: MediaStream,
): MediaStreamTrack | undefined => {
  if (!stream || typeof stream.getVideoTracks !== 'function') {
    return undefined;
  }
  const liveTracks = stream
    .getVideoTracks()
    .filter(track => track.readyState !== 'ended');
  if (liveTracks.length === 0) return undefined;
  for (let i = liveTracks.length - 1; i >= 0; i -= 1) {
    if (!liveTracks[i].muted && liveTracks[i].enabled !== false) {
      return liveTracks[i];
    }
  }
  for (let i = liveTracks.length - 1; i >= 0; i -= 1) {
    if (!liveTracks[i].muted) {
      return liveTracks[i];
    }
  }
  return liveTracks[liveTracks.length - 1];
};

const createVideoOnlyStream = (
  track: MediaStreamTrack,
  fallbackStream: MediaStream,
): MediaStream => {
  if (typeof MediaStream === 'function') {
    try {
      return new MediaStream([track]);
    } catch {
      return fallbackStream;
    }
  }
  return fallbackStream;
};

type VideoElementWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

const checkHasLiveFrame = (
  element: HTMLVideoElement,
  track: MediaStreamTrack | undefined,
  isLocalPreview: boolean,
): boolean => {
  if (!track || track.readyState === 'ended') return false;
  if (isLocalPreview) {
    return (
      track.readyState === 'live' &&
      ((element.videoWidth > 0 && element.videoHeight > 0) ||
        element.readyState >= 2)
    );
  }
  return !track.muted && element.videoWidth > 0 && element.videoHeight > 0;
};

const initialOf = (name: string): string => {
  const trimmed = name.trim();
  return (trimmed[0] ?? '?').toUpperCase();
};

const playMediaElement = (
  element: HTMLMediaElement,
  onPlayed?: () => void,
): void => {
  if (typeof element.play !== 'function') return;
  try {
    const result: unknown = element.play();
    if (
      typeof result === 'object' &&
      result !== null &&
      'then' in result &&
      typeof (result as Promise<unknown>).then === 'function'
    ) {
      void (result as Promise<unknown>).then(
        () => {
          onPlayed?.();
        },
        () => {},
      );
    } else {
      onPlayed?.();
    }
  } catch {
    // Autoplay may be blocked before user gesture.
  }
};

type CallParticipantTileProps = {
  participant: CallParticipantTileData;
  isSpotlight: boolean;
  volume: number;
  volumePopoverOpen: boolean;
  onToggleSpotlight: (chiave: string) => void;
  onVolumePopoverOpenChange: (chiave: string, open: boolean) => void;
  onChangeVolume?: (chiave: string, volume: number) => void;
};

const CallParticipantTile = ({
  isSpotlight,
  onChangeVolume,
  onToggleSpotlight,
  onVolumePopoverOpenChange,
  participant,
  volume,
  volumePopoverOpen,
}: CallParticipantTileProps) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastNonZeroVolumeRef = useRef<number>(
    volume > 0 ? volume : DEFAULT_VOLUME_PARTECIPANTE,
  );
  const [trackRevision, setTrackRevision] = useState(0);
  const [hasLiveFrame, setHasLiveFrame] = useState(false);

  useEffect(() => {
    if (volume > 0) {
      lastNonZeroVolumeRef.current = volume;
    }
  }, [volume]);

  useEffect(() => {
    const stream = participant.stream;
    if (!stream || typeof stream.addEventListener !== 'function') return;
    const handleTracksChanged = () => {
      setTrackRevision(rev => rev + 1);
    };
    stream.addEventListener('addtrack', handleTracksChanged);
    stream.addEventListener('removetrack', handleTracksChanged);
    return () => {
      stream.removeEventListener('addtrack', handleTracksChanged);
      stream.removeEventListener('removetrack', handleTracksChanged);
    };
  }, [participant.stream]);

  const activeVideoTrack = useMemo(
    () => pickLiveVideoTrack(participant.stream),
    // Re-evaluate live video track when stream tracks mutate or streamsVersion bumps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [participant.stream, participant.streamVersion, trackRevision],
  );
  const activeVideoTrackId = activeVideoTrack?.id ?? '';
  const showVideo =
    (participant.video || participant.condivisioneSchermo) &&
    activeVideoTrack !== undefined;
  const isLocalPreview = participant.isLocalPreview ?? participant.isLocale;
  const shouldMirror =
    participant.mirrorVideo ??
    (participant.isLocale && !participant.condivisioneSchermo);

  useEffect(() => {
    const el = videoRef.current;
    const stream = participant.stream;
    if (!el || !showVideo || !activeVideoTrack || !stream) {
      setHasLiveFrame(false);
      if (el) {
        el.srcObject = null;
      }
      return;
    }

    let active = true;
    const videoEl = el as VideoElementWithFrameCallback;
    let videoFrameCallbackId: number | undefined;

    const syncFrameState = () => {
      if (!active) return;
      setHasLiveFrame(checkHasLiveFrame(el, activeVideoTrack, isLocalPreview));
    };
    const handlePlayable = () => {
      if (!active) return;
      playMediaElement(el, syncFrameState);
      syncFrameState();
    };
    const handleFrameUnavailable = () => {
      if (!active) return;
      setHasLiveFrame(false);
    };
    const handleTrackMute = () => {
      if (!active) return;
      if (isLocalPreview) {
        syncFrameState();
      } else {
        setHasLiveFrame(false);
      }
      setTrackRevision(rev => rev + 1);
    };
    const handleTrackUnmute = () => {
      if (!active) return;
      playMediaElement(el, syncFrameState);
      syncFrameState();
      setTrackRevision(rev => rev + 1);
    };
    const handleTrackEnded = () => {
      if (!active) return;
      setHasLiveFrame(false);
      setTrackRevision(rev => rev + 1);
    };

    el.addEventListener('loadedmetadata', handlePlayable);
    el.addEventListener('canplay', handlePlayable);
    el.addEventListener('loadeddata', syncFrameState);
    el.addEventListener('playing', syncFrameState);
    el.addEventListener('resize', syncFrameState);
    el.addEventListener('timeupdate', syncFrameState);
    el.addEventListener('emptied', handleFrameUnavailable);

    const canListenTrack =
      typeof activeVideoTrack.addEventListener === 'function';
    if (canListenTrack) {
      activeVideoTrack.addEventListener('mute', handleTrackMute);
      activeVideoTrack.addEventListener('unmute', handleTrackUnmute);
      activeVideoTrack.addEventListener('ended', handleTrackEnded);
    }

    if (typeof videoEl.requestVideoFrameCallback === 'function') {
      videoFrameCallbackId = videoEl.requestVideoFrameCallback(() => {
        videoFrameCallbackId = undefined;
        syncFrameState();
      });
    }

    const boundStream = createVideoOnlyStream(activeVideoTrack, stream);
    el.muted = true;
    el.srcObject = boundStream;
    syncFrameState();
    playMediaElement(el, syncFrameState);

    return () => {
      active = false;
      if (
        videoFrameCallbackId !== undefined &&
        typeof videoEl.cancelVideoFrameCallback === 'function'
      ) {
        videoEl.cancelVideoFrameCallback(videoFrameCallbackId);
      }
      el.removeEventListener('loadedmetadata', handlePlayable);
      el.removeEventListener('canplay', handlePlayable);
      el.removeEventListener('loadeddata', syncFrameState);
      el.removeEventListener('playing', syncFrameState);
      el.removeEventListener('resize', syncFrameState);
      el.removeEventListener('timeupdate', syncFrameState);
      el.removeEventListener('emptied', handleFrameUnavailable);
      if (canListenTrack) {
        activeVideoTrack.removeEventListener('mute', handleTrackMute);
        activeVideoTrack.removeEventListener('unmute', handleTrackUnmute);
        activeVideoTrack.removeEventListener('ended', handleTrackEnded);
      }
      el.srcObject = null;
      setHasLiveFrame(false);
    };
  }, [
    activeVideoTrack,
    activeVideoTrackId,
    isLocalPreview,
    participant.stream,
    showVideo,
  ]);

  const handleTileClick = useCallback(() => {
    onToggleSpotlight(participant.chiave);
  }, [onToggleSpotlight, participant.chiave]);

  const handleVolumeOpenChange = useCallback(
    (open: boolean) => {
      onVolumePopoverOpenChange(participant.chiave, open);
    },
    [onVolumePopoverOpenChange, participant.chiave],
  );

  const handleVolumeSliderChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const parsed = Number(event.target.value);
      onChangeVolume?.(participant.chiave, clampVolumePartecipante(parsed));
    },
    [onChangeVolume, participant.chiave],
  );

  const handleToggleParticipantMute = useCallback(() => {
    if (volume === 0) {
      const restore =
        lastNonZeroVolumeRef.current > 0
          ? lastNonZeroVolumeRef.current
          : DEFAULT_VOLUME_PARTECIPANTE;
      onChangeVolume?.(participant.chiave, restore);
      return;
    }
    lastNonZeroVolumeRef.current = volume;
    onChangeVolume?.(participant.chiave, MIN_VOLUME_PARTECIPANTE);
  }, [onChangeVolume, participant.chiave, volume]);

  const handleResetParticipantVolume = useCallback(() => {
    onChangeVolume?.(participant.chiave, DEFAULT_VOLUME_PARTECIPANTE);
  }, [onChangeVolume, participant.chiave]);

  const effectiveHasLiveFrame = showVideo && hasLiveFrame;

  const tileClasses = [
    'call-tile',
    participant.parlando ? 'speaking' : '',
    isSpotlight ? 'spotlight' : '',
    showVideo ? 'has-video' : 'audio-only',
    participant.condivisioneSchermo ? 'is-screen-share' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const videoClasses = [
    'call-video',
    shouldMirror ? 'local-mirror' : '',
    participant.condivisioneSchermo ? 'screen-share' : '',
    !effectiveHasLiveFrame ? 'is-loading' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const volumeTriggerClasses = [
    'call-tile-volume-trigger',
    volume === 0 ? 'is-muted' : '',
    volume > DEFAULT_VOLUME_PARTECIPANTE ? 'is-boosted' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={tileClasses}>
      <button
        type="button"
        className="call-tile-trigger"
        aria-pressed={isSpotlight}
        aria-label={
          isSpotlight
            ? `Riduci riquadro di ${participant.nome}`
            : `Metti in evidenza ${participant.nome}`
        }
        onClick={handleTileClick}
      />

      <span
        className="avatar call-tile-avatar call-tile-avatar-fallback"
        data-field={contactField(participant.tacitusId)}
        aria-hidden="true">
        {initialOf(participant.nome)}
      </span>

      {showVideo && (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={videoClasses}
        />
      )}

      {!participant.isLocale && onChangeVolume !== undefined && (
        <div className="call-tile-volume-wrap">
          <Popover
            open={volumePopoverOpen}
            onOpenChange={handleVolumeOpenChange}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={volumeTriggerClasses}
                aria-label={`Regola volume di ${participant.nome} (${volume}%)`}
                title={`Volume di ${participant.nome}: ${volume}%`}>
                {volume === 0 ? (
                  <VolumeX size={15} aria-hidden="true" />
                ) : volume < DEFAULT_VOLUME_PARTECIPANTE ? (
                  <Volume1 size={15} aria-hidden="true" />
                ) : (
                  <Volume2 size={15} aria-hidden="true" />
                )}
                {volume !== DEFAULT_VOLUME_PARTECIPANTE && (
                  <span className="call-tile-volume-badge">{volume}%</span>
                )}
              </button>
            </PopoverTrigger>
            <PopoverPortal>
              <PopoverContent
                className="call-volume-popover"
                side="bottom"
                sideOffset={6}
                align="end">
                <div className="call-volume-header">
                  <span className="call-volume-name">{participant.nome}</span>
                  <output className="call-volume-value">{volume}%</output>
                </div>
                <input
                  type="range"
                  min={MIN_VOLUME_PARTECIPANTE}
                  max={MAX_VOLUME_PARTECIPANTE}
                  step={5}
                  value={volume}
                  aria-label={`Volume di ${participant.nome}`}
                  className="call-volume-slider"
                  onChange={handleVolumeSliderChange}
                />
                <div className="call-volume-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    className="call-volume-action"
                    onClick={handleToggleParticipantMute}>
                    {volume === 0 ? 'Riattiva audio' : 'Silenzia'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="call-volume-action"
                    disabled={volume === DEFAULT_VOLUME_PARTECIPANTE}
                    onClick={handleResetParticipantVolume}>
                    Ripristina 100%
                  </Button>
                </div>
              </PopoverContent>
            </PopoverPortal>
          </Popover>
        </div>
      )}

      <span className="call-tile-pill">
        {participant.condivisioneSchermo && (
          <MonitorUp
            size={12}
            className="call-tile-screen-icon"
            aria-hidden="true"
          />
        )}
        <span className="call-tile-name">{participant.nome}</span>
        {!participant.isLocale && !participant.connesso && (
          <span className="call-tile-connecting">Connessione…</span>
        )}
        {participant.audioMuto && (
          <MicOff
            size={14}
            className="call-tile-muted-icon"
            aria-label="Microfono disattivato"
          />
        )}
      </span>
    </div>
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

        {supportsScreenShare && onToggleScreenShare && (
          <Button
            type="button"
            variant="secondary"
            className={`icon-button call-control-button ${chiamata.condivisioneSchermoLocale ? 'is-active' : ''}`}
            aria-pressed={Boolean(chiamata.condivisioneSchermoLocale)}
            aria-label={
              chiamata.condivisioneSchermoLocale
                ? 'Interrompi condivisione schermo'
                : 'Condividi schermo'
            }
            title={
              chiamata.condivisioneSchermoLocale
                ? 'Interrompi condivisione schermo'
                : 'Condividi schermo'
            }
            onClick={onToggleScreenShare}>
            {chiamata.condivisioneSchermoLocale ? (
              <MonitorOff size={20} aria-hidden="true" />
            ) : (
              <MonitorUp size={20} aria-hidden="true" />
            )}
          </Button>
        )}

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

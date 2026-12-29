import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  MicOff,
  MonitorUp,
  MoreVertical,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  clampVolumePartecipante,
  DEFAULT_VOLUME_PARTECIPANTE,
  MAX_VOLUME_PARTECIPANTE,
  MIN_VOLUME_PARTECIPANTE,
  type AdattamentoVideoChiamata,
} from '../../domain/chiamate';
import type { TacitusId } from '../../domain/tacitusId';
import { contactField } from '../contacts/contactField';
import { AvatarInitial, type AvatarComponent } from '../identity/AvatarInitial';
import { Button } from '../kit/Button';
import {
  Popover,
  PopoverContent,
  PopoverPortal,
  PopoverTrigger,
} from '../kit/Popover';
import { pickLiveVideoTrack } from './callVideoTracks';

export type CallParticipantTileData = {
  chiave: string;
  tacitusId: TacitusId;
  nome: string;
  tileKind?: 'camera' | 'screen';
  ownerKey?: string;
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

export type CallParticipantTileProps = {
  Avatar?: AvatarComponent;
  participant: CallParticipantTileData;
  isSpotlight: boolean;
  videoFit: AdattamentoVideoChiamata;
  contextMenuOpen: boolean;
  volume: number;
  volumePopoverOpen: boolean;
  onToggleSpotlight: (chiave: string) => void;
  onVolumePopoverOpenChange: (chiave: string, open: boolean) => void;
  onChangeVolume?: (chiave: string, volume: number) => void;
  onTileContextMenu?: (
    chiave: string,
    event: ReactMouseEvent<HTMLDivElement>,
  ) => void;
  onTilePointerDown?: (
    chiave: string,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => void;
  onTilePointerMove?: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onTilePointerUp?: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onTilePointerCancel?: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onTriggerKeyDown?: (
    chiave: string,
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ) => void;
  onOpenContextMenuButton?: (
    chiave: string,
    triggerEl: HTMLButtonElement,
  ) => void;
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

export const CallParticipantTile = ({
  Avatar = AvatarInitial,
  contextMenuOpen,
  isSpotlight,
  onChangeVolume,
  onOpenContextMenuButton,
  onTileContextMenu,
  onTilePointerCancel,
  onTilePointerDown,
  onTilePointerMove,
  onTilePointerUp,
  onToggleSpotlight,
  onTriggerKeyDown,
  onVolumePopoverOpenChange,
  participant,
  videoFit,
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

  const handleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      onTileContextMenu?.(participant.chiave, event);
    },
    [onTileContextMenu, participant.chiave],
  );

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      onTilePointerDown?.(participant.chiave, event);
    },
    [onTilePointerDown, participant.chiave],
  );

  const handleTriggerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      onTriggerKeyDown?.(participant.chiave, event);
    },
    [onTriggerKeyDown, participant.chiave],
  );

  const handleMenuButtonClick = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      onOpenContextMenuButton?.(participant.chiave, event.currentTarget);
    },
    [onOpenContextMenuButton, participant.chiave],
  );

  const effectiveHasLiveFrame = showVideo && hasLiveFrame;

  const tileClasses = [
    'call-tile',
    participant.parlando ? 'speaking' : '',
    isSpotlight ? 'spotlight' : '',
    showVideo ? 'has-video' : 'audio-only',
    participant.condivisioneSchermo ? 'is-screen-share' : '',
    videoFit === 'contain' ? 'video-fit-contain' : '',
    contextMenuOpen ? 'context-menu-open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const videoClasses = [
    'call-video',
    shouldMirror ? 'local-mirror' : '',
    participant.condivisioneSchermo ? 'screen-share' : '',
    videoFit === 'contain' ? 'fit-contain' : 'fit-cover',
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

  const showVolumeControl =
    !participant.isLocale &&
    participant.tileKind !== 'screen' &&
    onChangeVolume !== undefined;

  return (
    <div
      className={tileClasses}
      data-tile-key={participant.chiave}
      onContextMenu={handleContextMenu}
      onPointerDown={handlePointerDown}
      onPointerMove={onTilePointerMove}
      onPointerUp={onTilePointerUp}
      onPointerCancel={onTilePointerCancel}>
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
        onKeyDown={handleTriggerKeyDown}
      />

      <span
        data-private
        className="avatar call-tile-avatar call-tile-avatar-fallback"
        data-field={contactField(participant.tacitusId)}
        aria-hidden="true">
        <Avatar tacitusId={participant.tacitusId} name={participant.nome} />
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

      <div className="call-tile-actions">
        {showVolumeControl && (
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
                    <span data-private className="call-volume-name">
                      {participant.nome}
                    </span>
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

        <button
          type="button"
          className="call-tile-menu-trigger"
          aria-haspopup="menu"
          aria-expanded={contextMenuOpen}
          aria-label={`Opzioni riquadro di ${participant.nome}`}
          title={`Opzioni riquadro di ${participant.nome}`}
          onClick={handleMenuButtonClick}>
          <MoreVertical size={15} aria-hidden="true" />
        </button>
      </div>

      <span data-private className="call-tile-pill">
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

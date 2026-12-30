import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Loader2, Pause, Play, RotateCcw } from 'lucide-react';
import type { MessaggioVocale } from '../../domain/messaggi';
import { formatVoiceDuration } from '../../infrastructure/media/voiceRecorder';
import { Button } from '../kit/Button';
import { useInlineAudio } from './useChatAudio';

export { VoicePlaybackHost } from './AudioPlaybackHost';

const PLAYBACK_RATES = [1, 1.5, 2] as const;
const KEYBOARD_SEEK_STEP_MS = 5_000;
const clampNumber = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export type VoiceMessagePlayerProps = {
  vocale: MessaggioVocale;
  direction: 'inviato' | 'ricevuto';
  scopeId?: string;
  messageId?: string;
  group?: boolean;
  unheard?: boolean;
  localBlobUrl?: string;
  loadAudioBytes: (
    vocale: MessaggioVocale,
    scopeId?: string,
  ) => Promise<Uint8Array>;
};

export const VoiceMessagePlayer = ({
  direction,
  loadAudioBytes,
  localBlobUrl,
  scopeId,
  messageId,
  group,
  unheard,
  vocale,
}: VoiceMessagePlayerProps) => {
  const track = {
    kind: 'voice' as const,
    scopeId,
    messageId,
    group,
    localBlobUrl,
    assetId: vocale.blobId,
    name: 'Messaggio vocale',
    mimeType: vocale.mimeType,
    durationMs: vocale.durationMs,
    unheard: direction === 'ricevuto' && unheard,
    read: () => loadAudioBytes(vocale, scopeId),
  };
  const { player, current, standalone } = useInlineAudio(track);
  const [offset, setOffset] = useState(0);
  const [rate, setRate] = useState<number>(1);
  const draggingPointerIdRef = useRef<number | undefined>(undefined);
  const status = current?.status ?? 'idle';
  const errorMessage = current?.error;
  const effectiveDurationMs = current?.durationMs ?? vocale.durationMs;
  const currentTimeMs = current?.positionMs ?? offset;
  const playbackRate = current?.rate ?? rate;
  const showUnheard = track.unheard && !current?.heard;
  const handleTogglePlay = () => {
    if (current) player.toggle();
    else {
      player.start(track, offset, rate);
      setOffset(0);
    }
  };
  const applySeekMs = (ms: number) => {
    if (current) player.seek(ms);
    else setOffset(Math.round(clampNumber(ms, 0, effectiveDurationMs)));
  };
  const handleCyclePlaybackRate = () => {
    const next =
      PLAYBACK_RATES.find(value => value > playbackRate) ?? PLAYBACK_RATES[0];
    setRate(next);
    if (current || standalone) player.changeRate(next);
  };
  const seekFromClientX = (element: HTMLDivElement, clientX: number) => {
    const rect = element.getBoundingClientRect();
    if (rect.width > 0)
      applySeekMs(((clientX - rect.left) / rect.width) * effectiveDurationMs);
  };
  const handleWaveformPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    draggingPointerIdRef.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic pointer capture failures.
    }
    seekFromClientX(event.currentTarget, event.clientX);
  };

  const handleWaveformPointerMove = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (draggingPointerIdRef.current !== event.pointerId) return;
    seekFromClientX(event.currentTarget, event.clientX);
  };

  const handleWaveformPointerUp = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (draggingPointerIdRef.current !== event.pointerId) return;
    draggingPointerIdRef.current = undefined;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic release failures.
    }
  };

  const handleWaveformPointerCancel = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (draggingPointerIdRef.current !== event.pointerId) return;
    draggingPointerIdRef.current = undefined;
  };

  const handleWaveformKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      applySeekMs(currentTimeMs - KEYBOARD_SEEK_STEP_MS);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      applySeekMs(currentTimeMs + KEYBOARD_SEEK_STEP_MS);
    } else if (event.key === 'Home') {
      event.preventDefault();
      applySeekMs(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      applySeekMs(effectiveDurationMs);
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      void handleTogglePlay();
    }
  };

  const isPlaying = status === 'playing';
  const isSyncing = status === 'syncing';
  const isError = status === 'error';
  const isLoading = status === 'loading' || isSyncing;
  const playButtonLabel = isPlaying
    ? 'Metti in pausa messaggio vocale'
    : isError
      ? 'Riprova a riprodurre il messaggio vocale'
      : 'Riproduci messaggio vocale';
  const playButtonTitle = isError ? 'Riprova' : undefined;
  const bars = vocale.waveform.length > 0 ? vocale.waveform : [0];
  const progress = clampNumber(currentTimeMs / effectiveDurationMs, 0, 1);
  const playerClassName =
    direction === 'inviato' ? 'voice-player outgoing' : 'voice-player incoming';

  return (
    <>
      {standalone && (
        <audio
          data-voice-playback=""
          ref={player.attach}
          preload="none"
          onEnded={player.rewind}
        />
      )}
      <div className={playerClassName} data-state={status}>
        <Button
          type="button"
          variant="primary"
          className="voice-player-play"
          disabled={isLoading}
          aria-label={playButtonLabel}
          title={playButtonTitle}
          onClick={handleTogglePlay}>
          {isLoading ? (
            <Loader2 size={18} className="voice-spinner" aria-hidden="true" />
          ) : isPlaying ? (
            <Pause size={18} aria-hidden="true" />
          ) : isError ? (
            <RotateCcw size={18} aria-hidden="true" />
          ) : (
            <Play size={18} aria-hidden="true" />
          )}
        </Button>
        <div className="voice-player-body">
          <div
            className="voice-player-waveform"
            role="slider"
            tabIndex={0}
            aria-label="Posizione messaggio vocale"
            aria-valuemin={0}
            aria-valuemax={effectiveDurationMs}
            aria-valuenow={Math.round(currentTimeMs)}
            aria-valuetext={`${formatVoiceDuration(currentTimeMs)} di ${formatVoiceDuration(effectiveDurationMs)}`}
            onPointerDown={handleWaveformPointerDown}
            onPointerMove={handleWaveformPointerMove}
            onPointerUp={handleWaveformPointerUp}
            onPointerCancel={handleWaveformPointerCancel}
            onKeyDown={handleWaveformKeyDown}>
            {bars.map((peak, index) => {
              const clampedPeak = clampNumber(Math.round(peak), 0, 100);
              const heightPercent = Math.round(14 + (clampedPeak / 100) * 86);
              const barPosition = (index + 0.5) / bars.length;
              const played = progress > 0 && barPosition <= progress;
              return (
                <span
                  key={index}
                  className="voice-player-bar"
                  data-played={played ? 'true' : 'false'}
                  style={{ height: `${heightPercent}%` }}
                />
              );
            })}
          </div>
          <div className="voice-player-footer">
            <span className="voice-player-time">
              {showUnheard && (
                <span
                  className="voice-unheard"
                  role="img"
                  aria-label="Vocale non ascoltato"
                  title="Vocale non ascoltato"
                />
              )}
              {formatVoiceDuration(currentTimeMs)} /{' '}
              {formatVoiceDuration(effectiveDurationMs)}
            </span>
            <Button
              type="button"
              variant="ghost"
              className="voice-player-speed"
              aria-label="Velocità di riproduzione"
              onClick={handleCyclePlaybackRate}>
              {playbackRate}x
            </Button>
          </div>
          {isSyncing && (
            <small className="voice-player-sync" role="status">
              Sincronizzazione vocale…
            </small>
          )}
          {!isSyncing && errorMessage && (
            <small className="voice-player-error" role="alert">
              {errorMessage}
            </small>
          )}
        </div>
      </div>
    </>
  );
};

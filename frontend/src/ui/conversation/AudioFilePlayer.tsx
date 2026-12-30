import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { Loader2, Pause, Play } from 'lucide-react';
import type { GroupId } from '../../domain/gruppi';
import type { AllegatoFile } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { requestMissingSyncedAsset } from '../../infrastructure/media/assetSyncBridge';
import {
  notifyVoicePlayerStarted,
  registerActiveVoicePlayer,
  unregisterActiveVoicePlayer,
} from '../../infrastructure/media/voicePlaybackCoordinator';
import { formatVoiceDuration } from '../../infrastructure/media/voiceRecorder';
import { loadFile } from '../../infrastructure/persistence/localPersistence';
import { Button } from '../kit/Button';

type Props = {
  file: AllegatoFile;
  scopeId: TacitusId | GroupId;
  hasLinkedDevices: boolean;
  mimeType: string;
  children: ReactNode;
};

const playbackError = 'Audio non riproducibile. Puoi scaricare il file.';

export const AudioFilePlayer = ({
  file,
  scopeId,
  hasLinkedDevices,
  mimeType,
  children,
}: Props) => {
  const playerId = useId();
  const ref = useRef<HTMLAudioElement>(null);
  const revision = useRef(0);
  const [status, setStatus] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [error, setError] = useState('');
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);

  // Interrupt outstanding reads too. The next play restores the last position,
  // without keeping a decrypted file for every paused row in the history.
  const release = useCallback(
    (audio: HTMLAudioElement) => {
      revision.current++;
      unregisterActiveVoicePlayer(playerId);
      if (!audio.hasAttribute('src')) return;
      audio.pause();
      URL.revokeObjectURL(audio.src);
      audio.removeAttribute('src');
      audio.load();
    },
    [playerId],
  );
  useEffect(() => {
    const audio = ref.current!;
    return () => release(audio);
  }, [release]);

  const stop = () => {
    release(ref.current!);
    setStatus('idle');
  };
  const failed = () => {
    if (!ref.current?.hasAttribute('src')) return;
    stop();
    setError(playbackError);
  };
  const toggle = async () => {
    const audio = ref.current!;
    if (status === 'playing') {
      audio.pause();
      setStatus('idle');
      return;
    }
    if (status === 'loading') return;
    const attempt = ++revision.current;
    const cancelled = () => revision.current !== attempt;
    setError('');
    setStatus('loading');
    notifyVoicePlayerStarted(playerId);
    registerActiveVoicePlayer(playerId, stop);
    try {
      if (!audio.hasAttribute('src')) {
        const identity = leggiIdentitaLocale();
        const read = () => loadFile(identity, scopeId, file.id);
        const { bytes } = await read().catch(async reason => {
          if (cancelled() || !hasLinkedDevices) throw reason;
          const found = await requestMissingSyncedAsset(
            'file',
            scopeId,
            file.id,
          );
          if (cancelled() || !found) throw reason;
          return read();
        });
        if (cancelled()) return;
        const blob = new Blob([new Uint8Array(bytes)], { type: mimeType });
        audio.src = URL.createObjectURL(blob);
        if (position) audio.currentTime = position;
      }
      await audio.play();
      if (!cancelled()) setStatus('playing');
    } catch (reason) {
      if (cancelled()) return;
      if (reason instanceof DOMException && reason.name === 'NotAllowedError') {
        // Safari may require a new gesture after the asynchronous first read.
        setStatus('idle');
        setError('Tocca di nuovo per avviare la riproduzione.');
        return;
      }
      setError(
        audio.hasAttribute('src')
          ? playbackError
          : 'File audio non disponibile.',
      );
      stop();
    }
  };
  const metadata = ({ currentTarget }: SyntheticEvent<HTMLAudioElement>) => {
    if (Number.isFinite(currentTarget.duration) && currentTarget.duration > 0)
      setDuration(currentTarget.duration);
  };
  const progress = ({ currentTarget }: SyntheticEvent<HTMLAudioElement>) => {
    if (currentTarget.hasAttribute('src'))
      setPosition(currentTarget.currentTime);
  };
  const seek = ({ currentTarget }: ChangeEvent<HTMLInputElement>) => {
    const next = currentTarget.valueAsNumber;
    if (ref.current?.hasAttribute('src')) ref.current.currentTime = next;
    setPosition(next);
  };
  const paused = () => setStatus('idle');
  const ended = () => {
    stop();
    setPosition(0);
  };
  const playing = status === 'playing';
  const loading = status === 'loading';
  const elapsed = formatVoiceDuration(position * 1000);
  const total = duration ? formatVoiceDuration(duration * 1000) : '–:––';

  return (
    <>
      <audio
        ref={ref}
        preload="none"
        onLoadedMetadata={metadata}
        onDurationChange={metadata}
        onTimeUpdate={progress}
        onPause={paused}
        onEnded={ended}
        onError={failed}
      />
      <Button
        className="voice-player-play"
        variant="primary"
        aria-label={`${playing ? 'Metti in pausa' : 'Riproduci'} audio ${file.name}`}
        disabled={loading}
        onClick={toggle}>
        {loading ? (
          <Loader2 className="voice-spinner" size={18} aria-hidden="true" />
        ) : playing ? (
          <Pause size={18} aria-hidden="true" />
        ) : (
          <Play size={18} aria-hidden="true" />
        )}
      </Button>
      <span className="file-attachment-meta">
        {children}
        <input
          type="range"
          className="audio-file-position"
          aria-label={`Posizione audio ${file.name}`}
          aria-valuetext={`${elapsed} di ${total}`}
          min={0}
          max={duration}
          step={0.1}
          value={position}
          disabled={!duration}
          onChange={seek}
        />
        <small>
          {elapsed} / {total}
        </small>
        {error && <small role="alert">{error}</small>}
      </span>
    </>
  );
};

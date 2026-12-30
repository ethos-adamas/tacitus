import { type ChangeEvent, type ReactNode } from 'react';
import { Loader2, Pause, Play } from 'lucide-react';
import type { GroupId } from '../../domain/gruppi';
import type { AllegatoFile } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { formatVoiceDuration } from '../../infrastructure/media/voiceRecorder';
import { loadFile } from '../../infrastructure/persistence/localPersistence';
import { Button } from '../kit/Button';
import { useInlineAudio } from './useChatAudio';

type Props = {
  file: AllegatoFile;
  scopeId: TacitusId | GroupId;
  messageId?: string;
  group?: boolean;
  hasLinkedDevices: boolean;
  mimeType: string;
  children: ReactNode;
};

export const AudioFilePlayer = ({
  file,
  scopeId,
  messageId,
  group,
  hasLinkedDevices,
  mimeType,
  children,
}: Props) => {
  const track = {
    kind: 'file' as const,
    scopeId,
    messageId,
    group,
    hasLinkedDevices,
    assetId: file.id,
    name: file.name,
    mimeType,
    durationMs: 0,
    read: async () =>
      (await loadFile(leggiIdentitaLocale(), scopeId, file.id)).bytes,
  };
  const { player, current, standalone } = useInlineAudio(track);
  const playing = current?.status === 'playing';
  const loading =
    current?.status === 'loading' || current?.status === 'syncing';
  const duration = current?.durationMs ?? 0;
  const position = current?.positionMs ?? 0;
  const elapsed = formatVoiceDuration(position);
  const total = duration ? formatVoiceDuration(duration) : '–:––';
  const toggle = () => (current ? player.toggle() : player.start(track));
  const seek = (event: ChangeEvent<HTMLInputElement>) =>
    player.seek(event.currentTarget.valueAsNumber * 1000);
  return (
    <>
      {standalone && (
        <audio ref={player.attach} preload="none" onEnded={player.close} />
      )}
      <Button
        className="voice-player-play"
        variant="primary"
        aria-label={
          (playing ? 'Metti in pausa' : 'Riproduci') + ' audio ' + file.name
        }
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
          aria-label={'Posizione audio ' + file.name}
          aria-valuetext={elapsed + ' di ' + total}
          min={0}
          max={duration / 1000}
          step={0.1}
          value={position / 1000}
          disabled={!duration}
          onChange={seek}
        />
        <small>
          {elapsed} / {total}
        </small>
        {current?.error && <small role="alert">{current.error}</small>}
      </span>
    </>
  );
};

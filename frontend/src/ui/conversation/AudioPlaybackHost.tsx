import { useSyncExternalStore, type ChangeEvent, type ReactNode } from 'react';
import { Loader2, Pause, Play, RotateCcw, X } from 'lucide-react';
import { showAudioMessage } from '../../application/media/chatAudioSource';
import { formatVoiceDuration } from '../../infrastructure/media/voiceRecorder';
import { Button } from '../kit/Button';
import { ChatAudioContext, useChatAudio } from './useChatAudio';

const emptySubscribe = () => () => {};

const AudioMiniPlayer = () => {
  const { player, store } = useChatAudio();
  const current = useSyncExternalStore(
    player.subscribe,
    player.snapshot,
    player.snapshot,
  );
  const privacy = () => !!store?.getState().preferenzeChat?.ultraPrivacy;
  const privateMode = useSyncExternalStore(
    store?.subscribe ?? emptySubscribe,
    privacy,
    privacy,
  );
  if (!current) return null;
  const { track, status, durationMs, positionMs, error } = current;
  const playing = status === 'playing';
  const loading = status === 'loading' || status === 'syncing';
  const voice = track.kind === 'voice';
  const title = privateMode && !voice ? 'File audio' : track.name;
  const elapsed = formatVoiceDuration(positionMs);
  const duration = durationMs ? formatVoiceDuration(durationMs) : '–:––';
  const seek = (event: ChangeEvent<HTMLInputElement>) =>
    player.seek(event.currentTarget.valueAsNumber * 1000);
  const show = () => {
    if (store) showAudioMessage(store, track);
  };
  const action = playing ? 'Metti in pausa' : error ? 'Riprova' : 'Riproduci';
  return (
    <section
      className="voice-mini-player"
      data-private
      aria-label={voice ? 'Lettore vocale' : 'Lettore audio'}>
      <Button
        variant="ghost"
        className="voice-mini-toggle"
        disabled={loading}
        onClick={player.toggle}
        aria-label={action}
        title={error || action}>
        {loading ? (
          <Loader2 className="voice-spinner" size={17} aria-hidden="true" />
        ) : playing ? (
          <Pause size={17} aria-hidden="true" />
        ) : error ? (
          <RotateCcw size={17} aria-hidden="true" />
        ) : (
          <Play size={17} aria-hidden="true" />
        )}
      </Button>
      <Button
        variant="ghost"
        className="voice-mini-title"
        onClick={show}
        aria-label={'Mostra nella chat, ' + title}
        title={title}>
        <span dir="auto">{title}</span>
      </Button>
      <input
        type="range"
        className="voice-mini-position"
        aria-label="Posizione di riproduzione"
        aria-valuetext={elapsed + ' di ' + duration}
        min={0}
        max={durationMs / 1000}
        step={0.1}
        value={positionMs / 1000}
        disabled={!durationMs}
        onChange={seek}
      />
      <span className="voice-mini-time">
        {elapsed} / {duration}
      </span>
      <Button
        variant="ghost"
        className="voice-mini-close"
        onClick={player.close}
        aria-label={voice ? 'Chiudi lettore vocale' : 'Chiudi lettore audio'}>
        <X size={17} aria-hidden="true" />
      </Button>
    </section>
  );
};

export const VoicePlaybackHost = ({ children }: { children: ReactNode }) => {
  const { player } = useChatAudio();
  return (
    <ChatAudioContext.Provider value={player}>
      <audio
        data-voice-playback=""
        preload="none"
        ref={player.attach}
        onEnded={player.close}
      />
      <AudioMiniPlayer />
      {children}
    </ChatAudioContext.Provider>
  );
};

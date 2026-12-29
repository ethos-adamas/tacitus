import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { Play, Volume2, VolumeX } from 'lucide-react';
import { Button } from '../kit/Button';

type Props = {
  source: Blob;
  downloadName?: string;
  onAspectRatio?: (ratio: number) => void;
};

const durationLabel = (seconds: number) => {
  const total = Math.ceil(seconds);
  const minutes = Math.floor(total / 60);
  return (
    String(minutes).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0')
  );
};

let playing: HTMLVideoElement | undefined;

export const VideoPlayer = ({ source, downloadName, onAspectRatio }: Props) => {
  const ref = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(0);
  const [paused, setPaused] = useState(true);
  const [muted, setMuted] = useState(false);
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    const video = ref.current!;
    // Some browsers can decode the H.264 stream of a MOV but reject its MIME.
    const playable =
      source.type === 'video/quicktime' && !video.canPlayType(source.type)
        ? source.slice(0, source.size, 'video/mp4')
        : source;
    const url = URL.createObjectURL(playable);
    // Seek to the first frame even on mobile Safari, without autoplaying.
    video.src = url + '#t=0.001';
    const pauseWhenHidden = () => {
      if (document.hidden && !video.paused) video.pause();
    };
    document.addEventListener('visibilitychange', pauseWhenHidden);
    return () => {
      document.removeEventListener('visibilitychange', pauseWhenHidden);
      if (playing === video) playing = undefined;
      if (!video.paused) video.pause();
      video.removeAttribute('src');
      URL.revokeObjectURL(url);
    };
  }, [source]);

  const metadata = ({
    currentTarget: video,
  }: SyntheticEvent<HTMLVideoElement>) => {
    if (Number.isFinite(video.duration)) setDuration(video.duration);
    if (video.videoWidth && video.videoHeight)
      onAspectRatio?.(video.videoWidth / video.videoHeight);
  };
  const started = ({
    currentTarget: video,
  }: SyntheticEvent<HTMLVideoElement>) => {
    if (playing && playing !== video) playing.pause();
    playing = video;
    setPaused(false);
  };
  const stopped = () => setPaused(true);
  const volumeChanged = () => setMuted(Boolean(ref.current?.muted));
  const toggleMute = () => {
    const video = ref.current!;
    video.muted = !video.muted;
  };
  const play = () => {
    // Native controls stay available if playback requires another gesture.
    void ref.current?.play().catch(() => setPaused(true));
  };
  const fail = ({ currentTarget: video }: SyntheticEvent<HTMLVideoElement>) => {
    if (video.src) setFailed(video.src.split('#')[0]);
  };

  return (
    <div className="video-player">
      <video
        ref={ref}
        controls
        playsInline
        preload="auto"
        hidden={Boolean(failed)}
        onLoadedMetadata={metadata}
        onDurationChange={metadata}
        onPlay={started}
        onPause={stopped}
        onVolumeChange={volumeChanged}
        onError={fail}
        aria-label={downloadName ? 'Video' : 'Anteprima video'}
      />
      {failed ? (
        <small role="status">
          Video non riproducibile su questo dispositivo.
          {downloadName && (
            <a href={failed} download={downloadName}>
              Salva video
            </a>
          )}
        </small>
      ) : (
        <>
          {paused && (
            <Button
              className="video-play"
              variant="ghost"
              aria-label="Riproduci video"
              onClick={play}>
              <Play size={24} fill="currentColor" aria-hidden="true" />
            </Button>
          )}
          {downloadName && duration > 0 && (
            <Button
              className="video-duration"
              variant="ghost"
              onClick={toggleMute}
              aria-label={muted ? 'Attiva audio' : 'Disattiva audio'}>
              {durationLabel(duration)}
              {muted ? (
                <VolumeX size={15} aria-hidden="true" />
              ) : (
                <Volume2 size={15} aria-hidden="true" />
              )}
            </Button>
          )}
        </>
      )}
    </div>
  );
};

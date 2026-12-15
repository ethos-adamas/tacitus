import { useEffect, useRef } from 'react';
import { useChiamate } from '../../application/hooks/useChiamate';

const playAudioElement = (element: HTMLAudioElement): void => {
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

type RemoteAudioElementProps = {
  stream?: MediaStream;
  streamsVersion: number;
};

const RemoteAudioElement = ({
  stream,
  streamsVersion,
}: RemoteAudioElementProps) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.srcObject = stream ?? null;
    if (stream) {
      playAudioElement(el);
    }
    return () => {
      el.srcObject = null;
    };
  }, [stream]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !stream) return;
    if (el.paused) {
      playAudioElement(el);
    }
  }, [stream, streamsVersion]);

  return (
    <audio
      ref={audioRef}
      autoPlay
      playsInline
      className="call-remote-audio"
      aria-hidden="true"
    />
  );
};

const CallAudioHost = () => {
  const { chiamataAttiva, getRemoteStream, streamsVersion } = useChiamate();

  if (!chiamataAttiva) return null;

  const remoteParticipants = Object.values(chiamataAttiva.partecipanti);
  if (remoteParticipants.length === 0) return null;

  return (
    <>
      {remoteParticipants.map(participant => (
        <RemoteAudioElement
          key={participant.chiave}
          stream={getRemoteStream(participant.chiave)}
          streamsVersion={streamsVersion}
        />
      ))}
    </>
  );
};

export default CallAudioHost;

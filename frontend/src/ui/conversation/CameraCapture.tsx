import { useEffect, useRef, useState } from 'react';
import { Camera, Square, Video } from 'lucide-react';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';

type Props = {
  onClose: () => void;
  onPhoto: (files: File[]) => void;
  onVideo: (file: File) => void;
  maxBytes: number;
};
const release = (stream?: MediaStream) =>
  stream?.getTracks().forEach(track => track.stop());
const cameraError =
  'Fotocamera non disponibile. Controlla i permessi o scegli un file.';
export const CameraCapture = ({
  onClose,
  onPhoto,
  onVideo,
  maxBytes,
}: Props) => {
  const video = useRef<HTMLVideoElement>(null);
  const recorder = useRef<MediaRecorder>(null);
  const stream = useRef<MediaStream>(null);
  const audio = useRef<MediaStream>(null);
  const mounted = useRef(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<
    'starting' | 'ready' | 'recording' | 'waiting'
  >('starting');
  useEffect(() => {
    mounted.current = true;
    let active = true;
    const start = async () => {
      try {
        const input = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (!active || !video.current) {
          release(input);
          return;
        }
        stream.current = input;
        video.current.srcObject = input;
      } catch {
        if (active) setError(cameraError);
      }
    };
    void start();
    return () => {
      active = false;
      mounted.current = false;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      release(stream.current ?? undefined);
      release(audio.current ?? undefined);
    };
  }, []);
  const ready = () => setStatus('ready');
  const photo = () => {
    const camera = video.current;
    if (!camera?.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = camera.videoWidth;
    canvas.height = camera.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setError(cameraError);
      return;
    }
    ctx.drawImage(camera, 0, 0);
    setStatus('waiting');
    canvas.toBlob(
      blob => {
        if (!mounted.current) return;
        if (!blob) {
          setError(cameraError);
          ready();
          return;
        }
        onPhoto([new File([blob], 'foto.jpg', { type: blob.type })]);
      },
      'image/jpeg',
      0.96,
    );
  };
  const record = async () => {
    if (!stream.current) return;
    setStatus('waiting');
    setError('');
    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) {
        release(mic);
        return;
      }
      audio.current = mic;
      const source = new MediaStream([
        ...stream.current.getVideoTracks(),
        ...mic.getAudioTracks(),
      ]);
      const mimeType = [
        'video/mp4',
        'video/webm;codecs=vp8,opus',
        'video/webm',
      ].find(t => MediaRecorder.isTypeSupported(t));
      const live = new MediaRecorder(source, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: 1_500_000,
      });
      recorder.current = live;
      const chunks: Blob[] = [];
      let bytes = 0;
      let failed = false;
      live.ondataavailable = event => {
        if (!mounted.current) return;
        bytes += event.data.size;
        if (bytes > maxBytes) {
          failed = true;
          setError(
            'Video troppo grande. Prova con una registrazione più breve.',
          );
        } else if (event.data.size) chunks.push(event.data);
        if (bytes >= maxBytes - 512 * 1024 && live.state === 'recording')
          live.stop();
      };
      live.onerror = () => {
        failed = true;
        setError('Registrazione interrotta.');
      };
      live.onstop = () => {
        release(mic);
        if (!mounted.current) return;
        if (failed || !bytes) {
          ready();
          return;
        }
        const type = (live.mimeType || chunks[0].type).split(';')[0];
        onVideo(
          new File(chunks, type === 'video/mp4' ? 'video.mp4' : 'video.webm', {
            type,
          }),
        );
      };
      live.start(500);
      setStatus('recording');
    } catch {
      release(audio.current ?? undefined);
      if (mounted.current) {
        setError(
          'Per registrare un video serve l’accesso al microfono e il supporto del browser.',
        );
        ready();
      }
    }
  };
  const stop = () => {
    if (recorder.current?.state === 'recording') {
      setStatus('waiting');
      recorder.current.stop();
    }
  };
  return (
    <Modal title="Fotocamera" open onOpenChange={onClose} footer={null}>
      <div data-private>
        <video
          className="camera-preview"
          ref={video}
          muted
          autoPlay
          playsInline
          onLoadedData={ready}
        />
      </div>
      <div className="media-actions">
        {status === 'recording' ? (
          <Button variant="danger" onClick={stop}>
            <Square size={16} />
            Ferma registrazione
          </Button>
        ) : (
          <>
            <Button disabled={status !== 'ready'} onClick={photo}>
              <Camera size={16} />
              Scatta
            </Button>
            <Button
              variant="secondary"
              disabled={
                status !== 'ready' || typeof MediaRecorder === 'undefined'
              }
              onClick={record}>
              <Video size={16} />
              Registra video
            </Button>
          </>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </Modal>
  );
};

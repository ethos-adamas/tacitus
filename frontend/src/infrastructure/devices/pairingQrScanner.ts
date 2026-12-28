import type { PayloadAccoppiamentoDispositivo } from '../../domain/sincronizzazioneDispositivi';
import { parseCodiceAccoppiamento } from './pairingUri';

const MAX_FRAME_SIDE = 720;
const SCAN_INTERVAL_MS = 180;

const stopTracks = (stream: MediaStream) => {
  for (const track of stream.getTracks()) track.stop();
};

export const startPairingQrScanner = (
  video: HTMLVideoElement,
  onCode: (code: string, payload: PayloadAccoppiamentoDispositivo) => void,
  onError: (message: string) => void,
) => {
  let stopped = false;
  let stream: MediaStream | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    if (stream) stopTracks(stream);
    video.srcObject = null;
  };

  const fail = () => {
    if (stopped) return;
    stop();
    onError(
      'Fotocamera non disponibile. Controlla i permessi o incolla il codice.',
    );
  };

  const finish = (code: string) => {
    stop();
    let payload: PayloadAccoppiamentoDispositivo;
    try {
      payload = parseCodiceAccoppiamento(code);
    } catch {
      onError(
        'QR non valido. Inquadra il codice generato dall’altro dispositivo.',
      );
      return;
    }
    onCode(code, payload);
  };

  const start = async () => {
    const camera = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' } },
    });
    // Il permesso può arrivare dopo la chiusura o l’annullamento.
    if (stopped) {
      stopTracks(camera);
      return;
    }
    stream = camera;
    video.srcObject = camera;
    await video.play();
    if (stopped) return;
    const { default: decode } = await import('jsqr');
    if (stopped) return;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return fail();

    const readFrame = () => {
      const { videoWidth, videoHeight } = video;
      const side = Math.min(videoWidth, videoHeight);
      if (!side) return null;
      // Legge lo stesso quadrato mostrato nell’anteprima con object-fit: cover.
      const size = Math.min(side, MAX_FRAME_SIDE);
      if (canvas.width !== size || canvas.height !== size) {
        canvas.width = canvas.height = size;
      }
      context.drawImage(
        video,
        (videoWidth - side) / 2,
        (videoHeight - side) / 2,
        side,
        side,
        0,
        0,
        size,
        size,
      );
      const frame = context.getImageData(0, 0, size, size);
      return decode(frame.data, size, size, {
        inversionAttempts: 'dontInvert',
      });
    };

    const scan = () => {
      if (stopped) return;
      if (!camera.active) return fail();
      try {
        const qr = readFrame();
        if (qr) return finish(qr.data);
        timer = setTimeout(scan, SCAN_INTERVAL_MS);
      } catch {
        fail();
      }
    };
    scan();
  };

  void start().catch(fail);
  return stop;
};

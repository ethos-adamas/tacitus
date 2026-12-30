export const HEIF_TYPES = [
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
] as const;

// A 24 MP iPhone capture can contain 5,712 × 4,284 = 24,470,208 pixels.
export const MAX_HEIF_PIXELS = 25_000_000;
export const HEIF_TOO_LARGE =
  'Foto HEIC o HEIF troppo grande. Riducila a 25 megapixel o meno e riprova.';

// Dragging from Files on iOS can leave the MIME empty or octet-stream.
export const isHeifPhoto = (file: File): boolean =>
  HEIF_TYPES.some(type => type === file.type) || /\.hei[cf]$/i.test(file.name);

const decodeError =
  'Impossibile leggere la foto HEIC o HEIF. Prova a esportarla come JPEG.';
const timeoutMs = 25_000;

const decodeInWorker = async (file: File) => {
  let worker: Worker;
  try {
    worker = new Worker(new URL('./heifWorker.ts', import.meta.url), {
      type: 'module',
    });
  } catch {
    throw new Error(decodeError);
  }
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<ImageBitmap>((resolve, reject) => {
      const fail = () => reject(new Error(decodeError));
      timeout = setTimeout(
        () =>
          reject(
            new Error(
              'La conversione HEIC o HEIF richiede troppo tempo. Riprova con una foto più piccola.',
            ),
          ),
        timeoutMs,
      );
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (data === 'oversized') {
          reject(new Error(HEIF_TOO_LARGE));
        } else if (data instanceof ImageBitmap) resolve(data);
        else fail();
      };
      worker.postMessage({ file, maxPixels: MAX_HEIF_PIXELS });
    });
  } finally {
    clearTimeout(timeout);
    worker.terminate();
  }
};

// Albums are processed sequentially. A profile change or another conversation
// can also request a photo, so allow only one WASM heap across these callers.
let pending = Promise.resolve();

export const decodeHeifPhoto = (file: File) => {
  const next = pending.then(() => decodeInWorker(file));
  pending = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
};

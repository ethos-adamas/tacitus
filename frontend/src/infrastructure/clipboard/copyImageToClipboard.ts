const PNG_MIME_TYPE = 'image/png';

const isInlineImageSource = (src: string): boolean =>
  src.startsWith('blob:') || src.startsWith('data:');

const loadImageElement = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    if (!isInlineImageSource(src)) {
      image.crossOrigin = 'anonymous';
    }
    image.decoding = 'async';
    image.onload = () => {
      image.onload = null;
      image.onerror = null;
      resolve(image);
    };
    image.onerror = () => {
      image.onload = null;
      image.onerror = null;
      reject(new Error('Impossibile decodificare l’immagine.'));
    };
    image.src = src;
  });

const convertImageToPngBlob = async (src: string): Promise<Blob> => {
  const image = await loadImageElement(src);
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  if (width <= 0 || height <= 0) {
    throw new Error('Dimensioni immagine non valide.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Contesto grafico non disponibile.');
  }
  context.drawImage(image, 0, 0, width, height);
  const blob = await new Promise<Blob | null>(resolve =>
    canvas.toBlob(resolve, PNG_MIME_TYPE),
  );
  if (!blob || blob.size === 0) {
    throw new Error('Conversione in PNG non riuscita.');
  }
  return blob;
};

const fetchDirectPngBlob = async (src: string): Promise<Blob | undefined> => {
  if (typeof fetch !== 'function') return undefined;
  try {
    const response = await fetch(src);
    if (!response.ok) return undefined;
    const blob = await response.blob();
    return blob.type === PNG_MIME_TYPE && blob.size > 0 ? blob : undefined;
  } catch {
    return undefined;
  }
};

const resolvePngBlob = async (src: string): Promise<Blob> => {
  try {
    return await convertImageToPngBlob(src);
  } catch {
    const directPng = await fetchDirectPngBlob(src);
    if (directPng) return directPng;
    throw new Error('Impossibile convertire l’immagine per gli appunti.');
  }
};

export const copyImageToClipboard = async (src: string): Promise<void> => {
  const trimmedSrc = src.trim();
  if (!trimmedSrc) {
    throw new Error('Immagine non disponibile per la copia.');
  }
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.clipboard?.write !== 'function' ||
    typeof ClipboardItem === 'undefined'
  ) {
    throw new Error(
      'La copia delle immagini negli appunti non è supportata da questo browser.',
    );
  }
  const pngBlob = await resolvePngBlob(trimmedSrc);
  try {
    await navigator.clipboard.write([
      new ClipboardItem({ [PNG_MIME_TYPE]: pngBlob }),
    ]);
  } catch {
    throw new Error('Impossibile copiare l’immagine negli appunti.');
  }
};

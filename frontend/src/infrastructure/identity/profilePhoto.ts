import {
  MAX_FOTO_PROFILO_BYTES,
  MAX_FOTO_PROFILO_LATO,
} from '../../domain/fotoProfilo';
import { decodePhotoFile, encodeAlbumCanvas } from '../album/album';

export const prepareProfilePhoto = async (file: File): Promise<Uint8Array> => {
  const image = await decodePhotoFile(file);
  try {
    const side = Math.min(image.width, image.height);
    const x = (image.width - side) / 2;
    const y = (image.height - side) / 2;
    const canvas = document.createElement('canvas');
    const context =
      canvas.getContext('2d', { colorSpace: 'srgb' }) ??
      canvas.getContext('2d');
    if (!context) throw new Error('Conversione foto non disponibile.');

    // Resize from the original crop, including on lossless WebP encoders.
    let size = Math.min(side, MAX_FOTO_PROFILO_LATO);
    while (size > 0) {
      canvas.width = size;
      canvas.height = size;
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, x, y, side, side, 0, 0, size, size);
      const bytes = await encodeAlbumCanvas(canvas, context, 0.84);
      if (bytes.length <= MAX_FOTO_PROFILO_BYTES) return bytes;
      size = Math.floor(size * 0.75);
    }
    throw new Error('Impossibile ridimensionare la foto.');
  } finally {
    image.close();
  }
};

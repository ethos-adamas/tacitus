import { validateWebP } from './album';
import { fromBase64Url } from '../encoding/base64Url';
const WEBP_DATA_URL_PREFIX = 'data:image/webp;base64,';
export const decodeAlbumDataUrl = (dataUrl: string): Uint8Array => {
  if (!dataUrl.startsWith(WEBP_DATA_URL_PREFIX)) {
    throw new Error('Album locale non valido.');
  }
  const base64 = dataUrl.slice(WEBP_DATA_URL_PREFIX.length);
  const base64Url = base64
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  const bytes = fromBase64Url(base64Url);
  validateWebP(bytes);
  return bytes;
};

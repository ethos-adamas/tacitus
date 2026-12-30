import {
  fileKind,
  MAX_GIF_BYTES,
  MAX_STICKER_BYTES,
  type AllegatoFile,
} from '../../domain/messaggi';
import { reactionDigest } from '../../domain/tacitusReactions';
import { toBase64Url } from '../encoding/base64Url';

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const stickerSignature = (
  bytes: Uint8Array,
): 'png' | 'webp' | 'gif' | undefined => {
  if (pngSignature.every((b, i) => bytes[i] === b)) return 'png';
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') return 'webp';
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'gif';
};

// Bound the decoded surface as well as the compressed bytes before creating a
// preview. Animated WebP carries the canvas size in the extended header.
const validDimensions = (width: number, height: number) =>
  width > 0 && height > 0 && width <= 4096 && height <= 4096;

export const stickerMimeType = (
  bytes: Uint8Array,
): 'image/png' | 'image/webp' | 'image/gif' | undefined => {
  const size = bytes.length;
  if (size < 20 || size > MAX_GIF_BYTES) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  const format = stickerSignature(bytes);
  if (format === 'gif') {
    if (
      bytes[size - 1] === 0x3b &&
      validDimensions(view.getUint16(6, true), view.getUint16(8, true))
    )
      return 'image/gif';
    return undefined;
  }
  if (size > MAX_STICKER_BYTES) return undefined;
  if (format === 'png') {
    if (
      size >= 57 &&
      view.getUint32(8) === 13 &&
      view.getUint32(12) === 0x49484452 && // IHDR
      view.getUint32(size - 8) === 0x49454e44 && // IEND
      validDimensions(view.getUint32(16), view.getUint32(20))
    )
      return 'image/png';
    return undefined;
  }
  if (format !== 'webp' || view.getUint32(4, true) + 8 !== size)
    return undefined;
  const length = view.getUint32(16, true);
  if (length + 20 > size) return undefined;
  const codec = String.fromCharCode(...bytes.subarray(12, 16));
  if (codec === 'VP8L' && length >= 5 && bytes[20] === 0x2f) {
    const bits = view.getUint32(21, true);
    if (validDimensions(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)))
      return 'image/webp';
  }
  if (
    codec === 'VP8 ' &&
    length >= 10 &&
    bytes[23] === 0x9d &&
    bytes[24] === 1 &&
    bytes[25] === 0x2a &&
    validDimensions(
      view.getUint16(26, true) & 0x3fff,
      view.getUint16(28, true) & 0x3fff,
    )
  )
    return 'image/webp';
  if (codec === 'VP8X' && length === 10 && size > 38) {
    const width = 1 + view.getUint16(24, true) + (bytes[26] << 16);
    const height = 1 + view.getUint16(27, true) + (bytes[29] << 16);
    if (validDimensions(width, height)) return 'image/webp';
  }
};

export const validReactionVideo = async (name: string, bytes: Uint8Array) => {
  const digest = reactionDigest(name, bytes.length);
  if (!digest) return false;
  const actual = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return toBase64Url(new Uint8Array(actual)) === digest;
};

export const validStickerContent = async (
  file: AllegatoFile,
  bytes: Uint8Array,
): Promise<boolean> => {
  const kind = fileKind(file);
  if (kind !== 'sticker' && kind !== 'gif') return true;
  if (bytes.length !== file.size) return false;
  if (kind === 'gif' && file.mimeType === 'video/mp4')
    return validReactionVideo(file.name, bytes);
  return stickerMimeType(bytes) === file.mimeType;
};

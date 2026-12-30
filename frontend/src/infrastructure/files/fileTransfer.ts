import {
  formatFileSize,
  MAX_FILE_BYTES,
  MAX_GIF_BYTES,
  MAX_STICKER_BYTES,
  parseAllegatoFile,
  sanitizeFileMimeType,
  sanitizeFileName,
  type AllegatoFile,
  type FileKind,
} from '../../domain/messaggi';
import { stickerSignature, validStickerContent } from './stickerFormat';
import { base64UrlDecodedByteLength } from '../encoding/base64Url';
import { decodePhotoFile } from '../album/album';
import { isHeifPhoto } from '../album/heif';
import {
  readJpegExifOrientation,
  stripImageMetadata,
} from '../protocol/protocolAdapter';

export const FILE_CHUNK_BYTES = 18_000;
export const IMAGE_METADATA_STRIP_ERROR =
  'Impossibile rimuovere i metadati dall’immagine selezionata.';

const ISOBMFF_IMAGE_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'hevm',
  'hevs',
  'mif1',
  'msf1',
  'avif',
  'avis',
]);
const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.jpe',
  '.jfif',
  '.png',
  '.webp',
  '.gif',
  '.bmp',
  '.avif',
  '.heic',
  '.heif',
  '.tif',
  '.tiff',
  '.dng',
  '.cr2',
  '.nef',
  '.arw',
  '.orf',
  '.rw2',
  '.svg',
  '.ico',
  '.jxl',
]);
const MAX_REENCODE_PIXELS = 24_000_000;

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const validFileId = (id: unknown): id is string =>
  typeof id === 'string' && UUID_V4.test(id);

export type DirectFileFrame =
  | ({ type: 'file.offer' } & AllegatoFile)
  | { type: 'file.answer'; id: string; accepted: boolean }
  | { type: 'file.chunk'; id: string; offset: number; data: string }
  | { type: 'file.ack'; id: string; offset: number }
  | { type: 'file.cancel'; id: string };

const invalid = (): never => {
  throw new Error('File ricevuto non valido.');
};

const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max;

export const parseDirectFileFrame = (
  content: string,
): DirectFileFrame | undefined => {
  if (content.length > 32_000) return undefined;
  let item: unknown;
  try {
    item = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (
    !item ||
    typeof item !== 'object' ||
    Array.isArray(item) ||
    !('type' in item) ||
    typeof item.type !== 'string' ||
    !item.type.startsWith('file.')
  ) {
    return undefined;
  }
  if (!('id' in item) || !validFileId(item.id)) return invalid();
  const { id, type } = item;

  if (type === 'file.offer') {
    const file = parseAllegatoFile(item);
    return file ? { type, ...file } : invalid();
  }
  if (
    type === 'file.answer' &&
    'accepted' in item &&
    typeof item.accepted === 'boolean'
  ) {
    return { type, id, accepted: item.accepted };
  }
  if (type === 'file.cancel') {
    return { type, id };
  }
  if (
    (type === 'file.chunk' || type === 'file.ack') &&
    'offset' in item &&
    integer(item.offset, 0, MAX_FILE_BYTES)
  ) {
    if (type === 'file.ack') return { type, id, offset: item.offset };
    if (
      'data' in item &&
      typeof item.data === 'string' &&
      item.data.length >= 2 &&
      item.data.length <= 24_000
    ) {
      const decodedLength = base64UrlDecodedByteLength(item.data);
      if (
        decodedLength !== undefined &&
        decodedLength >= 1 &&
        decodedLength <= FILE_CHUNK_BYTES
      ) {
        return { type, id, offset: item.offset, data: item.data };
      }
    }
  }
  return invalid();
};

export type PreparedLocalFile = Readonly<{
  name: string;
  mimeType: string;
  size: number;
  bytes: Uint8Array;
}>;

type DetectedImageMagic = 'jpeg' | 'png' | 'webp' | 'gif' | 'other-image';

const readAscii = (
  bytes: Uint8Array,
  offset: number,
  length: number,
): string => {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
};

const detectImageMagic = (
  bytes: Uint8Array,
): DetectedImageMagic | undefined => {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'jpeg';
  }
  const signature = stickerSignature(bytes);
  if (signature) return signature;
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x49 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x2a &&
      bytes[3] === 0x00) ||
      (bytes[0] === 0x4d &&
        bytes[1] === 0x4d &&
        bytes[2] === 0x00 &&
        bytes[3] === 0x2a))
  ) {
    return 'other-image';
  }
  if (
    bytes.length >= 12 &&
    readAscii(bytes, 4, 4) === 'ftyp' &&
    ISOBMFF_IMAGE_BRANDS.has(readAscii(bytes, 8, 4).toLowerCase())
  ) {
    return 'other-image';
  }
  if (
    bytes.length >= 14 &&
    bytes[0] === 0x42 &&
    bytes[1] === 0x4d &&
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
      2,
      true,
    ) === bytes.length
  ) {
    return 'other-image';
  }
  return undefined;
};

const hasImageExtension = (fileName: string): boolean => {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return false;
  return IMAGE_EXTENSIONS.has(fileName.slice(dot).toLowerCase());
};

const replaceFileExtension = (fileName: string, nextExt: string): string => {
  const dot = fileName.lastIndexOf('.');
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  return sanitizeFileName(`${stem}${nextExt}`);
};

const decodeBitmapFromImageFile = async (
  file: File,
): Promise<ImageBitmap | undefined> => {
  if (typeof createImageBitmap !== 'function') return undefined;
  try {
    return await createImageBitmap(file, {
      imageOrientation: 'from-image',
      colorSpaceConversion: 'default',
    });
  } catch {
    try {
      return await createImageBitmap(file);
    } catch {
      return undefined;
    }
  }
};

const canvasToBlob = (
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
): Promise<Blob | null> =>
  new Promise(resolve => {
    canvas.toBlob(resolve, mimeType, quality);
  });

const tryBakeJpegOrientation = async (
  file: File,
): Promise<Uint8Array | undefined> => {
  if (
    typeof createImageBitmap !== 'function' ||
    typeof document === 'undefined'
  ) {
    return undefined;
  }
  const canvas = document.createElement('canvas');
  const context =
    canvas.getContext('2d', { colorSpace: 'srgb' }) ?? canvas.getContext('2d');
  if (!context) return undefined;

  const bitmap = await decodeBitmapFromImageFile(file);
  if (!bitmap) return undefined;
  try {
    if (
      bitmap.width < 1 ||
      bitmap.height < 1 ||
      bitmap.width * bitmap.height > MAX_REENCODE_PIXELS
    ) {
      return undefined;
    }
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.92);
    if (!blob || blob.type !== 'image/jpeg') return undefined;
    return stripImageMetadata(new Uint8Array(await blob.arrayBuffer()));
  } catch {
    return undefined;
  } finally {
    bitmap.close();
  }
};

const reencodeOtherImage = async (
  file: File,
  sanitizedName: string,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; mimeType: string; name: string }> => {
  if (
    typeof createImageBitmap !== 'function' ||
    typeof document === 'undefined'
  ) {
    throw new Error(IMAGE_METADATA_STRIP_ERROR);
  }
  const canvas = document.createElement('canvas');
  const context =
    canvas.getContext('2d', { colorSpace: 'srgb' }) ?? canvas.getContext('2d');
  if (!context) {
    throw new Error(IMAGE_METADATA_STRIP_ERROR);
  }
  const heif = isHeifPhoto(file);
  const bitmap = heif
    ? await decodePhotoFile(file)
    : await decodeBitmapFromImageFile(file);
  if (!bitmap) {
    throw new Error(IMAGE_METADATA_STRIP_ERROR);
  }
  try {
    if (
      bitmap.width < 1 ||
      bitmap.height < 1 ||
      (!heif && bitmap.width * bitmap.height > MAX_REENCODE_PIXELS)
    ) {
      throw new Error(IMAGE_METADATA_STRIP_ERROR);
    }
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    // Keep full resolution for documents. A photographic HEIF expanded as
    // PNG can be larger than the entire file transfer allowance on mobile.
    const format = heif ? 'image/jpeg' : 'image/png';
    const blob = await canvasToBlob(canvas, format, heif ? 0.94 : undefined);
    if (blob?.type === format) {
      const stripped = stripImageMetadata(
        new Uint8Array(await blob.arrayBuffer()),
      );
      if (stripped.length >= 1 && stripped.length <= maxBytes) {
        return {
          bytes: stripped,
          mimeType: format,
          name: replaceFileExtension(sanitizedName, heif ? '.jpg' : '.png'),
        };
      }
    }

    const webpBlob = await canvasToBlob(canvas, 'image/webp', 0.9);
    if (webpBlob && webpBlob.type === 'image/webp') {
      const strippedWebp = stripImageMetadata(
        new Uint8Array(await webpBlob.arrayBuffer()),
      );
      if (strippedWebp.length >= 1 && strippedWebp.length <= maxBytes) {
        return {
          bytes: strippedWebp,
          mimeType: 'image/webp',
          name: replaceFileExtension(sanitizedName, '.webp'),
        };
      }
    }
    throw new Error(IMAGE_METADATA_STRIP_ERROR);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === IMAGE_METADATA_STRIP_ERROR
    ) {
      throw error;
    }
    throw new Error(IMAGE_METADATA_STRIP_ERROR);
  } finally {
    bitmap.close();
  }
};

const MAGIC_DEFAULT_MIME: Record<
  Exclude<DetectedImageMagic, 'other-image'>,
  string
> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

export const prepareLocalFile = async (
  file: File,
  maxBytes: number,
  kind?: FileKind,
): Promise<PreparedLocalFile> => {
  if (file.size < 1) {
    throw new Error('Impossibile inviare un file vuoto.');
  }
  if (file.size > maxBytes) {
    throw new Error(`File troppo grande: massimo ${formatFileSize(maxBytes)}.`);
  }
  const buffer = await file.arrayBuffer();
  const rawBytes = new Uint8Array(buffer);
  if (rawBytes.length < 1 || rawBytes.length > maxBytes) {
    throw new Error(`File troppo grande: massimo ${formatFileSize(maxBytes)}.`);
  }

  let name = sanitizeFileName(file.name);
  let mimeType = sanitizeFileMimeType(file.type);
  let bytes: Uint8Array = rawBytes;

  const detectedMagic = detectImageMagic(rawBytes);
  if (
    (kind === 'sticker' &&
      !(
        (detectedMagic === 'png' || detectedMagic === 'webp') &&
        mimeType === MAGIC_DEFAULT_MIME[detectedMagic]
      )) ||
    (kind === 'gif' &&
      mimeType !== 'video/mp4' &&
      (detectedMagic !== 'gif' || mimeType !== 'image/gif'))
  )
    throw new Error('Formato sticker o GIF non valido.');
  const looksLikeImage =
    detectedMagic !== undefined ||
    mimeType.startsWith('image/') ||
    hasImageExtension(name);

  if (looksLikeImage) {
    if (detectedMagic === 'jpeg') {
      const orientation = readJpegExifOrientation(rawBytes);
      let scrubbed: Uint8Array | undefined;
      if (orientation >= 2 && orientation <= 8) {
        scrubbed = await tryBakeJpegOrientation(file);
      }
      if (!scrubbed) {
        try {
          scrubbed = stripImageMetadata(rawBytes);
        } catch {
          throw new Error(IMAGE_METADATA_STRIP_ERROR);
        }
      }
      bytes = scrubbed;
      mimeType = MAGIC_DEFAULT_MIME.jpeg;
    } else if (
      detectedMagic === 'png' ||
      detectedMagic === 'webp' ||
      detectedMagic === 'gif'
    ) {
      try {
        bytes = stripImageMetadata(rawBytes);
      } catch {
        throw new Error(IMAGE_METADATA_STRIP_ERROR);
      }
      mimeType = MAGIC_DEFAULT_MIME[detectedMagic];
    } else {
      const reencoded = await reencodeOtherImage(file, name, maxBytes);
      bytes = reencoded.bytes;
      mimeType = reencoded.mimeType;
      name = reencoded.name;
    }

    if (bytes.length < 1 || bytes.length > maxBytes) {
      throw new Error(
        `File troppo grande: massimo ${formatFileSize(maxBytes)}.`,
      );
    }
  }

  return {
    name,
    mimeType,
    size: bytes.length,
    bytes,
  };
};

export const prepareFileAttachment = async (
  id: string,
  source: File,
  maxBytes: number,
  kind?: FileKind,
): Promise<{ id: string; meta: AllegatoFile; bytes: Uint8Array }> => {
  if (kind === 'sticker') maxBytes = Math.min(maxBytes, MAX_STICKER_BYTES);
  if (kind === 'gif') maxBytes = Math.min(maxBytes, MAX_GIF_BYTES);
  const { bytes, ...metadata } = await prepareLocalFile(source, maxBytes, kind);
  // An ordinary photo must never inherit the old picker's filename convention.
  if (!kind && metadata.mimeType.startsWith('image/'))
    kind =
      metadata.mimeType === 'image/gif' && bytes.length <= MAX_GIF_BYTES
        ? 'gif'
        : 'document';
  // Keep the 5.4 video representation in every manifest and history entry.
  const presentation =
    kind === 'gif' && metadata.mimeType === 'video/mp4'
      ? { kind: 'video', reaction: true }
      : { kind };
  const meta = parseAllegatoFile({ id, ...metadata, ...presentation });
  if (!meta || !(await validStickerContent(meta, bytes)))
    throw new Error('Formato o dimensioni del file non validi.');
  return { id, meta, bytes };
};

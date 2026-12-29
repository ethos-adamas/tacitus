import {
  MAX_FILE_BYTES,
  MAX_MESSAGE_LENGTH,
  isValidFileMimeType,
  isValidFileName,
  type AllegatoFile,
} from '../../domain/messaggi';
import { MAX_IMAGE_BYTES, MAX_IMAGES, validAlbumId } from '../album/album';

// Each encrypted block (including its 128-bit GCM tag) fits one HTTP request.
export const ATTACHMENT_BLOCK_BYTES = 1024 * 1024 - 16;
export const ATTACHMENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export type AttachmentBlock = { sha256: string; key: string; iv: string };
export type AttachmentDetails =
  { file: AllegatoFile; sizes?: never } | { sizes: number[]; file?: never };
export type AttachmentManifest = AttachmentDetails & {
  type: 'chat.attachment';
  id: string;
  blocks: AttachmentBlock[];
  caption: string;
};

export const attachmentSize = (media: AttachmentDetails): number =>
  media.file
    ? media.file.size
    : media.sizes.reduce((sum, size) => sum + size, 0);

const invalid = (): never => {
  throw new Error('Allegato non valido.');
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const partToken = (value: unknown, length: number): string =>
  typeof value === 'string' &&
  value.length === length &&
  /^[a-zA-Z0-9_-]+$/.test(value)
    ? value
    : invalid();

export const parseAttachmentManifest = (value: unknown): AttachmentManifest => {
  if (
    !isRecord(value) ||
    value.type !== 'chat.attachment' ||
    !validAlbumId(value.id)
  )
    return invalid();
  const { id, caption, file, sizes } = value;
  if (typeof caption !== 'string' || [...caption].length > MAX_MESSAGE_LENGTH)
    return invalid();
  let details: AttachmentDetails;
  if (isRecord(file) && sizes === undefined) {
    const { name, mimeType, size } = file;
    if (
      file.id !== id ||
      typeof name !== 'string' ||
      !isValidFileName(name) ||
      typeof mimeType !== 'string' ||
      !isValidFileMimeType(mimeType) ||
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > MAX_FILE_BYTES
    )
      return invalid();
    details = { file: { id, name, mimeType, size } };
  } else if (
    file === undefined &&
    Array.isArray(sizes) &&
    sizes.length > 0 &&
    sizes.length <= MAX_IMAGES
  ) {
    details = {
      sizes: sizes.map(size =>
        typeof size === 'number' &&
        Number.isSafeInteger(size) &&
        size >= 12 &&
        size <= MAX_IMAGE_BYTES
          ? size
          : invalid(),
      ),
    };
  } else return invalid();
  const required = Math.ceil(attachmentSize(details) / ATTACHMENT_BLOCK_BYTES);
  if (!Array.isArray(value.blocks) || value.blocks.length !== required)
    return invalid();
  const seen = new Set<string>();
  const blocks = value.blocks.map(block => {
    if (!isRecord(block)) return invalid();
    const sha256 = partToken(block.sha256, 43);
    if (seen.has(sha256)) return invalid();
    seen.add(sha256);
    return {
      sha256,
      key: partToken(block.key, 43),
      iv: partToken(block.iv, 16),
    };
  });
  return { type: 'chat.attachment', id, caption, blocks, ...details };
};

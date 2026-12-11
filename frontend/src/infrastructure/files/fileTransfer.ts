import {
  formatFileSize,
  isValidFileMimeType,
  isValidFileName,
  MAX_FILE_BYTES,
  sanitizeFileMimeType,
  sanitizeFileName,
} from '../../domain/messaggi';
import { base64UrlDecodedByteLength } from '../encoding/base64Url';

export const FILE_CHUNK_BYTES = 18_000;

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const validFileId = (id: unknown): id is string =>
  typeof id === 'string' && UUID_V4.test(id);

export type DirectFileFrame =
  | {
      type: 'file.offer';
      id: string;
      name: string;
      mimeType: string;
      size: number;
    }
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

  if (
    type === 'file.offer' &&
    'name' in item &&
    typeof item.name === 'string' &&
    isValidFileName(item.name) &&
    'mimeType' in item &&
    typeof item.mimeType === 'string' &&
    isValidFileMimeType(item.mimeType) &&
    'size' in item &&
    integer(item.size, 1, MAX_FILE_BYTES)
  ) {
    return {
      type,
      id,
      name: item.name,
      mimeType: item.mimeType,
      size: item.size,
    };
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

export const prepareLocalFile = async (
  file: File,
  maxBytes: number,
): Promise<PreparedLocalFile> => {
  if (file.size < 1) {
    throw new Error('Impossibile inviare un file vuoto.');
  }
  if (file.size > maxBytes) {
    throw new Error(`File troppo grande: massimo ${formatFileSize(maxBytes)}.`);
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 1 || bytes.length > maxBytes) {
    throw new Error(`File troppo grande: massimo ${formatFileSize(maxBytes)}.`);
  }
  return {
    name: sanitizeFileName(file.name),
    mimeType: sanitizeFileMimeType(file.type),
    size: bytes.length,
    bytes,
  };
};

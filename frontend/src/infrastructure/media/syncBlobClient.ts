import { MAX_IMAGE_BYTES, MAX_IMAGES, validateWebP } from '../album/album';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import { leggiMediaToken } from './mediaSessionToken';

export const SYNC_MEDIA_ENDPOINT = '/ws/media/sync';
export const MAX_SYNC_BLOB_BYTES = 5 * 1024 * 1024;
export const SYNC_BLOB_TTL_SECS = 7 * 24 * 60 * 60;

const AES_GCM_TAG_BYTES = 16;
export const MAX_SYNC_BLOB_PLAINTEXT_BYTES =
  MAX_SYNC_BLOB_BYTES - AES_GCM_TAG_BYTES;

const SYNC_KEY_BYTES = 32;
const SYNC_IV_BYTES = 12;
const SYNC_SHA256_BYTES = 32;

const SYNC_BLOB_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const SYNC_KEY_32B_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SYNC_IV_12B_PATTERN = /^[A-Za-z0-9_-]{16}$/;
const SYNC_SHA256_32B_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type SyncBlobClientOptions = {
  token?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
};

export type UploadedSyncBlob = {
  blobId: string;
  expiresAt: number;
  sizeBytes: number;
};

export type EncryptedSyncBlob = {
  ciphertext: Uint8Array;
  key: string;
  iv: string;
  sha256: string;
  sizeBytes: number;
};

export type SyncBlobCryptoParams = {
  key: string;
  iv: string;
  sha256: string;
};

export type UploadedEncryptedSyncBlob = UploadedSyncBlob & SyncBlobCryptoParams;

const toBuffer = (value: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'AbortError';

export const constantTimeBytesEqual = (
  first: Uint8Array,
  second: Uint8Array,
): boolean => {
  if (first.length !== second.length) return false;
  let diff = 0;
  for (let i = 0; i < first.length; i += 1) {
    diff |= first[i] ^ second[i];
  }
  return diff === 0;
};

export const computeSha256Base64Url = async (
  bytes: Uint8Array,
): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', toBuffer(bytes));
  return toBase64Url(new Uint8Array(digest));
};

const createSyncBlobHttpError = (message: string, status: number): Error => {
  const err = new Error(message) as Error & { status?: number };
  err.status = status;
  return err;
};

export const isSyncBlobNotFoundError = (error: unknown): boolean =>
  error instanceof Error &&
  ((error as Error & { status?: number }).status === 404 ||
    error.message === 'Contenuto sincronizzato scaduto o non più disponibile.');

const resolveMediaToken = (override?: string): string => {
  const token = (override ?? leggiMediaToken())?.trim();
  if (!token) {
    throw new Error(
      'Sessione media non attiva. Attendi la riconnessione e riprova.',
    );
  }
  return token;
};

const resolveFetch = (override?: typeof fetch): typeof fetch => {
  const fetchFn = override ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error(
      'Errore di rete durante la sincronizzazione dei contenuti.',
    );
  }
  return fetchFn;
};

const mapUploadHttpError = (status: number): Error => {
  switch (status) {
    case 400:
      return createSyncBlobHttpError(
        'Contenuto sincronizzato non valido.',
        400,
      );
    case 401:
    case 403:
      return createSyncBlobHttpError(
        'Sessione media scaduta o non autorizzata. Riprova tra qualche istante.',
        status,
      );
    case 413:
      return createSyncBlobHttpError(
        'Il contenuto sincronizzato supera il limite massimo (5 MB).',
        413,
      );
    case 429:
      return createSyncBlobHttpError(
        'Troppe richieste di sincronizzazione. Attendi un minuto e riprova.',
        429,
      );
    case 503:
      return createSyncBlobHttpError(
        'Servizio di sincronizzazione media temporaneamente non disponibile.',
        503,
      );
    default:
      return createSyncBlobHttpError(
        status >= 500
          ? 'Servizio di sincronizzazione media temporaneamente non disponibile.'
          : 'Caricamento del contenuto sincronizzato non riuscito.',
        status,
      );
  }
};

const mapDownloadHttpError = (status: number): Error => {
  switch (status) {
    case 404:
      return createSyncBlobHttpError(
        'Contenuto sincronizzato scaduto o non più disponibile.',
        404,
      );
    case 401:
    case 403:
      return createSyncBlobHttpError(
        'Sessione media scaduta o non autorizzata. Riprova tra qualche istante.',
        status,
      );
    case 429:
      return createSyncBlobHttpError(
        'Troppe richieste di sincronizzazione. Attendi un momento e riprova.',
        429,
      );
    case 503:
      return createSyncBlobHttpError(
        'Servizio di sincronizzazione media temporaneamente non disponibile.',
        503,
      );
    default:
      return createSyncBlobHttpError(
        status >= 500
          ? 'Servizio di sincronizzazione media temporaneamente non disponibile.'
          : 'Download del contenuto sincronizzato non riuscito.',
        status,
      );
  }
};

const parseUploadResponse = (
  payload: unknown,
  expectedSizeBytes: number,
): UploadedSyncBlob => {
  if (!isRecord(payload)) {
    throw new Error('Risposta del server non valida.');
  }
  const {
    blob_id: blobId,
    expires_at: expiresAt,
    size_bytes: sizeBytes,
  } = payload;
  if (
    typeof blobId !== 'string' ||
    !SYNC_BLOB_ID_PATTERN.test(blobId) ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt < 1 ||
    typeof sizeBytes !== 'number' ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    sizeBytes > MAX_SYNC_BLOB_BYTES ||
    sizeBytes !== expectedSizeBytes
  ) {
    throw new Error('Risposta del server non valida.');
  }
  return { blobId, expiresAt, sizeBytes };
};

export const encryptSyncBlob = async (
  plaintext: Uint8Array,
): Promise<EncryptedSyncBlob> => {
  if (plaintext.byteLength === 0) {
    throw new Error('Contenuto vuoto: impossibile cifrare il blob di sync.');
  }
  if (plaintext.byteLength + AES_GCM_TAG_BYTES > MAX_SYNC_BLOB_BYTES) {
    throw new Error(
      'Il contenuto sincronizzato supera la dimensione massima consentita.',
    );
  }

  const rawKey = crypto.getRandomValues(new Uint8Array(SYNC_KEY_BYTES));
  const ivBytes = crypto.getRandomValues(new Uint8Array(SYNC_IV_BYTES));
  const key = toBase64Url(rawKey);
  const iv = toBase64Url(ivBytes);

  try {
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      toBuffer(rawKey),
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    );
    const encryptedBuffer = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toBuffer(ivBytes) },
      cryptoKey,
      toBuffer(plaintext),
    );
    const ciphertext = new Uint8Array(encryptedBuffer);
    if (
      ciphertext.byteLength === 0 ||
      ciphertext.byteLength > MAX_SYNC_BLOB_BYTES
    ) {
      throw new Error(
        'Il contenuto sincronizzato supera la dimensione massima consentita.',
      );
    }
    const sha256 = await computeSha256Base64Url(ciphertext);
    return {
      ciphertext,
      key,
      iv,
      sha256,
      sizeBytes: ciphertext.byteLength,
    };
  } finally {
    rawKey.fill(0);
  }
};

export const decryptSyncBlob = async (
  ciphertext: Uint8Array,
  params: SyncBlobCryptoParams,
): Promise<Uint8Array> => {
  if (ciphertext.byteLength <= AES_GCM_TAG_BYTES) {
    throw new Error('Contenuto sincronizzato cifrato non valido.');
  }
  if (ciphertext.byteLength > MAX_SYNC_BLOB_BYTES) {
    throw new Error(
      'Il contenuto sincronizzato supera la dimensione massima consentita.',
    );
  }
  if (
    !SYNC_KEY_32B_PATTERN.test(params.key) ||
    !SYNC_IV_12B_PATTERN.test(params.iv) ||
    !SYNC_SHA256_32B_PATTERN.test(params.sha256)
  ) {
    throw new Error(
      'Parametri di cifratura del contenuto sincronizzato non validi.',
    );
  }

  const expectedDigest = fromBase64Url(params.sha256);
  const ivBytes = fromBase64Url(params.iv);
  const rawKey = fromBase64Url(params.key);
  if (
    expectedDigest.byteLength !== SYNC_SHA256_BYTES ||
    ivBytes.byteLength !== SYNC_IV_BYTES ||
    rawKey.byteLength !== SYNC_KEY_BYTES
  ) {
    rawKey.fill(0);
    throw new Error(
      'Parametri di cifratura del contenuto sincronizzato non validi.',
    );
  }

  try {
    const actualDigest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', toBuffer(ciphertext)),
    );
    if (!constantTimeBytesEqual(actualDigest, expectedDigest)) {
      throw new Error(
        'Verifica integrità del contenuto sincronizzato non riuscita.',
      );
    }

    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      toBuffer(rawKey),
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
    try {
      const plainBuffer = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: toBuffer(ivBytes) },
        cryptoKey,
        toBuffer(ciphertext),
      );
      return new Uint8Array(plainBuffer);
    } catch {
      throw new Error('Decifratura del contenuto sincronizzato non riuscita.');
    }
  } finally {
    rawKey.fill(0);
  }
};

export const uploadEncryptedSyncBlob = async (
  ciphertext: Uint8Array,
  options?: SyncBlobClientOptions,
): Promise<UploadedSyncBlob> => {
  if (ciphertext.byteLength < 1) {
    throw new Error('Contenuto cifrato vuoto.');
  }
  if (ciphertext.byteLength > MAX_SYNC_BLOB_BYTES) {
    throw new Error(
      'Il contenuto sincronizzato supera il limite massimo (5 MB).',
    );
  }

  const token = resolveMediaToken(options?.token);
  const fetchFn = resolveFetch(options?.fetchImpl);
  const body = new Uint8Array(ciphertext);

  let response: Response;
  try {
    response = await fetchFn(SYNC_MEDIA_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
      },
      body,
      signal: options?.signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new Error(
      'Errore di rete durante il caricamento del contenuto sincronizzato.',
    );
  }

  if (!response.ok) {
    throw mapUploadHttpError(response.status);
  }

  let parsedJson: unknown;
  try {
    parsedJson = await response.json();
  } catch {
    throw new Error('Risposta del server non valida.');
  }
  return parseUploadResponse(parsedJson, ciphertext.byteLength);
};

export const downloadEncryptedSyncBlob = async (
  blobId: string,
  options?: SyncBlobClientOptions,
): Promise<Uint8Array> => {
  if (!SYNC_BLOB_ID_PATTERN.test(blobId)) {
    throw new Error('Identificativo contenuto sincronizzato non valido.');
  }

  const token = resolveMediaToken(options?.token);
  const fetchFn = resolveFetch(options?.fetchImpl);

  let response: Response;
  try {
    response = await fetchFn(
      `${SYNC_MEDIA_ENDPOINT}/${encodeURIComponent(blobId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
        signal: options?.signal,
      },
    );
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new Error(
      'Errore di rete durante il download del contenuto sincronizzato.',
    );
  }

  if (!response.ok) {
    throw mapDownloadHttpError(response.status);
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await response.arrayBuffer();
  } catch {
    throw new Error('Dati del contenuto sincronizzato non leggibili.');
  }
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_SYNC_BLOB_BYTES) {
    throw new Error('Dimensione del contenuto sincronizzato non valida.');
  }
  return bytes;
};

export const encryptAndUploadSyncBlob = async (
  plaintext: Uint8Array,
  options?: SyncBlobClientOptions,
): Promise<UploadedEncryptedSyncBlob> => {
  const encrypted = await encryptSyncBlob(plaintext);
  const uploaded = await uploadEncryptedSyncBlob(encrypted.ciphertext, options);
  return {
    blobId: uploaded.blobId,
    expiresAt: uploaded.expiresAt,
    sizeBytes: uploaded.sizeBytes,
    key: encrypted.key,
    iv: encrypted.iv,
    sha256: encrypted.sha256,
  };
};

export const downloadAndDecryptSyncBlob = async (
  blobId: string,
  params: SyncBlobCryptoParams,
  options?: SyncBlobClientOptions,
): Promise<Uint8Array> => {
  const ciphertext = await downloadEncryptedSyncBlob(blobId, options);
  return decryptSyncBlob(ciphertext, params);
};

export const packAlbumImages = (images: readonly Uint8Array[]): Uint8Array => {
  if (images.length < 1 || images.length > MAX_IMAGES) {
    throw new Error('Album da impacchettare non valido.');
  }
  let totalBytes = 4;
  for (const img of images) {
    validateWebP(img);
    totalBytes += 4 + img.byteLength;
  }
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, images.length, false);
  let offset = 4;
  for (const img of images) {
    view.setUint32(offset, img.byteLength, false);
    offset += 4;
    out.set(img, offset);
    offset += img.byteLength;
  }
  return out;
};

export const unpackAlbumImages = (packed: Uint8Array): Uint8Array[] => {
  if (packed.byteLength < 8) {
    throw new Error('Pacchetto album sincronizzato non valido.');
  }
  const view = new DataView(
    packed.buffer,
    packed.byteOffset,
    packed.byteLength,
  );
  const count = view.getUint32(0, false);
  if (count < 1 || count > MAX_IMAGES) {
    throw new Error('Pacchetto album sincronizzato non valido.');
  }
  const images: Uint8Array[] = [];
  let offset = 4;
  for (let i = 0; i < count; i += 1) {
    if (offset + 4 > packed.byteLength) {
      throw new Error('Pacchetto album sincronizzato troncato.');
    }
    const len = view.getUint32(offset, false);
    offset += 4;
    if (len < 20 || len > MAX_IMAGE_BYTES || offset + len > packed.byteLength) {
      throw new Error('Pacchetto album sincronizzato non valido.');
    }
    const image = packed.slice(offset, offset + len);
    validateWebP(image);
    images.push(image);
    offset += len;
  }
  if (offset !== packed.byteLength) {
    throw new Error('Pacchetto album sincronizzato con dati in eccesso.');
  }
  return images;
};

import { MAX_VOICE_BLOB_BYTES } from '../../domain/messaggi';
import { leggiMediaToken } from './mediaSessionToken';

export const VOICE_MEDIA_ENDPOINT = '/ws/media/voice';

const VOICE_BLOB_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export type VoiceBlobClientOptions = {
  token?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
};

export type UploadedVoiceBlob = {
  blobId: string;
  expiresAt: number;
  sizeBytes: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'AbortError';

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
      'Errore di rete durante il trasferimento del messaggio vocale.',
    );
  }
  return fetchFn;
};

const mapUploadHttpError = (status: number): Error => {
  switch (status) {
    case 400:
      return new Error('Messaggio vocale non valido.');
    case 401:
    case 403:
      return new Error(
        'Sessione media scaduta o non autorizzata. Riprova tra qualche istante.',
      );
    case 413:
      return new Error('Il messaggio vocale è troppo grande (massimo 2 MB).');
    case 429:
      return new Error(
        'Hai inviato troppi messaggi vocali. Attendi un minuto e riprova.',
      );
    case 507:
      return new Error(
        'Archivio temporaneo dei messaggi vocali pieno. Riprova più tardi.',
      );
    case 503:
      return new Error(
        'Servizio messaggi vocali temporaneamente non disponibile. Riprova tra poco.',
      );
    default:
      if (status >= 500) {
        return new Error(
          'Servizio messaggi vocali temporaneamente non disponibile. Riprova tra poco.',
        );
      }
      return new Error('Caricamento del messaggio vocale non riuscito.');
  }
};

const mapDownloadHttpError = (status: number): Error => {
  switch (status) {
    case 404:
      return new Error('Messaggio vocale scaduto o non più disponibile.');
    case 401:
    case 403:
      return new Error(
        'Sessione media scaduta o non autorizzata. Riprova tra qualche istante.',
      );
    case 429:
      return new Error('Troppe richieste. Attendi un momento e riprova.');
    case 503:
      return new Error(
        'Servizio messaggi vocali temporaneamente non disponibile. Riprova tra poco.',
      );
    default:
      if (status >= 500) {
        return new Error(
          'Servizio messaggi vocali temporaneamente non disponibile. Riprova tra poco.',
        );
      }
      return new Error('Download del messaggio vocale non riuscito.');
  }
};

const parseUploadResponse = (
  payload: unknown,
  expectedSizeBytes: number,
): UploadedVoiceBlob => {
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
    !VOICE_BLOB_ID_PATTERN.test(blobId) ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt < 1 ||
    typeof sizeBytes !== 'number' ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    sizeBytes > MAX_VOICE_BLOB_BYTES ||
    sizeBytes !== expectedSizeBytes
  ) {
    throw new Error('Risposta del server non valida.');
  }
  return { blobId, expiresAt, sizeBytes };
};

export const uploadEncryptedVoiceBlob = async (
  ciphertext: Uint8Array,
  options?: VoiceBlobClientOptions,
): Promise<UploadedVoiceBlob> => {
  if (ciphertext.byteLength < 1) {
    throw new Error('Audio cifrato vuoto.');
  }
  if (ciphertext.byteLength > MAX_VOICE_BLOB_BYTES) {
    throw new Error('Il messaggio vocale è troppo grande (massimo 2 MB).');
  }

  const token = resolveMediaToken(options?.token);
  const fetchFn = resolveFetch(options?.fetchImpl);
  const body = new Uint8Array(ciphertext);

  let response: Response;
  try {
    response = await fetchFn(VOICE_MEDIA_ENDPOINT, {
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
      'Errore di rete durante il caricamento del messaggio vocale.',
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

export const downloadEncryptedVoiceBlob = async (
  blobId: string,
  options?: VoiceBlobClientOptions,
): Promise<Uint8Array> => {
  if (!VOICE_BLOB_ID_PATTERN.test(blobId)) {
    throw new Error('Identificativo messaggio vocale non valido.');
  }

  const token = resolveMediaToken(options?.token);
  const fetchFn = resolveFetch(options?.fetchImpl);

  let response: Response;
  try {
    response = await fetchFn(
      `${VOICE_MEDIA_ENDPOINT}/${encodeURIComponent(blobId)}`,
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
    throw new Error('Errore di rete durante il download del messaggio vocale.');
  }

  if (!response.ok) {
    throw mapDownloadHttpError(response.status);
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await response.arrayBuffer();
  } catch {
    throw new Error('Dati del messaggio vocale non leggibili.');
  }
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_VOICE_BLOB_BYTES) {
    throw new Error('Dimensione del messaggio vocale non valida.');
  }
  return bytes;
};

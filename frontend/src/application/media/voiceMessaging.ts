import {
  isValidVoiceMimeType,
  MAX_VOICE_DURATION_MS,
  MAX_VOICE_WAVEFORM_BARS,
  parseMessaggioVocale,
  type MessaggioVocale,
} from '../../domain/messaggi';
import { toBase64Url } from '../../infrastructure/encoding/base64Url';
import type { LocalIdentity } from '../../infrastructure/identity/localIdentityTypes';
import { leggiMediaToken } from '../../infrastructure/media/mediaSessionToken';
import {
  downloadEncryptedVoiceBlob,
  uploadEncryptedVoiceBlob,
  type VoiceBlobClientOptions,
} from '../../infrastructure/media/voiceBlobClient';
import {
  decryptVoiceBlob,
  encryptVoiceBlob,
} from '../../infrastructure/media/voiceCrypto';
import type { RecordedVoiceClip } from '../../infrastructure/media/voiceRecorder';
import {
  loadCachedVoiceBlob,
  saveCachedVoiceBlob,
} from '../../infrastructure/persistence/voiceCache';

const OFFLINE_BLOB_ID_BYTES = 32;

export type VoiceMessagingDeps = {
  encryptVoiceBlob?: typeof encryptVoiceBlob;
  decryptVoiceBlob?: typeof decryptVoiceBlob;
  uploadEncryptedVoiceBlob?: typeof uploadEncryptedVoiceBlob;
  downloadEncryptedVoiceBlob?: typeof downloadEncryptedVoiceBlob;
  loadCachedVoiceBlob?: typeof loadCachedVoiceBlob;
  saveCachedVoiceBlob?: typeof saveCachedVoiceBlob;
  leggiMediaToken?: typeof leggiMediaToken;
  isOnline?: () => boolean;
  generateOfflineBlobId?: () => string;
  clientOptions?: VoiceBlobClientOptions;
};

const defaultIsOnline = (): boolean =>
  typeof navigator === 'undefined' || navigator.onLine !== false;

const defaultGenerateOfflineBlobId = (): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(OFFLINE_BLOB_ID_BYTES)));

const validateRecordedClip = (clip: RecordedVoiceClip): void => {
  if (clip.bytes.byteLength === 0) {
    throw new Error('Audio vuoto: impossibile inviare il messaggio vocale.');
  }
  if (!isValidVoiceMimeType(clip.mimeType)) {
    throw new Error('Formato audio del messaggio vocale non valido.');
  }
  if (
    !Number.isSafeInteger(clip.durationMs) ||
    clip.durationMs < 1 ||
    clip.durationMs > MAX_VOICE_DURATION_MS
  ) {
    throw new Error('Durata del messaggio vocale non valida.');
  }
  if (
    !Array.isArray(clip.waveform) ||
    clip.waveform.length < 1 ||
    clip.waveform.length > MAX_VOICE_WAVEFORM_BARS ||
    clip.waveform.some(
      bar =>
        typeof bar !== 'number' ||
        !Number.isSafeInteger(bar) ||
        bar < 0 ||
        bar > 100,
    )
  ) {
    throw new Error('Onda acustica del messaggio vocale non valida.');
  }
};

const buildValidatedVoiceMeta = (params: {
  blobId: string;
  key: string;
  iv: string;
  sha256: string;
  mimeType: string;
  durationMs: number;
  sizeBytes: number;
  waveform: number[];
}): MessaggioVocale => {
  const parsed = parseMessaggioVocale(params);
  if (!parsed) {
    throw new Error('Metadati del messaggio vocale non validi.');
  }
  return parsed;
};

const bestEffortSaveCache = async (
  saveFn: typeof saveCachedVoiceBlob,
  identity: LocalIdentity,
  blobId: string,
  plaintext: Uint8Array,
): Promise<void> => {
  try {
    await saveFn(identity, blobId, plaintext);
  } catch {
    // Local cache write is best-effort and must not fail messaging or playback.
  }
};

export const prepareAndUploadVoiceMessage = async (
  identity: LocalIdentity,
  clip: RecordedVoiceClip,
  deps?: VoiceMessagingDeps,
): Promise<MessaggioVocale> => {
  validateRecordedClip(clip);

  const encryptFn = deps?.encryptVoiceBlob ?? encryptVoiceBlob;
  const uploadFn = deps?.uploadEncryptedVoiceBlob ?? uploadEncryptedVoiceBlob;
  const saveCacheFn = deps?.saveCachedVoiceBlob ?? saveCachedVoiceBlob;

  const encrypted = await encryptFn(clip.bytes);
  const uploaded = await uploadFn(encrypted.ciphertext, deps?.clientOptions);

  const vocale = buildValidatedVoiceMeta({
    blobId: uploaded.blobId,
    key: encrypted.key,
    iv: encrypted.iv,
    sha256: encrypted.sha256,
    mimeType: clip.mimeType,
    durationMs: clip.durationMs,
    sizeBytes: uploaded.sizeBytes,
    waveform: clip.waveform,
  });

  await bestEffortSaveCache(saveCacheFn, identity, vocale.blobId, clip.bytes);
  return vocale;
};

export const prepareSavedVoiceMessage = async (
  identity: LocalIdentity,
  clip: RecordedVoiceClip,
  deps?: VoiceMessagingDeps,
): Promise<MessaggioVocale> => {
  validateRecordedClip(clip);

  const encryptFn = deps?.encryptVoiceBlob ?? encryptVoiceBlob;
  const uploadFn = deps?.uploadEncryptedVoiceBlob ?? uploadEncryptedVoiceBlob;
  const saveCacheFn = deps?.saveCachedVoiceBlob ?? saveCachedVoiceBlob;
  const readToken = deps?.leggiMediaToken ?? leggiMediaToken;
  const isOnline = deps?.isOnline ?? defaultIsOnline;
  const generateOfflineBlobId =
    deps?.generateOfflineBlobId ?? defaultGenerateOfflineBlobId;

  const encrypted = await encryptFn(clip.bytes);
  const token = (deps?.clientOptions?.token ?? readToken())?.trim();

  let blobId: string;
  let sizeBytes = encrypted.sizeBytes;

  if (isOnline() && token) {
    try {
      const uploaded = await uploadFn(
        encrypted.ciphertext,
        deps?.clientOptions,
      );
      blobId = uploaded.blobId;
      sizeBytes = uploaded.sizeBytes;
    } catch {
      blobId = generateOfflineBlobId();
    }
  } else {
    blobId = generateOfflineBlobId();
  }

  const vocale = buildValidatedVoiceMeta({
    blobId,
    key: encrypted.key,
    iv: encrypted.iv,
    sha256: encrypted.sha256,
    mimeType: clip.mimeType,
    durationMs: clip.durationMs,
    sizeBytes,
    waveform: clip.waveform,
  });

  await bestEffortSaveCache(saveCacheFn, identity, vocale.blobId, clip.bytes);
  return vocale;
};

export const loadAndDecryptVoiceMessage = async (
  identity: LocalIdentity,
  vocale: MessaggioVocale,
  deps?: VoiceMessagingDeps,
): Promise<Uint8Array> => {
  const validated = parseMessaggioVocale(vocale);
  if (!validated) {
    throw new Error('Metadati del messaggio vocale non validi.');
  }

  const loadCacheFn = deps?.loadCachedVoiceBlob ?? loadCachedVoiceBlob;
  const downloadFn =
    deps?.downloadEncryptedVoiceBlob ?? downloadEncryptedVoiceBlob;
  const decryptFn = deps?.decryptVoiceBlob ?? decryptVoiceBlob;
  const saveCacheFn = deps?.saveCachedVoiceBlob ?? saveCachedVoiceBlob;

  let cached: Uint8Array | undefined;
  try {
    cached = await loadCacheFn(identity, validated.blobId);
  } catch {
    cached = undefined;
  }
  if (cached && cached.byteLength > 0) {
    return cached;
  }

  const ciphertext = await downloadFn(validated.blobId, deps?.clientOptions);
  const plaintext = await decryptFn(ciphertext, validated);
  await bestEffortSaveCache(saveCacheFn, identity, validated.blobId, plaintext);
  return plaintext;
};

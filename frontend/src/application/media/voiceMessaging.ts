import {
  isValidVoiceMimeType,
  MAX_VOICE_DURATION_MS,
  MAX_VOICE_WAVEFORM_BARS,
  parseMessaggioVocale,
  type MessaggioVocale,
} from '../../domain/messaggi';
import { toBase64Url } from '../../infrastructure/encoding/base64Url';
import type { LocalIdentity } from '../../infrastructure/identity/localIdentityTypes';
import {
  announceLocalSyncedAsset,
  requestMissingSyncedAsset,
} from '../../infrastructure/media/assetSyncBridge';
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
const MAX_PENDING_SAVED_VOICE_UPLOADS = 200;
const VOICE_NOT_FOUND_MESSAGE =
  'Messaggio vocale scaduto o non più disponibile.';

type PendingSavedVoiceEntry = {
  identity: LocalIdentity;
  scopeId: string;
};

const pendingSavedVoiceUploads = new Map<string, PendingSavedVoiceEntry>();
let onlineRetryListenerAttached = false;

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
  scopeId?: string;
  requestMissingSyncedAsset?: typeof requestMissingSyncedAsset;
  announceLocalSyncedAsset?: typeof announceLocalSyncedAsset;
};

const isVoiceNotFoundError = (error: unknown): boolean =>
  error instanceof Error &&
  ((error as Error & { status?: number }).status === 404 ||
    error.message === VOICE_NOT_FOUND_MESSAGE);

const detachOnlineRetryListener = (): void => {
  if (!onlineRetryListenerAttached) return;
  onlineRetryListenerAttached = false;
  if (
    typeof window !== 'undefined' &&
    typeof window.removeEventListener === 'function'
  ) {
    window.removeEventListener('online', handleWindowOnlineForSavedVoice);
  }
};

const handleWindowOnlineForSavedVoice = (): void => {
  const entries = [...pendingSavedVoiceUploads.values()];
  if (entries.length === 0) {
    detachOnlineRetryListener();
    return;
  }
  const seenIdentities = new Map<string, LocalIdentity>();
  for (const entry of entries) {
    seenIdentities.set(entry.identity.tacitusId, entry.identity);
  }
  for (const identity of seenIdentities.values()) {
    void flushPendingSavedVoiceUploads(identity);
  }
};

const enqueuePendingSavedVoiceUpload = (
  identity: LocalIdentity,
  blobId: string,
  scopeId: string,
): void => {
  if (
    !pendingSavedVoiceUploads.has(blobId) &&
    pendingSavedVoiceUploads.size >= MAX_PENDING_SAVED_VOICE_UPLOADS
  ) {
    const oldest = pendingSavedVoiceUploads.keys().next().value;
    if (oldest !== undefined) {
      pendingSavedVoiceUploads.delete(oldest);
    }
  }
  pendingSavedVoiceUploads.set(blobId, { identity, scopeId });
  if (
    !onlineRetryListenerAttached &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    onlineRetryListenerAttached = true;
    window.addEventListener('online', handleWindowOnlineForSavedVoice);
  }
};

export const getPendingSavedVoiceUploadIds = (): string[] =>
  Array.from(pendingSavedVoiceUploads.keys());

export const clearPendingSavedVoiceUploads = (): void => {
  pendingSavedVoiceUploads.clear();
  detachOnlineRetryListener();
};

export const flushPendingSavedVoiceUploads = async (
  identity: LocalIdentity,
  deps?: Pick<
    VoiceMessagingDeps,
    | 'leggiMediaToken'
    | 'isOnline'
    | 'announceLocalSyncedAsset'
    | 'clientOptions'
  >,
): Promise<number> => {
  const isOnline = deps?.isOnline ?? defaultIsOnline;
  const readToken = deps?.leggiMediaToken ?? leggiMediaToken;
  const announceFn = deps?.announceLocalSyncedAsset ?? announceLocalSyncedAsset;

  const token = (deps?.clientOptions?.token ?? readToken())?.trim();
  if (!isOnline() || !token) return 0;

  let flushed = 0;
  for (const [blobId, entry] of [...pendingSavedVoiceUploads.entries()]) {
    if (entry.identity.tacitusId !== identity.tacitusId) continue;
    if (pendingSavedVoiceUploads.get(blobId) !== entry) continue;
    try {
      // The coordinator reads the cache once it has a peer. Connectivity alone
      // does not imply the relay or the device directory is ready.
      const sent = await announceFn('voice', entry.scopeId, blobId);
      if (!sent || pendingSavedVoiceUploads.get(blobId) !== entry) continue;
      pendingSavedVoiceUploads.delete(blobId);
      flushed += 1;
    } catch {
      // Keep queued for a subsequent retry when connectivity stabilizes.
    }
  }
  if (pendingSavedVoiceUploads.size === 0) {
    detachOnlineRetryListener();
  }
  return flushed;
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

export class VoiceUploadError extends Error {}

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
  deps?.clientOptions?.signal?.throwIfAborted();
  const uploaded = await uploadFn(
    encrypted.ciphertext,
    deps?.clientOptions,
  ).catch((reason: unknown) => {
    throw new VoiceUploadError(
      reason instanceof Error
        ? reason.message
        : 'Caricamento del messaggio vocale non riuscito.',
      { cause: reason },
    );
  });

  deps?.clientOptions?.signal?.throwIfAborted();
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
  let uploadedRemotely = false;

  if (isOnline() && token) {
    try {
      const uploaded = await uploadFn(
        encrypted.ciphertext,
        deps?.clientOptions,
      );
      blobId = uploaded.blobId;
      sizeBytes = uploaded.sizeBytes;
      uploadedRemotely = true;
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

  if (!uploadedRemotely) {
    await saveCacheFn(identity, vocale.blobId, clip.bytes, { strict: true });
    enqueuePendingSavedVoiceUpload(
      identity,
      vocale.blobId,
      deps?.scopeId ?? identity.tacitusId,
    );
  } else {
    await bestEffortSaveCache(saveCacheFn, identity, vocale.blobId, clip.bytes);
  }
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
  const requestMissingFn =
    deps?.requestMissingSyncedAsset ?? requestMissingSyncedAsset;
  const scopeId = deps?.scopeId ?? identity.tacitusId;

  let cached: Uint8Array | undefined;
  try {
    cached = await loadCacheFn(identity, validated.blobId);
  } catch {
    cached = undefined;
  }
  if (cached && cached.byteLength > 0) {
    return cached;
  }

  try {
    const ciphertext = await downloadFn(validated.blobId, deps?.clientOptions);
    const plaintext = await decryptFn(ciphertext, validated);
    await bestEffortSaveCache(
      saveCacheFn,
      identity,
      validated.blobId,
      plaintext,
    );
    return plaintext;
  } catch (error) {
    if (!isVoiceNotFoundError(error)) {
      throw error;
    }
    const recovered = await requestMissingFn(
      'voice',
      scopeId,
      validated.blobId,
    ).catch(() => false);
    if (recovered) {
      let syncedCached: Uint8Array | undefined;
      try {
        syncedCached = await loadCacheFn(identity, validated.blobId);
      } catch {
        syncedCached = undefined;
      }
      if (syncedCached && syncedCached.byteLength > 0) {
        return syncedCached;
      }
    }
    throw error;
  }
};

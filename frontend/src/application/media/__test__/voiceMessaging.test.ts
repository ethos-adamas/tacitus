import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_VOICE_DURATION_MS,
  parseMessaggioVocale,
  type MessaggioVocale,
} from '../../../domain/messaggi';
import { parseTacitusId } from '../../../domain/tacitusId';
import type { LocalIdentity } from '../../../infrastructure/identity/localIdentityTypes';
import { encryptVoiceBlob } from '../../../infrastructure/media/voiceCrypto';
import type { RecordedVoiceClip } from '../../../infrastructure/media/voiceRecorder';
import {
  resetVoiceCacheConnection,
  saveCachedVoiceBlob as realSaveCachedVoiceBlob,
} from '../../../infrastructure/persistence/voiceCache';
import {
  clearPendingSavedVoiceUploads,
  flushPendingSavedVoiceUploads,
  getPendingSavedVoiceUploadIds,
  loadAndDecryptVoiceMessage,
  prepareAndUploadVoiceMessage,
  prepareSavedVoiceMessage,
} from '../voiceMessaging';

const createTestIdentity = async (): Promise<LocalIdentity> => {
  const storageKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  const signingPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  );
  return {
    provider: 'browser',
    nickname: 'alice',
    tacitusId: parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB'),
    publicKey: new Uint8Array(65).fill(4),
    privateKey: signingPair.privateKey,
    storageKey,
  };
};

const createSampleClip = (): RecordedVoiceClip => ({
  bytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]),
  mimeType: 'audio/webm;codecs=opus',
  durationMs: 3_400,
  waveform: [12, 34, 78, 95, 60, 22],
});

describe('voiceMessaging', () => {
  afterEach(() => {
    clearPendingSavedVoiceUploads();
    resetVoiceCacheConnection();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  it('cifra il clip audio, carica il ciphertext, salva in cache locale e restituisce un MessaggioVocale valido', async () => {
    // Given
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    let uploadedCiphertext: Uint8Array | undefined;
    const uploadEncryptedVoiceBlob = vi.fn(async (ciphertext: Uint8Array) => {
      uploadedCiphertext = new Uint8Array(ciphertext);
      return {
        blobId: 'server_blob_id_0123456789abcdef',
        expiresAt: 1_900_000_000,
        sizeBytes: ciphertext.byteLength,
      };
    });
    const saveCachedVoiceBlob = vi.fn(async () => undefined);

    // When
    const vocale = await prepareAndUploadVoiceMessage(identity, clip, {
      uploadEncryptedVoiceBlob,
      saveCachedVoiceBlob,
    });

    // Then
    expect(parseMessaggioVocale(vocale)).toEqual(vocale);
    expect(vocale.blobId).toBe('server_blob_id_0123456789abcdef');
    expect(vocale.mimeType).toBe(clip.mimeType);
    expect(vocale.durationMs).toBe(clip.durationMs);
    expect(vocale.waveform).toEqual(clip.waveform);
    expect(uploadedCiphertext).toBeDefined();
    expect(uploadedCiphertext!.byteLength).toBe(vocale.sizeBytes);
    expect(Array.from(uploadedCiphertext!)).not.toEqual(Array.from(clip.bytes));
    expect(saveCachedVoiceBlob).toHaveBeenCalledWith(
      identity,
      vocale.blobId,
      clip.bytes,
    );
  });

  it('non fallisce l’invio se il salvataggio best-effort in voiceCache genera un errore', async () => {
    // Given
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    const uploadEncryptedVoiceBlob = vi.fn(async (ciphertext: Uint8Array) => ({
      blobId: 'server_blob_id_0123456789abcdef',
      expiresAt: 1_900_000_000,
      sizeBytes: ciphertext.byteLength,
    }));
    const saveCachedVoiceBlob = vi
      .fn()
      .mockRejectedValue(new Error('QuotaExceededError'));

    // When
    const vocale = await prepareAndUploadVoiceMessage(identity, clip, {
      uploadEncryptedVoiceBlob,
      saveCachedVoiceBlob,
    });

    // Then
    expect(vocale.blobId).toBe('server_blob_id_0123456789abcdef');
    expect(saveCachedVoiceBlob).toHaveBeenCalledTimes(1);
  });

  it('rifiuta metadati clip non validi prima di tentare cifratura o upload', async () => {
    // Given
    const identity = await createTestIdentity();
    const uploadEncryptedVoiceBlob = vi.fn();

    // When / Then
    await expect(
      prepareAndUploadVoiceMessage(
        identity,
        {
          ...createSampleClip(),
          durationMs: MAX_VOICE_DURATION_MS + 1,
        },
        { uploadEncryptedVoiceBlob },
      ),
    ).rejects.toThrow('Durata del messaggio vocale non valida.');
    expect(uploadEncryptedVoiceBlob).not.toHaveBeenCalled();
  });

  it('prepareSavedVoiceMessage carica sul server quando online con media token per consentire la riproduzione ai dispositivi collegati', async () => {
    // Given
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    const uploadEncryptedVoiceBlob = vi.fn(async (ciphertext: Uint8Array) => ({
      blobId: 'saved_online_blob_0123456789abcd',
      expiresAt: 1_900_000_000,
      sizeBytes: ciphertext.byteLength,
    }));
    const saveCachedVoiceBlob = vi.fn(async () => undefined);

    // When
    const vocale = await prepareSavedVoiceMessage(identity, clip, {
      isOnline: () => true,
      leggiMediaToken: () => 'valid-media-token',
      uploadEncryptedVoiceBlob,
      saveCachedVoiceBlob,
    });

    // Then
    expect(uploadEncryptedVoiceBlob).toHaveBeenCalledTimes(1);
    expect(vocale.blobId).toBe('saved_online_blob_0123456789abcd');
    expect(saveCachedVoiceBlob).toHaveBeenCalledWith(
      identity,
      'saved_online_blob_0123456789abcd',
      clip.bytes,
    );
  });

  it('prepareSavedVoiceMessage funziona al 100% offline generando un blobId base64url casuale da 32 byte e salvando in cache locale', async () => {
    // Given
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    const uploadEncryptedVoiceBlob = vi.fn();
    const saveCachedVoiceBlob = vi.fn(async () => undefined);

    // When
    const vocale = await prepareSavedVoiceMessage(identity, clip, {
      isOnline: () => false,
      leggiMediaToken: () => undefined,
      uploadEncryptedVoiceBlob,
      saveCachedVoiceBlob,
    });

    // Then
    expect(uploadEncryptedVoiceBlob).not.toHaveBeenCalled();
    expect(vocale.blobId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(parseMessaggioVocale(vocale)).toEqual(vocale);
    expect(saveCachedVoiceBlob).toHaveBeenCalledWith(
      identity,
      vocale.blobId,
      clip.bytes,
      { strict: true },
    );
  });

  it('prepareSavedVoiceMessage ripiega su un blobId locale se l’upload fallisce temporaneamente', async () => {
    // Given
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    const uploadEncryptedVoiceBlob = vi
      .fn()
      .mockRejectedValue(new Error('Errore di rete'));
    const saveCachedVoiceBlob = vi.fn(async () => undefined);

    // When
    const vocale = await prepareSavedVoiceMessage(identity, clip, {
      isOnline: () => true,
      leggiMediaToken: () => 'valid-token',
      uploadEncryptedVoiceBlob,
      saveCachedVoiceBlob,
    });

    // Then
    expect(uploadEncryptedVoiceBlob).toHaveBeenCalledTimes(1);
    expect(vocale.blobId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(saveCachedVoiceBlob).toHaveBeenCalledWith(
      identity,
      vocale.blobId,
      clip.bytes,
      { strict: true },
    );
  });

  it('loadAndDecryptVoiceMessage restituisce subito i byte dalla cache locale senza chiamare la rete (replay offline anche dopo TTL)', async () => {
    // Given
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    const encrypted = await encryptVoiceBlob(clip.bytes);
    const vocale: MessaggioVocale = {
      blobId: 'cached_blob_id_0123456789abcdef0',
      key: encrypted.key,
      iv: encrypted.iv,
      sha256: encrypted.sha256,
      mimeType: clip.mimeType,
      durationMs: clip.durationMs,
      sizeBytes: encrypted.sizeBytes,
      waveform: clip.waveform,
    };
    const loadCachedVoiceBlob = vi.fn(async () => new Uint8Array(clip.bytes));
    const downloadEncryptedVoiceBlob = vi.fn();
    const saveCachedVoiceBlob = vi.fn();

    // When
    const bytes = await loadAndDecryptVoiceMessage(identity, vocale, {
      loadCachedVoiceBlob,
      downloadEncryptedVoiceBlob,
      saveCachedVoiceBlob,
    });

    // Then
    expect(Array.from(bytes)).toEqual(Array.from(clip.bytes));
    expect(loadCachedVoiceBlob).toHaveBeenCalledWith(identity, vocale.blobId);
    expect(downloadEncryptedVoiceBlob).not.toHaveBeenCalled();
    expect(saveCachedVoiceBlob).not.toHaveBeenCalled();
  });

  it('loadAndDecryptVoiceMessage scarica, verifica SHA-256, decifra e popola la cache locale in caso di cache miss', async () => {
    // Given
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    const encrypted = await encryptVoiceBlob(clip.bytes);
    const vocale: MessaggioVocale = {
      blobId: 'remote_blob_id_0123456789abcdef0',
      key: encrypted.key,
      iv: encrypted.iv,
      sha256: encrypted.sha256,
      mimeType: clip.mimeType,
      durationMs: clip.durationMs,
      sizeBytes: encrypted.sizeBytes,
      waveform: clip.waveform,
    };
    const loadCachedVoiceBlob = vi.fn(async () => undefined);
    const downloadEncryptedVoiceBlob = vi.fn(async () => encrypted.ciphertext);
    const saveCachedVoiceBlob = vi.fn(async () => undefined);

    // When
    const bytes = await loadAndDecryptVoiceMessage(identity, vocale, {
      loadCachedVoiceBlob,
      downloadEncryptedVoiceBlob,
      saveCachedVoiceBlob,
    });

    // Then
    expect(Array.from(bytes)).toEqual(Array.from(clip.bytes));
    expect(downloadEncryptedVoiceBlob).toHaveBeenCalledWith(
      vocale.blobId,
      undefined,
    );
    expect(saveCachedVoiceBlob).toHaveBeenCalledWith(
      identity,
      vocale.blobId,
      bytes,
    );
  });

  it('loadAndDecryptVoiceMessage rifiuta ciphertext manomesso senza sporcare la cache locale', async () => {
    // Given
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    const encrypted = await encryptVoiceBlob(clip.bytes);
    const tampered = new Uint8Array(encrypted.ciphertext);
    tampered[0] ^= 0xff;
    const vocale: MessaggioVocale = {
      blobId: 'tampered_blob_0123456789abcdef01',
      key: encrypted.key,
      iv: encrypted.iv,
      sha256: encrypted.sha256,
      mimeType: clip.mimeType,
      durationMs: clip.durationMs,
      sizeBytes: encrypted.sizeBytes,
      waveform: clip.waveform,
    };
    const saveCachedVoiceBlob = vi.fn();

    // When / Then
    await expect(
      loadAndDecryptVoiceMessage(identity, vocale, {
        loadCachedVoiceBlob: async () => undefined,
        downloadEncryptedVoiceBlob: async () => tampered,
        saveCachedVoiceBlob,
      }),
    ).rejects.toThrow('Verifica integrità del messaggio vocale non riuscita.');
    expect(saveCachedVoiceBlob).not.toHaveBeenCalled();
  });

  it('prepareSavedVoiceMessage accoda i vocali salvati offline per il retry quando il dispositivo torna online', async () => {
    // Given
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    const saveCachedVoiceBlob = vi.fn();
    const announceLocalSyncedAsset = vi.fn(async () => true);

    // When: salvato offline
    const vocale = await prepareSavedVoiceMessage(identity, clip, {
      isOnline: () => false,
      leggiMediaToken: () => undefined,
      saveCachedVoiceBlob,
    });

    // Then: accodato nella lista retry pendente
    expect(getPendingSavedVoiceUploadIds()).toContain(vocale.blobId);
    expect(saveCachedVoiceBlob).toHaveBeenCalledWith(
      identity,
      vocale.blobId,
      clip.bytes,
      { strict: true },
    );

    // When la rete torna prima del coordinatore di sincronizzazione
    const online = {
      isOnline: () => true,
      leggiMediaToken: () => 'fresh-media-token',
    };
    expect(await flushPendingSavedVoiceUploads(identity, online)).toBe(0);
    expect(getPendingSavedVoiceUploadIds()).toEqual([vocale.blobId]);

    // When la sincronizzazione è pronta
    const flushed = await flushPendingSavedVoiceUploads(identity, {
      ...online,
      announceLocalSyncedAsset,
    });

    // Then: annunciato via sync asset bridge e rimosso dalla coda pendente
    expect(flushed).toBe(1);
    expect(announceLocalSyncedAsset).toHaveBeenCalledWith(
      'voice',
      identity.tacitusId,
      vocale.blobId,
    );
    expect(getPendingSavedVoiceUploadIds()).toEqual([]);
  });

  it('interrompe il tentativo sui vocali rimasti se la sessione viene bloccata', async () => {
    // Given
    const identity = await createTestIdentity();
    const offline = { isOnline: () => false, saveCachedVoiceBlob: vi.fn() };
    const clip = createSampleClip();
    await prepareSavedVoiceMessage(identity, clip, offline);
    await prepareSavedVoiceMessage(identity, clip, offline);
    const announce = vi.fn(async () => {
      clearPendingSavedVoiceUploads();
      return true;
    });

    // When
    const flushed = await flushPendingSavedVoiceUploads(identity, {
      isOnline: () => true,
      leggiMediaToken: () => 'token',
      announceLocalSyncedAsset: announce,
    });

    // Then
    expect(announce).toHaveBeenCalledTimes(1);
    expect(flushed).toBe(0);
    expect(getPendingSavedVoiceUploadIds()).toEqual([]);
  });

  it('loadAndDecryptVoiceMessage su 404 (scaduto >7g o offline) richiede il vocale P2P via requestMissingSyncedAsset e rilegge da voiceCache', async () => {
    // Given
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    const encrypted = await encryptVoiceBlob(clip.bytes);
    const vocale: MessaggioVocale = {
      blobId: 'expired_voice_blob_0123456789abc',
      key: encrypted.key,
      iv: encrypted.iv,
      sha256: encrypted.sha256,
      mimeType: clip.mimeType,
      durationMs: clip.durationMs,
      sizeBytes: encrypted.sizeBytes,
      waveform: clip.waveform,
    };
    let inCache: Uint8Array | undefined;
    const loadCachedVoiceBlob = vi.fn(async () => inCache);
    const downloadEncryptedVoiceBlob = vi.fn(async () => {
      throw new Error('Messaggio vocale scaduto o non più disponibile.');
    });
    const requestMissingSyncedAsset = vi.fn(async () => {
      inCache = new Uint8Array(clip.bytes);
      return true;
    });

    // When
    const bytes = await loadAndDecryptVoiceMessage(identity, vocale, {
      scopeId: identity.tacitusId,
      loadCachedVoiceBlob,
      downloadEncryptedVoiceBlob,
      requestMissingSyncedAsset,
    });

    // Then: ha invocato requestMissingSyncedAsset e recuperato l'audio dalla cache locale popolata dal peer
    expect(requestMissingSyncedAsset).toHaveBeenCalledWith(
      'voice',
      identity.tacitusId,
      vocale.blobId,
    );
    expect(Array.from(bytes)).toEqual(Array.from(clip.bytes));
  });

  it('prepareSavedVoiceMessage propaga gli errori di salvataggio in cache locale quando offline (!uploadedRemotely) evitando note vocali fantasma non riproducibili', async () => {
    // Given: dispositivo offline e cache IndexedDB che fallisce con QuotaExceededError
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    const saveCachedVoiceBlob = vi
      .fn()
      .mockRejectedValue(
        new DOMException('Quota exceeded', 'QuotaExceededError'),
      );

    // When / Then: l'errore viene propagato e nessun upload pendente fantasma viene accodato
    await expect(
      prepareSavedVoiceMessage(identity, clip, {
        isOnline: () => false,
        leggiMediaToken: () => undefined,
        saveCachedVoiceBlob,
      }),
    ).rejects.toThrow('Quota exceeded');
    expect(getPendingSavedVoiceUploadIds()).toEqual([]);
  });

  it('prepareSavedVoiceMessage con la vera saveCachedVoiceBlob propaga l errore di una scrittura IndexedDB fallita in modalità strict (B4)', async () => {
    // Given: un IndexedDB simulato in cui ogni transazione readwrite su blobs abortisce con QuotaExceededError
    const identity = await createTestIdentity();
    const clip = createSampleClip();
    const makeRequest = <T>(value: T): IDBRequest<T> => {
      const req: { result?: T; onsuccess?: () => void } = {};
      queueMicrotask(() => {
        req.result = value;
        req.onsuccess?.();
      });
      return req as unknown as IDBRequest<T>;
    };
    const failingIndexedDb = {
      open: () => {
        const openReq: {
          result?: unknown;
          onupgradeneeded?: () => void;
          onsuccess?: () => void;
        } = {};
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => undefined,
          close: () => undefined,
          transaction: (_name: string, mode?: IDBTransactionMode) => {
            const tx: {
              error?: DOMException | null;
              oncomplete?: () => void;
              onabort?: () => void;
              objectStore: () => unknown;
            } = {
              objectStore: () => ({
                get: () => makeRequest(undefined),
                getAllKeys: () => makeRequest([]),
                put: () => {
                  tx.error = new DOMException(
                    'Quota exceeded',
                    'QuotaExceededError',
                  );
                  queueMicrotask(() => tx.onabort?.());
                },
                delete: () => undefined,
              }),
            };
            void mode;
            return tx;
          },
        };
        openReq.result = db;
        queueMicrotask(() => {
          openReq.onupgradeneeded?.();
          openReq.onsuccess?.();
        });
        return openReq;
      },
    };
    vi.stubGlobal('indexedDB', failingIndexedDb);

    // When / Then: usando la vera saveCachedVoiceBlob senza mock, il fallimento IDB si propaga e nulla viene accodato
    await expect(
      prepareSavedVoiceMessage(identity, clip, {
        isOnline: () => false,
        leggiMediaToken: () => undefined,
        saveCachedVoiceBlob: realSaveCachedVoiceBlob,
      }),
    ).rejects.toThrow('Quota exceeded');
    expect(getPendingSavedVoiceUploadIds()).toEqual([]);
  });
});

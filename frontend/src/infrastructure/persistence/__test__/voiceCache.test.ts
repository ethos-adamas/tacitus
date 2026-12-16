import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import type { LocalIdentity } from '../../identity/localIdentityTypes';
import {
  clearCachedVoiceBlobs,
  loadCachedVoiceBlob,
  MAX_CACHED_VOICE_BLOBS,
  MAX_CACHED_VOICE_BYTES,
  resetVoiceCacheConnection,
  saveCachedVoiceBlob,
  VOICE_CACHE_STORE,
  type CachedVoiceRecord,
} from '../voiceCache';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');

const createTestIdentity = async (
  tacitusId = ALICE_ID,
): Promise<LocalIdentity> => {
  const [pair, storageKey] = await Promise.all([
    crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ]),
    crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]),
  ]);
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey),
  );
  return {
    provider: 'browser',
    nickname: 'alice',
    tacitusId,
    publicKey,
    privateKey: pair.privateKey,
    storageKey,
  };
};

const createMemoryVoiceIndexedDb = () => {
  const stores = new Map<string, Map<IDBValidKey, unknown>>();
  const ensureStore = (name: string) => {
    let map = stores.get(name);
    if (!map) {
      map = new Map();
      stores.set(name, map);
    }
    return map;
  };
  const makeRequest = <T>(executor: () => T): IDBRequest<T> => {
    const req: {
      result?: T;
      error?: DOMException | null;
      onsuccess?: () => void;
      onerror?: () => void;
    } = {};
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.();
      } catch (err) {
        req.error = err as DOMException;
        req.onerror?.();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const indexedDB = {
    open: () => {
      const openReq: {
        result?: unknown;
        error?: DOMException | null;
        onupgradeneeded?: () => void;
        onsuccess?: () => void;
        onerror?: () => void;
      } = {};
      const db = {
        objectStoreNames: {
          contains: (name: string) => stores.has(name),
        },
        createObjectStore: (name: string) => {
          ensureStore(name);
        },
        close: () => undefined,
        transaction: () => {
          let completeScheduled = false;
          const scheduleComplete = () => {
            if (completeScheduled) return;
            completeScheduled = true;
            queueMicrotask(() => tx.oncomplete?.());
          };
          const tx: {
            error?: DOMException | null;
            oncomplete?: () => void;
            onabort?: () => void;
            objectStore: (name: string) => unknown;
          } = {
            objectStore: (name: string) => {
              const map = ensureStore(name);
              return {
                get: (key: IDBValidKey) => makeRequest(() => map.get(key)),
                getAllKeys: () => makeRequest(() => [...map.keys()]),
                put: (value: unknown, key: IDBValidKey) => {
                  map.set(key, value);
                  scheduleComplete();
                },
                delete: (key: IDBValidKey) => {
                  map.delete(key);
                  scheduleComplete();
                },
              };
            },
          };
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
    deleteDatabase: () => {
      const request: { onsuccess?: () => void; onerror?: () => void } = {};
      stores.clear();
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  };

  return { stores, indexedDB };
};

const makeBlobId = (suffix: string): string =>
  `voice_blob_id_${suffix.padStart(16, '0')}`;

describe('voiceCache', () => {
  afterEach(() => {
    resetVoiceCacheConnection();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('cifra e rilegge i messaggi vocali in IndexedDB senza mai salvare plaintext a riposo', async () => {
    // Given
    const { indexedDB, stores } = createMemoryVoiceIndexedDb();
    vi.stubGlobal('indexedDB', indexedDB);
    const identity = await createTestIdentity();
    const blobId = makeBlobId('alpha');
    const plaintext = new Uint8Array(
      new TextEncoder().encode('audio-plaintext-secret-payload-tacitus'),
    );

    // When
    await saveCachedVoiceBlob(identity, blobId, plaintext, { now: 1_000 });
    const loaded = await loadCachedVoiceBlob(identity, blobId);
    const rawStore = stores.get(VOICE_CACHE_STORE);
    const storedRecord = rawStore?.get(
      `${identity.tacitusId}:${blobId}`,
    ) as CachedVoiceRecord;

    // Then
    expect(loaded).toEqual(plaintext);
    expect(storedRecord).toBeDefined();
    expect(storedRecord.blobId).toBe(blobId);
    expect(storedRecord.updatedAt).toBe(1_000);
    expect(storedRecord.iv).toBeInstanceOf(Uint8Array);
    expect(storedRecord.iv).toHaveLength(12);
    expect(storedRecord.ct).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(storedRecord.ct)).not.toContain(
      'audio-plaintext-secret',
    );
  });

  it('rifiuta dati manomessi o letti con identità diversa restituendo undefined', async () => {
    // Given
    const { indexedDB, stores } = createMemoryVoiceIndexedDb();
    vi.stubGlobal('indexedDB', indexedDB);
    const alice = await createTestIdentity(ALICE_ID);
    const bob = await createTestIdentity(BOB_ID);
    const blobId = makeBlobId('tamper');
    await saveCachedVoiceBlob(alice, blobId, new Uint8Array([1, 2, 3, 4]));

    // When: lettura con identità diversa
    const byBob = await loadCachedVoiceBlob(bob, blobId);

    // Then
    expect(byBob).toBeUndefined();

    // When: manomissione del ciphertext in IndexedDB
    const rawStore = stores.get(VOICE_CACHE_STORE)!;
    const record = rawStore.get(
      `${alice.tacitusId}:${blobId}`,
    ) as CachedVoiceRecord;
    record.ct[0] ^= 0xff;
    const afterTamper = await loadCachedVoiceBlob(alice, blobId);

    // Then
    expect(afterTamper).toBeUndefined();
    expect(rawStore.has(`${alice.tacitusId}:${blobId}`)).toBe(false);
  });

  it('applica i limiti di numero elementi e byte totali rimuovendo le voci con updatedAt più vecchio', async () => {
    // Given
    const { indexedDB } = createMemoryVoiceIndexedDb();
    vi.stubGlobal('indexedDB', indexedDB);
    const identity = await createTestIdentity();
    const id1 = makeBlobId('01');
    const id2 = makeBlobId('02');
    const id3 = makeBlobId('03');

    // When: limite a 2 elementi
    await saveCachedVoiceBlob(identity, id1, new Uint8Array(100).fill(1), {
      now: 100,
      maxEntries: 2,
    });
    await saveCachedVoiceBlob(identity, id2, new Uint8Array(100).fill(2), {
      now: 200,
      maxEntries: 2,
    });
    await saveCachedVoiceBlob(identity, id3, new Uint8Array(100).fill(3), {
      now: 300,
      maxEntries: 2,
    });

    // Then: id1 (più vecchio) è stato evitto
    expect(await loadCachedVoiceBlob(identity, id1)).toBeUndefined();
    expect(await loadCachedVoiceBlob(identity, id2)).toEqual(
      new Uint8Array(100).fill(2),
    );
    expect(await loadCachedVoiceBlob(identity, id3)).toEqual(
      new Uint8Array(100).fill(3),
    );

    // When: limite di byte totali (ogni record ~116B; limite 200B tiene solo il più recente)
    const id4 = makeBlobId('04');
    await saveCachedVoiceBlob(identity, id4, new Uint8Array(100).fill(4), {
      now: 400,
      maxEntries: 50,
      maxBytes: 150,
    });

    // Then
    expect(await loadCachedVoiceBlob(identity, id2)).toBeUndefined();
    expect(await loadCachedVoiceBlob(identity, id3)).toBeUndefined();
    expect(await loadCachedVoiceBlob(identity, id4)).toEqual(
      new Uint8Array(100).fill(4),
    );

    // When: pulizia totale cache
    await clearCachedVoiceBlobs();
    expect(await loadCachedVoiceBlob(identity, id4)).toBeUndefined();
  });

  it('degrada senza errori quando IndexedDB non è disponibile', async () => {
    // Given
    vi.stubGlobal('indexedDB', undefined);
    const identity = await createTestIdentity();
    const blobId = makeBlobId('fallback');

    // When / Then
    await expect(
      saveCachedVoiceBlob(identity, blobId, new Uint8Array([1, 2, 3])),
    ).resolves.toBeUndefined();
    await expect(
      loadCachedVoiceBlob(identity, blobId),
    ).resolves.toBeUndefined();
    await expect(clearCachedVoiceBlobs()).resolves.toBeUndefined();
  });

  it('espone limiti LRU estesi (500 vocali / 256 MiB) per non sfrattare prematuramente i vocali sincronizzati', () => {
    // Given / When / Then
    expect(MAX_CACHED_VOICE_BLOBS).toBe(500);
    expect(MAX_CACHED_VOICE_BYTES).toBe(256 * 1024 * 1024);
  });
});

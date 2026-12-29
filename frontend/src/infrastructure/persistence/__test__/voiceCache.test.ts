import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import type { LocalIdentity } from '../../identity/localIdentityTypes';
import {
  clearActiveLockKey,
  createAppLock,
  setActiveLockKey,
} from '../../security/appLock';
import {
  resetDatabaseConnection,
  setClearingLocalData,
} from '../idbConnection';
import {
  clearCachedVoiceBlobs,
  saveQueuedVoiceBlob,
  loadQueuedVoiceBlob,
  deleteQueuedVoiceBlob,
  isLockWrappedVoiceRecord,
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
    setClearingLocalData(false);
    clearActiveLockKey();
    resetDatabaseConnection();
    resetVoiceCacheConnection();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('avvisa prima di archiviare una registrazione quando lo spazio stimato è insufficiente', async () => {
    // Given
    const { indexedDB } = createMemoryVoiceIndexedDb();
    vi.stubGlobal('indexedDB', indexedDB);
    vi.stubGlobal('navigator', {
      storage: { estimate: async () => ({ quota: 500, usage: 499 }) },
    });
    const identity = await createTestIdentity();
    const id = makeBlobId('full');

    // When
    const saving = saveQueuedVoiceBlob(identity, id, new Uint8Array([5, 6, 7]));

    // Then
    await expect(saving).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(await loadQueuedVoiceBlob(identity, id)).toBeUndefined();
  });

  it('conserva la registrazione in attesa durante il ricambio della cache e la isola dagli asset condivisi', async () => {
    // Given
    const { indexedDB, stores } = createMemoryVoiceIndexedDb();
    vi.stubGlobal('indexedDB', indexedDB);
    const identity = await createTestIdentity();
    const id = makeBlobId('pending');
    const bytes = new Uint8Array(
      new TextEncoder().encode('vocale non inviato'),
    );
    await saveQueuedVoiceBlob(identity, id, bytes);

    // When
    await saveCachedVoiceBlob(identity, makeBlobId('second'), bytes, {
      maxEntries: 1,
    });
    resetVoiceCacheConnection();

    // Then
    expect(await loadQueuedVoiceBlob(identity, id)).toEqual(bytes);
    expect(await loadCachedVoiceBlob(identity, id)).toBeUndefined();
    const record = stores
      .get(VOICE_CACHE_STORE)
      ?.get(`pending:${identity.tacitusId}:${id}`) as CachedVoiceRecord;
    expect(record.ct).not.toEqual(bytes);
    await deleteQueuedVoiceBlob(identity, id);
    expect(await loadQueuedVoiceBlob(identity, id)).toBeUndefined();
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

  it('propaga errori espliciti in modalità strict su DB assente, dimensione invalida, superamento maxBytes e abort transazione IDB (B4)', async () => {
    // Given: indexedDB assente
    const identity = await createTestIdentity();
    const blobId = makeBlobId('strict');
    vi.stubGlobal('indexedDB', undefined);

    // When / Then: DB non disponibile rigetta in strict mode
    await expect(
      saveCachedVoiceBlob(identity, blobId, new Uint8Array([1, 2, 3]), {
        strict: true,
      }),
    ).rejects.toThrow(
      'Archiviazione locale non disponibile per il messaggio vocale.',
    );

    // Given: indexedDB valido ma input non validi o eccedenti maxBytes
    const { indexedDB } = createMemoryVoiceIndexedDb();
    vi.stubGlobal('indexedDB', indexedDB);
    await expect(
      saveCachedVoiceBlob(identity, blobId, new Uint8Array(0), {
        strict: true,
      }),
    ).rejects.toThrow('Dimensione del messaggio vocale non valida.');
    await expect(
      saveCachedVoiceBlob(identity, blobId, new Uint8Array(100), {
        strict: true,
        maxBytes: 10,
      }),
    ).rejects.toThrow(
      'Il messaggio vocale supera il limite della cache locale.',
    );

    // Given: transazione IDB che fallisce con QuotaExceededError
    resetVoiceCacheConnection();
    const failingMem = createMemoryVoiceIndexedDb();
    const origOpen = failingMem.indexedDB.open.bind(failingMem.indexedDB);
    failingMem.indexedDB.open = () => {
      const req = origOpen();
      const db = req.result as {
        transaction: (
          name?: string,
          mode?: IDBTransactionMode,
        ) => {
          error?: DOMException | null;
          onabort?: () => void;
          objectStore: (storeName: string) => Record<string, unknown>;
        };
      };
      const origTx = db.transaction.bind(db);
      db.transaction = (name?: string, mode?: IDBTransactionMode) => {
        const tx = origTx(name, mode);
        if (mode === 'readwrite') {
          const origStore = tx.objectStore.bind(tx);
          tx.objectStore = (storeName: string) => {
            const store = origStore(storeName);
            store.put = () => {
              tx.error = new DOMException(
                'Quota exceeded',
                'QuotaExceededError',
              );
              queueMicrotask(() => tx.onabort?.());
            };
            return store;
          };
        }
        return tx;
      };
      return req;
    };
    vi.stubGlobal('indexedDB', failingMem.indexedDB);

    // When / Then: strict propaga QuotaExceededError invece di inghiottirlo
    await expect(
      saveCachedVoiceBlob(identity, blobId, new Uint8Array([1, 2, 3, 4]), {
        strict: true,
      }),
    ).rejects.toThrow('Quota exceeded');
  });

  it('impedisce letture e scritture su voiceCache quando è attiva la cancellazione dati locali (I1)', async () => {
    // Given: clearLocalData attivo (latch clearing/wiped) e spy su indexedDB.open
    const { indexedDB } = createMemoryVoiceIndexedDb();
    const openSpy = vi.spyOn(indexedDB, 'open');
    vi.stubGlobal('indexedDB', indexedDB);
    const identity = await createTestIdentity();
    const blobId = makeBlobId('wipe');
    setClearingLocalData(true);

    // When / Then: né saveCachedVoiceBlob né loadCachedVoiceBlob aprono o ricreano tacitus-voice-cache-v1
    await expect(
      saveCachedVoiceBlob(identity, blobId, new Uint8Array([1, 2, 3])),
    ).resolves.toBeUndefined();
    await expect(
      saveCachedVoiceBlob(identity, blobId, new Uint8Array([1, 2, 3]), {
        strict: true,
      }),
    ).rejects.toThrow('Cancellazione dati in corso.');
    await expect(
      loadCachedVoiceBlob(identity, blobId),
    ).resolves.toBeUndefined();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('avvolge i blob vocali con la lockKey catturata sincronicamente e blocca la lettura senza chiave senza cancellarli (I1)', async () => {
    // Given: App Lock attivo con chiave in memoria
    const { indexedDB, stores } = createMemoryVoiceIndexedDb();
    vi.stubGlobal('indexedDB', indexedDB);
    const identity = await createTestIdentity();
    const { lockKey } = await createAppLock('voice-lock-pin', 5);
    setActiveLockKey(lockKey);
    const blobId = makeBlobId('locked');
    const payload = new Uint8Array([9, 8, 7, 6, 5, 4]);

    // When: avvia il salvataggio e azzera subito la lockKey (race blocca())
    const saveOp = saveCachedVoiceBlob(identity, blobId, payload);
    clearActiveLockKey();
    await saveOp;

    // Then: il record salvato è lock-wrapped e la lettura da bloccato fallisce senza rimuoverlo
    const rawStore = stores.get(VOICE_CACHE_STORE)!;
    const raw = rawStore.get(`${identity.tacitusId}:${blobId}`);
    expect(isLockWrappedVoiceRecord(raw)).toBe(true);
    await expect(loadCachedVoiceBlob(identity, blobId)).rejects.toThrow(
      'App bloccata: inserisci il codice di sblocco.',
    );
    expect(rawStore.has(`${identity.tacitusId}:${blobId}`)).toBe(true);

    // When: ripristina la lockKey -> lettura ripristinata
    setActiveLockKey(lockKey);
    expect(await loadCachedVoiceBlob(identity, blobId)).toEqual(payload);
  });
});

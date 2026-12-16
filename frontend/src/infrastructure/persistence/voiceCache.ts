import { MAX_VOICE_BLOB_BYTES } from '../../domain/messaggi';
import type { LocalIdentity } from '../identity/localIdentityTypes';

export const VOICE_CACHE_DB = 'tacitus-voice-cache-v1';
export const VOICE_CACHE_STORE = 'blobs';
export const VOICE_CACHE_DB_VERSION = 1;
export const MAX_CACHED_VOICE_BLOBS = 500;
export const MAX_CACHED_VOICE_BYTES = 256 * 1024 * 1024;

const VOICE_BLOB_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const VOICE_CACHE_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;

export type CachedVoiceRecord = {
  cacheKey: string;
  blobId: string;
  updatedAt: number;
  sizeBytes: number;
  iv: Uint8Array;
  ct: Uint8Array;
};

export type VoiceCacheSaveOptions = {
  now?: number;
  maxEntries?: number;
  maxBytes?: number;
};

let cachedVoiceDb: IDBDatabase | undefined;
let cachedVoiceDbPromise: Promise<IDBDatabase | undefined> | undefined;
let cachedVoiceIndexedDbFactory: IDBFactory | undefined;
let pendingVoiceCacheOps: Promise<void> = Promise.resolve();

const toBuffer = (value: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(value);

const buildCacheKey = (identity: LocalIdentity, blobId: string): string =>
  `${identity.tacitusId}:${blobId}`;

const buildVoiceCacheAad = (
  identity: LocalIdentity,
  blobId: string,
): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(
    `tacitus/voice-cache/v1:${identity.tacitusId}:${blobId}`,
  );

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseCachedVoiceRecord = (
  value: unknown,
): CachedVoiceRecord | undefined => {
  if (!isRecord(value)) return undefined;
  const { cacheKey, blobId, updatedAt, sizeBytes, iv, ct } = value;
  if (
    typeof cacheKey !== 'string' ||
    !cacheKey ||
    typeof blobId !== 'string' ||
    !VOICE_BLOB_ID_PATTERN.test(blobId) ||
    typeof updatedAt !== 'number' ||
    !Number.isFinite(updatedAt) ||
    updatedAt < 0 ||
    typeof sizeBytes !== 'number' ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    !(iv instanceof Uint8Array) ||
    iv.byteLength !== VOICE_CACHE_IV_BYTES ||
    !(ct instanceof Uint8Array) ||
    ct.byteLength <= AES_GCM_TAG_BYTES
  ) {
    return undefined;
  }
  return {
    cacheKey,
    blobId,
    updatedAt,
    sizeBytes,
    iv: new Uint8Array(iv),
    ct: new Uint8Array(ct),
  };
};

export const resetVoiceCacheConnection = (): void => {
  const db = cachedVoiceDb;
  cachedVoiceDb = undefined;
  cachedVoiceDbPromise = undefined;
  cachedVoiceIndexedDbFactory = undefined;
  if (db) {
    try {
      db.close();
    } catch {
      // Ignore close errors on already-closed connections.
    }
  }
};

const openVoiceCacheDb = (): Promise<IDBDatabase | undefined> => {
  const factory = globalThis.indexedDB;
  if (!factory || typeof factory.open !== 'function') {
    return Promise.resolve(undefined);
  }
  if (cachedVoiceDbPromise && cachedVoiceIndexedDbFactory === factory) {
    return cachedVoiceDbPromise;
  }
  if (cachedVoiceIndexedDbFactory !== factory) {
    resetVoiceCacheConnection();
  }
  cachedVoiceIndexedDbFactory = factory;

  const promise = new Promise<IDBDatabase | undefined>(resolve => {
    let openReq: IDBOpenDBRequest;
    try {
      openReq = factory.open(VOICE_CACHE_DB, VOICE_CACHE_DB_VERSION);
    } catch {
      if (cachedVoiceDbPromise === promise) {
        cachedVoiceDbPromise = undefined;
      }
      resolve(undefined);
      return;
    }

    openReq.onupgradeneeded = () => {
      const db = openReq.result;
      if (!db.objectStoreNames.contains(VOICE_CACHE_STORE)) {
        db.createObjectStore(VOICE_CACHE_STORE);
      }
    };
    openReq.onsuccess = () => {
      const db = openReq.result;
      if (cachedVoiceIndexedDbFactory !== factory) {
        try {
          db.close();
        } catch {
          // Ignore close errors.
        }
        resolve(undefined);
        return;
      }
      const invalidate = () => {
        if (cachedVoiceDb === db) cachedVoiceDb = undefined;
        if (cachedVoiceDbPromise === promise) cachedVoiceDbPromise = undefined;
      };
      db.onclose = invalidate;
      db.onerror = invalidate;
      db.onversionchange = () => {
        invalidate();
        try {
          db.close();
        } catch {
          // Ignore close errors.
        }
      };
      cachedVoiceDb = db;
      resolve(db);
    };
    openReq.onerror = () => {
      if (cachedVoiceDbPromise === promise) {
        cachedVoiceDbPromise = undefined;
      }
      resolve(undefined);
    };
    openReq.onblocked = () => {
      if (cachedVoiceDbPromise === promise) {
        cachedVoiceDbPromise = undefined;
      }
      resolve(undefined);
    };
  });

  cachedVoiceDbPromise = promise;
  return promise;
};

const idbRequest = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const readCacheRecord = async (
  db: IDBDatabase,
  cacheKey: string,
): Promise<unknown> =>
  idbRequest(
    db
      .transaction(VOICE_CACHE_STORE)
      .objectStore(VOICE_CACHE_STORE)
      .get(cacheKey),
  );

const readAllCacheEntries = async (
  db: IDBDatabase,
): Promise<
  Array<{ key: IDBValidKey; updatedAt: number; sizeBytes: number }>
> => {
  const tx = db.transaction(VOICE_CACHE_STORE);
  const store = tx.objectStore(VOICE_CACHE_STORE);
  const keys = await idbRequest(store.getAllKeys());
  if (keys.length === 0) return [];
  const values = await Promise.all(keys.map(key => idbRequest(store.get(key))));
  const entries: Array<{
    key: IDBValidKey;
    updatedAt: number;
    sizeBytes: number;
  }> = [];
  for (let i = 0; i < keys.length; i += 1) {
    const parsed = parseCachedVoiceRecord(values[i]);
    entries.push({
      key: keys[i],
      updatedAt: parsed ? parsed.updatedAt : 0,
      sizeBytes: parsed ? parsed.sizeBytes : 0,
    });
  }
  return entries;
};

const commitVoiceCacheWrite = (
  db: IDBDatabase,
  record: CachedVoiceRecord,
  evictKeys: readonly IDBValidKey[],
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const tx = db.transaction(VOICE_CACHE_STORE, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(tx.error ?? new Error('Scrittura cache vocale interrotta.'));
    const store = tx.objectStore(VOICE_CACHE_STORE);
    for (const key of evictKeys) {
      store.delete(key);
    }
    store.put(record, record.cacheKey);
  });

const deleteSingleCacheKey = (
  db: IDBDatabase,
  cacheKey: string,
): Promise<void> =>
  new Promise<void>(resolve => {
    try {
      const tx = db.transaction(VOICE_CACHE_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => resolve();
      tx.objectStore(VOICE_CACHE_STORE).delete(cacheKey);
    } catch {
      resolve();
    }
  });

export const loadCachedVoiceBlob = async (
  identity: LocalIdentity,
  blobId: string,
): Promise<Uint8Array | undefined> => {
  if (!VOICE_BLOB_ID_PATTERN.test(blobId)) return undefined;
  const db = await openVoiceCacheDb();
  if (!db) return undefined;

  const cacheKey = buildCacheKey(identity, blobId);
  let raw: unknown;
  try {
    raw = await readCacheRecord(db, cacheKey);
  } catch {
    return undefined;
  }
  if (raw === undefined) return undefined;

  const parsed = parseCachedVoiceRecord(raw);
  if (!parsed || parsed.cacheKey !== cacheKey || parsed.blobId !== blobId) {
    await deleteSingleCacheKey(db, cacheKey);
    return undefined;
  }

  try {
    const plainBuffer = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(parsed.iv),
        additionalData: buildVoiceCacheAad(identity, blobId),
      },
      identity.storageKey,
      toBuffer(parsed.ct),
    );
    const plaintext = new Uint8Array(plainBuffer);
    if (
      plaintext.byteLength === 0 ||
      plaintext.byteLength > MAX_VOICE_BLOB_BYTES
    ) {
      await deleteSingleCacheKey(db, cacheKey);
      return undefined;
    }
    return plaintext;
  } catch {
    await deleteSingleCacheKey(db, cacheKey);
    return undefined;
  }
};

export const saveCachedVoiceBlob = (
  identity: LocalIdentity,
  blobId: string,
  plaintext: Uint8Array,
  options?: VoiceCacheSaveOptions,
): Promise<void> => {
  const op = pendingVoiceCacheOps
    .catch(() => undefined)
    .then(async () => {
      if (
        !VOICE_BLOB_ID_PATTERN.test(blobId) ||
        plaintext.byteLength === 0 ||
        plaintext.byteLength > MAX_VOICE_BLOB_BYTES
      ) {
        return;
      }
      const db = await openVoiceCacheDb();
      if (!db) return;

      const maxEntries = Math.max(
        1,
        options?.maxEntries ?? MAX_CACHED_VOICE_BLOBS,
      );
      const maxBytes = Math.max(1, options?.maxBytes ?? MAX_CACHED_VOICE_BYTES);
      const updatedAt = options?.now ?? Date.now();
      const cacheKey = buildCacheKey(identity, blobId);
      const iv = crypto.getRandomValues(new Uint8Array(VOICE_CACHE_IV_BYTES));

      try {
        const encryptedBuffer = await crypto.subtle.encrypt(
          {
            name: 'AES-GCM',
            iv: toBuffer(iv),
            additionalData: buildVoiceCacheAad(identity, blobId),
          },
          identity.storageKey,
          toBuffer(plaintext),
        );
        const ct = new Uint8Array(encryptedBuffer);
        const record: CachedVoiceRecord = {
          cacheKey,
          blobId,
          updatedAt,
          sizeBytes: ct.byteLength,
          iv,
          ct,
        };
        if (record.sizeBytes > maxBytes) {
          return;
        }

        const existing = (await readAllCacheEntries(db)).filter(
          entry => entry.key !== cacheKey,
        );
        existing.sort((first, second) => {
          if (first.updatedAt !== second.updatedAt) {
            return first.updatedAt - second.updatedAt;
          }
          return String(first.key).localeCompare(String(second.key));
        });

        let totalCount = existing.length + 1;
        let totalBytes =
          existing.reduce((sum, entry) => sum + entry.sizeBytes, 0) +
          record.sizeBytes;
        const evictKeys: IDBValidKey[] = [];
        for (const entry of existing) {
          if (totalCount <= maxEntries && totalBytes <= maxBytes) break;
          evictKeys.push(entry.key);
          totalCount -= 1;
          totalBytes -= entry.sizeBytes;
        }

        await commitVoiceCacheWrite(db, record, evictKeys);
      } catch {
        // Cache persistence is best-effort in restricted storage contexts.
      }
    });

  pendingVoiceCacheOps = op;
  return op;
};

export const clearCachedVoiceBlobs = async (): Promise<void> => {
  await pendingVoiceCacheOps.catch(() => undefined);
  resetVoiceCacheConnection();
  const factory = globalThis.indexedDB;
  if (!factory || typeof factory.deleteDatabase !== 'function') {
    return;
  }
  await new Promise<void>(resolve => {
    try {
      const request = factory.deleteDatabase(VOICE_CACHE_DB);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
};

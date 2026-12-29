import { ensureLocalSpace } from './storageEstimate';
import { MAX_VOICE_BLOB_BYTES } from '../../domain/messaggi';
import type { LocalIdentity } from '../identity/localIdentityTypes';
import {
  getActiveLockKey,
  isLockWrappedSnapshot,
  openWithLockKey,
  sealWithLockKey,
  type LockWrappedSnapshot,
} from '../security/appLock';
import {
  APP_LOCKED_ERROR_MESSAGE,
  getActiveRewrapPromise,
  getRewrapGeneration,
  isAppLockKnownEnabled,
  isAppLockRecordPresentInMainDb,
} from './appLockBarrier';
import {
  idbCommitBatch,
  isClearingLocalData,
  onDatabaseConnectionReset,
} from './idbConnection';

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

export type LockWrappedCachedVoiceRecord = {
  cacheKey: string;
  blobId: string;
  updatedAt: number;
  sizeBytes: number;
  locked: LockWrappedSnapshot;
};

export type StoredVoiceRecord =
  CachedVoiceRecord | LockWrappedCachedVoiceRecord;

export type VoiceCacheSaveOptions = {
  now?: number;
  maxEntries?: number;
  maxBytes?: number;
  strict?: boolean;
};

let cachedVoiceDb: IDBDatabase | undefined;
let cachedVoiceDbPromise: Promise<IDBDatabase | undefined> | undefined;
let cachedVoiceIndexedDbFactory: IDBFactory | undefined;
let pendingVoiceCacheOps: Promise<void> = Promise.resolve();

const toBuffer = (value: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(value);

const buildCacheKey = (
  identity: LocalIdentity,
  blobId: string,
  queued: boolean,
): string => `${queued ? 'pending:' : ''}${identity.tacitusId}:${blobId}`;

const buildVoiceCacheAad = (
  identity: LocalIdentity,
  blobId: string,
  queued: boolean,
): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(
    `tacitus/voice-cache/v1:${buildCacheKey(identity, blobId, queued)}`,
  );

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasValidCommonVoiceMeta = (
  value: Record<string, unknown>,
): value is {
  cacheKey: string;
  blobId: string;
  updatedAt: number;
  sizeBytes: number;
} & Record<string, unknown> => {
  const { cacheKey, blobId, updatedAt, sizeBytes } = value;
  return (
    typeof cacheKey === 'string' &&
    Boolean(cacheKey) &&
    typeof blobId === 'string' &&
    VOICE_BLOB_ID_PATTERN.test(blobId) &&
    typeof updatedAt === 'number' &&
    Number.isFinite(updatedAt) &&
    updatedAt >= 0 &&
    typeof sizeBytes === 'number' &&
    Number.isSafeInteger(sizeBytes) &&
    sizeBytes >= 1
  );
};

const parseCachedVoiceRecord = (
  value: unknown,
): CachedVoiceRecord | undefined => {
  if (!isRecord(value) || !hasValidCommonVoiceMeta(value)) return undefined;
  const { cacheKey, blobId, updatedAt, sizeBytes, iv, ct } = value;
  if (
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

const parseLockWrappedVoiceRecord = (
  value: unknown,
): LockWrappedCachedVoiceRecord | undefined => {
  if (!isRecord(value) || !hasValidCommonVoiceMeta(value)) return undefined;
  const { cacheKey, blobId, updatedAt, sizeBytes, locked } = value;
  if (!isLockWrappedSnapshot(locked)) return undefined;
  return {
    cacheKey,
    blobId,
    updatedAt,
    sizeBytes,
    locked: locked instanceof Uint8Array ? new Uint8Array(locked) : locked,
  };
};

export const isLockWrappedVoiceRecord = (
  value: unknown,
): value is LockWrappedCachedVoiceRecord =>
  parseLockWrappedVoiceRecord(value) !== undefined;

const parseStoredVoiceRecord = (
  value: unknown,
): StoredVoiceRecord | undefined =>
  parseLockWrappedVoiceRecord(value) ?? parseCachedVoiceRecord(value);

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

onDatabaseConnectionReset(resetVoiceCacheConnection);

export const getPendingVoiceCacheOps = (): Promise<void> =>
  pendingVoiceCacheOps;

export const awaitPendingVoiceCacheOps = async (): Promise<void> => {
  await pendingVoiceCacheOps.catch(() => undefined);
};

const openVoiceCacheDb = (): Promise<IDBDatabase | undefined> => {
  if (isClearingLocalData()) {
    return Promise.resolve(undefined);
  }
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
      if (isClearingLocalData() || cachedVoiceIndexedDbFactory !== factory) {
        try {
          db.close();
        } catch {
          // Ignore close errors.
        }
        if (cachedVoiceDbPromise === promise) {
          cachedVoiceDbPromise = undefined;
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
  const keys = (await idbRequest(store.getAllKeys())).filter(
    key => !String(key).startsWith('pending:'),
  );
  if (keys.length === 0) return [];
  const values = await Promise.all(keys.map(key => idbRequest(store.get(key))));
  const entries: Array<{
    key: IDBValidKey;
    updatedAt: number;
    sizeBytes: number;
  }> = [];
  for (let i = 0; i < keys.length; i += 1) {
    const parsed = parseStoredVoiceRecord(values[i]);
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
  record: StoredVoiceRecord,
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

const commitVoiceCacheBatch = (
  db: IDBDatabase,
  puts: ReadonlyArray<readonly [IDBValidKey, StoredVoiceRecord]>,
): Promise<void> => {
  if (puts.length === 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(VOICE_CACHE_STORE, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(
        tx.error ??
          new Error('Aggiornamento cifratura cache vocale interrotto.'),
      );
    const store = tx.objectStore(VOICE_CACHE_STORE);
    for (const [key, value] of puts) {
      store.put(value, key);
    }
  });
};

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

export const rewrapCachedVoiceBlobs = async (
  previousLockKey: CryptoKey | undefined,
  nextLockKey: CryptoKey | undefined,
): Promise<void> => {
  if (isClearingLocalData()) {
    throw new Error('Cancellazione dati in corso.');
  }
  const db = await openVoiceCacheDb();
  if (!db) return;
  if (isClearingLocalData()) {
    throw new Error('Cancellazione dati in corso.');
  }
  const tx = db.transaction(VOICE_CACHE_STORE);
  const store = tx.objectStore(VOICE_CACHE_STORE);
  const keys = await idbRequest(store.getAllKeys());
  if (keys.length === 0) return;
  const values = await Promise.all(keys.map(key => idbRequest(store.get(key))));

  const updates: Array<readonly [IDBValidKey, StoredVoiceRecord]> = [];
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const raw = values[i];
    const wrapped = parseLockWrappedVoiceRecord(raw);
    if (wrapped) {
      if (!previousLockKey) {
        throw new Error(APP_LOCKED_ERROR_MESSAGE);
      }
      const inner = await openWithLockKey(previousLockKey, wrapped.locked);
      if (nextLockKey) {
        const nextLocked = await sealWithLockKey(nextLockKey, inner);
        updates.push([
          key,
          {
            cacheKey: wrapped.cacheKey,
            blobId: wrapped.blobId,
            updatedAt: wrapped.updatedAt,
            sizeBytes: nextLocked.byteLength,
            locked: nextLocked,
          },
        ]);
      } else {
        updates.push([
          key,
          {
            cacheKey: wrapped.cacheKey,
            blobId: wrapped.blobId,
            updatedAt: wrapped.updatedAt,
            sizeBytes: inner.ciphertext.byteLength,
            iv: inner.nonce,
            ct: inner.ciphertext,
          },
        ]);
      }
      continue;
    }

    const plain = parseCachedVoiceRecord(raw);
    if (plain && nextLockKey) {
      const nextLocked = await sealWithLockKey(nextLockKey, {
        nonce: plain.iv,
        ciphertext: plain.ct,
      });
      updates.push([
        key,
        {
          cacheKey: plain.cacheKey,
          blobId: plain.blobId,
          updatedAt: plain.updatedAt,
          sizeBytes: nextLocked.byteLength,
          locked: nextLocked,
        },
      ]);
    }
  }

  if (isClearingLocalData()) {
    throw new Error('Cancellazione dati in corso.');
  }
  await commitVoiceCacheBatch(db, updates);
};

const loadVoiceBlob = async (
  queued: boolean,
  identity: LocalIdentity,
  blobId: string,
): Promise<Uint8Array | undefined> => {
  if (isClearingLocalData()) return undefined;
  if (!VOICE_BLOB_ID_PATTERN.test(blobId)) return undefined;
  const lockKey = getActiveLockKey();
  if (!lockKey && isAppLockKnownEnabled()) {
    throw new Error(APP_LOCKED_ERROR_MESSAGE);
  }
  const db = await openVoiceCacheDb();
  if (!db || isClearingLocalData()) return undefined;

  if (!lockKey) {
    const appLockPresent = await isAppLockRecordPresentInMainDb().catch(
      () => false,
    );
    if (appLockPresent) {
      throw new Error(APP_LOCKED_ERROR_MESSAGE);
    }
  }

  const cacheKey = buildCacheKey(identity, blobId, queued);
  let raw: unknown;
  try {
    raw = await readCacheRecord(db, cacheKey);
  } catch {
    return undefined;
  }
  if (raw === undefined || isClearingLocalData()) return undefined;

  let iv: Uint8Array;
  let ct: Uint8Array;
  const wrapped = parseLockWrappedVoiceRecord(raw);
  if (wrapped) {
    if (wrapped.cacheKey !== cacheKey || wrapped.blobId !== blobId) {
      await deleteSingleCacheKey(db, cacheKey);
      return undefined;
    }
    if (!lockKey) {
      throw new Error(APP_LOCKED_ERROR_MESSAGE);
    }
    try {
      const opened = await openWithLockKey(lockKey, wrapped.locked);
      if (
        opened.nonce.byteLength !== VOICE_CACHE_IV_BYTES ||
        opened.ciphertext.byteLength <= AES_GCM_TAG_BYTES
      ) {
        return undefined;
      }
      iv = opened.nonce;
      ct = opened.ciphertext;
    } catch {
      return undefined;
    }
  } else {
    const parsed = parseCachedVoiceRecord(raw);
    if (!parsed || parsed.cacheKey !== cacheKey || parsed.blobId !== blobId) {
      await deleteSingleCacheKey(db, cacheKey);
      return undefined;
    }
    iv = parsed.iv;
    ct = parsed.ct;
  }

  try {
    const plainBuffer = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(iv),
        additionalData: buildVoiceCacheAad(identity, blobId, queued),
      },
      identity.storageKey,
      toBuffer(ct),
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

const saveVoiceBlob = (
  queued: boolean,
  identity: LocalIdentity,
  blobId: string,
  plaintext: Uint8Array,
  options?: VoiceCacheSaveOptions,
): Promise<void> => {
  const strict = options?.strict === true;
  if (isClearingLocalData()) {
    return strict
      ? Promise.reject(new Error('Cancellazione dati in corso.'))
      : Promise.resolve();
  }
  const lockKey = getActiveLockKey();
  const expectedLockEnabled = lockKey !== undefined || isAppLockKnownEnabled();
  const capturedGeneration = getRewrapGeneration();
  const rewrapBarrier = getActiveRewrapPromise();
  if (expectedLockEnabled && !lockKey) {
    return Promise.reject(new Error(APP_LOCKED_ERROR_MESSAGE));
  }

  const op = pendingVoiceCacheOps
    .catch(() => undefined)
    .then(async () => {
      if (rewrapBarrier) {
        await rewrapBarrier.catch(() => undefined);
      }
      if (isClearingLocalData()) {
        if (strict) {
          throw new Error('Cancellazione dati in corso.');
        }
        return;
      }
      if (capturedGeneration !== getRewrapGeneration()) {
        if (strict) {
          throw new Error('Aggiornamento cifratura locale in corso.');
        }
        return;
      }
      if (!VOICE_BLOB_ID_PATTERN.test(blobId)) {
        if (strict) {
          throw new Error('Identificativo del messaggio vocale non valido.');
        }
        return;
      }
      if (
        plaintext.byteLength === 0 ||
        plaintext.byteLength > MAX_VOICE_BLOB_BYTES
      ) {
        if (strict) {
          throw new Error('Dimensione del messaggio vocale non valida.');
        }
        return;
      }
      if (queued)
        await ensureLocalSpace(
          plaintext.byteLength + VOICE_CACHE_IV_BYTES + AES_GCM_TAG_BYTES,
        );
      const db = await openVoiceCacheDb();
      if (isClearingLocalData()) {
        if (strict) {
          throw new Error('Cancellazione dati in corso.');
        }
        return;
      }
      if (!db) {
        if (strict) {
          throw new Error(
            'Archiviazione locale non disponibile per il messaggio vocale.',
          );
        }
        return;
      }

      if (!lockKey) {
        let appLockPresent: boolean;
        try {
          appLockPresent = await isAppLockRecordPresentInMainDb();
        } catch (reason) {
          if (strict) throw reason;
          return;
        }
        if (appLockPresent) {
          throw new Error(APP_LOCKED_ERROR_MESSAGE);
        }
      }

      const maxEntries = Math.max(
        1,
        options?.maxEntries ?? MAX_CACHED_VOICE_BLOBS,
      );
      const maxBytes = Math.max(1, options?.maxBytes ?? MAX_CACHED_VOICE_BYTES);
      const updatedAt = options?.now ?? Date.now();
      const cacheKey = buildCacheKey(identity, blobId, queued);
      const iv = crypto.getRandomValues(new Uint8Array(VOICE_CACHE_IV_BYTES));

      try {
        const encryptedBuffer = await crypto.subtle.encrypt(
          {
            name: 'AES-GCM',
            iv: toBuffer(iv),
            additionalData: buildVoiceCacheAad(identity, blobId, queued),
          },
          identity.storageKey,
          toBuffer(plaintext),
        );
        const ct = new Uint8Array(encryptedBuffer);
        let record: StoredVoiceRecord;
        if (lockKey) {
          const locked = await sealWithLockKey(lockKey, {
            nonce: iv,
            ciphertext: ct,
          });
          record = {
            cacheKey,
            blobId,
            updatedAt,
            sizeBytes: locked.byteLength,
            locked,
          };
        } else {
          record = {
            cacheKey,
            blobId,
            updatedAt,
            sizeBytes: ct.byteLength,
            iv,
            ct,
          };
        }
        if (record.sizeBytes > maxBytes) {
          if (strict) {
            throw new Error(
              'Il messaggio vocale supera il limite della cache locale.',
            );
          }
          return;
        }

        if (isClearingLocalData()) {
          if (strict) {
            throw new Error('Cancellazione dati in corso.');
          }
          return;
        }
        if (capturedGeneration !== getRewrapGeneration()) {
          if (strict) {
            throw new Error('Aggiornamento cifratura locale in corso.');
          }
          return;
        }

        if (queued) {
          // A recording is the only copy until the relay accepts the upload.
          await commitVoiceCacheWrite(db, record, []);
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

        if (isClearingLocalData()) {
          if (strict) {
            throw new Error('Cancellazione dati in corso.');
          }
          return;
        }
        await commitVoiceCacheWrite(db, record, evictKeys);
      } catch (reason) {
        if (strict) {
          throw reason;
        }
        // Cache persistence is best-effort in restricted storage contexts.
      }
    });

  pendingVoiceCacheOps = op;
  return op;
};

export const loadCachedVoiceBlob = (identity: LocalIdentity, blobId: string) =>
  loadVoiceBlob(false, identity, blobId);
export const saveCachedVoiceBlob = (
  identity: LocalIdentity,
  blobId: string,
  bytes: Uint8Array,
  options?: VoiceCacheSaveOptions,
) => saveVoiceBlob(false, identity, blobId, bytes, options);

export const loadQueuedVoiceBlob = (identity: LocalIdentity, id: string) =>
  loadVoiceBlob(true, identity, id);
export const saveQueuedVoiceBlob = (
  identity: LocalIdentity,
  id: string,
  bytes: Uint8Array,
) => saveVoiceBlob(true, identity, id, bytes, { strict: true });

export const deleteQueuedVoiceBlob = (
  identity: LocalIdentity,
  id: string,
): Promise<void> => {
  const barrier = getActiveRewrapPromise();
  const op = pendingVoiceCacheOps
    .catch(() => undefined)
    .then(async () => {
      await barrier?.catch(() => undefined);
      const db = await openVoiceCacheDb();
      if (db && !isClearingLocalData())
        await deleteSingleCacheKey(db, buildCacheKey(identity, id, true));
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

export const removeCachedVoices = (
  identity: LocalIdentity,
  ids: readonly string[],
): Promise<void> => {
  const barrier = getActiveRewrapPromise();
  const generation = getRewrapGeneration();
  const key = getActiveLockKey();
  const op = pendingVoiceCacheOps
    .catch(() => undefined)
    .then(async () => {
      await barrier?.catch(() => undefined);
      const db = await openVoiceCacheDb();
      if (
        !db ||
        (!key && (await isAppLockRecordPresentInMainDb())) ||
        key !== getActiveLockKey() ||
        generation !== getRewrapGeneration() ||
        isClearingLocalData()
      )
        throw new Error(APP_LOCKED_ERROR_MESSAGE);
      const deletes = ids
        .filter(id => VOICE_BLOB_ID_PATTERN.test(id))
        .map(id => buildCacheKey(identity, id, false));
      await idbCommitBatch(db, [{ store: VOICE_CACHE_STORE, deletes }]);
    });
  pendingVoiceCacheOps = op;
  return op;
};

export const measureCachedVoices = async (
  identity: LocalIdentity,
  signal?: AbortSignal,
): Promise<Map<string, number>> => {
  const sizes = new Map<string, number>();
  await awaitPendingVoiceCacheOps();
  const db = await openVoiceCacheDb();
  if (!db) return sizes;
  const keys = await idbRequest(
    db
      .transaction(VOICE_CACHE_STORE)
      .objectStore(VOICE_CACHE_STORE)
      .getAllKeys(),
  );
  const prefix = buildCacheKey(identity, '', false);
  for (const key of keys) {
    signal?.throwIfAborted();
    if (typeof key !== 'string' || !key.startsWith(prefix)) continue;
    const value = await readCacheRecord(db, key);
    if (
      !isRecord(value) ||
      !hasValidCommonVoiceMeta(value) ||
      value.cacheKey !== key ||
      key !== buildCacheKey(identity, value.blobId, false)
    )
      continue;
    if (value.ct instanceof Uint8Array && value.iv instanceof Uint8Array)
      sizes.set(value.blobId, value.ct.byteLength + value.iv.byteLength);
    else if (isLockWrappedSnapshot(value.locked)) {
      const locked = value.locked;
      sizes.set(
        value.blobId,
        locked instanceof Uint8Array
          ? locked.byteLength
          : locked.lockV1.ciphertext.byteLength +
              locked.lockV1.nonce.byteLength,
      );
    }
  }
  return sizes;
};

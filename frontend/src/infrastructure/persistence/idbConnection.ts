export const DATABASE = 'tacitus-v3';
export const LEGACY_DATABASE = 'tacitus-v2';
export const VERSION = 4;
export const ASSET_STORE = 'assets';
export const IDENTITY_STORE = 'identity';
export const SNAPSHOT_STORE = 'snapshot';
export const PARTITION_STORE = 'partitions';

let clearing = false;
let wiped = false;
let cachedDb: IDBDatabase | undefined;
let cachedDbPromise: Promise<IDBDatabase> | undefined;
let cachedIndexedDbFactory: IDBFactory | undefined;
const resetListeners = new Set<() => void>();

export const onDatabaseConnectionReset = (listener: () => void): void => {
  resetListeners.add(listener);
};

export const isClearingLocalData = (): boolean => clearing || wiped;

export const isClearInProgress = (): boolean => clearing;

export const isLocalDataWiped = (): boolean => wiped;

export const setClearingLocalData = (value: boolean): void => {
  clearing = value;
  if (value) {
    wiped = true;
  }
};

export const releaseWipedLatch = (): void => {
  if (!clearing) {
    wiped = false;
  }
};

export const resetDatabaseConnection = (): void => {
  if (!clearing) {
    wiped = false;
  }
  const db = cachedDb;
  cachedDb = undefined;
  cachedDbPromise = undefined;
  cachedIndexedDbFactory = undefined;
  for (const listener of resetListeners) {
    listener();
  }
  if (db) {
    try {
      db.close();
    } catch {
      // Ignore close errors on already-closed handles.
    }
  }
};

export const openDatabase = (): Promise<IDBDatabase> => {
  if (clearing || wiped) {
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  }
  const currentFactory = globalThis.indexedDB;
  if (cachedDbPromise && cachedIndexedDbFactory === currentFactory) {
    return cachedDbPromise;
  }
  if (cachedIndexedDbFactory !== currentFactory) {
    resetDatabaseConnection();
  }
  cachedIndexedDbFactory = currentFactory;
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    const openReq = currentFactory.open(DATABASE, VERSION);
    openReq.onupgradeneeded = () => {
      if (!openReq.result.objectStoreNames.contains(ASSET_STORE)) {
        openReq.result.createObjectStore(ASSET_STORE);
      }
      if (!openReq.result.objectStoreNames.contains(IDENTITY_STORE)) {
        openReq.result.createObjectStore(IDENTITY_STORE);
      }
      if (!openReq.result.objectStoreNames.contains(SNAPSHOT_STORE)) {
        openReq.result.createObjectStore(SNAPSHOT_STORE);
      }
      if (!openReq.result.objectStoreNames.contains(PARTITION_STORE)) {
        openReq.result.createObjectStore(PARTITION_STORE);
      }
    };
    openReq.onsuccess = () => {
      const db = openReq.result;
      if (clearing || wiped || cachedIndexedDbFactory !== currentFactory) {
        db.close();
        if (cachedDbPromise === promise) {
          cachedDbPromise = undefined;
        }
        reject(new Error('Cancellazione dati in corso.'));
        return;
      }
      const invalidate = () => {
        if (cachedDb === db) cachedDb = undefined;
        if (cachedDbPromise === promise) cachedDbPromise = undefined;
      };
      db.onclose = invalidate;
      db.onerror = invalidate;
      db.onversionchange = () => {
        invalidate();
        db.close();
      };
      cachedDb = db;
      resolve(db);
    };
    openReq.onerror = () => {
      if (cachedDbPromise === promise) {
        cachedDbPromise = undefined;
      }
      reject(openReq.error);
    };
  });
  cachedDbPromise = promise;
  return promise;
};

export const idbRequest = <T>(operation: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });

export const idbRead = (
  database: IDBDatabase,
  store: string,
  key: IDBValidKey = 'current',
): Promise<unknown> =>
  idbRequest(database.transaction(store).objectStore(store).get(key));

export const idbReadAllKeys = (
  database: IDBDatabase,
  store: string,
): Promise<IDBValidKey[]> =>
  idbRequest(database.transaction(store).objectStore(store).getAllKeys());

export const idbReadMany = async (
  database: IDBDatabase,
  store: string,
  keys: readonly IDBValidKey[],
): Promise<Map<IDBValidKey, unknown>> => {
  if (keys.length === 0) return new Map();
  const transaction = database.transaction(store);
  const objectStore = transaction.objectStore(store);
  const values = await Promise.all(
    keys.map(key => idbRequest(objectStore.get(key))),
  );
  const result = new Map<IDBValidKey, unknown>();
  keys.forEach((key, index) => {
    if (values[index] !== undefined) {
      result.set(key, values[index]);
    }
  });
  return result;
};

export type StoreBatchWrite = {
  store: string;
  adds?: ReadonlyArray<readonly [key: IDBValidKey, value: unknown]>;
  puts?: ReadonlyArray<readonly [key: IDBValidKey, value: unknown]>;
  deletes?: ReadonlyArray<IDBValidKey>;
};

export const queueStoreBatches = (
  transaction: IDBTransaction,
  batches: readonly StoreBatchWrite[],
) => {
  for (const batch of batches) {
    const objectStore = transaction.objectStore(batch.store);
    for (const [key, value] of batch.adds ?? []) objectStore.add(value, key);
    for (const [key, value] of batch.puts ?? []) objectStore.put(value, key);
    for (const key of batch.deletes ?? []) objectStore.delete(key);
  }
};

export const idbCommitBatch = (
  database: IDBDatabase,
  batches: readonly StoreBatchWrite[],
  abortMessage = 'Salvataggio interrotto.',
): Promise<void> => {
  const nonEmpty = batches.filter(batch =>
    Boolean(batch.adds?.length || batch.puts?.length || batch.deletes?.length),
  );
  if (nonEmpty.length === 0) return Promise.resolve();
  const storeNames = [...new Set(nonEmpty.map(batch => batch.store))];
  const txTarget: string | string[] =
    storeNames.length === 1 ? storeNames[0] : storeNames;
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(txTarget, 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new DOMException(abortMessage, 'AbortError'));
    queueStoreBatches(transaction, nonEmpty);
  });
};

export const idbWrite = (
  database: IDBDatabase,
  store: string,
  value: unknown,
  key: IDBValidKey = 'current',
): Promise<void> =>
  new Promise((resolve, reject) => {
    const transaction = database.transaction(store, 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(
        transaction.error ??
          new DOMException('Salvataggio interrotto.', 'AbortError'),
      );
    const objectStore = transaction.objectStore(store);
    if (store === ASSET_STORE) {
      objectStore.add(value, key);
    } else {
      objectStore.put(value, key);
    }
  });

export const idbDelete = (
  database: IDBDatabase,
  store: string,
  key: IDBValidKey | IDBKeyRange,
  abortMessage: string,
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const tx = database.transaction(store, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error(abortMessage));
    tx.objectStore(store).delete(key);
  });

export const deleteDatabase = (name: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const deletion = indexedDB.deleteDatabase(name);
    deletion.onsuccess = () => resolve();
    deletion.onerror = () => reject(deletion.error);
  });

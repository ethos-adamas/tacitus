export const DATABASE = 'tacitus-v3';
export const LEGACY_DATABASE = 'tacitus-v2';
export const VERSION = 2;
export const ASSET_STORE = 'assets';
export const IDENTITY_STORE = 'identity';
export const SNAPSHOT_STORE = 'snapshot';

let clearing = false;
let cachedDb: IDBDatabase | undefined;
let cachedDbPromise: Promise<IDBDatabase> | undefined;
let cachedIndexedDbFactory: IDBFactory | undefined;

export const isClearingLocalData = (): boolean => clearing;

export const setClearingLocalData = (value: boolean): void => {
  clearing = value;
};

export const resetDatabaseConnection = (): void => {
  const db = cachedDb;
  cachedDb = undefined;
  cachedDbPromise = undefined;
  cachedIndexedDbFactory = undefined;
  if (db) {
    try {
      db.close();
    } catch {
      // Ignore close errors on already-closed handles.
    }
  }
};

export const openDatabase = (): Promise<IDBDatabase> => {
  if (clearing) {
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
        openReq.result.createObjectStore(SNAPSHOT_STORE);
      }
    };
    openReq.onsuccess = () => {
      const db = openReq.result;
      if (clearing || cachedIndexedDbFactory !== currentFactory) {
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
    if (store === ASSET_STORE) {
      transaction.objectStore(store).add(value, key);
    } else {
      transaction.objectStore(store).put(value, key);
    }
  });

export const idbDelete = (
  database: IDBDatabase,
  store: string,
  key: IDBValidKey,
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

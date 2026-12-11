import { parseNickname } from '../../domain/identitaLocale';
import {
  parseBundleMigrazione,
  type BundleMigrazione,
} from '../../domain/mergeIdentita';
import type {
  PersistedDeviceSyncState,
  PersistedState,
} from '../../domain/persistenza';
import type { LocalIdentity } from '../identity/localIdentityTypes';
import {
  clearActiveLockKey,
  parseAppLockRecord,
  type AppLockRecord,
} from '../security/appLock';
import { clearAllBrowserPreferences } from './browserPreferences';
import {
  awaitPendingAssetOps,
  deleteContactAlbums,
  loadAlbum,
  loadFile,
  saveAlbum,
  saveFile,
} from './encryptedAssetStore';
import {
  DATABASE,
  IDENTITY_STORE,
  LEGACY_DATABASE,
  SNAPSHOT_STORE,
  deleteDatabase,
  idbDelete,
  idbRead,
  idbWrite,
  isClearingLocalData,
  openDatabase,
  resetDatabaseConnection,
  setClearingLocalData,
} from './idbConnection';
import {
  decryptSnapshot,
  encryptSnapshot,
  openValue,
  parseLocalIdentity,
  parsePersistedState,
  sealValue,
  type EncryptedSnapshot,
} from './snapshotCodec';

const STORAGE_VERSION_KEY = 'tacitus.storage.version';

export type { EncryptedSnapshot, PersistedDeviceSyncState, PersistedState };
export {
  decryptSnapshot,
  deleteContactAlbums,
  encryptSnapshot,
  loadAlbum,
  loadFile,
  parsePersistedState,
  resetDatabaseConnection,
  saveAlbum,
  saveFile,
};

type QueuedSnapshot = {
  identity: LocalIdentity;
  state: PersistedState;
  waiters: Array<{
    resolve: () => void;
    reject: (reason: unknown) => void;
  }>;
};

let activeSavePromise: Promise<void> | undefined;
let nextSnapshot: QueuedSnapshot | undefined;
let pendingIdentityOps: Promise<unknown> = Promise.resolve();

export const resetLegacyData = async (): Promise<void> => {
  if (localStorage.getItem(STORAGE_VERSION_KEY) === '3') return;
  await deleteDatabase(LEGACY_DATABASE);
  localStorage.removeItem('tacitus.theme');
  localStorage.removeItem('tacitus.notifications');
  localStorage.removeItem('tacitus.notifications.denied');
  localStorage.setItem(STORAGE_VERSION_KEY, '3');
};

export const loadIdentity = async (): Promise<LocalIdentity | undefined> => {
  const database = await openDatabase();
  const value = await idbRead(database, IDENTITY_STORE, 'current');
  if (!value) return undefined;
  return parseLocalIdentity(value);
};

export const saveIdentity = (identity: LocalIdentity): Promise<void> => {
  if (isClearingLocalData()) {
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  }
  const op = pendingIdentityOps
    .catch(() => undefined)
    .then(async () => {
      if (isClearingLocalData()) {
        throw new Error('Cancellazione dati in corso.');
      }
      const database = await openDatabase();
      await idbWrite(database, IDENTITY_STORE, identity);
    });
  pendingIdentityOps = op;
  return op;
};

export const updateStoredIdentityNickname = (
  newNickname: string,
): Promise<LocalIdentity | undefined> => {
  let normalized: string;
  try {
    normalized = parseNickname(newNickname);
  } catch (err) {
    return Promise.reject(err);
  }
  if (isClearingLocalData()) {
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  }
  const op = pendingIdentityOps
    .catch(() => undefined)
    .then(async () => {
      if (isClearingLocalData()) {
        throw new Error('Cancellazione dati in corso.');
      }
      const stored = await loadIdentity();
      if (!stored) return undefined;
      const updated: LocalIdentity = {
        ...stored,
        ...(stored.identityNickname
          ? {}
          : { identityNickname: stored.nickname }),
        nickname: normalized,
      };
      const database = await openDatabase();
      await idbWrite(database, IDENTITY_STORE, updated);
      return updated;
    });
  pendingIdentityOps = op;
  return op;
};

export const loadAppLockRecord = async (): Promise<
  AppLockRecord | undefined
> => {
  const database = await openDatabase();
  const value = await idbRead(database, IDENTITY_STORE, 'app-lock');
  if (!value) return undefined;
  return parseAppLockRecord(value);
};

export const saveAppLockRecord = async (
  appLockRecord: AppLockRecord,
): Promise<void> => {
  const database = await openDatabase();
  await idbWrite(database, IDENTITY_STORE, appLockRecord, 'app-lock');
};

export const deleteAppLockRecord = async (): Promise<void> => {
  const database = await openDatabase();
  await idbDelete(
    database,
    IDENTITY_STORE,
    'app-lock',
    'Rimozione configurazione blocco non riuscita.',
  );
};

export const loadState = async (
  identity: LocalIdentity,
): Promise<PersistedState | undefined> => {
  const database = await openDatabase();
  const encrypted = await idbRead(database, SNAPSHOT_STORE, 'current');
  if (!encrypted) return undefined;
  return parsePersistedState(await openValue(identity, encrypted));
};

export const saveState = async (
  identity: LocalIdentity,
  state: PersistedState,
): Promise<void> => {
  const encrypted = await sealValue(identity, state);
  const database = await openDatabase();
  await idbWrite(database, SNAPSHOT_STORE, encrypted);
};

export const savePendingMigration = async (
  identity: LocalIdentity,
  bundle: BundleMigrazione,
): Promise<void> => {
  const encrypted = await sealValue(identity, bundle);
  const database = await openDatabase();
  await idbWrite(database, SNAPSHOT_STORE, encrypted, 'pending-migration');
};

export const loadPendingMigration = async (
  identity: LocalIdentity,
): Promise<BundleMigrazione | undefined> => {
  const database = await openDatabase();
  const encrypted = await idbRead(
    database,
    SNAPSHOT_STORE,
    'pending-migration',
  );
  if (!encrypted) return undefined;
  return parseBundleMigrazione(await openValue(identity, encrypted));
};

export const deletePendingMigration = async (): Promise<void> => {
  const database = await openDatabase();
  await idbDelete(
    database,
    SNAPSHOT_STORE,
    'pending-migration',
    'Rimozione pacchetto di migrazione non riuscita.',
  );
};

const pumpStateSave = async (): Promise<void> => {
  try {
    while (nextSnapshot) {
      const batch = nextSnapshot;
      nextSnapshot = undefined;
      if (isClearingLocalData()) {
        const err = new Error('Cancellazione dati in corso.');
        batch.waiters.forEach(waiter => waiter.reject(err));
        return;
      }
      try {
        await saveState(batch.identity, batch.state);
        batch.waiters.forEach(waiter => waiter.resolve());
      } catch (reason) {
        batch.waiters.forEach(waiter => waiter.reject(reason));
      }
    }
  } finally {
    activeSavePromise = undefined;
    if (nextSnapshot && !isClearingLocalData()) {
      activeSavePromise = Promise.resolve().then(pumpStateSave);
    }
  }
};

export const enqueueStateSave = (
  identity: LocalIdentity,
  state: PersistedState,
): Promise<void> => {
  if (isClearingLocalData()) {
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  }
  return new Promise<void>((resolve, reject) => {
    if (nextSnapshot) {
      nextSnapshot.identity = identity;
      nextSnapshot.state = state;
      nextSnapshot.waiters.push({ resolve, reject });
    } else {
      nextSnapshot = {
        identity,
        state,
        waiters: [{ resolve, reject }],
      };
    }
    if (!activeSavePromise) {
      activeSavePromise = Promise.resolve().then(pumpStateSave);
    }
  });
};

export const clearLocalData = async (): Promise<void> => {
  setClearingLocalData(true);
  clearActiveLockKey();
  if (nextSnapshot) {
    const queued = nextSnapshot;
    nextSnapshot = undefined;
    const err = new Error('Cancellazione dati in corso.');
    queued.waiters.forEach(waiter => waiter.reject(err));
  }
  try {
    await activeSavePromise?.catch(() => undefined);
    await pendingIdentityOps.catch(() => undefined);
    await awaitPendingAssetOps();
    resetDatabaseConnection();
    await deleteDatabase(DATABASE);
    clearAllBrowserPreferences();
    localStorage.clear();
  } finally {
    setClearingLocalData(false);
  }
};

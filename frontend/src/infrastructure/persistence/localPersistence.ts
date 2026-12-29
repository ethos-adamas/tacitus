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
import { isHybridPublicKeyBytes } from '../protocol/protocolAdapter';
import {
  clearActiveLockKey,
  getActiveLockKey,
  isLockWrappedSnapshot,
  openWithLockKey,
  parseAppLockRecord,
  sealWithLockKey,
  type AppLockRecord,
} from '../security/appLock';
import {
  APP_LOCKED_ERROR_MESSAGE,
  assertNoAppLockRecordInDb,
  awaitActiveRewrap,
  getActiveRewrapPromise,
  getRewrapGeneration,
  incrementRewrapGeneration,
  isAppLockKnownEnabled,
  setActiveRewrapPromise,
  setAppLockKnownEnabled,
} from './appLockBarrier';
import { clearAllBrowserPreferences } from './browserPreferences';
import {
  clearInterruptedMerge,
  mergeLinkedIdentity,
} from './linkedIdentityMerge';
import {
  awaitPendingAssetOps,
  deleteContactAlbums,
  getPendingAssetOps,
  loadAlbum,
  loadFile,
  saveAlbum,
  saveFile,
} from './encryptedAssetStore';
import {
  ASSET_STORE,
  DATABASE,
  IDENTITY_STORE,
  LEGACY_DATABASE,
  PARTITION_STORE,
  SNAPSHOT_STORE,
  deleteDatabase,
  idbCommitBatch,
  idbDelete,
  idbRead,
  idbReadAllKeys,
  idbReadMany,
  idbWrite,
  isClearInProgress,
  isClearingLocalData,
  isLocalDataWiped,
  onDatabaseConnectionReset,
  openDatabase,
  releaseWipedLatch,
  resetDatabaseConnection,
  setClearingLocalData,
  type StoreBatchWrite,
} from './idbConnection';
import {
  decryptSnapshot,
  encryptSnapshot,
  invalidData,
  openValue,
  parseEncryptedSnapshot,
  parseLocalIdentity,
  parsePersistedState,
  sealValue,
  type EncryptedSnapshot,
  type StoredSnapshot,
} from './snapshotCodec';
import {
  META_PARTITION_KEY,
  PARTITION_SCHEMA_VERSION,
  PROFILE_PARTITION_KEY,
  SAVED_PARTITION_KEY,
  conversationPartitionKey,
  createSavedPartitionSnapshot,
  diffDirtyPartitions,
  extractPartitionedView,
  groupPartitionKey,
  matchesSavedContext,
  parsePartitionedMeta,
  reassemblePartitionedState,
  type SavedPartitionSnapshot,
} from './statePartitions';
import {
  awaitPendingVoiceCacheOps,
  clearCachedVoiceBlobs,
  getPendingVoiceCacheOps,
  rewrapCachedVoiceBlobs,
} from './voiceCache';

const STORAGE_VERSION_KEY = 'tacitus.storage.version';
const LEGACY_SNAPSHOT_KEY = 'current';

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

export type SaveStateOptions = Readonly<{
  lockKey?: CryptoKey;
  expectedLockEnabled?: boolean;
}>;

type QueuedSnapshot = {
  identity: LocalIdentity;
  state: PersistedState;
  lockKey: CryptoKey | undefined;
  expectedLockEnabled: boolean;
  rewrapGeneration: number;
  rewrapBarrier: Promise<void> | undefined;
  waiters: Array<{
    resolve: () => void;
    reject: (reason: unknown) => void;
  }>;
};

let activeSavePromise: Promise<void> | undefined;
let nextSnapshot: QueuedSnapshot | undefined;
let pendingIdentityOps: Promise<unknown> = Promise.resolve();
let lastSavedPartitionRefs: SavedPartitionSnapshot | undefined;

onDatabaseConnectionReset(() => {
  lastSavedPartitionRefs = undefined;
});

export const resetLegacyData = async (): Promise<void> => {
  if (localStorage.getItem(STORAGE_VERSION_KEY) === '5') return;
  await deleteDatabase(LEGACY_DATABASE);
  localStorage.removeItem('tacitus.theme');
  localStorage.removeItem('tacitus.notifications');
  localStorage.removeItem('tacitus.notifications.denied');
  localStorage.setItem(STORAGE_VERSION_KEY, '5');
};

const isLegacyPreV5IdentityRecord = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.provider === 'browser' &&
    record.publicKey instanceof Uint8Array &&
    !isHybridPublicKeyBytes(record.publicKey)
  );
};

export const loadIdentity = async (): Promise<LocalIdentity | undefined> => {
  if (isLocalDataWiped() && !isClearInProgress()) return undefined;
  const database = await openDatabase();
  const value = await idbRead(database, IDENTITY_STORE, 'current');
  if (!value) return undefined;
  await clearInterruptedMerge(database).catch(() => undefined);
  if (isLegacyPreV5IdentityRecord(value)) {
    await clearLocalData();
    releaseWipedLatch();
    try {
      localStorage.setItem(STORAGE_VERSION_KEY, '5');
    } catch {
      // Ignore storage quota / sandbox errors during cutover cleanup.
    }
    return undefined;
  }
  return parseLocalIdentity(value);
};

export const saveIdentity = (identity: LocalIdentity): Promise<void> => {
  if (isClearInProgress()) {
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  }
  const op = pendingIdentityOps
    .catch(() => undefined)
    .then(async () => {
      if (isClearInProgress()) {
        throw new Error('Cancellazione dati in corso.');
      }
      releaseWipedLatch();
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
  if (!value) {
    setAppLockKnownEnabled(false);
    return undefined;
  }
  const parsed = parseAppLockRecord(value);
  setAppLockKnownEnabled(true);
  return parsed;
};

export const saveAppLockRecord = async (
  appLockRecord: AppLockRecord,
): Promise<void> => {
  const database = await openDatabase();
  await idbWrite(database, IDENTITY_STORE, appLockRecord, 'app-lock');
  setAppLockKnownEnabled(true);
};

export const deleteAppLockRecord = async (): Promise<void> => {
  const database = await openDatabase();
  await idbDelete(
    database,
    IDENTITY_STORE,
    'app-lock',
    'Rimozione configurazione blocco non riuscita.',
  );
  setAppLockKnownEnabled(false);
};

export const isStoredStateLocked = async (): Promise<boolean> => {
  const database = await openDatabase();
  const partitionMeta = await idbRead(
    database,
    PARTITION_STORE,
    META_PARTITION_KEY,
  );
  if (partitionMeta !== undefined) {
    if (isLockWrappedSnapshot(partitionMeta)) return true;
    const keys = await idbReadAllKeys(database, PARTITION_STORE);
    const otherKeys = keys.filter(key => key !== META_PARTITION_KEY);
    if (otherKeys.length > 0) {
      const entries = await idbReadMany(database, PARTITION_STORE, otherKeys);
      for (const value of entries.values()) {
        if (isLockWrappedSnapshot(value)) return true;
      }
    }
    return false;
  }
  const legacySnapshot = await idbRead(
    database,
    SNAPSHOT_STORE,
    LEGACY_SNAPSHOT_KEY,
  );
  if (legacySnapshot !== undefined) {
    return isLockWrappedSnapshot(legacySnapshot);
  }
  return false;
};

const rewrapStoredRecord = async (
  identity: LocalIdentity,
  stored: unknown,
  previousLockKey: CryptoKey | undefined,
  nextLockKey: CryptoKey | undefined,
  verifyStorageKey: boolean,
): Promise<StoredSnapshot> => {
  let innerRaw: unknown = stored;
  if (isLockWrappedSnapshot(stored)) {
    if (!previousLockKey) {
      throw new Error('App bloccata: inserisci il codice di sblocco.');
    }
    innerRaw = await openWithLockKey(previousLockKey, stored);
  }
  const inner = parseEncryptedSnapshot(innerRaw);
  if (verifyStorageKey) {
    await decryptSnapshot(identity.storageKey, inner);
  }
  if (nextLockKey) {
    return sealWithLockKey(nextLockKey, inner);
  }
  return inner;
};

const withStorageRewrite = async (
  rewrite: (database: IDBDatabase) => Promise<void>,
): Promise<void> => {
  if (isClearingLocalData()) {
    throw new Error('Cancellazione dati in corso.');
  }
  const prevRewrap = getActiveRewrapPromise();
  const prevSave = activeSavePromise;
  const prevAssets = getPendingAssetOps();
  const prevVoice = getPendingVoiceCacheOps();
  const prevIdentity = pendingIdentityOps;

  const run = async (): Promise<void> => {
    await prevSave?.catch(() => undefined);
    await prevAssets.catch(() => undefined);
    await prevVoice.catch(() => undefined);
    await prevIdentity.catch(() => undefined);
    if (isClearingLocalData()) {
      throw new Error('Cancellazione dati in corso.');
    }
    lastSavedPartitionRefs = undefined;
    await rewrite(await openDatabase());
    incrementRewrapGeneration();
    lastSavedPartitionRefs = undefined;
  };

  const op = (prevRewrap ?? Promise.resolve()).catch(() => undefined).then(run);
  setActiveRewrapPromise(op);
  pendingIdentityOps = op;
  try {
    await op;
  } finally {
    if (getActiveRewrapPromise() === op) {
      setActiveRewrapPromise(undefined);
    }
  }
};

export const rewrapEncryptedState = (
  identity: LocalIdentity,
  previousLockKey: CryptoKey | undefined,
  nextLockKey: CryptoKey | undefined,
): Promise<void> =>
  withStorageRewrite(async database => {
    const stores = [PARTITION_STORE, SNAPSHOT_STORE, ASSET_STORE] as const;
    const storeKeyLists = await Promise.all(
      stores.map(store => idbReadAllKeys(database, store)),
    );
    const storeEntries = await Promise.all(
      stores.map((store, index) =>
        idbReadMany(database, store, storeKeyLists[index]),
      ),
    );

    const batches: StoreBatchWrite[] = [];
    for (let index = 0; index < stores.length; index += 1) {
      const store = stores[index];
      const entries = storeEntries[index];
      if (entries.size === 0) continue;
      const rewrapped = await Promise.all(
        [...entries.entries()].map(async ([key, stored]) => {
          const shouldVerify =
            (store === PARTITION_STORE && key === META_PARTITION_KEY) ||
            (store === SNAPSHOT_STORE && key === LEGACY_SNAPSHOT_KEY);
          const nextValue = await rewrapStoredRecord(
            identity,
            stored,
            previousLockKey,
            nextLockKey,
            shouldVerify,
          );
          return [key, nextValue] as const;
        }),
      );
      batches.push({ store, puts: rewrapped });
    }

    await idbCommitBatch(
      database,
      batches,
      'Aggiornamento cifratura locale interrotto.',
    );
    await rewrapCachedVoiceBlobs(previousLockKey, nextLockKey);
    setAppLockKnownEnabled(nextLockKey !== undefined);
  });

export const loadState = async (
  identity: LocalIdentity,
): Promise<PersistedState | undefined> => {
  const database = await openDatabase();
  const encryptedMeta = await idbRead(
    database,
    PARTITION_STORE,
    META_PARTITION_KEY,
  );
  if (encryptedMeta !== undefined) {
    if (isLockWrappedSnapshot(encryptedMeta)) {
      setAppLockKnownEnabled(true);
    }
    const rawMeta = await openValue(identity, encryptedMeta);
    const parsedMeta = parsePartitionedMeta(rawMeta);
    const keysToRead: string[] = [
      ...parsedMeta.conversationIds.map(conversationPartitionKey),
      ...parsedMeta.groupIds.map(groupPartitionKey),
      ...(parsedMeta.hasSavedMessages ? [SAVED_PARTITION_KEY] : []),
      ...(parsedMeta.rawMeta.hasProfiles === true
        ? [PROFILE_PARTITION_KEY]
        : []),
    ];
    const encryptedPartitions = await idbReadMany(
      database,
      PARTITION_STORE,
      keysToRead,
    );
    const decryptedEntries = await Promise.all(
      keysToRead.map(async key => {
        const encrypted = encryptedPartitions.get(key);
        if (key === PROFILE_PARTITION_KEY) {
          // A lost or unreadable cache of profile photos is repairable by sync.
          // Keep the rest of the encrypted history available.
          const profiles =
            encrypted === undefined
              ? undefined
              : await openValue(identity, encrypted).catch(() => undefined);
          return [key, profiles] as const;
        }
        if (encrypted === undefined) {
          return invalidData();
        }
        return [key, await openValue(identity, encrypted)] as const;
      }),
    );
    const decryptedMap = new Map<string, unknown>(decryptedEntries);
    const persisted = reassemblePartitionedState(parsedMeta, decryptedMap);
    const activeLockKey = getActiveLockKey();
    if (
      !matchesSavedContext(
        lastSavedPartitionRefs,
        database,
        identity,
        activeLockKey,
      )
    ) {
      lastSavedPartitionRefs = createSavedPartitionSnapshot(
        database,
        identity,
        activeLockKey,
        extractPartitionedView(persisted),
      );
    }
    return persisted;
  }

  const encrypted = await idbRead(
    database,
    SNAPSHOT_STORE,
    LEGACY_SNAPSHOT_KEY,
  );
  if (!encrypted) return undefined;
  return parsePersistedState(await openValue(identity, encrypted));
};

const savePartitionedState = async (
  identity: LocalIdentity,
  state: PersistedState,
  options: SaveStateOptions | undefined,
  commit: (
    db: IDBDatabase,
    batches: readonly StoreBatchWrite[],
  ) => Promise<void>,
): Promise<void> => {
  if (isClearingLocalData()) {
    throw new Error('Cancellazione dati in corso.');
  }
  const hasExplicitLockKey = options !== undefined && 'lockKey' in options;
  const activeLockKey = hasExplicitLockKey
    ? options.lockKey
    : getActiveLockKey();
  const expectedLockEnabled =
    options?.expectedLockEnabled ??
    (activeLockKey !== undefined ? true : isAppLockKnownEnabled());
  if (expectedLockEnabled && !activeLockKey) {
    throw new Error(APP_LOCKED_ERROR_MESSAGE);
  }
  const database = await openDatabase();
  if (!activeLockKey) {
    await assertNoAppLockRecordInDb(database);
  }
  const nextView = extractPartitionedView(state);
  const previous = matchesSavedContext(
    lastSavedPartitionRefs,
    database,
    identity,
    activeLockKey,
  )
    ? lastSavedPartitionRefs
    : undefined;

  let needsLegacyCleanup = false;
  let existingStoreKeys: IDBValidKey[] | undefined;
  if (!previous) {
    const [keys, legacyRecord] = await Promise.all([
      idbReadAllKeys(database, PARTITION_STORE),
      idbRead(database, SNAPSHOT_STORE, LEGACY_SNAPSHOT_KEY),
    ]);
    existingStoreKeys = keys;
    needsLegacyCleanup = legacyRecord !== undefined;
  }

  const diff = diffDirtyPartitions(previous, nextView, existingStoreKeys);
  const hasPartitionChanges =
    diff.dirtyMeta ||
    diff.dirtyProfiles ||
    diff.dirtyConvIds.length > 0 ||
    diff.dirtyGroupIds.length > 0 ||
    diff.dirtySaved ||
    diff.deletedKeys.length > 0;
  if (!hasPartitionChanges && !needsLegacyCleanup) {
    return;
  }

  const sealOptions = {
    lockKey: activeLockKey,
    expectedLockEnabled,
  };
  const encryptTasks: Array<Promise<readonly [string, StoredSnapshot]>> = [];
  if (diff.dirtyProfiles && nextView.profiles) {
    const { perIdentita, dispositiviAbilitati } = nextView.profiles;
    encryptTasks.push(
      sealValue(
        identity,
        { perIdentita, dispositiviAbilitati },
        sealOptions,
      ).then(sealed => [PROFILE_PARTITION_KEY, sealed] as const),
    );
  }
  if (diff.dirtyMeta) {
    encryptTasks.push(
      sealValue(identity, nextView.meta, sealOptions).then(
        sealed => [META_PARTITION_KEY, sealed] as const,
      ),
    );
  }
  for (const tacitusId of diff.dirtyConvIds) {
    const messaggi = nextView.convMessages.get(tacitusId);
    if (!messaggi) continue;
    encryptTasks.push(
      sealValue(
        identity,
        {
          version: PARTITION_SCHEMA_VERSION,
          tacitusId,
          messaggi,
        },
        sealOptions,
      ).then(sealed => [conversationPartitionKey(tacitusId), sealed] as const),
    );
  }
  for (const groupId of diff.dirtyGroupIds) {
    const messaggi = nextView.groupMessages.get(groupId);
    if (!messaggi) continue;
    encryptTasks.push(
      sealValue(
        identity,
        {
          version: PARTITION_SCHEMA_VERSION,
          groupId,
          messaggi,
        },
        sealOptions,
      ).then(sealed => [groupPartitionKey(groupId), sealed] as const),
    );
  }
  if (diff.dirtySaved && nextView.savedMessages !== undefined) {
    encryptTasks.push(
      sealValue(
        identity,
        {
          version: PARTITION_SCHEMA_VERSION,
          messaggi: nextView.savedMessages,
        },
        sealOptions,
      ).then(sealed => [SAVED_PARTITION_KEY, sealed] as const),
    );
  }

  const puts = await Promise.all(encryptTasks);
  const batches: StoreBatchWrite[] = [
    {
      store: PARTITION_STORE,
      puts,
      deletes: diff.deletedKeys,
    },
  ];
  if (needsLegacyCleanup) {
    batches.push({
      store: SNAPSHOT_STORE,
      deletes: [LEGACY_SNAPSHOT_KEY],
    });
  }

  await commit(database, batches);

  if (!isClearingLocalData() && getActiveLockKey() === activeLockKey) {
    lastSavedPartitionRefs = createSavedPartitionSnapshot(
      database,
      identity,
      activeLockKey,
      nextView,
    );
  } else {
    lastSavedPartitionRefs = undefined;
  }
};

export const saveState = (
  identity: LocalIdentity,
  state: PersistedState,
  options?: SaveStateOptions,
) => savePartitionedState(identity, state, options, idbCommitBatch);

export const saveMergedIdentity = (
  identity: LocalIdentity,
  state: PersistedState,
  bundle: BundleMigrazione,
  options: SaveStateOptions,
  assertCurrent: () => void,
): Promise<void> =>
  withStorageRewrite(() =>
    savePartitionedState(identity, state, options, (db, partitions) =>
      mergeLinkedIdentity(
        db,
        identity,
        bundle,
        options,
        partitions,
        assertCurrent,
      ),
    ),
  );

export const savePendingMigration = async (
  identity: LocalIdentity,
  bundle: BundleMigrazione,
): Promise<void> => {
  if (isClearingLocalData()) {
    throw new Error('Cancellazione dati in corso.');
  }
  const lockKey = getActiveLockKey();
  const expectedLockEnabled = lockKey !== undefined || isAppLockKnownEnabled();
  const capturedGeneration = getRewrapGeneration();
  const rewrapBarrier = getActiveRewrapPromise();
  if (expectedLockEnabled && !lockKey) {
    throw new Error(APP_LOCKED_ERROR_MESSAGE);
  }
  if (rewrapBarrier) {
    await rewrapBarrier.catch(() => undefined);
  }
  if (isClearingLocalData()) {
    throw new Error('Cancellazione dati in corso.');
  }
  if (capturedGeneration !== getRewrapGeneration()) {
    throw new Error('Aggiornamento cifratura locale in corso.');
  }
  const database = await openDatabase();
  if (!lockKey) {
    await assertNoAppLockRecordInDb(database);
  }
  const encrypted = await sealValue(identity, bundle, {
    lockKey,
    expectedLockEnabled,
  });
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
      if (
        nextSnapshot.rewrapBarrier &&
        nextSnapshot.rewrapBarrier === getActiveRewrapPromise()
      ) {
        break;
      }
      const batch = nextSnapshot;
      nextSnapshot = undefined;
      if (isClearingLocalData()) {
        const err = new Error('Cancellazione dati in corso.');
        batch.waiters.forEach(waiter => waiter.reject(err));
        return;
      }
      if (batch.rewrapGeneration !== getRewrapGeneration()) {
        batch.waiters.forEach(waiter => waiter.resolve());
        continue;
      }
      try {
        await saveState(batch.identity, batch.state, {
          lockKey: batch.lockKey,
          expectedLockEnabled: batch.expectedLockEnabled,
        });
        batch.waiters.forEach(waiter => waiter.resolve());
      } catch (reason) {
        batch.waiters.forEach(waiter => waiter.reject(reason));
      }
    }
  } finally {
    activeSavePromise = undefined;
    if (nextSnapshot && !isClearingLocalData()) {
      const barrier = nextSnapshot.rewrapBarrier;
      nextSnapshot.rewrapBarrier = undefined;
      activeSavePromise = (
        barrier ? barrier.catch(() => undefined) : Promise.resolve()
      ).then(pumpStateSave);
    }
  }
};

export const enqueueStateSave = (
  identity: LocalIdentity,
  state: PersistedState,
  options?: SaveStateOptions,
): Promise<void> => {
  if (isClearingLocalData()) {
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  }
  const hasExplicitLockKey = options !== undefined && 'lockKey' in options;
  const lockKey = hasExplicitLockKey ? options.lockKey : getActiveLockKey();
  const expectedLockEnabled =
    options?.expectedLockEnabled ??
    (lockKey !== undefined ? true : isAppLockKnownEnabled());
  if (expectedLockEnabled && !lockKey) {
    return Promise.reject(new Error(APP_LOCKED_ERROR_MESSAGE));
  }
  const rewrapGeneration = getRewrapGeneration();
  const rewrapBarrier = getActiveRewrapPromise();
  return new Promise<void>((resolve, reject) => {
    if (nextSnapshot) {
      nextSnapshot.identity = identity;
      nextSnapshot.state = state;
      nextSnapshot.lockKey = lockKey;
      nextSnapshot.expectedLockEnabled = expectedLockEnabled;
      nextSnapshot.rewrapGeneration = rewrapGeneration;
      nextSnapshot.rewrapBarrier = rewrapBarrier;
      nextSnapshot.waiters.push({ resolve, reject });
    } else {
      nextSnapshot = {
        identity,
        state,
        lockKey,
        expectedLockEnabled,
        rewrapGeneration,
        rewrapBarrier,
        waiters: [{ resolve, reject }],
      };
    }
    if (!activeSavePromise) {
      const barrier = nextSnapshot.rewrapBarrier;
      nextSnapshot.rewrapBarrier = undefined;
      activeSavePromise = (
        barrier ? barrier.catch(() => undefined) : Promise.resolve()
      ).then(pumpStateSave);
    }
  });
};

export const clearLocalData = async (): Promise<void> => {
  setClearingLocalData(true);
  clearActiveLockKey();
  setAppLockKnownEnabled(false);
  lastSavedPartitionRefs = undefined;
  if (nextSnapshot) {
    const queued = nextSnapshot;
    nextSnapshot = undefined;
    const err = new Error('Cancellazione dati in corso.');
    queued.waiters.forEach(waiter => waiter.reject(err));
  }
  try {
    await awaitActiveRewrap();
    await activeSavePromise?.catch(() => undefined);
    await pendingIdentityOps.catch(() => undefined);
    await awaitPendingAssetOps();
    await awaitPendingVoiceCacheOps();
    resetDatabaseConnection();
    await deleteDatabase(DATABASE);
    await clearCachedVoiceBlobs();
    clearAllBrowserPreferences();
    localStorage.clear();
  } finally {
    lastSavedPartitionRefs = undefined;
    setClearingLocalData(false);
  }
};

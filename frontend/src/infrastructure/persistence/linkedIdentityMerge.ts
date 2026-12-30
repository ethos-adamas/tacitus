import type { BundleMigrazione } from '../../domain/mergeIdentita';
import type { LocalIdentity } from '../identity/localIdentityTypes';
import { getActiveLockKey, LOCK_WRAPPER_BYTES } from '../security/appLock';
import { APP_LOCKED_ERROR_MESSAGE } from './appLockBarrier';
import { sealedBytes } from './assetByteIndex';
import { checkpointPrefix } from './attachmentRecord';
import { migrateStoredAssets } from './encryptedAssetStore';
import { gifCacheKeys } from './gifCache';
import {
  ASSET_STORE,
  IDENTITY_STORE,
  PARTITION_STORE,
  SNAPSHOT_STORE,
  idbDelete,
  idbRead,
  idbReadAllKeys,
  idbRequest,
  idbWrite,
  isClearingLocalData,
  openDatabase,
  queueStoreBatches,
  type StoreBatchWrite,
} from './idbConnection';
import {
  invalidData,
  parseLocalIdentity,
  sealValue,
  type SealValueOptions,
} from './snapshotCodec';
import { migrateStickerLibrary } from './stickerPacks';
import { migrateGifLibrary } from './gifLibrary';

const mergeLock = 'tacitus-merge-storage';

// An interrupted browser may leave temporary ciphertext behind. Only collect
// it when no other tab can be preparing a merge against the same database.
export const clearInterruptedMerge = async (db: IDBDatabase) => {
  if (!globalThis.navigator?.locks) return;
  await navigator.locks.request(
    mergeLock,
    { ifAvailable: true },
    async lock => {
      if (!lock) return;
      const range = IDBKeyRange.bound([mergeLock], [mergeLock, []]);
      const table = db.transaction(SNAPSHOT_STORE).objectStore(SNAPSHOT_STORE);
      if (await idbRequest(table.getKey(range)))
        await idbDelete(
          db,
          SNAPSHOT_STORE,
          range,
          'Pulizia temporanea non riuscita.',
        );
    },
  );
};

export const transferInProgress = () =>
  new Error(
    'Completa o annulla i trasferimenti in sospeso prima di unire le chat.',
  );

export const assertNoPendingTransfers = async () => {
  const keys = await idbReadAllKeys(await openDatabase(), SNAPSHOT_STORE);
  if (
    keys.some(
      key => typeof key === 'string' && key.startsWith(checkpointPrefix),
    )
  )
    throw transferInProgress();
};

// Crypto cannot run inside a live IndexedDB transaction. Stage one encrypted
// record at a time, then promote them with the ID and histories in a single
// transaction. Originals are untouched if space runs out or the app locks.
const promote = (
  db: IDBDatabase,
  range: IDBKeyRange,
  batches: readonly StoreBatchWrite[],
  stagedCount: number,
  check: () => void,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const tx = db.transaction(
      [IDENTITY_STORE, PARTITION_STORE, ASSET_STORE, SNAPSHOT_STORE],
      'readwrite',
    );
    let failure: unknown;
    let remaining = stagedCount;
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(failure ?? tx.error ?? new Error('Unione interrotta.'));
    const request = tx.objectStore(SNAPSHOT_STORE).openCursor(range);
    request.onsuccess = () => {
      try {
        const cursor = request.result;
        if (!cursor) {
          if (remaining !== 0) return invalidData();
          check();
          queueStoreBatches(tx, batches);
          return;
        }
        const key = cursor.key;
        if (
          !Array.isArray(key) ||
          key.length !== 4 ||
          (key[2] !== ASSET_STORE && key[2] !== SNAPSHOT_STORE) ||
          typeof key[3] !== 'string'
        )
          return invalidData();
        tx.objectStore(key[2]).put(cursor.value, key[3]);
        remaining--;
        cursor.delete();
        cursor.continue();
      } catch (reason) {
        failure = reason;
        tx.abort();
      }
    };
  });

const commitMerge = async (
  db: IDBDatabase,
  target: LocalIdentity,
  bundle: BundleMigrazione,
  context: SealValueOptions,
  partitions: readonly StoreBatchWrite[],
  assertCurrent: () => void,
) => {
  const check = () => {
    if (isClearingLocalData() || getActiveLockKey() !== context.lockKey)
      throw new Error(APP_LOCKED_ERROR_MESSAGE);
    assertCurrent();
  };
  check();
  const source = parseLocalIdentity(await idbRead(db, IDENTITY_STORE));
  if (source.tacitusId !== bundle.sorgenteTacitusId) return invalidData();
  await assertNoPendingTransfers();
  const prefix = [mergeLock, crypto.randomUUID()];
  const range = IDBKeyRange.bound(prefix, [...prefix, []]);
  let stagedCount = 0;
  const stage = async (store: string, key: string, value: unknown) => {
    check();
    const sealed = await sealValue(target, value, context);
    await idbWrite(db, SNAPSHOT_STORE, sealed, [...prefix, store, key]);
    stagedCount++;
    return sealedBytes(sealed) - (context.lockKey ? LOCK_WRAPPER_BYTES : 0);
  };
  const stageIndex = async (key: string, value: unknown) => {
    await stage(SNAPSHOT_STORE, key, value);
  };
  try {
    await migrateStickerLibrary(db, source, context, stageIndex);
    await migrateGifLibrary(db, source, context, stageIndex);
    await migrateStoredAssets(
      db,
      source,
      target,
      context,
      (key, value) => stage(ASSET_STORE, key, value),
      stageIndex,
    );
    const migration = await sealValue(target, bundle, context);
    check();
    await promote(
      db,
      range,
      [
        ...partitions,
        { store: IDENTITY_STORE, puts: [['current', target]] },
        {
          store: SNAPSHOT_STORE,
          puts: [['pending-migration', migration]],
          deletes: gifCacheKeys,
        },
      ],
      stagedCount,
      check,
    );
  } catch (reason) {
    await idbDelete(
      db,
      SNAPSHOT_STORE,
      range,
      'Pulizia temporanea non riuscita.',
    ).catch(() => undefined);
    if (reason instanceof DOMException && reason.name === 'QuotaExceededError')
      throw new Error(
        'Spazio insufficiente per unire le chat. Libera spazio e riprova.',
      );
    throw reason;
  }
};

export const mergeLinkedIdentity = async (
  ...args: Parameters<typeof commitMerge>
) => {
  if (!globalThis.navigator?.locks) return commitMerge(...args);
  return navigator.locks.request(mergeLock, () => commitMerge(...args));
};

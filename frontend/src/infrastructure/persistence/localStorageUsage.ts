import type { LocalIdentity } from '../identity/localIdentityTypes';
import type { SyncedAssetKind } from '../media/assetSyncBridge';
import { getActiveLockKey } from '../security/appLock';
import { checkpointPrefix } from './attachmentRecord';
import {
  APP_LOCKED_ERROR_MESSAGE,
  assertNoAppLockRecordInDb,
} from './appLockBarrier';
import {
  awaitPendingAssetOps,
  readStoredAssetOwnership,
  removeStoredAssets,
} from './encryptedAssetStore';
import {
  openDatabase,
  idbRead,
  idbReadAllKeys,
  ASSET_STORE,
  SNAPSHOT_STORE,
  PARTITION_STORE,
  isClearingLocalData,
} from './idbConnection';
import { readAssetSizes, sealedBytes } from './assetByteIndex';
import { measureCachedVoices, removeCachedVoices } from './voiceCache';

export type StorageReference = {
  assetKind: SyncedAssetKind;
  assetId: string;
  scopeId: string;
};

export const removeLocalCopies = async (
  identity: LocalIdentity,
  items: readonly StorageReference[],
) => {
  const assets = items.filter(item => item.assetKind !== 'voice');
  if (assets.length) await removeStoredAssets(identity, assets);
  const voices = items
    .filter(item => item.assetKind === 'voice')
    .map(item => item.assetId);
  if (voices.length) await removeCachedVoices(identity, voices);
};

export type StorageInventory = {
  histories: Map<string, number>;
  assets: Map<string, { scopeId: string; bytes: number }>;
  voices: Map<string, number>;
};

// Measure only while the storage view is active. Read one ciphertext at a time,
// retaining its length, never the media bytes or plaintext in the inventory.
export const measureStorage = async (
  identity: LocalIdentity,
  signal?: AbortSignal,
): Promise<StorageInventory> => {
  const lockKey = getActiveLockKey();
  const checkActive = () => {
    signal?.throwIfAborted();
    if (isClearingLocalData() || lockKey !== getActiveLockKey())
      throw new Error(APP_LOCKED_ERROR_MESSAGE);
  };
  await awaitPendingAssetOps();
  const db = await openDatabase();
  if (!lockKey) await assertNoAppLockRecordInDb(db);
  const histories = new Map<string, number>();
  for (const key of await idbReadAllKeys(db, PARTITION_STORE)) {
    checkActive();
    if (typeof key === 'string')
      histories.set(key, sealedBytes(await idbRead(db, PARTITION_STORE, key)));
  }
  const assets: StorageInventory['assets'] = new Map();
  const pending = new Set(await idbReadAllKeys(db, SNAPSHOT_STORE));
  const index = await readStoredAssetOwnership(db, identity, lockKey);
  const sizes = await readAssetSizes(db, identity, lockKey);
  const storedKeys = new Set(await idbReadAllKeys(db, ASSET_STORE));
  for (const [scopeId, keys] of Object.entries(index)) {
    for (const key of keys) {
      checkActive();
      const id = key.split(':', 1)[0];
      if (
        !storedKeys.has(id) ||
        !storedKeys.has(key) ||
        pending.has(checkpointPrefix + id)
      )
        continue;
      const bytes =
        sizes.get(key) ?? sealedBytes(await idbRead(db, ASSET_STORE, key));
      if (bytes)
        assets.set(id, {
          scopeId,
          bytes: (assets.get(id)?.bytes ?? 0) + bytes,
        });
    }
  }
  const voices = await measureCachedVoices(identity, signal);
  checkActive();
  return { histories, assets, voices };
};

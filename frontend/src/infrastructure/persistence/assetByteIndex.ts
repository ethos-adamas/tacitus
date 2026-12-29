import type { LocalIdentity } from '../identity/localIdentityTypes';
import { isLockWrappedSnapshot, LOCK_WRAPPER_BYTES } from '../security/appLock';
import { idbRead, SNAPSHOT_STORE } from './idbConnection';
import {
  invalidData,
  isRecord,
  openValue,
  sealValue,
  type SealValueOptions,
} from './snapshotCodec';

export const ASSET_BYTE_INDEX_KEY = 'asset-byte-index';

export const sealedBytes = (raw: unknown): number => {
  if (raw instanceof Uint8Array) return raw.byteLength;
  const record =
    isLockWrappedSnapshot(raw) && 'lockV1' in raw ? raw.lockV1 : raw;
  return isRecord(record) &&
    record.nonce instanceof Uint8Array &&
    record.ciphertext instanceof Uint8Array
    ? record.nonce.byteLength + record.ciphertext.byteLength
    : 0;
};

// This encrypted secondary index is optional for 5.2.3. Keep the lengths of
// the inner envelopes so changing App Lock doesn't invalidate every entry.
export const readAssetSizes = async (
  database: IDBDatabase,
  identity: LocalIdentity,
  lockKey?: CryptoKey,
) => {
  const raw = await idbRead(database, SNAPSHOT_STORE, ASSET_BYTE_INDEX_KEY);
  const sizes = new Map<string, number>();
  if (raw === undefined) return sizes;
  const entries = await openValue(identity, raw, { lockKey });
  if (!isRecord(entries)) return invalidData();
  for (const [key, value] of Object.entries(entries)) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
      return invalidData();
    sizes.set(key, value + (lockKey ? LOCK_WRAPPER_BYTES : 0));
  }
  return sizes;
};

export const sealAssetSizes = async (
  database: IDBDatabase,
  identity: LocalIdentity,
  index: Record<string, string[]>,
  context: SealValueOptions,
  added: readonly [string, unknown][],
): Promise<[string, unknown]> => {
  const sizes = await readAssetSizes(database, identity, context.lockKey);
  for (const [key, value] of added) sizes.set(key, sealedBytes(value));
  const kept: Record<string, number> = {};
  for (const keys of Object.values(index)) {
    for (const key of keys) {
      const size = sizes.get(key);
      if (size) kept[key] = size - (context.lockKey ? LOCK_WRAPPER_BYTES : 0);
    }
  }
  return [ASSET_BYTE_INDEX_KEY, await sealValue(identity, kept, context)];
};

import { ASSET_BYTE_INDEX_KEY, sealAssetSizes } from './assetByteIndex';
import type { GroupId } from '../../domain/gruppi';
import {
  isValidFileMimeType,
  isValidFileName,
  MAX_FILE_BYTES,
  type AllegatoFile,
} from '../../domain/messaggi';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import { validAlbumId, validateWebP } from '../album/album';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import type { LocalIdentity } from '../identity/localIdentityTypes';
import { getActiveLockKey } from '../security/appLock';
import {
  checkpointPrefix,
  type AttachmentCheckpoint,
} from './attachmentRecord';
import {
  APP_LOCKED_ERROR_MESSAGE,
  assertNoAppLockRecordInDb,
  getActiveRewrapPromise,
  getRewrapGeneration,
  isAppLockKnownEnabled,
} from './appLockBarrier';
import {
  ASSET_STORE,
  IDENTITY_STORE,
  SNAPSHOT_STORE,
  idbCommitBatch,
  idbDelete,
  idbRead,
  idbReadAllKeys,
  isClearingLocalData,
  openDatabase,
} from './idbConnection';
import {
  invalidData,
  isRecord,
  openValue,
  parseLocalIdentity,
  parseScopeIdStrict,
  record,
  sealValue,
  string,
  type SealValueOptions,
} from './snapshotCodec';

const ASSET_SCOPE_INDEX_KEY = 'asset-scope-index';
const FILE_PART_BYTES = 1024 * 1024;
const filePartKey = (id: string, index: number) => `${id}:${index}`;
const REWRAP_SUPERSEDED_ERROR_MESSAGE =
  'Aggiornamento cifratura locale in corso.';

type AssetScopeIndex = Record<string, string[]>;

type CapturedAssetLockContext = Readonly<{
  lockKey: CryptoKey | undefined;
  expectedLockEnabled: boolean;
  rewrapGeneration: number;
  rewrapBarrier: Promise<void> | undefined;
}>;

let pendingAssetOps: Promise<void> = Promise.resolve();

export const getPendingAssetOps = (): Promise<void> => pendingAssetOps;

export const awaitPendingAssetOps = async (): Promise<void> => {
  await pendingAssetOps.catch(() => undefined);
};

const captureAssetLockContext = (): CapturedAssetLockContext => {
  const lockKey = getActiveLockKey();
  const expectedLockEnabled = lockKey !== undefined || isAppLockKnownEnabled();
  return {
    lockKey,
    expectedLockEnabled,
    rewrapGeneration: getRewrapGeneration(),
    rewrapBarrier: getActiveRewrapPromise(),
  };
};

const ensureAssetWriteAuthorized = async (
  database: IDBDatabase,
  lockCtx: CapturedAssetLockContext,
): Promise<void> => {
  if (lockCtx.rewrapGeneration !== getRewrapGeneration()) {
    throw new Error(REWRAP_SUPERSEDED_ERROR_MESSAGE);
  }
  if (lockCtx.expectedLockEnabled && !lockCtx.lockKey) {
    throw new Error(APP_LOCKED_ERROR_MESSAGE);
  }
  if (!lockCtx.lockKey) {
    await assertNoAppLockRecordInDb(database);
  }
};

// Checkpoints share the asset write queue, so changing App Lock or wiping
// the identity fences in-flight updates just like a completed album.
export const enqueueAttachmentWrite = (
  write: (
    database: IDBDatabase,
    context: CapturedAssetLockContext,
  ) => Promise<void>,
): Promise<void> => {
  if (isClearingLocalData())
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  const context = captureAssetLockContext();
  const op = pendingAssetOps
    .catch(() => undefined)
    .then(async () => {
      await context.rewrapBarrier?.catch(() => undefined);
      const database = await openDatabase();
      await ensureAssetWriteAuthorized(database, context);
      await write(database, context);
    });
  pendingAssetOps = op;
  return op;
};

const parseAssetScopeIndex = (value: unknown): AssetScopeIndex | undefined => {
  if (!isRecord(value)) return undefined;
  const result: AssetScopeIndex = {};
  for (const [scopeId, ids] of Object.entries(value)) {
    if (!Array.isArray(ids)) return undefined;
    const validIds: string[] = [];
    for (const entry of ids) {
      if (typeof entry !== 'string') return undefined;
      validIds.push(entry);
    }
    if (validIds.length > 0) {
      result[scopeId] = validIds;
    }
  }
  return result;
};

const readAssetScopeIndex = async (
  database: IDBDatabase,
  identity: LocalIdentity,
  lockKey: CryptoKey | undefined,
): Promise<AssetScopeIndex | undefined> => {
  const encrypted = await idbRead(
    database,
    SNAPSHOT_STORE,
    ASSET_SCOPE_INDEX_KEY,
  );
  if (encrypted === undefined) return undefined;
  const opened = await openValue(identity, encrypted, { lockKey });
  const parsed = parseAssetScopeIndex(opened);
  if (!parsed) {
    return invalidData();
  }
  return parsed;
};

const writeAssetScopeIndex = async (
  database: IDBDatabase,
  identity: LocalIdentity,
  index: AssetScopeIndex,
  lockCtx: CapturedAssetLockContext,
): Promise<void> => {
  const encrypted = await sealValue(identity, index, {
    lockKey: lockCtx.lockKey,
    expectedLockEnabled: lockCtx.expectedLockEnabled,
  });
  await idbCommitBatch(database, [
    {
      store: SNAPSHOT_STORE,
      puts: [
        [ASSET_SCOPE_INDEX_KEY, encrypted],
        await sealAssetSizes(database, identity, index, lockCtx, []),
      ],
    },
  ]);
};

const rebuildAssetScopeIndexFromStore = async (
  database: IDBDatabase,
  identity: LocalIdentity,
  lockKey: CryptoKey | undefined,
  excludeKey?: string,
): Promise<AssetScopeIndex> => {
  const allKeys = await idbReadAllKeys(database, ASSET_STORE);
  const index: AssetScopeIndex = {};
  for (const key of allKeys) {
    if (typeof key !== 'string' || key === excludeKey) continue;
    const encrypted = await idbRead(database, ASSET_STORE, key);
    if (!encrypted) continue;
    try {
      const stored = record(await openValue(identity, encrypted, { lockKey }));
      const storedScope = stored.scopeId ?? stored.tacitusId;
      if (typeof storedScope === 'string') {
        (index[storedScope] ??= []).push(key);
      }
    } catch (reason) {
      if (
        reason instanceof Error &&
        reason.message === APP_LOCKED_ERROR_MESSAGE
      ) {
        throw reason;
      }
      // Skip unreadable legacy entry
    }
  }
  return index;
};

// The write-once asset, the encrypted ownership index and the transfer cursor
// must agree after a crash. A duplicate id aborts the whole transaction.
const commitAsset = async (
  database: IDBDatabase,
  identity: LocalIdentity,
  scopeId: string,
  assetId: string,
  lockCtx: CapturedAssetLockContext,
  encrypted: unknown,
  parts: [string, unknown][],
  checkpoint?: AttachmentCheckpoint,
): Promise<void> => {
  let index = await readAssetScopeIndex(database, identity, lockCtx.lockKey);
  if (!index) {
    const allKeys = await idbReadAllKeys(database, ASSET_STORE);
    const hasPreExisting = allKeys.some(key => key !== assetId);
    index = hasPreExisting
      ? await rebuildAssetScopeIndexFromStore(
          database,
          identity,
          lockCtx.lockKey,
          assetId,
        )
      : {};
  }
  const existing = index[scopeId] ?? [];
  if (!existing.includes(assetId)) {
    index[scopeId] = [...existing, assetId, ...parts.map(([key]) => key)];
  }
  const puts: [string, unknown][] = [
    [ASSET_SCOPE_INDEX_KEY, await sealValue(identity, index, lockCtx)],
    await sealAssetSizes(database, identity, index, lockCtx, [
      [assetId, encrypted],
      ...parts,
    ]),
  ];
  if (checkpoint) {
    if (checkpoint.manifest.id !== assetId || checkpoint.scopeId !== scopeId)
      return invalidData();
    puts.push([
      checkpointPrefix + assetId,
      await sealValue(identity, { ...checkpoint, stored: true }, lockCtx),
    ]);
  }
  await idbCommitBatch(database, [
    { store: ASSET_STORE, adds: [[assetId, encrypted], ...parts] },
    { store: SNAPSHOT_STORE, puts },
  ]);
};

const deleteAssetKey = (
  database: IDBDatabase,
  key: IDBValidKey,
): Promise<void> =>
  idbDelete(database, ASSET_STORE, key, 'Cancellazione foto non riuscita.');

export const saveAlbum = (
  identity: LocalIdentity,
  scopeId: TacitusId | GroupId,
  id: string,
  images: Uint8Array[],
  checkpoint?: AttachmentCheckpoint,
): Promise<void> => {
  if (isClearingLocalData()) {
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  }
  const lockCtx = captureAssetLockContext();
  if (lockCtx.expectedLockEnabled && !lockCtx.lockKey) {
    return Promise.reject(new Error(APP_LOCKED_ERROR_MESSAGE));
  }
  const op = pendingAssetOps
    .catch(() => undefined)
    .then(async () => {
      if (lockCtx.rewrapBarrier) {
        await lockCtx.rewrapBarrier.catch(() => undefined);
      }
      if (isClearingLocalData()) {
        throw new Error('Cancellazione dati in corso.');
      }
      const normalizedScopeId = parseScopeIdStrict(scopeId);
      if (!validAlbumId(id) || !images.length || images.length > 10) {
        return invalidData();
      }
      images.forEach(image => validateWebP(image));
      const database = await openDatabase();
      await ensureAssetWriteAuthorized(database, lockCtx);
      const encrypted = await sealValue(
        identity,
        {
          scopeId: normalizedScopeId,
          id,
          images: images.map(toBase64Url),
        },
        {
          lockKey: lockCtx.lockKey,
          expectedLockEnabled: lockCtx.expectedLockEnabled,
        },
      );
      await commitAsset(
        database,
        identity,
        normalizedScopeId,
        id,
        lockCtx,
        encrypted,
        [],
        checkpoint,
      );
    });
  pendingAssetOps = op;
  return op;
};

export const loadAlbum = async (
  identity: LocalIdentity,
  scopeId: TacitusId | GroupId,
  id: string,
): Promise<string[]> => {
  const normalizedScopeId = parseScopeIdStrict(scopeId);
  const database = await openDatabase();
  const encrypted = await idbRead(database, ASSET_STORE, id);
  if (!encrypted) {
    throw new Error('Foto non disponibili su questo dispositivo.');
  }
  const data = record(await openValue(identity, encrypted));
  const storedScope = data.scopeId ?? data.tacitusId;
  if (
    data.id !== id ||
    storedScope !== normalizedScopeId ||
    !Array.isArray(data.images) ||
    !data.images.length ||
    data.images.length > 10
  ) {
    return invalidData();
  }
  return data.images.map(value => {
    const encoded = string(value);
    validateWebP(fromBase64Url(encoded));
    return (
      'data:image/webp;base64,' + encoded.replace(/-/g, '+').replace(/_/g, '/')
    );
  });
};

export const saveFile = (
  identity: LocalIdentity,
  scopeId: TacitusId | GroupId,
  file: AllegatoFile,
  fileBytes: Uint8Array,
  checkpoint?: AttachmentCheckpoint,
): Promise<void> => {
  if (isClearingLocalData()) {
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  }
  const lockCtx = captureAssetLockContext();
  if (lockCtx.expectedLockEnabled && !lockCtx.lockKey) {
    return Promise.reject(new Error(APP_LOCKED_ERROR_MESSAGE));
  }
  const op = pendingAssetOps
    .catch(() => undefined)
    .then(async () => {
      if (lockCtx.rewrapBarrier) {
        await lockCtx.rewrapBarrier.catch(() => undefined);
      }
      if (isClearingLocalData()) {
        throw new Error('Cancellazione dati in corso.');
      }
      const normalizedScopeId = parseScopeIdStrict(scopeId);
      if (
        !validAlbumId(file.id) ||
        !isValidFileName(file.name) ||
        !isValidFileMimeType(file.mimeType) ||
        fileBytes.length < 1 ||
        fileBytes.length > MAX_FILE_BYTES ||
        fileBytes.length !== file.size
      ) {
        return invalidData();
      }
      const database = await openDatabase();
      await ensureAssetWriteAuthorized(database, lockCtx);
      const parts: [string, unknown][] = [];
      if (fileBytes.length > FILE_PART_BYTES) {
        for (
          let offset = 0;
          offset < fileBytes.length;
          offset += FILE_PART_BYTES
        ) {
          const index = parts.length;
          const data = toBase64Url(
            fileBytes.subarray(offset, offset + FILE_PART_BYTES),
          );
          const value = await sealValue(
            identity,
            { scopeId: normalizedScopeId, id: file.id, index, data },
            lockCtx,
          );
          parts.push([filePartKey(file.id, index), value]);
        }
      }
      const encrypted = await sealValue(
        identity,
        {
          kind: 'file',
          scopeId: normalizedScopeId,
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          ...(parts.length
            ? { parts: parts.length }
            : { data: toBase64Url(fileBytes) }),
        },
        {
          lockKey: lockCtx.lockKey,
          expectedLockEnabled: lockCtx.expectedLockEnabled,
        },
      );
      await commitAsset(
        database,
        identity,
        normalizedScopeId,
        file.id,
        lockCtx,
        encrypted,
        parts,
        checkpoint,
      );
    });
  pendingAssetOps = op;
  return op;
};

export const loadFile = async (
  identity: LocalIdentity,
  scopeId: TacitusId | GroupId,
  id: string,
): Promise<{ name: string; mimeType: string; bytes: Uint8Array }> => {
  const normalizedScopeId = parseScopeIdStrict(scopeId);
  const database = await openDatabase();
  const encrypted = await idbRead(database, ASSET_STORE, id);
  if (!encrypted) {
    throw new Error('File non disponibile su questo dispositivo.');
  }
  const data = record(await openValue(identity, encrypted));
  const storedScope = data.scopeId ?? data.tacitusId;
  const name = string(data.name);
  const mimeType = string(data.mimeType);
  if (
    data.kind !== 'file' ||
    data.id !== id ||
    storedScope !== normalizedScopeId ||
    !isValidFileName(name) ||
    !isValidFileMimeType(mimeType)
  ) {
    return invalidData();
  }
  if (data.parts !== undefined) {
    const size = data.size;
    if (
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size <= FILE_PART_BYTES ||
      size > MAX_FILE_BYTES ||
      data.parts !== Math.ceil(size / FILE_PART_BYTES)
    )
      return invalidData();
    const bytes = new Uint8Array(size);
    for (let index = 0; index < data.parts; index++) {
      const chunk = await idbRead(
        database,
        ASSET_STORE,
        filePartKey(id, index),
      );
      const part = record(await openValue(identity, chunk));
      if (
        part.scopeId !== normalizedScopeId ||
        part.id !== id ||
        part.index !== index
      )
        return invalidData();
      const offset = index * FILE_PART_BYTES;
      const block = fromBase64Url(string(part.data));
      if (block.length !== Math.min(size - offset, FILE_PART_BYTES))
        return invalidData();
      bytes.set(block, offset);
    }
    return { name, mimeType, bytes };
  }
  // 5.2.3 stored the whole file in one encrypted record.
  const decoded = fromBase64Url(string(data.data));
  if (decoded.length < 1 || decoded.length > MAX_FILE_BYTES) {
    return invalidData();
  }
  return { name, mimeType, bytes: decoded };
};

export const deleteContactAlbums = (
  scopeId: TacitusId | GroupId,
  id?: string,
): Promise<void> => {
  if (isClearingLocalData()) return Promise.resolve();
  const lockCtx = captureAssetLockContext();
  if (lockCtx.expectedLockEnabled && !lockCtx.lockKey) {
    return Promise.reject(new Error(APP_LOCKED_ERROR_MESSAGE));
  }
  const op = pendingAssetOps
    .catch(() => undefined)
    .then(async () => {
      if (lockCtx.rewrapBarrier) {
        await lockCtx.rewrapBarrier.catch(() => undefined);
      }
      if (isClearingLocalData()) return;
      const normalizedScopeId = parseScopeIdStrict(scopeId);
      const database = await openDatabase();
      await ensureAssetWriteAuthorized(database, lockCtx);
      const rawIdentity = await idbRead(database, IDENTITY_STORE, 'current');
      if (!rawIdentity) return;
      const identity = parseLocalIdentity(rawIdentity);
      if (id) {
        const encrypted = await idbRead(database, ASSET_STORE, id);
        if (encrypted) {
          const stored = record(
            await openValue(identity, encrypted, { lockKey: lockCtx.lockKey }),
          );
          const storedScope = stored.scopeId ?? stored.tacitusId;
          if (storedScope === normalizedScopeId) {
            const count = stored.parts ?? 0;
            if (
              typeof count !== 'number' ||
              !Number.isSafeInteger(count) ||
              count < 0 ||
              count > Math.ceil(MAX_FILE_BYTES / FILE_PART_BYTES)
            )
              return invalidData();
            await idbCommitBatch(database, [
              {
                store: ASSET_STORE,
                deletes: [
                  id,
                  ...Array.from({ length: count }, (_, i) =>
                    filePartKey(id, i),
                  ),
                ],
              },
            ]);
          }
        }
        const index = await readAssetScopeIndex(
          database,
          identity,
          lockCtx.lockKey,
        );
        if (index && index[normalizedScopeId]) {
          const remaining = index[normalizedScopeId].filter(
            assetId => assetId !== id && !assetId.startsWith(id + ':'),
          );
          if (remaining.length !== index[normalizedScopeId].length) {
            if (remaining.length === 0) {
              delete index[normalizedScopeId];
            } else {
              index[normalizedScopeId] = remaining;
            }
            await writeAssetScopeIndex(database, identity, index, lockCtx);
          }
        }
        return;
      }

      const index = await readAssetScopeIndex(
        database,
        identity,
        lockCtx.lockKey,
      );
      if (index) {
        const assetIds = index[normalizedScopeId];
        if (!assetIds?.length) return;
        for (const assetId of assetIds) {
          await deleteAssetKey(database, assetId);
        }
        delete index[normalizedScopeId];
        await writeAssetScopeIndex(database, identity, index, lockCtx);
        return;
      }

      // Fallback scan for legacy databases that predate the encrypted scope index.
      const keys = await idbReadAllKeys(database, ASSET_STORE);
      const rebuiltIndex: AssetScopeIndex = {};
      for (const key of keys) {
        const encrypted = await idbRead(database, ASSET_STORE, key);
        if (!encrypted) continue;
        const stored = record(
          await openValue(identity, encrypted, { lockKey: lockCtx.lockKey }),
        );
        const storedScope = stored.scopeId ?? stored.tacitusId;
        if (storedScope === normalizedScopeId) {
          await deleteAssetKey(database, key);
        } else if (typeof storedScope === 'string' && typeof key === 'string') {
          (rebuiltIndex[storedScope] ??= []).push(key);
        }
      }
      await writeAssetScopeIndex(database, identity, rebuiltIndex, lockCtx);
    });
  pendingAssetOps = op;
  return op;
};

export const readStoredAssetOwnership = async (
  database: IDBDatabase,
  identity: LocalIdentity,
  lockKey?: CryptoKey,
) =>
  (await readAssetScopeIndex(database, identity, lockKey)) ??
  (await rebuildAssetScopeIndexFromStore(database, identity, lockKey));

// A Saved Message is scoped to the local Tacitus ID, including every chunk of
// a large file. Rebuild ownership and sizes from the records we actually move.
export const migrateStoredAssets = async (
  db: IDBDatabase,
  source: LocalIdentity,
  target: LocalIdentity,
  context: SealValueOptions,
  stageAsset: (key: string, value: unknown) => Promise<number>,
  stageIndex: (key: string, value: unknown) => Promise<void>,
) => {
  const index: AssetScopeIndex = {};
  const sizes: Record<string, number> = {};
  for (const key of await idbReadAllKeys(db, ASSET_STORE)) {
    if (typeof key !== 'string') return invalidData();
    const sealed = await idbRead(db, ASSET_STORE, key);
    const item = record(await openValue(source, sealed, context));
    const scope = parseTacitusId(string(item.scopeId ?? item.tacitusId));
    const next = scope === source.tacitusId ? target.tacitusId : scope;
    if (item.scopeId !== undefined) item.scopeId = next;
    else item.tacitusId = next;
    (index[next] ??= []).push(key);
    sizes[key] = await stageAsset(key, item);
  }
  await stageIndex(ASSET_SCOPE_INDEX_KEY, index);
  await stageIndex(ASSET_BYTE_INDEX_KEY, sizes);
};

// Keep index changes and part deletions atomic. Re-read checkpoints on the
// asset queue since another transfer can start while confirmation is open.
export const removeStoredAssets = (
  identity: LocalIdentity,
  items: readonly { scopeId: string; assetId: string }[],
): Promise<void> =>
  enqueueAttachmentWrite(async (db, context) => {
    const index = await readStoredAssetOwnership(db, identity, context.lockKey);
    const pending = new Set(await idbReadAllKeys(db, SNAPSHOT_STORE));
    const targets = new Set(
      items
        .filter(
          item =>
            validAlbumId(item.assetId) &&
            !pending.has(checkpointPrefix + item.assetId),
        )
        .map(item => item.scopeId + ':' + item.assetId),
    );
    const deletes: string[] = [];
    for (const [scopeId, keys] of Object.entries(index)) {
      const remaining = keys.filter(key => {
        if (!targets.has(scopeId + ':' + key.split(':', 1)[0])) return true;
        deletes.push(key);
        return false;
      });
      if (remaining.length) index[scopeId] = remaining;
      else delete index[scopeId];
    }
    if (!deletes.length) return;
    const sealed = await sealValue(identity, index, context);
    const sizes = await sealAssetSizes(db, identity, index, context, []);
    if (isClearingLocalData() || context.lockKey !== getActiveLockKey())
      throw new Error(APP_LOCKED_ERROR_MESSAGE);
    await ensureAssetWriteAuthorized(db, context);
    await idbCommitBatch(db, [
      { store: ASSET_STORE, deletes },
      { store: SNAPSHOT_STORE, puts: [[ASSET_SCOPE_INDEX_KEY, sealed], sizes] },
    ]);
  });

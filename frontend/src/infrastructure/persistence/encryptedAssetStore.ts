import type { GroupId } from '../../domain/gruppi';
import {
  isValidFileMimeType,
  isValidFileName,
  MAX_FILE_BYTES,
  type AllegatoFile,
} from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { validAlbumId, validateWebP } from '../album/album';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import type { LocalIdentity } from '../identity/localIdentityTypes';
import {
  ASSET_STORE,
  IDENTITY_STORE,
  SNAPSHOT_STORE,
  idbDelete,
  idbRead,
  idbReadAllKeys,
  idbWrite,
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
} from './snapshotCodec';

const ASSET_SCOPE_INDEX_KEY = 'asset-scope-index';

type AssetScopeIndex = Record<string, string[]>;

let pendingAssetOps: Promise<void> = Promise.resolve();

export const awaitPendingAssetOps = async (): Promise<void> => {
  await pendingAssetOps.catch(() => undefined);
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
): Promise<AssetScopeIndex | undefined> => {
  const encrypted = await idbRead(
    database,
    SNAPSHOT_STORE,
    ASSET_SCOPE_INDEX_KEY,
  );
  if (!encrypted) return undefined;
  try {
    return parseAssetScopeIndex(await openValue(identity, encrypted));
  } catch {
    return undefined;
  }
};

const writeAssetScopeIndex = async (
  database: IDBDatabase,
  identity: LocalIdentity,
  index: AssetScopeIndex,
): Promise<void> => {
  const encrypted = await sealValue(identity, index);
  await idbWrite(database, SNAPSHOT_STORE, encrypted, ASSET_SCOPE_INDEX_KEY);
};

const rebuildAssetScopeIndexFromStore = async (
  database: IDBDatabase,
  identity: LocalIdentity,
  excludeKey?: string,
): Promise<AssetScopeIndex> => {
  const allKeys = await idbReadAllKeys(database, ASSET_STORE);
  const index: AssetScopeIndex = {};
  for (const key of allKeys) {
    if (typeof key !== 'string' || key === excludeKey) continue;
    const encrypted = await idbRead(database, ASSET_STORE, key);
    if (!encrypted) continue;
    try {
      const stored = record(await openValue(identity, encrypted));
      const storedScope = stored.scopeId ?? stored.tacitusId;
      if (typeof storedScope === 'string') {
        (index[storedScope] ??= []).push(key);
      }
    } catch {
      // Skip unreadable legacy entry
    }
  }
  return index;
};

const recordAssetInScopeIndex = async (
  database: IDBDatabase,
  identity: LocalIdentity,
  scopeId: string,
  assetId: string,
): Promise<void> => {
  let index = await readAssetScopeIndex(database, identity);
  if (!index) {
    const allKeys = await idbReadAllKeys(database, ASSET_STORE);
    const hasPreExisting = allKeys.some(key => key !== assetId);
    index = hasPreExisting
      ? await rebuildAssetScopeIndexFromStore(database, identity, assetId)
      : {};
  }
  const existing = index[scopeId] ?? [];
  if (!existing.includes(assetId)) {
    index[scopeId] = [...existing, assetId];
  }
  await writeAssetScopeIndex(database, identity, index);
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
): Promise<void> => {
  if (isClearingLocalData()) {
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  }
  const op = pendingAssetOps
    .catch(() => undefined)
    .then(async () => {
      const normalizedScopeId = parseScopeIdStrict(scopeId);
      if (!validAlbumId(id) || !images.length || images.length > 10) {
        return invalidData();
      }
      images.forEach(image => validateWebP(image));
      const encrypted = await sealValue(identity, {
        scopeId: normalizedScopeId,
        id,
        images: images.map(toBase64Url),
      });
      const database = await openDatabase();
      await idbWrite(database, ASSET_STORE, encrypted, id);
      await recordAssetInScopeIndex(database, identity, normalizedScopeId, id);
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
): Promise<void> => {
  if (isClearingLocalData()) {
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  }
  const op = pendingAssetOps
    .catch(() => undefined)
    .then(async () => {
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
      const encrypted = await sealValue(identity, {
        kind: 'file',
        scopeId: normalizedScopeId,
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        data: toBase64Url(fileBytes),
      });
      const database = await openDatabase();
      await idbWrite(database, ASSET_STORE, encrypted, file.id);
      await recordAssetInScopeIndex(
        database,
        identity,
        normalizedScopeId,
        file.id,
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
  const encoded = string(data.data);
  if (
    data.kind !== 'file' ||
    data.id !== id ||
    storedScope !== normalizedScopeId ||
    !isValidFileName(name) ||
    !isValidFileMimeType(mimeType)
  ) {
    return invalidData();
  }
  const decoded = fromBase64Url(encoded);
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
  const op = pendingAssetOps
    .catch(() => undefined)
    .then(async () => {
      const normalizedScopeId = parseScopeIdStrict(scopeId);
      const database = await openDatabase();
      const rawIdentity = await idbRead(database, IDENTITY_STORE, 'current');
      if (!rawIdentity) return;
      const identity = parseLocalIdentity(rawIdentity);
      if (id) {
        const encrypted = await idbRead(database, ASSET_STORE, id);
        if (encrypted) {
          const stored = record(await openValue(identity, encrypted));
          const storedScope = stored.scopeId ?? stored.tacitusId;
          if (storedScope === normalizedScopeId) {
            await deleteAssetKey(database, id);
          }
        }
        const index = await readAssetScopeIndex(database, identity);
        if (index && index[normalizedScopeId]) {
          const remaining = index[normalizedScopeId].filter(
            assetId => assetId !== id,
          );
          if (remaining.length !== index[normalizedScopeId].length) {
            if (remaining.length === 0) {
              delete index[normalizedScopeId];
            } else {
              index[normalizedScopeId] = remaining;
            }
            await writeAssetScopeIndex(database, identity, index);
          }
        }
        return;
      }

      const index = await readAssetScopeIndex(database, identity);
      if (index) {
        const assetIds = index[normalizedScopeId];
        if (!assetIds?.length) return;
        for (const assetId of assetIds) {
          await deleteAssetKey(database, assetId);
        }
        delete index[normalizedScopeId];
        await writeAssetScopeIndex(database, identity, index);
        return;
      }

      // Fallback scan for legacy databases that predate the encrypted scope index.
      const keys = await idbReadAllKeys(database, ASSET_STORE);
      const rebuiltIndex: AssetScopeIndex = {};
      for (const key of keys) {
        const encrypted = await idbRead(database, ASSET_STORE, key);
        if (!encrypted) continue;
        const stored = record(await openValue(identity, encrypted));
        const storedScope = stored.scopeId ?? stored.tacitusId;
        if (storedScope === normalizedScopeId) {
          await deleteAssetKey(database, key);
        } else if (typeof storedScope === 'string' && typeof key === 'string') {
          (rebuiltIndex[storedScope] ??= []).push(key);
        }
      }
      await writeAssetScopeIndex(database, identity, rebuiltIndex);
    });
  pendingAssetOps = op;
  return op;
};

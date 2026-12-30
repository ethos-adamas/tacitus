import {
  consistentGifAssets,
  editGifLibrary,
  emptyGifLibrary,
  gifEntries,
  mergeGifLibraries,
  parseGif,
  parseGifLibrary,
  type Gif,
  type GifChoice,
  type GifLibrary,
} from '../../domain/gif';
import {
  base64UrlDecodedByteLength,
  fromBase64Url,
  toBase64Url,
} from '../encoding/base64Url';
import { validStickerContent } from '../files/stickerFormat';
import type { LocalIdentity } from '../identity/localIdentityTypes';
import { computeSha256Base64Url } from '../media/syncBlobClient';
import { getActiveLockKey } from '../security/appLock';
import {
  awaitPendingAssetOps,
  enqueueAttachmentWrite,
} from './encryptedAssetStore';
import {
  idbCommitBatch,
  idbRead,
  openDatabase,
  SNAPSHOT_STORE,
} from './idbConnection';
import {
  invalidData,
  openValue,
  record,
  sealValue,
  type SealValueOptions,
} from './snapshotCodec';

// Neither the provider's id nor a fingerprint of a public file belongs in
// a cleartext IndexedDB key. Only the encrypted local index knows these ids.
const indexKey = 'gif-library-v1';
const partSize = 1024 * 1024;
const partKey = (token: string, index: number) => `saved-gif:${token}:${index}`;
const fileName = (item: Gif) =>
  item.mimeType === 'video/mp4' ? item.id + '.mp4' : 'adesivo-personale.gif';

type Index = {
  library: GifLibrary;
  files: Record<string, string>;
  pending?: string[];
};
const view = ({ library, files }: Index) => ({
  library,
  available: Object.keys(files),
});

const readIndex = async (
  identity: LocalIdentity,
  db: IDBDatabase,
  context?: SealValueOptions,
): Promise<Index> => {
  const sealed = await idbRead(db, SNAPSHOT_STORE, indexKey);
  if (sealed === undefined) return { library: emptyGifLibrary, files: {} };
  const data = record(await openValue(identity, sealed, context));
  const library = parseGifLibrary(data.library);
  if (!library) return invalidData();
  const files: Record<string, string> = {};
  const entries = gifEntries(library);
  for (const [digest, token] of Object.entries(record(data.files))) {
    if (
      typeof token !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(token) ||
      !entries.some(entry => entry.digest === digest)
    )
      return invalidData();
    files[digest] = token;
  }
  if (data.pending === undefined) return { library, files };
  if (
    !Array.isArray(data.pending) ||
    data.pending.length > entries.length ||
    !data.pending.every(
      digest => typeof digest === 'string' && Object.hasOwn(files, digest),
    )
  )
    return invalidData();
  return { library, files, pending: data.pending };
};

const currentIndex = async (identity: LocalIdentity) => {
  await awaitPendingAssetOps();
  return readIndex(identity, await openDatabase());
};

export const loadGifLibrary = async (identity: LocalIdentity) =>
  view(await currentIndex(identity));

export const pendingGifChoices = async (identity: LocalIdentity) => {
  const index = await currentIndex(identity);
  if (index.pending) return { ...view(index), pending: index.pending };
};

export const hasGifAsset = async (identity: LocalIdentity, digest: string) =>
  Object.hasOwn((await currentIndex(identity)).files, digest);

const readPart = async (
  db: IDBDatabase,
  identity: LocalIdentity,
  key: string,
  remaining: number,
  context?: SealValueOptions,
) => {
  const sealed = await idbRead(db, SNAPSHOT_STORE, key);
  const part = record(await openValue(identity, sealed, context));
  if (
    part.key !== key ||
    typeof part.data !== 'string' ||
    base64UrlDecodedByteLength(part.data) !== Math.min(partSize, remaining)
  )
    return invalidData();
  return { key, data: part.data };
};

export const loadGifBytes = async (
  identity: LocalIdentity,
  digest: string,
  index?: Index,
) => {
  const { files, library } = index ?? (await currentIndex(identity));
  const token = files[digest];
  const entry = gifEntries(library).find(item => item.digest === digest);
  if (!token || !entry) return;
  const db = await openDatabase();
  const bytes = new Uint8Array(entry.item.size);
  for (let offset = 0; offset < bytes.length; offset += partSize) {
    const key = partKey(token, offset / partSize);
    const part = await readPart(db, identity, key, bytes.length - offset);
    bytes.set(fromBase64Url(part.data), offset);
  }
  return bytes;
};

export const loadSavedGif = async (identity: LocalIdentity, item: Gif) => {
  const index = await currentIndex(identity);
  const entry = gifEntries(index.library).find(
    entry =>
      entry.item.id === item.id &&
      entry.item.size === item.size &&
      entry.item.mimeType === item.mimeType,
  );
  if (!entry?.digest) return;
  const bytes = await loadGifBytes(identity, entry.digest, index);
  if (bytes)
    return new File([bytes], fileName(entry.item), {
      type: entry.item.mimeType,
    });
};

type Change =
  | { kind: 'merge'; library: GifLibrary }
  | { kind: 'published'; library: GifLibrary }
  | { kind: 'download'; bytes: Uint8Array; digest: string }
  | { kind: GifChoice; item: Gif; file?: File };

// Serialize local actions, peer snapshots and file arrivals with App Lock.
// The index and additions/deletions commit together, including on quota errors.
const changeLibrary = async (
  identity: LocalIdentity,
  change: Change,
  active: () => boolean,
) => {
  let result: ReturnType<typeof view>;
  await enqueueAttachmentWrite(async (db, context) => {
    const write = async () => {
      if (!active()) return invalidData();
      const current = await readIndex(identity, db, context);
      const { files } = current;
      let library = current.library;
      let pending = current.pending;
      let bytes: Uint8Array | undefined;
      let digest: string | undefined;
      if (change.kind === 'merge') {
        library = mergeGifLibraries(library, change.library);
      } else if (change.kind === 'published') {
        if (JSON.stringify(library) === JSON.stringify(change.library))
          pending = undefined;
      } else if (change.kind === 'download') {
        ({ digest, bytes } = change);
        if ((await computeSha256Base64Url(bytes)) !== digest)
          return invalidData();
      } else {
        const item = parseGif(change.item);
        if (!item) return invalidData();
        if (change.kind !== 'unfavorite' && item.size > 0) {
          if (
            !change.file ||
            change.file.size !== item.size ||
            change.file.type !== item.mimeType
          )
            return invalidData();
          bytes = new Uint8Array(await change.file.arrayBuffer());
          digest = await computeSha256Base64Url(bytes);
        }
        library = editGifLibrary(
          library,
          change.kind,
          identity.deviceId ?? identity.tacitusId,
          item,
          digest,
        );
        pending ??= [];
        if (digest && !files[digest]) pending.push(digest);
      }

      const previous = gifEntries(current.library);
      const next = gifEntries(library);
      if (!consistentGifAssets([...previous, ...next])) return invalidData();
      const deletes: string[] = [];
      const puts: [string, unknown][] = [];
      for (const [hash, token] of Object.entries(files)) {
        if (next.some(entry => entry.digest === hash)) continue;
        const removed = previous.find(entry => entry.digest === hash)!;
        for (let offset = 0; offset < removed.item.size; offset += partSize)
          deletes.push(partKey(token, offset / partSize));
        delete files[hash];
      }
      if (bytes && digest && !files[digest]) {
        const item = next.find(entry => entry.digest === digest)?.item;
        if (
          !item ||
          item.size !== bytes.length ||
          !(await validStickerContent(
            { ...item, name: fileName(item), kind: 'gif' },
            bytes,
          ))
        )
          return invalidData();
        if (item.mimeType === 'image/gif') {
          const header = new DataView(
            bytes.buffer,
            bytes.byteOffset,
            bytes.length,
          );
          if (
            header.getUint16(6, true) !== item.width ||
            header.getUint16(8, true) !== item.height
          )
            return invalidData();
        }
        const token = crypto.randomUUID();
        for (let offset = 0; offset < bytes.length; offset += partSize) {
          const key = partKey(token, offset / partSize);
          const data = toBase64Url(bytes.subarray(offset, offset + partSize));
          puts.push([key, await sealValue(identity, { key, data }, context)]);
        }
        files[digest] = token;
      }
      const index = {
        library,
        files,
        pending: pending?.filter(hash => Object.hasOwn(files, hash)),
      };
      if (
        puts.length ||
        deletes.length ||
        pending !== current.pending ||
        JSON.stringify(library) !== JSON.stringify(current.library)
      ) {
        puts.push([indexKey, await sealValue(identity, index, context)]);
        if (!active() || getActiveLockKey() !== context.lockKey)
          return invalidData();
        await idbCommitBatch(db, [{ store: SNAPSHOT_STORE, puts, deletes }]);
      }
      result = view(index);
    };
    if (globalThis.navigator?.locks)
      await navigator.locks.request(indexKey, write);
    else await write();
  });
  return result!;
};

export const saveGifChoice = (
  identity: LocalIdentity,
  kind: GifChoice,
  item: Gif,
  file: File | undefined,
  active: () => boolean,
) => changeLibrary(identity, { kind, item, file }, active);

export const mergeSavedGifs = (
  identity: LocalIdentity,
  library: GifLibrary,
  active: () => boolean,
) => changeLibrary(identity, { kind: 'merge', library }, active);

export const markGifChoicesPublished = (
  identity: LocalIdentity,
  library: GifLibrary,
  active: () => boolean,
) => changeLibrary(identity, { kind: 'published', library }, active);

export const storeSyncedGif = (
  identity: LocalIdentity,
  digest: string,
  bytes: Uint8Array,
  active: () => boolean,
) => changeLibrary(identity, { kind: 'download', digest, bytes }, active);

export const migrateGifLibrary = async (
  db: IDBDatabase,
  source: LocalIdentity,
  context: SealValueOptions,
  stage: (key: string, value: unknown) => Promise<void>,
) => {
  const index = await readIndex(source, db, context);
  const entries = gifEntries(index.library);
  for (const [digest, token] of Object.entries(index.files)) {
    const { item } = entries.find(entry => entry.digest === digest)!;
    for (let offset = 0; offset < item.size; offset += partSize) {
      const key = partKey(token, offset / partSize);
      await stage(
        key,
        await readPart(db, source, key, item.size - offset, context),
      );
    }
  }
  await stage(indexKey, index);
};

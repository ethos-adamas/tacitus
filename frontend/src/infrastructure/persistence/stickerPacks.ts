import { MAX_GIF_BYTES, MAX_STICKER_BYTES } from '../../domain/messaggi';
import {
  MAX_LIBRARY_BYTES,
  MAX_PACK_BYTES,
  MAX_PACK_ITEMS,
  MAX_PACKS,
  RECENT_PER_TYPE,
  packBytes,
  rememberSticker,
  stickerPackError,
  type Sticker,
  type StickerLibrary,
  type StickerPack,
} from '../../domain/sticker';
import { validAlbumId } from '../album/album';
import {
  base64UrlDecodedByteLength,
  fromBase64Url,
  toBase64Url,
} from '../encoding/base64Url';
import type { LocalIdentity } from '../identity/localIdentityTypes';
import { stickerFile, type StickerDraft } from '../media/stickerImport';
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
  string,
  type SealValueOptions,
} from './snapshotCodec';

const indexKey = 'sticker-library';
const assetKey = (id: string) => 'sticker:' + id;
const text = (value: unknown) =>
  typeof value === 'string' && value.trim() && value.length <= 64
    ? value
    : invalidData();
const positive = (value: unknown, limit: number) =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value > 0 &&
  value <= limit
    ? value
    : invalidData();

const parseItem = (value: unknown): Sticker => {
  const { id, title, mimeType, width, height, size } = record(value);
  if (
    !validAlbumId(id) ||
    (mimeType !== 'image/png' &&
      mimeType !== 'image/webp' &&
      mimeType !== 'image/gif')
  )
    return invalidData();
  return {
    id,
    title: text(title),
    mimeType,
    width: positive(width, 2048),
    height: positive(height, 2048),
    size: positive(
      size,
      mimeType === 'image/gif' ? MAX_GIF_BYTES : MAX_STICKER_BYTES,
    ),
  };
};

const parsePack = (value: unknown): StickerPack => {
  const { id, name, items } = record(value);
  if (
    !validAlbumId(id) ||
    !Array.isArray(items) ||
    !items.length ||
    items.length > MAX_PACK_ITEMS
  )
    return invalidData();
  const pack = { id, name: text(name), items: items.map(parseItem) };
  if (packBytes(pack) > MAX_PACK_BYTES) return invalidData();
  return pack;
};

const readIndex = async (
  identity: LocalIdentity,
  db: IDBDatabase,
  context?: SealValueOptions,
): Promise<StickerLibrary> => {
  const sealed = await idbRead(db, SNAPSHOT_STORE, indexKey);
  if (sealed === undefined) return { packs: [], recent: [] };
  const { packs, recent } = record(await openValue(identity, sealed, context));
  if (
    !Array.isArray(packs) ||
    packs.length > MAX_PACKS ||
    !Array.isArray(recent) ||
    recent.length > 2 * RECENT_PER_TYPE
  )
    return invalidData();
  const parsed = packs.map(parsePack);
  if (
    parsed.reduce((sum, pack) => sum + packBytes(pack), 0) > MAX_LIBRARY_BYTES
  )
    return invalidData();
  return { packs: parsed, recent: recent.map(text) };
};

export const loadStickerLibrary = async (identity: LocalIdentity) => {
  await awaitPendingAssetOps();
  return readIndex(identity, await openDatabase());
};

const readSticker = async (
  db: IDBDatabase,
  identity: LocalIdentity,
  item: Sticker,
  context?: SealValueOptions,
) => {
  const sealed = await idbRead(db, SNAPSHOT_STORE, assetKey(item.id));
  const { id, data } = record(await openValue(identity, sealed, context));
  if (id !== item.id || base64UrlDecodedByteLength(string(data)) !== item.size)
    return invalidData();
  return { id, data: string(data) };
};

export const loadSticker = async (identity: LocalIdentity, item: Sticker) => {
  const { data } = await readSticker(await openDatabase(), identity, item);
  return stickerFile(new Uint8Array(fromBase64Url(data)), item.mimeType);
};

// Only the local device keeps this catalogue. It never enters the sync bundle.
export const migrateStickerLibrary = async (
  db: IDBDatabase,
  source: LocalIdentity,
  context: SealValueOptions,
  stage: (key: string, value: unknown) => Promise<void>,
) => {
  const library = await readIndex(source, db, context);
  for (const pack of library.packs) {
    for (const item of pack.items) {
      await stage(
        assetKey(item.id),
        await readSticker(db, source, item, context),
      );
    }
  }
  await stage(indexKey, library);
};

type Change =
  | { type: 'add'; draft: StickerDraft }
  | { type: 'remove'; id: string }
  | { type: 'recent'; item: Sticker };

// The index and its encrypted files commit atomically on the same queue as App Lock.
export const changeStickerLibrary = async (
  identity: LocalIdentity,
  change: Change,
): Promise<StickerLibrary> => {
  let result: StickerLibrary;
  await enqueueAttachmentWrite(async (db, context) => {
    const library = await readIndex(identity, db, context);
    const adds: [string, unknown][] = [];
    const deletes: string[] = [];
    switch (change.type) {
      case 'add': {
        const { pack, files } = change.draft;
        if (
          library.packs.length >= MAX_PACKS ||
          library.packs.reduce(
            (sum, entry) => sum + packBytes(entry),
            packBytes(pack),
          ) > MAX_LIBRARY_BYTES
        )
          throw stickerPackError(
            'Hai raggiunto il limite di 32 pacchetti o 128 MiB. Rimuovi un pacchetto per continuare.',
          );
        for (const { id } of pack.items) {
          const image = files.get(id);
          if (!image) return invalidData();
          const data = toBase64Url(new Uint8Array(await image.arrayBuffer()));
          adds.push([
            assetKey(id),
            await sealValue(identity, { id, data }, context),
          ]);
        }
        library.packs.unshift(pack);
        break;
      }
      case 'remove': {
        const ids = new Set(
          library.packs
            .find(pack => pack.id === change.id)
            ?.items.map(item => item.id),
        );
        library.packs = library.packs.filter(pack => pack.id !== change.id);
        library.recent = library.recent.filter(id => !ids.has(id));
        for (const id of ids) deletes.push(assetKey(id));
        break;
      }
      case 'recent':
        library.recent = rememberSticker(
          library.recent,
          change.item,
          library.packs,
        );
        break;
    }
    const index = await sealValue(identity, library, context);
    await idbCommitBatch(db, [
      { store: SNAPSHOT_STORE, puts: [[indexKey, index]], adds, deletes },
    ]);
    result = library;
  });
  return result!;
};

import { parseGif, type Gif } from '../../domain/gif';
import {
  base64UrlDecodedByteLength,
  fromBase64Url,
  toBase64Url,
} from '../encoding/base64Url';
import type { LocalIdentity } from '../identity/localIdentityTypes';
import { gifPreview, type GifPreview } from '../media/gifProxy';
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

// Numeric slots keep both the provider ID and the title inside the ciphertext.
const indexKey = 'gif-cache';
const slots = Array.from({ length: 24 }, (_, i) => indexKey + ':' + i);
export const gifCacheKeys = [indexKey, ...slots];
type Entry = { item: Gif; slot: number };

const readIndex = async (
  db: IDBDatabase,
  identity: LocalIdentity,
  context?: SealValueOptions,
): Promise<Entry[]> => {
  const sealed = await idbRead(db, SNAPSHOT_STORE, indexKey);
  if (sealed === undefined) return [];
  const entries = await openValue(identity, sealed, context);
  if (!Array.isArray(entries) || entries.length > slots.length)
    return invalidData();
  const used = new Set<number>();
  return entries.map(value => {
    const entry = record(value);
    const { slot } = entry;
    const item = parseGif(entry.item);
    if (
      !item ||
      !(item.id.startsWith('tc-') || item.id.startsWith('wm-')) ||
      typeof slot !== 'number' ||
      !slots[slot] ||
      used.has(slot)
    )
      return invalidData();
    used.add(slot);
    return { item, slot };
  });
};

export const cachedGifs = async (identity: LocalIdentity) => {
  await awaitPendingAssetOps();
  return (await readIndex(await openDatabase(), identity)).map(
    entry => entry.item,
  );
};

export const readCachedGif = async (identity: LocalIdentity, id: string) => {
  await awaitPendingAssetOps();
  const db = await openDatabase();
  const entry = (await readIndex(db, identity)).find(
    entry => entry.item.id === id,
  );
  if (!entry) return;
  const sealed = await idbRead(db, SNAPSHOT_STORE, slots[entry.slot]);
  const value = record(await openValue(identity, sealed));
  const data = string(value.data);
  if (value.id !== id || base64UrlDecodedByteLength(data) !== entry.item.size)
    return invalidData();
  return gifPreview(
    entry.item,
    entry.item.mimeType,
    new Uint8Array(fromBase64Url(data)),
  );
};

export const cacheGif = (
  identity: LocalIdentity,
  { item, file }: GifPreview,
  signal: AbortSignal,
) =>
  enqueueAttachmentWrite(async (db, context) => {
    signal.throwIfAborted();
    const index = await readIndex(db, identity, context);
    const existing = index.find(entry => entry.item.id === item.id);
    const slot =
      existing?.slot ??
      (index.length === slots.length
        ? index[index.length - 1].slot
        : index.length);
    const next = [
      { item, slot },
      ...index.filter(entry => entry.slot !== slot),
    ];
    const data = toBase64Url(new Uint8Array(await file.arrayBuffer()));
    const value = await sealValue(identity, { id: item.id, data }, context);
    const sealed = await sealValue(identity, next, context);
    signal.throwIfAborted();
    await idbCommitBatch(db, [
      {
        store: SNAPSHOT_STORE,
        puts: [
          [indexKey, sealed],
          [slots[slot], value],
        ],
      },
    ]);
  });

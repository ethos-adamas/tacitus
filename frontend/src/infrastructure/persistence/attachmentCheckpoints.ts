import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import type { LocalIdentity } from '../identity/localIdentityTypes';
import {
  parseCheckpoint,
  checkpointPrefix,
  type AttachmentCheckpoint,
} from './attachmentRecord';
export type {
  AttachmentCheckpoint,
  AttachmentTarget,
} from './attachmentRecord';
import {
  enqueueAttachmentWrite,
  awaitPendingAssetOps,
} from './encryptedAssetStore';
import {
  SNAPSHOT_STORE,
  idbCommitBatch,
  idbRead,
  idbReadAllKeys,
  openDatabase,
} from './idbConnection';
import {
  invalidData,
  openValue,
  record,
  sealValue,
  string,
} from './snapshotCodec';

const blockKey = (id: string, index: number) => `block:${id}:${index}`;
// The cursor and newly durable bytes must commit together. Only the small
// checkpoint changes after a successful PUT. The database version stays at v4.
export const commitAttachment = (
  identity: LocalIdentity,
  checkpoint: AttachmentCheckpoint,
  blocks: readonly { index: number; bytes: Uint8Array }[] = [],
): Promise<void> =>
  enqueueAttachmentWrite(async (db, context) => {
    const { id } = checkpoint.manifest;
    const puts: Array<[string, unknown]> = [];
    for (const { index, bytes } of blocks) {
      puts.push([
        blockKey(id, index),
        await sealValue(
          identity,
          { id, index, data: toBase64Url(bytes) },
          context,
        ),
      ]);
    }
    puts.push([
      checkpointPrefix + id,
      await sealValue(identity, checkpoint, context),
    ]);
    await idbCommitBatch(db, [{ store: SNAPSHOT_STORE, puts }]);
  });

export const loadAttachmentBlock = async (
  identity: LocalIdentity,
  id: string,
  index: number,
): Promise<Uint8Array> => {
  const db = await openDatabase();
  const sealed = await idbRead(db, SNAPSHOT_STORE, blockKey(id, index));
  if (!sealed) return invalidData();
  const block = record(await openValue(identity, sealed));
  if (block.id !== id || block.index !== index) return invalidData();
  return fromBase64Url(string(block.data));
};

export const pendingAttachments = async (
  identity: LocalIdentity,
): Promise<AttachmentCheckpoint[]> => {
  await awaitPendingAssetOps();
  const db = await openDatabase();
  const pending: AttachmentCheckpoint[] = [];
  for (const key of await idbReadAllKeys(db, SNAPSHOT_STORE)) {
    if (typeof key !== 'string' || !key.startsWith(checkpointPrefix)) continue;
    const value = await idbRead(db, SNAPSHOT_STORE, key);
    if (value)
      pending.push(parseCheckpoint(await openValue(identity, value), key));
  }
  return pending.sort((a, b) => a.created - b.created);
};

export const deleteAttachment = ({
  manifest,
}: AttachmentCheckpoint): Promise<void> =>
  enqueueAttachmentWrite(db =>
    idbCommitBatch(db, [
      {
        store: SNAPSHOT_STORE,
        deletes: [
          checkpointPrefix + manifest.id,
          ...manifest.blocks.map((_, i) => blockKey(manifest.id, i)),
        ],
      },
    ]),
  );

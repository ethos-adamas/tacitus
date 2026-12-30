import { ensureAttachmentSpace } from '../../infrastructure/persistence/storageEstimate';
import {
  MAX_FILE_BYTES,
  MAX_GROUP_FILE_BYTES,
  MAX_MESSAGE_LENGTH,
  formatFileSize,
  type FileKind,
} from '../../domain/messaggi';
import { MAX_IMAGES, validateWebP } from '../../infrastructure/album/album';
import { decodeAlbumDataUrl } from '../../infrastructure/album/albumDataUrl';
import { prepareFileAttachment } from '../../infrastructure/files/fileTransfer';
import { validStickerContent } from '../../infrastructure/files/stickerFormat';
import type { LocalIdentity } from '../../infrastructure/identity/localIdentityTypes';
import {
  fetchAttachmentBlock,
  putAttachmentBlock,
} from '../../infrastructure/media/attachmentTransport';
import {
  encryptVoiceBlob,
  decryptVoiceBlob,
} from '../../infrastructure/media/voiceCrypto';
import {
  ATTACHMENT_BLOCK_BYTES,
  ATTACHMENT_TTL_MS,
  attachmentSize,
  type AttachmentDetails,
  type AttachmentBlock,
} from '../../infrastructure/messaging/attachmentManifest';
import {
  commitAttachment,
  loadAttachmentBlock,
  type AttachmentCheckpoint,
  type AttachmentTarget,
} from '../../infrastructure/persistence/attachmentCheckpoints';
import {
  loadFile,
  loadAlbum,
  saveFile,
  saveAlbum,
} from '../../infrastructure/persistence/localPersistence';

const prepareContent = async (
  id: string,
  target: AttachmentTarget,
  source: File | Uint8Array[],
  kind?: FileKind,
): Promise<{ details: AttachmentDetails; bytes: Uint8Array }> => {
  const group = target.scope === 'gruppo';
  if (!Array.isArray(source)) {
    const { meta, bytes } = await prepareFileAttachment(
      id,
      source,
      group ? MAX_GROUP_FILE_BYTES : MAX_FILE_BYTES,
      kind,
    );
    return { details: { file: meta }, bytes };
  }
  if (!source.length || source.length > MAX_IMAGES)
    throw new Error(`Scegli da 1 a ${MAX_IMAGES} foto.`);
  source.forEach(image => validateWebP(image, { allowIccp: false }));
  const details = { sizes: source.map(image => image.length) };
  const total = attachmentSize(details);
  if (group && total > MAX_GROUP_FILE_BYTES)
    throw new Error(
      'Album troppo grande. Massimo ' +
        formatFileSize(MAX_GROUP_FILE_BYTES) +
        '.',
    );
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const image of source) {
    bytes.set(image, offset);
    offset += image.length;
  }
  return { details, bytes };
};

export const stageUpload = async (
  identity: LocalIdentity,
  target: AttachmentTarget,
  source: File | Uint8Array[],
  caption: string,
  signal: AbortSignal,
  groupAudience?: string,
  clock: () => number = Date.now,
  kind?: FileKind,
): Promise<AttachmentCheckpoint> => {
  if ([...caption].length > MAX_MESSAGE_LENGTH)
    throw new Error('Didascalia troppo lunga.');
  const sourceBytes = Array.isArray(source)
    ? source.reduce((sum, image) => sum + image.byteLength, 0)
    : source.size;
  await ensureAttachmentSpace(sourceBytes * 2);
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const { details, bytes } = await prepareContent(id, target, source, kind);
  const blocks: AttachmentBlock[] = [];
  const data: { index: number; bytes: Uint8Array }[] = [];
  for (
    let offset = 0;
    offset < bytes.length;
    offset += ATTACHMENT_BLOCK_BYTES
  ) {
    signal.throwIfAborted();
    const { ciphertext, sha256, key, iv } = await encryptVoiceBlob(
      bytes.subarray(offset, offset + ATTACHMENT_BLOCK_BYTES),
    );
    data.push({ index: blocks.length, bytes: ciphertext });
    blocks.push({ sha256, key, iv });
  }
  signal.throwIfAborted();
  const created = clock();
  const checkpoint: AttachmentCheckpoint = {
    ...target,
    groupAudience,
    created,
    expires: created + ATTACHMENT_TTL_MS,
    upload: true,
    accepted: true,
    next: 0,
    fromId: identity.tacitusId,
    nickname: identity.nickname,
    manifest: { type: 'chat.attachment', id, caption, blocks, ...details },
  };
  await commitAttachment(identity, checkpoint, data);
  return checkpoint;
};

export const transferBlocks = async (
  identity: LocalIdentity,
  job: AttachmentCheckpoint,
  signal: AbortSignal,
  onProgress: (label: string) => void,
): Promise<void> => {
  const { manifest } = job;
  const total = attachmentSize(manifest);
  const remaining = job.upload
    ? 0
    : Math.max(0, total - job.next * ATTACHMENT_BLOCK_BYTES);
  if (!job.stored) await ensureAttachmentSpace(total + remaining);
  const progress = () => {
    const done = Math.min(total, job.next * ATTACHMENT_BLOCK_BYTES);
    const percent = Math.floor((done / total) * 100);
    const verb = job.upload ? 'Invio' : 'Ricezione';
    if (manifest.sizes) {
      let index = 0,
        offset = 0;
      while (
        index < manifest.sizes.length - 1 &&
        offset + manifest.sizes[index] <= done
      ) {
        offset += manifest.sizes[index++];
      }
      onProgress(
        `${verb} foto ${index + 1}/${manifest.sizes.length} · ${Math.floor(((done - offset) * 100) / manifest.sizes[index])}%`,
      );
    } else onProgress(`${verb} ${manifest.file.name} · ${percent}%`);
  };
  progress();
  while (job.next < manifest.blocks.length) {
    signal.throwIfAborted();
    const index = job.next;
    const block = manifest.blocks[index];
    const expected =
      Math.min(ATTACHMENT_BLOCK_BYTES, total - index * ATTACHMENT_BLOCK_BYTES) +
      16;
    const added = [];
    if (job.upload) {
      const bytes = await loadAttachmentBlock(identity, manifest.id, index);
      signal.throwIfAborted();
      await putAttachmentBlock(block, bytes, signal);
    } else {
      const bytes = await fetchAttachmentBlock(block, expected, signal);
      added.push({ index, bytes });
    }
    signal.throwIfAborted();
    await commitAttachment(identity, { ...job, next: index + 1 }, added);
    job.next = index + 1;
    signal.throwIfAborted();
    progress();
  }
};

// History and media synchronize independently. A message alone cannot prove
// that this device already has the attachment.
export const hasLocalAttachment = async (
  identity: LocalIdentity,
  { manifest, scopeId }: AttachmentCheckpoint,
  expected?: Uint8Array,
): Promise<boolean> => {
  let offset = 0;
  const matches = (content: Uint8Array, size: number) => {
    if (content.length !== size) return false;
    if (expected && !content.every((byte, i) => expected[offset + i] === byte))
      return false;
    offset += size;
    return true;
  };
  try {
    if (manifest.file) {
      const file = await loadFile(identity, scopeId, manifest.id);
      return (
        file.name === manifest.file.name &&
        file.mimeType === manifest.file.mimeType &&
        matches(file.bytes, manifest.file.size)
      );
    }
    const images = await loadAlbum(identity, scopeId, manifest.id);
    return (
      images.length === manifest.sizes.length &&
      manifest.sizes.every((size, index) =>
        matches(decodeAlbumDataUrl(images[index]), size),
      )
    );
  } catch {
    return false;
  }
};

export const storeCompletedAttachment = async (
  identity: LocalIdentity,
  job: AttachmentCheckpoint,
  signal: AbortSignal,
): Promise<void> => {
  if (job.stored) return;
  const { manifest, scopeId } = job;
  const bytes = new Uint8Array(attachmentSize(manifest));
  try {
    for (const [index, block] of manifest.blocks.entries()) {
      signal.throwIfAborted();
      const sealed = await loadAttachmentBlock(identity, manifest.id, index);
      const plain = await decryptVoiceBlob(sealed, block);
      bytes.set(plain, index * ATTACHMENT_BLOCK_BYTES);
      plain.fill(0);
    }
    signal.throwIfAborted();
    if (manifest.file) {
      if (!job.upload && !(await validStickerContent(manifest.file, bytes)))
        throw new DOMException('Sticker o GIF non validi.', 'DataError');
      signal.throwIfAborted();
      await saveFile(identity, scopeId, manifest.file, bytes, job);
    } else {
      let offset = 0;
      const images = manifest.sizes.map(size => {
        const image = bytes.subarray(offset, offset + size);
        offset += size;
        validateWebP(image, { allowIccp: false });
        return image;
      });
      await saveAlbum(identity, scopeId, manifest.id, images, job);
    }
    job.stored = true;
  } catch (reason) {
    // A linked device may have finished the same copy while we were
    // downloading. Never overwrite it or delete it on later cancellation.
    if (
      job.upload ||
      !(reason instanceof DOMException) ||
      reason.name !== 'ConstraintError' ||
      !(await hasLocalAttachment(identity, job, bytes))
    )
      throw reason;
  } finally {
    bytes.fill(0);
  }
};

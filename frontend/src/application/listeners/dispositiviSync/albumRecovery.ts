import type { GroupId } from '../../../domain/gruppi';
import type { TacitusId } from '../../../domain/tacitusId';
import { decodeAlbumDataUrl } from '../../../infrastructure/album/albumDataUrl';
import { putAttachmentBlock } from '../../../infrastructure/media/attachmentTransport';
import { encryptVoiceBlob } from '../../../infrastructure/media/voiceCrypto';
import {
  ATTACHMENT_BLOCK_BYTES,
  type AttachmentBlock,
} from '../../../infrastructure/messaging/attachmentManifest';
import { loadAlbum } from '../../../infrastructure/persistence/localPersistence';
import type { RootState } from '../../store/rootReducer';
import { attachmentConsent } from '../../transfers/attachmentConsent';
import type { DeviceSyncEnvelope } from './envelopeCodec';
import {
  getAllSiblingDevices,
  sendEncryptedOrAccountEnvelope,
  type DispositiviSyncContext,
} from './shared';

export const locateAttachment = (
  state: RootState,
  scopeId: string,
  assetId: string,
  kind: 'album' | 'file' = 'album',
) => {
  if (state.identitaLocale.stato !== 'pronta') return;
  const own = state.identitaLocale.identita.tacitusId;
  const group = state.gruppi.perGruppo[scopeId as GroupId];
  if (group) {
    const message = group.messaggi.find(m => m[kind]?.id === assetId);
    if (!message) return;
    return {
      scope: 'gruppo' as const,
      scopeId: group.groupId,
      fromId: message.mittenteId,
      count: message.album?.count,
      file: message.file,
    };
  }
  const peer = scopeId as TacitusId;
  const chat =
    peer === own
      ? state.messaggiSalvati.dati
      : state.conversazioni.perContatto[peer];
  const message = chat?.messaggi.find(m => m[kind]?.id === assetId);
  if (!message) return;
  return {
    scope: 'contatto' as const,
    scopeId: peer,
    fromId: message.direzione === 'ricevuto' ? peer : own,
    count: message.album?.count,
    file: message.file,
  };
};

// Legacy peers can still send an unsolicited sync blob. A refusal on this
// device also applies to that path, including an in-flight download.
export const legacyAttachmentConsent = (
  state: RootState,
  scopeId: string,
  assetId: string,
  kind: 'album' | 'file',
) => {
  const source = locateAttachment(state, scopeId, assetId, kind);
  if (!source) return 'missing';
  return attachmentConsent(
    state,
    source,
    kind === 'file' ? source.file : undefined,
  );
};

export const receiveAlbumCopy = async (
  ctx: DispositiviSyncContext,
  state: RootState,
  {
    scopeId,
    attachment,
  }: Extract<DeviceSyncEnvelope, { kind: 'sync.album_copy' }>,
) => {
  const source = locateAttachment(state, scopeId, attachment.id);
  if (!source || source.count !== attachment.sizes?.length) return;
  await ctx.ports.attachmentInbox?.riceviAllegato({
    ...source,
    manifest: attachment,
    creatoIl: ctx.ports.clock(),
    replica: true,
    notify: false,
  });
};

// Old albums no longer have an upload checkpoint. Re-encrypt a requested
// copy one block at a time without retaining a second assembled album.
const uploadCopy = async (images: string[], signal: AbortSignal) => {
  const sizes: number[] = [];
  const blocks: AttachmentBlock[] = [];
  const buffer = new Uint8Array(ATTACHMENT_BLOCK_BYTES);
  let used = 0;
  const flush = async () => {
    signal.throwIfAborted();
    const { ciphertext, sha256, key, iv } = await encryptVoiceBlob(
      buffer.subarray(0, used),
    );
    const block = { sha256, key, iv };
    await putAttachmentBlock(block, ciphertext, signal);
    blocks.push(block);
    used = 0;
  };
  try {
    for (const url of images) {
      const bytes = decodeAlbumDataUrl(url);
      sizes.push(bytes.length);
      for (let offset = 0; offset < bytes.length;) {
        const n = Math.min(buffer.length - used, bytes.length - offset);
        buffer.set(bytes.subarray(offset, offset + n), used);
        used += n;
        offset += n;
        if (used === buffer.length) await flush();
      }
    }
    if (used) await flush();
    return { sizes, blocks };
  } finally {
    buffer.fill(0);
  }
};

type CopyRequest = { peer: string; scopeId: string; assetId: string };

// A queued request can arrive before the first device directory. Hold only
// identifiers, and release a manifest only to a currently linked device.
export const createAlbumCopyQueue = (ctx: DispositiviSyncContext) => {
  const pending = new Map<string, CopyRequest>();
  let running: AbortController | undefined;
  let directoryReady = false;
  const send = async (
    { peer, scopeId, assetId }: CopyRequest,
    signal: AbortSignal,
  ) => {
    const state = ctx.getLatestState();
    const identity = ctx.ports.getIdentity();
    if (
      !state ||
      !identity ||
      !getAllSiblingDevices(state).some(d => d.deviceId === peer)
    )
      return;
    const source = locateAttachment(state, scopeId, assetId);
    if (!source || attachmentConsent(state, source) !== 'allow') return;
    const images = await loadAlbum(identity, source.scopeId, assetId);
    if (images.length !== source.count) return;
    const copy = await uploadCopy(images, signal);
    const latest = ctx.getLatestState();
    if (
      signal.aborted ||
      !latest ||
      ctx.ports.getIdentity() !== identity ||
      legacyAttachmentConsent(latest, scopeId, assetId, 'album') !== 'allow'
    )
      return;
    await sendEncryptedOrAccountEnvelope(ctx, latest, peer, {
      kind: 'sync.album_copy',
      scopeId: source.scopeId,
      attachment: {
        type: 'chat.attachment',
        id: assetId,
        caption: '',
        ...copy,
      },
    });
  };
  const pump = () => {
    if (running || !directoryReady) return;
    const next = pending.entries().next();
    if (next.done) return;
    const [key, request] = next.value;
    const controller = new AbortController();
    running = controller;
    void send(request, controller.signal)
      .catch(() => {
        // Another linked device can still have a copy.
      })
      .finally(() => {
        if (running !== controller) return;
        pending.delete(key);
        running = undefined;
        pump();
      });
  };
  return {
    enqueue: (request: CopyRequest) => {
      if (pending.size >= 32) return;
      pending.set(
        request.peer + ':' + request.scopeId + ':' + request.assetId,
        request,
      );
      pump();
    },
    resume: () => {
      directoryReady = true;
      pump();
    },
    reset: (preserve: boolean) => {
      running?.abort();
      running = undefined;
      directoryReady = false;
      if (!preserve) pending.clear();
    },
  };
};

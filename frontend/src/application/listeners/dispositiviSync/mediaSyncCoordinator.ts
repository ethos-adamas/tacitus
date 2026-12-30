import { createAssetAvailability } from './assetAvailability';
import {
  legacyAttachmentConsent,
  locateAttachment,
  createAlbumCopyQueue,
} from './albumRecovery';
import { createAssetFramePacing } from './assetFramePacing';
import type { UnknownAction } from '@reduxjs/toolkit';
import type { GroupId, MessaggioGruppo } from '../../../domain/gruppi';
import {
  MAX_FILE_BYTES,
  MAX_VOICE_BLOB_BYTES,
  type Messaggio,
  type MessaggioVocale,
} from '../../../domain/messaggi';
import type { TacitusId } from '../../../domain/tacitusId';
import { decodeAlbumDataUrl } from '../../../infrastructure/album/albumDataUrl';
import { validStickerContent } from '../../../infrastructure/files/stickerFormat';
import {
  fromBase64Url,
  toBase64Url,
} from '../../../infrastructure/encoding/base64Url';
import type { LocalIdentity } from '../../../infrastructure/identity/localIdentityTypes';
import {
  hasGifAsset,
  loadGifBytes,
  storeSyncedGif,
} from '../../../infrastructure/persistence/gifLibrary';
import { leggiMediaToken } from '../../../infrastructure/media/mediaSessionToken';
import {
  computeSha256Base64Url,
  constantTimeBytesEqual,
  downloadAndDecryptSyncBlob,
  encryptAndUploadSyncBlob,
  isSyncBlobNotFoundError,
  MAX_SYNC_BLOB_PLAINTEXT_BYTES,
  packAlbumImages,
  unpackAlbumImages,
  type UploadedEncryptedSyncBlob,
} from '../../../infrastructure/media/syncBlobClient';
import {
  loadAlbum,
  loadFile,
  saveAlbum,
  saveFile,
} from '../../../infrastructure/persistence/localPersistence';
import {
  loadCachedVoiceBlob,
  saveCachedVoiceBlob,
} from '../../../infrastructure/persistence/voiceCache';
import { getPeerSyncKey } from '../../../infrastructure/security/deviceSyncCrypto';
import { loadAndDecryptVoiceMessage } from '../../media/voiceMessaging';
import { assetSincronizzato } from '../../store/eventi';
import type { RootState } from '../../store/rootReducer';
import { gifLibraryLoaded } from '../../store/gifSlice';
import { SYNC_ASSET_CHUNK_BYTES, type SyncedAssetKind } from './envelopeCodec';
import { isGifPeer, isSavedGif } from './gifSync';
import {
  getAllSiblingDevices,
  getOnlineSiblingDevices,
  isPeerDeviceRevoked,
  sendEncryptedEnvelope,
  sendEncryptedOrAccountEnvelope,
  type AssetSyncEnvelope,
  type DispositiviSyncContext,
  type MediaSyncCoordinatorHandle,
} from './shared';

export const SYNC_ASSET_WINDOW_SIZE = 4;

const SYNC_ASSET_ACK_TIMEOUT_MS = 15_000;
const SYNC_ASSET_INCOMING_TIMEOUT_MS = 30_000;
const SYNC_ASSET_REQUEST_TIMEOUT_MS = 15_000;
const SYNC_ASSET_REQUEST_LIFETIME_MS = 5 * 60_000;
const MAX_INCOMING_ASSET_TRANSFERS = 8;
const MAX_BACKGROUND_CONCURRENCY = 2;
const MAX_CACHED_SYNC_BLOBS = 128;
const MAX_ANNOUNCED_ASSETS = 500;

type LocalAssetPayload = {
  bytes: Uint8Array;
  fileName?: string;
  mimeType?: string;
};

type OutgoingChunkTransfer = {
  transferId: string;
  peerDeviceId: string;
  assetKey: string;
  totalChunks: number;
  highestAcked: number;
  aborted: boolean;
  wake?: () => void;
};

type IncomingChunkTransfer = {
  transferId: string;
  fromDeviceId: string;
  assetKind: SyncedAssetKind;
  scopeId: string;
  assetId: string;
  totalBytes: number;
  totalChunks: number;
  sha256: string;
  mimeType?: string;
  fileName?: string;
  chunks: Array<Uint8Array | undefined>;
  receivedCount: number;
  lastProgress: number;
  timer?: ReturnType<typeof setTimeout>;
};

type RequestWaiter = {
  resolve: (found: boolean) => void;
  progress: () => void;
  timer: ReturnType<typeof setTimeout>;
};

type BackgroundJob =
  | {
      kind: 'voice-prefetch';
      key: string;
      scopeId: string;
      vocale: MessaggioVocale;
    }
  | {
      kind: 'missing-asset';
      key: string;
      assetKind: SyncedAssetKind;
      scopeId: string;
      assetId: string;
    };

const makeAssetKey = (
  assetKind: SyncedAssetKind,
  scopeId: string,
  assetId: string,
): string => `${assetKind}:${scopeId}:${assetId}`;

const rememberBounded = (set: Set<string>, key: string, max: number): void => {
  if (set.has(key)) return;
  if (set.size >= max) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(key);
};

const rememberBoundedMap = <V>(
  map: Map<string, V>,
  key: string,
  value: V,
  max: number,
): void => {
  if (!map.has(key) && map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
};

type PendingAttachment = Extract<BackgroundJob, { kind: 'missing-asset' }> & {
  blob?: {
    fromDeviceId: string;
    envelope: Extract<AssetSyncEnvelope, { kind: 'sync.asset_blob' }>;
  };
};

export const createMediaSyncCoordinator = (
  ctx: DispositiviSyncContext,
): MediaSyncCoordinatorHandle => {
  const availability = createAssetAvailability(ctx);
  const albumCopies = createAlbumCopyQueue(ctx);
  const missingAttachments = new Map<string, PendingAttachment>();
  const rememberMissing = (
    assetKind: 'album' | 'file',
    scopeId: string,
    assetId: string,
    blob?: PendingAttachment['blob'],
  ) => {
    const key = makeAssetKey(assetKind, scopeId, assetId);
    if (blob || !missingAttachments.has(key))
      rememberBoundedMap(
        missingAttachments,
        key,
        {
          kind: 'missing-asset',
          key,
          assetKind,
          scopeId,
          assetId,
          blob,
        },
        160,
      );
  };
  const requestedOffline = new Set<string>();
  const reserveFrame = createAssetFramePacing();
  const checking = new Set<string>();
  const announcedAssets = new Set<string>();
  const inFlightAnnounces = new Set<string>();
  const inFlightDownloads = new Set<string>();
  const cachedSyncBlobs = new Map<string, UploadedEncryptedSyncBlob>();
  const outgoingTransfers = new Map<string, OutgoingChunkTransfer>();
  const incomingTransfers = new Map<string, IncomingChunkTransfer>();
  const inFlightRequests = new Map<string, Promise<boolean>>();
  const requestWaiters = new Map<string, Set<RequestWaiter>>();

  const backgroundQueue: BackgroundJob[] = [];
  const queuedBackgroundKeys = new Set<string>();
  let activeBackgroundWorkers = 0;

  const hasLocalAsset = async (
    identity: LocalIdentity,
    assetKind: SyncedAssetKind,
    scopeId: string,
    assetId: string,
  ): Promise<boolean> => {
    try {
      if (assetKind === 'gif')
        return (
          scopeId === identity.tacitusId &&
          (await hasGifAsset(identity, assetId))
        );
      if (assetKind === 'album') {
        const urls = await loadAlbum(
          identity,
          scopeId as TacitusId | GroupId,
          assetId,
        );
        return urls.length > 0;
      }
      if (assetKind === 'file') {
        const file = await loadFile(
          identity,
          scopeId as TacitusId | GroupId,
          assetId,
        );
        return file.bytes.byteLength > 0;
      }
      const voice = await loadCachedVoiceBlob(identity, assetId);
      return Boolean(voice && voice.byteLength > 0);
    } catch {
      return false;
    }
  };

  const loadLocalAssetPayload = async (
    identity: LocalIdentity,
    assetKind: SyncedAssetKind,
    scopeId: string,
    assetId: string,
  ): Promise<LocalAssetPayload | undefined> => {
    try {
      if (assetKind === 'gif') {
        if (scopeId !== identity.tacitusId) return;
        const bytes = await loadGifBytes(identity, assetId);
        return bytes ? { bytes } : undefined;
      }
      if (assetKind === 'album') {
        const urls = await loadAlbum(
          identity,
          scopeId as TacitusId | GroupId,
          assetId,
        );
        if (urls.length === 0) return undefined;
        const images = urls.map(decodeAlbumDataUrl);
        return { bytes: packAlbumImages(images) };
      }
      if (assetKind === 'file') {
        const file = await loadFile(
          identity,
          scopeId as TacitusId | GroupId,
          assetId,
        );
        return {
          bytes: file.bytes,
          fileName: file.name,
          mimeType: file.mimeType,
        };
      }
      const voice = await loadCachedVoiceBlob(identity, assetId);
      if (!voice || voice.byteLength === 0) return undefined;
      return { bytes: voice };
    } catch {
      return undefined;
    }
  };

  const resolveRequestWaiters = (key: string, found: boolean): void => {
    const waiters = requestWaiters.get(key);
    if (!waiters) return;
    requestWaiters.delete(key);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(found);
    }
  };

  const persistSyncedAssetAndNotify = async (params: {
    identity: LocalIdentity;
    fromDeviceId: string;
    state: RootState | undefined;
    dispatch: ((action: UnknownAction) => unknown) | undefined;
    assetKind: SyncedAssetKind;
    scopeId: string;
    assetId: string;
    plaintext: Uint8Array;
    mimeType?: string;
    fileName?: string;
  }): Promise<boolean> => {
    const {
      identity,
      state,
      dispatch,
      assetKind,
      scopeId,
      assetId,
      plaintext,
    } = params;
    const key = makeAssetKey(assetKind, scopeId, assetId);
    const isConstraintError = (error: unknown): boolean =>
      typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      (error as { name?: unknown }).name === 'ConstraintError';

    try {
      if (assetKind === 'gif') {
        const active = () =>
          ctx.ports.getIdentity() === identity &&
          isGifPeer(ctx, params.fromDeviceId, scopeId);
        if (!active()) return false;
        const saved = await storeSyncedGif(
          identity,
          assetId,
          plaintext,
          active,
        );
        if (!active()) return false;
        dispatch?.(gifLibraryLoaded(saved));
        resolveRequestWaiters(key, true);
        return true;
      } else if (assetKind === 'album') {
        if (
          !state ||
          ctx.ports.getIdentity() !== identity ||
          isPeerDeviceRevoked(state, params.fromDeviceId) ||
          legacyAttachmentConsent(state, scopeId, assetId, assetKind) !==
            'allow'
        )
          return false;
        const images = unpackAlbumImages(plaintext);
        try {
          await saveAlbum(
            identity,
            scopeId as TacitusId | GroupId,
            assetId,
            images,
          );
        } catch (error) {
          if (!isConstraintError(error)) throw error;
        }
      } else if (assetKind === 'file') {
        if (plaintext.byteLength < 1 || plaintext.byteLength > MAX_FILE_BYTES) {
          return false;
        }
        const file =
          state && locateAttachment(state, scopeId, assetId, assetKind)?.file;
        if (
          !file ||
          file.size !== plaintext.byteLength ||
          !(await validStickerContent(file, plaintext))
        )
          return false;
        const current = ctx.getLatestState();
        if (
          !current ||
          ctx.ports.getIdentity() !== identity ||
          isPeerDeviceRevoked(current, params.fromDeviceId) ||
          legacyAttachmentConsent(current, scopeId, assetId, assetKind) !==
            'allow'
        )
          return false;
        try {
          await saveFile(
            identity,
            scopeId as TacitusId | GroupId,
            file,
            plaintext,
          );
        } catch (error) {
          if (!isConstraintError(error)) throw error;
        }
      } else {
        if (
          plaintext.byteLength < 1 ||
          plaintext.byteLength > MAX_VOICE_BLOB_BYTES
        ) {
          return false;
        }
        await saveCachedVoiceBlob(identity, assetId, plaintext);
      }
      rememberBounded(announcedAssets, key, MAX_ANNOUNCED_ASSETS);
      missingAttachments.delete(key);
      dispatch?.(assetSincronizzato({ assetKind, scopeId, assetId }));
      resolveRequestWaiters(key, true);
      return true;
    } catch {
      return false;
    }
  };

  const waitForAckProgress = (
    transfer: OutgoingChunkTransfer,
    targetIndex: number,
  ): Promise<boolean> => {
    if (transfer.aborted || !getPeerSyncKey(transfer.peerDeviceId)) {
      return Promise.resolve(false);
    }
    if (transfer.highestAcked >= targetIndex) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>(resolve => {
      const cleanup = (ok: boolean) => {
        clearTimeout(timer);
        if (transfer.wake === onWake) {
          transfer.wake = undefined;
        }
        resolve(ok);
      };
      const onWake = () => {
        if (transfer.aborted || !getPeerSyncKey(transfer.peerDeviceId)) {
          cleanup(false);
          return;
        }
        if (transfer.highestAcked >= targetIndex) {
          cleanup(true);
        }
      };
      const timer = setTimeout(() => cleanup(false), SYNC_ASSET_ACK_TIMEOUT_MS);
      transfer.wake = onWake;
    });
  };

  const isStreaming = (peerDeviceId: string, assetKey: string) => {
    for (const transfer of outgoingTransfers.values()) {
      if (
        transfer.peerDeviceId === peerDeviceId &&
        transfer.assetKey === assetKey
      )
        return true;
    }
    return false;
  };

  const streamAssetChunksToPeer = async (
    peerDeviceId: string,
    assetKind: SyncedAssetKind,
    scopeId: string,
    assetId: string,
    payload: LocalAssetPayload,
  ): Promise<boolean> => {
    if (!getPeerSyncKey(peerDeviceId)) return false;
    const assetKey = makeAssetKey(assetKind, scopeId, assetId);
    if (isStreaming(peerDeviceId, assetKey)) return false;
    const totalBytes = payload.bytes.byteLength;
    if (totalBytes < 1) return false;
    const totalChunks = Math.ceil(totalBytes / SYNC_ASSET_CHUNK_BYTES);
    const transferId = crypto.randomUUID();
    const transfer: OutgoingChunkTransfer = {
      transferId,
      peerDeviceId,
      assetKey,
      totalChunks,
      highestAcked: -1,
      aborted: false,
    };
    outgoingTransfers.set(transferId, transfer);

    try {
      const sha256 = await computeSha256Base64Url(payload.bytes);
      await reserveFrame();
      if (transfer.aborted) return false;
      const metaSent = await sendEncryptedEnvelope(ctx, peerDeviceId, {
        kind: 'sync.asset_meta',
        transferId,
        assetKind,
        scopeId,
        assetId,
        totalBytes,
        totalChunks,
        sha256,
        ...(payload.mimeType ? { mimeType: payload.mimeType } : {}),
        ...(payload.fileName ? { fileName: payload.fileName } : {}),
      });
      if (!metaSent) return false;

      for (let index = 0; index < totalChunks; index += 1) {
        if (transfer.aborted || !getPeerSyncKey(peerDeviceId)) {
          return false;
        }
        const minRequiredAck = index - SYNC_ASSET_WINDOW_SIZE;
        if (minRequiredAck >= 0 && transfer.highestAcked < minRequiredAck) {
          const ok = await waitForAckProgress(transfer, minRequiredAck);
          if (!ok) return false;
        }
        await reserveFrame();
        if (transfer.aborted) return false;
        const start = index * SYNC_ASSET_CHUNK_BYTES;
        const end = Math.min(totalBytes, start + SYNC_ASSET_CHUNK_BYTES);
        const chunkBytes = payload.bytes.subarray(start, end);
        const sent = await sendEncryptedEnvelope(
          ctx,
          peerDeviceId,
          {
            kind: 'sync.asset_chunk',
            transferId,
            index,
            data: toBase64Url(chunkBytes),
          },
          assetKind === 'gif'
            ? () =>
                isGifPeer(ctx, peerDeviceId, scopeId) &&
                isSavedGif(ctx, assetId)
            : undefined,
        );
        if (!sent) return false;
      }

      return await waitForAckProgress(transfer, totalChunks - 1);
    } finally {
      transfer.aborted = true;
      transfer.wake?.();
      outgoingTransfers.delete(transferId);
    }
  };

  const tryUploadOrReuseSyncBlob = async (
    key: string,
    bytes: Uint8Array,
  ): Promise<UploadedEncryptedSyncBlob | undefined> => {
    if (bytes.byteLength > MAX_SYNC_BLOB_PLAINTEXT_BYTES) return undefined;
    const existing = cachedSyncBlobs.get(key);
    if (existing && existing.expiresAt * 1000 > ctx.ports.clock())
      return existing;
    const token = leggiMediaToken()?.trim();
    if (!token) return undefined;
    try {
      const uploaded = await encryptAndUploadSyncBlob(bytes, { token });
      rememberBoundedMap(cachedSyncBlobs, key, uploaded, MAX_CACHED_SYNC_BLOBS);
      return uploaded;
    } catch {
      return undefined;
    }
  };

  const announceLocalAsset = async (
    assetKind: SyncedAssetKind,
    scopeId: string,
    assetId: string,
  ): Promise<boolean> => {
    const state = ctx.getLatestState();
    if (!state) return false;
    if (state.identitaLocale.stato !== 'pronta') return false;
    if (state.connessioneRelay !== 'online') return false;
    if (state.dispositivi.dispositivi.length <= 1) return false;

    const allSiblings = getAllSiblingDevices(state).filter(
      peer => assetKind !== 'gif' || !peer.online,
    );
    if (allSiblings.length === 0) return false;

    const key = makeAssetKey(assetKind, scopeId, assetId);
    if (assetKind !== 'gif' && announcedAssets.has(key)) return true;
    if (inFlightAnnounces.has(key)) return false;

    const identity = ctx.ports.getIdentity();
    if (!identity) return false;

    inFlightAnnounces.add(key);
    try {
      const payload = await loadLocalAssetPayload(
        identity,
        assetKind,
        scopeId,
        assetId,
      );
      if (!payload) return false;

      const uploaded = await tryUploadOrReuseSyncBlob(key, payload.bytes);
      if (assetKind === 'gif' && (!uploaded || !isSavedGif(ctx, assetId)))
        return false;
      if (uploaded) {
        const envelope: AssetSyncEnvelope = {
          kind: 'sync.asset_blob',
          assetKind,
          scopeId,
          assetId,
          blobId: uploaded.blobId,
          key: uploaded.key,
          iv: uploaded.iv,
          sha256: uploaded.sha256,
          ...(payload.mimeType ? { mimeType: payload.mimeType } : {}),
          ...(payload.fileName ? { fileName: payload.fileName } : {}),
        };
        let deliveredToAny = false;
        for (const peer of allSiblings) {
          const ok = await sendEncryptedOrAccountEnvelope(
            ctx,
            state,
            peer.deviceId,
            envelope,
          );
          if (ok) deliveredToAny = true;
        }
        if (assetKind !== 'gif' && deliveredToAny) {
          rememberBounded(announcedAssets, key, MAX_ANNOUNCED_ASSETS);
        }
        return deliveredToAny;
      }

      const onlineSiblings = getOnlineSiblingDevices(state).filter(peer =>
        Boolean(getPeerSyncKey(peer.deviceId)),
      );
      let streamedAny = false;
      for (const peer of onlineSiblings) {
        const ok = await streamAssetChunksToPeer(
          peer.deviceId,
          assetKind,
          scopeId,
          assetId,
          payload,
        );
        if (ok) streamedAny = true;
      }
      if (streamedAny) {
        rememberBounded(announcedAssets, key, MAX_ANNOUNCED_ASSETS);
      }
      return streamedAny;
    } finally {
      inFlightAnnounces.delete(key);
    }
  };

  const requestAsset = async (
    assetKind: SyncedAssetKind,
    scopeId: string,
    assetId: string,
  ): Promise<boolean> => {
    const identity = ctx.ports.getIdentity();
    if (!identity) return false;
    if (await hasLocalAsset(identity, assetKind, scopeId, assetId)) {
      return true;
    }
    const key = makeAssetKey(assetKind, scopeId, assetId);
    if (assetKind === 'album' || assetKind === 'file') {
      rememberMissing(assetKind, scopeId, assetId);
      if (ctx.ports.attachmentInbox?.isDownloading?.(scopeId, assetId))
        return false;
    }
    const existing = inFlightRequests.get(key);
    if (existing) return existing;

    const promise = (async (): Promise<boolean> => {
      const state = ctx.getLatestState();
      if (!state || state.connessioneRelay !== 'online') return false;
      if (assetKind === 'album' || assetKind === 'file') {
        const consent = legacyAttachmentConsent(
          state,
          scopeId,
          assetId,
          assetKind,
        );
        if (consent === 'block') missingAttachments.delete(key);
        if (consent !== 'allow') return false;
        const blob = missingAttachments.get(key)?.blob;
        const dispatch = ctx.getLatestDispatch();
        if (
          blob &&
          dispatch &&
          !isPeerDeviceRevoked(state, blob.fromDeviceId)
        ) {
          missingAttachments.delete(key);
          return downloadAndSaveSyncBlob(
            blob.fromDeviceId,
            blob.envelope,
            dispatch,
            ctx.getLatestState,
          );
        }
      }
      const onlineReadyPeers = getOnlineSiblingDevices(state).filter(peer =>
        Boolean(getPeerSyncKey(peer.deviceId)),
      );
      if (onlineReadyPeers.length === 0) {
        // The requesting desktop may be closed again by the time the phone
        // returns. Queue a single small request, not the album itself.
        if (assetKind === 'album') {
          for (const peer of getAllSiblingDevices(state)) {
            const target = peer.deviceId + ':' + key;
            if (peer.online || requestedOffline.has(target)) continue;
            const sent = await sendEncryptedOrAccountEnvelope(
              ctx,
              state,
              peer.deviceId,
              {
                kind: 'sync.asset_request',
                assetKind,
                scopeId,
                assetId,
              },
            );
            if (sent)
              rememberBounded(requestedOffline, target, MAX_ANNOUNCED_ASSETS);
          }
        }
        return false;
      }

      const waitPromise = new Promise<boolean>(resolve => {
        const deadline = performance.now() + SYNC_ASSET_REQUEST_LIFETIME_MS;
        let lastProgress = performance.now();
        const onTimeout = () => {
          const remaining =
            Math.min(deadline, lastProgress + SYNC_ASSET_REQUEST_TIMEOUT_MS) -
            performance.now();
          if (remaining > 0) {
            waiter.timer = setTimeout(onTimeout, remaining);
            return;
          }
          const set = requestWaiters.get(key);
          set?.delete(waiter);
          if (set && set.size === 0) requestWaiters.delete(key);
          resolve(false);
        };
        const waiter: RequestWaiter = {
          resolve,
          timer: setTimeout(onTimeout, SYNC_ASSET_REQUEST_TIMEOUT_MS),
          progress: () => {
            lastProgress = performance.now();
          },
        };
        let set = requestWaiters.get(key);
        if (!set) {
          set = new Set();
          requestWaiters.set(key, set);
        }
        set.add(waiter);
      });

      // The sender may already be streaming the announcement while the
      // receiving device opens the newly synchronized message.
      for (const transfer of incomingTransfers.values()) {
        if (
          makeAssetKey(
            transfer.assetKind,
            transfer.scopeId,
            transfer.assetId,
          ) === key &&
          performance.now() - transfer.lastProgress <
            SYNC_ASSET_REQUEST_TIMEOUT_MS
        )
          return waitPromise;
      }

      let sentAny = false;
      for (const peer of onlineReadyPeers) {
        const ok = await sendEncryptedEnvelope(ctx, peer.deviceId, {
          kind: 'sync.asset_request',
          assetKind,
          scopeId,
          assetId,
        });
        if (ok) sentAny = true;
      }
      if (!sentAny) {
        resolveRequestWaiters(key, false);
        return false;
      }
      return waitPromise;
    })().finally(() => {
      if (inFlightRequests.get(key) === promise) {
        inFlightRequests.delete(key);
      }
    });

    inFlightRequests.set(key, promise);
    return promise;
  };

  const isAssetSyncInFlight = (
    assetKind: SyncedAssetKind,
    scopeId: string,
    assetId: string,
  ): boolean => {
    const key = makeAssetKey(assetKind, scopeId, assetId);
    return (
      ((assetKind === 'album' || assetKind === 'file') &&
        !!ctx.ports.attachmentInbox?.isDownloading?.(scopeId, assetId)) ||
      inFlightRequests.has(key) ||
      inFlightDownloads.has(key) ||
      [...incomingTransfers.values()].some(
        t => makeAssetKey(t.assetKind, t.scopeId, t.assetId) === key,
      )
    );
  };

  const pumpBackgroundQueue = (): void => {
    while (
      activeBackgroundWorkers < MAX_BACKGROUND_CONCURRENCY &&
      backgroundQueue.length > 0
    ) {
      const job = backgroundQueue.shift();
      if (!job) break;
      activeBackgroundWorkers += 1;
      void (async () => {
        try {
          const identity = ctx.ports.getIdentity();
          if (!identity) return;
          if (job.kind === 'voice-prefetch') {
            const cached = await loadCachedVoiceBlob(
              identity,
              job.vocale.blobId,
            ).catch(() => undefined);
            if (cached && cached.byteLength > 0) return;
            if (!leggiMediaToken()?.trim()) return;
            await loadAndDecryptVoiceMessage(identity, job.vocale, {
              scopeId: job.scopeId,
            });
            ctx.getLatestDispatch()?.(
              assetSincronizzato({
                assetKind: 'voice',
                scopeId: job.scopeId,
                assetId: job.vocale.blobId,
              }),
            );
          } else {
            if (job.assetKind === 'gif' && !isSavedGif(ctx, job.assetId))
              return;
            const exists = await hasLocalAsset(
              identity,
              job.assetKind,
              job.scopeId,
              job.assetId,
            );
            if (!exists) {
              await requestAsset(job.assetKind, job.scopeId, job.assetId);
            }
          }
        } catch {
          // Background media sync is best-effort and silent.
        } finally {
          queuedBackgroundKeys.delete(job.key);
          activeBackgroundWorkers -= 1;
          pumpBackgroundQueue();
        }
      })();
    }
  };

  const enqueueBackgroundJob = (job: BackgroundJob): void => {
    if (queuedBackgroundKeys.has(job.key)) return;
    queuedBackgroundKeys.add(job.key);
    backgroundQueue.push(job);
    pumpBackgroundQueue();
  };

  const retryMissingAlbums = (manual = false) => {
    if (manual) requestedOffline.clear();
    for (const job of missingAttachments.values()) {
      if (!isAssetSyncInFlight(job.assetKind, job.scopeId, job.assetId))
        enqueueBackgroundJob(job);
    }
  };

  const albumStored = (
    scopeId: string,
    assetId: string,
    kind: 'album' | 'file' = 'album',
  ) => {
    const key = makeAssetKey(kind, scopeId, assetId);
    missingAttachments.delete(key);
    resolveRequestWaiters(key, true);
  };

  const scheduleGifSync = (scopeId: string, digest: string) =>
    enqueueBackgroundJob({
      kind: 'missing-asset',
      key: makeAssetKey('gif', scopeId, digest),
      assetKind: 'gif',
      scopeId,
      assetId: digest,
    });

  const scheduleMissingMediaCheck = (
    scopeId: string,
    messages: ReadonlyArray<
      | Pick<Messaggio, 'album' | 'file' | 'vocale'>
      | Pick<MessaggioGruppo, 'album' | 'file' | 'vocale'>
    >,
    isSnapshot: boolean,
  ): void => {
    for (const msg of messages) {
      if (msg.vocale) {
        enqueueBackgroundJob({
          kind: 'voice-prefetch',
          key: `voice-prefetch:${msg.vocale.blobId}`,
          scopeId,
          vocale: msg.vocale,
        });
      }
      if (isSnapshot && msg.album) {
        enqueueBackgroundJob({
          kind: 'missing-asset',
          key: makeAssetKey('album', scopeId, msg.album.id),
          assetKind: 'album',
          scopeId,
          assetId: msg.album.id,
        });
      }
      if (isSnapshot && msg.file) {
        enqueueBackgroundJob({
          kind: 'missing-asset',
          key: makeAssetKey('file', scopeId, msg.file.id),
          assetKind: 'file',
          scopeId,
          assetId: msg.file.id,
        });
      }
    }
  };

  const removeIncomingTransfer = (transferId: string): void => {
    const existing = incomingTransfers.get(transferId);
    if (!existing) return;
    clearTimeout(existing.timer);
    incomingTransfers.delete(transferId);
  };

  const touchIncomingTransfer = (transfer: IncomingChunkTransfer): void => {
    clearTimeout(transfer.timer);
    transfer.timer = setTimeout(() => {
      removeIncomingTransfer(transfer.transferId);
    }, SYNC_ASSET_INCOMING_TIMEOUT_MS);
  };

  const downloadAndSaveSyncBlob = async (
    fromDeviceId: string,
    envelope: Extract<AssetSyncEnvelope, { kind: 'sync.asset_blob' }>,
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
  ): Promise<boolean> => {
    const key = makeAssetKey(
      envelope.assetKind,
      envelope.scopeId,
      envelope.assetId,
    );
    if (inFlightDownloads.has(key)) return false;
    const identity = ctx.ports.getIdentity();
    if (!identity) return false;

    inFlightDownloads.add(key);
    try {
      if (
        await hasLocalAsset(
          identity,
          envelope.assetKind,
          envelope.scopeId,
          envelope.assetId,
        )
      ) {
        resolveRequestWaiters(key, true);
        return true;
      }
      if (
        (envelope.assetKind === 'album' || envelope.assetKind === 'file') &&
        legacyAttachmentConsent(
          getState() as RootState,
          envelope.scopeId,
          envelope.assetId,
          envelope.assetKind,
        ) !== 'allow'
      )
        return false;
      const plaintext = await downloadAndDecryptSyncBlob(envelope.blobId, {
        key: envelope.key,
        iv: envelope.iv,
        sha256: envelope.sha256,
      });
      return await persistSyncedAssetAndNotify({
        identity,
        fromDeviceId,
        state: getState() as RootState,
        dispatch,
        assetKind: envelope.assetKind,
        scopeId: envelope.scopeId,
        assetId: envelope.assetId,
        plaintext,
        mimeType: envelope.mimeType,
        fileName: envelope.fileName,
      });
    } catch (error) {
      if (isSyncBlobNotFoundError(error) && getPeerSyncKey(fromDeviceId)) {
        void sendEncryptedEnvelope(ctx, fromDeviceId, {
          kind: 'sync.asset_request',
          assetKind: envelope.assetKind,
          scopeId: envelope.scopeId,
          assetId: envelope.assetId,
        });
      }
      return false;
    } finally {
      inFlightDownloads.delete(key);
    }
  };

  const serveAssetRequest = async (
    fromDeviceId: string,
    envelope: Extract<AssetSyncEnvelope, { kind: 'sync.asset_request' }>,
  ): Promise<void> => {
    const identity = ctx.ports.getIdentity();
    if (!identity) return;
    if (!getPeerSyncKey(fromDeviceId)) {
      if (envelope.assetKind === 'album')
        albumCopies.enqueue({
          peer: fromDeviceId,
          scopeId: envelope.scopeId,
          assetId: envelope.assetId,
        });
      return;
    }
    const key = makeAssetKey(
      envelope.assetKind,
      envelope.scopeId,
      envelope.assetId,
    );
    if (isStreaming(fromDeviceId, key)) return;
    const payload = await loadLocalAssetPayload(
      identity,
      envelope.assetKind,
      envelope.scopeId,
      envelope.assetId,
    );
    if (!payload) return;

    const uploaded = await tryUploadOrReuseSyncBlob(key, payload.bytes);
    if (uploaded) {
      const sent = await sendEncryptedEnvelope(ctx, fromDeviceId, {
        kind: 'sync.asset_blob',
        assetKind: envelope.assetKind,
        scopeId: envelope.scopeId,
        assetId: envelope.assetId,
        blobId: uploaded.blobId,
        key: uploaded.key,
        iv: uploaded.iv,
        sha256: uploaded.sha256,
        ...(payload.mimeType ? { mimeType: payload.mimeType } : {}),
        ...(payload.fileName ? { fileName: payload.fileName } : {}),
      });
      if (sent) return;
    }

    await streamAssetChunksToPeer(
      fromDeviceId,
      envelope.assetKind,
      envelope.scopeId,
      envelope.assetId,
      payload,
    );
  };

  const handleAssetEnvelope = async (
    fromDeviceId: string,
    envelope: AssetSyncEnvelope,
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
  ): Promise<void> => {
    if (
      (envelope.kind === 'sync.asset_blob' ||
        envelope.kind === 'sync.asset_meta') &&
      (envelope.assetKind === 'album' || envelope.assetKind === 'file')
    ) {
      const { scopeId, assetId, assetKind } = envelope;
      const consent = legacyAttachmentConsent(
        getState() as RootState,
        scopeId,
        assetId,
        assetKind,
      );
      if (consent === 'block') return;
      if (consent !== 'allow') {
        // Keep only the reference while waiting for history or consent.
        // An unaccepted stream gets no ACK and can be requested again.
        rememberMissing(
          assetKind,
          scopeId,
          assetId,
          envelope.kind === 'sync.asset_blob'
            ? { fromDeviceId, envelope }
            : undefined,
        );
        return;
      }
      if (ctx.ports.attachmentInbox?.isDownloading?.(scopeId, assetId)) return;
    }
    if (
      'assetKind' in envelope &&
      envelope.assetKind === 'gif' &&
      (!isGifPeer(ctx, fromDeviceId, envelope.scopeId) ||
        !isSavedGif(ctx, envelope.assetId))
    )
      return;
    switch (envelope.kind) {
      case 'sync.asset_blob': {
        void downloadAndSaveSyncBlob(
          fromDeviceId,
          envelope,
          dispatch,
          getState,
        );
        return;
      }
      case 'sync.asset_status':
        availability.receive(
          fromDeviceId,
          envelope.requestId,
          envelope.available,
        );
        return;
      case 'sync.asset_check': {
        const identity = ctx.ports.getIdentity();
        if (
          !identity ||
          checking.has(fromDeviceId) ||
          !getOnlineSiblingDevices(getState() as RootState).some(
            peer => peer.deviceId === fromDeviceId,
          )
        )
          return;
        checking.add(fromDeviceId);
        try {
          const available = await hasLocalAsset(
            identity,
            envelope.assetKind,
            envelope.scopeId,
            envelope.assetId,
          );
          if (ctx.ports.getIdentity() === identity)
            await sendEncryptedEnvelope(ctx, fromDeviceId, {
              kind: 'sync.asset_status',
              requestId: envelope.requestId,
              available,
            });
        } finally {
          checking.delete(fromDeviceId);
        }
        return;
      }
      case 'sync.asset_request': {
        void serveAssetRequest(fromDeviceId, envelope);
        return;
      }
      case 'sync.asset_meta': {
        if (
          incomingTransfers.has(envelope.transferId) ||
          incomingTransfers.size >= MAX_INCOMING_ASSET_TRANSFERS
        ) {
          return;
        }
        const transfer: IncomingChunkTransfer = {
          transferId: envelope.transferId,
          fromDeviceId,
          assetKind: envelope.assetKind,
          scopeId: envelope.scopeId,
          assetId: envelope.assetId,
          totalBytes: envelope.totalBytes,
          totalChunks: envelope.totalChunks,
          sha256: envelope.sha256,
          mimeType: envelope.mimeType,
          fileName: envelope.fileName,
          chunks: new Array<Uint8Array | undefined>(envelope.totalChunks),
          receivedCount: 0,
          lastProgress: performance.now(),
        };
        incomingTransfers.set(envelope.transferId, transfer);
        touchIncomingTransfer(transfer);
        return;
      }
      case 'sync.asset_chunk': {
        const transfer = incomingTransfers.get(envelope.transferId);
        if (!transfer || transfer.fromDeviceId !== fromDeviceId) return;
        if (envelope.index >= transfer.totalChunks) {
          removeIncomingTransfer(transfer.transferId);
          return;
        }
        const expectedLen =
          envelope.index < transfer.totalChunks - 1
            ? SYNC_ASSET_CHUNK_BYTES
            : transfer.totalBytes - envelope.index * SYNC_ASSET_CHUNK_BYTES;
        const chunkBytes = fromBase64Url(envelope.data);
        if (chunkBytes.byteLength !== expectedLen) {
          removeIncomingTransfer(transfer.transferId);
          return;
        }
        if (transfer.chunks[envelope.index] === undefined) {
          transfer.chunks[envelope.index] = chunkBytes;
          transfer.receivedCount += 1;
          transfer.lastProgress = performance.now();
          touchIncomingTransfer(transfer);
          const key = makeAssetKey(
            transfer.assetKind,
            transfer.scopeId,
            transfer.assetId,
          );
          requestWaiters.get(key)?.forEach(waiter => waiter.progress());
        }

        await reserveFrame();
        if (incomingTransfers.get(transfer.transferId) !== transfer) return;
        await sendEncryptedEnvelope(ctx, fromDeviceId, {
          kind: 'sync.asset_ack',
          transferId: transfer.transferId,
          ackedIndex: envelope.index,
        });

        if (transfer.receivedCount === transfer.totalChunks) {
          removeIncomingTransfer(transfer.transferId);
          const assembled = new Uint8Array(transfer.totalBytes);
          let offset = 0;
          for (const part of transfer.chunks) {
            if (!part) return;
            assembled.set(part, offset);
            offset += part.byteLength;
          }
          const actualDigest = fromBase64Url(
            await computeSha256Base64Url(assembled),
          );
          const expectedDigest = fromBase64Url(transfer.sha256);
          if (!constantTimeBytesEqual(actualDigest, expectedDigest)) {
            return;
          }
          const identity = ctx.ports.getIdentity();
          if (!identity) return;
          await persistSyncedAssetAndNotify({
            identity,
            fromDeviceId,
            state: getState() as RootState,
            dispatch,
            assetKind: transfer.assetKind,
            scopeId: transfer.scopeId,
            assetId: transfer.assetId,
            plaintext: assembled,
            mimeType: transfer.mimeType,
            fileName: transfer.fileName,
          });
        }
        return;
      }
      case 'sync.asset_ack': {
        const outgoing = outgoingTransfers.get(envelope.transferId);
        if (!outgoing || outgoing.peerDeviceId !== fromDeviceId) return;
        if (envelope.ackedIndex > outgoing.highestAcked) {
          outgoing.highestAcked = envelope.ackedIndex;
        }
        outgoing.wake?.();
        return;
      }
    }
  };

  const onPeerDisconnected = (peerDeviceId: string): void => {
    availability.cancel(peerDeviceId);
    for (const transfer of [...outgoingTransfers.values()]) {
      if (transfer.peerDeviceId === peerDeviceId) {
        transfer.aborted = true;
        transfer.wake?.();
        outgoingTransfers.delete(transfer.transferId);
      }
    }
    for (const transfer of [...incomingTransfers.values()]) {
      if (transfer.fromDeviceId === peerDeviceId) {
        removeIncomingTransfer(transfer.transferId);
      }
    }
  };

  const reset = (preserveAnnounced: boolean): void => {
    availability.cancel();
    albumCopies.reset(preserveAnnounced);
    for (const transfer of [...outgoingTransfers.values()]) {
      transfer.aborted = true;
      transfer.wake?.();
    }
    outgoingTransfers.clear();
    for (const transferId of [...incomingTransfers.keys()]) {
      removeIncomingTransfer(transferId);
    }
    for (const key of [...requestWaiters.keys()]) {
      resolveRequestWaiters(key, false);
    }
    inFlightRequests.clear();
    inFlightDownloads.clear();
    backgroundQueue.length = 0;
    queuedBackgroundKeys.clear();
    if (!preserveAnnounced) {
      missingAttachments.clear();
      requestedOffline.clear();
      announcedAssets.clear();
      inFlightAnnounces.clear();
      cachedSyncBlobs.clear();
    }
  };

  return {
    announceLocalAsset,
    queueOfflineGif: (scopeId, digest) =>
      announceLocalAsset('gif', scopeId, digest),
    resumeAlbumCopies: albumCopies.resume,
    retryMissingAlbums,
    albumStored,
    checkAsset: availability.checkAsset,
    requestAsset,
    isAssetSyncInFlight,
    scheduleGifSync,
    scheduleMissingMediaCheck,
    handleAssetEnvelope,
    onPeerDisconnected,
    reset,
  };
};

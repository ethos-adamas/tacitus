import { isAnyOf } from '@reduxjs/toolkit';
import { gifEntries, type GifLibrary } from '../../../domain/gif';
import { MAX_SYNC_BLOB_PLAINTEXT_BYTES } from '../../../infrastructure/media/syncBlobClient';
import {
  loadGifLibrary,
  markGifChoicesPublished,
  mergeSavedGifs,
  pendingGifChoices,
} from '../../../infrastructure/persistence/gifLibrary';
import { statoDispositiviAggiornato } from '../../store/dispositiviSlice';
import { gifChoiceSaved, gifLibraryLoaded } from '../../store/gifSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import type { DeviceSyncEnvelope } from './envelopeCodec';
import {
  getAllSiblingDevices,
  sendEncryptedOrAccountEnvelope,
  type DispositiviSyncContext,
} from './shared';

export const isGifPeer = (
  ctx: DispositiviSyncContext,
  deviceId: string,
  owner: string,
) => {
  const state = ctx.getLatestState();
  return (
    !ctx.directoryInvalidated &&
    state?.identitaLocale.stato === 'pronta' &&
    state.identitaLocale.identita.tacitusId === owner &&
    ctx.ports.getIdentity()?.tacitusId === owner &&
    getAllSiblingDevices(state).some(peer => peer.deviceId === deviceId)
  );
};

export const isSavedGif = (ctx: DispositiviSyncContext, digest: string) => {
  const state = ctx.getLatestState();
  return (
    !!state &&
    gifEntries(state.gif.library).some(entry => entry.digest === digest)
  );
};

const publish = async (
  ctx: DispositiviSyncContext,
  deviceId: string,
  library: GifLibrary,
  request: boolean,
) => {
  const state = ctx.getLatestState();
  if (!state || (!request && !Object.keys(library.seen).length)) return false;
  return sendEncryptedOrAccountEnvelope(ctx, state, deviceId, {
    kind: 'sync.gif_library',
    request,
    library,
  });
};

const showAndFetchMissing = (
  ctx: DispositiviSyncContext,
  owner: string,
  view: Awaited<ReturnType<typeof loadGifLibrary>>,
) => {
  ctx.getLatestDispatch()?.(gifLibraryLoaded(view));
  const available = new Set(view.available);
  for (const { digest } of gifEntries(view.library))
    if (digest && !available.has(digest))
      ctx.media?.scheduleGifSync(owner, digest);
};

// A manual sync can start at just one end. Only a handshake snapshot asks
// for a reciprocal snapshot. Replies and edits never initiate another round.
export const sendGifLibrary = async (
  ctx: DispositiviSyncContext,
  deviceId: string,
) => {
  const identity = ctx.ports.getIdentity();
  if (!identity || !isGifPeer(ctx, deviceId, identity.tacitusId)) return;
  const previous = ctx.getLatestState()?.gif;
  const view = await loadGifLibrary(identity).catch(() => undefined);
  if (!view || !isGifPeer(ctx, deviceId, identity.tacitusId)) return;
  const current = ctx.getLatestState()?.gif;
  if (!current) return;
  if (current === previous) showAndFetchMissing(ctx, identity.tacitusId, view);
  await publish(
    ctx,
    deviceId,
    current === previous ? view.library : current.library,
    true,
  );
};

export const receiveGifLibrary = async (
  ctx: DispositiviSyncContext,
  deviceId: string,
  {
    library,
    request,
  }: Extract<DeviceSyncEnvelope, { kind: 'sync.gif_library' }>,
) => {
  const identity = ctx.ports.getIdentity();
  if (!identity) return;
  const active = () =>
    ctx.ports.getIdentity() === identity &&
    isGifPeer(ctx, deviceId, identity.tacitusId);
  if (!active()) return;
  const view = await mergeSavedGifs(identity, library, active).catch(
    () => undefined,
  );
  if (!view || !active()) return;
  showAndFetchMissing(ctx, identity.tacitusId, view);
  if (request && JSON.stringify(view.library) !== JSON.stringify(library))
    await publish(ctx, deviceId, view.library, false);
};

// A device may have been offline when a local choice was committed. Drain
// only changes left in the encrypted index. Larger imports use live chunks.
const drainPending = async (ctx: DispositiviSyncContext) => {
  const identity = ctx.ports.getIdentity();
  const active = () =>
    !ctx.directoryInvalidated &&
    ctx.ports.getIdentity() === identity &&
    ctx.getLatestState()?.connessioneRelay === 'online' &&
    ctx.getLatestState()?.identitaLocale.stato === 'pronta';
  if (!identity || !active()) return;
  const previous = ctx.getLatestState()?.gif;
  const view = await pendingGifChoices(identity);
  const state = ctx.getLatestState();
  if (!state || !view || !active() || !state.dispositivi.dispositivi.length)
    return;
  const { library, available, pending } = view;
  const peers = getAllSiblingDevices(state).filter(peer => !peer.online);
  if (peers.length) {
    if (previous === state.gif)
      ctx.getLatestDispatch()?.(gifLibraryLoaded({ library, available }));
    for (const peer of peers) {
      if (!active() || !isGifPeer(ctx, peer.deviceId, identity.tacitusId))
        return;
      if (!(await publish(ctx, peer.deviceId, library, false))) return;
    }
    const entries = gifEntries(library);
    for (const digest of pending) {
      const entry = entries.find(item => item.digest === digest);
      if (!entry || entry.item.size > MAX_SYNC_BLOB_PLAINTEXT_BYTES) continue;
      if (
        !active() ||
        !(await ctx.media?.queueOfflineGif(identity.tacitusId, digest))
      )
        return;
    }
  }
  if (active()) await markGifChoicesPublished(identity, library, active);
};

export const registerGifSync = (
  ctx: DispositiviSyncContext,
  startListening: StartListening,
) => {
  startListening({
    matcher: isAnyOf(gifChoiceSaved, statoDispositiviAggiornato),
    effect: async (action, { getState, dispatch }) => {
      ctx.setStoreAccessors(getState, dispatch);
      const state = getState();
      if (
        state.identitaLocale.stato !== 'pronta' ||
        state.connessioneRelay !== 'online'
      )
        return;
      const owner = state.identitaLocale.identita.tacitusId;
      if (gifChoiceSaved.match(action)) {
        for (const peer of getAllSiblingDevices(state)) {
          if (peer.online && isGifPeer(ctx, peer.deviceId, owner))
            await publish(ctx, peer.deviceId, action.payload.library, false);
        }
      }
      await ctx
        .enqueuePeerTask('gif-outbox', () => drainPending(ctx))
        .catch(() => undefined);
    },
  });
};

import { isAnyOf } from '@reduxjs/toolkit';
import {
  getSiblingCallReceiver,
  isSiblingCallControlKind,
  registerSiblingCallTransport,
  type SiblingCallControlEnvelope,
  type SiblingCallWebRtcSignalKind,
} from '../../infrastructure/calls/siblingCallBridge';
import { registerAssetSyncRequester } from '../../infrastructure/media/assetSyncBridge';
import {
  decryptAccountSyncPayload,
  decryptSyncPayload,
  deletePeerSyncKey,
  detectSyncEnvelopeVersion,
  encryptSyncPayload,
  getAccountSyncKeyForIdentity,
  getActivePeerSyncDeviceIds,
  getPeerSyncKey,
  parseSyncHandshake,
} from '../../infrastructure/security/deviceSyncCrypto';
import {
  clearPendingSavedVoiceUploads,
  flushPendingSavedVoiceUploads,
} from '../media/voiceMessaging';
import {
  resolveApplicationPorts,
  type ApplicationPorts,
} from '../runtime/applicationPorts';
import {
  consensoFotoCambiato,
  preferenzeAlbumCaricate,
  ricezioneFotoCambiata,
} from '../store/albumSlice';
import {
  presenzaDispositivoAggiornata,
  statoDispositiviAggiornato,
  statoDispositiviResettato,
} from '../store/dispositiviSlice';
import {
  assetSincronizzato,
  codaDrenata,
  relayDisconnesso,
  sincronizzazioneManualeRichiesta,
  statoApplicazioneBloccato,
  syncDispositivoRicevuto,
} from '../store/eventi';
import { avvisoMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { RootState } from '../store/rootReducer';
import {
  handleDecryptedEnvelope,
  handleLocalSyncableEvent,
  isSyncableLocalEvent,
} from './dispositiviSync/deltaApplier';
import {
  type DeviceSyncEnvelope,
  isRecord,
  MAX_ENCRYPTED_BYTES,
  parseDecryptedEnvelope,
  utf8ByteLength,
} from './dispositiviSync/envelopeCodec';
import { createMediaSyncCoordinator } from './dispositiviSync/mediaSyncCoordinator';
import { registraReplicaFoto } from './dispositiviSync/fotoProfiloSync';
import { registerGifSync } from './dispositiviSync/gifSync';
import {
  createDispositiviSyncContext,
  getAllSiblingDevices,
  getOnlineSiblingDevices,
  isPeerDeviceRevoked,
} from './dispositiviSync/shared';
import {
  initiateHandshakeWithPeer,
  processPeerHandshake,
  runPostHandshakeSync,
} from './dispositiviSync/snapshotCoordinator';

export { parseDecryptedEnvelope };

const requiresDeviceDirectory = (envelope: DeviceSyncEnvelope) =>
  envelope.kind === 'sync.gif_library' ||
  envelope.kind === 'sync.album_copy' ||
  (envelope.kind === 'sync.delta' &&
    (!!envelope.attachment ||
      envelope.entries.some(({ op }) => op.kind === 'preferenze.aggiorna'))) ||
  ('assetKind' in envelope &&
    (envelope.assetKind === 'gif' ||
      envelope.assetKind === 'album' ||
      envelope.assetKind === 'file'));

const isWebRtcSignalKind = (
  syncKind: string,
): syncKind is SiblingCallWebRtcSignalKind =>
  syncKind === 'webrtc.offer' ||
  syncKind === 'webrtc.answer' ||
  syncKind === 'webrtc.ice';

export const registerDispositiviSyncListeners = (
  startListening: StartListening,
  ports?: Partial<ApplicationPorts>,
): void => {
  const ctx = createDispositiviSyncContext(
    resolveApplicationPorts(ports),
    ports !== undefined,
  );
  const mediaCoordinator = createMediaSyncCoordinator(ctx);
  ctx.media = mediaCoordinator;
  registerAssetSyncRequester(mediaCoordinator);
  registraReplicaFoto(ctx, startListening);
  registerGifSync(ctx, startListening);
  startListening({
    actionCreator: assetSincronizzato,
    effect: ({ payload }) => {
      if (payload.assetKind === 'album' || payload.assetKind === 'file')
        mediaCoordinator.albumStored(
          payload.scopeId,
          payload.assetId,
          payload.assetKind,
        );
    },
  });
  startListening({
    matcher: isAnyOf(
      consensoFotoCambiato,
      preferenzeAlbumCaricate,
      ricezioneFotoCambiata,
    ),
    effect: () => {
      queueMicrotask(() => mediaCoordinator.retryMissingAlbums());
    },
  });

  const sendSiblingCallControl = async (
    envelope: SiblingCallControlEnvelope,
    toDeviceId?: string,
  ): Promise<void> => {
    const latestState = ctx.getLatestState();
    const localDeviceId =
      latestState?.dispositivi?.deviceIdLocale ||
      ctx.ports.getIdentity()?.deviceId;
    const targets = new Set<string>();
    if (toDeviceId) {
      targets.add(toDeviceId);
    } else {
      if (latestState) {
        for (const peer of getOnlineSiblingDevices(latestState)) {
          targets.add(peer.deviceId);
        }
      }
      for (const peerId of getActivePeerSyncDeviceIds()) {
        if (peerId === localDeviceId) continue;
        if (latestState && isPeerDeviceRevoked(latestState, peerId)) continue;
        targets.add(peerId);
      }
    }
    for (const targetId of targets) {
      if (targetId === localDeviceId) continue;
      if (latestState && isPeerDeviceRevoked(latestState, targetId)) continue;
      const peerKey = getPeerSyncKey(targetId);
      if (!peerKey) continue;
      try {
        const encrypted = await encryptSyncPayload(peerKey, envelope);
        if (utf8ByteLength(encrypted) > MAX_ENCRYPTED_BYTES) continue;
        ctx.ports
          .getRelay()
          .inviaSyncDispositivo?.('delta', encrypted, targetId);
      } catch {
        // Best-effort real-time sibling call control delivery.
      }
    }
  };

  const sendSiblingCallWebRtcSignal = async (
    toDeviceId: string,
    signalKind: SiblingCallWebRtcSignalKind,
    payload: unknown,
  ): Promise<void> => {
    const latestState = ctx.getLatestState();
    if (latestState && isPeerDeviceRevoked(latestState, toDeviceId)) return;
    const peerKey = getPeerSyncKey(toDeviceId);
    if (!peerKey) return;
    try {
      const encrypted = await encryptSyncPayload(peerKey, payload);
      if (utf8ByteLength(encrypted) > MAX_ENCRYPTED_BYTES) return;
      ctx.ports
        .getRelay()
        .inviaSyncDispositivo?.(signalKind, encrypted, toDeviceId);
    } catch {
      // Best-effort real-time sibling WebRTC signaling.
    }
  };

  registerSiblingCallTransport({
    sendControl: sendSiblingCallControl,
    sendWebRtcSignal: sendSiblingCallWebRtcSignal,
  });

  startListening({
    actionCreator: relayDisconnesso,
    effect: () => {
      ctx.resetSyncSessionState(true);
    },
  });

  startListening({
    matcher: isAnyOf(statoApplicazioneBloccato, statoDispositiviResettato),
    effect: () => {
      ctx.resetSyncSessionState(false);
      clearPendingSavedVoiceUploads();
    },
  });

  startListening({
    actionCreator: codaDrenata,
    effect: (_action, { dispatch, getState }) => {
      ctx.setStoreAccessors(getState, dispatch);
      const state = getState() as RootState;
      if (state.identitaLocale.stato !== 'pronta') return;
      try {
        ctx.ports.getRelay().elencaDispositivi?.();
      } catch {
        // Best-effort device directory refresh.
      }
      const identity = ctx.ports.getIdentity();
      if (identity) {
        void flushPendingSavedVoiceUploads(identity);
      }
    },
  });

  startListening({
    actionCreator: sincronizzazioneManualeRichiesta,
    effect: async (_action, { dispatch, getState }) => {
      ctx.setStoreAccessors(getState, dispatch);
      const state = getState() as RootState;
      if (state.connessioneRelay !== 'online') return;
      try {
        ctx.ports.getRelay().elencaDispositivi?.();
      } catch {
        return;
      }
      const siblings = getOnlineSiblingDevices(state);
      mediaCoordinator.retryMissingAlbums(true);
      for (const peer of siblings) {
        if (getPeerSyncKey(peer.deviceId)) {
          await runPostHandshakeSync(ctx, getState, peer.deviceId);
        } else {
          await initiateHandshakeWithPeer(ctx, state, peer.deviceId, true);
        }
      }
      dispatch(
        avvisoMostrato(
          siblings.length > 0
            ? 'Sincronizzazione avviata con gli altri dispositivi online.'
            : 'Nessun altro dispositivo online al momento.',
        ),
      );
    },
  });

  startListening({
    matcher: isAnyOf(statoDispositiviAggiornato, presenzaDispositivoAggiornata),
    effect: async (action, { dispatch, getState }) => {
      ctx.setStoreAccessors(getState, dispatch);
      const state = getState() as RootState;
      if (presenzaDispositivoAggiornata.match(action)) {
        const peerDeviceId = action.payload.deviceId;
        if (peerDeviceId === state.dispositivi.deviceIdLocale) {
          return;
        }
        await ctx.enqueuePeerTask(peerDeviceId, async () => {
          const latest = getState() as RootState;
          if (action.payload.online) {
            const known = latest.dispositivi.dispositivi.some(
              d => d.deviceId === peerDeviceId,
            );
            if (!known) {
              try {
                ctx.ports.getRelay().elencaDispositivi?.();
              } catch {
                // Ignore.
              }
            }
            deletePeerSyncKey(peerDeviceId);
            mediaCoordinator.onPeerDisconnected(peerDeviceId);
            ctx.handshakeSentToPeer.delete(peerDeviceId);
            ctx.snapshotRequestedFromPeer.delete(peerDeviceId);
            await initiateHandshakeWithPeer(ctx, latest, peerDeviceId, true);
          } else {
            deletePeerSyncKey(peerDeviceId);
            mediaCoordinator.onPeerDisconnected(peerDeviceId);
            ctx.handshakeSentToPeer.delete(peerDeviceId);
            ctx.migrationSendingToPeer.delete(peerDeviceId);
            ctx.snapshotRequestedFromPeer.delete(peerDeviceId);
          }
        });
        return;
      }

      ctx.directoryInvalidated = false;
      mediaCoordinator.resumeAlbumCopies();
      mediaCoordinator.retryMissingAlbums();
      for (const device of state.dispositivi.dispositivi) {
        if (device.deviceId === state.dispositivi.deviceIdLocale) continue;
        if (!device.online) {
          await ctx.enqueuePeerTask(device.deviceId, async () => {
            deletePeerSyncKey(device.deviceId);
            mediaCoordinator.onPeerDisconnected(device.deviceId);
            ctx.handshakeSentToPeer.delete(device.deviceId);
            ctx.migrationSendingToPeer.delete(device.deviceId);
            ctx.snapshotRequestedFromPeer.delete(device.deviceId);
          });
        }
      }

      const syncedInPending = new Set<string>();
      for (const [fromId, pending] of [...ctx.pendingHandshakes.entries()]) {
        const completed = await ctx
          .enqueuePeerTask(fromId, async () => {
            const ok = await processPeerHandshake(
              ctx,
              getState,
              fromId,
              pending,
            );
            if (ok) syncedInPending.add(fromId);
          })
          .then(
            () => syncedInPending.has(fromId),
            () => false,
          );
        if (completed) syncedInPending.add(fromId);
      }

      const latestState = getState() as RootState;
      for (const peer of getOnlineSiblingDevices(latestState)) {
        if (syncedInPending.has(peer.deviceId)) continue;
        await ctx.enqueuePeerTask(peer.deviceId, async () => {
          const current = getState() as RootState;
          if (getPeerSyncKey(peer.deviceId)) {
            await runPostHandshakeSync(ctx, getState, peer.deviceId);
          } else {
            await initiateHandshakeWithPeer(ctx, current, peer.deviceId, false);
          }
        });
      }

      const identity = ctx.ports.getIdentity();
      if (
        identity &&
        latestState.connessioneRelay === 'online' &&
        latestState.dispositivi.dispositivi.length > 1
      ) {
        void flushPendingSavedVoiceUploads(identity);
      }
    },
  });

  startListening({
    matcher: isSyncableLocalEvent,
    effect: async (action, { dispatch, getOriginalState, getState }) => {
      await handleLocalSyncableEvent(
        ctx,
        action,
        dispatch,
        getOriginalState,
        getState,
      );
    },
  });

  startListening({
    actionCreator: syncDispositivoRicevuto,
    effect: ({ payload }, { dispatch, getState, condition }) => {
      ctx.setStoreAccessors(getState, dispatch);
      return ctx.enqueuePeerTask(payload.fromDeviceId, async () => {
        const state = getState() as RootState;
        if (isPeerDeviceRevoked(state, payload.fromDeviceId)) return;

        if (payload.syncKind === 'handshake') {
          const handshake = parseSyncHandshake(payload.body);
          if (!handshake) return;
          await processPeerHandshake(
            ctx,
            getState,
            payload.fromDeviceId,
            handshake,
          );
          return;
        }

        if (isWebRtcSignalKind(payload.syncKind)) {
          const peerKey = getPeerSyncKey(payload.fromDeviceId);
          if (!peerKey) {
            await initiateHandshakeWithPeer(
              ctx,
              state,
              payload.fromDeviceId,
              true,
            );
            return;
          }
          let decryptedSignal: unknown;
          try {
            decryptedSignal = await decryptSyncPayload(peerKey, payload.body);
          } catch {
            return;
          }
          await getSiblingCallReceiver()?.onWebRtcSignal(
            payload.fromDeviceId,
            payload.syncKind,
            decryptedSignal,
          );
          return;
        }

        if (payload.syncKind !== 'delta') return;

        const version = detectSyncEnvelopeVersion(payload.body);
        let decrypted: unknown;
        let decryptedViaAccountKey = false;

        if (version === 'acct1') {
          if (state.identitaLocale.stato !== 'pronta') return;
          const localIdentity = ctx.ports.getIdentity();
          const localDeviceId =
            state.dispositivi.deviceIdLocale || localIdentity?.deviceId;
          if (!localIdentity || !localDeviceId) return;
          try {
            const accountKey =
              await getAccountSyncKeyForIdentity(localIdentity);
            if (!accountKey) return;
            decrypted = await decryptAccountSyncPayload(
              accountKey,
              payload.body,
              {
                tacitusId: localIdentity.tacitusId,
                fromDeviceId: payload.fromDeviceId,
                toDeviceId: localDeviceId,
              },
            );
            decryptedViaAccountKey = true;
          } catch {
            return;
          }
        } else {
          const peerKey = getPeerSyncKey(payload.fromDeviceId);
          if (!peerKey) {
            await initiateHandshakeWithPeer(
              ctx,
              state,
              payload.fromDeviceId,
              true,
            );
            return;
          }
          try {
            decrypted = await decryptSyncPayload(peerKey, payload.body);
          } catch {
            return;
          }
        }

        if (
          !decryptedViaAccountKey &&
          isRecord(decrypted) &&
          isSiblingCallControlKind(decrypted.kind)
        ) {
          await getSiblingCallReceiver()?.onControlEnvelope(
            payload.fromDeviceId,
            decrypted as SiblingCallControlEnvelope,
          );
          return;
        }

        const envelope = parseDecryptedEnvelope(decrypted);
        if (!envelope) return;
        // The relay can drain queued account envelopes before the first
        // directory arrives. Check membership only once that list is known.
        if (decryptedViaAccountKey && requiresDeviceDirectory(envelope)) {
          if (
            ctx.directoryInvalidated ||
            !getState().dispositivi.dispositivi.length
          )
            await condition(
              isAnyOf(
                statoDispositiviAggiornato,
                statoDispositiviResettato,
                relayDisconnesso,
                statoApplicazioneBloccato,
              ),
              15_000,
            );
          const current = getState();
          if (
            ctx.directoryInvalidated ||
            current.connessioneRelay !== 'online' ||
            current.identitaLocale.stato !== 'pronta' ||
            !getAllSiblingDevices(current).some(
              peer => peer.deviceId === payload.fromDeviceId,
            )
          )
            return;
        }

        await handleDecryptedEnvelope(
          ctx,
          payload.fromDeviceId,
          envelope,
          dispatch,
          getState,
        );
      });
    },
  });
};

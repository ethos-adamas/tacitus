import { isAnyOf } from '@reduxjs/toolkit';
import {
  decryptSyncPayload,
  deletePeerSyncKey,
  getPeerSyncKey,
  parseSyncHandshake,
} from '../../infrastructure/security/deviceSyncCrypto';
import {
  resolveApplicationPorts,
  type ApplicationPorts,
} from '../runtime/applicationPorts';
import {
  presenzaDispositivoAggiornata,
  statoDispositiviAggiornato,
  statoDispositiviResettato,
} from '../store/dispositiviSlice';
import {
  codaDrenata,
  relayDisconnesso,
  sincronizzazioneManualeRichiesta,
  statoApplicazioneBloccato,
  syncDispositivoRicevuto,
} from '../store/eventi';
import { avvisoMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { RootState } from '../store/store';
import {
  handleDecryptedEnvelope,
  handleLocalSyncableEvent,
  isSyncableLocalEvent,
} from './dispositiviSync/deltaApplier';
import { parseDecryptedEnvelope } from './dispositiviSync/envelopeCodec';
import {
  createDispositiviSyncContext,
  getOnlineSiblingDevices,
} from './dispositiviSync/shared';
import {
  initiateHandshakeWithPeer,
  processPeerHandshake,
  runPostHandshakeSync,
} from './dispositiviSync/snapshotCoordinator';

export { parseDecryptedEnvelope };

export const registerDispositiviSyncListeners = (
  startListening: StartListening,
  ports?: Partial<ApplicationPorts>,
): void => {
  const ctx = createDispositiviSyncContext(
    resolveApplicationPorts(ports),
    ports !== undefined,
  );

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
    },
  });

  startListening({
    actionCreator: codaDrenata,
    effect: (_action, { getState }) => {
      const state = getState() as RootState;
      if (state.identitaLocale.stato !== 'pronta') return;
      try {
        ctx.ports.getRelay().elencaDispositivi?.();
      } catch {
        // Best-effort device directory refresh.
      }
    },
  });

  startListening({
    actionCreator: sincronizzazioneManualeRichiesta,
    effect: async (_action, { dispatch, getState }) => {
      const state = getState() as RootState;
      if (state.connessioneRelay !== 'online') return;
      try {
        ctx.ports.getRelay().elencaDispositivi?.();
      } catch {
        return;
      }
      const siblings = getOnlineSiblingDevices(state);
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
    effect: async (action, { getState }) => {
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
            ctx.handshakeSentToPeer.delete(peerDeviceId);
            ctx.snapshotRequestedFromPeer.delete(peerDeviceId);
            await initiateHandshakeWithPeer(ctx, latest, peerDeviceId, true);
          } else {
            deletePeerSyncKey(peerDeviceId);
            ctx.handshakeSentToPeer.delete(peerDeviceId);
            ctx.migrationSendingToPeer.delete(peerDeviceId);
            ctx.snapshotRequestedFromPeer.delete(peerDeviceId);
          }
        });
        return;
      }

      for (const device of state.dispositivi.dispositivi) {
        if (device.deviceId === state.dispositivi.deviceIdLocale) continue;
        if (!device.online) {
          await ctx.enqueuePeerTask(device.deviceId, async () => {
            deletePeerSyncKey(device.deviceId);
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
    effect: ({ payload }, { dispatch, getState }) => {
      void ctx.enqueuePeerTask(payload.fromDeviceId, async () => {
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
        if (payload.syncKind !== 'delta') return;

        const peerKey = getPeerSyncKey(payload.fromDeviceId);
        if (!peerKey) {
          const state = getState() as RootState;
          await initiateHandshakeWithPeer(
            ctx,
            state,
            payload.fromDeviceId,
            true,
          );
          return;
        }

        let decrypted: unknown;
        try {
          decrypted = await decryptSyncPayload(peerKey, payload.body);
        } catch {
          return;
        }
        const envelope = parseDecryptedEnvelope(decrypted);
        if (!envelope) return;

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

import type { MotivoFineChiamata } from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { collectCallDiagnostics } from './callDiagnostics';
import {
  clearIncomingTimeout,
  createCallRuntimeContext,
  enqueueMediaToggleOp,
  type CallCoordinator,
  type CallCoordinatorDeps,
} from './callPorts';
import {
  isMobileCallDevice,
  observeRemoteScreen,
  syncVideoCapture,
} from './callVideoProfile';
import { createDirectCallFlow } from './directCallFlow';
import { createDirectCallMediaNegotiation } from './directCallMediaNegotiation';
import { createGroupCallMesh } from './groupCallMesh';
import { createGroupCallSignaling } from './groupCallSignaling';
import { createGroupPeerConnector } from './groupPeerConnector';
import { createLocalMediaStreams } from './localMediaStreams';
import {
  cleanupActiveCallResources,
  sendGroupSignalEncrypted,
  syncAdaptiveCameraBitrateAllPeers,
  type PeerTransportCallbacks,
} from './peerMediaTransport';
import { createSFrameKeyCoordinator } from './sframeKeyCoordinator';
import {
  getSiblingCallReceiver,
  registerSiblingCallReceiver,
} from './siblingCallBridge';
import { createSiblingCallHandoff } from './siblingCallHandoff';
import { createSiblingWebRtcChannel } from './siblingWebRtcChannel';

export type {
  AcceptedCallFrameInput,
  CallCoordinator,
  CallCoordinatorDeps,
  CallCryptoPort,
  CallEndedFrameInput,
  CallIceFrameInput,
  CallMediaStateFrameInput,
  CallStatePatch,
  CallStateSink,
  CallStateSnapshot,
  GroupCallParticipantJoinedFrameInput,
  GroupCallParticipantLeftFrameInput,
  GroupCallSignalFrameInput,
  GroupCallStateFrameInput,
  IncomingCallFrameInput,
  KeyEpochPatch,
  LocalMediaPatch,
  ParticipantPatch,
  SiblingDeviceCallPatch,
} from './callPorts';

export const createCallCoordinator = (
  deps: CallCoordinatorDeps,
): CallCoordinator => {
  const ctx = createCallRuntimeContext({
    ...deps,
    stateSink: observeRemoteScreen(deps.stateSink, () => {
      if (!isMobileCallDevice()) return;
      void enqueueMediaToggleOp(ctx, async generation => {
        await syncVideoCapture(ctx);
        if (generation === ctx.callGeneration) {
          await syncAdaptiveCameraBitrateAllPeers(ctx);
        }
      });
    }),
  });

  const sframeKeys = createSFrameKeyCoordinator(
    ctx,
    (groupId, peerId, peerDeviceId, signalKind, payload) =>
      sendGroupSignalEncrypted(
        ctx,
        groupId,
        peerId,
        peerDeviceId,
        signalKind,
        payload,
      ),
  );

  // Late-bound transport callbacks wired once all peer-level modules are instantiated.
  const transportCallbacks: PeerTransportCallbacks = {
    broadcastSiblingCallState: () => {
      siblingHandoff.broadcastSiblingCallState();
    },
    send1to1RenegotiationOffer: (peer, options) =>
      directMedia.send1to1RenegotiationOfferInternal(peer, options),
    sendSiblingWebRtcOffer: (peer, options) =>
      siblingWebRtc.sendSiblingWebRtcOfferInternal(peer, options),
    initiateGroupOfferToPeer: (groupId, peer, options) =>
      groupPeerConnector.initiateGroupOfferToPeerInternal(
        groupId,
        peer,
        options,
      ),
    on1to1PeerDisconnected: callId => {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (
        !active ||
        active.scopeKind !== 'contatto' ||
        active.callId !== callId
      ) {
        return;
      }
      terminaChiamata('hangup');
      ctx.stateSink.setError('Chiamata terminata: connessione persa.');
    },
  };

  const siblingWebRtc = createSiblingWebRtcChannel(ctx, transportCallbacks);
  const groupPeerConnector = createGroupPeerConnector(ctx, transportCallbacks);

  const directMedia = createDirectCallMediaNegotiation(
    ctx,
    transportCallbacks,
    {
      broadcastSiblingCallState: () => {
        siblingHandoff.broadcastSiblingCallState();
      },
      sendSiblingMediaState: (targetDeviceId, active) => {
        siblingHandoff.sendSiblingMediaState(targetDeviceId, active);
      },
    },
  );

  const localMedia = createLocalMediaStreams(ctx, {
    send1to1RenegotiationOffer: peer =>
      directMedia.send1to1RenegotiationOfferInternal(peer),
    broadcast1to1MediaState: excludePeerKeys =>
      directMedia.broadcast1to1MediaState(excludePeerKeys),
    sendSiblingWebRtcOffer: peer =>
      siblingWebRtc.sendSiblingWebRtcOfferInternal(peer),
    broadcastSiblingCallState: () => {
      siblingHandoff.broadcastSiblingCallState();
    },
    sendSiblingCameraClaim: (source, claimedAt) => {
      siblingHandoff.sendSiblingCameraClaim(source, claimedAt);
    },
    initiateGroupOfferToPeer: (groupId, peer) =>
      groupPeerConnector.initiateGroupOfferToPeerInternal(groupId, peer),
    broadcastGroupMediaState: groupId =>
      groupMesh.broadcastGroupMediaState(groupId),
  });

  const groupMesh = createGroupCallMesh(ctx, groupPeerConnector, sframeKeys, {
    broadcastSiblingCallState: () => {
      siblingHandoff.broadcastSiblingCallState();
    },
    sendSiblingCameraClaim: (source, claimedAt) => {
      siblingHandoff.sendSiblingCameraClaim(source, claimedAt);
    },
    getOwnSiblingDevicesInGroupCall: groupId =>
      siblingHandoff.getOwnSiblingDevicesInGroupCall(groupId),
    sendTransferRequestToGroupSiblings: (groupId, siblingDeviceIds) =>
      siblingHandoff.sendTransferRequestToGroupSiblings(
        groupId,
        siblingDeviceIds,
      ),
    waitForGroupSlotToFree: (groupId, timeoutMs) =>
      siblingHandoff.waitForGroupSlotToFree(groupId, timeoutMs),
  });

  const groupSignaling = createGroupCallSignaling(
    ctx,
    transportCallbacks,
    groupPeerConnector,
    sframeKeys,
    {
      disableLocalCameraOnAllPeers: () =>
        localMedia.disableLocalCameraOnAllPeers(),
      disableLocalScreenShareOnAllPeers: () =>
        localMedia.disableLocalScreenShareOnAllPeers(),
    },
  );

  const siblingHandoff = createSiblingCallHandoff(
    ctx,
    transportCallbacks,
    siblingWebRtc,
    {
      entraChiamataGruppo: (groupId, options) =>
        groupMesh.entraChiamataGruppo(groupId, options),
      sendDeviceLeaveToRemotePeers: (activeCallId, remotePeers, reason) =>
        directMedia.sendDeviceLeaveToRemotePeers(
          activeCallId,
          remotePeers,
          reason,
        ),
      disableLocalCameraOnAllPeers: () =>
        localMedia.disableLocalCameraOnAllPeers(),
      disableLocalScreenShareOnAllPeers: () =>
        localMedia.disableLocalScreenShareOnAllPeers(),
    },
  );

  const terminaChiamata = (reason: MotivoFineChiamata = 'hangup'): void => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    const endedSummary = active
      ? {
          callId: active.callId,
          scopeKind: active.scopeKind,
          scopeId: active.scopeId,
          iniziataIl: active.iniziataIl,
        }
      : undefined;
    if (active) {
      try {
        const relay = ctx.deps.getRelay();
        if (active.scopeKind === 'contatto') {
          const remotePeers = Array.from(ctx.peers.values()).filter(
            p => !p.isOwnSibling,
          );
          if (
            reason === 'hangup' &&
            active.stato === 'attiva' &&
            siblingHandoff.hasActiveOwnSiblingIn1to1Call(active.callId)
          ) {
            const targets =
              remotePeers.length > 0
                ? remotePeers.map(p => ({
                    tacitusId: p.tacitusId,
                    ...(p.deviceId ? { deviceId: p.deviceId } : {}),
                  }))
                : [
                    {
                      tacitusId: active.scopeId as TacitusId,
                      ...(active.peerDeviceId
                        ? { deviceId: active.peerDeviceId }
                        : {}),
                    },
                  ];
            void directMedia.sendDeviceLeaveToRemotePeers(
              active.callId,
              targets,
              'leave',
            );
          } else if (remotePeers.length > 0) {
            for (const remotePeer of remotePeers) {
              relay.terminaChiamata?.({
                toId: remotePeer.tacitusId,
                ...(remotePeer.deviceId
                  ? { toDeviceId: remotePeer.deviceId }
                  : {}),
                callId: active.callId,
                reason,
              });
            }
          } else {
            relay.terminaChiamata?.({
              toId: active.scopeId as TacitusId,
              ...(active.peerDeviceId
                ? { toDeviceId: active.peerDeviceId }
                : {}),
              callId: active.callId,
              reason,
            });
          }
        } else {
          relay.esciChiamataGruppo?.(active.scopeId as GroupId);
        }
      } catch {
        // Local cleanup must always complete even when offline.
      }
    }
    if (endedSummary) {
      siblingHandoff.broadcastSiblingCallState(undefined, endedSummary);
    }
    cleanupActiveCallResources(ctx);
    ctx.stateSink.endCall(active?.callId);
  };

  const directFlow = createDirectCallFlow(
    ctx,
    transportCallbacks,
    directMedia,
    {
      terminaChiamata,
      broadcastSiblingCallState: (targetDeviceId, endedCall) => {
        siblingHandoff.broadcastSiblingCallState(targetDeviceId, endedCall);
      },
    },
  );

  if (deps.registerSiblingReceiver) {
    deps.registerSiblingReceiver(siblingHandoff.siblingReceiver);
  } else {
    registerSiblingCallReceiver(siblingHandoff.siblingReceiver);
  }

  const dispose = (): void => {
    if (deps.registerSiblingReceiver) {
      deps.registerSiblingReceiver(undefined);
    } else if (getSiblingCallReceiver() === siblingHandoff.siblingReceiver) {
      registerSiblingCallReceiver(undefined);
    }
    clearIncomingTimeout(ctx);
    ctx.earlyIncomingIce.clear();
    ctx.cachedIncomingOffers.clear();
    for (const listeners of ctx.groupRosterListeners.values()) {
      for (const listener of Array.from(listeners)) {
        listener();
      }
    }
    ctx.groupRosterListeners.clear();
    cleanupActiveCallResources(ctx);
    ctx.streamSubscribers.clear();
  };

  return {
    avviaChiamataContatto: directFlow.avviaChiamataContatto,
    gestisciChiamataRicevuta: directFlow.gestisciChiamataRicevuta,
    accettaChiamataInArrivo: directFlow.accettaChiamataInArrivo,
    rifiutaChiamataInArrivo: directFlow.rifiutaChiamataInArrivo,
    gestisciChiamataAccettata: directFlow.gestisciChiamataAccettata,
    gestisciIceRicevuto: directMedia.gestisciIceRicevuto,
    gestisciStatoMediaRicevuto: directMedia.gestisciStatoMediaRicevuto,
    gestisciChiamataTerminata: directFlow.gestisciChiamataTerminata,
    gestisciContattoOffline: directFlow.gestisciContattoOffline,
    entraChiamataGruppo: groupMesh.entraChiamataGruppo,
    uniscitiChiamataAltroDispositivo:
      siblingHandoff.uniscitiChiamataAltroDispositivo,
    gestisciStatoChiamataGruppo: groupMesh.gestisciStatoChiamataGruppo,
    gestisciPartecipanteGruppoEntrato:
      groupMesh.gestisciPartecipanteGruppoEntrato,
    gestisciPartecipanteGruppoUscito:
      groupMesh.gestisciPartecipanteGruppoUscito,
    gestisciSegnaleChiamataGruppo: groupSignaling.gestisciSegnaleChiamataGruppo,
    alternaMicrofono: localMedia.alternaMicrofono,
    alternaWebcam: localMedia.alternaWebcam,
    alternaCondivisioneSchermo: localMedia.alternaCondivisioneSchermo,
    supportsDisplayMedia: localMedia.supportsDisplayMedia,
    cambiaDispositivoAudio: localMedia.cambiaDispositivoAudio,
    cambiaDispositivoVideo: localMedia.cambiaDispositivoVideo,
    elencaDispositivi: localMedia.elencaDispositivi,
    impostaVistaEspansaMobile: expanded => {
      ctx.stateSink.setExpandedView(expanded);
    },
    notificaSessioneCrittograficaPronta:
      groupSignaling.notificaSessioneCrittograficaPronta,
    gestisciRiconnessioneGruppo: groupMesh.gestisciRiconnessioneGruppo,
    ottieniDiagnosticaChiamata: () => collectCallDiagnostics(ctx),
    terminaChiamata,
    subscribeStreams: listener => {
      ctx.streamSubscribers.add(listener);
      return () => {
        ctx.streamSubscribers.delete(listener);
      };
    },
    getStreamsVersion: () => ctx.streamsVersion,
    getLocalStream: () => ctx.localStream,
    getLocalScreenStream: () => ctx.localScreenStream,
    getRemoteStream: participantKey =>
      ctx.peers.get(participantKey)?.remoteStream,
    getRemoteScreenStream: participantKey =>
      ctx.peers.get(participantKey)?.remoteScreenStream,
    dispose,
  };
};

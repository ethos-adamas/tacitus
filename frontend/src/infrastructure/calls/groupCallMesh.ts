import {
  chiavePartecipanteChiamata,
  creaCallId,
  MAX_PARTECIPANTI_CHIAMATA_GRUPPO,
  type ModalitaAccessoChiamata,
  type ModalitaE2eeMedia,
  type PartecipanteGruppoOnlineChiamata,
} from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import { pauseAllVoicePlayers } from '../media/voicePlaybackCoordinator';
import { resumeSharedAudioContext } from './callAudioMixer';
import {
  clearAllPendingGroupState,
  clearBufferedGroupMediaKey,
  clearPendingGroupMediaKeyRetry,
  clearPendingGroupPeerEntry,
  getLocalKey,
  GROUP_TRANSFER_SLOT_WAIT_MS,
  notifyGroupRosterChanged,
  notifyStreamsChanged,
  type CallRuntimeContext,
  type GroupCallParticipantJoinedFrameInput,
  type GroupCallParticipantLeftFrameInput,
  type GroupCallStateFrameInput,
} from './callPorts';
import type { GroupPeerConnector } from './groupPeerConnector';
import {
  acquireUserMediaWithFallback,
  startLocalSpeakingDetector,
} from './localMediaStreams';
import {
  buildLocalVideoSignalFields,
  cleanupActiveCallResources,
  closePeerSession,
  createEmptyMediaStream,
  sendGroupSignalEncrypted,
  syncAdaptiveCameraBitrateAllPeers,
} from './peerMediaTransport';
import {
  computeActiveModalitaE2ee,
  initLocalSFrame,
  syncActiveModalitaE2ee,
  type SFrameKeyCoordinator,
} from './sframeKeyCoordinator';
import { mapMediaErrorMessage } from './webrtcAdapter';

export type GroupCallMeshCallbacks = {
  broadcastSiblingCallState: () => void;
  sendSiblingCameraClaim: (
    source: 'camera' | 'screen',
    claimedAt: number,
  ) => void;
  getOwnSiblingDevicesInGroupCall: (groupId: GroupId) => string[];
  sendTransferRequestToGroupSiblings: (
    groupId: GroupId,
    siblingDeviceIds: readonly string[],
  ) => Promise<void>;
  waitForGroupSlotToFree: (
    groupId: GroupId,
    timeoutMs?: number,
  ) => Promise<void>;
};

export type GroupCallMesh = {
  entraChiamataGruppo: (
    groupId: GroupId,
    options: {
      video: boolean;
      initialAudioMuted?: boolean;
      mode?: ModalitaAccessoChiamata;
    },
  ) => Promise<boolean>;
  gestisciStatoChiamataGruppo: (
    frame: GroupCallStateFrameInput,
  ) => Promise<void>;
  gestisciPartecipanteGruppoEntrato: (
    frame: GroupCallParticipantJoinedFrameInput,
  ) => Promise<void>;
  gestisciPartecipanteGruppoUscito: (
    frame: GroupCallParticipantLeftFrameInput,
  ) => Promise<void>;
  gestisciRiconnessioneGruppo: (groupId: GroupId) => void;
  broadcastGroupMediaState: (groupId: GroupId) => Promise<void>;
};

export const createGroupCallMesh = (
  ctx: CallRuntimeContext,
  peerConnector: GroupPeerConnector,
  sframeKeys: SFrameKeyCoordinator,
  callbacks: GroupCallMeshCallbacks,
): GroupCallMesh => {
  const entraChiamataGruppo = async (
    groupId: GroupId,
    options: {
      video: boolean;
      initialAudioMuted?: boolean;
      mode?: ModalitaAccessoChiamata;
    },
  ): Promise<boolean> => {
    void resumeSharedAudioContext();

    const existingActive = ctx.stateSink.getState().chiamataAttiva;
    if (existingActive) {
      if (
        existingActive.scopeKind === 'gruppo' &&
        existingActive.scopeId === groupId
      ) {
        return true;
      }
      ctx.stateSink.setError('Hai già una chiamata attiva.');
      return false;
    }
    const identity = ctx.deps.getIdentity();
    if (!identity) {
      ctx.stateSink.setError('Identità locale non disponibile.');
      return false;
    }
    const relay = ctx.deps.getRelay();
    if (!relay.entraChiamataGruppo) {
      ctx.stateSink.setError('Chiamate di gruppo non disponibili.');
      return false;
    }

    pauseAllVoicePlayers();

    const mode: ModalitaAccessoChiamata = options.mode ?? 'standard';
    const initialAudioMuted = options.initialAudioMuted ?? mode === 'companion';
    const videoRequested = mode === 'companion' ? false : options.video;

    let stream: MediaStream;
    try {
      stream = await acquireUserMediaWithFallback(
        ctx,
        ctx.selectedAudioDeviceId
          ? { deviceId: { exact: ctx.selectedAudioDeviceId } }
          : true,
        videoRequested,
        ctx.selectedVideoDeviceId,
      );
    } catch (reason) {
      if (mode === 'companion') {
        stream = createEmptyMediaStream();
      } else {
        ctx.stateSink.setError(mapMediaErrorMessage(reason, videoRequested));
        return false;
      }
    }

    if (initialAudioMuted) {
      for (const track of stream.getAudioTracks()) {
        track.enabled = false;
      }
    }

    const siblingDevicesForTransfer =
      mode === 'transfer'
        ? callbacks.getOwnSiblingDevicesInGroupCall(groupId)
        : [];
    const rosterBeforeJoin =
      ctx.stateSink.getState().chiamateGruppoAttive[groupId] ?? [];
    const transferBeforeJoin =
      mode === 'transfer' &&
      siblingDevicesForTransfer.length > 0 &&
      rosterBeforeJoin.length >= MAX_PARTECIPANTI_CHIAMATA_GRUPPO;

    if (transferBeforeJoin) {
      const slotWaiter = callbacks.waitForGroupSlotToFree(
        groupId,
        GROUP_TRANSFER_SLOT_WAIT_MS,
      );
      await callbacks.sendTransferRequestToGroupSiblings(
        groupId,
        siblingDevicesForTransfer,
      );
      await slotWaiter;
    }

    const callId = creaCallId(ctx.deps.generateCallId);
    try {
      ctx.localStream = stream;
      const { secret } = await initLocalSFrame(ctx);
      secret.fill(0);
      const modalitaE2ee: ModalitaE2eeMedia = computeActiveModalitaE2ee(ctx);
      const now = ctx.clock();
      if (videoRequested) {
        ctx.localCameraClaimedAt = now;
      }

      ctx.stateSink.startCall({
        callId,
        scopeKind: 'gruppo',
        scopeId: groupId,
        stato: 'attiva',
        videoLocale: videoRequested,
        condivisioneSchermoLocale: false,
        audioMuto: initialAudioMuted,
        parlandoLocale: false,
        modalitaE2ee,
        epocaChiave: 0,
        iniziataIl: now,
        connessaIl: now,
        partecipanti: {},
        vistaEspansaMobile: false,
      });

      startLocalSpeakingDetector(ctx, stream);
      notifyStreamsChanged(ctx);
      relay.entraChiamataGruppo(groupId, videoRequested);
      callbacks.broadcastSiblingCallState();
      if (videoRequested) {
        callbacks.sendSiblingCameraClaim('camera', now);
      }
      if (
        mode === 'transfer' &&
        !transferBeforeJoin &&
        siblingDevicesForTransfer.length > 0
      ) {
        await callbacks.sendTransferRequestToGroupSiblings(
          groupId,
          siblingDevicesForTransfer,
        );
      }
      return true;
    } catch (reason) {
      cleanupActiveCallResources(ctx);
      ctx.stateSink.endCall(callId);
      ctx.stateSink.setError(
        reason instanceof Error
          ? reason.message
          : 'Accesso alla chiamata di gruppo non riuscito.',
      );
      return false;
    }
  };

  const gestisciStatoChiamataGruppo = async (
    frame: GroupCallStateFrameInput,
  ): Promise<void> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    const localKey = getLocalKey(ctx);
    const incomingKeys = new Set(
      frame.participants.map(p =>
        chiavePartecipanteChiamata(p.tacitusId, p.deviceId),
      ),
    );

    if (ctx.awaitingGroupRejoinConfirm === frame.groupId) {
      if (
        !active ||
        active.scopeKind !== 'gruppo' ||
        active.scopeId !== frame.groupId
      ) {
        ctx.awaitingGroupRejoinConfirm = undefined;
      } else if (localKey && !incomingKeys.has(localKey)) {
        // Ignore stale unsolicited group.call.state snapshots arriving before rejoin confirms localKey.
        return;
      } else if (localKey && incomingKeys.has(localKey)) {
        ctx.awaitingGroupRejoinConfirm = undefined;
      }
    }

    ctx.stateSink.setGroupCallState(frame.groupId, frame.participants);
    notifyGroupRosterChanged(ctx, frame.groupId);

    if (
      !active ||
      !localKey ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== frame.groupId
    ) {
      return;
    }

    let removedAny = false;
    for (const [key, peer] of ctx.peers.entries()) {
      if (!incomingKeys.has(key)) {
        closePeerSession(peer);
        ctx.peers.delete(key);
        clearPendingGroupPeerEntry(ctx, key);
        clearPendingGroupMediaKeyRetry(ctx, key);
        clearBufferedGroupMediaKey(ctx, key);
        ctx.stateSink.removeParticipant(key);
        removedAny = true;
      }
    }
    for (const key of Array.from(ctx.pendingGroupPeers.keys())) {
      if (!incomingKeys.has(key)) {
        clearPendingGroupPeerEntry(ctx, key);
      }
    }
    if (removedAny) {
      notifyStreamsChanged(ctx);
      syncActiveModalitaE2ee(ctx);
      await syncAdaptiveCameraBitrateAllPeers(ctx);
      if (ctx.peers.size > 0) {
        await sframeKeys.ratchetGroupSenderKeyAndDistribute(frame.groupId);
      }
    }

    const remoteParticipants = frame.participants.filter(
      participant =>
        chiavePartecipanteChiamata(
          participant.tacitusId,
          participant.deviceId,
        ) !== localKey,
    );

    // Pre-seed state immediately for all remote participants before async peer negotiation.
    for (const participant of remoteParticipants) {
      const key = chiavePartecipanteChiamata(
        participant.tacitusId,
        participant.deviceId,
      );
      const existingParticipant = active.partecipanti[key];
      const existingPeer = ctx.peers.get(key);
      const preserveDualVideo =
        existingPeer?.remoteDualVideoSupported === true ||
        existingParticipant?.condivisioneSchermo === true;
      ctx.stateSink.upsertParticipant({
        chiave: key,
        tacitusId: participant.tacitusId,
        ...(participant.deviceId ? { deviceId: participant.deviceId } : {}),
        ...(preserveDualVideo ? {} : { video: participant.video }),
        ...(existingParticipant
          ? {}
          : {
              audioMuto: false,
              parlando: false,
              connesso: false,
            }),
      });
    }

    await Promise.allSettled(
      remoteParticipants.map(participant =>
        peerConnector.ensureGroupPeerConnection(frame.groupId, participant),
      ),
    );
  };

  const gestisciPartecipanteGruppoEntrato = async (
    frame: GroupCallParticipantJoinedFrameInput,
  ): Promise<void> => {
    const participant: PartecipanteGruppoOnlineChiamata = {
      tacitusId: frame.tacitusId,
      ...(frame.deviceId ? { deviceId: frame.deviceId } : {}),
      video: frame.video,
    };
    ctx.stateSink.addGroupCallParticipant(frame.groupId, participant);

    const active = ctx.stateSink.getState().chiamataAttiva;
    const localKey = getLocalKey(ctx);
    if (
      !active ||
      !localKey ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== frame.groupId
    ) {
      return;
    }

    const remoteKey = chiavePartecipanteChiamata(
      frame.tacitusId,
      frame.deviceId,
    );
    if (remoteKey === localKey) return;

    const existingPeer = ctx.peers.get(remoteKey);
    if (existingPeer) {
      // Existing participant updated their relay presence indicator; E2E media_state is authoritative for dual-video peers.
      if (
        !existingPeer.remoteDualVideoSupported &&
        !active.partecipanti[remoteKey]?.condivisioneSchermo
      ) {
        ctx.stateSink.upsertParticipant({
          chiave: remoteKey,
          tacitusId: frame.tacitusId,
          ...(frame.deviceId ? { deviceId: frame.deviceId } : {}),
          video: frame.video,
        });
      }
      return;
    }

    // Rotate local epoch key on membership change before connecting the new peer
    await sframeKeys.ratchetGroupSenderKeyAndDistribute(frame.groupId);
    try {
      await peerConnector.ensureGroupPeerConnection(frame.groupId, participant);
    } catch {
      // RC-3: isolate failure on new participant without corrupting existing mesh.
    }
  };

  const gestisciPartecipanteGruppoUscito = async (
    frame: GroupCallParticipantLeftFrameInput,
  ): Promise<void> => {
    ctx.stateSink.removeGroupCallParticipant(
      frame.groupId,
      frame.tacitusId,
      frame.deviceId,
    );
    notifyGroupRosterChanged(ctx, frame.groupId);

    const active = ctx.stateSink.getState().chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== frame.groupId
    ) {
      return;
    }

    const remoteKey = chiavePartecipanteChiamata(
      frame.tacitusId,
      frame.deviceId,
    );
    clearPendingGroupPeerEntry(ctx, remoteKey);
    clearPendingGroupMediaKeyRetry(ctx, remoteKey);
    clearBufferedGroupMediaKey(ctx, remoteKey);
    for (let i = ctx.pendingIncomingGroupSignals.length - 1; i >= 0; i -= 1) {
      const candidate = ctx.pendingIncomingGroupSignals[i].frame;
      if (
        candidate.groupId === frame.groupId &&
        chiavePartecipanteChiamata(candidate.fromId, candidate.fromDeviceId) ===
          remoteKey
      ) {
        ctx.pendingIncomingGroupSignals.splice(i, 1);
      }
    }

    const peer = ctx.peers.get(remoteKey);
    if (peer) {
      closePeerSession(peer);
      ctx.peers.delete(remoteKey);
      ctx.stateSink.removeParticipant(remoteKey);
      notifyStreamsChanged(ctx);
      syncActiveModalitaE2ee(ctx);
      await syncAdaptiveCameraBitrateAllPeers(ctx);
    }

    // Post-compromise security: ratchet local SFrame key so departing peer cannot decrypt future frames.
    await sframeKeys.ratchetGroupSenderKeyAndDistribute(frame.groupId);
  };

  const gestisciRiconnessioneGruppo = (groupId: GroupId): void => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== groupId
    ) {
      return;
    }

    // RC-9: tear down stale remote peer PCs while keeping local stream & call session intact, then rejoin.
    clearAllPendingGroupState(ctx);
    ctx.awaitingGroupRejoinConfirm = groupId;
    for (const [key, peer] of Array.from(ctx.peers.entries())) {
      closePeerSession(peer);
      ctx.peers.delete(key);
      ctx.peerSignalQueues.delete(key);
      ctx.stateSink.removeParticipant(key);
    }
    notifyStreamsChanged(ctx);
    syncActiveModalitaE2ee(ctx);

    try {
      ctx.deps
        .getRelay()
        .entraChiamataGruppo?.(
          groupId,
          active.videoLocale || Boolean(active.condivisioneSchermoLocale),
        );
    } catch {
      // Ignore transient relay error; next reconnect cycle will retry.
    }
  };

  const broadcastGroupMediaState = async (groupId: GroupId): Promise<void> => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== groupId
    ) {
      return;
    }
    const tasks: Promise<void>[] = [];
    for (const peer of ctx.peers.values()) {
      tasks.push(
        sendGroupSignalEncrypted(
          ctx,
          groupId,
          peer.tacitusId,
          peer.deviceId,
          'media_state',
          {
            kind: 'media_state',
            ...buildLocalVideoSignalFields(ctx, peer),
            audioMuto: active.audioMuto,
          },
        ).catch(() => {}),
      );
    }
    await Promise.all(tasks);
  };

  return {
    entraChiamataGruppo,
    gestisciStatoChiamataGruppo,
    gestisciPartecipanteGruppoEntrato,
    gestisciPartecipanteGruppoUscito,
    gestisciRiconnessioneGruppo,
    broadcastGroupMediaState,
  };
};

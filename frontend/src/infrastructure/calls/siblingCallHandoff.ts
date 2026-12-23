import {
  chiavePartecipanteChiamata,
  MAX_PARTECIPANTI_CHIAMATA_GRUPPO,
  type ModalitaAccessoChiamata,
} from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { pauseAllVoicePlayers } from '../media/voicePlaybackCoordinator';
import { resumeSharedAudioContext } from './callAudioMixer';
import {
  DEVICE_TRANSFER_ANSWER_WAIT_MS,
  enqueueMediaToggleOp,
  enqueuePeerTask,
  getActiveSiblingTransport,
  getLocalDeviceId,
  GROUP_TRANSFER_SLOT_WAIT_MS,
  notifyStreamsChanged,
  waitForDeviceAnswer,
  type CallRuntimeContext,
} from './callPorts';
import type { CallDeviceOfferOrAnswerSignal } from './callSignals';
import {
  acquireUserMediaWithFallback,
  startLocalSpeakingDetector,
} from './localMediaStreams';
import {
  buildLocalVideoSignalFields,
  cleanupActiveCallResources,
  closePeerSession,
  createEmptyMediaStream,
  createPeerSession,
  ensureRecvOnlyTransceiversForOffer,
  flushPendingOutboundIce,
  hintPeerVideoCodecFromSdp,
  type PeerTransportCallbacks,
} from './peerMediaTransport';
import {
  computeActiveModalitaE2ee,
  initLocalSFrame,
  prepareDerivedPeerEpochMaterial,
  syncActiveModalitaE2ee,
} from './sframeKeyCoordinator';
import type {
  SiblingCallControlEnvelope,
  SiblingCallReceiver,
} from './siblingCallBridge';
import type { SiblingWebRtcChannel } from './siblingWebRtcChannel';
import {
  canonicalSdpDtlsFingerprint,
  compressTextDeflateB64,
  mapMediaErrorMessage,
} from './webrtcAdapter';

export type SiblingCallHandoffCallbacks = {
  entraChiamataGruppo: (
    groupId: GroupId,
    options: {
      video: boolean;
      initialAudioMuted?: boolean;
      mode?: ModalitaAccessoChiamata;
    },
  ) => Promise<boolean>;
  sendDeviceLeaveToRemotePeers: (
    activeCallId: string,
    remotePeers: ReadonlyArray<{ tacitusId: TacitusId; deviceId?: string }>,
    reason: 'transfer' | 'leave',
  ) => Promise<void>;
  disableLocalCameraOnAllPeers: () => Promise<void>;
  disableLocalScreenShareOnAllPeers: () => Promise<void>;
};

export type SiblingCallHandoff = {
  hasActiveOwnSiblingIn1to1Call: (callId: string) => boolean;
  broadcastSiblingCallState: (
    targetDeviceId?: string,
    endedCall?: {
      callId: string;
      scopeKind: 'contatto' | 'gruppo';
      scopeId: TacitusId | GroupId;
      iniziataIl: number;
    },
  ) => void;
  sendSiblingCameraClaim: (
    source: 'camera' | 'screen',
    claimedAt: number,
  ) => void;
  sendSiblingMediaState: (
    targetDeviceId: string,
    active: {
      callId: string;
      videoLocale: boolean;
      condivisioneSchermoLocale?: boolean;
      audioMuto: boolean;
    },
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
  uniscitiChiamataAltroDispositivo: (
    ownerDeviceId: string,
    mode: 'transfer' | 'companion',
  ) => Promise<boolean>;
  siblingReceiver: SiblingCallReceiver;
};

export const createSiblingCallHandoff = (
  ctx: CallRuntimeContext,
  transportCallbacks: PeerTransportCallbacks,
  siblingWebRtc: SiblingWebRtcChannel,
  callbacks: SiblingCallHandoffCallbacks,
): SiblingCallHandoff => {
  const getRemote1to1PeerDevices = (scopeId: TacitusId): string[] => {
    const devices: string[] = [];
    for (const peer of ctx.peers.values()) {
      if (!peer.isOwnSibling && peer.tacitusId === scopeId && peer.deviceId) {
        devices.push(peer.deviceId);
      }
    }
    return devices;
  };

  const hasActiveOwnSiblingIn1to1Call = (callId: string): boolean => {
    for (const peer of ctx.peers.values()) {
      if (peer.isOwnSibling) return true;
    }
    const localDev = getLocalDeviceId(ctx);
    const siblingCalls = ctx.stateSink.getState().chiamateAltriDispositivi;
    return Object.values(siblingCalls).some(
      entry => entry.callId === callId && entry.ownerDeviceId !== localDev,
    );
  };

  const broadcastSiblingCallState = (
    targetDeviceId?: string,
    endedCall?: {
      callId: string;
      scopeKind: 'contatto' | 'gruppo';
      scopeId: TacitusId | GroupId;
      iniziataIl: number;
    },
  ): void => {
    const transport = getActiveSiblingTransport(ctx);
    if (!transport) return;
    if (endedCall) {
      void transport
        .sendControl(
          {
            kind: 'call.sibling_state',
            active: false,
            callId: endedCall.callId,
            scopeKind: endedCall.scopeKind,
            scopeId: endedCall.scopeId,
            videoActive: false,
            screenShareActive: false,
            iniziataIl: endedCall.iniziataIl,
          },
          targetDeviceId,
        )
        .catch(() => {});
      return;
    }
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!active) return;
    if (active.scopeKind === 'contatto' && active.stato !== 'attiva') return;
    const remotePeerDevices =
      active.scopeKind === 'contatto'
        ? getRemote1to1PeerDevices(active.scopeId as TacitusId)
        : undefined;
    void transport
      .sendControl(
        {
          kind: 'call.sibling_state',
          active: true,
          callId: active.callId,
          scopeKind: active.scopeKind,
          scopeId: active.scopeId,
          ...(remotePeerDevices !== undefined ? { remotePeerDevices } : {}),
          ...(active.remoteSupportsMultiDevice !== undefined
            ? { remoteSupportsMultiDevice: active.remoteSupportsMultiDevice }
            : {}),
          videoActive: active.videoLocale,
          screenShareActive: active.condivisioneSchermoLocale === true,
          iniziataIl: active.iniziataIl,
          ...(active.connessaIl !== undefined
            ? { connessaIl: active.connessaIl }
            : {}),
        },
        targetDeviceId,
      )
      .catch(() => {});
  };

  const sendSiblingCameraClaim = (
    source: 'camera' | 'screen',
    claimedAt: number,
  ): void => {
    const transport = getActiveSiblingTransport(ctx);
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (!transport || !active) return;
    void transport
      .sendControl({
        kind: 'call.sibling_camera_claim',
        callId: active.callId,
        scopeKind: active.scopeKind,
        scopeId: active.scopeId,
        source,
        claimedAt,
      })
      .catch(() => {});
  };

  const sendSiblingMediaState = (
    targetDeviceId: string,
    active: {
      callId: string;
      videoLocale: boolean;
      condivisioneSchermoLocale?: boolean;
      audioMuto: boolean;
    },
  ): void => {
    const transport = getActiveSiblingTransport(ctx);
    if (!transport) return;
    void transport
      .sendControl(
        {
          kind: 'call.sibling_media_state',
          callId: active.callId,
          video: active.videoLocale,
          cameraVideo: active.videoLocale,
          screenShare: active.condivisioneSchermoLocale === true,
          audioMuto: active.audioMuto,
        },
        targetDeviceId,
      )
      .catch(() => {});
  };

  const getOwnSiblingDevicesInGroupCall = (groupId: GroupId): string[] => {
    const identity = ctx.deps.getIdentity();
    if (!identity) return [];
    const localDev = getLocalDeviceId(ctx);
    const siblingIds = new Set<string>();
    const state = ctx.stateSink.getState();
    const roster = state.chiamateGruppoAttive[groupId] ?? [];
    for (const participant of roster) {
      if (
        participant.tacitusId === identity.tacitusId &&
        participant.deviceId &&
        participant.deviceId !== localDev
      ) {
        siblingIds.add(participant.deviceId);
      }
    }
    for (const [ownerDev, siblingCall] of Object.entries(
      state.chiamateAltriDispositivi,
    )) {
      if (
        ownerDev !== localDev &&
        siblingCall.scopeKind === 'gruppo' &&
        siblingCall.scopeId === groupId
      ) {
        siblingIds.add(ownerDev);
      }
    }
    return Array.from(siblingIds);
  };

  const sendTransferRequestToGroupSiblings = async (
    groupId: GroupId,
    siblingDeviceIds: readonly string[],
  ): Promise<void> => {
    const transport = getActiveSiblingTransport(ctx);
    if (!transport || siblingDeviceIds.length === 0) return;
    const siblingCalls = ctx.stateSink.getState().chiamateAltriDispositivi;
    await Promise.allSettled(
      siblingDeviceIds.map(devId => {
        const known = siblingCalls[devId];
        const targetCallId =
          known && known.scopeKind === 'gruppo' && known.scopeId === groupId
            ? known.callId
            : '';
        return transport.sendControl(
          {
            kind: 'call.sibling_transfer_request',
            callId: targetCallId,
            scopeKind: 'gruppo',
            scopeId: groupId,
          },
          devId,
        );
      }),
    );
  };

  const waitForGroupSlotToFree = (
    groupId: GroupId,
    timeoutMs = GROUP_TRANSFER_SLOT_WAIT_MS,
  ): Promise<void> => {
    const currentRoster =
      ctx.stateSink.getState().chiamateGruppoAttive[groupId] ?? [];
    if (currentRoster.length < MAX_PARTECIPANTI_CHIAMATA_GRUPPO) {
      return Promise.resolve();
    }
    return new Promise<void>(resolve => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        const listeners = ctx.groupRosterListeners.get(groupId);
        listeners?.delete(check);
        if (listeners && listeners.size === 0) {
          ctx.groupRosterListeners.delete(groupId);
        }
        resolve();
      };
      const check = () => {
        const latest =
          ctx.stateSink.getState().chiamateGruppoAttive[groupId] ?? [];
        if (latest.length < MAX_PARTECIPANTI_CHIAMATA_GRUPPO) {
          finish();
        }
      };
      let listeners = ctx.groupRosterListeners.get(groupId);
      if (!listeners) {
        listeners = new Set();
        ctx.groupRosterListeners.set(groupId, listeners);
      }
      listeners.add(check);
      timer = setTimeout(finish, timeoutMs);
    });
  };

  const uniscitiChiamataAltroDispositivo = async (
    ownerDeviceId: string,
    mode: 'transfer' | 'companion',
  ): Promise<boolean> => {
    void resumeSharedAudioContext();

    const state = ctx.stateSink.getState();
    if (state.chiamataAttiva) {
      ctx.stateSink.setError('Hai già una chiamata attiva.');
      return false;
    }
    const siblingCall = state.chiamateAltriDispositivi[ownerDeviceId];
    if (!siblingCall) {
      ctx.stateSink.setError(
        'Nessuna chiamata attiva trovata su quel dispositivo.',
      );
      return false;
    }

    if (siblingCall.scopeKind === 'gruppo') {
      return callbacks.entraChiamataGruppo(siblingCall.scopeId as GroupId, {
        video: false,
        initialAudioMuted: mode === 'companion',
        mode,
      });
    }

    if (siblingCall.remoteSupportsMultiDevice !== true) {
      ctx.stateSink.setError(
        'Il contatto deve aggiornare Tacitus per supportare le chiamate multi-dispositivo.',
      );
      return false;
    }

    const identity = ctx.deps.getIdentity();
    if (!identity) {
      ctx.stateSink.setError('Identità locale non disponibile.');
      return false;
    }
    const relay = ctx.deps.getRelay();
    if (!relay.inviaStatoMediaChiamata) {
      ctx.stateSink.setError('Segnalazione chiamate non disponibile.');
      return false;
    }

    pauseAllVoicePlayers();

    const initialAudioMuted = mode === 'companion';
    let stream: MediaStream;
    try {
      stream = await acquireUserMediaWithFallback(
        ctx,
        ctx.selectedAudioDeviceId
          ? { deviceId: { exact: ctx.selectedAudioDeviceId } }
          : true,
        false,
        ctx.selectedVideoDeviceId,
      );
    } catch (reason) {
      if (mode === 'companion') {
        stream = createEmptyMediaStream();
      } else {
        ctx.stateSink.setError(mapMediaErrorMessage(reason, false));
        return false;
      }
    }

    if (initialAudioMuted) {
      for (const track of stream.getAudioTracks()) {
        track.enabled = false;
      }
    }

    const remoteId = siblingCall.scopeId as TacitusId;
    const remoteTargets: Array<string | undefined> =
      siblingCall.remotePeerDevices && siblingCall.remotePeerDevices.length > 0
        ? [...siblingCall.remotePeerDevices]
        : [undefined];

    try {
      ctx.localStream = stream;
      const { secret } = await initLocalSFrame(ctx);
      secret.fill(0);
      const now = ctx.clock();
      const generation = ctx.callGeneration;

      ctx.stateSink.startCall({
        callId: siblingCall.callId,
        scopeKind: 'contatto',
        scopeId: remoteId,
        ...(remoteTargets[0] ? { peerDeviceId: remoteTargets[0] } : {}),
        remoteSupportsMultiDevice: true,
        stato: 'attiva',
        videoLocale: false,
        condivisioneSchermoLocale: false,
        audioMuto: initialAudioMuted,
        parlandoLocale: false,
        modalitaE2ee: computeActiveModalitaE2ee(ctx),
        epocaChiave: 0,
        iniziataIl: siblingCall.iniziataIl,
        connessaIl: siblingCall.connessaIl ?? now,
        partecipanti: {},
        vistaEspansaMobile: false,
      });

      startLocalSpeakingDetector(ctx, stream);
      notifyStreamsChanged(ctx);
      broadcastSiblingCallState();

      const hasLocalAudio = stream.getAudioTracks().length > 0;
      const answerWaiters: Promise<void>[] = [];

      for (const remoteDeviceId of remoteTargets) {
        const peer = createPeerSession(ctx, transportCallbacks, {
          tacitusId: remoteId,
          deviceId: remoteDeviceId,
          scopeKind: 'contatto',
          scopeId: remoteId,
          callId: siblingCall.callId,
          inviteSent: false,
          isPrimary1to1Peer: false,
        });
        ctx.stateSink.upsertParticipant({
          chiave: peer.key,
          tacitusId: remoteId,
          ...(remoteDeviceId ? { deviceId: remoteDeviceId } : {}),
          video: false,
          condivisioneSchermo: false,
          audioMuto: false,
          parlando: false,
          connesso: false,
        });
        ensureRecvOnlyTransceiversForOffer(peer, {
          audio: !hasLocalAudio,
          video: true,
        });

        const epochMaterial = await prepareDerivedPeerEpochMaterial(ctx, peer);
        if (!epochMaterial || generation !== ctx.callGeneration) {
          throw new Error(
            'Chiave multimediale per dispositivo non disponibile.',
          );
        }

        peer.makingOffer = true;
        let offerSdp: string;
        let dtlsFingerprint: string;
        try {
          const offer = await peer.pc.createOffer();
          await peer.pc.setLocalDescription(offer);
          offerSdp = offer.sdp ?? '';
          hintPeerVideoCodecFromSdp(peer, offerSdp);
          const fp = canonicalSdpDtlsFingerprint(offerSdp);
          if (!fp) {
            throw new Error('Impossibile avviare la chiamata sicura. Riprova.');
          }
          dtlsFingerprint = fp;
        } finally {
          peer.makingOffer = false;
        }

        const compressedSdp = await compressTextDeflateB64(offerSdp);
        const deviceOfferPayload: CallDeviceOfferOrAnswerSignal = {
          kind: 'call.device_offer',
          sdp: compressedSdp,
          dtlsFingerprint,
          sframeKey: epochMaterial.sframeKey,
          keyId: epochMaterial.keyId,
          ...buildLocalVideoSignalFields(ctx, peer, {
            videoLocale: false,
            screenShare: false,
          }),
          audioMuto: initialAudioMuted,
          sframeSupported: peer.sframeActive,
          mode,
        };
        if (mode === 'transfer') {
          answerWaiters.push(
            waitForDeviceAnswer(ctx, peer.key, DEVICE_TRANSFER_ANSWER_WAIT_MS),
          );
        }
        const encryptedOffer = await ctx.deps.crypto.encrypt1to1(
          remoteId,
          JSON.stringify(deviceOfferPayload),
          remoteDeviceId,
        );
        relay.inviaStatoMediaChiamata({
          toId: remoteId,
          ...(remoteDeviceId ? { toDeviceId: remoteDeviceId } : {}),
          callId: siblingCall.callId,
          body: encryptedOffer,
        });
        flushPendingOutboundIce(
          ctx,
          peer,
          'contatto',
          remoteId,
          siblingCall.callId,
        );
      }

      if (mode === 'companion') {
        const siblingPeer = createPeerSession(ctx, transportCallbacks, {
          tacitusId: identity.tacitusId,
          deviceId: ownerDeviceId,
          scopeKind: 'contatto',
          scopeId: remoteId,
          callId: siblingCall.callId,
          inviteSent: false,
          isPrimary1to1Peer: false,
        });
        ctx.stateSink.upsertParticipant({
          chiave: siblingPeer.key,
          tacitusId: identity.tacitusId,
          deviceId: ownerDeviceId,
          video: siblingCall.videoActive,
          condivisioneSchermo: siblingCall.screenShareActive === true,
          audioMuto: false,
          parlando: false,
          connesso: false,
        });
        await enqueuePeerTask(ctx, siblingPeer.key, async () => {
          if (ctx.peers.get(siblingPeer.key) !== siblingPeer) return;
          await siblingWebRtc.sendSiblingWebRtcOfferInternal(siblingPeer);
        });
      } else if (mode === 'transfer') {
        const transferCallId = siblingCall.callId;
        void Promise.allSettled(answerWaiters).then(() => {
          if (generation !== ctx.callGeneration) return;
          const latest = ctx.stateSink.getState().chiamataAttiva;
          if (!latest || latest.callId !== transferCallId) return;
          const transport = getActiveSiblingTransport(ctx);
          if (!transport) return;
          void transport
            .sendControl(
              {
                kind: 'call.sibling_transfer_request',
                callId: transferCallId,
                scopeKind: 'contatto',
                scopeId: remoteId,
              },
              ownerDeviceId,
            )
            .catch(() => {});
        });
      }

      syncActiveModalitaE2ee(ctx);
      return true;
    } catch (reason) {
      cleanupActiveCallResources(ctx);
      ctx.stateSink.endCall(siblingCall.callId);
      ctx.stateSink.setError(
        reason instanceof Error
          ? reason.message
          : 'Collegamento alla chiamata sull’altro dispositivo non riuscito.',
      );
      return false;
    }
  };

  const handleSiblingControlEnvelope = async (
    fromDeviceId: string,
    envelope: SiblingCallControlEnvelope,
  ): Promise<void> => {
    const localDev = getLocalDeviceId(ctx);
    if (!fromDeviceId || fromDeviceId === localDev) return;

    if (envelope.kind === 'call.sibling_state') {
      if (envelope.active === false) {
        ctx.stateSink.updateSiblingDeviceCall({
          ownerDeviceId: fromDeviceId,
          active: false,
          callId: envelope.callId,
        });
        const active = ctx.stateSink.getState().chiamataAttiva;
        const identity = ctx.deps.getIdentity();
        if (
          active &&
          identity &&
          active.scopeKind === 'contatto' &&
          active.callId === envelope.callId
        ) {
          const siblingKey = chiavePartecipanteChiamata(
            identity.tacitusId,
            fromDeviceId,
          );
          const siblingPeer = ctx.peers.get(siblingKey);
          if (siblingPeer) {
            closePeerSession(siblingPeer);
            ctx.peers.delete(siblingKey);
            ctx.peerSignalQueues.delete(siblingKey);
            ctx.stateSink.removeParticipant(siblingKey);
            notifyStreamsChanged(ctx);
            syncActiveModalitaE2ee(ctx);
          }
        }
        return;
      }

      ctx.stateSink.updateSiblingDeviceCall({
        ownerDeviceId: fromDeviceId,
        active: true,
        callId: envelope.callId,
        scopeKind: envelope.scopeKind,
        scopeId: envelope.scopeId,
        ...(envelope.remotePeerDevices !== undefined
          ? { remotePeerDevices: envelope.remotePeerDevices }
          : {}),
        ...(envelope.remoteSupportsMultiDevice !== undefined
          ? {
              remoteSupportsMultiDevice: envelope.remoteSupportsMultiDevice,
            }
          : {}),
        videoActive: envelope.videoActive,
        ...(envelope.screenShareActive !== undefined
          ? { screenShareActive: envelope.screenShareActive }
          : {}),
        iniziataIl: envelope.iniziataIl,
        ...(envelope.connessaIl !== undefined
          ? { connessaIl: envelope.connessaIl }
          : {}),
      });
      return;
    }

    if (envelope.kind === 'call.sibling_transfer_request') {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (!active) return;
      const matchesCall =
        active.callId === envelope.callId ||
        (envelope.callId === '' &&
          active.scopeKind === 'gruppo' &&
          envelope.scopeKind === 'gruppo' &&
          active.scopeId === envelope.scopeId);
      if (!matchesCall) return;

      const endedSummary = {
        callId: active.callId,
        scopeKind: active.scopeKind,
        scopeId: active.scopeId,
        iniziataIl: active.iniziataIl,
      };
      if (active.scopeKind === 'contatto') {
        const remotePeers = Array.from(ctx.peers.values())
          .filter(p => !p.isOwnSibling)
          .map(p => ({
            tacitusId: p.tacitusId,
            ...(p.deviceId ? { deviceId: p.deviceId } : {}),
          }));
        const targets =
          remotePeers.length > 0
            ? remotePeers
            : [
                {
                  tacitusId: active.scopeId as TacitusId,
                  ...(active.peerDeviceId
                    ? { deviceId: active.peerDeviceId }
                    : {}),
                },
              ];
        await callbacks.sendDeviceLeaveToRemotePeers(
          active.callId,
          targets,
          'transfer',
        );
      } else {
        try {
          ctx.deps.getRelay().esciChiamataGruppo?.(active.scopeId as GroupId);
        } catch {
          // Local cleanup must still complete if offline.
        }
      }
      broadcastSiblingCallState(undefined, endedSummary);
      cleanupActiveCallResources(ctx);
      ctx.stateSink.endCall(active.callId);
      return;
    }

    if (envelope.kind === 'call.sibling_camera_claim') {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (!active) return;
      const matchesScope =
        active.scopeKind === 'gruppo'
          ? envelope.scopeKind === 'gruppo' &&
            active.scopeId === envelope.scopeId
          : envelope.scopeKind === 'contatto' &&
            active.callId === envelope.callId;
      if (!matchesScope) return;

      const currentLocalDev = localDev ?? '';
      if (envelope.source === 'screen') {
        if (!active.condivisioneSchermoLocale) return;
        const remoteWins =
          envelope.claimedAt > ctx.localScreenClaimedAt ||
          (envelope.claimedAt === ctx.localScreenClaimedAt &&
            fromDeviceId > currentLocalDev);
        ctx.lastSiblingScreenClaim = {
          fromDeviceId,
          claimedAt: envelope.claimedAt,
          remoteWon: remoteWins,
        };
        if (remoteWins) {
          await enqueueMediaToggleOp(ctx, async generation => {
            if (generation !== ctx.callGeneration) return;
            const latest = ctx.stateSink.getState().chiamataAttiva;
            if (!latest?.condivisioneSchermoLocale) return;
            await callbacks.disableLocalScreenShareOnAllPeers();
          });
        }
        return;
      }

      if (!active.videoLocale) return;
      const remoteWins =
        envelope.claimedAt > ctx.localCameraClaimedAt ||
        (envelope.claimedAt === ctx.localCameraClaimedAt &&
          fromDeviceId > currentLocalDev);
      ctx.lastSiblingCameraClaim = {
        fromDeviceId,
        claimedAt: envelope.claimedAt,
        remoteWon: remoteWins,
      };
      if (remoteWins) {
        await enqueueMediaToggleOp(ctx, async generation => {
          if (generation !== ctx.callGeneration) return;
          const latest = ctx.stateSink.getState().chiamataAttiva;
          if (!latest?.videoLocale) return;
          await callbacks.disableLocalCameraOnAllPeers();
        });
      }
      return;
    }

    if (envelope.kind === 'call.sibling_media_state') {
      const active = ctx.stateSink.getState().chiamataAttiva;
      const identity = ctx.deps.getIdentity();
      if (!active || !identity || active.callId !== envelope.callId) return;
      const siblingKey = chiavePartecipanteChiamata(
        identity.tacitusId,
        fromDeviceId,
      );
      ctx.stateSink.upsertParticipant({
        chiave: siblingKey,
        tacitusId: identity.tacitusId,
        deviceId: fromDeviceId,
        video:
          envelope.cameraVideo !== undefined
            ? envelope.cameraVideo
            : envelope.video,
        condivisioneSchermo: envelope.screenShare === true,
        audioMuto: envelope.audioMuto,
      });
    }
  };

  const siblingReceiver: SiblingCallReceiver = {
    onControlEnvelope: handleSiblingControlEnvelope,
    onWebRtcSignal: siblingWebRtc.handleIncomingSiblingWebRtcSignal,
    onSiblingDeviceReady: peerDeviceId => {
      if (!peerDeviceId || peerDeviceId === getLocalDeviceId(ctx)) return;
      broadcastSiblingCallState(peerDeviceId);
    },
  };

  return {
    hasActiveOwnSiblingIn1to1Call,
    broadcastSiblingCallState,
    sendSiblingCameraClaim,
    sendSiblingMediaState,
    getOwnSiblingDevicesInGroupCall,
    sendTransferRequestToGroupSiblings,
    waitForGroupSlotToFree,
    uniscitiChiamataAltroDispositivo,
    siblingReceiver,
  };
};

import type { ModalitaE2eeMedia } from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { toBase64Url } from '../encoding/base64Url';
import type { GroupCallSignalKind } from '../relay/relayConnection';
import {
  clearBufferedGroupMediaKey,
  clearPendingGroupMediaKeyRetry,
  enqueueGroupEpochOp,
  GROUP_PEER_RETRY_DELAYS_MS,
  MAX_GROUP_PEER_RETRY_ATTEMPTS,
  PENDING_GROUP_MEDIA_KEY_TTL_MS,
  requestPairwiseRepairRateLimited,
  type CallRuntimeContext,
  type PeerSession,
  type PendingGroupMediaKeyRetry,
} from './callPorts';
import type { GroupMediaKeySignal } from './callSignals';
import {
  createSFrameSender,
  derivePerPeerEpochSecret,
  SFRAME_SECRET_LEN,
  type SFrameMediaKind,
} from './sframeCodec';

export const computeActiveModalitaE2ee = (
  ctx: CallRuntimeContext,
): ModalitaE2eeMedia => {
  if (ctx.peers.size === 0) {
    return ctx.webrtc.supportsSFrame() ? 'sframe-dtls' : 'dtls-verified';
  }
  for (const peer of ctx.peers.values()) {
    if (!peer.sframeActive) return 'dtls-verified';
  }
  return 'sframe-dtls';
};

export const syncActiveModalitaE2ee = (ctx: CallRuntimeContext): void => {
  const active = ctx.stateSink.getState().chiamataAttiva;
  if (!active) return;
  const nextModalita = computeActiveModalitaE2ee(ctx);
  if (active.modalitaE2ee !== nextModalita) {
    ctx.stateSink.updateCallState({
      callId: active.callId,
      stato: active.stato,
      modalitaE2ee: nextModalita,
    });
  }
};

export const downgradePeerToDtlsOnly = (
  ctx: CallRuntimeContext,
  peer: PeerSession,
): void => {
  if (peer.sframe && peer.sframeActive) {
    peer.sframe.setPassthrough(true);
  }
  peer.sframeActive = false;
  syncActiveModalitaE2ee(ctx);
};

export const attachSFrameToSender = (
  peer: PeerSession,
  sender: RTCRtpSender,
  kind?: SFrameMediaKind,
): boolean => {
  if (!peer.sframe || !peer.sframeActive) return true;
  if (peer.attachedSFrameSenders.has(sender)) {
    peer.sframe.attachToSender(sender, kind);
    return true;
  }
  const attached = peer.sframe.attachToSender(sender, kind);
  if (attached) {
    peer.attachedSFrameSenders.add(sender);
  }
  return attached;
};

export const attachSFrameToReceiver = (
  peer: PeerSession,
  receiver: RTCRtpReceiver,
  kind?: SFrameMediaKind,
): boolean => {
  if (!peer.sframe || !peer.sframeActive) return true;
  if (peer.attachedSFrameReceivers.has(receiver)) {
    peer.sframe.attachToReceiver(receiver, kind);
    return true;
  }
  const attached = peer.sframe.attachToReceiver(receiver, kind);
  if (attached) {
    peer.attachedSFrameReceivers.add(receiver);
  }
  return attached;
};

export const initLocalSFrame = async (
  ctx: CallRuntimeContext,
): Promise<{
  secret: Uint8Array;
  keyId: number;
}> => {
  ctx.localSFrameSender?.dispose();
  if (ctx.localEpochSecret) {
    ctx.localEpochSecret.fill(0);
  }
  const secret = ctx.randomBytes(SFRAME_SECRET_LEN);
  ctx.localEpochSecret = new Uint8Array(secret);
  ctx.localKeyId = 0;
  ctx.localEpochCounter = 0;
  ctx.localSFrameSender = await createSFrameSender(secret, 0);
  return { secret, keyId: 0 };
};

export const bufferGroupMediaKey = (
  ctx: CallRuntimeContext,
  remoteKey: string,
  secret: Uint8Array,
  keyId: number,
): void => {
  clearBufferedGroupMediaKey(ctx, remoteKey);
  ctx.pendingGroupMediaKeys.set(remoteKey, {
    secret,
    keyId,
    expiresAt: ctx.clock() + PENDING_GROUP_MEDIA_KEY_TTL_MS,
  });
};

export const applyPendingGroupMediaKey = (
  ctx: CallRuntimeContext,
  peer: PeerSession,
): void => {
  const buffered = ctx.pendingGroupMediaKeys.get(peer.key);
  if (!buffered) return;
  ctx.pendingGroupMediaKeys.delete(peer.key);
  try {
    if (ctx.clock() <= buffered.expiresAt && peer.sframe && peer.sframeActive) {
      peer.sframe.setReceiverKey(buffered.secret, buffered.keyId);
    }
  } finally {
    buffered.secret.fill(0);
  }
};

export const prepareDerivedPeerEpochMaterial = async (
  ctx: CallRuntimeContext,
  peer: PeerSession,
): Promise<{ sframeKey: string; keyId: number } | undefined> => {
  const generation = ctx.callGeneration;
  if (!ctx.localEpochSecret || ctx.peers.get(peer.key) !== peer) {
    return undefined;
  }
  const epochSecretSnapshot = ctx.localEpochSecret;
  const epochCounterSnapshot = ctx.localEpochCounter;
  const keyIdSnapshot = ctx.localKeyId;
  const peerSecret = await derivePerPeerEpochSecret(
    epochSecretSnapshot,
    peer.key,
  );
  try {
    if (
      generation !== ctx.callGeneration ||
      ctx.peers.get(peer.key) !== peer ||
      ctx.localEpochSecret !== epochSecretSnapshot
    ) {
      return undefined;
    }
    if (peer.installedSenderEpochCounter !== epochCounterSnapshot) {
      peer.sframe?.setSenderKey(peerSecret, keyIdSnapshot);
      peer.installedSenderEpochCounter = epochCounterSnapshot;
    }
    return {
      sframeKey: toBase64Url(peerSecret),
      keyId: keyIdSnapshot,
    };
  } finally {
    peerSecret.fill(0);
  }
};

export const prepareGroupPeerEpochMaterial = async (
  ctx: CallRuntimeContext,
  groupId: GroupId,
  peer: PeerSession,
): Promise<{ sframeKey: string; keyId: number } | undefined> =>
  enqueueGroupEpochOp(ctx, async generation => {
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (
      generation !== ctx.callGeneration ||
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== groupId ||
      !ctx.localEpochSecret ||
      ctx.peers.get(peer.key) !== peer
    ) {
      return undefined;
    }
    const epochSecretSnapshot = ctx.localEpochSecret;
    const epochCounterSnapshot = ctx.localEpochCounter;
    const keyIdSnapshot = ctx.localKeyId;
    const peerSecret = await derivePerPeerEpochSecret(
      epochSecretSnapshot,
      peer.key,
    );
    try {
      if (
        generation !== ctx.callGeneration ||
        ctx.peers.get(peer.key) !== peer ||
        ctx.localEpochSecret !== epochSecretSnapshot
      ) {
        return undefined;
      }
      if (peer.installedSenderEpochCounter !== epochCounterSnapshot) {
        peer.sframe?.setSenderKey(peerSecret, keyIdSnapshot);
        peer.installedSenderEpochCounter = epochCounterSnapshot;
      }
      return {
        sframeKey: toBase64Url(peerSecret),
        keyId: keyIdSnapshot,
      };
    } finally {
      peerSecret.fill(0);
    }
  });

export type SendGroupMediaKeyFn = (
  groupId: GroupId,
  peerId: TacitusId,
  peerDeviceId: string | undefined,
  signalKind: GroupCallSignalKind,
  payload: GroupMediaKeySignal,
) => Promise<void>;

export type SFrameKeyCoordinator = {
  deliverGroupMediaKeyToPeer: (
    groupId: GroupId,
    peer: PeerSession,
    epochSecretSnapshot: Uint8Array,
    epochCounterSnapshot: number,
    keyIdSnapshot: number,
    generation: number,
  ) => Promise<boolean>;
  scheduleGroupMediaKeyRetry: (
    groupId: GroupId,
    peer: PeerSession,
    previousAttempts?: number,
  ) => void;
  retryPendingGroupMediaKey: (peerKey: string) => Promise<void>;
  ratchetGroupSenderKeyAndDistribute: (groupId: GroupId) => Promise<void>;
};

export const createSFrameKeyCoordinator = (
  ctx: CallRuntimeContext,
  sendGroupMediaKey: SendGroupMediaKeyFn,
): SFrameKeyCoordinator => {
  const deliverGroupMediaKeyToPeer = async (
    groupId: GroupId,
    peer: PeerSession,
    epochSecretSnapshot: Uint8Array,
    epochCounterSnapshot: number,
    keyIdSnapshot: number,
    generation: number,
  ): Promise<boolean> => {
    const peerSecret = await derivePerPeerEpochSecret(
      epochSecretSnapshot,
      peer.key,
    );
    try {
      if (
        generation !== ctx.callGeneration ||
        ctx.peers.get(peer.key) !== peer ||
        ctx.localEpochCounter !== epochCounterSnapshot
      ) {
        return false;
      }
      const encodedPeerSecret = toBase64Url(peerSecret);
      await sendGroupMediaKey(
        groupId,
        peer.tacitusId,
        peer.deviceId,
        'media_key',
        {
          kind: 'media_key',
          sframeKey: encodedPeerSecret,
          keyId: keyIdSnapshot,
        },
      );
      if (
        generation === ctx.callGeneration &&
        ctx.peers.get(peer.key) === peer &&
        ctx.localEpochCounter === epochCounterSnapshot
      ) {
        peer.sframe?.setSenderKey(peerSecret, keyIdSnapshot);
        peer.installedSenderEpochCounter = epochCounterSnapshot;
        clearPendingGroupMediaKeyRetry(ctx, peer.key);
      }
      return true;
    } catch {
      return false;
    } finally {
      peerSecret.fill(0);
    }
  };

  const scheduleGroupMediaKeyRetry = (
    groupId: GroupId,
    peer: PeerSession,
    previousAttempts = 0,
  ): void => {
    clearPendingGroupMediaKeyRetry(ctx, peer.key);
    requestPairwiseRepairRateLimited(
      ctx,
      groupId,
      peer.tacitusId,
      peer.deviceId,
    );
    if (previousAttempts >= MAX_GROUP_PEER_RETRY_ATTEMPTS) return;
    const delay =
      GROUP_PEER_RETRY_DELAYS_MS[previousAttempts] ??
      GROUP_PEER_RETRY_DELAYS_MS[GROUP_PEER_RETRY_DELAYS_MS.length - 1];
    const generation = ctx.callGeneration;
    const entry: PendingGroupMediaKeyRetry = {
      groupId,
      tacitusId: peer.tacitusId,
      ...(peer.deviceId ? { deviceId: peer.deviceId } : {}),
      attempts: previousAttempts + 1,
    };
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (generation !== ctx.callGeneration) return;
      void retryPendingGroupMediaKey(peer.key);
    }, delay);
    ctx.pendingGroupMediaKeyRetries.set(peer.key, entry);
  };

  const retryPendingGroupMediaKey = async (peerKey: string): Promise<void> => {
    const entry = ctx.pendingGroupMediaKeyRetries.get(peerKey);
    if (!entry) return;
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    const peer = ctx.peers.get(peerKey);
    const active = ctx.stateSink.getState().chiamataAttiva;
    if (
      !peer ||
      !active ||
      active.scopeKind !== 'gruppo' ||
      active.scopeId !== entry.groupId ||
      !ctx.localEpochSecret
    ) {
      clearPendingGroupMediaKeyRetry(ctx, peerKey);
      return;
    }
    const generation = ctx.callGeneration;
    const delivered = await deliverGroupMediaKeyToPeer(
      entry.groupId,
      peer,
      ctx.localEpochSecret,
      ctx.localEpochCounter,
      ctx.localKeyId,
      generation,
    );
    if (
      !delivered &&
      generation === ctx.callGeneration &&
      ctx.peers.get(peerKey) === peer
    ) {
      scheduleGroupMediaKeyRetry(entry.groupId, peer, entry.attempts);
    }
  };

  const ratchetGroupSenderKeyAndDistribute = async (
    groupId: GroupId,
  ): Promise<void> => {
    await enqueueGroupEpochOp(ctx, async generation => {
      const active = ctx.stateSink.getState().chiamataAttiva;
      if (
        generation !== ctx.callGeneration ||
        !active ||
        active.scopeKind !== 'gruppo' ||
        active.scopeId !== groupId ||
        !ctx.localSFrameSender
      ) {
        return;
      }
      const next = await ctx.localSFrameSender.ratchet();
      if (generation !== ctx.callGeneration) {
        next.epochSecret.fill(0);
        return;
      }
      if (ctx.localEpochSecret) {
        ctx.localEpochSecret.fill(0);
      }
      ctx.localEpochSecret = next.epochSecret;
      ctx.localKeyId = next.keyId;
      ctx.localEpochCounter += 1;

      ctx.stateSink.updateKeyEpoch({ epocaChiave: ctx.localEpochCounter });

      const epochSecretSnapshot = ctx.localEpochSecret;
      const epochCounterSnapshot = ctx.localEpochCounter;
      const keyIdSnapshot = ctx.localKeyId;
      const currentPeers = Array.from(ctx.peers.values());

      await Promise.all(
        currentPeers.map(async peer => {
          if (
            generation !== ctx.callGeneration ||
            ctx.peers.get(peer.key) !== peer ||
            ctx.localEpochCounter !== epochCounterSnapshot
          ) {
            return;
          }
          const ok = await deliverGroupMediaKeyToPeer(
            groupId,
            peer,
            epochSecretSnapshot,
            epochCounterSnapshot,
            keyIdSnapshot,
            generation,
          );
          if (
            !ok &&
            generation === ctx.callGeneration &&
            ctx.peers.get(peer.key) === peer
          ) {
            scheduleGroupMediaKeyRetry(groupId, peer, 0);
          }
        }),
      );
    });
  };

  return {
    deliverGroupMediaKeyToPeer,
    scheduleGroupMediaKeyRetry,
    retryPendingGroupMediaKey,
    ratchetGroupSenderKeyAndDistribute,
  };
};

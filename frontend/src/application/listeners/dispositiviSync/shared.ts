import type { UnknownAction } from '@reduxjs/toolkit';
import {
  parseNomeGruppo,
  type CertificatoMembroGruppo,
  type GroupId,
  type MembroGruppo,
  type RevocaGruppo,
} from '../../../domain/gruppi';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import { fromBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SIGNATURE_BYTES,
  withVerifiedCreatorIdentity,
} from '../../../infrastructure/protocol/protocolAdapter';
import {
  encryptAccountSyncPayload,
  encryptSyncPayload,
  getAccountSyncKeyForIdentity,
  getPeerSyncKey,
  resetDeviceSyncCrypto,
  resetDeviceSyncSession,
  type SyncHandshakeMessage,
} from '../../../infrastructure/security/deviceSyncCrypto';
import type { Messaggio } from '../../../domain/messaggi';
import type { MessaggioGruppo } from '../../../domain/gruppi';
import type { AssetSyncRequester } from '../../../infrastructure/media/assetSyncBridge';
import { applyLocalNicknameUpdate } from '../../identity/applyLocalNicknameUpdate';
import { profiloVisibile } from '../../identity/fotoProfilo';
import type { ApplicationPorts } from '../../runtime/applicationPorts';
import type { RootState } from '../../store/rootReducer';
import { createSerialKeyedQueue } from '../serialKeyedQueue';
import {
  isBase64UrlWithLength,
  isRecord,
  MAX_CHUNK_ITEMS,
  MAX_ENCRYPTED_BYTES,
  MAX_PLAINTEXT_BYTES,
  utf8ByteLength,
  type DeviceSyncEnvelope,
} from './envelopeCodec';

export type AssetSyncEnvelope = Extract<
  DeviceSyncEnvelope,
  {
    kind:
      | 'sync.asset_blob'
      | 'sync.asset_request'
      | 'sync.asset_check'
      | 'sync.asset_status'
      | 'sync.asset_meta'
      | 'sync.asset_chunk'
      | 'sync.asset_ack';
  }
>;

export type MediaSyncCoordinatorHandle = AssetSyncRequester & {
  resumeAlbumCopies: () => void;
  retryMissingAlbums: (manual?: boolean) => void;
  albumStored: (
    scopeId: string,
    assetId: string,
    kind: 'album' | 'file',
  ) => void;
  scheduleGifSync: (scopeId: string, digest: string) => void;
  queueOfflineGif: (scopeId: string, digest: string) => Promise<boolean>;
  scheduleMissingMediaCheck: (
    scopeId: string,
    messages: ReadonlyArray<
      | Pick<Messaggio, 'album' | 'file' | 'vocale'>
      | Pick<MessaggioGruppo, 'album' | 'file' | 'vocale'>
    >,
    isSnapshot: boolean,
  ) => void;
  handleAssetEnvelope: (
    fromDeviceId: string,
    envelope: AssetSyncEnvelope,
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
  ) => Promise<void>;
  onPeerDisconnected: (peerDeviceId: string) => void;
  reset: (preserveAnnounced: boolean) => void;
};

export type DispositiviSyncContext = {
  ports: ApplicationPorts;
  directoryInvalidated: boolean;
  hasCustomPorts: boolean;
  handshakeSentToPeer: Set<string>;
  lastRepliedPeerNonce: Map<string, string>;
  pendingHandshakes: Map<string, SyncHandshakeMessage>;
  migrationSendingToPeer: Set<string>;
  snapshotRequestedFromPeer: Set<string>;
  lastReadCursorByScope: Map<string, number>;
  media?: MediaSyncCoordinatorHandle;
  getLatestState: () => RootState | undefined;
  getLatestDispatch: () => ((action: UnknownAction) => unknown) | undefined;
  setStoreAccessors: (
    getState: () => unknown,
    dispatch: (action: UnknownAction) => unknown,
  ) => void;
  getLastPreferencesUpdatedAt: () => number;
  setLastPreferencesUpdatedAt: (ts: number) => void;
  isApplyingRemoteSync: () => boolean;
  setApplyingRemoteSync: (value: boolean) => void;
  enqueuePeerTask: (
    peerDeviceId: string,
    task: () => Promise<void>,
  ) => Promise<void>;
  resetSyncSessionState: (preserveReplayHistory: boolean) => void;
  applyRemoteNicknameUpdate: (
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
    rawNickname: string,
    aggiornatoIl: number,
  ) => void;
};

export const isPeerDeviceRevoked = (
  state: RootState,
  deviceId: string,
): boolean => {
  const revoca = state.dispositivi.revoche.find(
    r => r.targetDeviceId === deviceId,
  );
  if (!revoca) return false;
  const device = state.dispositivi.dispositivi.find(
    d => d.deviceId === deviceId,
  );
  return !device || device.epoch <= revoca.epoch;
};

export const getOnlineSiblingDevices = (state: RootState) =>
  state.dispositivi.dispositivi.filter(
    d =>
      d.deviceId !== state.dispositivi.deviceIdLocale &&
      d.online &&
      !isPeerDeviceRevoked(state, d.deviceId),
  );

export const getAllSiblingDevices = (state: RootState) =>
  state.dispositivi.dispositivi.filter(
    d =>
      d.deviceId !== state.dispositivi.deviceIdLocale &&
      !isPeerDeviceRevoked(state, d.deviceId),
  );

const isValidGroupCertificate = (cert?: CertificatoMembroGruppo): boolean =>
  Boolean(
    cert &&
    typeof cert.creatoreNickname === 'string' &&
    cert.creatoreNickname.trim() &&
    isBase64UrlWithLength(cert.creatorePublicKey, [HYBRID_PUBLIC_KEY_BYTES]) &&
    isBase64UrlWithLength(cert.firma, [HYBRID_SIGNATURE_BYTES]) &&
    Number.isSafeInteger(cert.epoca) &&
    cert.epoca >= 1,
  );

export const verifyRecoveredGroupPayload = (params: {
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  ownId: TacitusId;
  cert: CertificatoMembroGruppo;
  existingRevoche: Record<TacitusId, RevocaGruppo>;
  incomingRevoche?: Record<TacitusId, RevocaGruppo>;
}):
  | { nome: string; mergedRevoche: Record<TacitusId, RevocaGruppo> }
  | undefined => {
  if (!isValidGroupCertificate(params.cert)) return undefined;
  let validNome: string;
  try {
    validNome = parseNomeGruppo(params.nome);
  } catch {
    return undefined;
  }
  let creatorPublicKey: Uint8Array;
  try {
    creatorPublicKey = fromBase64Url(params.cert.creatorePublicKey);
  } catch {
    return undefined;
  }
  return withVerifiedCreatorIdentity(
    params.creatoreId,
    params.cert.creatoreIdentityNickname ?? params.cert.creatoreNickname,
    creatorPublicKey,
    verifier => {
      verifier.verifyMember(
        params.groupId,
        params.ownId,
        params.cert.epoca,
        validNome,
        fromBase64Url(params.cert.firma),
      );
      const mergedRevoche: Record<TacitusId, RevocaGruppo> = {
        ...params.existingRevoche,
      };
      if (params.incomingRevoche && isRecord(params.incomingRevoche)) {
        for (const rev of Object.values(params.incomingRevoche)) {
          if (
            !isRecord(rev) ||
            typeof rev.targetId !== 'string' ||
            !Number.isSafeInteger(rev.epoca) ||
            rev.epoca < 1 ||
            !isBase64UrlWithLength(rev.firma, [HYBRID_SIGNATURE_BYTES])
          ) {
            continue;
          }
          try {
            const targetId = parseTacitusId(rev.targetId);
            verifier.verifyRevoke(
              params.groupId,
              targetId,
              rev.epoca,
              fromBase64Url(rev.firma),
            );
            const prev = mergedRevoche[targetId];
            if (!prev || rev.epoca > prev.epoca) {
              mergedRevoche[targetId] = {
                targetId,
                epoca: rev.epoca,
                firma: rev.firma,
              };
            }
          } catch {
            continue;
          }
        }
      }
      const ownRevoked = mergedRevoche[params.ownId];
      if (ownRevoked && ownRevoked.epoca >= params.cert.epoca) {
        return undefined;
      }
      return { nome: validNome, mergedRevoche };
    },
  );
};

export const sanitizeRecoveredMembers = (
  existingMembri: Record<TacitusId, MembroGruppo>,
  incomingMembri?: Record<TacitusId, MembroGruppo>,
): Record<TacitusId, MembroGruppo> => {
  const merged: Record<TacitusId, MembroGruppo> = { ...existingMembri };
  if (!incomingMembri || !isRecord(incomingMembri)) return merged;
  for (const member of Object.values(incomingMembri)) {
    if (
      !isRecord(member) ||
      typeof member.tacitusId !== 'string' ||
      typeof member.nickname !== 'string' ||
      !member.nickname.trim() ||
      !Number.isSafeInteger(member.epoca) ||
      member.epoca < 1
    ) {
      continue;
    }
    try {
      const tacitusId = parseTacitusId(member.tacitusId);
      const prev = merged[tacitusId];
      if (!prev || member.epoca >= prev.epoca) {
        merged[tacitusId] = {
          tacitusId,
          nickname: member.nickname.trim(),
          epoca: member.epoca,
        };
      }
    } catch {
      continue;
    }
  }
  return merged;
};

const submitSyncDelta = (
  ctx: DispositiviSyncContext,
  encrypted: string,
  targetDeviceId: string,
  envelope: DeviceSyncEnvelope,
): boolean => {
  if (utf8ByteLength(encrypted) > MAX_ENCRYPTED_BYTES) return false;
  if (
    envelope.kind === 'sync.gif_library' ||
    envelope.kind === 'sync.album_copy' ||
    (envelope.kind === 'sync.asset_request' &&
      envelope.assetKind === 'album') ||
    (envelope.kind === 'sync.delta' && envelope.attachment) ||
    ('assetKind' in envelope && envelope.assetKind === 'gif')
  ) {
    const state = ctx.getLatestState();
    if (
      !state ||
      ctx.directoryInvalidated ||
      state.identitaLocale.stato !== 'pronta' ||
      state.connessioneRelay !== 'online' ||
      !getAllSiblingDevices(state).some(
        peer => peer.deviceId === targetDeviceId,
      )
    )
      return false;
  }
  if (
    envelope.kind === 'sync.snapshot_profile' ||
    envelope.kind === 'sync.profile_request'
  ) {
    // The device or contact may have been removed while encryption ran.
    const state = ctx.getLatestState();
    if (
      !state ||
      state.identitaLocale.stato !== 'pronta' ||
      state.connessioneRelay !== 'online' ||
      isPeerDeviceRevoked(state, targetDeviceId)
    )
      return false;
    if (
      envelope.kind === 'sync.snapshot_profile' &&
      (!profiloVisibile(state, envelope.ownerId) ||
        state.fotoProfilo.inAttesa[envelope.ownerId] ||
        state.fotoProfilo.archivio.perIdentita[envelope.ownerId]?.id !==
          envelope.foto.id)
    )
      return false;
    if (
      envelope.kind === 'sync.profile_request' &&
      envelope.known.some(({ ownerId }) => !profiloVisibile(state, ownerId))
    )
      return false;
  }
  const relay = ctx.ports.getRelay();
  if (!relay.inviaSyncDispositivo) return false;
  relay.inviaSyncDispositivo('delta', encrypted, targetDeviceId);
  return true;
};

export const sendEncryptedEnvelope = async (
  ctx: DispositiviSyncContext,
  targetDeviceId: string,
  envelope: DeviceSyncEnvelope,
  stillAuthorized?: () => boolean,
): Promise<boolean> => {
  const key = getPeerSyncKey(targetDeviceId);
  if (!key) return false;
  try {
    const encrypted = await encryptSyncPayload(key, envelope);
    if (stillAuthorized && !stillAuthorized()) return false;
    return submitSyncDelta(ctx, encrypted, targetDeviceId, envelope);
  } catch {
    return false;
  }
};

export const sendEncryptedOrAccountEnvelope = async (
  ctx: DispositiviSyncContext,
  state: RootState,
  targetDeviceId: string,
  envelope: DeviceSyncEnvelope,
): Promise<boolean> => {
  if (state.connessioneRelay !== 'online') return false;
  // A stale live session key cannot be recovered after the remote device
  // restarts. All queued deltas use the per-account envelope.
  const offline = state.dispositivi.dispositivi.some(
    d => d.deviceId === targetDeviceId && !d.online,
  );
  if (!offline && getPeerSyncKey(targetDeviceId)) {
    return sendEncryptedEnvelope(ctx, targetDeviceId, envelope);
  }
  if (state.identitaLocale.stato !== 'pronta') return false;
  const localIdentity = ctx.ports.getIdentity();
  const localDeviceId =
    state.dispositivi.deviceIdLocale || localIdentity?.deviceId;
  if (!localIdentity || !localDeviceId) return false;
  try {
    const accountKey = await getAccountSyncKeyForIdentity(localIdentity);
    if (!accountKey) return false;
    const encrypted = await encryptAccountSyncPayload(accountKey, envelope, {
      tacitusId: localIdentity.tacitusId,
      fromDeviceId: localDeviceId,
      toDeviceId: targetDeviceId,
    });
    return submitSyncDelta(ctx, encrypted, targetDeviceId, envelope);
  } catch {
    return false;
  }
};

export const sendChunkedItems = async <T>(
  ctx: DispositiviSyncContext,
  targetDeviceId: string,
  items: readonly T[],
  buildEnvelope: (chunk: T[]) => DeviceSyncEnvelope,
): Promise<void> => {
  if (items.length === 0) return;
  const baseBytes = utf8ByteLength(JSON.stringify(buildEnvelope([])));
  let batch: T[] = [];
  let batchBytes = baseBytes;
  for (const item of items) {
    const itemBytes = utf8ByteLength(JSON.stringify(item));
    const addedBytes = batch.length === 0 ? itemBytes : 1 + itemBytes;
    if (
      batch.length + 1 <= MAX_CHUNK_ITEMS &&
      batchBytes + addedBytes <= MAX_PLAINTEXT_BYTES
    ) {
      batch.push(item);
      batchBytes += addedBytes;
    } else {
      if (batch.length > 0) {
        await sendEncryptedEnvelope(ctx, targetDeviceId, buildEnvelope(batch));
      }
      if (baseBytes + itemBytes <= MAX_PLAINTEXT_BYTES) {
        batch = [item];
        batchBytes = baseBytes + itemBytes;
      } else {
        batch = [];
        batchBytes = baseBytes;
      }
    }
  }
  if (batch.length > 0) {
    await sendEncryptedEnvelope(ctx, targetDeviceId, buildEnvelope(batch));
  }
};

export const createDispositiviSyncContext = (
  ports: ApplicationPorts,
  hasCustomPorts: boolean,
): DispositiviSyncContext => {
  const handshakeSentToPeer = new Set<string>();
  const lastRepliedPeerNonce = new Map<string, string>();
  const pendingHandshakes = new Map<string, SyncHandshakeMessage>();
  const migrationSendingToPeer = new Set<string>();
  const snapshotRequestedFromPeer = new Set<string>();
  const peerQueue = createSerialKeyedQueue();
  const lastReadCursorByScope = new Map<string, number>();
  let applyingRemoteSync = false;
  let lastPreferencesUpdatedAt = 0;
  let latestGetState: (() => unknown) | undefined;
  let latestDispatch: ((action: UnknownAction) => unknown) | undefined;

  const ctx: DispositiviSyncContext = {
    ports,
    directoryInvalidated: false,
    hasCustomPorts,
    handshakeSentToPeer,
    lastRepliedPeerNonce,
    pendingHandshakes,
    migrationSendingToPeer,
    snapshotRequestedFromPeer,
    lastReadCursorByScope,
    getLatestState: () =>
      latestGetState ? (latestGetState() as RootState) : undefined,
    getLatestDispatch: () => latestDispatch,
    setStoreAccessors: (getState, dispatch) => {
      latestGetState = getState;
      latestDispatch = dispatch;
    },
    getLastPreferencesUpdatedAt: () => lastPreferencesUpdatedAt,
    setLastPreferencesUpdatedAt: ts => {
      if (ts > lastPreferencesUpdatedAt) {
        lastPreferencesUpdatedAt = ts;
      }
    },
    isApplyingRemoteSync: () => applyingRemoteSync,
    setApplyingRemoteSync: value => {
      applyingRemoteSync = value;
    },
    enqueuePeerTask: (peerDeviceId, task) =>
      peerQueue.enqueue(peerDeviceId, task),
    resetSyncSessionState: preserveReplayHistory => {
      ctx.directoryInvalidated = true;
      handshakeSentToPeer.clear();
      lastRepliedPeerNonce.clear();
      pendingHandshakes.clear();
      migrationSendingToPeer.clear();
      snapshotRequestedFromPeer.clear();
      peerQueue.clear();
      ctx.media?.reset(preserveReplayHistory);
      if (preserveReplayHistory) {
        resetDeviceSyncSession();
      } else {
        lastReadCursorByScope.clear();
        lastPreferencesUpdatedAt = 0;
        resetDeviceSyncCrypto();
      }
    },
    applyRemoteNicknameUpdate: (
      dispatch,
      getState,
      rawNickname,
      aggiornatoIl,
    ) => {
      void applyLocalNicknameUpdate({
        dispatch,
        getState: () => getState() as RootState,
        nickname: rawNickname,
        aggiornatoIl,
        validateRemote: true,
        ...(hasCustomPorts ? { ports } : {}),
      });
    },
  };
  return ctx;
};

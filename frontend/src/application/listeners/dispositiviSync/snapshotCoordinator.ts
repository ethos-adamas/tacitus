import type {
  GroupId,
  MessaggioGruppo,
  RevocaGruppo,
} from '../../../domain/gruppi';
import type { BundleMigrazione } from '../../../domain/mergeIdentita';
import type { Messaggio } from '../../../domain/messaggi';
import type { TacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  createSignedSyncHandshake,
  getPeerSyncKey,
  verifyAndEstablishPeerSyncKey,
  type SyncHandshakeMessage,
} from '../../../infrastructure/security/deviceSyncCrypto';
import type { RootState } from '../../store/store';
import {
  MAX_PLAINTEXT_BYTES,
  utf8ByteLength,
  type SnapshotContactEntry,
} from './envelopeCodec';
import {
  sendChunkedItems,
  sendEncryptedEnvelope,
  type DispositiviSyncContext,
} from './shared';

export const sendGroupSnapshotToPeer = async (
  ctx: DispositiviSyncContext,
  state: RootState,
  targetDeviceId: string,
  groupId: GroupId,
  includeMessages: boolean,
): Promise<void> => {
  const gruppo = state.gruppi.perGruppo[groupId];
  if (!gruppo) return;
  const baseMeta = {
    kind: 'sync.snapshot_group' as const,
    groupId,
    nome: gruppo.nome,
    creatoreId: gruppo.creatoreId,
    stato: gruppo.stato,
    epocaCorrente: gruppo.epocaCorrente,
    certificatoMembro: gruppo.certificatoMembro,
    membri: gruppo.membri,
    invitatiInAttesa: gruppo.invitatiInAttesa,
    messaggi: [] as MessaggioGruppo[],
    ...(gruppo.messaggiFissati?.length
      ? { messaggiFissati: gruppo.messaggiFissati }
      : {}),
    silenziatoFinoA: gruppo.silenziatoFinoA ?? null,
    ...(gruppo.notificaMenzioniQuandoSilenziato !== undefined
      ? {
          notificaMenzioniQuandoSilenziato:
            gruppo.notificaMenzioniQuandoSilenziato,
        }
      : {}),
  };
  let metaSent = await sendEncryptedEnvelope(ctx, targetDeviceId, {
    ...baseMeta,
    revoche: gruppo.revoche,
  });
  if (!metaSent && Object.keys(gruppo.revoche).length > 0) {
    const sortedRevoche = Object.values(gruppo.revoche).sort(
      (a, b) => b.epoca - a.epoca,
    );
    const boundedRevoche: Record<TacitusId, RevocaGruppo> = {};
    for (const rev of sortedRevoche) {
      const next = { ...boundedRevoche, [rev.targetId]: rev };
      if (
        utf8ByteLength(JSON.stringify({ ...baseMeta, revoche: next })) >
        MAX_PLAINTEXT_BYTES
      ) {
        break;
      }
      boundedRevoche[rev.targetId] = rev;
    }
    metaSent = await sendEncryptedEnvelope(ctx, targetDeviceId, {
      ...baseMeta,
      revoche: boundedRevoche,
    });
  }
  if (metaSent && includeMessages && gruppo.messaggi.length > 0) {
    await sendChunkedItems(ctx, targetDeviceId, gruppo.messaggi, chunk => ({
      kind: 'sync.snapshot_group',
      groupId,
      nome: gruppo.nome,
      creatoreId: gruppo.creatoreId,
      messaggi: chunk,
    }));
  }
};

export const sendFullSnapshotToPeer = async (
  ctx: DispositiviSyncContext,
  getState: () => unknown,
  targetDeviceId: string,
): Promise<void> => {
  const initial = getState() as RootState;
  if (
    initial.identitaLocale.stato === 'pronta' &&
    initial.identitaLocale.nicknameUpdatedAt !== undefined
  ) {
    await sendEncryptedEnvelope(ctx, targetDeviceId, {
      kind: 'sync.snapshot_identity',
      nickname: initial.identitaLocale.identita.nickname,
      nicknameUpdatedAt: initial.identitaLocale.nicknameUpdatedAt,
    });
  }
  const contatti: SnapshotContactEntry[] = Object.values(
    initial.relazioni.contatti,
  ).map(c => ({
    tacitusId: c.tacitusId,
    nickname: c.nickname,
    ...(c.ricevutaRiconnessione
      ? { ricevutaRiconnessione: c.ricevutaRiconnessione }
      : {}),
    ...(initial.relazioni.relazioni[c.tacitusId]?.offlineCapable
      ? { offlineCapable: true }
      : {}),
  }));
  if (contatti.length > 0) {
    await sendChunkedItems(ctx, targetDeviceId, contatti, chunk => ({
      kind: 'sync.snapshot_contacts',
      contatti: chunk,
    }));
  }
  const convIds = Object.keys(
    (getState() as RootState).conversazioni.perContatto,
  ) as TacitusId[];
  for (const tacitusId of convIds) {
    const conv = (getState() as RootState).conversazioni.perContatto[tacitusId];
    if (!conv || conv.messaggi.length === 0) continue;
    await sendChunkedItems(ctx, targetDeviceId, conv.messaggi, chunk => ({
      kind: 'sync.snapshot_conv',
      tacitusId,
      messaggi: chunk,
    }));
    if (conv.messaggiFissati?.length) {
      await sendEncryptedEnvelope(ctx, targetDeviceId, {
        kind: 'sync.snapshot_conv',
        tacitusId,
        messaggi: [],
        messaggiFissati: conv.messaggiFissati,
      });
    }
  }
  const groupIds = Object.keys(
    (getState() as RootState).gruppi.perGruppo,
  ) as GroupId[];
  for (const groupId of groupIds) {
    await sendGroupSnapshotToPeer(
      ctx,
      getState() as RootState,
      targetDeviceId,
      groupId,
      true,
    );
  }
  const savedData = (getState() as RootState).messaggiSalvati.dati;
  if (savedData.messaggi.length > 0) {
    await sendChunkedItems(ctx, targetDeviceId, savedData.messaggi, chunk => ({
      kind: 'sync.snapshot_saved',
      messaggi: chunk,
    }));
  }
  if (savedData.messaggiFissati?.length) {
    await sendEncryptedEnvelope(ctx, targetDeviceId, {
      kind: 'sync.snapshot_saved',
      messaggi: [],
      messaggiFissati: savedData.messaggiFissati,
    });
  }
  const pinnedState = (getState() as RootState).chatFissate;
  if (pinnedState && pinnedState.aggiornatoIl !== undefined) {
    await sendEncryptedEnvelope(ctx, targetDeviceId, {
      kind: 'sync.snapshot_pinned',
      ordine: pinnedState.ordine,
      aggiornatoIl: pinnedState.aggiornatoIl,
    });
  }
};

export const sendMigrationBundleToPeer = async (
  ctx: DispositiviSyncContext,
  bundle: BundleMigrazione,
  targetDeviceId: string,
): Promise<void> => {
  if (bundle.contatti.length > 0) {
    await sendChunkedItems(ctx, targetDeviceId, bundle.contatti, chunk => ({
      kind: 'sync.migration_contacts',
      contatti: chunk,
    }));
  }
  for (const [tacitusId, messaggi] of Object.entries(
    bundle.conversazioni,
  ) as Array<[TacitusId, Messaggio[]]>) {
    await sendChunkedItems(ctx, targetDeviceId, messaggi, chunk => ({
      kind: 'sync.migration_conv',
      tacitusId,
      messaggi: chunk,
    }));
  }
  for (const groupId of Object.keys(bundle.gruppi) as GroupId[]) {
    const gruppo = bundle.gruppi[groupId];
    if (!gruppo) continue;
    await sendChunkedItems(ctx, targetDeviceId, gruppo.messaggi, chunk => ({
      kind: 'sync.migration_group',
      groupId,
      nome: gruppo.nome,
      creatoreId: gruppo.creatoreId,
      messaggi: chunk,
      ...(gruppo.mute !== undefined ? { silenziatoFinoA: gruppo.mute } : {}),
    }));
  }
  if (bundle.messaggiSalvati.length > 0) {
    await sendChunkedItems(
      ctx,
      targetDeviceId,
      bundle.messaggiSalvati,
      chunk => ({
        kind: 'sync.migration_saved',
        messaggi: chunk,
      }),
    );
  }
  await sendEncryptedEnvelope(ctx, targetDeviceId, {
    kind: 'sync.migration_done',
    sorgenteTacitusId: bundle.sorgenteTacitusId,
    contatti: bundle.contatti,
  });
};

export const initiateHandshakeWithPeer = async (
  ctx: DispositiviSyncContext,
  state: RootState,
  peerDeviceId: string,
  force = false,
): Promise<void> => {
  if (state.connessioneRelay !== 'online') return;
  if (state.identitaLocale.stato !== 'pronta') return;
  if (!state.dispositivi.deviceIdLocale) return;
  if (!force && ctx.handshakeSentToPeer.has(peerDeviceId)) return;
  try {
    const localIdentity = ctx.ports.getIdentity();
    if (!localIdentity) return;
    const handshake = await createSignedSyncHandshake(
      localIdentity,
      state.dispositivi.deviceIdLocale,
      peerDeviceId,
    );
    ctx.handshakeSentToPeer.add(peerDeviceId);
    ctx.ports
      .getRelay()
      .inviaSyncDispositivo?.(
        'handshake',
        JSON.stringify(handshake),
        peerDeviceId,
      );
  } catch {
    ctx.handshakeSentToPeer.delete(peerDeviceId);
  }
};

export const runPostHandshakeSync = async (
  ctx: DispositiviSyncContext,
  getState: () => unknown,
  peerDeviceId: string,
): Promise<void> => {
  const state = getState() as RootState;
  if (state.connessioneRelay !== 'online') return;
  if (state.identitaLocale.stato !== 'pronta') return;
  const localIdentity = ctx.ports.getIdentity();
  if (!localIdentity) return;

  if (!ctx.migrationSendingToPeer.has(peerDeviceId)) {
    try {
      const pendingMigration = await ctx.ports.persistence
        .loadPendingMigration(localIdentity)
        .catch(() => undefined);
      if (pendingMigration) {
        ctx.migrationSendingToPeer.add(peerDeviceId);
        await sendMigrationBundleToPeer(ctx, pendingMigration, peerDeviceId);
      }
    } catch {
      // Ignore storage read failure; normal sync continues.
    }
  }

  const latest = getState() as RootState;
  await sendEncryptedEnvelope(ctx, peerDeviceId, {
    kind: 'sync.vector',
    vector: latest.dispositivi.vettoreSync,
  });

  if (
    Object.keys(latest.dispositivi.vettoreSync).length === 0 &&
    !ctx.snapshotRequestedFromPeer.has(peerDeviceId)
  ) {
    ctx.snapshotRequestedFromPeer.add(peerDeviceId);
    await sendEncryptedEnvelope(ctx, peerDeviceId, {
      kind: 'sync.snapshot_request',
    });
  }
};

export const processPeerHandshake = async (
  ctx: DispositiviSyncContext,
  getState: () => unknown,
  fromDeviceId: string,
  handshake: SyncHandshakeMessage,
): Promise<boolean> => {
  const state = getState() as RootState;
  if (state.identitaLocale.stato !== 'pronta') return false;
  if (state.dispositivi.revoche.some(r => r.targetDeviceId === fromDeviceId)) {
    ctx.pendingHandshakes.delete(fromDeviceId);
    return false;
  }
  const localIdentity = ctx.ports.getIdentity();
  if (!localIdentity) return false;
  const peerDevice = state.dispositivi.dispositivi.find(
    d => d.deviceId === fromDeviceId,
  );
  const hadPeerKeyBefore = Boolean(getPeerSyncKey(fromDeviceId));
  try {
    await verifyAndEstablishPeerSyncKey({
      tacitusId: state.identitaLocale.identita.tacitusId,
      localDeviceId: state.dispositivi.deviceIdLocale,
      peerDeviceId: fromDeviceId,
      peerIdentityPublicKeyB64: toBase64Url(localIdentity.publicKey),
      fallbackPeerPublicKeyB64: peerDevice?.devicePublicKey,
      handshake,
    });
  } catch {
    if (!peerDevice) {
      ctx.pendingHandshakes.set(fromDeviceId, handshake);
      try {
        ctx.ports.getRelay().elencaDispositivi?.();
      } catch {
        // Ignore if disconnected.
      }
    }
    return false;
  }
  ctx.pendingHandshakes.delete(fromDeviceId);
  if (!peerDevice) {
    try {
      ctx.ports.getRelay().elencaDispositivi?.();
    } catch {
      // Best-effort device directory refresh.
    }
  }
  if (!ctx.handshakeSentToPeer.has(fromDeviceId)) {
    await initiateHandshakeWithPeer(ctx, state, fromDeviceId, false);
  } else if (
    hadPeerKeyBefore &&
    ctx.lastRepliedPeerNonce.get(fromDeviceId) !== handshake.handshakeNonce
  ) {
    ctx.lastRepliedPeerNonce.set(fromDeviceId, handshake.handshakeNonce);
    await initiateHandshakeWithPeer(ctx, state, fromDeviceId, true);
  }
  await runPostHandshakeSync(ctx, getState, fromDeviceId);
  return true;
};

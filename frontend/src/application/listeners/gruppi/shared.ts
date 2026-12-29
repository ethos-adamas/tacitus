import { creaRitentiMessaggi } from '../ritentiMessaggi';
import type { UnknownAction } from '@reduxjs/toolkit';
import { creaConsegneAggiornamenti } from '../consegneAggiornamenti';
import type { GroupId } from '../../../domain/gruppi';
import type {
  MessaggioFissato,
  RiferimentoRisposta,
} from '../../../domain/messaggi';
import type { TacitusId } from '../../../domain/tacitusId';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import type { GestoreSessioniGruppo } from '../../../infrastructure/secure-session/sessioniGruppo';
import { LEGACY_DEVICE_ID } from '../../../infrastructure/secure-session/sessioniSicure';
import {
  requireIdentity,
  type ApplicationPorts,
} from '../../runtime/applicationPorts';
import type {
  messaggioGruppoCifratoRicevuto,
  pairwiseGruppoRicevuto,
} from '../../store/eventi';
import { prontezzaGruppoCambiata } from '../../store/gruppiSlice';
import type { RootState } from '../../store/rootReducer';
import {
  createSerialKeyedQueue,
  type SerialKeyedQueue,
} from '../serialKeyedQueue';

export const MISSING_KEY_REPAIR_COOLDOWN_MS = 10_000;

export type BufferedGroupFrame =
  | {
      tipo: 'pairwise';
      payload: ReturnType<typeof pairwiseGruppoRicevuto>['payload'];
    }
  | {
      tipo: 'messaggio';
      payload: ReturnType<typeof messaggioGruppoCifratoRicevuto>['payload'];
    };

export type SyncToken = { global: number; group: number };

export type PendingGroupSent = {
  groupId: GroupId;
  messageId: string;
  testo: string;
  rispostaA?: RiferimentoRisposta;
};

export type PendingGroupReaction = {
  groupId: GroupId;
  targetMessageId: string;
  autoreId: TacitusId;
  previousEmoji: string | null;
};

export type PendingGroupPin = {
  groupId: GroupId;
  targetMessageId: string;
  ownId: TacitusId;
  previousEntry: MessaggioFissato | undefined;
  evictedEntry: MessaggioFissato | undefined;
};

export type GruppiListenerContext = {
  sessioniGruppo: GestoreSessioniGruppo;
  relayAttivo: () => RelayCommands;
  ports: ApplicationPorts;
  pendingReconnectSync: Set<GroupId>;
  pendingReconnectFrames: Map<GroupId, BufferedGroupFrame[]>;
  pendingGroupSent: Map<string, PendingGroupSent>;
  pendingGroupReactions: Map<string, PendingGroupReaction>;
  pendingGroupPins: Map<string, PendingGroupPin>;
  ritenti: ReturnType<typeof creaRitentiMessaggi<GroupId>>;
  aggiornamenti: ReturnType<typeof creaConsegneAggiornamenti>;
  pairwiseQueue: SerialKeyedQueue;
  pendingPairwiseTasks: Map<string, number>;
  lastPairwiseRepairAt: Map<string, number>;
  lastHandshakeGraceAt: Map<string, number>;
  isDrainingOfflineQueue: () => boolean;
  setDrainingOfflineQueue: (value: boolean) => void;
  captureToken: (groupId: GroupId) => SyncToken;
  isTokenCurrent: (groupId: GroupId, token: SyncToken) => boolean;
  clearGroupSyncState: (groupId: GroupId) => void;
  clearAllGroupSyncState: () => void;
  enqueuePeerTask: (
    groupId: GroupId,
    peerId: TacitusId,
    fromDeviceId: string | undefined,
    task: () => Promise<void>,
  ) => Promise<void>;
  ownIdFromState: (state: RootState) => TacitusId;
  isOwnSiblingSender: (
    state: RootState,
    peerId: TacitusId,
    fromDeviceId?: string,
  ) => boolean;
  isActiveVerifiedPeer: (
    state: RootState,
    groupId: GroupId,
    peerId: TacitusId,
    fromDeviceId?: string,
  ) => { ok: true; nickname: string; isOwnSibling: boolean } | { ok: false };
  syncProntezza: (
    groupId: GroupId,
    state: RootState,
    pronto: boolean,
    dispatch: (action: UnknownAction) => unknown,
  ) => void;
  requireActiveGroup: (
    state: RootState,
    groupId: GroupId,
  ) => NonNullable<RootState['gruppi']['perGruppo'][GroupId]>;
};

export const createGruppiListenerContext = (
  sessioniGruppo: GestoreSessioniGruppo,
  relayAttivo: () => RelayCommands,
  ports: ApplicationPorts,
): GruppiListenerContext => {
  const pendingReconnectSync = new Set<GroupId>();
  const pendingReconnectFrames = new Map<GroupId, BufferedGroupFrame[]>();
  const pendingGroupSent = new Map<string, PendingGroupSent>();
  const pendingGroupReactions = new Map<string, PendingGroupReaction>();
  const pendingGroupPins = new Map<string, PendingGroupPin>();
  const aggiornamenti = creaConsegneAggiornamenti();
  const ritenti = creaRitentiMessaggi<GroupId>();
  const pairwiseQueue = createSerialKeyedQueue();
  const pendingPairwiseTasks = new Map<string, number>();
  const lastPairwiseRepairAt = new Map<string, number>();
  const lastHandshakeGraceAt = new Map<string, number>();
  const groupGenerations = new Map<GroupId, number>();
  const distributionTimers = new Map<GroupId, ReturnType<typeof setTimeout>>();
  let globalGeneration = 0;
  let drainingOfflineQueue = false;

  const ownIdFromState = (state: RootState): TacitusId =>
    state.identitaLocale?.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : requireIdentity(ports).tacitusId;

  const localDeviceIdSafe = (): string | undefined =>
    ports.getIdentity()?.deviceId;

  const isOwnSiblingSender = (
    state: RootState,
    peerId: TacitusId,
    fromDeviceId?: string,
  ): boolean => {
    if (peerId !== ownIdFromState(state)) return false;
    if (!fromDeviceId || fromDeviceId === LEGACY_DEVICE_ID) return false;
    const localDev = localDeviceIdSafe();
    return !localDev || fromDeviceId !== localDev;
  };

  const isActiveVerifiedPeer = (
    state: RootState,
    groupId: GroupId,
    peerId: TacitusId,
    fromDeviceId?: string,
  ): { ok: true; nickname: string; isOwnSibling: boolean } | { ok: false } => {
    const gruppo = state.gruppi.perGruppo[groupId];
    if (!gruppo || gruppo.stato !== 'attivo') return { ok: false };
    const ownId = ownIdFromState(state);
    const ownSibling = isOwnSiblingSender(state, peerId, fromDeviceId);
    if (peerId === ownId) {
      if (!ownSibling || !gruppo.membri[peerId]) return { ok: false };
      return {
        ok: true,
        nickname: gruppo.membri[peerId].nickname,
        isOwnSibling: true,
      };
    }
    if (state.relazioni?.blocchi?.[peerId]) return { ok: false };
    const member = gruppo.membri[peerId];
    const revoked = gruppo.revoche[peerId];
    if (!member || (revoked && revoked.epoca >= member.epoca)) {
      return { ok: false };
    }
    return { ok: true, nickname: member.nickname, isOwnSibling: false };
  };

  const captureToken = (groupId: GroupId): SyncToken => ({
    global: globalGeneration,
    group: groupGenerations.get(groupId) ?? 0,
  });

  const isTokenCurrent = (groupId: GroupId, token: SyncToken): boolean =>
    token.global === globalGeneration &&
    token.group === (groupGenerations.get(groupId) ?? 0);

  const clearGroupSyncState = (groupId: GroupId) => {
    clearTimeout(distributionTimers.get(groupId));
    distributionTimers.delete(groupId);
    aggiornamenti.azzera(groupId);
    ritenti.azzera(groupId);
    pendingReconnectSync.delete(groupId);
    pendingReconnectFrames.delete(groupId);
    pendingGroupSent.forEach((item, key) => {
      if (item.groupId === groupId) pendingGroupSent.delete(key);
    });
    pendingGroupReactions.forEach((item, key) => {
      if (item.groupId === groupId) pendingGroupReactions.delete(key);
    });
    pendingGroupPins.forEach((item, key) => {
      if (item.groupId === groupId) pendingGroupPins.delete(key);
    });
    const repairPrefix = `${groupId}:`;
    for (const key of Array.from(lastPairwiseRepairAt.keys())) {
      if (key.startsWith(repairPrefix)) lastPairwiseRepairAt.delete(key);
    }
    for (const key of Array.from(lastHandshakeGraceAt.keys())) {
      if (key.startsWith(repairPrefix)) lastHandshakeGraceAt.delete(key);
    }
    groupGenerations.set(groupId, (groupGenerations.get(groupId) ?? 0) + 1);
  };

  const clearAllGroupSyncState = () => {
    for (const timer of distributionTimers.values()) clearTimeout(timer);
    distributionTimers.clear();
    aggiornamenti.azzera();
    ritenti.azzera();
    pendingReconnectSync.clear();
    pendingReconnectFrames.clear();
    pendingGroupSent.clear();
    pendingGroupReactions.clear();
    pendingGroupPins.clear();
    lastPairwiseRepairAt.clear();
    lastHandshakeGraceAt.clear();
    globalGeneration += 1;
  };

  const enqueuePeerTask = (
    groupId: GroupId,
    peerId: TacitusId,
    fromDeviceId: string | undefined,
    task: () => Promise<void>,
  ) => {
    const key = `${groupId}:${peerId}:${fromDeviceId || LEGACY_DEVICE_ID}`;
    return pairwiseQueue.enqueue(key, task);
  };

  const syncProntezza = (
    groupId: GroupId,
    state: RootState,
    pronto: boolean,
    dispatch: (action: UnknownAction) => unknown,
  ) => {
    clearTimeout(distributionTimers.get(groupId));
    distributionTimers.delete(groupId);
    if (
      !pronto &&
      state.gruppi.perGruppo[groupId]?.stato === 'attivo' &&
      !pendingReconnectSync.has(groupId)
    ) {
      const attesa = sessioniGruppo.attesaDistribuzioneMs(groupId);
      if (attesa > 0) {
        distributionTimers.set(
          groupId,
          setTimeout(() => {
            distributionTimers.delete(groupId);
            if (
              !pendingReconnectSync.has(groupId) &&
              sessioniGruppo.pronto(groupId)
            ) {
              dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));
            }
          }, attesa),
        );
      }
    }
    if (Boolean(state.gruppi.prontiPerGruppo[groupId]) !== pronto) {
      dispatch(prontezzaGruppoCambiata({ groupId, pronto }));
    }
  };

  const requireActiveGroup = (state: RootState, groupId: GroupId) => {
    const gruppo = state.gruppi.perGruppo[groupId];
    if (!gruppo || gruppo.stato !== 'attivo') {
      throw new Error('Il gruppo non è attivo.');
    }
    return gruppo;
  };

  return {
    sessioniGruppo,
    relayAttivo,
    ports,
    pendingReconnectSync,
    pendingReconnectFrames,
    pendingGroupSent,
    pendingGroupReactions,
    pendingGroupPins,
    aggiornamenti,
    ritenti,
    pairwiseQueue,
    pendingPairwiseTasks,
    lastPairwiseRepairAt,
    lastHandshakeGraceAt,
    isDrainingOfflineQueue: () => drainingOfflineQueue,
    setDrainingOfflineQueue: value => {
      drainingOfflineQueue = value;
    },
    captureToken,
    isTokenCurrent,
    clearGroupSyncState,
    clearAllGroupSyncState,
    enqueuePeerTask,
    ownIdFromState,
    isOwnSiblingSender,
    isActiveVerifiedPeer,
    syncProntezza,
    requireActiveGroup,
  };
};

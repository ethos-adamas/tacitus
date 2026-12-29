import type { Conversazione } from '../../domain/conversazioni';
import type { ArchivioFotoProfilo } from '../../domain/fotoProfilo';
import {
  parseGroupId,
  type GroupId,
  type Gruppo,
  type MessaggioGruppo,
} from '../../domain/gruppi';
import type { Messaggio, MessaggioFissato } from '../../domain/messaggi';
import type {
  OutboxItem,
  PersistedChatArchiviate,
  PersistedChatFissate,
  PersistedDeviceSyncState,
  PersistedGroupSession,
  PersistedRelazioni,
  PersistedState,
  PreferenzeAlbum,
} from '../../domain/persistenza';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import type { LocalIdentity } from '../identity/localIdentityTypes';
import {
  invalidData,
  parsePersistedState,
  record,
  string,
} from './snapshotCodec';

export const PARTITION_SCHEMA_VERSION = 4 as const;
export const META_PARTITION_KEY = 'meta';
export const SAVED_PARTITION_KEY = 'saved';
export const PROFILE_PARTITION_KEY = 'profiles';

export const conversationPartitionKey = (tacitusId: TacitusId): string =>
  `conv:${tacitusId}`;

export const groupPartitionKey = (groupId: GroupId): string =>
  `group:${groupId}`;

export type PersistedConversationMeta = Omit<
  Conversazione,
  'messaggi' | 'rispostaInCorso'
>;

export type PersistedGroupMeta = Omit<Gruppo, 'messaggi' | 'rispostaInCorso'>;

export type PartitionedMetaRecord = {
  version: typeof PARTITION_SCHEMA_VERSION;
  hasProfiles?: boolean;
  profileDeliveries?: ArchivioFotoProfilo['consegne'];
  album?: PreferenzeAlbum;
  preferenzeChat?: PersistedState['preferenzeChat'];
  chatArchiviate?: PersistedChatArchiviate;
  chatFissate?: PersistedChatFissate;
  conversazioniMeta: Record<TacitusId, PersistedConversationMeta>;
  conversationIds: TacitusId[];
  gruppiMeta?: Record<GroupId, PersistedGroupMeta>;
  groupIds: GroupId[];
  hasSavedMessages: boolean;
  savedBozza?: string;
  savedMessaggiFissati?: MessaggioFissato[];
  outbox?: OutboxItem[];
  relazioni: PersistedRelazioni;
  sessioniSicure?: Record<string, string>;
  sessioniGruppo?: Record<GroupId, PersistedGroupSession>;
  syncDispositivi?: PersistedDeviceSyncState;
  nicknameUpdatedAt?: number;
};

export type PartitionedStateView = {
  meta: PartitionedMetaRecord;
  profiles?: PersistedState['fotoProfilo'];
  convMessages: Map<TacitusId, Messaggio[]>;
  groupMessages: Map<GroupId, MessaggioGruppo[]>;
  savedMessages: Messaggio[] | undefined;
  partitionKeys: Set<string>;
};

type TrackedMessageArray<T> = {
  ref: readonly T[];
  length: number;
};

export type SavedPartitionSnapshot = {
  profiles?: PersistedState['fotoProfilo'];
  database: IDBDatabase;
  tacitusId: TacitusId;
  storageKey: CryptoKey;
  lockKey: CryptoKey | undefined;
  meta: PartitionedMetaRecord;
  convMessages: Map<TacitusId, TrackedMessageArray<Messaggio>>;
  groupMessages: Map<GroupId, TrackedMessageArray<MessaggioGruppo>>;
  savedMessages: TrackedMessageArray<Messaggio> | undefined;
  partitionKeys: Set<string>;
};

export type DirtyPartitionDiff = {
  dirtyMeta: boolean;
  dirtyProfiles: boolean;
  dirtyConvIds: TacitusId[];
  dirtyGroupIds: GroupId[];
  dirtySaved: boolean;
  deletedKeys: string[];
};

export type ParsedPartitionedMeta = {
  rawMeta: Record<string, unknown>;
  conversazioniMeta: Record<string, unknown>;
  conversationIds: TacitusId[];
  gruppiMeta: Record<string, unknown> | undefined;
  groupIds: GroupId[];
  hasSavedMessages: boolean;
};

const extractConversationMeta = (
  conv: Conversazione,
): PersistedConversationMeta => ({
  tacitusId: conv.tacitusId,
  bozza: conv.bozza,
  nonLetti: conv.nonLetti,
  ...(conv.reazioniNelContatore
    ? { reazioniNelContatore: conv.reazioniNelContatore }
    : {}),
  ...(conv.reazioniNonLette && conv.reazioniNonLette.length > 0
    ? { reazioniNonLette: conv.reazioniNonLette }
    : {}),
  ...(conv.messaggiFissati && conv.messaggiFissati.length > 0
    ? { messaggiFissati: conv.messaggiFissati }
    : {}),
});

const extractGroupMeta = (group: Gruppo): PersistedGroupMeta => ({
  groupId: group.groupId,
  nome: group.nome,
  creatoreId: group.creatoreId,
  stato: group.stato,
  epocaCorrente: group.epocaCorrente,
  ...(group.ruoli ? { ruoli: group.ruoli } : {}),
  certificatoMembro: group.certificatoMembro,
  membri: group.membri,
  invitatiInAttesa: group.invitatiInAttesa,
  revoche: group.revoche,
  bozza: group.bozza,
  nonLetti: group.nonLetti,
  ...(group.reazioniNelContatore
    ? { reazioniNelContatore: group.reazioniNelContatore }
    : {}),
  ...(group.reazioniNonLette && group.reazioniNonLette.length > 0
    ? { reazioniNonLette: group.reazioniNonLette }
    : {}),
  ...(group.messaggiFissati && group.messaggiFissati.length > 0
    ? { messaggiFissati: group.messaggiFissati }
    : {}),
  ...(group.silenziatoFinoA !== undefined
    ? { silenziatoFinoA: group.silenziatoFinoA }
    : {}),
  ...(group.notificaMenzioniQuandoSilenziato !== undefined
    ? {
        notificaMenzioniQuandoSilenziato:
          group.notificaMenzioniQuandoSilenziato,
      }
    : {}),
  ...(group.creatoIl !== undefined ? { creatoIl: group.creatoIl } : {}),
});

export const extractPartitionedView = (
  state: PersistedState,
): PartitionedStateView => {
  const conversazioniMeta: Record<TacitusId, PersistedConversationMeta> = {};
  const conversationIds: TacitusId[] = [];
  const convMessages = new Map<TacitusId, Messaggio[]>();
  const partitionKeys = new Set<string>([META_PARTITION_KEY]);
  if (state.fotoProfilo) partitionKeys.add(PROFILE_PARTITION_KEY);

  for (const [rawId, conv] of Object.entries(
    state.conversazioni.perContatto,
  ) as Array<[TacitusId, Conversazione]>) {
    conversationIds.push(rawId);
    conversazioniMeta[rawId] = extractConversationMeta(conv);
    convMessages.set(rawId, conv.messaggi);
    partitionKeys.add(conversationPartitionKey(rawId));
  }

  let gruppiMeta: Record<GroupId, PersistedGroupMeta> | undefined;
  const groupIds: GroupId[] = [];
  const groupMessages = new Map<GroupId, MessaggioGruppo[]>();
  if (state.gruppi !== undefined) {
    gruppiMeta = {};
    for (const [rawGroupId, group] of Object.entries(
      state.gruppi.perGruppo,
    ) as Array<[GroupId, Gruppo]>) {
      groupIds.push(rawGroupId);
      gruppiMeta[rawGroupId] = extractGroupMeta(group);
      groupMessages.set(rawGroupId, group.messaggi);
      partitionKeys.add(groupPartitionKey(rawGroupId));
    }
  }

  const hasSavedMessages = state.messaggiSalvati !== undefined;
  const savedMessages = state.messaggiSalvati?.messaggi;
  if (hasSavedMessages) {
    partitionKeys.add(SAVED_PARTITION_KEY);
  }

  const meta: PartitionedMetaRecord = {
    version: PARTITION_SCHEMA_VERSION,
    ...(state.fotoProfilo
      ? { hasProfiles: true, profileDeliveries: state.fotoProfilo.consegne }
      : {}),
    ...(state.album !== undefined ? { album: state.album } : {}),
    ...(state.preferenzeChat !== undefined
      ? { preferenzeChat: state.preferenzeChat }
      : {}),
    ...(state.chatArchiviate !== undefined
      ? { chatArchiviate: state.chatArchiviate }
      : {}),
    ...(state.chatFissate !== undefined
      ? { chatFissate: state.chatFissate }
      : {}),
    conversazioniMeta,
    conversationIds,
    ...(gruppiMeta !== undefined ? { gruppiMeta } : {}),
    groupIds,
    hasSavedMessages,
    ...(state.messaggiSalvati !== undefined
      ? {
          savedBozza: state.messaggiSalvati.bozza,
          ...(state.messaggiSalvati.messaggiFissati?.length
            ? { savedMessaggiFissati: state.messaggiSalvati.messaggiFissati }
            : {}),
        }
      : {}),
    ...(state.outbox !== undefined ? { outbox: state.outbox } : {}),
    relazioni: state.relazioni,
    ...(state.sessioniSicure !== undefined
      ? { sessioniSicure: state.sessioniSicure }
      : {}),
    ...(state.sessioniGruppo !== undefined
      ? { sessioniGruppo: state.sessioniGruppo }
      : {}),
    ...(state.syncDispositivi !== undefined
      ? { syncDispositivi: state.syncDispositivi }
      : {}),
    ...(state.nicknameUpdatedAt !== undefined
      ? { nicknameUpdatedAt: state.nicknameUpdatedAt }
      : {}),
  };

  return {
    meta,
    profiles: state.fotoProfilo,
    convMessages,
    groupMessages,
    savedMessages,
    partitionKeys,
  };
};

export const createSavedPartitionSnapshot = (
  database: IDBDatabase,
  identity: LocalIdentity,
  lockKey: CryptoKey | undefined,
  view: PartitionedStateView,
): SavedPartitionSnapshot => {
  const convMessages = new Map<TacitusId, TrackedMessageArray<Messaggio>>();
  for (const [id, messaggi] of view.convMessages) {
    convMessages.set(id, { ref: messaggi, length: messaggi.length });
  }
  const groupMessages = new Map<
    GroupId,
    TrackedMessageArray<MessaggioGruppo>
  >();
  for (const [gid, messaggi] of view.groupMessages) {
    groupMessages.set(gid, { ref: messaggi, length: messaggi.length });
  }
  const savedMessages =
    view.savedMessages !== undefined
      ? { ref: view.savedMessages, length: view.savedMessages.length }
      : undefined;

  return {
    database,
    tacitusId: identity.tacitusId,
    storageKey: identity.storageKey,
    lockKey,
    meta: view.meta,
    profiles: view.profiles,
    convMessages,
    groupMessages,
    savedMessages,
    partitionKeys: new Set(view.partitionKeys),
  };
};

export const matchesSavedContext = (
  snapshot: SavedPartitionSnapshot | undefined,
  database: IDBDatabase,
  identity: LocalIdentity,
  lockKey: CryptoKey | undefined,
): snapshot is SavedPartitionSnapshot =>
  snapshot !== undefined &&
  snapshot.database === database &&
  snapshot.tacitusId === identity.tacitusId &&
  snapshot.storageKey === identity.storageKey &&
  snapshot.lockKey === lockKey;

const areStringArraysEqual = (
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const areStringRecordsEqual = (
  a: Readonly<Record<string, string>> | undefined,
  b: Readonly<Record<string, string>> | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) {
      return false;
    }
  }
  return true;
};

const areGroupSessionEqual = (
  a: PersistedGroupSession,
  b: PersistedGroupSession,
): boolean => {
  if (a === b) return true;
  if (a.senderKey !== b.senderKey) return false;
  if (!areStringRecordsEqual(a.pairwise, b.pairwise)) return false;
  if (!areStringRecordsEqual(a.distributedKeyIds, b.distributedKeyIds)) {
    return false;
  }
  if (!areStringArraysEqual(a.lastSyncedPeers, b.lastSyncedPeers)) {
    return false;
  }
  const sendersA = Object.keys(a.receiverKeys);
  const sendersB = Object.keys(b.receiverKeys);
  if (sendersA.length !== sendersB.length) return false;
  for (const sender of sendersA) {
    if (
      !Object.prototype.hasOwnProperty.call(b.receiverKeys, sender) ||
      !areStringRecordsEqual(a.receiverKeys[sender], b.receiverKeys[sender])
    ) {
      return false;
    }
  }
  return true;
};

const areGroupSessionsEqual = (
  a: Readonly<Record<GroupId, PersistedGroupSession>> | undefined,
  b: Readonly<Record<GroupId, PersistedGroupSession>> | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a) as GroupId[];
  const keysB = Object.keys(b) as GroupId[];
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (
      !Object.prototype.hasOwnProperty.call(b, key) ||
      !areGroupSessionEqual(a[key], b[key])
    ) {
      return false;
    }
  }
  return true;
};

const areSyncStatesEqual = (
  a: PersistedDeviceSyncState | undefined,
  b: PersistedDeviceSyncState | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.vettoreSync === b.vettoreSync &&
    a.minSeqPerOrigine === b.minSeqPerOrigine &&
    a.logSync === b.logSync &&
    a.hlc === b.hlc &&
    a.ultimoSyncIl === b.ultimoSyncIl
  );
};

const arePinnedMessagesEqual = (
  a: readonly MessaggioFissato[] | undefined,
  b: readonly MessaggioFissato[] | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].messageId !== b[i].messageId ||
      a[i].fissatoIl !== b[i].fissatoIl ||
      a[i].fissatoDa !== b[i].fissatoDa
    ) {
      return false;
    }
  }
  return true;
};

const areConversationMetasEqual = (
  a: Readonly<Record<TacitusId, PersistedConversationMeta>>,
  b: Readonly<Record<TacitusId, PersistedConversationMeta>>,
): boolean => {
  const keysA = Object.keys(a) as TacitusId[];
  const keysB = Object.keys(b) as TacitusId[];
  if (keysA.length !== keysB.length) return false;
  for (const id of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, id)) return false;
    const prev = a[id];
    const next = b[id];
    if (
      prev.tacitusId !== next.tacitusId ||
      prev.bozza !== next.bozza ||
      prev.nonLetti !== next.nonLetti ||
      prev.reazioniNelContatore !== next.reazioniNelContatore ||
      !areStringArraysEqual(prev.reazioniNonLette, next.reazioniNonLette) ||
      !arePinnedMessagesEqual(prev.messaggiFissati, next.messaggiFissati)
    ) {
      return false;
    }
  }
  return true;
};

const areGroupMetasEqual = (
  a: Readonly<Record<GroupId, PersistedGroupMeta>> | undefined,
  b: Readonly<Record<GroupId, PersistedGroupMeta>> | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a) as GroupId[];
  const keysB = Object.keys(b) as GroupId[];
  if (keysA.length !== keysB.length) return false;
  for (const gid of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, gid)) return false;
    const prev = a[gid];
    const next = b[gid];
    if (
      prev.groupId !== next.groupId ||
      prev.nome !== next.nome ||
      prev.creatoreId !== next.creatoreId ||
      prev.stato !== next.stato ||
      prev.epocaCorrente !== next.epocaCorrente ||
      prev.ruoli !== next.ruoli ||
      prev.certificatoMembro !== next.certificatoMembro ||
      prev.membri !== next.membri ||
      prev.invitatiInAttesa !== next.invitatiInAttesa ||
      prev.revoche !== next.revoche ||
      prev.bozza !== next.bozza ||
      prev.nonLetti !== next.nonLetti ||
      prev.reazioniNelContatore !== next.reazioniNelContatore ||
      prev.silenziatoFinoA !== next.silenziatoFinoA ||
      prev.notificaMenzioniQuandoSilenziato !==
        next.notificaMenzioniQuandoSilenziato ||
      prev.creatoIl !== next.creatoIl ||
      !areStringArraysEqual(prev.reazioniNonLette, next.reazioniNonLette) ||
      !arePinnedMessagesEqual(prev.messaggiFissati, next.messaggiFissati)
    ) {
      return false;
    }
  }
  return true;
};

const areChatFissateEqual = (
  a: PersistedChatFissate | undefined,
  b: PersistedChatFissate | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.aggiornatoIl === b.aggiornatoIl &&
    areStringArraysEqual(a.ordine, b.ordine)
  );
};

const areChatArchiviateEqual = (
  a: PersistedChatArchiviate | undefined,
  b: PersistedChatArchiviate | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.aggiornatoIl === b.aggiornatoIl &&
    a.rimuoviAllArrivoMessaggio === b.rimuoviAllArrivoMessaggio &&
    areStringArraysEqual(a.chiavi, b.chiavi)
  );
};

const isMetaUnchanged = (
  prev: PartitionedMetaRecord,
  next: PartitionedMetaRecord,
): boolean =>
  prev.album === next.album &&
  prev.hasProfiles === next.hasProfiles &&
  prev.profileDeliveries === next.profileDeliveries &&
  prev.preferenzeChat === next.preferenzeChat &&
  areChatArchiviateEqual(prev.chatArchiviate, next.chatArchiviate) &&
  areChatFissateEqual(prev.chatFissate, next.chatFissate) &&
  prev.outbox === next.outbox &&
  prev.nicknameUpdatedAt === next.nicknameUpdatedAt &&
  prev.hasSavedMessages === next.hasSavedMessages &&
  prev.savedBozza === next.savedBozza &&
  arePinnedMessagesEqual(
    prev.savedMessaggiFissati,
    next.savedMessaggiFissati,
  ) &&
  prev.relazioni.blocchi === next.relazioni.blocchi &&
  prev.relazioni.intenti === next.relazioni.intenti &&
  prev.relazioni.contatti === next.relazioni.contatti &&
  prev.relazioni.relazioni === next.relazioni.relazioni &&
  areSyncStatesEqual(prev.syncDispositivi, next.syncDispositivi) &&
  areStringRecordsEqual(prev.sessioniSicure, next.sessioniSicure) &&
  areGroupSessionsEqual(prev.sessioniGruppo, next.sessioniGruppo) &&
  areConversationMetasEqual(prev.conversazioniMeta, next.conversazioniMeta) &&
  areGroupMetasEqual(prev.gruppiMeta, next.gruppiMeta);

const profilesChanged = (
  prev?: ArchivioFotoProfilo,
  next?: ArchivioFotoProfilo,
): boolean => {
  if (!next || prev === next) return false;
  if (!prev || prev.dispositiviAbilitati !== next.dispositiviAbilitati)
    return true;
  if (prev.perIdentita === next.perIdentita) return false;
  const ids = Object.keys(next.perIdentita) as TacitusId[];
  return (
    ids.length !== Object.keys(prev.perIdentita).length ||
    ids.some(id => next.perIdentita[id] !== prev.perIdentita[id])
  );
};

export const diffDirtyPartitions = (
  previous: SavedPartitionSnapshot | undefined,
  nextView: PartitionedStateView,
  existingStoreKeys?: readonly IDBValidKey[],
): DirtyPartitionDiff => {
  if (!previous) {
    const deletedKeys: string[] = [];
    if (existingStoreKeys) {
      for (const rawKey of existingStoreKeys) {
        if (typeof rawKey === 'string' && !nextView.partitionKeys.has(rawKey)) {
          deletedKeys.push(rawKey);
        }
      }
    }
    return {
      dirtyMeta: true,
      dirtyProfiles: nextView.profiles !== undefined,
      dirtyConvIds: [...nextView.convMessages.keys()],
      dirtyGroupIds: [...nextView.groupMessages.keys()],
      dirtySaved: nextView.savedMessages !== undefined,
      deletedKeys,
    };
  }

  const dirtyMeta = !isMetaUnchanged(previous.meta, nextView.meta);
  const dirtyConvIds: TacitusId[] = [];
  for (const [id, messaggi] of nextView.convMessages) {
    const prevEntry = previous.convMessages.get(id);
    if (
      !prevEntry ||
      prevEntry.ref !== messaggi ||
      prevEntry.length !== messaggi.length
    ) {
      dirtyConvIds.push(id);
    }
  }

  const dirtyGroupIds: GroupId[] = [];
  for (const [gid, messaggi] of nextView.groupMessages) {
    const prevEntry = previous.groupMessages.get(gid);
    if (
      !prevEntry ||
      prevEntry.ref !== messaggi ||
      prevEntry.length !== messaggi.length
    ) {
      dirtyGroupIds.push(gid);
    }
  }

  const dirtySaved =
    nextView.savedMessages !== undefined &&
    (!previous.savedMessages ||
      previous.savedMessages.ref !== nextView.savedMessages ||
      previous.savedMessages.length !== nextView.savedMessages.length);

  const deletedKeys: string[] = [];
  for (const oldKey of previous.partitionKeys) {
    if (!nextView.partitionKeys.has(oldKey)) {
      deletedKeys.push(oldKey);
    }
  }

  return {
    dirtyMeta,
    dirtyProfiles: profilesChanged(previous.profiles, nextView.profiles),
    dirtyConvIds,
    dirtyGroupIds,
    dirtySaved,
    deletedKeys,
  };
};

const parseStrictTacitusId = (value: unknown): TacitusId => {
  try {
    return parseTacitusId(string(value));
  } catch {
    return invalidData();
  }
};

const parseStrictGroupId = (value: unknown): GroupId => {
  try {
    return parseGroupId(string(value));
  } catch {
    return invalidData();
  }
};

export const parsePartitionedMeta = (value: unknown): ParsedPartitionedMeta => {
  const rawMeta = record(value);
  if (rawMeta.version !== PARTITION_SCHEMA_VERSION) {
    return invalidData();
  }
  if (!Array.isArray(rawMeta.conversationIds)) return invalidData();
  const conversazioniMeta = record(rawMeta.conversazioniMeta);
  const seenConvIds = new Set<TacitusId>();
  const conversationIds: TacitusId[] = [];
  for (const rawId of rawMeta.conversationIds) {
    const id = parseStrictTacitusId(rawId);
    if (seenConvIds.has(id)) return invalidData();
    if (!Object.prototype.hasOwnProperty.call(conversazioniMeta, id)) {
      return invalidData();
    }
    seenConvIds.add(id);
    conversationIds.push(id);
  }
  if (Object.keys(conversazioniMeta).length !== conversationIds.length) {
    return invalidData();
  }

  if (!Array.isArray(rawMeta.groupIds)) return invalidData();
  const gruppiMeta =
    rawMeta.gruppiMeta !== undefined ? record(rawMeta.gruppiMeta) : undefined;
  const seenGroupIds = new Set<GroupId>();
  const groupIds: GroupId[] = [];
  for (const rawGroupId of rawMeta.groupIds) {
    const gid = parseStrictGroupId(rawGroupId);
    if (seenGroupIds.has(gid)) return invalidData();
    if (!gruppiMeta || !Object.prototype.hasOwnProperty.call(gruppiMeta, gid)) {
      return invalidData();
    }
    seenGroupIds.add(gid);
    groupIds.push(gid);
  }
  if (gruppiMeta && Object.keys(gruppiMeta).length !== groupIds.length) {
    return invalidData();
  }

  if (typeof rawMeta.hasSavedMessages !== 'boolean') {
    return invalidData();
  }
  if (
    !rawMeta.hasSavedMessages &&
    (rawMeta.savedBozza !== undefined ||
      rawMeta.savedMessaggiFissati !== undefined)
  ) {
    return invalidData();
  }

  return {
    rawMeta,
    conversazioniMeta,
    conversationIds,
    gruppiMeta,
    groupIds,
    hasSavedMessages: rawMeta.hasSavedMessages,
  };
};

export const reassemblePartitionedState = (
  parsedMeta: ParsedPartitionedMeta,
  partitions: ReadonlyMap<string, unknown>,
): PersistedState => {
  const perContatto: Record<string, Record<string, unknown>> = {};
  for (const id of parsedMeta.conversationIds) {
    const key = conversationPartitionKey(id);
    const rawPartition = partitions.get(key);
    if (rawPartition === undefined) return invalidData();
    const partition = record(rawPartition);
    if (
      partition.version !== PARTITION_SCHEMA_VERSION ||
      parseStrictTacitusId(partition.tacitusId) !== id ||
      !Array.isArray(partition.messaggi)
    ) {
      return invalidData();
    }
    const metaEntry = record(parsedMeta.conversazioniMeta[id]);
    if (metaEntry.messaggi !== undefined) return invalidData();
    perContatto[id] = {
      ...metaEntry,
      messaggi: partition.messaggi,
    };
  }

  let gruppi:
    { perGruppo: Record<string, Record<string, unknown>> } | undefined;
  if (parsedMeta.gruppiMeta !== undefined) {
    const perGruppo: Record<string, Record<string, unknown>> = {};
    for (const gid of parsedMeta.groupIds) {
      const key = groupPartitionKey(gid);
      const rawPartition = partitions.get(key);
      if (rawPartition === undefined) return invalidData();
      const partition = record(rawPartition);
      if (
        partition.version !== PARTITION_SCHEMA_VERSION ||
        parseStrictGroupId(partition.groupId) !== gid ||
        !Array.isArray(partition.messaggi)
      ) {
        return invalidData();
      }
      const metaEntry = record(parsedMeta.gruppiMeta[gid]);
      if (metaEntry.messaggi !== undefined) return invalidData();
      perGruppo[gid] = {
        ...metaEntry,
        messaggi: partition.messaggi,
      };
    }
    gruppi = { perGruppo };
  }

  let messaggiSalvati:
    | { bozza: unknown; messaggi: unknown[]; messaggiFissati?: unknown }
    | undefined;
  if (parsedMeta.hasSavedMessages) {
    const rawSaved = partitions.get(SAVED_PARTITION_KEY);
    if (rawSaved === undefined) return invalidData();
    const partition = record(rawSaved);
    if (
      partition.version !== PARTITION_SCHEMA_VERSION ||
      !Array.isArray(partition.messaggi)
    ) {
      return invalidData();
    }
    messaggiSalvati = {
      bozza: parsedMeta.rawMeta.savedBozza,
      messaggi: partition.messaggi,
      ...(parsedMeta.rawMeta.savedMessaggiFissati !== undefined
        ? { messaggiFissati: parsedMeta.rawMeta.savedMessaggiFissati }
        : {}),
    };
  }

  const profiles = partitions.get(PROFILE_PARTITION_KEY);
  const rawSnapshot: Record<string, unknown> = {
    ...(profiles && typeof profiles === 'object'
      ? {
          fotoProfilo: {
            ...profiles,
            consegne: parsedMeta.rawMeta.profileDeliveries,
          },
        }
      : {}),
    ...(parsedMeta.rawMeta.album !== undefined
      ? { album: parsedMeta.rawMeta.album }
      : {}),
    ...(parsedMeta.rawMeta.preferenzeChat !== undefined
      ? { preferenzeChat: parsedMeta.rawMeta.preferenzeChat }
      : {}),
    ...(parsedMeta.rawMeta.chatArchiviate !== undefined
      ? { chatArchiviate: parsedMeta.rawMeta.chatArchiviate }
      : {}),
    ...(parsedMeta.rawMeta.chatFissate !== undefined
      ? { chatFissate: parsedMeta.rawMeta.chatFissate }
      : {}),
    conversazioni: { perContatto },
    ...(gruppi !== undefined ? { gruppi } : {}),
    ...(messaggiSalvati !== undefined ? { messaggiSalvati } : {}),
    ...(parsedMeta.rawMeta.outbox !== undefined
      ? { outbox: parsedMeta.rawMeta.outbox }
      : {}),
    relazioni: parsedMeta.rawMeta.relazioni,
    ...(parsedMeta.rawMeta.sessioniSicure !== undefined
      ? { sessioniSicure: parsedMeta.rawMeta.sessioniSicure }
      : {}),
    ...(parsedMeta.rawMeta.sessioniGruppo !== undefined
      ? { sessioniGruppo: parsedMeta.rawMeta.sessioniGruppo }
      : {}),
    ...(parsedMeta.rawMeta.syncDispositivi !== undefined
      ? { syncDispositivi: parsedMeta.rawMeta.syncDispositivi }
      : {}),
    ...(parsedMeta.rawMeta.nicknameUpdatedAt !== undefined
      ? { nicknameUpdatedAt: parsedMeta.rawMeta.nicknameUpdatedAt }
      : {}),
  };

  return parsePersistedState(rawSnapshot);
};

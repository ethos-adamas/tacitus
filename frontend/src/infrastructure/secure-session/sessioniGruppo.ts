import {
  GroupReceiverKey,
  GroupSenderKey,
  PeerSession,
} from '../../generated/tacitus_protocol';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  identityDocument,
  sign,
  type LocalIdentity,
} from '../identity/identityProvider';
import {
  parseMessaggioDecifrato,
  type MessaggioDecifrato,
} from './sessioniSicure';

const MAX_RECEIVER_KEYS_PER_SENDER = 2;

export class ChiaveRicezioneGruppoAssenteError extends Error {
  constructor() {
    super('Chiave di ricezione del mittente assente.');
  }
}

export type PersistedGroupSession = {
  pairwise: Record<TacitusId, string>;
  senderKey?: string;
  distributedKeyIds: Record<TacitusId, string>;
  receiverKeys: Record<TacitusId, Record<string, string>>;
  lastSyncedPeers: TacitusId[];
};

type GroupSessionState = {
  pairwise: Map<TacitusId, PeerSession>;
  senderKey?: GroupSenderKey;
  distributedKeyIds: Map<TacitusId, string>;
  receiverKeys: Map<TacitusId, Map<string, GroupReceiverKey>>;
  lastSyncedPeers: Set<TacitusId>;
};

export type GestoreSessioniGruppo = {
  chiaveMittenteId: (groupId: GroupId) => string | undefined;
  cifraContenuto: (
    groupId: GroupId,
    contenuto: string,
    creatoIl: number,
    messageId?: string,
  ) => string;
  cifraMessaggio: (
    groupId: GroupId,
    testo: string,
    creatoIl: number,
    messageId?: string,
  ) => string;
  decifraMessaggio: (
    groupId: GroupId,
    senderId: TacitusId,
    body: string,
  ) => MessaggioDecifrato;
  eliminaGruppo: (groupId: GroupId) => void;
  eliminaTutti: () => void;
  esportaStati: () => Record<GroupId, PersistedGroupSession>;
  prontaPairwise: (groupId: GroupId, peerId: TacitusId) => boolean;
  pronto: (groupId: GroupId) => boolean;
  riceviPairwise: (
    identita: LocalIdentity,
    groupId: GroupId,
    fromId: TacitusId,
    kind: 'handshake' | 'sender_key',
    body: string,
  ) => Promise<{ prontaPairwise: boolean; pronto: boolean }>;
  riparaPairwise: (
    identita: LocalIdentity,
    groupId: GroupId,
    peerId: TacitusId,
  ) => boolean;
  ripristinaStati: (
    identita: LocalIdentity,
    stati: Record<GroupId, PersistedGroupSession>,
  ) => GroupId[];
  sincronizzaMembri: (
    identita: LocalIdentity,
    groupId: GroupId,
    membriVerificati: readonly TacitusId[],
  ) => boolean;
};

const extractEnvelopeKeyId = (body: string): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'header' in parsed &&
      typeof parsed.header === 'object' &&
      parsed.header !== null &&
      'key_id' in parsed.header &&
      typeof parsed.header.key_id === 'string'
    ) {
      return parsed.header.key_id;
    }
  } catch {
    return undefined;
  }
  return undefined;
};

export const createSessioniGruppo = (
  inviaPairwise: (
    groupId: GroupId,
    toId: TacitusId,
    kind: 'handshake' | 'sender_key',
    body: string,
  ) => void,
): GestoreSessioniGruppo => {
  const gruppi = new Map<GroupId, GroupSessionState>();

  const isReady = (state: GroupSessionState): boolean => {
    const keyId = state.senderKey?.keyId();
    if (!keyId) return false;
    for (const peerId of state.lastSyncedPeers) {
      if (state.distributedKeyIds.get(peerId) === keyId) return true;
    }
    return false;
  };

  const eliminaPeer = (state: GroupSessionState, peerId: TacitusId) => {
    state.pairwise.get(peerId)?.free();
    state.pairwise.delete(peerId);
    state.distributedKeyIds.delete(peerId);
    state.receiverKeys.get(peerId)?.forEach(key => key.free());
    state.receiverKeys.delete(peerId);
  };

  const eliminaGruppo = (groupId: GroupId) => {
    const state = gruppi.get(groupId);
    if (!state) return;
    state.pairwise.forEach(sessione => sessione.free());
    state.pairwise.clear();
    state.senderKey?.free();
    state.senderKey = undefined;
    state.distributedKeyIds.clear();
    state.receiverKeys.forEach(keys => keys.forEach(key => key.free()));
    state.receiverKeys.clear();
    state.lastSyncedPeers.clear();
    gruppi.delete(groupId);
  };

  const eliminaTutti = () => {
    Array.from(gruppi.keys()).forEach(eliminaGruppo);
  };

  const inviaHandshakeInUscita = (
    groupId: GroupId,
    peerId: TacitusId,
    sessione: PeerSession,
  ) => {
    const body = sessione.takeOutbound();
    if (body) inviaPairwise(groupId, peerId, 'handshake', body);
  };

  const distribuisciChiave = (
    groupId: GroupId,
    state: GroupSessionState,
    peerId: TacitusId,
  ) => {
    const senderKey = state.senderKey;
    const sessione = state.pairwise.get(peerId);
    if (!senderKey || !sessione?.ready) return;
    const keyId = senderKey.keyId();
    if (state.distributedKeyIds.get(peerId) === keyId) return;
    try {
      const body = sessione.encryptContent(
        senderKey.distributionJson(),
        BigInt(Date.now()),
      );
      inviaPairwise(groupId, peerId, 'sender_key', body);
      state.distributedKeyIds.set(peerId, keyId);
    } catch {
      return;
    }
  };

  const salvaReceiverKey = (
    state: GroupSessionState,
    senderId: TacitusId,
    nextKey: GroupReceiverKey,
  ) => {
    let senderMap = state.receiverKeys.get(senderId);
    if (!senderMap) {
      senderMap = new Map();
      state.receiverKeys.set(senderId, senderMap);
    }
    const keyId = nextKey.keyId();
    const existing = senderMap.get(keyId);
    if (existing) {
      if (nextKey.iteration <= existing.iteration) {
        nextKey.free();
        return;
      }
      existing.free();
      senderMap.set(keyId, nextKey);
      return;
    }
    if (senderMap.size >= MAX_RECEIVER_KEYS_PER_SENDER) {
      const oldestKeyId = senderMap.keys().next().value;
      if (oldestKeyId !== undefined) {
        senderMap.get(oldestKeyId)?.free();
        senderMap.delete(oldestKeyId);
      }
    }
    senderMap.set(keyId, nextKey);
  };

  const sincronizzaMembri = (
    identita: LocalIdentity,
    groupId: GroupId,
    membriOnline: readonly TacitusId[],
  ): boolean => {
    const nextSet = new Set(
      membriOnline.filter(peerId => peerId !== identita.tacitusId),
    );
    if (nextSet.size === 0 && !gruppi.has(groupId)) return false;

    let state = gruppi.get(groupId);
    if (!state) {
      state = {
        pairwise: new Map(),
        distributedKeyIds: new Map(),
        receiverKeys: new Map(),
        lastSyncedPeers: new Set(),
      };
      gruppi.set(groupId, state);
    }

    let membershipChanged = false;
    for (const prevPeer of Array.from(state.lastSyncedPeers)) {
      if (!nextSet.has(prevPeer)) {
        eliminaPeer(state, prevPeer);
        membershipChanged = true;
      }
    }
    for (const nextPeer of nextSet) {
      if (!state.lastSyncedPeers.has(nextPeer)) {
        membershipChanged = true;
      }
    }
    state.lastSyncedPeers = nextSet;

    if (nextSet.size === 0) {
      state.senderKey?.free();
      state.senderKey = undefined;
      state.distributedKeyIds.clear();
      return false;
    }

    if (membershipChanged || !state.senderKey) {
      state.senderKey?.free();
      state.senderKey = undefined;
      state.distributedKeyIds.clear();
      state.senderKey = new GroupSenderKey(groupId, identita.tacitusId);
    }

    for (const peerId of nextSet) {
      if (identita.tacitusId < peerId && !state.pairwise.has(peerId)) {
        try {
          const sessione = PeerSession.start(
            identityDocument(identita),
            peerId,
          );
          state.pairwise.set(peerId, sessione);
          inviaHandshakeInUscita(groupId, peerId, sessione);
        } catch {
          eliminaPeer(state, peerId);
          continue;
        }
      }
      distribuisciChiave(groupId, state, peerId);
    }

    return isReady(state);
  };

  const riceviPairwise = async (
    identita: LocalIdentity,
    groupId: GroupId,
    fromId: TacitusId,
    kind: 'handshake' | 'sender_key',
    body: string,
  ): Promise<{ prontaPairwise: boolean; pronto: boolean }> => {
    const state = gruppi.get(groupId);
    if (!state || !state.lastSyncedPeers.has(fromId)) {
      throw new Error('Membro del Gruppo non autorizzato.');
    }

    if (kind === 'sender_key') {
      const sessione = state.pairwise.get(fromId);
      if (!sessione?.ready) {
        throw new Error('Sessione sicura di gruppo assente.');
      }
      const decrypted = parseMessaggioDecifrato(sessione.decrypt(body));
      if (!decrypted.content) {
        throw new Error('Distribuzione chiave mittente non valida.');
      }
      const receiverKey = GroupReceiverKey.fromDistributionJson(
        groupId,
        fromId,
        decrypted.content,
      );
      salvaReceiverKey(state, fromId, receiverKey);
      return { prontaPairwise: true, pronto: isReady(state) };
    }

    const existing = state.pairwise.get(fromId);
    const wasReady = existing?.ready === true;
    let sessione = existing;
    let shouldCleanupOnFailure = false;
    try {
      const parsed: unknown = JSON.parse(body);
      const isOffer =
        typeof parsed === 'object' &&
        parsed !== null &&
        'type' in parsed &&
        parsed.type === 'offer';
      if (isOffer) {
        if (existing && !wasReady && fromId >= identita.tacitusId) {
          return { prontaPairwise: false, pronto: isReady(state) };
        }
        const nextSessione = PeerSession.answer(
          identityDocument(identita),
          fromId,
          body,
        );
        existing?.free();
        state.distributedKeyIds.delete(fromId);
        sessione = nextSessione;
        state.pairwise.set(fromId, sessione);
        shouldCleanupOnFailure = true;
      } else if (!sessione) {
        throw new Error('Offerta di handshake inattesa.');
      } else if (wasReady) {
        throw new Error('Frame di handshake inatteso su sessione pronta.');
      } else {
        shouldCleanupOnFailure = true;
        sessione.receiveHandshake(body);
      }

      const payload = sessione.signaturePayload();
      if (payload) {
        const signature = await sign(identita, payload);
        if (
          gruppi.get(groupId) !== state ||
          state.pairwise.get(fromId) !== sessione ||
          !state.lastSyncedPeers.has(fromId)
        ) {
          return { prontaPairwise: false, pronto: isReady(state) };
        }
        sessione.completeSignature(signature);
      }

      inviaHandshakeInUscita(groupId, fromId, sessione);
      if (sessione.ready) {
        distribuisciChiave(groupId, state, fromId);
      }
      return { prontaPairwise: sessione.ready, pronto: isReady(state) };
    } catch (reason) {
      if (
        shouldCleanupOnFailure &&
        gruppi.get(groupId) === state &&
        state.pairwise.get(fromId) === sessione
      ) {
        sessione?.free();
        state.pairwise.delete(fromId);
        state.distributedKeyIds.delete(fromId);
      }
      throw reason;
    }
  };

  const pronto = (groupId: GroupId): boolean => {
    const state = gruppi.get(groupId);
    return state ? isReady(state) : false;
  };

  const prontaPairwise = (groupId: GroupId, peerId: TacitusId): boolean =>
    gruppi.get(groupId)?.pairwise.get(peerId)?.ready === true;

  const riparaPairwise = (
    identita: LocalIdentity,
    groupId: GroupId,
    peerId: TacitusId,
  ): boolean => {
    const state = gruppi.get(groupId);
    if (!state || !state.lastSyncedPeers.has(peerId)) return false;
    if (state.pairwise.has(peerId)) return false;
    try {
      const sessione = PeerSession.start(identityDocument(identita), peerId);
      state.pairwise.set(peerId, sessione);
      inviaHandshakeInUscita(groupId, peerId, sessione);
      return true;
    } catch {
      state.pairwise.get(peerId)?.free();
      state.pairwise.delete(peerId);
      return false;
    }
  };

  const esportaStati = (): Record<GroupId, PersistedGroupSession> => {
    const result: Record<GroupId, PersistedGroupSession> = {};
    gruppi.forEach((state, groupId) => {
      const pairwise: Record<TacitusId, string> = {};
      state.pairwise.forEach((sessione, peerId) => {
        if (!sessione.ready) return;
        try {
          pairwise[peerId] = sessione.exportStateJson();
        } catch {
          return;
        }
      });
      let senderKey: string | undefined;
      if (state.senderKey) {
        try {
          senderKey = state.senderKey.exportStateJson();
        } catch {
          senderKey = undefined;
        }
      }
      const distributedKeyIds: Record<TacitusId, string> = {};
      const activeKeyId = state.senderKey?.keyId();
      if (activeKeyId) {
        state.distributedKeyIds.forEach((keyId, peerId) => {
          if (keyId === activeKeyId) {
            distributedKeyIds[peerId] = keyId;
          }
        });
      }
      const receiverKeys: Record<TacitusId, Record<string, string>> = {};
      state.receiverKeys.forEach((keyMap, senderId) => {
        const exportedMap: Record<string, string> = {};
        keyMap.forEach((receiverKey, keyId) => {
          try {
            exportedMap[keyId] = receiverKey.exportStateJson();
          } catch {
            return;
          }
        });
        if (Object.keys(exportedMap).length > 0) {
          receiverKeys[senderId] = exportedMap;
        }
      });
      result[groupId] = {
        pairwise,
        ...(senderKey !== undefined ? { senderKey } : {}),
        distributedKeyIds,
        receiverKeys,
        lastSyncedPeers: Array.from(state.lastSyncedPeers),
      };
    });
    return result;
  };

  const ripristinaStati = (
    identita: LocalIdentity,
    stati: Record<GroupId, PersistedGroupSession>,
  ): GroupId[] => {
    eliminaTutti();
    const readyGroups: GroupId[] = [];
    Object.entries(stati).forEach(([rawGroupId, entry]) => {
      const groupId = rawGroupId as GroupId;
      const state: GroupSessionState = {
        pairwise: new Map(),
        distributedKeyIds: new Map(),
        receiverKeys: new Map(),
        lastSyncedPeers: new Set(
          entry.lastSyncedPeers.filter(id => id !== identita.tacitusId),
        ),
      };
      Object.entries(entry.pairwise).forEach(([rawPeerId, json]) => {
        const peerId = rawPeerId as TacitusId;
        if (!state.lastSyncedPeers.has(peerId)) return;
        try {
          const sessione = PeerSession.importStateJson(
            identityDocument(identita),
            peerId,
            json,
          );
          if (sessione.ready) {
            state.pairwise.set(peerId, sessione);
          } else {
            sessione.free();
          }
        } catch {
          return;
        }
      });
      if (entry.senderKey !== undefined) {
        try {
          state.senderKey = GroupSenderKey.importStateJson(
            groupId,
            identita.tacitusId,
            entry.senderKey,
          );
        } catch {
          state.senderKey = undefined;
        }
      }
      const activeKeyId = state.senderKey?.keyId();
      if (activeKeyId) {
        Object.entries(entry.distributedKeyIds).forEach(
          ([rawPeerId, keyId]) => {
            const peerId = rawPeerId as TacitusId;
            if (state.lastSyncedPeers.has(peerId) && keyId === activeKeyId) {
              state.distributedKeyIds.set(peerId, keyId);
            }
          },
        );
      }
      Object.entries(entry.receiverKeys).forEach(([rawSenderId, keyMap]) => {
        const senderId = rawSenderId as TacitusId;
        if (!state.lastSyncedPeers.has(senderId)) return;
        Object.values(keyMap).forEach(json => {
          try {
            const receiverKey = GroupReceiverKey.importStateJson(
              groupId,
              senderId,
              json,
            );
            salvaReceiverKey(state, senderId, receiverKey);
          } catch {
            return;
          }
        });
      });
      gruppi.set(groupId, state);
      if (isReady(state)) {
        readyGroups.push(groupId);
      }
    });
    return readyGroups;
  };

  const chiaveMittenteId = (groupId: GroupId): string | undefined =>
    gruppi.get(groupId)?.senderKey?.keyId();

  const requireReadySenderKey = (groupId: GroupId): GroupSenderKey => {
    const state = gruppi.get(groupId);
    if (!state?.senderKey || !isReady(state)) {
      throw new Error('Nessun altro membro pronto a ricevere nel Gruppo.');
    }
    return state.senderKey;
  };

  const cifraMessaggio = (
    groupId: GroupId,
    testo: string,
    creatoIl: number,
    messageId?: string,
  ): string => {
    const senderKey = requireReadySenderKey(groupId);
    return messageId !== undefined
      ? senderKey.encryptWithId(testo, BigInt(creatoIl), messageId)
      : senderKey.encrypt(testo, BigInt(creatoIl));
  };

  const cifraContenuto = (
    groupId: GroupId,
    contenuto: string,
    creatoIl: number,
    messageId?: string,
  ): string => {
    const senderKey = requireReadySenderKey(groupId);
    return messageId !== undefined
      ? senderKey.encryptContentWithId(contenuto, BigInt(creatoIl), messageId)
      : senderKey.encryptContent(contenuto, BigInt(creatoIl));
  };

  const decifraMessaggio = (
    groupId: GroupId,
    senderId: TacitusId,
    body: string,
  ): MessaggioDecifrato => {
    const senderKeys = gruppi.get(groupId)?.receiverKeys.get(senderId);
    const keyId = extractEnvelopeKeyId(body);
    const receiverKey = keyId ? senderKeys?.get(keyId) : undefined;
    if (!receiverKey) {
      throw new ChiaveRicezioneGruppoAssenteError();
    }
    return parseMessaggioDecifrato(receiverKey.decrypt(body));
  };

  return {
    chiaveMittenteId,
    cifraContenuto,
    cifraMessaggio,
    decifraMessaggio,
    eliminaGruppo,
    eliminaTutti,
    esportaStati,
    prontaPairwise,
    pronto,
    riceviPairwise,
    riparaPairwise,
    ripristinaStati,
    sincronizzaMembri,
  };
};

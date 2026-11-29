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

type GroupSessionState = {
  pairwise: Map<TacitusId, PeerSession>;
  senderKey?: GroupSenderKey;
  distributedKeyIds: Map<TacitusId, string>;
  receiverKeys: Map<TacitusId, Map<string, GroupReceiverKey>>;
  lastSyncedPeers: Set<TacitusId>;
};

export type GestoreSessioniGruppo = {
  chiaveMittenteId: (groupId: GroupId) => string | undefined;
  cifraMessaggio: (groupId: GroupId, testo: string, creatoIl: number) => string;
  decifraMessaggio: (
    groupId: GroupId,
    senderId: TacitusId,
    body: string,
  ) => MessaggioDecifrato;
  eliminaGruppo: (groupId: GroupId) => void;
  eliminaTutti: () => void;
  pronto: (groupId: GroupId) => boolean;
  riceviPairwise: (
    identita: LocalIdentity,
    groupId: GroupId,
    fromId: TacitusId,
    kind: 'handshake' | 'sender_key',
    body: string,
  ) => Promise<{ prontaPairwise: boolean; pronto: boolean }>;
  sincronizzaMembri: (
    identita: LocalIdentity,
    groupId: GroupId,
    membriOnline: readonly TacitusId[],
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
      state.senderKey = new GroupSenderKey(groupId, identita.tacitusId);
      state.distributedKeyIds.clear();
    }

    for (const peerId of nextSet) {
      if (identita.tacitusId < peerId && !state.pairwise.has(peerId)) {
        const sessione = PeerSession.start(identityDocument(identita), peerId);
        state.pairwise.set(peerId, sessione);
        try {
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
      throw new Error('Membro del Gruppo non presente online.');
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
        if (fromId >= identita.tacitusId) {
          throw new Error('Offerta di handshake inattesa.');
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

  const chiaveMittenteId = (groupId: GroupId): string | undefined =>
    gruppi.get(groupId)?.senderKey?.keyId();

  const cifraMessaggio = (
    groupId: GroupId,
    testo: string,
    creatoIl: number,
  ): string => {
    const state = gruppi.get(groupId);
    if (!state?.senderKey || !isReady(state)) {
      throw new Error('Nessun altro membro pronto a ricevere nel Gruppo.');
    }
    return state.senderKey.encrypt(testo, BigInt(creatoIl));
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
      throw new Error('Chiave di ricezione del mittente assente.');
    }
    return parseMessaggioDecifrato(receiverKey.decrypt(body));
  };

  return {
    chiaveMittenteId,
    cifraMessaggio,
    decifraMessaggio,
    eliminaGruppo,
    eliminaTutti,
    pronto,
    riceviPairwise,
    sincronizzaMembri,
  };
};

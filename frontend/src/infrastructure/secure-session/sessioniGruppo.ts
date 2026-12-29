import {
  GroupReceiverKey,
  GroupSenderKey,
  PeerSession,
} from '../protocol/protocolAdapter';
import type { PersistedGroupSession } from '../../domain/persistenza';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  base64UrlDecodedByteLength,
  fromBase64Url,
  toBase64Url,
} from '../encoding/base64Url';
import {
  identityDocument,
  sign,
  type LocalIdentity,
} from '../identity/identityProvider';
import {
  createMonotonicTimestampGenerator,
  createReplayGuard,
  decapsulateHybridAesGcmKey,
  encapsulateHybridAesGcmKey,
  generateHandshakeNonce,
  generateHybridKemPair,
  isValidHybridKemCtB64,
  isValidHybridKemEkB64,
  isValidHybridSignatureB64,
  openAesGcmBytes,
  sealAesGcmBytes,
  verifyHybridIdentitySignature,
  type ReplayGuard,
} from '../security/signedEcdhChannel';
import {
  LEGACY_DEVICE_ID,
  compositePeerPrefix,
  formatCompositePeerKey,
  formatPersistedPeerKey,
  parseCompositePeerKey,
} from './compositePeerKey';
import {
  parseMessaggioDecifrato,
  type MessaggioDecifrato,
} from './sessioniSicure';

const MAX_RECEIVER_KEYS_PER_SENDER = 2;
const MAX_PENDING_SIBLING_OFFERS = 4;
const PAIRWISE_STALL_TIMEOUT_MS = 5_000;
const MIN_SIGMA_HANDSHAKE_CIPHERTEXT_BYTES = 5_400;

export class ChiaveRicezioneGruppoAssenteError extends Error {
  constructor() {
    super('Chiave di ricezione del mittente assente.');
    this.name = 'ChiaveRicezioneGruppoAssenteError';
  }
}

export class PairwiseChannelNotReadyError extends Error {
  constructor(message = 'Connessione sicura del gruppo non pronta.') {
    super(message);
    this.name = 'PairwiseChannelNotReadyError';
  }
}

export class StalePairwiseFrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StalePairwiseFrameError';
  }
}

export type { PersistedGroupSession };

type PendingSiblingOffer = {
  skB64: string;
  ekB64: string;
  timestamp: number;
  createdAt: number;
};

type SiblingPairwiseSession = {
  ready: boolean;
  initiating: boolean;
  startedAt?: number;
  lastOfferSentAt?: number;
  pendingOffers: Map<string, PendingSiblingOffer>;
  activeOfferTimestamp?: number;
  peerOfferTimestamp?: number;
  peerEphKemEkB64?: string;
  aesKey?: CryptoKey;
  previousAesKey?: CryptoKey;
  previousAesKeyExpiresAt?: number;
};

type ExpectedPeerHandshake = {
  sessionId: string;
  expectedType: 'response' | 'confirm';
};

type GroupSessionState = {
  ownId?: TacitusId;
  ownDeviceId?: string;
  pairwise: Map<string, PeerSession>;
  pairwiseStartedAt: Map<string, number>;
  pairwiseExpectedHandshake: Map<string, ExpectedPeerHandshake>;
  siblingPairwise: Map<string, SiblingPairwiseSession>;
  siblingReplayGuard: ReplayGuard;
  senderKey?: GroupSenderKey;
  onlineRemoteDevices: Set<string>;
  distributionDeadline?: number;
  distributedKeyIds: Map<string, string>;
  receiverKeys: Map<string, Map<string, GroupReceiverKey>>;
  lastSyncedPeers: Set<TacitusId>;
};

const SIBLING_KEY_SALT = new TextEncoder().encode(
  'tacitus/group-sibling-key/v5',
);

const encodeUtf8 = (value: string): Uint8Array =>
  new TextEncoder().encode(value);

const siblingOfferPayload = (
  tacitusId: TacitusId,
  groupId: GroupId,
  fromDeviceId: string,
  toDeviceId: string,
  ephKemEkB64: string,
  handshakeNonce: string,
  sessionTimestamp: number,
): Uint8Array =>
  encodeUtf8(
    `tacitus/group-sibling/offer/v5|${tacitusId}|${groupId}|${fromDeviceId}|${toDeviceId}|${ephKemEkB64}|${handshakeNonce}|${sessionTimestamp}`,
  );

const siblingAnswerPayload = (
  tacitusId: TacitusId,
  groupId: GroupId,
  fromDeviceId: string,
  toDeviceId: string,
  ephKemCtB64: string,
  peerEphKemEkB64: string,
  answerNonce: string,
  offerNonce: string,
): Uint8Array =>
  encodeUtf8(
    `tacitus/group-sibling/answer/v5|${tacitusId}|${groupId}|${fromDeviceId}|${toDeviceId}|${ephKemCtB64}|${peerEphKemEkB64}|${answerNonce}|${offerNonce}`,
  );

const siblingSenderKeyAad = (
  tacitusId: TacitusId,
  groupId: GroupId,
  fromDeviceId: string,
  toDeviceId: string,
): Uint8Array =>
  encodeUtf8(
    `tacitus/group-sibling-sk/v5|${tacitusId}|${groupId}|${fromDeviceId}|${toDeviceId}`,
  );

const siblingCallSignalAad = (
  tacitusId: TacitusId,
  groupId: GroupId,
  senderDeviceId: string,
  receiverDeviceId: string,
): Uint8Array =>
  encodeUtf8(
    `tacitus/group-sibling-call-signal/v1|${tacitusId}|${groupId}|${senderDeviceId}|${receiverDeviceId}`,
  );

const verifyOwnIdentitySignature = (
  ownPublicKey: Uint8Array,
  payload: Uint8Array,
  signatureB64: string,
): boolean => {
  try {
    return verifyHybridIdentitySignature(
      ownPublicKey,
      payload,
      fromBase64Url(signatureB64),
    );
  } catch {
    return false;
  }
};

const siblingHkdfInfo = (params: {
  tacitusId: TacitusId;
  groupId: GroupId;
  ownDeviceId: string;
  peerDeviceId: string;
  offerNonce: string;
  answerNonce: string;
}): Uint8Array => {
  const pair = [params.ownDeviceId, params.peerDeviceId].sort().join('|');
  return encodeUtf8(
    `tacitus/group-sibling-aes/v5|${params.tacitusId}|${params.groupId}|${pair}|${params.offerNonce}|${params.answerNonce}`,
  );
};

export type GestoreSessioniGruppo = {
  attesaDistribuzioneMs: (groupId: GroupId) => number;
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
  cifraSegnalePairwise: (
    groupId: GroupId,
    peerId: TacitusId,
    payload: string,
    deviceId?: string,
  ) => string | Promise<string>;
  decifraMessaggio: (
    groupId: GroupId,
    senderId: TacitusId,
    body: string,
    fromDeviceId?: string,
  ) => MessaggioDecifrato;
  decifraSegnalePairwise: (
    groupId: GroupId,
    peerId: TacitusId,
    body: string,
    deviceId?: string,
  ) => string | Promise<string>;
  eliminaGruppo: (groupId: GroupId) => void;
  eliminaTutti: () => void;
  esportaStati: () => Record<GroupId, PersistedGroupSession>;
  prontaPairwise: (
    groupId: GroupId,
    peerId: TacitusId,
    deviceId?: string,
  ) => boolean;
  pronto: (groupId: GroupId) => boolean;
  riceviPairwise: (
    identita: LocalIdentity,
    groupId: GroupId,
    fromId: TacitusId,
    kind: 'handshake' | 'sender_key',
    body: string,
    fromDeviceId?: string,
  ) => Promise<{ prontaPairwise: boolean; pronto: boolean }>;
  riparaPairwise: (
    identita: LocalIdentity,
    groupId: GroupId,
    peerId: TacitusId,
    deviceId?: string,
    force?: boolean,
  ) => boolean;
  ripristinaStati: (
    identita: LocalIdentity,
    stati: Record<GroupId, PersistedGroupSession>,
  ) => GroupId[];
  sincronizzaMembri: (
    identita: LocalIdentity,
    groupId: GroupId,
    membriVerificati: readonly TacitusId[],
    onlineDevicesByMember?: Readonly<Record<TacitusId, readonly string[]>>,
    knownOwnSiblingDevices?: readonly string[],
    deferInitialPairwisePeers?: ReadonlySet<TacitusId>,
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

const isValidBase64UrlLength = (
  value: unknown,
  length: number,
  exact = true,
): value is string => {
  if (typeof value !== 'string') return false;
  const decodedLength = base64UrlDecodedByteLength(value);
  if (decodedLength === undefined) return false;
  return exact ? decodedLength === length : decodedLength >= length;
};

const extractPeerHandshakeSessionId = (body: string): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'session_id' in parsed &&
      isValidBase64UrlLength(parsed.session_id, 16, true)
    ) {
      return parsed.session_id;
    }
  } catch {
    return undefined;
  }
  return undefined;
};

const isStructurallyValidPeerHandshakeReply = (
  parsed: unknown,
): parsed is { type: 'response' | 'confirm'; session_id: string } => {
  if (typeof parsed !== 'object' || parsed === null) return false;
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).length !== 6) return false;
  if (
    !isValidBase64UrlLength(record.session_id, 16, true) ||
    !isValidBase64UrlLength(record.nonce, 12, true) ||
    !isValidBase64UrlLength(
      record.ciphertext,
      MIN_SIGMA_HANDSHAKE_CIPHERTEXT_BYTES,
      false,
    )
  ) {
    return false;
  }
  if (record.type === 'response') {
    return (
      typeof record.hybrid_kem_ct === 'string' &&
      base64UrlDecodedByteLength(record.hybrid_kem_ct) !== undefined &&
      isValidHybridKemCtB64(record.hybrid_kem_ct) &&
      typeof record.responder_ratchet_ek === 'string' &&
      base64UrlDecodedByteLength(record.responder_ratchet_ek) !== undefined &&
      isValidHybridKemEkB64(record.responder_ratchet_ek)
    );
  }
  if (record.type === 'confirm') {
    return (
      typeof record.initiator_ratchet_ct === 'string' &&
      base64UrlDecodedByteLength(record.initiator_ratchet_ct) !== undefined &&
      isValidHybridKemCtB64(record.initiator_ratchet_ct) &&
      typeof record.initiator_next_ek === 'string' &&
      base64UrlDecodedByteLength(record.initiator_next_ek) !== undefined &&
      isValidHybridKemEkB64(record.initiator_next_ek)
    );
  }
  return false;
};

const pruneExpiredPendingSiblingOffers = (
  session: SiblingPairwiseSession,
  now = Date.now(),
): void => {
  for (const [nonce, offer] of Array.from(session.pendingOffers.entries())) {
    if (
      now - offer.createdAt > PAIRWISE_STALL_TIMEOUT_MS ||
      (session.ready &&
        session.activeOfferTimestamp !== undefined &&
        offer.timestamp <= session.activeOfferTimestamp)
    ) {
      session.pendingOffers.delete(nonce);
    }
  }
};

const recordPendingSiblingOffer = (
  session: SiblingPairwiseSession,
  offerNonce: string,
  entry: PendingSiblingOffer,
): void => {
  pruneExpiredPendingSiblingOffers(session, entry.createdAt);
  session.pendingOffers.set(offerNonce, entry);
  while (session.pendingOffers.size > MAX_PENDING_SIBLING_OFFERS) {
    const oldestNonce = session.pendingOffers.keys().next().value;
    if (oldestNonce === undefined) break;
    session.pendingOffers.delete(oldestNonce);
  }
};

export const createSessioniGruppo = (
  inviaPairwise: (
    groupId: GroupId,
    toId: TacitusId,
    kind: 'handshake' | 'sender_key',
    body: string,
    toDeviceId?: string,
  ) => void,
): GestoreSessioniGruppo => {
  const gruppi = new Map<GroupId, GroupSessionState>();
  const siblingOfferTimestamps = createMonotonicTimestampGenerator();

  const attesaDistribuzioneMs = (groupId: GroupId): number =>
    Math.max(0, (gruppi.get(groupId)?.distributionDeadline ?? 0) - Date.now());

  const isReady = (state: GroupSessionState): boolean => {
    const keyId = state.senderKey?.keyId();
    if (!keyId) return false;
    // Una distribuzione successiva al primo invio non può aprire i messaggi precedenti.
    if (
      state.distributionDeadline !== undefined &&
      Date.now() < state.distributionDeadline
    ) {
      for (const device of state.onlineRemoteDevices) {
        if (state.distributedKeyIds.get(device) !== keyId) return false;
      }
    }
    // Anche a scadenza serve una distribuzione riuscita su un canale remoto verificato.
    for (const [key, distributedKeyId] of state.distributedKeyIds.entries()) {
      if (
        state.ownId &&
        (key.startsWith(compositePeerPrefix(state.ownId)) ||
          key === state.ownId)
      ) {
        continue;
      }
      if (distributedKeyId === keyId) return true;
    }
    return false;
  };

  const eliminaPeerDevice = (state: GroupSessionState, targetKey: string) => {
    state.pairwise.get(targetKey)?.free();
    state.pairwise.delete(targetKey);
    state.pairwiseStartedAt.delete(targetKey);
    state.pairwiseExpectedHandshake.delete(targetKey);
    const parsed = parseCompositePeerKey(targetKey);
    if (parsed.peerId === state.ownId) {
      state.siblingPairwise.delete(parsed.deviceId);
    }
    state.distributedKeyIds.delete(targetKey);
    state.receiverKeys.get(targetKey)?.forEach(key => key.free());
    state.receiverKeys.delete(targetKey);
  };

  const eliminaPeer = (state: GroupSessionState, peerId: TacitusId) => {
    const prefix = compositePeerPrefix(peerId);
    for (const key of Array.from(state.pairwise.keys())) {
      if (key.startsWith(prefix)) {
        state.pairwise.get(key)?.free();
        state.pairwise.delete(key);
        state.pairwiseStartedAt.delete(key);
        state.pairwiseExpectedHandshake.delete(key);
      }
    }
    for (const key of Array.from(state.distributedKeyIds.keys())) {
      if (key.startsWith(prefix)) {
        state.distributedKeyIds.delete(key);
      }
    }
    for (const key of Array.from(state.receiverKeys.keys())) {
      if (key.startsWith(prefix)) {
        state.receiverKeys.get(key)?.forEach(rxKey => rxKey.free());
        state.receiverKeys.delete(key);
      }
    }
  };

  const eliminaGruppo = (groupId: GroupId) => {
    const state = gruppi.get(groupId);
    if (!state) return;
    state.pairwise.forEach(sessione => sessione.free());
    state.pairwise.clear();
    state.pairwiseStartedAt.clear();
    state.pairwiseExpectedHandshake.clear();
    state.siblingPairwise.clear();
    state.siblingReplayGuard.clear();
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

  const sendPairwiseToDevice = (
    groupId: GroupId,
    peerId: TacitusId,
    deviceId: string,
    kind: 'handshake' | 'sender_key',
    body: string,
  ) => {
    if (deviceId !== LEGACY_DEVICE_ID) {
      inviaPairwise(groupId, peerId, kind, body, deviceId);
    } else {
      inviaPairwise(groupId, peerId, kind, body);
    }
  };

  const inviaHandshakeInUscita = (
    groupId: GroupId,
    peerId: TacitusId,
    deviceId: string,
    sessione: PeerSession,
  ): string | undefined => {
    const body = sessione.takeOutbound();
    if (body)
      sendPairwiseToDevice(groupId, peerId, deviceId, 'handshake', body);
    return body;
  };

  const distribuisciChiaveSibling = async (
    groupId: GroupId,
    state: GroupSessionState,
    identita: LocalIdentity,
    siblingDeviceId: string,
  ): Promise<void> => {
    const targetKey = formatCompositePeerKey(
      identita.tacitusId,
      siblingDeviceId,
    );
    const senderKey = state.senderKey;
    const sibling = state.siblingPairwise.get(siblingDeviceId);
    const aesKey = sibling?.aesKey;
    if (!senderKey || !sibling?.ready || !aesKey) return;
    const keyId = senderKey.keyId();
    if (state.distributedKeyIds.get(targetKey) === keyId) return;
    const localDeviceId = localDeviceIdOf(identita);
    try {
      const plaintext = encodeUtf8(senderKey.distributionJson());
      const aad = siblingSenderKeyAad(
        identita.tacitusId,
        groupId,
        localDeviceId,
        siblingDeviceId,
      );
      const { iv, ciphertext } = await sealAesGcmBytes(aesKey, plaintext, aad);
      if (
        gruppi.get(groupId) !== state ||
        state.senderKey?.keyId() !== keyId ||
        state.siblingPairwise.get(siblingDeviceId) !== sibling ||
        sibling.aesKey !== aesKey
      ) {
        return;
      }
      const envelope = JSON.stringify({
        v: 1,
        type: 'sibling.sk',
        iv: toBase64Url(iv),
        ct: toBase64Url(ciphertext),
      });
      sendPairwiseToDevice(
        groupId,
        identita.tacitusId,
        siblingDeviceId,
        'sender_key',
        envelope,
      );
      state.distributedKeyIds.set(targetKey, keyId);
    } catch {
      return;
    }
  };

  const sendFreshSiblingOffer = async (
    identita: LocalIdentity,
    groupId: GroupId,
    state: GroupSessionState,
    siblingDeviceId: string,
    session: SiblingPairwiseSession,
    allowReady = false,
  ): Promise<boolean> => {
    const localDeviceId = localDeviceIdOf(identita);
    const kemPair = generateHybridKemPair();
    const handshakeNonce = generateHandshakeNonce().b64;
    const sessionTimestamp = siblingOfferTimestamps.next();
    session.lastOfferSentAt = Date.now();
    const signature = await sign(
      identita,
      siblingOfferPayload(
        identita.tacitusId,
        groupId,
        localDeviceId,
        siblingDeviceId,
        kemPair.ekB64,
        handshakeNonce,
        sessionTimestamp,
      ),
    );
    if (
      gruppi.get(groupId) !== state ||
      state.siblingPairwise.get(siblingDeviceId) !== session ||
      (!allowReady && session.ready)
    ) {
      return false;
    }
    const offerEnvelope = JSON.stringify({
      v: 5,
      type: 'sibling.offer',
      ephKemEk: kemPair.ekB64,
      handshakeNonce,
      sessionTimestamp,
      signature: toBase64Url(signature),
    });
    const sentAt = Date.now();
    recordPendingSiblingOffer(session, handshakeNonce, {
      skB64: kemPair.skB64,
      ekB64: kemPair.ekB64,
      timestamp: sessionTimestamp,
      createdAt: sentAt,
    });
    session.lastOfferSentAt = sentAt;
    sendPairwiseToDevice(
      groupId,
      identita.tacitusId,
      siblingDeviceId,
      'handshake',
      offerEnvelope,
    );
    return true;
  };

  const ensureSiblingHandshake = (
    identita: LocalIdentity,
    groupId: GroupId,
    state: GroupSessionState,
    siblingDeviceId: string,
    force = false,
  ): void => {
    if (
      !force &&
      !shouldInitiatePairwise(identita, identita.tacitusId, siblingDeviceId)
    ) {
      return;
    }
    if (state.siblingPairwise.has(siblingDeviceId)) return;
    const session: SiblingPairwiseSession = {
      ready: false,
      initiating: true,
      startedAt: Date.now(),
      pendingOffers: new Map(),
    };
    state.siblingPairwise.set(siblingDeviceId, session);
    void (async () => {
      try {
        await sendFreshSiblingOffer(
          identita,
          groupId,
          state,
          siblingDeviceId,
          session,
          false,
        );
      } catch {
        if (state.siblingPairwise.get(siblingDeviceId) === session) {
          state.siblingPairwise.delete(siblingDeviceId);
        }
      }
    })();
  };

  const riceviPairwiseSibling = async (
    identita: LocalIdentity,
    groupId: GroupId,
    state: GroupSessionState,
    fromDeviceId: string,
    kind: 'handshake' | 'sender_key',
    body: string,
  ): Promise<{ prontaPairwise: boolean; pronto: boolean }> => {
    const localDeviceId = localDeviceIdOf(identita);
    const senderCompositeKey = formatCompositePeerKey(
      identita.tacitusId,
      fromDeviceId,
    );

    if (kind === 'sender_key') {
      const sibling = state.siblingPairwise.get(fromDeviceId);
      if (!sibling?.ready || !sibling.aesKey) {
        throw new PairwiseChannelNotReadyError();
      }
      if (sibling.pendingOffers.size > 0) {
        pruneExpiredPendingSiblingOffers(sibling);
      }
      const parsed: unknown = JSON.parse(body);
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        !('v' in parsed) ||
        parsed.v !== 1 ||
        !('iv' in parsed) ||
        typeof parsed.iv !== 'string' ||
        !('ct' in parsed) ||
        typeof parsed.ct !== 'string'
      ) {
        throw new Error('Distribuzione chiave mittente non valida.');
      }
      const aad = siblingSenderKeyAad(
        identita.tacitusId,
        groupId,
        fromDeviceId,
        localDeviceId,
      );
      const iv = fromBase64Url(parsed.iv);
      const ct = fromBase64Url(parsed.ct);
      let plaintext: Uint8Array;
      try {
        plaintext = await openAesGcmBytes(sibling.aesKey, iv, ct, aad);
        sibling.previousAesKey = undefined;
        sibling.previousAesKeyExpiresAt = undefined;
      } catch (primaryErr) {
        const now = Date.now();
        if (
          sibling.previousAesKey &&
          sibling.previousAesKeyExpiresAt !== undefined &&
          now <= sibling.previousAesKeyExpiresAt
        ) {
          plaintext = await openAesGcmBytes(
            sibling.previousAesKey,
            iv,
            ct,
            aad,
          );
        } else {
          sibling.previousAesKey = undefined;
          sibling.previousAesKeyExpiresAt = undefined;
          throw primaryErr;
        }
      }
      const distributionJson = new TextDecoder().decode(plaintext);
      const receiverKey = GroupReceiverKey.fromDistributionJson(
        groupId,
        identita.tacitusId,
        distributionJson,
      );
      salvaReceiverKey(state, senderCompositeKey, receiverKey);
      return { prontaPairwise: true, pronto: isReady(state) };
    }

    const parsed: unknown = JSON.parse(body);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('v' in parsed) ||
      parsed.v !== 5 ||
      !('type' in parsed) ||
      !('handshakeNonce' in parsed) ||
      !isValidBase64UrlLength(parsed.handshakeNonce, 16, true) ||
      !('signature' in parsed) ||
      typeof parsed.signature !== 'string' ||
      !isValidHybridSignatureB64(parsed.signature)
    ) {
      throw new Error('Richiesta di verifica dispositivo non valida.');
    }

    if (parsed.type === 'sibling.offer') {
      if (
        Object.keys(parsed).length !== 6 ||
        !('ephKemEk' in parsed) ||
        typeof parsed.ephKemEk !== 'string' ||
        !isValidHybridKemEkB64(parsed.ephKemEk) ||
        !('sessionTimestamp' in parsed) ||
        typeof parsed.sessionTimestamp !== 'number' ||
        !Number.isSafeInteger(parsed.sessionTimestamp) ||
        parsed.sessionTimestamp < 1
      ) {
        throw new Error('Richiesta di verifica dispositivo non valida.');
      }
      const validSig = verifyOwnIdentitySignature(
        identita.publicKey,
        siblingOfferPayload(
          identita.tacitusId,
          groupId,
          fromDeviceId,
          localDeviceId,
          parsed.ephKemEk,
          parsed.handshakeNonce,
          parsed.sessionTimestamp,
        ),
        parsed.signature,
      );
      if (!validSig) {
        throw new Error('Verifica dispositivo gemello non riuscita.');
      }
      const nonceKey = `${fromDeviceId}:${parsed.handshakeNonce}`;
      if (state.siblingReplayGuard.hasNonce(nonceKey)) {
        throw new StalePairwiseFrameError(
          'Offerta di handshake già utilizzata.',
        );
      }
      if (
        !state.siblingReplayGuard.isTimestampFresh(
          fromDeviceId,
          parsed.sessionTimestamp,
        )
      ) {
        throw new StalePairwiseFrameError('Offerta di handshake scaduta.');
      }
      const existing = state.siblingPairwise.get(fromDeviceId);
      const isCanonicalInitiator = shouldInitiatePairwise(
        identita,
        identita.tacitusId,
        fromDeviceId,
      );
      if (
        !isCanonicalInitiator &&
        existing?.ready &&
        existing.peerEphKemEkB64 === parsed.ephKemEk
      ) {
        throw new StalePairwiseFrameError('Offerta di handshake già attiva.');
      }
      state.siblingReplayGuard.recordNonce(nonceKey);
      state.siblingReplayGuard.recordTimestamp(
        fromDeviceId,
        parsed.sessionTimestamp,
      );
      if (isCanonicalInitiator) {
        if (existing) {
          const now = Date.now();
          pruneExpiredPendingSiblingOffers(existing, now);
          if (
            existing.lastOfferSentAt === undefined ||
            now - existing.lastOfferSentAt >= 150
          ) {
            existing.lastOfferSentAt = now;
            await sendFreshSiblingOffer(
              identita,
              groupId,
              state,
              fromDeviceId,
              existing,
              true,
            );
          }
          return {
            prontaPairwise:
              gruppi.get(groupId) === state &&
              state.siblingPairwise.get(fromDeviceId)?.ready === true,
            pronto: gruppi.get(groupId) === state && isReady(state),
          };
        }
        const session: SiblingPairwiseSession = {
          ready: false,
          initiating: true,
          startedAt: Date.now(),
          pendingOffers: new Map(),
        };
        state.siblingPairwise.set(fromDeviceId, session);
        try {
          await sendFreshSiblingOffer(
            identita,
            groupId,
            state,
            fromDeviceId,
            session,
            false,
          );
        } catch (reason) {
          if (state.siblingPairwise.get(fromDeviceId) === session) {
            state.siblingPairwise.delete(fromDeviceId);
          }
          throw reason;
        }
        return {
          prontaPairwise:
            gruppi.get(groupId) === state &&
            state.siblingPairwise.get(fromDeviceId)?.ready === true,
          pronto: gruppi.get(groupId) === state && isReady(state),
        };
      }
      const answerNonce = generateHandshakeNonce().b64;
      const info = siblingHkdfInfo({
        tacitusId: identita.tacitusId,
        groupId,
        ownDeviceId: localDeviceId,
        peerDeviceId: fromDeviceId,
        offerNonce: parsed.handshakeNonce,
        answerNonce,
      });
      const { ctB64, aesKey } = await encapsulateHybridAesGcmKey({
        peerEkB64: parsed.ephKemEk,
        salt: SIBLING_KEY_SALT,
        info,
      });
      const signature = await sign(
        identita,
        siblingAnswerPayload(
          identita.tacitusId,
          groupId,
          localDeviceId,
          fromDeviceId,
          ctB64,
          parsed.ephKemEk,
          answerNonce,
          parsed.handshakeNonce,
        ),
      );
      if (gruppi.get(groupId) !== state) {
        return { prontaPairwise: false, pronto: false };
      }
      const latestExisting = state.siblingPairwise.get(fromDeviceId);
      if (
        latestExisting?.peerOfferTimestamp !== undefined &&
        parsed.sessionTimestamp < latestExisting.peerOfferTimestamp
      ) {
        return {
          prontaPairwise: latestExisting.ready,
          pronto: isReady(state),
        };
      }
      const previousAesKey = latestExisting?.ready
        ? latestExisting.aesKey
        : undefined;
      state.siblingPairwise.set(fromDeviceId, {
        ready: true,
        initiating: false,
        aesKey,
        ...(previousAesKey
          ? {
              previousAesKey,
              previousAesKeyExpiresAt: Date.now() + PAIRWISE_STALL_TIMEOUT_MS,
            }
          : {}),
        peerEphKemEkB64: parsed.ephKemEk,
        peerOfferTimestamp: parsed.sessionTimestamp,
        pendingOffers: new Map(),
      });
      state.distributedKeyIds.delete(senderCompositeKey);
      sendPairwiseToDevice(
        groupId,
        identita.tacitusId,
        fromDeviceId,
        'handshake',
        JSON.stringify({
          v: 5,
          type: 'sibling.answer',
          ephKemCt: ctB64,
          handshakeNonce: answerNonce,
          offerNonce: parsed.handshakeNonce,
          signature: toBase64Url(signature),
        }),
      );
      await distribuisciChiaveSibling(groupId, state, identita, fromDeviceId);
      return { prontaPairwise: true, pronto: isReady(state) };
    }

    if (parsed.type === 'sibling.answer') {
      if (
        Object.keys(parsed).length !== 6 ||
        !('ephKemCt' in parsed) ||
        typeof parsed.ephKemCt !== 'string' ||
        !isValidHybridKemCtB64(parsed.ephKemCt) ||
        !('offerNonce' in parsed) ||
        !isValidBase64UrlLength(parsed.offerNonce, 16, true)
      ) {
        throw new Error('Risposta di verifica dispositivo non valida.');
      }
      const answerNonceKey = `${fromDeviceId}:ans:${parsed.handshakeNonce}`;
      if (state.siblingReplayGuard.hasNonce(answerNonceKey)) {
        throw new Error('Risposta di verifica dispositivo già utilizzata.');
      }
      const session = state.siblingPairwise.get(fromDeviceId);
      if (!session) {
        throw new StalePairwiseFrameError(
          'Risposta di verifica dispositivo inattesa.',
        );
      }
      if (session.ready) {
        pruneExpiredPendingSiblingOffers(session);
      }
      const matched = session.pendingOffers.get(parsed.offerNonce);
      if (!matched) {
        throw new StalePairwiseFrameError(
          'Risposta di verifica dispositivo non corrispondente.',
        );
      }
      const validSig = verifyOwnIdentitySignature(
        identita.publicKey,
        siblingAnswerPayload(
          identita.tacitusId,
          groupId,
          fromDeviceId,
          localDeviceId,
          parsed.ephKemCt,
          matched.ekB64,
          parsed.handshakeNonce,
          parsed.offerNonce,
        ),
        parsed.signature,
      );
      if (!validSig) {
        throw new Error('Verifica risposta dispositivo gemello non riuscita.');
      }
      state.siblingReplayGuard.recordNonce(answerNonceKey);
      const info = siblingHkdfInfo({
        tacitusId: identita.tacitusId,
        groupId,
        ownDeviceId: localDeviceId,
        peerDeviceId: fromDeviceId,
        offerNonce: parsed.offerNonce,
        answerNonce: parsed.handshakeNonce,
      });
      const aesKey = await decapsulateHybridAesGcmKey({
        ownSkB64: matched.skB64,
        peerCtB64: parsed.ephKemCt,
        salt: SIBLING_KEY_SALT,
        info,
      });
      if (gruppi.get(groupId) !== state) {
        return { prontaPairwise: false, pronto: false };
      }
      if (state.siblingPairwise.get(fromDeviceId) !== session) {
        return {
          prontaPairwise:
            state.siblingPairwise.get(fromDeviceId)?.ready === true,
          pronto: isReady(state),
        };
      }
      session.pendingOffers.delete(parsed.offerNonce);
      const completedAt = Date.now();
      for (const [nonce, offer] of Array.from(
        session.pendingOffers.entries(),
      )) {
        if (
          offer.timestamp <= matched.timestamp ||
          completedAt - offer.createdAt > PAIRWISE_STALL_TIMEOUT_MS
        ) {
          session.pendingOffers.delete(nonce);
        }
      }
      if (
        !session.ready ||
        matched.timestamp >= (session.activeOfferTimestamp ?? 0)
      ) {
        if (session.ready && session.aesKey) {
          session.previousAesKey = session.aesKey;
          session.previousAesKeyExpiresAt =
            Date.now() + PAIRWISE_STALL_TIMEOUT_MS;
        }
        session.ready = true;
        session.aesKey = aesKey;
        session.activeOfferTimestamp = matched.timestamp;
        state.distributedKeyIds.delete(senderCompositeKey);
        await distribuisciChiaveSibling(groupId, state, identita, fromDeviceId);
      }
      return {
        prontaPairwise: gruppi.get(groupId) === state && session.ready,
        pronto: gruppi.get(groupId) === state && isReady(state),
      };
    }

    throw new Error('Richiesta di verifica dispositivo non valida.');
  };

  const distribuisciChiave = (
    groupId: GroupId,
    state: GroupSessionState,
    peerId: TacitusId,
    deviceId: string,
  ) => {
    const targetKey = formatCompositePeerKey(peerId, deviceId);
    const senderKey = state.senderKey;
    const sessione = state.pairwise.get(targetKey);
    if (!senderKey || !sessione?.ready) return;
    const keyId = senderKey.keyId();
    if (state.distributedKeyIds.get(targetKey) === keyId) return;
    try {
      const body = sessione.encryptContent(
        senderKey.distributionJson(),
        BigInt(Date.now()),
      );
      sendPairwiseToDevice(groupId, peerId, deviceId, 'sender_key', body);
      state.distributedKeyIds.set(targetKey, keyId);
    } catch {
      return;
    }
  };

  const salvaReceiverKey = (
    state: GroupSessionState,
    senderKey: string,
    nextKey: GroupReceiverKey,
  ) => {
    let senderMap = state.receiverKeys.get(senderKey);
    if (!senderMap) {
      senderMap = new Map();
      state.receiverKeys.set(senderKey, senderMap);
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

  const localDeviceIdOf = (identita: LocalIdentity): string =>
    identita.deviceId || LEGACY_DEVICE_ID;

  const isOwnSiblingDevice = (
    identita: LocalIdentity,
    peerId: TacitusId,
    deviceId: string,
  ): boolean =>
    peerId === identita.tacitusId &&
    deviceId !== LEGACY_DEVICE_ID &&
    deviceId !== localDeviceIdOf(identita);

  const shouldInitiatePairwise = (
    identita: LocalIdentity,
    peerId: TacitusId,
    deviceId: string,
  ): boolean =>
    formatCompositePeerKey(identita.tacitusId, localDeviceIdOf(identita)) <
    formatCompositePeerKey(peerId, deviceId);

  const sincronizzaMembri = (
    identita: LocalIdentity,
    groupId: GroupId,
    membriVerificati: readonly TacitusId[],
    onlineDevicesByMember?: Readonly<Record<TacitusId, readonly string[]>>,
    knownOwnSiblingDevices?: readonly string[],
    deferInitialPairwisePeers?: ReadonlySet<TacitusId>,
  ): boolean => {
    const nextPeerSet = new Set(
      membriVerificati.filter(peerId => peerId !== identita.tacitusId),
    );
    const localDevice = localDeviceIdOf(identita);
    const ownSiblings = Array.from(
      new Set(
        [
          ...(onlineDevicesByMember?.[identita.tacitusId] ?? []),
          ...(knownOwnSiblingDevices ?? []),
        ].filter(
          deviceId =>
            Boolean(deviceId) &&
            deviceId !== LEGACY_DEVICE_ID &&
            deviceId !== localDevice,
        ),
      ),
    );
    if (
      nextPeerSet.size === 0 &&
      ownSiblings.length === 0 &&
      !gruppi.has(groupId)
    ) {
      return false;
    }

    let state = gruppi.get(groupId);
    if (!state) {
      state = {
        ownId: identita.tacitusId,
        ownDeviceId: localDevice,
        pairwise: new Map(),
        pairwiseStartedAt: new Map(),
        pairwiseExpectedHandshake: new Map(),
        siblingPairwise: new Map(),
        siblingReplayGuard: createReplayGuard(),
        onlineRemoteDevices: new Set(),
        distributedKeyIds: new Map(),
        receiverKeys: new Map(),
        lastSyncedPeers: new Set(),
      };
      gruppi.set(groupId, state);
    } else {
      state.ownId = identita.tacitusId;
      state.ownDeviceId = localDevice;
    }

    let membershipChanged = false;
    for (const prevPeer of Array.from(state.lastSyncedPeers)) {
      if (!nextPeerSet.has(prevPeer)) {
        eliminaPeer(state, prevPeer);
        membershipChanged = true;
      }
    }
    for (const nextPeer of nextPeerSet) {
      if (!state.lastSyncedPeers.has(nextPeer)) {
        membershipChanged = true;
      }
    }
    state.lastSyncedPeers = nextPeerSet;
    state.onlineRemoteDevices.clear();
    for (const peerId of nextPeerSet) {
      for (const deviceId of onlineDevicesByMember?.[peerId] ?? []) {
        state.onlineRemoteDevices.add(formatCompositePeerKey(peerId, deviceId));
      }
    }

    if (nextPeerSet.size === 0 && ownSiblings.length === 0) {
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
      state.distributionDeadline = Date.now() + PAIRWISE_STALL_TIMEOUT_MS;
    }

    const hasNonLegacyOnlineDevice =
      onlineDevicesByMember !== undefined &&
      Object.values(onlineDevicesByMember).some(devs =>
        devs.some(d => d !== LEGACY_DEVICE_ID),
      );
    const localHasDeviceId = localDevice !== LEGACY_DEVICE_ID;
    const targets: Array<{ peerId: TacitusId; deviceId: string }> = [];
    for (const peerId of nextPeerSet) {
      const prefix = compositePeerPrefix(peerId);
      const onlineDevices = onlineDevicesByMember?.[peerId] ?? [];
      if (onlineDevices.some(d => d !== LEGACY_DEVICE_ID)) {
        const legacyKey = formatCompositePeerKey(peerId, LEGACY_DEVICE_ID);
        const existingLegacy = state.pairwise.get(legacyKey);
        if (existingLegacy && !existingLegacy.ready) {
          eliminaPeerDevice(state, legacyKey);
        }
      }
      const existingDevices: string[] = [];
      for (const existingKey of state.pairwise.keys()) {
        if (existingKey.startsWith(prefix)) {
          existingDevices.push(parseCompositePeerKey(existingKey).deviceId);
        }
      }
      let devices: string[];
      if (!onlineDevicesByMember) {
        devices =
          existingDevices.length > 0
            ? Array.from(new Set([...existingDevices, LEGACY_DEVICE_ID]))
            : deferInitialPairwisePeers?.has(peerId)
              ? []
              : [LEGACY_DEVICE_ID];
      } else {
        const combined = Array.from(
          new Set([...onlineDevices, ...existingDevices]),
        );
        if (combined.length > 0) {
          devices = combined;
        } else if (
          deferInitialPairwisePeers?.has(peerId) ||
          (localHasDeviceId && hasNonLegacyOnlineDevice)
        ) {
          devices = [];
        } else {
          devices = [LEGACY_DEVICE_ID];
        }
      }
      for (const deviceId of devices) {
        targets.push({ peerId, deviceId });
      }
    }
    for (const siblingDeviceId of ownSiblings) {
      targets.push({ peerId: identita.tacitusId, deviceId: siblingDeviceId });
    }

    for (const { peerId, deviceId } of targets) {
      if (isOwnSiblingDevice(identita, peerId, deviceId)) {
        ensureSiblingHandshake(identita, groupId, state, deviceId);
        void distribuisciChiaveSibling(groupId, state, identita, deviceId);
        continue;
      }
      const targetKey = formatCompositePeerKey(peerId, deviceId);
      if (
        shouldInitiatePairwise(identita, peerId, deviceId) &&
        !state.pairwise.has(targetKey)
      ) {
        try {
          const sessione = PeerSession.start(
            identityDocument(identita),
            peerId,
          );
          state.pairwise.set(targetKey, sessione);
          state.pairwiseStartedAt.set(targetKey, Date.now());
          const outbound = inviaHandshakeInUscita(
            groupId,
            peerId,
            deviceId,
            sessione,
          );
          const sessionId = outbound
            ? extractPeerHandshakeSessionId(outbound)
            : undefined;
          if (sessionId) {
            state.pairwiseExpectedHandshake.set(targetKey, {
              sessionId,
              expectedType: 'response',
            });
          } else {
            state.pairwiseExpectedHandshake.delete(targetKey);
          }
        } catch {
          eliminaPeerDevice(state, targetKey);
          continue;
        }
      }
      distribuisciChiave(groupId, state, peerId, deviceId);
    }

    return isReady(state);
  };

  const riceviPairwise = async (
    identita: LocalIdentity,
    groupId: GroupId,
    fromId: TacitusId,
    kind: 'handshake' | 'sender_key',
    body: string,
    fromDeviceId = LEGACY_DEVICE_ID,
  ): Promise<{ prontaPairwise: boolean; pronto: boolean }> => {
    const state = gruppi.get(groupId);
    const allowedSender =
      state !== undefined &&
      (state.lastSyncedPeers.has(fromId) ||
        isOwnSiblingDevice(identita, fromId, fromDeviceId));
    if (!state || !allowedSender) {
      throw new Error('Partecipante non autorizzato nel gruppo.');
    }
    state.ownId = identita.tacitusId;
    state.ownDeviceId = localDeviceIdOf(identita);

    const senderCompositeKey = formatCompositePeerKey(fromId, fromDeviceId);

    if (isOwnSiblingDevice(identita, fromId, fromDeviceId)) {
      return riceviPairwiseSibling(
        identita,
        groupId,
        state,
        fromDeviceId,
        kind,
        body,
      );
    }

    if (kind === 'sender_key') {
      const sessione = state.pairwise.get(senderCompositeKey);
      if (!sessione?.ready) {
        throw new PairwiseChannelNotReadyError();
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
      salvaReceiverKey(state, senderCompositeKey, receiverKey);
      return { prontaPairwise: true, pronto: isReady(state) };
    }

    const existing = state.pairwise.get(senderCompositeKey);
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
      const isValidReply = isStructurallyValidPeerHandshakeReply(parsed);
      if (isOffer) {
        if (
          existing &&
          !wasReady &&
          shouldInitiatePairwise(identita, fromId, fromDeviceId)
        ) {
          return { prontaPairwise: false, pronto: isReady(state) };
        }
        const nextSessione = PeerSession.answer(
          identityDocument(identita),
          fromId,
          body,
        );
        existing?.free();
        state.distributedKeyIds.delete(senderCompositeKey);
        sessione = nextSessione;
        state.pairwise.set(senderCompositeKey, sessione);
        state.pairwiseStartedAt.set(senderCompositeKey, Date.now());
        const offerSessionId = extractPeerHandshakeSessionId(body);
        if (offerSessionId) {
          state.pairwiseExpectedHandshake.set(senderCompositeKey, {
            sessionId: offerSessionId,
            expectedType: 'confirm',
          });
        } else {
          state.pairwiseExpectedHandshake.delete(senderCompositeKey);
        }
        shouldCleanupOnFailure = true;
      } else if (!sessione) {
        if (isValidReply) {
          throw new StalePairwiseFrameError('Offerta di handshake inattesa.');
        }
        throw new Error('Offerta di handshake inattesa.');
      } else if (wasReady) {
        if (isValidReply) {
          throw new StalePairwiseFrameError(
            'Frame di handshake inatteso su sessione pronta.',
          );
        }
        throw new Error('Frame di handshake inatteso su sessione pronta.');
      } else {
        if (!isValidReply) {
          throw new Error('Frame di handshake non valido.');
        }
        const expected =
          state.pairwiseExpectedHandshake.get(senderCompositeKey);
        if (!expected) {
          throw new Error('Stato di handshake inatteso.');
        }
        if (parsed.session_id !== expected.sessionId) {
          throw new StalePairwiseFrameError(
            'Frame di handshake per sessione precedente.',
          );
        }
        if (parsed.type !== expected.expectedType) {
          throw new Error('Frame di handshake non atteso in questo stato.');
        }
        shouldCleanupOnFailure = true;
        sessione.receiveHandshake(body);
      }

      const payload = sessione.signaturePayload();
      if (payload) {
        const signature = await sign(identita, payload);
        const stillAllowed =
          state.lastSyncedPeers.has(fromId) ||
          isOwnSiblingDevice(identita, fromId, fromDeviceId);
        if (
          gruppi.get(groupId) !== state ||
          state.pairwise.get(senderCompositeKey) !== sessione ||
          !stillAllowed
        ) {
          if (
            !stillAllowed &&
            gruppi.get(groupId) === state &&
            state.pairwise.get(senderCompositeKey) === sessione
          ) {
            sessione.free();
            state.pairwise.delete(senderCompositeKey);
            state.pairwiseStartedAt.delete(senderCompositeKey);
            state.pairwiseExpectedHandshake.delete(senderCompositeKey);
            state.distributedKeyIds.delete(senderCompositeKey);
          }
          return { prontaPairwise: false, pronto: isReady(state) };
        }
        sessione.completeSignature(signature);
      }

      inviaHandshakeInUscita(groupId, fromId, fromDeviceId, sessione);
      if (sessione.ready) {
        state.pairwiseStartedAt.delete(senderCompositeKey);
        state.pairwiseExpectedHandshake.delete(senderCompositeKey);
        distribuisciChiave(groupId, state, fromId, fromDeviceId);
      }
      return { prontaPairwise: sessione.ready, pronto: isReady(state) };
    } catch (reason) {
      if (
        shouldCleanupOnFailure &&
        gruppi.get(groupId) === state &&
        state.pairwise.get(senderCompositeKey) === sessione
      ) {
        sessione?.free();
        state.pairwise.delete(senderCompositeKey);
        state.pairwiseStartedAt.delete(senderCompositeKey);
        state.pairwiseExpectedHandshake.delete(senderCompositeKey);
        state.distributedKeyIds.delete(senderCompositeKey);
      }
      throw reason;
    }
  };

  const pronto = (groupId: GroupId): boolean => {
    const state = gruppi.get(groupId);
    return state ? isReady(state) : false;
  };

  const prontaPairwise = (
    groupId: GroupId,
    peerId: TacitusId,
    deviceId?: string,
  ): boolean => {
    const state = gruppi.get(groupId);
    if (!state) return false;
    const isOwnIdentity =
      state.ownId !== undefined
        ? peerId === state.ownId
        : !state.lastSyncedPeers.has(peerId);
    if (deviceId !== undefined) {
      return (
        state.pairwise.get(formatCompositePeerKey(peerId, deviceId))?.ready ===
          true ||
        (isOwnIdentity && state.siblingPairwise.get(deviceId)?.ready === true)
      );
    }
    const prefix = compositePeerPrefix(peerId);
    for (const [key, sessione] of state.pairwise.entries()) {
      if (key.startsWith(prefix) && sessione.ready) return true;
    }
    if (isOwnIdentity) {
      for (const sibling of state.siblingPairwise.values()) {
        if (sibling.ready) return true;
      }
    }
    return false;
  };

  const riparaPairwise = (
    identita: LocalIdentity,
    groupId: GroupId,
    peerId: TacitusId,
    deviceId = LEGACY_DEVICE_ID,
    force = false,
  ): boolean => {
    const state = gruppi.get(groupId);
    const allowed =
      state !== undefined &&
      (state.lastSyncedPeers.has(peerId) ||
        isOwnSiblingDevice(identita, peerId, deviceId));
    if (!state || !allowed) return false;
    state.ownId = identita.tacitusId;
    state.ownDeviceId = localDeviceIdOf(identita);
    const targetKey = formatCompositePeerKey(peerId, deviceId);
    if (isOwnSiblingDevice(identita, peerId, deviceId)) {
      const existingSibling = state.siblingPairwise.get(deviceId);
      if (existingSibling) {
        if (!force) return false;
        if (!existingSibling.ready) {
          const startedAt = existingSibling.startedAt;
          if (
            startedAt !== undefined &&
            Date.now() - startedAt < PAIRWISE_STALL_TIMEOUT_MS
          ) {
            return false;
          }
        }
        state.siblingPairwise.delete(deviceId);
        state.distributedKeyIds.delete(targetKey);
      }
      ensureSiblingHandshake(identita, groupId, state, deviceId, true);
      return true;
    }
    const existing = state.pairwise.get(targetKey);
    if (existing) {
      if (!force) return false;
      if (!existing.ready) {
        const startedAt = state.pairwiseStartedAt.get(targetKey);
        if (
          startedAt !== undefined &&
          Date.now() - startedAt < PAIRWISE_STALL_TIMEOUT_MS
        ) {
          return false;
        }
      }
      existing.free();
      state.pairwise.delete(targetKey);
      state.pairwiseStartedAt.delete(targetKey);
      state.pairwiseExpectedHandshake.delete(targetKey);
      state.distributedKeyIds.delete(targetKey);
    }
    try {
      const sessione = PeerSession.start(identityDocument(identita), peerId);
      state.pairwise.set(targetKey, sessione);
      state.pairwiseStartedAt.set(targetKey, Date.now());
      const outbound = inviaHandshakeInUscita(
        groupId,
        peerId,
        deviceId,
        sessione,
      );
      const sessionId = outbound
        ? extractPeerHandshakeSessionId(outbound)
        : undefined;
      if (sessionId) {
        state.pairwiseExpectedHandshake.set(targetKey, {
          sessionId,
          expectedType: 'response',
        });
      } else {
        state.pairwiseExpectedHandshake.delete(targetKey);
      }
      return true;
    } catch {
      state.pairwise.get(targetKey)?.free();
      state.pairwise.delete(targetKey);
      state.pairwiseStartedAt.delete(targetKey);
      state.pairwiseExpectedHandshake.delete(targetKey);
      return false;
    }
  };

  const esportaStati = (): Record<GroupId, PersistedGroupSession> => {
    const result: Record<GroupId, PersistedGroupSession> = {};
    gruppi.forEach((state, groupId) => {
      const pairwise: Record<string, string> = {};
      state.pairwise.forEach((sessione, compositeKey) => {
        if (!sessione.ready) return;
        try {
          const { peerId, deviceId } = parseCompositePeerKey(compositeKey);
          pairwise[formatPersistedPeerKey(peerId, deviceId)] =
            sessione.exportStateJson();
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
      const distributedKeyIds: Record<string, string> = {};
      const activeKeyId = state.senderKey?.keyId();
      if (activeKeyId) {
        state.distributedKeyIds.forEach((keyId, compositeKey) => {
          if (keyId === activeKeyId) {
            const { peerId, deviceId } = parseCompositePeerKey(compositeKey);
            distributedKeyIds[formatPersistedPeerKey(peerId, deviceId)] = keyId;
          }
        });
      }
      const receiverKeys: Record<string, Record<string, string>> = {};
      state.receiverKeys.forEach((keyMap, compositeKey) => {
        const exportedMap: Record<string, string> = {};
        keyMap.forEach((receiverKey, keyId) => {
          try {
            exportedMap[keyId] = receiverKey.exportStateJson();
          } catch {
            return;
          }
        });
        if (Object.keys(exportedMap).length > 0) {
          const { peerId, deviceId } = parseCompositePeerKey(compositeKey);
          receiverKeys[formatPersistedPeerKey(peerId, deviceId)] = exportedMap;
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
        ownId: identita.tacitusId,
        ownDeviceId: localDeviceIdOf(identita),
        pairwise: new Map(),
        pairwiseStartedAt: new Map(),
        pairwiseExpectedHandshake: new Map(),
        siblingPairwise: new Map(),
        siblingReplayGuard: createReplayGuard(),
        onlineRemoteDevices: new Set(),
        distributedKeyIds: new Map(),
        receiverKeys: new Map(),
        lastSyncedPeers: new Set(
          entry.lastSyncedPeers.filter(id => id !== identita.tacitusId),
        ),
      };
      const isAllowedKey = (peerId: TacitusId, deviceId: string): boolean =>
        state.lastSyncedPeers.has(peerId) ||
        isOwnSiblingDevice(identita, peerId, deviceId);

      Object.entries(entry.pairwise).forEach(([rawKey, json]) => {
        const { peerId, deviceId } = parseCompositePeerKey(rawKey);
        if (!isAllowedKey(peerId, deviceId)) return;
        try {
          const sessione = PeerSession.importStateJson(
            identityDocument(identita),
            peerId,
            json,
          );
          if (sessione.ready) {
            state.pairwise.set(
              formatCompositePeerKey(peerId, deviceId),
              sessione,
            );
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
        Object.entries(entry.distributedKeyIds).forEach(([rawKey, keyId]) => {
          const { peerId, deviceId } = parseCompositePeerKey(rawKey);
          if (
            peerId !== identita.tacitusId &&
            isAllowedKey(peerId, deviceId) &&
            keyId === activeKeyId
          ) {
            state.distributedKeyIds.set(
              formatCompositePeerKey(peerId, deviceId),
              keyId,
            );
          }
        });
      }
      Object.entries(entry.receiverKeys).forEach(([rawKey, keyMap]) => {
        const { peerId, deviceId } = parseCompositePeerKey(rawKey);
        if (!isAllowedKey(peerId, deviceId)) return;
        const compositeKey = formatCompositePeerKey(peerId, deviceId);
        Object.values(keyMap).forEach(json => {
          try {
            const receiverKey = GroupReceiverKey.importStateJson(
              groupId,
              peerId,
              json,
            );
            salvaReceiverKey(state, compositeKey, receiverKey);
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
      throw new Error('Nessun altro membro pronto a ricevere nel gruppo.');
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
    fromDeviceId = LEGACY_DEVICE_ID,
  ): MessaggioDecifrato => {
    const state = gruppi.get(groupId);
    const keyId = extractEnvelopeKeyId(body);
    const senderKeys = state?.receiverKeys.get(
      formatCompositePeerKey(senderId, fromDeviceId),
    );
    const receiverKey = keyId ? senderKeys?.get(keyId) : undefined;
    if (!receiverKey) {
      throw new ChiaveRicezioneGruppoAssenteError();
    }
    return parseMessaggioDecifrato(receiverKey.decrypt(body));
  };

  const requireReadySiblingChannel = (
    state: GroupSessionState,
    deviceId: string | undefined,
  ): {
    ownId: TacitusId;
    ownDeviceId: string;
    siblingDeviceId: string;
    aesKey: CryptoKey;
  } => {
    const trimmed = deviceId?.trim();
    if (
      !trimmed ||
      trimmed === LEGACY_DEVICE_ID ||
      !state.ownId ||
      !state.ownDeviceId ||
      trimmed === state.ownDeviceId
    ) {
      throw new Error(
        'Canale cifrato del gruppo non pronto per questo partecipante.',
      );
    }
    const sibling = state.siblingPairwise.get(trimmed);
    if (!sibling?.ready || !sibling.aesKey) {
      throw new Error(
        'Canale cifrato del gruppo non pronto per questo partecipante.',
      );
    }
    return {
      ownId: state.ownId,
      ownDeviceId: state.ownDeviceId,
      siblingDeviceId: trimmed,
      aesKey: sibling.aesKey,
    };
  };

  const requireReadyPairwiseSession = (
    groupId: GroupId,
    peerId: TacitusId,
    deviceId?: string,
  ): PeerSession => {
    const state = gruppi.get(groupId);
    if (state) {
      const trimmed = deviceId?.trim();
      const hasExplicitDeviceId =
        Boolean(trimmed) && trimmed !== LEGACY_DEVICE_ID;
      if (hasExplicitDeviceId) {
        const exact = state.pairwise.get(
          formatCompositePeerKey(peerId, trimmed!),
        );
        if (exact?.ready) return exact;
        throw new Error(
          'Canale cifrato del gruppo non pronto per questo partecipante.',
        );
      }
      const exactLegacy = state.pairwise.get(
        formatCompositePeerKey(peerId, LEGACY_DEVICE_ID),
      );
      if (exactLegacy?.ready) return exactLegacy;
      const prefix = compositePeerPrefix(peerId);
      for (const [key, sessione] of state.pairwise.entries()) {
        if (key.startsWith(prefix) && sessione.ready) return sessione;
      }
    }
    throw new Error(
      'Canale cifrato del gruppo non pronto per questo partecipante.',
    );
  };

  const cifraSegnalePairwise = (
    groupId: GroupId,
    peerId: TacitusId,
    payload: string,
    deviceId?: string,
  ): string | Promise<string> => {
    const state = gruppi.get(groupId);
    if (state && state.ownId !== undefined && peerId === state.ownId) {
      const sibling = requireReadySiblingChannel(state, deviceId);
      return (async () => {
        const aad = siblingCallSignalAad(
          sibling.ownId,
          groupId,
          sibling.ownDeviceId,
          sibling.siblingDeviceId,
        );
        const { iv, ciphertext } = await sealAesGcmBytes(
          sibling.aesKey,
          encodeUtf8(payload),
          aad,
        );
        return JSON.stringify({
          v: 1,
          type: 'sibling.call_signal',
          iv: toBase64Url(iv),
          ct: toBase64Url(ciphertext),
        });
      })();
    }
    const sessione = requireReadyPairwiseSession(groupId, peerId, deviceId);
    return sessione.encryptContent(payload, BigInt(Date.now()));
  };

  const decifraSegnalePairwise = (
    groupId: GroupId,
    peerId: TacitusId,
    body: string,
    deviceId?: string,
  ): string | Promise<string> => {
    const state = gruppi.get(groupId);
    if (state && state.ownId !== undefined && peerId === state.ownId) {
      const sibling = requireReadySiblingChannel(state, deviceId);
      return (async () => {
        const parsed: unknown = JSON.parse(body);
        if (
          typeof parsed !== 'object' ||
          parsed === null ||
          !('v' in parsed) ||
          parsed.v !== 1 ||
          !('type' in parsed) ||
          parsed.type !== 'sibling.call_signal' ||
          !('iv' in parsed) ||
          typeof parsed.iv !== 'string' ||
          !('ct' in parsed) ||
          typeof parsed.ct !== 'string'
        ) {
          throw new Error('Segnale di chiamata non valido.');
        }
        const aad = siblingCallSignalAad(
          sibling.ownId,
          groupId,
          sibling.siblingDeviceId,
          sibling.ownDeviceId,
        );
        const plaintext = await openAesGcmBytes(
          sibling.aesKey,
          fromBase64Url(parsed.iv),
          fromBase64Url(parsed.ct),
          aad,
        );
        return new TextDecoder().decode(plaintext);
      })();
    }
    const sessione = requireReadyPairwiseSession(groupId, peerId, deviceId);
    const decrypted = parseMessaggioDecifrato(sessione.decrypt(body));
    return decrypted.content ?? decrypted.text;
  };

  return {
    attesaDistribuzioneMs,
    chiaveMittenteId,
    cifraContenuto,
    cifraMessaggio,
    cifraSegnalePairwise,
    decifraMessaggio,
    decifraSegnalePairwise,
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

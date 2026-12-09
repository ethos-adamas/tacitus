import {
  GroupReceiverKey,
  GroupSenderKey,
  PeerSession,
} from '../../generated/tacitus_protocol';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import {
  identityDocument,
  sign,
  type LocalIdentity,
} from '../identity/identityProvider';
import {
  LEGACY_DEVICE_ID,
  parseMessaggioDecifrato,
  type MessaggioDecifrato,
} from './sessioniSicure';

const MAX_RECEIVER_KEYS_PER_SENDER = 2;

const peerDeviceKey = (peerId: TacitusId, deviceId?: string): string =>
  `${peerId}::${deviceId || LEGACY_DEVICE_ID}`;

const parsePeerDeviceKey = (
  key: string,
): { peerId: TacitusId; deviceId: string } => {
  const separator = key.indexOf('::');
  if (separator < 0) {
    return { peerId: key as TacitusId, deviceId: LEGACY_DEVICE_ID };
  }
  return {
    peerId: key.slice(0, separator) as TacitusId,
    deviceId: key.slice(separator + 2) || LEGACY_DEVICE_ID,
  };
};

const formatPersistedPeerKey = (peerId: TacitusId, deviceId: string): string =>
  deviceId === LEGACY_DEVICE_ID ? peerId : `${peerId}::${deviceId}`;

export class ChiaveRicezioneGruppoAssenteError extends Error {
  constructor() {
    super('Chiave di ricezione del mittente assente.');
  }
}

export type PersistedGroupSession = {
  pairwise: Record<string, string>;
  senderKey?: string;
  distributedKeyIds: Record<string, string>;
  receiverKeys: Record<string, Record<string, string>>;
  lastSyncedPeers: TacitusId[];
};

type SiblingPairwiseSession = {
  ready: boolean;
  initiating: boolean;
  ephPrivateKey?: CryptoKey;
  ephPublicRaw?: Uint8Array;
  offerNonce?: string;
  offerTimestamp?: number;
  peerEphPublicKeyB64?: string;
  aesKey?: CryptoKey;
};

type GroupSessionState = {
  ownId?: TacitusId;
  pairwise: Map<string, PeerSession>;
  siblingPairwise: Map<string, SiblingPairwiseSession>;
  seenSiblingNonces: Set<string>;
  lastSiblingOfferTimestamp: Map<string, number>;
  senderKey?: GroupSenderKey;
  distributedKeyIds: Map<string, string>;
  receiverKeys: Map<string, Map<string, GroupReceiverKey>>;
  lastSyncedPeers: Set<TacitusId>;
};

const SIBLING_KEY_SALT = new TextEncoder().encode(
  'tacitus/group-sibling-key/v2',
);
const MAX_SEEN_SIBLING_NONCES = 2048;

let lastSiblingOfferIssuedAt = 0;
const nextSiblingOfferTimestamp = (): number => {
  lastSiblingOfferIssuedAt = Math.max(Date.now(), lastSiblingOfferIssuedAt + 1);
  return lastSiblingOfferIssuedAt;
};

const encodeUtf8 = (value: string): Uint8Array =>
  new TextEncoder().encode(value);

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
};

const isValidUncompressedP256B64 = (value: string): boolean => {
  try {
    const raw = fromBase64Url(value);
    return raw.length === 65 && raw[0] === 0x04;
  } catch {
    return false;
  }
};

const isValidNonceB64 = (value: string): boolean => {
  try {
    return fromBase64Url(value).length === 16;
  } catch {
    return false;
  }
};

const isValidSignatureB64 = (value: string): boolean => {
  try {
    return fromBase64Url(value).length === 64;
  } catch {
    return false;
  }
};

const rememberSeenSiblingNonce = (seenSet: Set<string>, key: string): void => {
  if (seenSet.size >= MAX_SEEN_SIBLING_NONCES) {
    const oldest = seenSet.values().next().value;
    if (oldest !== undefined) seenSet.delete(oldest);
  }
  seenSet.add(key);
};

const siblingOfferPayload = (
  tacitusId: TacitusId,
  groupId: GroupId,
  fromDeviceId: string,
  toDeviceId: string,
  ephPublicKeyB64: string,
  handshakeNonce: string,
  sessionTimestamp: number,
): Uint8Array =>
  encodeUtf8(
    `tacitus/group-sibling/offer/v2|${tacitusId}|${groupId}|${fromDeviceId}|${toDeviceId}|${ephPublicKeyB64}|${handshakeNonce}|${sessionTimestamp}`,
  );

const siblingAnswerPayload = (
  tacitusId: TacitusId,
  groupId: GroupId,
  fromDeviceId: string,
  toDeviceId: string,
  ownEphPublicKeyB64: string,
  peerEphPublicKeyB64: string,
  answerNonce: string,
  offerNonce: string,
): Uint8Array =>
  encodeUtf8(
    `tacitus/group-sibling/answer/v2|${tacitusId}|${groupId}|${fromDeviceId}|${toDeviceId}|${ownEphPublicKeyB64}|${peerEphPublicKeyB64}|${answerNonce}|${offerNonce}`,
  );

const siblingSenderKeyAad = (
  tacitusId: TacitusId,
  groupId: GroupId,
  fromDeviceId: string,
  toDeviceId: string,
): Uint8Array =>
  encodeUtf8(
    `tacitus/group-sibling-sk/v2|${tacitusId}|${groupId}|${fromDeviceId}|${toDeviceId}`,
  );

const verifyOwnIdentitySignature = async (
  ownPublicKey: Uint8Array,
  payload: Uint8Array,
  signatureB64: string,
): Promise<boolean> => {
  try {
    const verifyKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(ownPublicKey),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyKey,
      toArrayBuffer(fromBase64Url(signatureB64)),
      toArrayBuffer(payload),
    );
  } catch {
    return false;
  }
};

const deriveSiblingAesKey = async (params: {
  tacitusId: TacitusId;
  groupId: GroupId;
  ownDeviceId: string;
  peerDeviceId: string;
  offerNonce: string;
  answerNonce: string;
  ownEphPrivateKey: CryptoKey;
  peerEphPublicRaw: Uint8Array;
}): Promise<CryptoKey> => {
  const peerPub = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(params.peerEphPublicRaw),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerPub },
    params.ownEphPrivateKey,
    256,
  );
  const hkdfKey = await crypto.subtle.importKey(
    'raw',
    sharedBits,
    'HKDF',
    false,
    ['deriveKey'],
  );
  const pair = [params.ownDeviceId, params.peerDeviceId].sort().join('|');
  const info = encodeUtf8(
    `tacitus/group-sibling-aes/v2|${params.tacitusId}|${params.groupId}|${pair}|${params.offerNonce}|${params.answerNonce}`,
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(SIBLING_KEY_SALT),
      info: toArrayBuffer(info),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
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
    fromDeviceId?: string,
  ) => MessaggioDecifrato;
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

  const isReady = (state: GroupSessionState): boolean => {
    const keyId = state.senderKey?.keyId();
    if (!keyId) return false;
    for (const [key, distributedKeyId] of state.distributedKeyIds.entries()) {
      if (
        state.ownId &&
        (key.startsWith(`${state.ownId}::`) || key === state.ownId)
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
    const parsed = parsePeerDeviceKey(targetKey);
    state.siblingPairwise.delete(parsed.deviceId);
    state.distributedKeyIds.delete(targetKey);
    state.receiverKeys.get(targetKey)?.forEach(key => key.free());
    state.receiverKeys.delete(targetKey);
  };

  const eliminaPeer = (state: GroupSessionState, peerId: TacitusId) => {
    const prefix = `${peerId}::`;
    for (const key of Array.from(state.pairwise.keys())) {
      if (key.startsWith(prefix)) {
        state.pairwise.get(key)?.free();
        state.pairwise.delete(key);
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
    state.siblingPairwise.clear();
    state.seenSiblingNonces.clear();
    state.lastSiblingOfferTimestamp.clear();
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
  ) => {
    const body = sessione.takeOutbound();
    if (body)
      sendPairwiseToDevice(groupId, peerId, deviceId, 'handshake', body);
  };

  const distribuisciChiaveSibling = async (
    groupId: GroupId,
    state: GroupSessionState,
    identita: LocalIdentity,
    siblingDeviceId: string,
  ): Promise<void> => {
    const targetKey = peerDeviceKey(identita.tacitusId, siblingDeviceId);
    const senderKey = state.senderKey;
    const sibling = state.siblingPairwise.get(siblingDeviceId);
    if (!senderKey || !sibling?.ready || !sibling.aesKey) return;
    const keyId = senderKey.keyId();
    if (state.distributedKeyIds.get(targetKey) === keyId) return;
    const localDeviceId = localDeviceIdOf(identita);
    try {
      const plaintext = encodeUtf8(senderKey.distributionJson());
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const aad = siblingSenderKeyAad(
        identita.tacitusId,
        groupId,
        localDeviceId,
        siblingDeviceId,
      );
      const ciphertext = new Uint8Array(
        await crypto.subtle.encrypt(
          {
            name: 'AES-GCM',
            iv: toArrayBuffer(iv),
            additionalData: toArrayBuffer(aad),
          },
          sibling.aesKey,
          toArrayBuffer(plaintext),
        ),
      );
      if (
        gruppi.get(groupId) !== state ||
        state.senderKey?.keyId() !== keyId ||
        state.siblingPairwise.get(siblingDeviceId) !== sibling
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

  const ensureSiblingHandshake = (
    identita: LocalIdentity,
    groupId: GroupId,
    state: GroupSessionState,
    siblingDeviceId: string,
    force = false,
  ): void => {
    const localDeviceId = localDeviceIdOf(identita);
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
    };
    state.siblingPairwise.set(siblingDeviceId, session);
    void (async () => {
      try {
        const ephPair = await crypto.subtle.generateKey(
          { name: 'ECDH', namedCurve: 'P-256' },
          false,
          ['deriveBits'],
        );
        const ephPubRaw = new Uint8Array(
          await crypto.subtle.exportKey('raw', ephPair.publicKey),
        );
        const ephPubB64 = toBase64Url(ephPubRaw);
        const handshakeNonce = toBase64Url(
          crypto.getRandomValues(new Uint8Array(16)),
        );
        const sessionTimestamp = nextSiblingOfferTimestamp();
        const signature = await sign(
          identita,
          siblingOfferPayload(
            identita.tacitusId,
            groupId,
            localDeviceId,
            siblingDeviceId,
            ephPubB64,
            handshakeNonce,
            sessionTimestamp,
          ),
        );
        if (
          gruppi.get(groupId) !== state ||
          state.siblingPairwise.get(siblingDeviceId) !== session
        ) {
          return;
        }
        session.ephPrivateKey = ephPair.privateKey;
        session.ephPublicRaw = ephPubRaw;
        session.offerNonce = handshakeNonce;
        session.offerTimestamp = sessionTimestamp;
        sendPairwiseToDevice(
          groupId,
          identita.tacitusId,
          siblingDeviceId,
          'handshake',
          JSON.stringify({
            v: 2,
            type: 'sibling.offer',
            ephPublicKey: ephPubB64,
            handshakeNonce,
            sessionTimestamp,
            signature: toBase64Url(signature),
          }),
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
    const senderCompositeKey = peerDeviceKey(identita.tacitusId, fromDeviceId);

    if (kind === 'sender_key') {
      const sibling = state.siblingPairwise.get(fromDeviceId);
      if (!sibling?.ready || !sibling.aesKey) {
        throw new Error('Connessione sicura del gruppo non pronta.');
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
      const plaintext = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(fromBase64Url(parsed.iv)),
          additionalData: toArrayBuffer(aad),
        },
        sibling.aesKey,
        toArrayBuffer(fromBase64Url(parsed.ct)),
      );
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
      parsed.v !== 2 ||
      !('type' in parsed) ||
      !('ephPublicKey' in parsed) ||
      typeof parsed.ephPublicKey !== 'string' ||
      !isValidUncompressedP256B64(parsed.ephPublicKey) ||
      !('handshakeNonce' in parsed) ||
      typeof parsed.handshakeNonce !== 'string' ||
      !isValidNonceB64(parsed.handshakeNonce) ||
      !('signature' in parsed) ||
      typeof parsed.signature !== 'string' ||
      !isValidSignatureB64(parsed.signature)
    ) {
      throw new Error('Richiesta di verifica dispositivo non valida.');
    }

    if (parsed.type === 'sibling.offer') {
      if (
        !('sessionTimestamp' in parsed) ||
        typeof parsed.sessionTimestamp !== 'number' ||
        !Number.isSafeInteger(parsed.sessionTimestamp) ||
        parsed.sessionTimestamp < 1
      ) {
        throw new Error('Richiesta di verifica dispositivo non valida.');
      }
      const existing = state.siblingPairwise.get(fromDeviceId);
      if (
        existing &&
        !existing.ready &&
        existing.initiating &&
        shouldInitiatePairwise(identita, identita.tacitusId, fromDeviceId)
      ) {
        return { prontaPairwise: false, pronto: isReady(state) };
      }
      const nonceKey = `${fromDeviceId}:${parsed.handshakeNonce}`;
      if (state.seenSiblingNonces.has(nonceKey)) {
        throw new Error('Offerta di handshake già utilizzata.');
      }
      const lastTimestamp = state.lastSiblingOfferTimestamp.get(fromDeviceId);
      if (
        lastTimestamp !== undefined &&
        parsed.sessionTimestamp <= lastTimestamp
      ) {
        throw new Error('Offerta di handshake scaduta.');
      }
      if (
        existing?.ready &&
        existing.peerEphPublicKeyB64 === parsed.ephPublicKey
      ) {
        throw new Error('Offerta di handshake già attiva.');
      }
      const validSig = await verifyOwnIdentitySignature(
        identita.publicKey,
        siblingOfferPayload(
          identita.tacitusId,
          groupId,
          fromDeviceId,
          localDeviceId,
          parsed.ephPublicKey,
          parsed.handshakeNonce,
          parsed.sessionTimestamp,
        ),
        parsed.signature,
      );
      if (!validSig) {
        throw new Error('Verifica dispositivo gemello non riuscita.');
      }
      rememberSeenSiblingNonce(state.seenSiblingNonces, nonceKey);
      state.lastSiblingOfferTimestamp.set(
        fromDeviceId,
        parsed.sessionTimestamp,
      );
      const peerEphRaw = fromBase64Url(parsed.ephPublicKey);
      const ephPair = await crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits'],
      );
      const ownEphRaw = new Uint8Array(
        await crypto.subtle.exportKey('raw', ephPair.publicKey),
      );
      const ownEphB64 = toBase64Url(ownEphRaw);
      const answerNonce = toBase64Url(
        crypto.getRandomValues(new Uint8Array(16)),
      );
      const signature = await sign(
        identita,
        siblingAnswerPayload(
          identita.tacitusId,
          groupId,
          localDeviceId,
          fromDeviceId,
          ownEphB64,
          parsed.ephPublicKey,
          answerNonce,
          parsed.handshakeNonce,
        ),
      );
      const aesKey = await deriveSiblingAesKey({
        tacitusId: identita.tacitusId,
        groupId,
        ownDeviceId: localDeviceId,
        peerDeviceId: fromDeviceId,
        offerNonce: parsed.handshakeNonce,
        answerNonce,
        ownEphPrivateKey: ephPair.privateKey,
        peerEphPublicRaw: peerEphRaw,
      });
      if (gruppi.get(groupId) !== state) {
        return { prontaPairwise: false, pronto: false };
      }
      state.siblingPairwise.set(fromDeviceId, {
        ready: true,
        initiating: false,
        aesKey,
        peerEphPublicKeyB64: parsed.ephPublicKey,
      });
      state.distributedKeyIds.delete(senderCompositeKey);
      sendPairwiseToDevice(
        groupId,
        identita.tacitusId,
        fromDeviceId,
        'handshake',
        JSON.stringify({
          v: 2,
          type: 'sibling.answer',
          ephPublicKey: ownEphB64,
          handshakeNonce: answerNonce,
          offerNonce: parsed.handshakeNonce,
          signature: toBase64Url(signature),
        }),
      );
      await distribuisciChiaveSibling(groupId, state, identita, fromDeviceId);
      return { prontaPairwise: true, pronto: isReady(state) };
    }

    if (parsed.type === 'sibling.answer') {
      const session = state.siblingPairwise.get(fromDeviceId);
      if (
        !session ||
        session.ready ||
        !session.ephPrivateKey ||
        !session.ephPublicRaw ||
        !session.offerNonce
      ) {
        throw new Error('Risposta di verifica dispositivo inattesa.');
      }
      if (
        !('offerNonce' in parsed) ||
        typeof parsed.offerNonce !== 'string' ||
        parsed.offerNonce !== session.offerNonce
      ) {
        throw new Error('Risposta di verifica dispositivo non corrispondente.');
      }
      const answerNonceKey = `${fromDeviceId}:ans:${parsed.handshakeNonce}`;
      if (state.seenSiblingNonces.has(answerNonceKey)) {
        throw new Error('Risposta di verifica dispositivo già utilizzata.');
      }
      const ownEphB64 = toBase64Url(session.ephPublicRaw);
      const validSig = await verifyOwnIdentitySignature(
        identita.publicKey,
        siblingAnswerPayload(
          identita.tacitusId,
          groupId,
          fromDeviceId,
          localDeviceId,
          parsed.ephPublicKey,
          ownEphB64,
          parsed.handshakeNonce,
          session.offerNonce,
        ),
        parsed.signature,
      );
      if (!validSig) {
        throw new Error('Verifica risposta dispositivo gemello non riuscita.');
      }
      rememberSeenSiblingNonce(state.seenSiblingNonces, answerNonceKey);
      const aesKey = await deriveSiblingAesKey({
        tacitusId: identita.tacitusId,
        groupId,
        ownDeviceId: localDeviceId,
        peerDeviceId: fromDeviceId,
        offerNonce: session.offerNonce,
        answerNonce: parsed.handshakeNonce,
        ownEphPrivateKey: session.ephPrivateKey,
        peerEphPublicRaw: fromBase64Url(parsed.ephPublicKey),
      });
      if (
        gruppi.get(groupId) !== state ||
        state.siblingPairwise.get(fromDeviceId) !== session
      ) {
        return { prontaPairwise: false, pronto: false };
      }
      session.ready = true;
      session.aesKey = aesKey;
      session.peerEphPublicKeyB64 = parsed.ephPublicKey;
      session.ephPrivateKey = undefined;
      session.ephPublicRaw = undefined;
      await distribuisciChiaveSibling(groupId, state, identita, fromDeviceId);
      return { prontaPairwise: true, pronto: isReady(state) };
    }

    throw new Error('Richiesta di verifica dispositivo non valida.');
  };

  const distribuisciChiave = (
    groupId: GroupId,
    state: GroupSessionState,
    peerId: TacitusId,
    deviceId: string,
  ) => {
    const targetKey = peerDeviceKey(peerId, deviceId);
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
    `${identita.tacitusId}::${localDeviceIdOf(identita)}` <
    `${peerId}::${deviceId}`;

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
        pairwise: new Map(),
        siblingPairwise: new Map(),
        seenSiblingNonces: new Set(),
        lastSiblingOfferTimestamp: new Map(),
        distributedKeyIds: new Map(),
        receiverKeys: new Map(),
        lastSyncedPeers: new Set(),
      };
      gruppi.set(groupId, state);
    } else {
      state.ownId = identita.tacitusId;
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
    }

    const hasNonLegacyOnlineDevice =
      onlineDevicesByMember !== undefined &&
      Object.values(onlineDevicesByMember).some(devs =>
        devs.some(d => d !== LEGACY_DEVICE_ID),
      );
    const localHasDeviceId = localDevice !== LEGACY_DEVICE_ID;
    const targets: Array<{ peerId: TacitusId; deviceId: string }> = [];
    for (const peerId of nextPeerSet) {
      const prefix = `${peerId}::`;
      const onlineDevices = onlineDevicesByMember?.[peerId] ?? [];
      if (onlineDevices.some(d => d !== LEGACY_DEVICE_ID)) {
        const legacyKey = peerDeviceKey(peerId, LEGACY_DEVICE_ID);
        const existingLegacy = state.pairwise.get(legacyKey);
        if (existingLegacy && !existingLegacy.ready) {
          eliminaPeerDevice(state, legacyKey);
        }
      }
      const existingDevices: string[] = [];
      for (const existingKey of state.pairwise.keys()) {
        if (existingKey.startsWith(prefix)) {
          existingDevices.push(parsePeerDeviceKey(existingKey).deviceId);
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
      const targetKey = peerDeviceKey(peerId, deviceId);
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
          inviaHandshakeInUscita(groupId, peerId, deviceId, sessione);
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

    const senderCompositeKey = peerDeviceKey(fromId, fromDeviceId);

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
        throw new Error('Connessione sicura del gruppo non pronta.');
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
        const stillAllowed =
          state.lastSyncedPeers.has(fromId) ||
          isOwnSiblingDevice(identita, fromId, fromDeviceId);
        if (
          gruppi.get(groupId) !== state ||
          state.pairwise.get(senderCompositeKey) !== sessione ||
          !stillAllowed
        ) {
          return { prontaPairwise: false, pronto: isReady(state) };
        }
        sessione.completeSignature(signature);
      }

      inviaHandshakeInUscita(groupId, fromId, fromDeviceId, sessione);
      if (sessione.ready) {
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
    if (deviceId !== undefined) {
      return (
        state.pairwise.get(peerDeviceKey(peerId, deviceId))?.ready === true ||
        (!state.lastSyncedPeers.has(peerId) &&
          state.siblingPairwise.get(deviceId)?.ready === true)
      );
    }
    const prefix = `${peerId}::`;
    for (const [key, sessione] of state.pairwise.entries()) {
      if (key.startsWith(prefix) && sessione.ready) return true;
    }
    if (!state.lastSyncedPeers.has(peerId)) {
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
    const targetKey = peerDeviceKey(peerId, deviceId);
    if (isOwnSiblingDevice(identita, peerId, deviceId)) {
      if (state.siblingPairwise.has(deviceId)) {
        if (!force) return false;
        state.siblingPairwise.delete(deviceId);
        state.distributedKeyIds.delete(targetKey);
      }
      ensureSiblingHandshake(identita, groupId, state, deviceId, true);
      return true;
    }
    if (state.pairwise.has(targetKey)) {
      if (!force) return false;
      state.pairwise.get(targetKey)?.free();
      state.pairwise.delete(targetKey);
      state.distributedKeyIds.delete(targetKey);
    }
    try {
      const sessione = PeerSession.start(identityDocument(identita), peerId);
      state.pairwise.set(targetKey, sessione);
      inviaHandshakeInUscita(groupId, peerId, deviceId, sessione);
      return true;
    } catch {
      state.pairwise.get(targetKey)?.free();
      state.pairwise.delete(targetKey);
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
          const { peerId, deviceId } = parsePeerDeviceKey(compositeKey);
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
            const { peerId, deviceId } = parsePeerDeviceKey(compositeKey);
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
          const { peerId, deviceId } = parsePeerDeviceKey(compositeKey);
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
        pairwise: new Map(),
        siblingPairwise: new Map(),
        seenSiblingNonces: new Set(),
        lastSiblingOfferTimestamp: new Map(),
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
        const { peerId, deviceId } = parsePeerDeviceKey(rawKey);
        if (!isAllowedKey(peerId, deviceId)) return;
        try {
          const sessione = PeerSession.importStateJson(
            identityDocument(identita),
            peerId,
            json,
          );
          if (sessione.ready) {
            state.pairwise.set(peerDeviceKey(peerId, deviceId), sessione);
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
          const { peerId, deviceId } = parsePeerDeviceKey(rawKey);
          if (
            peerId !== identita.tacitusId &&
            isAllowedKey(peerId, deviceId) &&
            keyId === activeKeyId
          ) {
            state.distributedKeyIds.set(peerDeviceKey(peerId, deviceId), keyId);
          }
        });
      }
      Object.entries(entry.receiverKeys).forEach(([rawKey, keyMap]) => {
        const { peerId, deviceId } = parsePeerDeviceKey(rawKey);
        if (!isAllowedKey(peerId, deviceId)) return;
        const compositeKey = peerDeviceKey(peerId, deviceId);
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
      peerDeviceKey(senderId, fromDeviceId),
    );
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

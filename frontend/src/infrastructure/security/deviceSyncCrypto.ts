import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import {
  sign,
  unsealIdentityMaterial,
  type LocalIdentity,
} from '../identity/identityProvider';
import {
  MLDSA65_SEED_BYTES,
  pqOpenPairingBundle,
  pqSealPairingBundle,
} from '../protocol/protocolAdapter';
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
  isValidNonceB64,
  openAesGcmBytes,
  sealAesGcmBytes,
  toArrayBufferBytes,
  verifyHybridIdentitySignature,
} from './signedEcdhChannel';

const HANDSHAKE_OFFER_PREFIX = new TextEncoder().encode(
  'tacitus/device-sync-pq/offer/v5',
);
const HANDSHAKE_ANSWER_PREFIX = new TextEncoder().encode(
  'tacitus/device-sync-pq/answer/v5',
);
const HKDF_SALT = new TextEncoder().encode('tacitus/device-sync-salt/v5');
const SYNC_AAD = new TextEncoder().encode('tacitus/device-sync-frame/v5');
const ACCOUNT_SYNC_HKDF_SALT = new TextEncoder().encode(
  'tacitus/account-sync/v5',
);
const PAIR_MAX_KEY_BUNDLE_BYTES = 32 * 1024;
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export type AccountSyncContext = Readonly<{
  tacitusId: TacitusId;
  fromDeviceId: string;
  toDeviceId: string;
}>;

export type SyncHandshakeOffer = {
  kind: 'sync.pq.offer';
  ephKemEk: string;
  handshakeNonce: string;
  sessionTimestamp: number;
  signature: string;
};

export type SyncHandshakeAnswer = {
  kind: 'sync.pq.answer';
  ephKemCt: string;
  offerNonce: string;
  handshakeNonce: string;
  sessionTimestamp: number;
  signature: string;
};

export type SyncHandshakeMessage = SyncHandshakeOffer | SyncHandshakeAnswer;

export type PeerSyncHandshakeResult = {
  readonly key?: CryptoKey;
  readonly reply?: SyncHandshakeMessage;
};

type EncryptedSyncFrame = {
  v: 1;
  iv: string;
  ct: string;
};

type EncryptedAccountSyncFrame = {
  v: 'acct1';
  iv: string;
  ct: string;
};

type LocalOfferState = {
  ekB64: string;
  skB64: string;
  handshakeNonce: string;
  handshakeNonceRaw: Uint8Array;
  offerMessage?: SyncHandshakeOffer;
};

const localOffersByScope = new Map<string, LocalOfferState>();
const peerSyncKeys = new Map<string, CryptoKey>();
let accountSyncKeyCache = new WeakMap<LocalIdentity, Promise<CryptoKey>>();
const replayGuard = createReplayGuard();
const monotonicTimestamps = createMonotonicTimestampGenerator();

const buildOfferPayload = (
  tacitusId: string,
  deviceId: string,
  ephKemEk: Uint8Array,
  handshakeNonce: Uint8Array,
  sessionTimestamp: number,
): Uint8Array => {
  const meta = utf8Encoder.encode(`|${tacitusId}|${deviceId}|`);
  const tsBytes = utf8Encoder.encode(`|${sessionTimestamp}`);
  const payload = new Uint8Array(
    HANDSHAKE_OFFER_PREFIX.length +
      meta.length +
      ephKemEk.length +
      handshakeNonce.length +
      tsBytes.length,
  );
  let offset = 0;
  payload.set(HANDSHAKE_OFFER_PREFIX, offset);
  offset += HANDSHAKE_OFFER_PREFIX.length;
  payload.set(meta, offset);
  offset += meta.length;
  payload.set(ephKemEk, offset);
  offset += ephKemEk.length;
  payload.set(handshakeNonce, offset);
  offset += handshakeNonce.length;
  payload.set(tsBytes, offset);
  return payload;
};

const buildAnswerPayload = (
  tacitusId: string,
  responderDeviceId: string,
  initiatorDeviceId: string,
  ephKemCt: Uint8Array,
  offerNonce: Uint8Array,
  handshakeNonce: Uint8Array,
  sessionTimestamp: number,
): Uint8Array => {
  const meta = utf8Encoder.encode(
    `|${tacitusId}|${responderDeviceId}|${initiatorDeviceId}|`,
  );
  const tsBytes = utf8Encoder.encode(`|${sessionTimestamp}`);
  const payload = new Uint8Array(
    HANDSHAKE_ANSWER_PREFIX.length +
      meta.length +
      ephKemCt.length +
      offerNonce.length +
      handshakeNonce.length +
      tsBytes.length,
  );
  let offset = 0;
  payload.set(HANDSHAKE_ANSWER_PREFIX, offset);
  offset += HANDSHAKE_ANSWER_PREFIX.length;
  payload.set(meta, offset);
  offset += meta.length;
  payload.set(ephKemCt, offset);
  offset += ephKemCt.length;
  payload.set(offerNonce, offset);
  offset += offerNonce.length;
  payload.set(handshakeNonce, offset);
  offset += handshakeNonce.length;
  payload.set(tsBytes, offset);
  return payload;
};

const buildSyncHkdfInfo = (
  tacitusId: string,
  initiatorDeviceId: string,
  responderDeviceId: string,
  offerNonce: string,
  answerNonce: string,
): Uint8Array =>
  utf8Encoder.encode(
    `tacitus/device-sync-aes/v5|${tacitusId}|${initiatorDeviceId}|${responderDeviceId}|${offerNonce}|${answerNonce}`,
  );

const getOrCreateLocalOffer = (scope: string): LocalOfferState => {
  const existing = localOffersByScope.get(scope);
  if (existing) return existing;
  const pair = generateHybridKemPair();
  const nonce = generateHandshakeNonce();
  const state: LocalOfferState = {
    ekB64: pair.ekB64,
    skB64: pair.skB64,
    handshakeNonce: nonce.b64,
    handshakeNonceRaw: nonce.raw,
  };
  localOffersByScope.set(scope, state);
  return state;
};

export const resetDeviceSyncSession = (): void => {
  localOffersByScope.clear();
  peerSyncKeys.clear();
};

export const resetDeviceSyncCrypto = (): void => {
  localOffersByScope.clear();
  peerSyncKeys.clear();
  accountSyncKeyCache = new WeakMap();
  replayGuard.clear();
  monotonicTimestamps.reset();
};

export const deletePeerSyncKey = (peerDeviceId: string): void => {
  peerSyncKeys.delete(peerDeviceId);
  const suffix = `::${peerDeviceId}`;
  for (const key of Array.from(localOffersByScope.keys())) {
    if (key.endsWith(suffix)) {
      localOffersByScope.delete(key);
    }
  }
};

export const getPeerSyncKey = (peerDeviceId: string): CryptoKey | undefined =>
  peerSyncKeys.get(peerDeviceId);

export const getActivePeerSyncDeviceIds = (): string[] =>
  Array.from(peerSyncKeys.keys());

export const createSignedSyncHandshake = async (
  identity: LocalIdentity,
  localDeviceId: string,
  peerDeviceId?: string,
): Promise<SyncHandshakeOffer> => {
  const scope = peerDeviceId
    ? `${localDeviceId}::${peerDeviceId}`
    : localDeviceId;
  const offerState = getOrCreateLocalOffer(scope);
  const sessionTimestamp = monotonicTimestamps.next();
  const payload = buildOfferPayload(
    identity.tacitusId,
    localDeviceId,
    fromBase64Url(offerState.ekB64),
    offerState.handshakeNonceRaw,
    sessionTimestamp,
  );
  let signature: Uint8Array;
  try {
    signature = await sign(identity, payload);
  } catch (err) {
    if (
      localOffersByScope.get(scope) === offerState &&
      !offerState.offerMessage
    ) {
      localOffersByScope.delete(scope);
    }
    throw err;
  }
  const message: SyncHandshakeOffer = {
    kind: 'sync.pq.offer',
    ephKemEk: offerState.ekB64,
    handshakeNonce: offerState.handshakeNonce,
    sessionTimestamp,
    signature: toBase64Url(signature),
  };
  offerState.offerMessage = message;
  return message;
};

export const parseSyncHandshake = (
  raw: string,
): SyncHandshakeMessage | undefined => {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return undefined;
    }
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.handshakeNonce !== 'string' ||
      !isValidNonceB64(obj.handshakeNonce) ||
      typeof obj.sessionTimestamp !== 'number' ||
      !Number.isSafeInteger(obj.sessionTimestamp) ||
      obj.sessionTimestamp < 1 ||
      typeof obj.signature !== 'string' ||
      !isValidHybridSignatureB64(obj.signature)
    ) {
      return undefined;
    }
    if (obj.kind === 'sync.pq.offer') {
      if (
        typeof obj.ephKemEk !== 'string' ||
        !isValidHybridKemEkB64(obj.ephKemEk)
      ) {
        return undefined;
      }
      return {
        kind: 'sync.pq.offer',
        ephKemEk: obj.ephKemEk,
        handshakeNonce: obj.handshakeNonce,
        sessionTimestamp: obj.sessionTimestamp,
        signature: obj.signature,
      };
    }
    if (obj.kind === 'sync.pq.answer') {
      if (
        typeof obj.ephKemCt !== 'string' ||
        !isValidHybridKemCtB64(obj.ephKemCt) ||
        typeof obj.offerNonce !== 'string' ||
        !isValidNonceB64(obj.offerNonce)
      ) {
        return undefined;
      }
      return {
        kind: 'sync.pq.answer',
        ephKemCt: obj.ephKemCt,
        offerNonce: obj.offerNonce,
        handshakeNonce: obj.handshakeNonce,
        sessionTimestamp: obj.sessionTimestamp,
        signature: obj.signature,
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
};

const verifyWithPublicKeyB64 = (
  publicKeyB64: string,
  payload: Uint8Array,
  signatureRaw: Uint8Array,
): boolean => {
  try {
    return verifyHybridIdentitySignature(
      fromBase64Url(publicKeyB64),
      payload,
      signatureRaw,
    );
  } catch {
    return false;
  }
};

const verifyPeerSignature = (
  peerIdentityPublicKeyB64: string,
  fallbackPeerPublicKeyB64: string | undefined,
  payload: Uint8Array,
  signatureRaw: Uint8Array,
): boolean => {
  if (verifyWithPublicKeyB64(peerIdentityPublicKeyB64, payload, signatureRaw)) {
    return true;
  }
  if (
    fallbackPeerPublicKeyB64 &&
    fallbackPeerPublicKeyB64 !== peerIdentityPublicKeyB64
  ) {
    return verifyWithPublicKeyB64(
      fallbackPeerPublicKeyB64,
      payload,
      signatureRaw,
    );
  }
  return false;
};

export const verifyAndEstablishPeerSyncKey = async (params: {
  tacitusId: string;
  localIdentity: LocalIdentity;
  localDeviceId?: string;
  peerDeviceId: string;
  peerIdentityPublicKeyB64: string;
  fallbackPeerPublicKeyB64?: string;
  handshake: SyncHandshakeMessage;
}): Promise<PeerSyncHandshakeResult> => {
  if (
    !Number.isSafeInteger(params.handshake.sessionTimestamp) ||
    params.handshake.sessionTimestamp < 1
  ) {
    throw new Error('Richiesta di sincronizzazione non valida.');
  }
  const localId = params.localDeviceId || '__default__';
  const scopedKey = `${localId}::${params.peerDeviceId}`;

  if (params.handshake.kind === 'sync.pq.offer') {
    if (
      !isValidHybridKemEkB64(params.handshake.ephKemEk) ||
      !isValidNonceB64(params.handshake.handshakeNonce) ||
      !isValidHybridSignatureB64(params.handshake.signature)
    ) {
      throw new Error('Richiesta di sincronizzazione non valida.');
    }
    const nonceKey = `${params.peerDeviceId}:${params.handshake.handshakeNonce}`;
    if (replayGuard.hasNonce(nonceKey)) {
      throw new Error('Richiesta di sincronizzazione già utilizzata.');
    }
    if (
      !replayGuard.isTimestampFresh(
        params.peerDeviceId,
        params.handshake.sessionTimestamp,
      )
    ) {
      throw new Error('Richiesta di sincronizzazione non aggiornata.');
    }
    const ekRaw = fromBase64Url(params.handshake.ephKemEk);
    const nonceRaw = fromBase64Url(params.handshake.handshakeNonce);
    const sigRaw = fromBase64Url(params.handshake.signature);
    const payload = buildOfferPayload(
      params.tacitusId,
      params.peerDeviceId,
      ekRaw,
      nonceRaw,
      params.handshake.sessionTimestamp,
    );
    if (
      !verifyPeerSignature(
        params.peerIdentityPublicKeyB64,
        params.fallbackPeerPublicKeyB64,
        payload,
        sigRaw,
      )
    ) {
      throw new Error('Verifica del dispositivo non riuscita.');
    }

    const pendingOffer =
      localOffersByScope.get(scopedKey) ??
      (params.localDeviceId
        ? localOffersByScope.get(params.localDeviceId)
        : undefined);
    if (
      pendingOffer?.offerMessage &&
      !peerSyncKeys.has(params.peerDeviceId) &&
      params.localDeviceId &&
      params.localDeviceId < params.peerDeviceId
    ) {
      return { reply: pendingOffer.offerMessage };
    }

    replayGuard.recordNonce(nonceKey);
    replayGuard.recordTimestamp(
      params.peerDeviceId,
      params.handshake.sessionTimestamp,
    );
    localOffersByScope.delete(scopedKey);

    const answerNonce = generateHandshakeNonce();
    const answerTimestamp = monotonicTimestamps.next();
    const responderDeviceId = params.localDeviceId ?? '';
    const hkdfInfo = buildSyncHkdfInfo(
      params.tacitusId,
      params.peerDeviceId,
      responderDeviceId,
      params.handshake.handshakeNonce,
      answerNonce.b64,
    );
    const { ctB64, aesKey } = await encapsulateHybridAesGcmKey({
      peerEkB64: params.handshake.ephKemEk,
      salt: HKDF_SALT,
      info: hkdfInfo,
    });
    const answerPayload = buildAnswerPayload(
      params.tacitusId,
      responderDeviceId,
      params.peerDeviceId,
      fromBase64Url(ctB64),
      nonceRaw,
      answerNonce.raw,
      answerTimestamp,
    );
    const answerSig = await sign(params.localIdentity, answerPayload);
    const reply: SyncHandshakeAnswer = {
      kind: 'sync.pq.answer',
      ephKemCt: ctB64,
      offerNonce: params.handshake.handshakeNonce,
      handshakeNonce: answerNonce.b64,
      sessionTimestamp: answerTimestamp,
      signature: toBase64Url(answerSig),
    };
    peerSyncKeys.set(params.peerDeviceId, aesKey);
    return { key: aesKey, reply };
  }

  if (
    !isValidHybridKemCtB64(params.handshake.ephKemCt) ||
    !isValidNonceB64(params.handshake.offerNonce) ||
    !isValidNonceB64(params.handshake.handshakeNonce) ||
    !isValidHybridSignatureB64(params.handshake.signature)
  ) {
    throw new Error('Risposta di sincronizzazione non valida.');
  }
  const materialScope = localOffersByScope.has(scopedKey)
    ? scopedKey
    : params.localDeviceId && localOffersByScope.has(params.localDeviceId)
      ? params.localDeviceId
      : undefined;
  const pendingOffer = materialScope
    ? localOffersByScope.get(materialScope)
    : undefined;
  if (
    !pendingOffer ||
    pendingOffer.handshakeNonce !== params.handshake.offerNonce
  ) {
    throw new Error('Risposta di sincronizzazione inattesa.');
  }

  const answerNonceKey = `${params.peerDeviceId}:ans:${params.handshake.handshakeNonce}`;
  if (replayGuard.hasNonce(answerNonceKey)) {
    throw new Error('Risposta di sincronizzazione già utilizzata.');
  }
  if (
    !replayGuard.isTimestampFresh(
      params.peerDeviceId,
      params.handshake.sessionTimestamp,
    )
  ) {
    throw new Error('Risposta di sincronizzazione non aggiornata.');
  }

  const ctRaw = fromBase64Url(params.handshake.ephKemCt);
  const offerNonceRaw = fromBase64Url(params.handshake.offerNonce);
  const answerNonceRaw = fromBase64Url(params.handshake.handshakeNonce);
  const sigRaw = fromBase64Url(params.handshake.signature);
  const initiatorDeviceId = params.localDeviceId ?? '';
  const payload = buildAnswerPayload(
    params.tacitusId,
    params.peerDeviceId,
    initiatorDeviceId,
    ctRaw,
    offerNonceRaw,
    answerNonceRaw,
    params.handshake.sessionTimestamp,
  );
  if (
    !verifyPeerSignature(
      params.peerIdentityPublicKeyB64,
      params.fallbackPeerPublicKeyB64,
      payload,
      sigRaw,
    )
  ) {
    throw new Error('Verifica del dispositivo non riuscita.');
  }

  replayGuard.recordNonce(answerNonceKey);
  replayGuard.recordTimestamp(
    params.peerDeviceId,
    params.handshake.sessionTimestamp,
  );
  const hkdfInfo = buildSyncHkdfInfo(
    params.tacitusId,
    initiatorDeviceId,
    params.peerDeviceId,
    params.handshake.offerNonce,
    params.handshake.handshakeNonce,
  );
  const aesKey = await decapsulateHybridAesGcmKey({
    ownSkB64: pendingOffer.skB64,
    peerCtB64: params.handshake.ephKemCt,
    salt: HKDF_SALT,
    info: hkdfInfo,
  });
  if (materialScope) {
    localOffersByScope.delete(materialScope);
  }
  peerSyncKeys.set(params.peerDeviceId, aesKey);
  return { key: aesKey };
};

export const encryptSyncPayload = async (
  key: CryptoKey,
  envelope: unknown,
): Promise<string> => {
  const plaintext = utf8Encoder.encode(JSON.stringify(envelope));
  const { iv, ciphertext } = await sealAesGcmBytes(key, plaintext, SYNC_AAD);
  const frame: EncryptedSyncFrame = {
    v: 1,
    iv: toBase64Url(iv),
    ct: toBase64Url(ciphertext),
  };
  return JSON.stringify(frame);
};

export const decryptSyncPayload = async (
  key: CryptoKey,
  raw: string,
): Promise<unknown> => {
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Messaggio di sincronizzazione non valido.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1 || typeof obj.iv !== 'string' || typeof obj.ct !== 'string') {
    throw new Error('Messaggio di sincronizzazione non valido.');
  }
  const plaintext = await openAesGcmBytes(
    key,
    fromBase64Url(obj.iv),
    fromBase64Url(obj.ct),
    SYNC_AAD,
  );
  return JSON.parse(utf8Decoder.decode(plaintext));
};

const buildAccountSyncAad = (context: AccountSyncContext): Uint8Array => {
  const tacitusId = parseTacitusId(context.tacitusId);
  if (!context.fromDeviceId.trim() || !context.toDeviceId.trim()) {
    throw new Error('Contesto di sincronizzazione account non valido.');
  }
  return utf8Encoder.encode(
    `${tacitusId}|${context.fromDeviceId}|${context.toDeviceId}`,
  );
};

export const deriveAccountSyncKey = async (
  identityPrivateKeyPkcs8: Uint8Array,
  identityMldsa65Seed: Uint8Array,
  tacitusId: TacitusId,
): Promise<CryptoKey> => {
  if (
    identityPrivateKeyPkcs8.byteLength === 0 ||
    identityMldsa65Seed.byteLength !== MLDSA65_SEED_BYTES
  ) {
    throw new Error('Chiave privata di identità non valida.');
  }
  const canonicalId = parseTacitusId(tacitusId);
  const combinedIkm = new Uint8Array(
    identityPrivateKeyPkcs8.byteLength + identityMldsa65Seed.byteLength,
  );
  combinedIkm.set(identityPrivateKeyPkcs8, 0);
  combinedIkm.set(identityMldsa65Seed, identityPrivateKeyPkcs8.byteLength);
  try {
    const hkdfKey = await crypto.subtle.importKey(
      'raw',
      toArrayBufferBytes(combinedIkm),
      'HKDF',
      false,
      ['deriveKey'],
    );
    return await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-384',
        salt: toArrayBufferBytes(ACCOUNT_SYNC_HKDF_SALT),
        info: toArrayBufferBytes(utf8Encoder.encode(canonicalId)),
      },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  } finally {
    combinedIkm.fill(0);
  }
};

export const getAccountSyncKeyForIdentity = async (
  identity: LocalIdentity,
): Promise<CryptoKey | undefined> => {
  if (!identity.sealedIdentityKey) return undefined;
  let pending = accountSyncKeyCache.get(identity);
  if (!pending) {
    pending = (async () => {
      const { p256Pkcs8, mldsa65Seed } = await unsealIdentityMaterial(identity);
      try {
        return await deriveAccountSyncKey(
          p256Pkcs8,
          mldsa65Seed,
          identity.tacitusId,
        );
      } finally {
        p256Pkcs8.fill(0);
        mldsa65Seed.fill(0);
      }
    })();
    accountSyncKeyCache.set(identity, pending);
    void pending.catch(() => {
      if (accountSyncKeyCache.get(identity) === pending) {
        accountSyncKeyCache.delete(identity);
      }
    });
  }
  return pending;
};

export const encryptAccountSyncPayload = async (
  key: CryptoKey,
  envelope: unknown,
  context: AccountSyncContext,
): Promise<string> => {
  const aad = buildAccountSyncAad(context);
  const plaintext = utf8Encoder.encode(JSON.stringify(envelope));
  const { iv, ciphertext } = await sealAesGcmBytes(key, plaintext, aad);
  const frame: EncryptedAccountSyncFrame = {
    v: 'acct1',
    iv: toBase64Url(iv),
    ct: toBase64Url(ciphertext),
  };
  return JSON.stringify(frame);
};

export const decryptAccountSyncPayload = async (
  key: CryptoKey,
  raw: string,
  context: AccountSyncContext,
): Promise<unknown> => {
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Messaggio di sincronizzazione non valido.');
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.v !== 'acct1' ||
    typeof obj.iv !== 'string' ||
    typeof obj.ct !== 'string'
  ) {
    throw new Error('Messaggio di sincronizzazione non valido.');
  }
  const iv = fromBase64Url(obj.iv);
  if (iv.byteLength !== 12) {
    throw new Error('Messaggio di sincronizzazione non valido.');
  }
  const plaintext = await openAesGcmBytes(
    key,
    iv,
    fromBase64Url(obj.ct),
    buildAccountSyncAad(context),
  );
  return JSON.parse(utf8Decoder.decode(plaintext));
};

export const detectSyncEnvelopeVersion = (
  raw: string,
): 1 | 'acct1' | undefined => {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return undefined;
    }
    const v = (parsed as Record<string, unknown>).v;
    if (v === 1 || v === 'acct1') return v;
    return undefined;
  } catch {
    return undefined;
  }
};

type PairingKeyBundlePlaintext = {
  v: 5;
  tacitusId: TacitusId;
  identityNickname: string;
  nickname: string;
  nicknameUpdatedAt?: number;
  identityPkcs8Base64: string;
  identityMldsa65SeedBase64: string;
};

const pairingBundleAad = (tacitusId: TacitusId, deviceId: string): string =>
  `tacitus/device-pair/v5|${parseTacitusId(tacitusId)}|${parseTacitusId(deviceId)}`;

export const encryptPairingKeyBundle = (params: {
  tacitusId: TacitusId;
  identityNickname: string;
  nickname: string;
  nicknameUpdatedAt?: number;
  identityPkcs8: Uint8Array;
  identityMldsa65Seed: Uint8Array;
  deviceId: string;
  peerEphKemEkB64: string;
}): string => {
  if (params.identityMldsa65Seed.length !== MLDSA65_SEED_BYTES) {
    throw new Error('Materiale crittografico di accoppiamento non valido.');
  }
  const canonicalTacitusId = parseTacitusId(params.tacitusId);
  const payload: PairingKeyBundlePlaintext = {
    v: 5,
    tacitusId: canonicalTacitusId,
    identityNickname: params.identityNickname,
    nickname: params.nickname,
    ...(params.nicknameUpdatedAt !== undefined &&
    Number.isSafeInteger(params.nicknameUpdatedAt) &&
    params.nicknameUpdatedAt >= 1
      ? { nicknameUpdatedAt: params.nicknameUpdatedAt }
      : {}),
    identityPkcs8Base64: toBase64Url(params.identityPkcs8),
    identityMldsa65SeedBase64: toBase64Url(params.identityMldsa65Seed),
  };
  const serialized = pqSealPairingBundle(
    params.peerEphKemEkB64,
    JSON.stringify(payload),
    pairingBundleAad(canonicalTacitusId, params.deviceId),
  );
  if (utf8Encoder.encode(serialized).length > PAIR_MAX_KEY_BUNDLE_BYTES) {
    throw new Error('Dati di collegamento del dispositivo troppo grandi.');
  }
  return serialized;
};

export const decryptPairingKeyBundle = (params: {
  ephKemSkB64: string;
  tacitusId: TacitusId;
  deviceId: string;
  keyBundleJson: string;
}): {
  tacitusId: TacitusId;
  identityNickname: string;
  nickname: string;
  nicknameUpdatedAt?: number;
  identityPkcs8: Uint8Array;
  identityMldsa65Seed: Uint8Array;
} => {
  const expectedTacitusId = parseTacitusId(params.tacitusId);
  const plaintextJson = pqOpenPairingBundle(
    params.ephKemSkB64,
    params.keyBundleJson,
    pairingBundleAad(expectedTacitusId, params.deviceId),
  );
  const inner = JSON.parse(plaintextJson) as unknown;
  if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) {
    throw new Error('Dati di collegamento del dispositivo non validi.');
  }
  const payload = inner as Record<string, unknown>;
  if (
    payload.v !== 5 ||
    typeof payload.tacitusId !== 'string' ||
    typeof payload.identityNickname !== 'string' ||
    typeof payload.nickname !== 'string' ||
    typeof payload.identityPkcs8Base64 !== 'string' ||
    typeof payload.identityMldsa65SeedBase64 !== 'string' ||
    (payload.nicknameUpdatedAt !== undefined &&
      (typeof payload.nicknameUpdatedAt !== 'number' ||
        !Number.isSafeInteger(payload.nicknameUpdatedAt) ||
        payload.nicknameUpdatedAt < 1))
  ) {
    throw new Error('Dati di collegamento del dispositivo non validi.');
  }
  const bundleTacitusId = parseTacitusId(payload.tacitusId);
  if (bundleTacitusId !== expectedTacitusId) {
    throw new Error('I dati ricevuti appartengono a un altro Tacitus ID.');
  }
  const identityPkcs8 = fromBase64Url(payload.identityPkcs8Base64);
  const identityMldsa65Seed = fromBase64Url(payload.identityMldsa65SeedBase64);
  if (
    identityPkcs8.length === 0 ||
    identityMldsa65Seed.length !== MLDSA65_SEED_BYTES
  ) {
    identityPkcs8.fill(0);
    identityMldsa65Seed.fill(0);
    throw new Error('Dati di collegamento del dispositivo non validi.');
  }
  return {
    tacitusId: bundleTacitusId,
    identityNickname: payload.identityNickname.trim().toLowerCase(),
    nickname: payload.nickname.trim().toLowerCase(),
    ...(typeof payload.nicknameUpdatedAt === 'number'
      ? { nicknameUpdatedAt: payload.nicknameUpdatedAt }
      : {}),
    identityPkcs8,
    identityMldsa65Seed,
  };
};

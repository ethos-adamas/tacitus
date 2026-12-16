import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import {
  sign,
  unsealIdentityPkcs8,
  type LocalIdentity,
} from '../identity/identityProvider';
import {
  createMonotonicTimestampGenerator,
  createReplayGuard,
  deriveEcdhAesGcmKey,
  generateEcdhP256KeyPair,
  generateHandshakeNonce,
  openAesGcmBytes,
  sealAesGcmBytes,
  toArrayBufferBytes,
  verifyEcdsaP256Signature,
} from './signedEcdhChannel';

const HANDSHAKE_PREFIX = new TextEncoder().encode(
  'tacitus/device-sync-ecdh/v2',
);
const HKDF_SALT = new TextEncoder().encode('tacitus/device-sync-salt/v2');
const SYNC_AAD = new TextEncoder().encode('tacitus/device-sync-frame/v1');
const ACCOUNT_SYNC_HKDF_SALT = new TextEncoder().encode(
  'tacitus/account-sync/v1',
);
const PAIR_HKDF_SALT = new TextEncoder().encode('tacitus/device-pair/v2');
const PAIR_MAX_KEY_BUNDLE_BYTES = 32 * 1024;

export type AccountSyncContext = Readonly<{
  tacitusId: TacitusId;
  fromDeviceId: string;
  toDeviceId: string;
}>;

export type SyncHandshakeMessage = {
  kind: 'sync.ecdh';
  ephemeralPublicKey: string;
  handshakeNonce: string;
  sessionTimestamp: number;
  signature: string;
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

type LocalHandshakeState = {
  privateKey: CryptoKey;
  publicKeyRaw: Uint8Array;
  handshakeNonce: string;
  handshakeNonceRaw: Uint8Array;
};

const localHandshakesByScope = new Map<string, Promise<LocalHandshakeState>>();
const peerSyncKeys = new Map<string, CryptoKey>();
let accountSyncKeyCache = new WeakMap<LocalIdentity, Promise<CryptoKey>>();
const replayGuard = createReplayGuard();
const monotonicTimestamps = createMonotonicTimestampGenerator();

const buildHandshakePayload = (
  tacitusId: string,
  deviceId: string,
  ephemeralPublicKey: Uint8Array,
  handshakeNonce: Uint8Array,
  sessionTimestamp: number,
): Uint8Array => {
  const meta = new TextEncoder().encode(`|${tacitusId}|${deviceId}|`);
  const tsBytes = new TextEncoder().encode(`|${sessionTimestamp}`);
  const payload = new Uint8Array(
    HANDSHAKE_PREFIX.length +
      meta.length +
      ephemeralPublicKey.length +
      handshakeNonce.length +
      tsBytes.length,
  );
  let offset = 0;
  payload.set(HANDSHAKE_PREFIX, offset);
  offset += HANDSHAKE_PREFIX.length;
  payload.set(meta, offset);
  offset += meta.length;
  payload.set(ephemeralPublicKey, offset);
  offset += ephemeralPublicKey.length;
  payload.set(handshakeNonce, offset);
  offset += handshakeNonce.length;
  payload.set(tsBytes, offset);
  return payload;
};

const getOrCreateLocalHandshake = (
  scope: string,
): Promise<LocalHandshakeState> => {
  const existing = localHandshakesByScope.get(scope);
  if (existing) return existing;
  const created = (async () => {
    const pair = await generateEcdhP256KeyPair();
    const nonce = generateHandshakeNonce();
    return {
      privateKey: pair.privateKey,
      publicKeyRaw: pair.publicKeyRaw,
      handshakeNonce: nonce.b64,
      handshakeNonceRaw: nonce.raw,
    };
  })();
  localHandshakesByScope.set(scope, created);
  void created.catch(() => {
    if (localHandshakesByScope.get(scope) === created) {
      localHandshakesByScope.delete(scope);
    }
  });
  return created;
};

export const resetDeviceSyncSession = (): void => {
  localHandshakesByScope.clear();
  peerSyncKeys.clear();
};

export const resetDeviceSyncCrypto = (): void => {
  localHandshakesByScope.clear();
  peerSyncKeys.clear();
  accountSyncKeyCache = new WeakMap();
  replayGuard.clear();
  monotonicTimestamps.reset();
};

export const deletePeerSyncKey = (peerDeviceId: string): void => {
  peerSyncKeys.delete(peerDeviceId);
  const suffix = `::${peerDeviceId}`;
  for (const key of Array.from(localHandshakesByScope.keys())) {
    if (key.endsWith(suffix)) {
      localHandshakesByScope.delete(key);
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
): Promise<SyncHandshakeMessage> => {
  const scope = peerDeviceId
    ? `${localDeviceId}::${peerDeviceId}`
    : localDeviceId;
  const { publicKeyRaw, handshakeNonce, handshakeNonceRaw } =
    await getOrCreateLocalHandshake(scope);
  const sessionTimestamp = monotonicTimestamps.next();
  const payload = buildHandshakePayload(
    identity.tacitusId,
    localDeviceId,
    publicKeyRaw,
    handshakeNonceRaw,
    sessionTimestamp,
  );
  const signature = await sign(identity, payload);
  return {
    kind: 'sync.ecdh',
    ephemeralPublicKey: toBase64Url(publicKeyRaw),
    handshakeNonce,
    sessionTimestamp,
    signature: toBase64Url(signature),
  };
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
      obj.kind !== 'sync.ecdh' ||
      typeof obj.ephemeralPublicKey !== 'string' ||
      typeof obj.handshakeNonce !== 'string' ||
      typeof obj.sessionTimestamp !== 'number' ||
      !Number.isSafeInteger(obj.sessionTimestamp) ||
      obj.sessionTimestamp < 1 ||
      typeof obj.signature !== 'string'
    ) {
      return undefined;
    }
    const ecdhRaw = fromBase64Url(obj.ephemeralPublicKey);
    const nonceRaw = fromBase64Url(obj.handshakeNonce);
    const sigRaw = fromBase64Url(obj.signature);
    if (
      ecdhRaw.length !== 65 ||
      ecdhRaw[0] !== 0x04 ||
      nonceRaw.length !== 16 ||
      sigRaw.length !== 64
    ) {
      return undefined;
    }
    return {
      kind: 'sync.ecdh',
      ephemeralPublicKey: obj.ephemeralPublicKey,
      handshakeNonce: obj.handshakeNonce,
      sessionTimestamp: obj.sessionTimestamp,
      signature: obj.signature,
    };
  } catch {
    return undefined;
  }
};

const verifyWithPublicKeyB64 = async (
  publicKeyB64: string,
  payload: Uint8Array,
  signatureRaw: Uint8Array,
): Promise<boolean> => {
  try {
    return await verifyEcdsaP256Signature(
      fromBase64Url(publicKeyB64),
      payload,
      signatureRaw,
    );
  } catch {
    return false;
  }
};

export const verifyAndEstablishPeerSyncKey = async (params: {
  tacitusId: string;
  localDeviceId?: string;
  peerDeviceId: string;
  peerIdentityPublicKeyB64: string;
  fallbackPeerPublicKeyB64?: string;
  handshake: SyncHandshakeMessage;
}): Promise<CryptoKey> => {
  if (
    !Number.isSafeInteger(params.handshake.sessionTimestamp) ||
    params.handshake.sessionTimestamp < 1
  ) {
    throw new Error('Richiesta di sincronizzazione non valida.');
  }
  const peerEcdhRaw = fromBase64Url(params.handshake.ephemeralPublicKey);
  const nonceRaw = fromBase64Url(params.handshake.handshakeNonce);
  const signatureRaw = fromBase64Url(params.handshake.signature);
  if (
    peerEcdhRaw.length !== 65 ||
    peerEcdhRaw[0] !== 0x04 ||
    nonceRaw.length !== 16 ||
    signatureRaw.length !== 64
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

  const payload = buildHandshakePayload(
    params.tacitusId,
    params.peerDeviceId,
    peerEcdhRaw,
    nonceRaw,
    params.handshake.sessionTimestamp,
  );
  let valid = await verifyWithPublicKeyB64(
    params.peerIdentityPublicKeyB64,
    payload,
    signatureRaw,
  );
  if (
    !valid &&
    params.fallbackPeerPublicKeyB64 &&
    params.fallbackPeerPublicKeyB64 !== params.peerIdentityPublicKeyB64
  ) {
    valid = await verifyWithPublicKeyB64(
      params.fallbackPeerPublicKeyB64,
      payload,
      signatureRaw,
    );
  }
  if (!valid) {
    throw new Error('Verifica del dispositivo non riuscita.');
  }

  replayGuard.recordNonce(nonceKey);
  replayGuard.recordTimestamp(
    params.peerDeviceId,
    params.handshake.sessionTimestamp,
  );

  const localId = params.localDeviceId || '__default__';
  const scopedKey = `${localId}::${params.peerDeviceId}`;
  const materialScope = localHandshakesByScope.has(scopedKey)
    ? scopedKey
    : params.localDeviceId && localHandshakesByScope.has(params.localDeviceId)
      ? params.localDeviceId
      : scopedKey;
  const { privateKey, handshakeNonce } =
    await getOrCreateLocalHandshake(materialScope);
  const orderedNonces = [
    handshakeNonce,
    params.handshake.handshakeNonce,
  ].sort();
  const hkdfInfo = new TextEncoder().encode(
    `tacitus/device-sync-aes/v2|${params.tacitusId}|${orderedNonces[0]}|${orderedNonces[1]}`,
  );
  const aesKey = await deriveEcdhAesGcmKey({
    ownPrivateKey: privateKey,
    peerPublicKeyRaw: peerEcdhRaw,
    salt: HKDF_SALT,
    info: hkdfInfo,
  });
  peerSyncKeys.set(params.peerDeviceId, aesKey);
  return aesKey;
};

export const encryptSyncPayload = async (
  key: CryptoKey,
  envelope: unknown,
): Promise<string> => {
  const plaintext = new TextEncoder().encode(JSON.stringify(envelope));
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
  return JSON.parse(new TextDecoder().decode(plaintext));
};

const buildAccountSyncAad = (context: AccountSyncContext): Uint8Array => {
  const tacitusId = parseTacitusId(context.tacitusId);
  if (!context.fromDeviceId.trim() || !context.toDeviceId.trim()) {
    throw new Error('Contesto di sincronizzazione account non valido.');
  }
  return new TextEncoder().encode(
    `${tacitusId}|${context.fromDeviceId}|${context.toDeviceId}`,
  );
};

export const deriveAccountSyncKey = async (
  identityPrivateKeyPkcs8: Uint8Array,
  tacitusId: TacitusId,
): Promise<CryptoKey> => {
  if (identityPrivateKeyPkcs8.byteLength === 0) {
    throw new Error('Chiave privata di identità non valida.');
  }
  const canonicalId = parseTacitusId(tacitusId);
  const hkdfKey = await crypto.subtle.importKey(
    'raw',
    toArrayBufferBytes(identityPrivateKeyPkcs8),
    'HKDF',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBufferBytes(ACCOUNT_SYNC_HKDF_SALT),
      info: toArrayBufferBytes(new TextEncoder().encode(canonicalId)),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
};

export const getAccountSyncKeyForIdentity = async (
  identity: LocalIdentity,
): Promise<CryptoKey | undefined> => {
  if (!identity.sealedIdentityKey) return undefined;
  let pending = accountSyncKeyCache.get(identity);
  if (!pending) {
    pending = (async () => {
      const pkcs8 = await unsealIdentityPkcs8(identity);
      try {
        return await deriveAccountSyncKey(pkcs8, identity.tacitusId);
      } finally {
        pkcs8.fill(0);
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
  const plaintext = new TextEncoder().encode(JSON.stringify(envelope));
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
  return JSON.parse(new TextDecoder().decode(plaintext));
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

type PairingKeyBundleEnvelope = {
  v: 2;
  ephPublicKey: string;
  iv: string;
  ciphertext: string;
};

type PairingKeyBundlePlaintext = {
  v: 2;
  tacitusId: TacitusId;
  identityNickname: string;
  nickname: string;
  nicknameUpdatedAt?: number;
  identityPkcs8Base64: string;
};

const derivePairingAesKey = async (
  ephPrivateKey: CryptoKey,
  peerEphPublicKeyRaw: Uint8Array,
  tacitusId: TacitusId,
  deviceId: string,
): Promise<{ aesKey: CryptoKey; contextBytes: Uint8Array }> => {
  const contextBytes = new TextEncoder().encode(`${tacitusId}|${deviceId}`);
  const aesKey = await deriveEcdhAesGcmKey({
    ownPrivateKey: ephPrivateKey,
    peerPublicKeyRaw: peerEphPublicKeyRaw,
    salt: PAIR_HKDF_SALT,
    info: contextBytes,
  });
  return { aesKey, contextBytes };
};

export const encryptPairingKeyBundle = async (params: {
  tacitusId: TacitusId;
  identityNickname: string;
  nickname: string;
  nicknameUpdatedAt?: number;
  identityPkcs8: Uint8Array;
  deviceId: string;
  peerEphPublicKeyB64: string;
}): Promise<string> => {
  const ephPair = await generateEcdhP256KeyPair();
  const peerEphRaw = fromBase64Url(params.peerEphPublicKeyB64);
  const { aesKey, contextBytes } = await derivePairingAesKey(
    ephPair.privateKey,
    peerEphRaw,
    params.tacitusId,
    params.deviceId,
  );
  const payload: PairingKeyBundlePlaintext = {
    v: 2,
    tacitusId: params.tacitusId,
    identityNickname: params.identityNickname,
    nickname: params.nickname,
    ...(params.nicknameUpdatedAt !== undefined &&
    Number.isSafeInteger(params.nicknameUpdatedAt) &&
    params.nicknameUpdatedAt >= 1
      ? { nicknameUpdatedAt: params.nicknameUpdatedAt }
      : {}),
    identityPkcs8Base64: toBase64Url(params.identityPkcs8),
  };
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  try {
    const { iv, ciphertext } = await sealAesGcmBytes(
      aesKey,
      plaintext,
      contextBytes,
    );
    const envelope: PairingKeyBundleEnvelope = {
      v: 2,
      ephPublicKey: ephPair.publicKeyB64,
      iv: toBase64Url(iv),
      ciphertext: toBase64Url(ciphertext),
    };
    const serialized = JSON.stringify(envelope);
    if (
      new TextEncoder().encode(serialized).length > PAIR_MAX_KEY_BUNDLE_BYTES
    ) {
      throw new Error('Dati di collegamento del dispositivo troppo grandi.');
    }
    return serialized;
  } finally {
    plaintext.fill(0);
  }
};

export const decryptPairingKeyBundle = async (params: {
  ephPrivateKey: CryptoKey;
  tacitusId: TacitusId;
  deviceId: string;
  keyBundleJson: string;
}): Promise<{
  tacitusId: TacitusId;
  identityNickname: string;
  nickname: string;
  nicknameUpdatedAt?: number;
  identityPkcs8: Uint8Array;
}> => {
  const parsed = JSON.parse(params.keyBundleJson) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Dati di collegamento del dispositivo non validi.');
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.v !== 2 ||
    typeof obj.ephPublicKey !== 'string' ||
    typeof obj.iv !== 'string' ||
    typeof obj.ciphertext !== 'string'
  ) {
    throw new Error('Dati di collegamento del dispositivo non validi.');
  }
  const expectedTacitusId = parseTacitusId(params.tacitusId);
  const { aesKey, contextBytes } = await derivePairingAesKey(
    params.ephPrivateKey,
    fromBase64Url(obj.ephPublicKey),
    expectedTacitusId,
    params.deviceId,
  );
  const plaintext = await openAesGcmBytes(
    aesKey,
    fromBase64Url(obj.iv),
    fromBase64Url(obj.ciphertext),
    contextBytes,
  );
  try {
    const inner = JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
    if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) {
      throw new Error('Dati di collegamento del dispositivo non validi.');
    }
    const payload = inner as Record<string, unknown>;
    if (
      payload.v !== 2 ||
      typeof payload.tacitusId !== 'string' ||
      typeof payload.identityNickname !== 'string' ||
      typeof payload.nickname !== 'string' ||
      typeof payload.identityPkcs8Base64 !== 'string' ||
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
    return {
      tacitusId: bundleTacitusId,
      identityNickname: payload.identityNickname.trim().toLowerCase(),
      nickname: payload.nickname.trim().toLowerCase(),
      ...(typeof payload.nicknameUpdatedAt === 'number'
        ? { nicknameUpdatedAt: payload.nicknameUpdatedAt }
        : {}),
      identityPkcs8: fromBase64Url(payload.identityPkcs8Base64),
    };
  } finally {
    plaintext.fill(0);
  }
};

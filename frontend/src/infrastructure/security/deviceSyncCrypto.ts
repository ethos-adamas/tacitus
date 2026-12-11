import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import { sign, type LocalIdentity } from '../identity/identityProvider';

const HANDSHAKE_PREFIX = new TextEncoder().encode(
  'tacitus/device-sync-ecdh/v2',
);
const HKDF_SALT = new TextEncoder().encode('tacitus/device-sync-salt/v2');
const SYNC_AAD = new TextEncoder().encode('tacitus/device-sync-frame/v1');
const PAIR_HKDF_SALT = new TextEncoder().encode('tacitus/device-pair/v2');
const PAIR_MAX_KEY_BUNDLE_BYTES = 32 * 1024;
const MAX_SEEN_HANDSHAKE_NONCES = 2048;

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

type LocalHandshakeState = {
  privateKey: CryptoKey;
  publicKeyRaw: Uint8Array;
  handshakeNonce: string;
  handshakeNonceRaw: Uint8Array;
};

const localHandshakesByScope = new Map<string, Promise<LocalHandshakeState>>();
const peerSyncKeys = new Map<string, CryptoKey>();
const seenPeerHandshakeNonces = new Set<string>();
const lastAcceptedTimestampByPeer = new Map<string, number>();
let lastIssuedTimestamp = 0;

const toArrayBuffer = (value: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(value);

const nextMonotonicTimestamp = (): number => {
  const now = Date.now();
  lastIssuedTimestamp = Math.max(now, lastIssuedTimestamp + 1);
  return lastIssuedTimestamp;
};

const rememberSeenNonce = (key: string): void => {
  if (seenPeerHandshakeNonces.size >= MAX_SEEN_HANDSHAKE_NONCES) {
    const oldest = seenPeerHandshakeNonces.values().next().value;
    if (oldest !== undefined) {
      seenPeerHandshakeNonces.delete(oldest);
    }
  }
  seenPeerHandshakeNonces.add(key);
};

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
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    );
    const publicKeyRaw = new Uint8Array(
      await crypto.subtle.exportKey('raw', pair.publicKey),
    );
    const handshakeNonceRaw = crypto.getRandomValues(new Uint8Array(16));
    return {
      privateKey: pair.privateKey,
      publicKeyRaw,
      handshakeNonce: toBase64Url(handshakeNonceRaw),
      handshakeNonceRaw,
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
  seenPeerHandshakeNonces.clear();
  lastAcceptedTimestampByPeer.clear();
  lastIssuedTimestamp = 0;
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
  const sessionTimestamp = nextMonotonicTimestamp();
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

const verifyWithPublicKey = async (
  publicKeyB64: string,
  payload: Uint8Array,
  signatureRaw: Uint8Array,
): Promise<boolean> => {
  try {
    const verifyRaw = fromBase64Url(publicKeyB64);
    const verifyKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(verifyRaw),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyKey,
      toArrayBuffer(signatureRaw),
      toArrayBuffer(payload),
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
  if (seenPeerHandshakeNonces.has(nonceKey)) {
    throw new Error('Richiesta di sincronizzazione già utilizzata.');
  }
  const lastTimestamp = lastAcceptedTimestampByPeer.get(params.peerDeviceId);
  if (
    lastTimestamp !== undefined &&
    params.handshake.sessionTimestamp <= lastTimestamp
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
  let valid = await verifyWithPublicKey(
    params.peerIdentityPublicKeyB64,
    payload,
    signatureRaw,
  );
  if (
    !valid &&
    params.fallbackPeerPublicKeyB64 &&
    params.fallbackPeerPublicKeyB64 !== params.peerIdentityPublicKeyB64
  ) {
    valid = await verifyWithPublicKey(
      params.fallbackPeerPublicKeyB64,
      payload,
      signatureRaw,
    );
  }
  if (!valid) {
    throw new Error('Verifica del dispositivo non riuscita.');
  }

  rememberSeenNonce(nonceKey);
  lastAcceptedTimestampByPeer.set(
    params.peerDeviceId,
    params.handshake.sessionTimestamp,
  );

  const peerEcdhPub = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(peerEcdhRaw),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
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
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerEcdhPub },
    privateKey,
    256,
  );
  const hkdfKey = await crypto.subtle.importKey(
    'raw',
    sharedBits,
    'HKDF',
    false,
    ['deriveKey'],
  );
  const orderedNonces = [
    handshakeNonce,
    params.handshake.handshakeNonce,
  ].sort();
  const hkdfInfo = new TextEncoder().encode(
    `tacitus/device-sync-aes/v2|${params.tacitusId}|${orderedNonces[0]}|${orderedNonces[1]}`,
  );
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: HKDF_SALT,
      info: hkdfInfo,
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  peerSyncKeys.set(params.peerDeviceId, aesKey);
  return aesKey;
};

export const encryptSyncPayload = async (
  key: CryptoKey,
  envelope: unknown,
): Promise<string> => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(envelope));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: SYNC_AAD },
      key,
      plaintext,
    ),
  );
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
  const iv = fromBase64Url(obj.iv);
  const ct = fromBase64Url(obj.ct);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: SYNC_AAD,
    },
    key,
    toArrayBuffer(ct),
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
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
): Promise<{ aesKey: CryptoKey; contextBytes: Uint8Array<ArrayBuffer> }> => {
  const peerEphPub = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(peerEphPublicKeyRaw),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerEphPub },
    ephPrivateKey,
    256,
  );
  const hkdfKey = await crypto.subtle.importKey(
    'raw',
    sharedBits,
    'HKDF',
    false,
    ['deriveKey'],
  );
  const contextBytes = toArrayBuffer(
    new TextEncoder().encode(`${tacitusId}|${deviceId}`),
  );
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: PAIR_HKDF_SALT,
      info: contextBytes,
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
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
  const ephPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  );
  const ephPubRaw = new Uint8Array(
    await crypto.subtle.exportKey('raw', ephPair.publicKey),
  );
  const peerEphRaw = fromBase64Url(params.peerEphPublicKeyB64);
  const { aesKey, contextBytes } = await derivePairingAesKey(
    ephPair.privateKey,
    peerEphRaw,
    params.tacitusId,
    params.deviceId,
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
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
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: contextBytes },
        aesKey,
        plaintext,
      ),
    );
    const envelope: PairingKeyBundleEnvelope = {
      v: 2,
      ephPublicKey: toBase64Url(ephPubRaw),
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
  const peerEphRaw = fromBase64Url(obj.ephPublicKey);
  const iv = fromBase64Url(obj.iv);
  const ciphertext = fromBase64Url(obj.ciphertext);
  const expectedTacitusId = parseTacitusId(params.tacitusId);
  const { aesKey, contextBytes } = await derivePairingAesKey(
    params.ephPrivateKey,
    peerEphRaw,
    expectedTacitusId,
    params.deviceId,
  );
  const plaintext = new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: contextBytes,
      },
      aesKey,
      toArrayBuffer(ciphertext),
    ),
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

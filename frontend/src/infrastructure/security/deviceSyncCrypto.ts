import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import { sign, type LocalIdentity } from '../identity/identityProvider';

const HANDSHAKE_PREFIX = new TextEncoder().encode(
  'tacitus/device-sync-ecdh/v1',
);
const HKDF_SALT = new TextEncoder().encode('tacitus/device-sync-salt/v1');
const HKDF_INFO = new TextEncoder().encode('tacitus/device-sync-aes/v1');
const SYNC_AAD = new TextEncoder().encode('tacitus/device-sync-frame/v1');

export type SyncHandshakeMessage = {
  kind: 'sync.ecdh';
  ephemeralPublicKey: string;
  signature: string;
};

type EncryptedSyncFrame = {
  v: 1;
  iv: string;
  ct: string;
};

type LocalEcdhKeyPair = {
  privateKey: CryptoKey;
  publicKeyRaw: Uint8Array;
};

let localEcdhPromise: Promise<LocalEcdhKeyPair> | undefined;
const peerSyncKeys = new Map<string, CryptoKey>();

const toArrayBuffer = (value: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(value);

const buildHandshakePayload = (
  tacitusId: string,
  deviceId: string,
  ephemeralPublicKey: Uint8Array,
): Uint8Array => {
  const meta = new TextEncoder().encode(`|${tacitusId}|${deviceId}|`);
  const payload = new Uint8Array(
    HANDSHAKE_PREFIX.length + meta.length + ephemeralPublicKey.length,
  );
  payload.set(HANDSHAKE_PREFIX, 0);
  payload.set(meta, HANDSHAKE_PREFIX.length);
  payload.set(ephemeralPublicKey, HANDSHAKE_PREFIX.length + meta.length);
  return payload;
};

const getOrCreateLocalEcdh = (): Promise<LocalEcdhKeyPair> => {
  if (!localEcdhPromise) {
    localEcdhPromise = (async () => {
      const pair = await crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits'],
      );
      const publicKeyRaw = new Uint8Array(
        await crypto.subtle.exportKey('raw', pair.publicKey),
      );
      return { privateKey: pair.privateKey, publicKeyRaw };
    })();
  }
  return localEcdhPromise;
};

export const resetDeviceSyncCrypto = (): void => {
  localEcdhPromise = undefined;
  peerSyncKeys.clear();
};

export const deletePeerSyncKey = (peerDeviceId: string): void => {
  peerSyncKeys.delete(peerDeviceId);
};

export const getPeerSyncKey = (peerDeviceId: string): CryptoKey | undefined =>
  peerSyncKeys.get(peerDeviceId);

export const createSignedSyncHandshake = async (
  identity: LocalIdentity,
  localDeviceId: string,
): Promise<SyncHandshakeMessage> => {
  const { publicKeyRaw } = await getOrCreateLocalEcdh();
  const payload = buildHandshakePayload(
    identity.tacitusId,
    localDeviceId,
    publicKeyRaw,
  );
  const signature = await sign(identity, payload);
  return {
    kind: 'sync.ecdh',
    ephemeralPublicKey: toBase64Url(publicKeyRaw),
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
      typeof obj.signature !== 'string'
    ) {
      return undefined;
    }
    return {
      kind: 'sync.ecdh',
      ephemeralPublicKey: obj.ephemeralPublicKey,
      signature: obj.signature,
    };
  } catch {
    return undefined;
  }
};

export const verifyAndEstablishPeerSyncKey = async (params: {
  tacitusId: string;
  peerDeviceId: string;
  peerIdentityPublicKeyB64: string;
  handshake: SyncHandshakeMessage;
}): Promise<CryptoKey> => {
  const peerVerifyRaw = fromBase64Url(params.peerIdentityPublicKeyB64);
  const peerEcdhRaw = fromBase64Url(params.handshake.ephemeralPublicKey);
  const signatureRaw = fromBase64Url(params.handshake.signature);

  const verifyKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(peerVerifyRaw),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const payload = buildHandshakePayload(
    params.tacitusId,
    params.peerDeviceId,
    peerEcdhRaw,
  );
  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    verifyKey,
    toArrayBuffer(signatureRaw),
    toArrayBuffer(payload),
  );
  if (!valid) {
    throw new Error('Firma ECDH dispositivo non valida.');
  }

  const peerEcdhPub = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(peerEcdhRaw),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const { privateKey } = await getOrCreateLocalEcdh();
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
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: HKDF_SALT,
      info: HKDF_INFO,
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
    throw new Error('Frame sync cifrato non valido.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1 || typeof obj.iv !== 'string' || typeof obj.ct !== 'string') {
    throw new Error('Frame sync cifrato non valido.');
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

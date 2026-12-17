import { fromBase64Url } from '../encoding/base64Url';

export const AUTO_LOCK_OPTIONS = [0, 1, 5, 15, 30] as const;
export type AutoLockMinutes = (typeof AUTO_LOCK_OPTIONS)[number];

export type AppLockRecord = {
  version: 1;
  salt: Uint8Array;
  iv: Uint8Array;
  wrappedKey: Uint8Array;
  verifierIv: Uint8Array;
  verifierCiphertext: Uint8Array;
  autoLockMinutes: AutoLockMinutes;
  iterations: number;
};

export type LegacyLockWrappedSnapshot = {
  lockV1: {
    nonce: Uint8Array;
    ciphertext: Uint8Array;
  };
};

export type LockWrappedSnapshot = Uint8Array | LegacyLockWrappedSnapshot;

export const PBKDF2_ITERATIONS = 600_000;
export const LEGACY_PBKDF2_ITERATIONS = 210_000;
const MAX_PBKDF2_ITERATIONS = 2_000_000;
const VERIFIER_TEXT = 'tacitus/app-lock/v1';
const VERIFIER_AAD = new TextEncoder().encode('tacitus/app-lock-verifier/v1');
const ENVELOPE_AAD = new TextEncoder().encode('tacitus/app-lock-envelope/v1');
const ENVELOPE_V2_AAD = new TextEncoder().encode(
  'tacitus/app-lock-envelope/v2',
);
const ENVELOPE_V2_MAGIC = 0x54;
const ENVELOPE_V2_VERSION = 0x02;
const ENVELOPE_V2_HEADER_LEN = 2 + 12;
const ENVELOPE_V2_MIN_LEN = ENVELOPE_V2_HEADER_LEN + 16;
const MIN_PASSCODE_LENGTH = 4;
const MAX_PASSCODE_LENGTH = 64;

let activeLockKey: CryptoKey | undefined;

const toBuffer = (value: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(value);

export const isAutoLockMinutes = (value: unknown): value is AutoLockMinutes =>
  typeof value === 'number' &&
  AUTO_LOCK_OPTIONS.includes(value as AutoLockMinutes);

export const parseAutoLockMinutes = (
  value: unknown,
): AutoLockMinutes | undefined => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return AUTO_LOCK_OPTIONS.find(option => option === parsed);
  }
  if (typeof value === 'number') {
    return AUTO_LOCK_OPTIONS.find(option => option === value);
  }
  return undefined;
};

export const validatePasscode = (passcode: string): string | undefined => {
  if (passcode.length < MIN_PASSCODE_LENGTH) {
    return `Il passcode deve avere almeno ${MIN_PASSCODE_LENGTH} caratteri.`;
  }
  if (passcode.length > MAX_PASSCODE_LENGTH) {
    return `Il passcode può avere al massimo ${MAX_PASSCODE_LENGTH} caratteri.`;
  }
  return undefined;
};

export const getActiveLockKey = (): CryptoKey | undefined => activeLockKey;

export const setActiveLockKey = (key: CryptoKey | undefined): void => {
  activeLockKey = key;
};

export const clearActiveLockKey = (): void => {
  activeLockKey = undefined;
};

const isValidPbkdf2Iterations = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= LEGACY_PBKDF2_ITERATIONS &&
  value <= MAX_PBKDF2_ITERATIONS;

const deriveWrappingKey = async (
  passcode: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> => {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passcode),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
};

const wrapRawLockKey = async (
  rawLockKey: Uint8Array,
  passcode: string,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<{
  salt: Uint8Array;
  iv: Uint8Array;
  wrappedKey: Uint8Array;
  iterations: number;
}> => {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrappingKey = await deriveWrappingKey(passcode, salt, iterations);
  const wrapped = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toBuffer(iv) },
    wrappingKey,
    toBuffer(rawLockKey),
  );
  return {
    salt,
    iv,
    wrappedKey: new Uint8Array(wrapped),
    iterations,
  };
};

const importLockKey = (rawKey: Uint8Array): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    'raw',
    toBuffer(rawKey),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );

export const createAppLock = async (
  passcode: string,
  autoLockMinutes: AutoLockMinutes,
): Promise<{ record: AppLockRecord; lockKey: CryptoKey }> => {
  const error = validatePasscode(passcode);
  if (error) throw new Error(error);

  const rawLockKey = crypto.getRandomValues(new Uint8Array(32));
  const lockKey = await importLockKey(rawLockKey);
  const { salt, iv, wrappedKey, iterations } = await wrapRawLockKey(
    rawLockKey,
    passcode,
  );
  const verifierIv = crypto.getRandomValues(new Uint8Array(12));
  const verifierCiphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(verifierIv),
        additionalData: VERIFIER_AAD,
      },
      lockKey,
      new TextEncoder().encode(VERIFIER_TEXT),
    ),
  );
  rawLockKey.fill(0);

  return {
    record: {
      version: 1,
      salt,
      iv,
      wrappedKey,
      verifierIv,
      verifierCiphertext,
      autoLockMinutes,
      iterations,
    },
    lockKey,
  };
};

const unwrapRawLockKey = async (
  record: AppLockRecord,
  passcode: string,
): Promise<Uint8Array> => {
  if (!isValidPbkdf2Iterations(record.iterations)) {
    throw new Error('Impostazioni del blocco app non valide.');
  }
  const wrappingKey = await deriveWrappingKey(
    passcode,
    record.salt,
    record.iterations,
  );
  try {
    const raw = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toBuffer(record.iv) },
      wrappingKey,
      toBuffer(record.wrappedKey),
    );
    const bytes = new Uint8Array(raw);
    if (bytes.length !== 32) {
      throw new Error('Passcode non valido.');
    }
    return bytes;
  } catch {
    throw new Error('Passcode non valido.');
  }
};

const verifyLockKey = async (
  record: AppLockRecord,
  lockKey: CryptoKey,
): Promise<void> => {
  try {
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(record.verifierIv),
        additionalData: VERIFIER_AAD,
      },
      lockKey,
      toBuffer(record.verifierCiphertext),
    );
    if (new TextDecoder().decode(plain) !== VERIFIER_TEXT) {
      throw new Error('Passcode non valido.');
    }
  } catch {
    throw new Error('Passcode non valido.');
  }
};

export const unlockAppLock = async (
  record: AppLockRecord,
  passcode: string,
): Promise<CryptoKey> => {
  const raw = await unwrapRawLockKey(record, passcode);
  try {
    const lockKey = await importLockKey(raw);
    await verifyLockKey(record, lockKey);
    return lockKey;
  } finally {
    raw.fill(0);
  }
};

export const changeAppLockPasscode = async (
  record: AppLockRecord,
  currentPasscode: string,
  nextPasscode: string,
): Promise<AppLockRecord> => {
  const error = validatePasscode(nextPasscode);
  if (error) throw new Error(error);

  const raw = await unwrapRawLockKey(record, currentPasscode);
  try {
    const lockKey = await importLockKey(raw);
    await verifyLockKey(record, lockKey);
    const { salt, iv, wrappedKey, iterations } = await wrapRawLockKey(
      raw,
      nextPasscode,
      PBKDF2_ITERATIONS,
    );
    return {
      ...record,
      salt,
      iv,
      wrappedKey,
      iterations,
    };
  } finally {
    raw.fill(0);
  }
};

export const isLockWrappedSnapshot = (
  value: unknown,
): value is LockWrappedSnapshot => {
  if (value instanceof Uint8Array) {
    return (
      value.length >= ENVELOPE_V2_MIN_LEN &&
      value[0] === ENVELOPE_V2_MAGIC &&
      value[1] === ENVELOPE_V2_VERSION
    );
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const outer = (value as Record<string, unknown>).lockV1;
  if (typeof outer !== 'object' || outer === null || Array.isArray(outer)) {
    return false;
  }
  const inner = outer as Record<string, unknown>;
  return (
    inner.nonce instanceof Uint8Array && inner.ciphertext instanceof Uint8Array
  );
};

export const parseAppLockRecord = (value: unknown): AppLockRecord => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Impostazioni del blocco app non valide.');
  }
  const item = value as Record<string, unknown>;
  const iterations =
    item.iterations === undefined ? LEGACY_PBKDF2_ITERATIONS : item.iterations;
  if (
    item.version !== 1 ||
    !(item.salt instanceof Uint8Array) ||
    item.salt.length !== 16 ||
    !(item.iv instanceof Uint8Array) ||
    item.iv.length !== 12 ||
    !(item.wrappedKey instanceof Uint8Array) ||
    item.wrappedKey.length < 32 ||
    !(item.verifierIv instanceof Uint8Array) ||
    item.verifierIv.length !== 12 ||
    !(item.verifierCiphertext instanceof Uint8Array) ||
    item.verifierCiphertext.length < 16 ||
    !isAutoLockMinutes(item.autoLockMinutes) ||
    !isValidPbkdf2Iterations(iterations)
  ) {
    throw new Error('Impostazioni del blocco app non valide.');
  }
  return {
    version: 1,
    salt: new Uint8Array(item.salt),
    iv: new Uint8Array(item.iv),
    wrappedKey: new Uint8Array(item.wrappedKey),
    verifierIv: new Uint8Array(item.verifierIv),
    verifierCiphertext: new Uint8Array(item.verifierCiphertext),
    autoLockMinutes: item.autoLockMinutes,
    iterations,
  };
};

type SerializableSnapshot = { kind: 'aes'; nonce: string; ciphertext: string };

export const sealWithLockKey = async (
  lockKey: CryptoKey,
  inner: { nonce: Uint8Array; ciphertext: Uint8Array },
): Promise<Uint8Array> => {
  if (inner.nonce.length === 0 || inner.nonce.length > 255) {
    throw new Error('Dati protetti dal codice di sblocco non validi.');
  }
  const payload = new Uint8Array(
    1 + inner.nonce.length + inner.ciphertext.length,
  );
  payload[0] = inner.nonce.length;
  payload.set(inner.nonce, 1);
  payload.set(inner.ciphertext, 1 + inner.nonce.length);

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: ENVELOPE_V2_AAD,
      },
      lockKey,
      payload,
    ),
  );
  const envelope = new Uint8Array(ENVELOPE_V2_HEADER_LEN + encrypted.length);
  envelope[0] = ENVELOPE_V2_MAGIC;
  envelope[1] = ENVELOPE_V2_VERSION;
  envelope.set(iv, 2);
  envelope.set(encrypted, ENVELOPE_V2_HEADER_LEN);
  return envelope;
};

export const openWithLockKey = async (
  lockKey: CryptoKey,
  outer: LockWrappedSnapshot,
): Promise<{ nonce: Uint8Array; ciphertext: Uint8Array }> => {
  if (outer instanceof Uint8Array) {
    if (
      outer.length < ENVELOPE_V2_MIN_LEN ||
      outer[0] !== ENVELOPE_V2_MAGIC ||
      outer[1] !== ENVELOPE_V2_VERSION
    ) {
      throw new Error('Dati protetti dal codice di sblocco non validi.');
    }
    const iv = outer.subarray(2, ENVELOPE_V2_HEADER_LEN);
    const ciphertext = outer.subarray(ENVELOPE_V2_HEADER_LEN);
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toBuffer(iv),
          additionalData: ENVELOPE_V2_AAD,
        },
        lockKey,
        toBuffer(ciphertext),
      ),
    );
    if (plain.length < 2) {
      throw new Error('Dati protetti dal codice di sblocco non validi.');
    }
    const nonceLen = plain[0];
    if (nonceLen === 0 || 1 + nonceLen > plain.length) {
      throw new Error('Dati protetti dal codice di sblocco non validi.');
    }
    return {
      nonce: plain.slice(1, 1 + nonceLen),
      ciphertext: plain.slice(1 + nonceLen),
    };
  }
  const plain = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toBuffer(outer.lockV1.nonce),
      additionalData: ENVELOPE_AAD,
    },
    lockKey,
    toBuffer(outer.lockV1.ciphertext),
  );
  const parsed = JSON.parse(
    new TextDecoder().decode(plain),
  ) as SerializableSnapshot;
  if (
    parsed.kind === 'aes' &&
    typeof parsed.nonce === 'string' &&
    typeof parsed.ciphertext === 'string'
  ) {
    return {
      nonce: fromBase64Url(parsed.nonce),
      ciphertext: fromBase64Url(parsed.ciphertext),
    };
  }
  throw new Error('Dati protetti dal codice di sblocco non validi.');
};

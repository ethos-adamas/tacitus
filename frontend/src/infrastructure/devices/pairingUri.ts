import {
  MAX_PAIRING_PREKEY_BYTES,
  validaPayloadAccoppiamento,
  type BundlePrekeyPairingV3,
  type PayloadAccoppiamentoDispositivo,
} from '../../domain/sincronizzazioneDispositivi';
import { parseTacitusId } from '../../domain/tacitusId';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import {
  CRYPTO_SUITE_V5,
  HYBRID_KEM_EK_BYTES,
  isHybridPublicKeyBytes,
  validateHybridPublicKey,
} from '../protocol/protocolAdapter';

const PAIRING_URI_V3_PREFIX = 'tacitus-pair://v3/';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export const creaCodiceAccoppiamento = (
  payload: PayloadAccoppiamentoDispositivo,
): string => {
  const canonical: PayloadAccoppiamentoDispositivo = {
    v: 3,
    tacitusId: parseTacitusId(payload.tacitusId),
    deviceId: parseTacitusId(payload.deviceId),
    label: payload.label.trim(),
    commitment: payload.commitment,
  };
  const encoded = toBase64Url(utf8Encoder.encode(JSON.stringify(canonical)));
  return `${PAIRING_URI_V3_PREFIX}${encoded}`;
};

export const parseCodiceAccoppiamento = (
  raw: string,
): PayloadAccoppiamentoDispositivo => {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(PAIRING_URI_V3_PREFIX)) {
    throw new Error('Codice di collegamento dispositivo non valido.');
  }
  const encoded = trimmed.slice(PAIRING_URI_V3_PREFIX.length);
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decoder.decode(fromBase64Url(encoded)));
  } catch {
    throw new Error('Codice di collegamento dispositivo corrotto.');
  }
  return validaPayloadAccoppiamento(parsed);
};

export const calcolaCommitmentPairingHex = async (
  bundleJson: string,
): Promise<string> => {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', utf8Encoder.encode(bundleJson)),
  );
  let hex = '';
  for (let i = 0; i < digest.length; i += 1) {
    hex += digest[i].toString(16).padStart(2, '0');
  }
  return hex;
};

export const creaBundlePrekeyPairing = (
  bundle: BundlePrekeyPairingV3,
): string => {
  const canonical: BundlePrekeyPairingV3 = {
    v: 3,
    tacitusId: parseTacitusId(bundle.tacitusId),
    deviceId: parseTacitusId(bundle.deviceId),
    label: bundle.label.trim(),
    devicePublicKey: bundle.devicePublicKey.trim(),
    ephKemEk: bundle.ephKemEk.trim(),
  };
  const serialized = JSON.stringify(canonical);
  if (utf8Encoder.encode(serialized).length > MAX_PAIRING_PREKEY_BYTES) {
    throw new Error('Pacchetto pre-chiavi di accoppiamento troppo grande.');
  }
  return serialized;
};

export const parseBundlePrekeyPairing = (
  bundleJson: string,
): BundlePrekeyPairingV3 => {
  if (
    !bundleJson ||
    utf8Encoder.encode(bundleJson).length > MAX_PAIRING_PREKEY_BYTES
  ) {
    throw new Error('Pacchetto pre-chiavi di accoppiamento non valido.');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(bundleJson);
  } catch {
    throw new Error('Pacchetto pre-chiavi di accoppiamento corrotto.');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Pacchetto pre-chiavi di accoppiamento non valido.');
  }
  const record = raw as Record<string, unknown>;
  if (
    record.v !== 3 ||
    typeof record.tacitusId !== 'string' ||
    typeof record.deviceId !== 'string' ||
    typeof record.label !== 'string' ||
    record.label.trim().length < 1 ||
    record.label.trim().length > 32 ||
    typeof record.devicePublicKey !== 'string' ||
    typeof record.ephKemEk !== 'string'
  ) {
    throw new Error('Pacchetto pre-chiavi di accoppiamento non valido.');
  }
  const tacitusId = parseTacitusId(record.tacitusId);
  const deviceId = parseTacitusId(record.deviceId);
  const devicePublicKey = record.devicePublicKey.trim();
  const ephKemEk = record.ephKemEk.trim();
  let pkBytes: Uint8Array;
  let ekBytes: Uint8Array;
  try {
    pkBytes = fromBase64Url(devicePublicKey);
    ekBytes = fromBase64Url(ephKemEk);
  } catch {
    throw new Error('Chiavi di accoppiamento non valide.');
  }
  if (!isHybridPublicKeyBytes(pkBytes)) {
    throw new Error('Chiave pubblica del dispositivo non valida.');
  }
  try {
    validateHybridPublicKey(pkBytes);
  } catch {
    throw new Error('Chiave pubblica del dispositivo non valida.');
  }
  if (
    ekBytes.length !== HYBRID_KEM_EK_BYTES ||
    ekBytes[0] !== CRYPTO_SUITE_V5
  ) {
    throw new Error('Chiave effimera di accoppiamento non valida.');
  }
  return {
    v: 3,
    tacitusId,
    deviceId,
    label: record.label.trim(),
    devicePublicKey,
    ephKemEk,
  };
};

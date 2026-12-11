import {
  validaPayloadAccoppiamento,
  type PayloadAccoppiamentoDispositivo,
} from '../../domain/sincronizzazioneDispositivi';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';

const PAIRING_URI_V1_PREFIX = 'tacitus-pair://v1/';
const PAIRING_URI_V2_PREFIX = 'tacitus-pair://v2/';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export const creaCodiceAccoppiamento = (
  payload: PayloadAccoppiamentoDispositivo,
): string => {
  const encoded = toBase64Url(utf8Encoder.encode(JSON.stringify(payload)));
  if ('v' in payload && payload.v === 2) {
    return `${PAIRING_URI_V2_PREFIX}${encoded}`;
  }
  return `${PAIRING_URI_V1_PREFIX}${encoded}`;
};

export const parseCodiceAccoppiamento = (
  raw: string,
): PayloadAccoppiamentoDispositivo => {
  const trimmed = raw.trim();
  const version: 1 | 2 | 0 = trimmed.startsWith(PAIRING_URI_V2_PREFIX)
    ? 2
    : trimmed.startsWith(PAIRING_URI_V1_PREFIX)
      ? 1
      : 0;
  if (version === 0) {
    throw new Error('Codice di collegamento dispositivo non valido.');
  }
  const encoded = trimmed.slice(
    version === 2 ? PAIRING_URI_V2_PREFIX.length : PAIRING_URI_V1_PREFIX.length,
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decoder.decode(fromBase64Url(encoded)));
  } catch {
    throw new Error('Codice di collegamento dispositivo corrotto.');
  }
  return validaPayloadAccoppiamento(version, parsed);
};

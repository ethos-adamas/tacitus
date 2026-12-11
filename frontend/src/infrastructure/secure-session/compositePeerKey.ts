import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';

export const LEGACY_DEVICE_ID = 'legacy';
export const COMPOSITE_KEY_SEPARATOR = '::';

const DEVICE_ID_SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;

export const formatCompositePeerKey = (
  peerId: TacitusId,
  deviceId?: string,
): string =>
  `${peerId}${COMPOSITE_KEY_SEPARATOR}${deviceId || LEGACY_DEVICE_ID}`;

export const compositePeerPrefix = (peerId: TacitusId): string =>
  `${peerId}${COMPOSITE_KEY_SEPARATOR}`;

export const parseCompositePeerKey = (
  key: string,
): { peerId: TacitusId; deviceId: string } => {
  const separator = key.indexOf(COMPOSITE_KEY_SEPARATOR);
  if (separator < 0) {
    return { peerId: key as TacitusId, deviceId: LEGACY_DEVICE_ID };
  }
  return {
    peerId: key.slice(0, separator) as TacitusId,
    deviceId:
      key.slice(separator + COMPOSITE_KEY_SEPARATOR.length) || LEGACY_DEVICE_ID,
  };
};

export const extractPeerIdFromCompositeKey = (key: string): TacitusId =>
  parseCompositePeerKey(key).peerId;

export const formatPersistedPeerKey = (
  peerId: TacitusId,
  deviceId: string,
): string =>
  deviceId === LEGACY_DEVICE_ID
    ? peerId
    : `${peerId}${COMPOSITE_KEY_SEPARATOR}${deviceId}`;

export const parseStrictPersistedCompositePeerKey = (value: string): string => {
  if (!value.includes(COMPOSITE_KEY_SEPARATOR)) {
    return parseTacitusId(value);
  }
  const parts = value.split(COMPOSITE_KEY_SEPARATOR);
  if (parts.length !== 2) {
    throw new Error('Chiave composita sessione non valida.');
  }
  const peerId = parseTacitusId(parts[0]);
  const deviceId = parts[1];
  if (!DEVICE_ID_SEGMENT.test(deviceId)) {
    throw new Error('Chiave composita sessione non valida.');
  }
  return `${peerId}${COMPOSITE_KEY_SEPARATOR}${deviceId}`;
};

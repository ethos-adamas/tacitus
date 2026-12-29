import {
  parseGroupId,
  parseNomeGruppo,
  type GroupId,
  type MembroGruppo,
  type MembroStatoGruppo,
  type RevocaGruppo,
} from '../../domain/gruppi';
import {
  ASYNC_ATTACHMENTS_FEATURE,
  OFFLINE_DELIVERY_FEATURE,
  RECONNECT_RECEIPT_FEATURE,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import { parseTacitusId } from '../../domain/tacitusId';
import { fromBase64Url } from '../encoding/base64Url';
import {
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SIGNATURE_BYTES,
} from '../protocol/protocolAdapter';

import {
  MAX_GROUP_ROLE_CHANGES_PER_FRAME,
  type CambioRuolo,
} from '../../domain/ruoliGruppo';

export const PROTOCOL_VERSION = 5;
export const MAX_RELAY_BODY_BYTES = 65_536;
export const MAX_OFFLINE_PAYLOAD_BYTES = 98_304;
export const MAX_WS_FRAME_BYTES = 131_072;

export const RELAY_CLIENT_FEATURES = [
  RECONNECT_RECEIPT_FEATURE,
  'groups',
  OFFLINE_DELIVERY_FEATURE,
  'group_roles',
  ASYNC_ATTACHMENTS_FEATURE,
] as const;

export const RELAY_ERROR_LABELS: Record<string, string> = {
  authentication_failed: 'Autenticazione fallita.',
  contact_unavailable: 'Il contatto non è disponibile.',
  device_revoked: 'Questo dispositivo è stato rimosso.',
  group_dissolved: 'Questo gruppo è stato eliminato dal creatore.',
  group_member_revoked: 'Sei stato rimosso da questo gruppo.',
  group_unavailable: 'Il gruppo non è disponibile.',
  identity_collision:
    'Questo Tacitus ID risulta già in uso: crea una nuova identità.',
  invalid_request: 'Richiesta non valida.',
  offline_queue_full:
    'Troppi messaggi in attesa per questo contatto. Riprova quando torna online.',
  payload_too_large: 'Dati inviati troppo grandi.',
  rate_limited:
    'Hai inviato troppe richieste di contatto. Attendi qualche minuto e riprova.',
  server_busy: 'Servizio temporaneamente occupato.',
  server_unavailable: 'Servizio temporaneamente non disponibile.',
  too_many_contacts:
    'Puoi avere al massimo 5 richieste di contatto in attesa. Annullane una prima di aggiungerne un’altra.',
  too_many_groups: 'Hai raggiunto il limite massimo di gruppi o inviti.',
};

export const resolveRelaySocketUrl = (): string =>
  import.meta.env.VITE_RELAY_URL ??
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

export type PasskeyWireRecord = {
  credentialId: string;
  publicKey: string;
  rpId: string;
};

export type LinkedDeviceWireRecord = {
  deviceId: string;
  label: string;
  devicePublicKey: string;
  epoch: number;
  online: boolean;
};

export type DeviceRevocationWireRecord = {
  targetDeviceId: string;
  epoch: number;
  authKind: string;
  signature: string;
};

export type IceServerConfig = {
  urls: string[];
  username?: string;
  credential?: string;
};

export type CallEndReason =
  'hangup' | 'decline' | 'busy' | 'timeout' | 'answered_elsewhere';

export type GroupCallSignalKind =
  'offer' | 'answer' | 'ice' | 'media_key' | 'media_state';

export type GroupCallParticipantWire = {
  tacitusId: TacitusId;
  deviceId?: string;
  video: boolean;
};

export type RelayFrame =
  | { tipo: 'autenticazione-richiesta'; nonce: string }
  | {
      tipo: 'autenticazione-completata';
      nickname: string;
      identityNickname?: string;
      nicknameUpdatedAt?: number;
      tacitusId: TacitusId;
      deviceId?: string;
      keyBundle?: string;
      vapidPublicKey?: string;
      blockedIds?: TacitusId[];
      mediaToken?: string;
      iceServers?: IceServerConfig[];
    }
  | { tipo: 'coda-drenata' }
  | { tipo: 'errore'; codice: string; richiesta?: string }
  | {
      tipo: 'conferma';
      richiesta: string;
      queued?: boolean;
      queuedCount?: number;
      delivered?: number;
    }
  | { tipo: 'push-iscritto'; richiesta: string }
  | { tipo: 'push-disiscritto'; richiesta: string }
  | { tipo: 'intento-confermato'; tacitusId: TacitusId }
  | { tipo: 'richiesta-contatto-inviata'; tacitusId: TacitusId }
  | {
      tipo: 'richiesta-contatto-ricevuta';
      tacitusId: TacitusId;
      nickname: string;
      creatoIl: number;
    }
  | { tipo: 'richiesta-contatto-rimossa'; tacitusId: TacitusId }
  | {
      tipo: 'contatto-associato';
      tacitusId: TacitusId;
      nickname: string;
      online: boolean;
      peerFeatures: string[];
      devices: string[];
    }
  | { tipo: 'relazione-cambiata'; tacitusId: TacitusId; attiva: boolean }
  | { tipo: 'contatto-rimosso'; tacitusId: TacitusId }
  | { tipo: 'contatto-sbloccato'; richiesta?: string; tacitusId: TacitusId }
  | {
      tipo: 'presenza-cambiata';
      tacitusId: TacitusId;
      online: boolean;
      devices: string[];
    }
  | {
      tipo: 'handshake-ricevuto';
      tacitusId: TacitusId;
      fromDeviceId?: string;
      body: string;
    }
  | {
      tipo: 'messaggio-ricevuto';
      tacitusId: TacitusId;
      fromDeviceId?: string;
      body: string;
    }
  | {
      tipo: 'ruoli-gruppo-aggiornati';
      richiesta?: string;
      groupId: GroupId;
      cambi: CambioRuolo[];
    }
  | {
      revisioneRuoli?: number;
      tipo: 'gruppo-stato';
      richiesta: string;
      groupId: GroupId;
      nome: string;
      creatoreId: TacitusId;
      membri: MembroStatoGruppo[];
      membriAutoritativi: boolean;
      revoche: RevocaGruppo[];
      totalRevocations?: number;
    }
  | {
      tipo: 'revoche-gruppo-sincronizzate';
      richiesta: string;
      groupId: GroupId;
      offset: number;
      totale: number;
      haAltre: boolean;
      revoche: RevocaGruppo[];
    }
  | {
      tipo: 'membro-gruppo-online';
      groupId: GroupId;
      membro: MembroGruppo;
      deviceId?: string;
      deviceIds?: string[];
    }
  | {
      tipo: 'membro-gruppo-offline';
      groupId: GroupId;
      tacitusId: TacitusId;
      deviceId?: string;
      online?: boolean;
      deviceIds?: string[];
    }
  | {
      tipo: 'membro-gruppo-uscito';
      groupId: GroupId;
      tacitusId: TacitusId;
    }
  | {
      firmatarioId?: TacitusId;
      tipo: 'membro-gruppo-rimosso';
      richiesta?: string;
      groupId: GroupId;
      targetId: TacitusId;
      epoca: number;
      firma: string;
    }
  | {
      tipo: 'gruppo-sciolto';
      groupId: GroupId;
      firma: string;
    }
  | {
      fondatoreId?: TacitusId;
      tipo: 'invito-gruppo-ricevuto';
      groupId: GroupId;
      nome: string;
      creatoreId: TacitusId;
      creatoreNickname: string;
      creatoreIdentityNickname?: string;
      creatorePublicKey: string;
      epoca: number;
      firma: string;
    }
  | {
      tipo: 'invito-gruppo-annullato';
      richiesta?: string;
      groupId: GroupId;
      targetId: TacitusId;
    }
  | {
      tipo: 'invito-gruppo-accettato';
      groupId: GroupId;
      targetId: TacitusId;
      epoca: number;
    }
  | {
      tipo: 'invito-gruppo-rifiutato';
      richiesta?: string;
      groupId: GroupId;
      targetId: TacitusId;
    }
  | {
      tipo: 'pairwise-gruppo-ricevuto';
      groupId: GroupId;
      fromId: TacitusId;
      fromDeviceId?: string;
      kind: 'handshake' | 'sender_key';
      body: string;
    }
  | {
      tipo: 'messaggio-gruppo-ricevuto';
      groupId: GroupId;
      fromId: TacitusId;
      fromDeviceId?: string;
      body: string;
    }
  | {
      tipo: 'passkey-registrata';
      richiesta?: string;
      passkey: PasskeyWireRecord;
    }
  | {
      tipo: 'dispositivo-autorizzato';
      richiesta?: string;
      dispositivo: LinkedDeviceWireRecord;
    }
  | {
      tipo: 'dispositivo-revocato';
      richiesta?: string;
      revoca: DeviceRevocationWireRecord;
    }
  | {
      tipo: 'dispositivi-stato';
      richiesta: string;
      dispositivi: LinkedDeviceWireRecord[];
      passkey?: PasskeyWireRecord;
      revoche: DeviceRevocationWireRecord[];
    }
  | {
      tipo: 'presenza-dispositivo';
      deviceId: string;
      label: string;
      online: boolean;
    }
  | {
      tipo: 'sync-dispositivo-ricevuto';
      fromDeviceId: string;
      syncKind:
        'handshake' | 'delta' | 'webrtc.offer' | 'webrtc.answer' | 'webrtc.ice';
      body: string;
    }
  | {
      tipo: 'prekey-pairing-pubblicata';
      richiesta: string;
      deviceId: string;
      commitment: string;
      scadeIl: number;
    }
  | {
      tipo: 'prekey-pairing-ricevuta';
      richiesta: string;
      deviceId: string;
      bundle: string;
      commitment: string;
      scadeIl: number;
    }
  | {
      tipo: 'nickname-identita-aggiornato';
      richiesta?: string;
      nickname: string;
      aggiornatoIl: number;
    }
  | {
      tipo: 'nickname-contatto-aggiornato';
      tacitusId: TacitusId;
      nickname: string;
      aggiornatoIl: number;
    }
  | {
      tipo: 'nickname-membro-gruppo-aggiornato';
      groupId: GroupId;
      tacitusId: TacitusId;
      nickname: string;
      aggiornatoIl: number;
    }
  | {
      tipo: 'chiamata-inviata';
      richiesta: string;
      toId: TacitusId;
      callId: string;
    }
  | {
      tipo: 'chiamata-ricevuta';
      fromId: TacitusId;
      fromDeviceId?: string;
      callId: string;
      video: boolean;
      body: string;
    }
  | {
      tipo: 'chiamata-accettata';
      fromId: TacitusId;
      fromDeviceId?: string;
      callId: string;
      video: boolean;
      body: string;
    }
  | {
      tipo: 'chiamata-ice';
      fromId: TacitusId;
      fromDeviceId?: string;
      callId: string;
      body: string;
    }
  | {
      tipo: 'chiamata-terminata';
      fromId: TacitusId;
      fromDeviceId?: string;
      callId: string;
      reason: CallEndReason;
    }
  | {
      tipo: 'chiamata-stato-media';
      fromId: TacitusId;
      fromDeviceId?: string;
      callId: string;
      body: string;
    }
  | {
      tipo: 'stato-chiamata-gruppo';
      richiesta?: string;
      groupId: GroupId;
      participants: GroupCallParticipantWire[];
    }
  | {
      tipo: 'partecipante-chiamata-gruppo-entrato';
      groupId: GroupId;
      tacitusId: TacitusId;
      deviceId?: string;
      video: boolean;
    }
  | {
      tipo: 'partecipante-chiamata-gruppo-uscito';
      groupId: GroupId;
      tacitusId: TacitusId;
      deviceId?: string;
    }
  | {
      tipo: 'segnale-chiamata-gruppo';
      groupId: GroupId;
      fromId: TacitusId;
      fromDeviceId?: string;
      signalKind: GroupCallSignalKind;
      body: string;
    };

type FrameParser = (record: Record<string, unknown>) => RelayFrame;

const VAPID_BASE64URL = /^[A-Za-z0-9_-]{1,128}$/;
const BASE64URL_CHARS = /^[A-Za-z0-9_-]+$/;
const COMMITMENT_HEX = /^[0-9a-f]{64}$/;
const ICE_SERVER_URL_PATTERN = /^(?:stuns?|turns?):.+$/i;
const MAX_CALL_ID_LENGTH = 128;
const MAX_MEDIA_TOKEN_LENGTH = 1024;
const MAX_ICE_SERVERS = 32;
const MAX_ICE_SERVER_URLS = 16;
const MAX_ICE_URL_LENGTH = 512;
const MAX_ICE_CREDENTIAL_LENGTH = 256;

const VALID_SYNC_KINDS = new Set([
  'handshake',
  'delta',
  'webrtc.offer',
  'webrtc.answer',
  'webrtc.ice',
]);

const VALID_CALL_END_REASONS = new Set<CallEndReason>([
  'hangup',
  'decline',
  'busy',
  'timeout',
  'answered_elsewhere',
]);

const VALID_GROUP_CALL_SIGNAL_KINDS = new Set<GroupCallSignalKind>([
  'offer',
  'answer',
  'ice',
  'media_key',
  'media_state',
]);

const invalidFrame = () =>
  new Error('Risposta imprevista dal servizio. Riprova.');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const recordOf = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) throw invalidFrame();
  return value;
};

const stringOf = (record: Record<string, unknown>, field: string): string => {
  const value = record[field];
  if (typeof value !== 'string') throw invalidFrame();
  return value;
};

const nonEmptyStringOf = (
  record: Record<string, unknown>,
  field: string,
): string => {
  const value = stringOf(record, field);
  if (!value.trim()) throw invalidFrame();
  return value;
};

const booleanOf = (record: Record<string, unknown>, field: string): boolean => {
  const value = record[field];
  if (typeof value !== 'boolean') throw invalidFrame();
  return value;
};

const positiveEpochOf = (
  record: Record<string, unknown>,
  field: string,
): number => {
  const value = record[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw invalidFrame();
  }
  return value;
};

const optionalStringOf = (
  record: Record<string, unknown>,
  field: string,
): string | undefined => {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw invalidFrame();
  return value;
};

const optionalNonEmptyStringOf = (
  record: Record<string, unknown>,
  field: string,
): string | undefined => {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim()) throw invalidFrame();
  return value;
};

const callIdOf = (record: Record<string, unknown>, field: string): string => {
  const value = nonEmptyStringOf(record, field);
  if (value.length > MAX_CALL_ID_LENGTH || /[\p{Cc}\s]/u.test(value)) {
    throw invalidFrame();
  }
  return value;
};

const callEndReasonOf = (
  record: Record<string, unknown>,
  field: string,
): CallEndReason => {
  const value = stringOf(record, field);
  if (!VALID_CALL_END_REASONS.has(value as CallEndReason)) {
    throw invalidFrame();
  }
  return value as CallEndReason;
};

const groupCallSignalKindOf = (
  record: Record<string, unknown>,
  field: string,
): GroupCallSignalKind => {
  const value = stringOf(record, field);
  if (!VALID_GROUP_CALL_SIGNAL_KINDS.has(value as GroupCallSignalKind)) {
    throw invalidFrame();
  }
  return value as GroupCallSignalKind;
};

const optionalMediaTokenOf = (
  record: Record<string, unknown>,
  field: string,
): string | undefined => {
  const raw = record[field];
  if (raw === undefined || raw === null) return undefined;
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > MAX_MEDIA_TOKEN_LENGTH ||
    /[\p{Cc}\s]/u.test(raw)
  ) {
    throw invalidFrame();
  }
  return raw;
};

const optionalIceCredentialOf = (
  record: Record<string, unknown>,
  field: string,
): string | undefined => {
  const raw = record[field];
  if (raw === undefined || raw === null) return undefined;
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > MAX_ICE_CREDENTIAL_LENGTH ||
    /\p{Cc}/u.test(raw)
  ) {
    throw invalidFrame();
  }
  return raw;
};

const optionalIceServersOf = (
  record: Record<string, unknown>,
  field: string,
): IceServerConfig[] | undefined => {
  const raw = record[field];
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || raw.length > MAX_ICE_SERVERS) {
    throw invalidFrame();
  }
  return raw.map(item => {
    const entry = recordOf(item);
    const rawUrls = entry.urls;
    if (
      !Array.isArray(rawUrls) ||
      rawUrls.length === 0 ||
      rawUrls.length > MAX_ICE_SERVER_URLS
    ) {
      throw invalidFrame();
    }
    const urls = rawUrls.map(url => {
      if (
        typeof url !== 'string' ||
        url.length === 0 ||
        url.length > MAX_ICE_URL_LENGTH ||
        /[\p{Cc}\s]/u.test(url) ||
        !ICE_SERVER_URL_PATTERN.test(url)
      ) {
        throw invalidFrame();
      }
      return url;
    });
    const username = optionalIceCredentialOf(entry, 'username');
    const credential = optionalIceCredentialOf(entry, 'credential');
    return {
      urls,
      ...(username !== undefined ? { username } : {}),
      ...(credential !== undefined ? { credential } : {}),
    };
  });
};

const decodeGroupCallParticipants = (
  record: Record<string, unknown>,
  field: string,
): GroupCallParticipantWire[] => {
  const raw = record[field];
  if (!Array.isArray(raw)) throw invalidFrame();
  return raw.map(item => {
    const entry = recordOf(item);
    const deviceId = optionalNonEmptyStringOf(entry, 'device_id');
    return {
      tacitusId: tacitusIdOf(entry, 'tacitus_id'),
      ...(deviceId !== undefined ? { deviceId } : {}),
      video: booleanOf(entry, 'video'),
    };
  });
};

const optionalBooleanOf = (
  record: Record<string, unknown>,
  field: string,
): boolean | undefined => {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw invalidFrame();
  return value;
};

const optionalNonNegativeIntOf = (
  record: Record<string, unknown>,
  field: string,
): number | undefined => {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw invalidFrame();
  }
  return value;
};

const optionalPositiveSafeIntOf = (
  record: Record<string, unknown>,
  field: string,
): number | undefined => {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw invalidFrame();
  }
  return value;
};

const optionalTacitusIdArrayOf = (
  record: Record<string, unknown>,
  field: string,
): TacitusId[] | undefined => {
  const value = record[field];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw invalidFrame();
  }
  return (value as string[]).map(item => parseTacitusId(item));
};

const optionalStringArrayOf = (
  record: Record<string, unknown>,
  field: string,
): string[] => {
  const value = record[field];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw invalidFrame();
  }
  return value;
};

const base64UrlOf = (
  record: Record<string, unknown>,
  field: string,
  expectedLengths: readonly number[],
): string => {
  const encoded = stringOf(record, field);
  const maxEncodedLength = Math.ceil((Math.max(...expectedLengths) * 4) / 3);
  if (
    encoded.length < 1 ||
    encoded.length > maxEncodedLength ||
    !BASE64URL_CHARS.test(encoded)
  ) {
    throw invalidFrame();
  }
  const decoded = fromBase64Url(encoded);
  if (!expectedLengths.includes(decoded.length)) throw invalidFrame();
  return encoded;
};

const commitmentHexOf = (
  record: Record<string, unknown>,
  field: string,
): string => {
  const value = stringOf(record, field);
  if (!COMMITMENT_HEX.test(value)) throw invalidFrame();
  return value;
};

const nonNegativeIntOf = (
  record: Record<string, unknown>,
  field: string,
): number => {
  const value = record[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw invalidFrame();
  }
  return value;
};

const optionalVapidKeyOf = (
  record: Record<string, unknown>,
  field: string,
): string | undefined => {
  const raw = record[field];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string' || !VAPID_BASE64URL.test(raw)) {
    throw invalidFrame();
  }
  const decoded = fromBase64Url(raw);
  if (decoded.length !== 65 || decoded[0] !== 0x04) throw invalidFrame();
  return raw;
};

const tacitusIdOf = (
  record: Record<string, unknown>,
  field: string,
): TacitusId => parseTacitusId(stringOf(record, field));

const groupIdOf = (record: Record<string, unknown>, field: string): GroupId =>
  parseGroupId(stringOf(record, field));

const groupNameOf = (record: Record<string, unknown>, field: string): string =>
  parseNomeGruppo(stringOf(record, field));

const pairwiseKindOf = (
  record: Record<string, unknown>,
  field: string,
): 'handshake' | 'sender_key' => {
  const value = record[field];
  if (value !== 'handshake' && value !== 'sender_key') throw invalidFrame();
  return value;
};

const decodePasskey = (value: unknown): PasskeyWireRecord => {
  const pk = recordOf(value);
  return {
    credentialId: nonEmptyStringOf(pk, 'credential_id'),
    publicKey: nonEmptyStringOf(pk, 'public_key'),
    rpId: nonEmptyStringOf(pk, 'rp_id'),
  };
};

const decodeLinkedDevice = (value: unknown): LinkedDeviceWireRecord => {
  const dev = recordOf(value);
  return {
    deviceId: nonEmptyStringOf(dev, 'device_id'),
    label: nonEmptyStringOf(dev, 'label'),
    devicePublicKey: nonEmptyStringOf(dev, 'device_public_key'),
    epoch: positiveEpochOf(dev, 'epoch'),
    online: booleanOf(dev, 'online'),
  };
};

const decodeDeviceRevocation = (value: unknown): DeviceRevocationWireRecord => {
  const rev = recordOf(value);
  return {
    targetDeviceId: nonEmptyStringOf(rev, 'target_device_id'),
    epoch: positiveEpochOf(rev, 'epoch'),
    authKind: nonEmptyStringOf(rev, 'auth_kind'),
    signature: nonEmptyStringOf(rev, 'signature'),
  };
};

const decodeGroupMembers = (
  record: Record<string, unknown>,
  field: string,
): { membri: MembroStatoGruppo[]; membriAutoritativi: boolean } => {
  const raw = record[field];
  if (!Array.isArray(raw)) throw invalidFrame();
  let membriAutoritativi = false;
  const membri = raw.map(item => {
    const entry = recordOf(item);
    if (entry.online !== undefined) membriAutoritativi = true;
    return {
      tacitusId: tacitusIdOf(entry, 'tacitus_id'),
      nickname: nonEmptyStringOf(entry, 'nickname'),
      epoca: positiveEpochOf(entry, 'member_epoch'),
      online: optionalBooleanOf(entry, 'online') ?? true,
      ...(entry.device_ids !== undefined
        ? { deviceIds: optionalStringArrayOf(entry, 'device_ids') }
        : {}),
    };
  });
  return { membri, membriAutoritativi };
};

const decodeGroupRevocations = (
  record: Record<string, unknown>,
  field: string,
): RevocaGruppo[] => {
  const raw = record[field];
  if (!Array.isArray(raw)) throw invalidFrame();
  return raw.map(item => {
    const entry = recordOf(item);
    return {
      targetId: tacitusIdOf(entry, 'target_id'),
      epoca: positiveEpochOf(entry, 'epoch'),
      ...(entry.issuer_id !== undefined
        ? { firmatarioId: tacitusIdOf(entry, 'issuer_id') }
        : {}),
      firma: base64UrlOf(entry, 'revocation_signature', [
        HYBRID_SIGNATURE_BYTES,
      ]),
    };
  });
};

const decodeDirectPeerPayload =
  <T extends 'handshake-ricevuto' | 'messaggio-ricevuto'>(
    tipo: T,
  ): FrameParser =>
  record => {
    const fromDeviceId = optionalStringOf(record, 'from_device_id');
    return {
      tipo,
      tacitusId: tacitusIdOf(record, 'from_id'),
      ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
      body: stringOf(record, 'body'),
    };
  };

const decodeSimpleConfirm: FrameParser = record => ({
  tipo: 'conferma',
  richiesta: stringOf(record, 'request_id'),
});

const decodeGroupConfirm: FrameParser = record => {
  const richiesta = stringOf(record, 'request_id');
  groupIdOf(record, 'group_id');
  return { tipo: 'conferma', richiesta };
};

const FRAME_PARSERS: Record<string, FrameParser> = {
  'auth.challenge': record => ({
    tipo: 'autenticazione-richiesta',
    nonce: stringOf(record, 'nonce'),
  }),
  'auth.ready': record => {
    const vapidPublicKey = optionalVapidKeyOf(record, 'vapid_public_key');
    const identityNickname = optionalStringOf(record, 'identity_nickname');
    const nicknameUpdatedAt = optionalPositiveSafeIntOf(
      record,
      'nickname_updated_at',
    );
    const deviceId = optionalStringOf(record, 'device_id');
    const keyBundle = optionalStringOf(record, 'key_bundle');
    const blockedIds = optionalTacitusIdArrayOf(record, 'blocked_ids');
    const mediaToken = optionalMediaTokenOf(record, 'media_token');
    const iceServers = optionalIceServersOf(record, 'ice_servers');
    return {
      tipo: 'autenticazione-completata',
      nickname: stringOf(record, 'nickname'),
      ...(identityNickname !== undefined ? { identityNickname } : {}),
      ...(nicknameUpdatedAt !== undefined ? { nicknameUpdatedAt } : {}),
      tacitusId: tacitusIdOf(record, 'tacitus_id'),
      ...(deviceId !== undefined ? { deviceId } : {}),
      ...(keyBundle !== undefined ? { keyBundle } : {}),
      ...(vapidPublicKey !== undefined ? { vapidPublicKey } : {}),
      ...(blockedIds !== undefined ? { blockedIds } : {}),
      ...(mediaToken !== undefined ? { mediaToken } : {}),
      ...(iceServers !== undefined ? { iceServers } : {}),
    };
  },
  'queue.drained': () => ({ tipo: 'coda-drenata' }),
  error: record => ({
    tipo: 'errore',
    codice: stringOf(record, 'code'),
    richiesta: optionalStringOf(record, 'request_id'),
  }),
  'message.sent': record => {
    const richiesta = stringOf(record, 'request_id');
    const queued = optionalBooleanOf(record, 'queued');
    return {
      tipo: 'conferma',
      richiesta,
      ...(queued !== undefined ? { queued } : {}),
    };
  },
  'handshake.sent': decodeSimpleConfirm,
  'contact.reconnect.synced': decodeSimpleConfirm,
  'contact.blocked': record => {
    const richiesta = stringOf(record, 'request_id');
    tacitusIdOf(record, 'tacitus_id');
    return { tipo: 'conferma', richiesta };
  },
  'contact.unblocked': record => {
    const richiesta = optionalStringOf(record, 'request_id');
    return {
      tipo: 'contatto-sbloccato',
      ...(richiesta !== undefined ? { richiesta } : {}),
      tacitusId: tacitusIdOf(record, 'tacitus_id'),
    };
  },
  'contact.pending': record => {
    optionalStringOf(record, 'request_id');
    return {
      tipo: 'intento-confermato',
      tacitusId: tacitusIdOf(record, 'tacitus_id'),
    };
  },
  'contact.request.sent': record => {
    optionalStringOf(record, 'request_id');
    return {
      tipo: 'richiesta-contatto-inviata',
      tacitusId: tacitusIdOf(record, 'tacitus_id'),
    };
  },
  'contact.request.received': record => ({
    tipo: 'richiesta-contatto-ricevuta',
    tacitusId: tacitusIdOf(record, 'tacitus_id'),
    nickname: nonEmptyStringOf(record, 'nickname'),
    creatoIl: optionalNonNegativeIntOf(record, 'created_at') ?? 0,
  }),
  'contact.request.removed': record => {
    optionalStringOf(record, 'request_id');
    return {
      tipo: 'richiesta-contatto-rimossa',
      tacitusId: tacitusIdOf(record, 'tacitus_id'),
    };
  },
  'contact.matched': record => ({
    tipo: 'contatto-associato',
    tacitusId: tacitusIdOf(record, 'tacitus_id'),
    nickname: stringOf(record, 'nickname'),
    online: booleanOf(record, 'online'),
    peerFeatures: optionalStringArrayOf(record, 'peer_features'),
    devices: optionalStringArrayOf(record, 'devices'),
  }),
  'contact.state': record => ({
    tipo: 'relazione-cambiata',
    tacitusId: tacitusIdOf(record, 'tacitus_id'),
    attiva: booleanOf(record, 'active'),
  }),
  'contact.removed': record => {
    stringOf(record, 'request_id');
    return {
      tipo: 'contatto-rimosso',
      tacitusId: tacitusIdOf(record, 'tacitus_id'),
    };
  },
  'presence.changed': record => ({
    tipo: 'presenza-cambiata',
    tacitusId: tacitusIdOf(record, 'tacitus_id'),
    online: booleanOf(record, 'online'),
    devices: optionalStringArrayOf(record, 'devices'),
  }),
  'handshake.received': decodeDirectPeerPayload('handshake-ricevuto'),
  'message.received': decodeDirectPeerPayload('messaggio-ricevuto'),
  'group.roles.updated': record => {
    if (
      !Array.isArray(record.changes) ||
      record.changes.length === 0 ||
      record.changes.length > MAX_GROUP_ROLE_CHANGES_PER_FRAME
    )
      throw invalidFrame();
    const cambi = record.changes.map((item): CambioRuolo => {
      const c = recordOf(item);
      const azione = stringOf(c, 'action');
      if (azione !== 'promote' && azione !== 'demote' && azione !== 'transfer')
        throw invalidFrame();
      return {
        proprietario: {
          id: tacitusIdOf(c, 'owner_id'),
          nickname: nonEmptyStringOf(c, 'owner_identity_nickname'),
          publicKey: base64UrlOf(c, 'owner_public_key', [
            HYBRID_PUBLIC_KEY_BYTES,
          ]),
        },
        destinatario: {
          id: tacitusIdOf(c, 'target_id'),
          nickname: nonEmptyStringOf(c, 'target_identity_nickname'),
          publicKey: base64UrlOf(c, 'target_public_key', [
            HYBRID_PUBLIC_KEY_BYTES,
          ]),
        },
        azione,
        epocaMembro: positiveEpochOf(c, 'member_epoch'),
        revisione: positiveEpochOf(c, 'revision'),
        firma: base64UrlOf(c, 'signature', [HYBRID_SIGNATURE_BYTES]),
      };
    });
    return {
      tipo: 'ruoli-gruppo-aggiornati',
      richiesta: optionalStringOf(record, 'request_id'),
      groupId: groupIdOf(record, 'group_id'),
      cambi,
    };
  },
  'group.state': record => {
    const { membri, membriAutoritativi } = decodeGroupMembers(
      record,
      'members',
    );
    const totalRevocations = optionalNonNegativeIntOf(
      record,
      'total_revocations',
    );
    return {
      ...(record.role_revision !== undefined
        ? { revisioneRuoli: positiveEpochOf(record, 'role_revision') }
        : {}),
      tipo: 'gruppo-stato',
      richiesta: stringOf(record, 'request_id'),
      groupId: groupIdOf(record, 'group_id'),
      nome: groupNameOf(record, 'group_name'),
      creatoreId: tacitusIdOf(record, 'creator_id'),
      membri,
      membriAutoritativi,
      revoche: decodeGroupRevocations(record, 'revocations'),
      ...(totalRevocations !== undefined ? { totalRevocations } : {}),
    };
  },
  'group.revocations.synced': record => ({
    tipo: 'revoche-gruppo-sincronizzate',
    richiesta: stringOf(record, 'request_id'),
    groupId: groupIdOf(record, 'group_id'),
    offset: nonNegativeIntOf(record, 'offset'),
    totale: nonNegativeIntOf(record, 'total'),
    haAltre: booleanOf(record, 'has_more'),
    revoche: decodeGroupRevocations(record, 'revocations'),
  }),
  'group.member.online': record => {
    const deviceId = optionalStringOf(record, 'device_id');
    return {
      tipo: 'membro-gruppo-online',
      groupId: groupIdOf(record, 'group_id'),
      membro: {
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
        nickname: nonEmptyStringOf(record, 'nickname'),
        epoca: positiveEpochOf(record, 'member_epoch'),
      },
      ...(deviceId !== undefined ? { deviceId } : {}),
      ...(record.device_ids !== undefined
        ? { deviceIds: optionalStringArrayOf(record, 'device_ids') }
        : {}),
    };
  },
  'group.member.offline': record => {
    const deviceId = optionalStringOf(record, 'device_id');
    const online = optionalBooleanOf(record, 'online');
    return {
      tipo: 'membro-gruppo-offline',
      groupId: groupIdOf(record, 'group_id'),
      tacitusId: tacitusIdOf(record, 'tacitus_id'),
      ...(deviceId !== undefined ? { deviceId } : {}),
      ...(online !== undefined ? { online } : {}),
      ...(record.device_ids !== undefined
        ? { deviceIds: optionalStringArrayOf(record, 'device_ids') }
        : {}),
    };
  },
  'group.member.left': record => ({
    tipo: 'membro-gruppo-uscito',
    groupId: groupIdOf(record, 'group_id'),
    tacitusId: tacitusIdOf(record, 'tacitus_id'),
  }),
  'group.member.removed': record => ({
    tipo: 'membro-gruppo-rimosso',
    richiesta: optionalStringOf(record, 'request_id'),
    groupId: groupIdOf(record, 'group_id'),
    targetId: tacitusIdOf(record, 'target_id'),
    epoca: positiveEpochOf(record, 'epoch'),
    ...(record.issuer_id !== undefined
      ? { firmatarioId: tacitusIdOf(record, 'issuer_id') }
      : {}),
    firma: base64UrlOf(record, 'revocation_signature', [
      HYBRID_SIGNATURE_BYTES,
    ]),
  }),
  'group.dissolved': record => ({
    tipo: 'gruppo-sciolto',
    groupId: groupIdOf(record, 'group_id'),
    firma: base64UrlOf(record, 'dissolution_signature', [
      HYBRID_SIGNATURE_BYTES,
    ]),
  }),
  'group.invite.received': record => {
    const creatoreIdentityNickname = optionalStringOf(
      record,
      'creator_identity_nickname',
    );
    return {
      tipo: 'invito-gruppo-ricevuto',
      groupId: groupIdOf(record, 'group_id'),
      nome: groupNameOf(record, 'group_name'),
      creatoreId: tacitusIdOf(record, 'creator_id'),
      ...(record.founder_id !== undefined
        ? { fondatoreId: tacitusIdOf(record, 'founder_id') }
        : {}),
      creatoreNickname: nonEmptyStringOf(record, 'creator_nickname'),
      ...(creatoreIdentityNickname !== undefined
        ? { creatoreIdentityNickname }
        : {}),
      creatorePublicKey: base64UrlOf(record, 'creator_public_key', [
        HYBRID_PUBLIC_KEY_BYTES,
      ]),
      epoca: positiveEpochOf(record, 'member_epoch'),
      firma: base64UrlOf(record, 'member_signature', [HYBRID_SIGNATURE_BYTES]),
    };
  },
  'group.invite.sent': record => {
    const richiesta = stringOf(record, 'request_id');
    groupIdOf(record, 'group_id');
    tacitusIdOf(record, 'target_id');
    return { tipo: 'conferma', richiesta };
  },
  'group.invite.cancelled': record => ({
    tipo: 'invito-gruppo-annullato',
    richiesta: optionalStringOf(record, 'request_id'),
    groupId: groupIdOf(record, 'group_id'),
    targetId: tacitusIdOf(record, 'target_id'),
  }),
  'group.invite.accepted': record => ({
    tipo: 'invito-gruppo-accettato',
    groupId: groupIdOf(record, 'group_id'),
    targetId: tacitusIdOf(record, 'target_id'),
    epoca: positiveEpochOf(record, 'member_epoch'),
  }),
  'group.invite.declined': record => ({
    tipo: 'invito-gruppo-rifiutato',
    richiesta: optionalStringOf(record, 'request_id'),
    groupId: groupIdOf(record, 'group_id'),
    targetId: tacitusIdOf(record, 'target_id'),
  }),
  'group.pairwise.sent': record => {
    const richiesta = stringOf(record, 'request_id');
    groupIdOf(record, 'group_id');
    tacitusIdOf(record, 'to_id');
    pairwiseKindOf(record, 'kind');
    return { tipo: 'conferma', richiesta };
  },
  'group.pairwise.received': record => {
    const fromDeviceId = optionalStringOf(record, 'from_device_id');
    return {
      tipo: 'pairwise-gruppo-ricevuto',
      groupId: groupIdOf(record, 'group_id'),
      fromId: tacitusIdOf(record, 'from_id'),
      ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
      kind: pairwiseKindOf(record, 'kind'),
      body: stringOf(record, 'body'),
    };
  },
  'group.message.sent': record => {
    const richiesta = stringOf(record, 'request_id');
    groupIdOf(record, 'group_id');
    const queuedCount = optionalNonNegativeIntOf(record, 'queued_count');
    return {
      tipo: 'conferma',
      richiesta,
      ...(queuedCount !== undefined ? { queuedCount } : {}),
    };
  },
  'group.message.received': record => {
    const fromDeviceId = optionalStringOf(record, 'from_device_id');
    return {
      tipo: 'messaggio-gruppo-ricevuto',
      groupId: groupIdOf(record, 'group_id'),
      fromId: tacitusIdOf(record, 'from_id'),
      ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
      body: stringOf(record, 'body'),
    };
  },
  'group.left': decodeGroupConfirm,
  'group.deleted': decodeGroupConfirm,
  'push.subscribed': record => ({
    tipo: 'push-iscritto',
    richiesta: nonEmptyStringOf(record, 'request_id'),
  }),
  'push.unsubscribed': record => ({
    tipo: 'push-disiscritto',
    richiesta: nonEmptyStringOf(record, 'request_id'),
  }),
  'device.passkey.registered': record => ({
    tipo: 'passkey-registrata',
    richiesta: optionalStringOf(record, 'request_id'),
    passkey: decodePasskey(record.passkey),
  }),
  'device.authorized': record => ({
    tipo: 'dispositivo-autorizzato',
    richiesta: optionalStringOf(record, 'request_id'),
    dispositivo: decodeLinkedDevice(record.device),
  }),
  'device.revoked': record => ({
    tipo: 'dispositivo-revocato',
    richiesta: optionalStringOf(record, 'request_id'),
    revoca: decodeDeviceRevocation(record.revocation),
  }),
  'device.list.state': record => {
    if (!Array.isArray(record.devices) || !Array.isArray(record.revocations)) {
      throw invalidFrame();
    }
    const passkey =
      record.passkey !== undefined && record.passkey !== null
        ? decodePasskey(record.passkey)
        : undefined;
    return {
      tipo: 'dispositivi-stato',
      richiesta: nonEmptyStringOf(record, 'request_id'),
      dispositivi: record.devices.map(decodeLinkedDevice),
      ...(passkey ? { passkey } : {}),
      revoche: record.revocations.map(decodeDeviceRevocation),
    };
  },
  'device.presence': record => ({
    tipo: 'presenza-dispositivo',
    deviceId: nonEmptyStringOf(record, 'device_id'),
    label: nonEmptyStringOf(record, 'label'),
    online: booleanOf(record, 'online'),
  }),
  'device.sync.sent': record => {
    const delivered = optionalNonNegativeIntOf(record, 'delivered');
    return {
      tipo: 'conferma',
      richiesta: nonEmptyStringOf(record, 'request_id'),
      ...(delivered !== undefined ? { delivered } : {}),
    };
  },
  'device.sync.received': record => {
    const syncKind = stringOf(record, 'sync_kind');
    if (!VALID_SYNC_KINDS.has(syncKind)) {
      throw invalidFrame();
    }
    return {
      tipo: 'sync-dispositivo-ricevuto',
      fromDeviceId: nonEmptyStringOf(record, 'from_device_id'),
      syncKind: syncKind as
        'handshake' | 'delta' | 'webrtc.offer' | 'webrtc.answer' | 'webrtc.ice',
      body: stringOf(record, 'body'),
    };
  },
  'device.pairing.published': record => ({
    tipo: 'prekey-pairing-pubblicata',
    richiesta: nonEmptyStringOf(record, 'request_id'),
    deviceId: nonEmptyStringOf(record, 'device_id'),
    commitment: commitmentHexOf(record, 'commitment'),
    scadeIl: positiveEpochOf(record, 'expires_at'),
  }),
  'device.pairing.fetched': record => ({
    tipo: 'prekey-pairing-ricevuta',
    richiesta: nonEmptyStringOf(record, 'request_id'),
    deviceId: nonEmptyStringOf(record, 'device_id'),
    bundle: nonEmptyStringOf(record, 'bundle'),
    commitment: commitmentHexOf(record, 'commitment'),
    scadeIl: positiveEpochOf(record, 'expires_at'),
  }),
  'identity.nickname.updated': record => {
    const richiesta = optionalStringOf(record, 'request_id');
    return {
      tipo: 'nickname-identita-aggiornato',
      ...(richiesta !== undefined ? { richiesta } : {}),
      nickname: nonEmptyStringOf(record, 'nickname'),
      aggiornatoIl: positiveEpochOf(record, 'updated_at'),
    };
  },
  'contact.nickname.updated': record => ({
    tipo: 'nickname-contatto-aggiornato',
    tacitusId: tacitusIdOf(record, 'tacitus_id'),
    nickname: nonEmptyStringOf(record, 'nickname'),
    aggiornatoIl: positiveEpochOf(record, 'updated_at'),
  }),
  'group.member.nickname.updated': record => ({
    tipo: 'nickname-membro-gruppo-aggiornato',
    groupId: groupIdOf(record, 'group_id'),
    tacitusId: tacitusIdOf(record, 'tacitus_id'),
    nickname: nonEmptyStringOf(record, 'nickname'),
    aggiornatoIl: positiveEpochOf(record, 'updated_at'),
  }),
  'call.sent': record => ({
    tipo: 'chiamata-inviata',
    richiesta: nonEmptyStringOf(record, 'request_id'),
    toId: tacitusIdOf(record, 'to_id'),
    callId: callIdOf(record, 'call_id'),
  }),
  'call.invited': record => {
    const fromDeviceId = optionalNonEmptyStringOf(record, 'from_device_id');
    return {
      tipo: 'chiamata-ricevuta',
      fromId: tacitusIdOf(record, 'from_id'),
      ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
      callId: callIdOf(record, 'call_id'),
      video: booleanOf(record, 'video'),
      body: nonEmptyStringOf(record, 'body'),
    };
  },
  'call.accepted': record => {
    const fromDeviceId = optionalNonEmptyStringOf(record, 'from_device_id');
    return {
      tipo: 'chiamata-accettata',
      fromId: tacitusIdOf(record, 'from_id'),
      ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
      callId: callIdOf(record, 'call_id'),
      video: booleanOf(record, 'video'),
      body: nonEmptyStringOf(record, 'body'),
    };
  },
  'call.ice': record => {
    const fromDeviceId = optionalNonEmptyStringOf(record, 'from_device_id');
    return {
      tipo: 'chiamata-ice',
      fromId: tacitusIdOf(record, 'from_id'),
      ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
      callId: callIdOf(record, 'call_id'),
      body: nonEmptyStringOf(record, 'body'),
    };
  },
  'call.ended': record => {
    const fromDeviceId = optionalNonEmptyStringOf(record, 'from_device_id');
    return {
      tipo: 'chiamata-terminata',
      fromId: tacitusIdOf(record, 'from_id'),
      ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
      callId: callIdOf(record, 'call_id'),
      reason: callEndReasonOf(record, 'reason'),
    };
  },
  'call.media_state': record => {
    const fromDeviceId = optionalNonEmptyStringOf(record, 'from_device_id');
    return {
      tipo: 'chiamata-stato-media',
      fromId: tacitusIdOf(record, 'from_id'),
      ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
      callId: callIdOf(record, 'call_id'),
      body: nonEmptyStringOf(record, 'body'),
    };
  },
  'group.call.state': record => {
    const richiesta = optionalNonEmptyStringOf(record, 'request_id');
    return {
      tipo: 'stato-chiamata-gruppo',
      ...(richiesta !== undefined ? { richiesta } : {}),
      groupId: groupIdOf(record, 'group_id'),
      participants: decodeGroupCallParticipants(record, 'participants'),
    };
  },
  'group.call.participant_joined': record => {
    const deviceId = optionalNonEmptyStringOf(record, 'device_id');
    return {
      tipo: 'partecipante-chiamata-gruppo-entrato',
      groupId: groupIdOf(record, 'group_id'),
      tacitusId: tacitusIdOf(record, 'tacitus_id'),
      ...(deviceId !== undefined ? { deviceId } : {}),
      video: booleanOf(record, 'video'),
    };
  },
  'group.call.participant_left': record => {
    const deviceId = optionalNonEmptyStringOf(record, 'device_id');
    return {
      tipo: 'partecipante-chiamata-gruppo-uscito',
      groupId: groupIdOf(record, 'group_id'),
      tacitusId: tacitusIdOf(record, 'tacitus_id'),
      ...(deviceId !== undefined ? { deviceId } : {}),
    };
  },
  'group.call.signal': record => {
    const fromDeviceId = optionalNonEmptyStringOf(record, 'from_device_id');
    return {
      tipo: 'segnale-chiamata-gruppo',
      groupId: groupIdOf(record, 'group_id'),
      fromId: tacitusIdOf(record, 'from_id'),
      ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
      signalKind: groupCallSignalKindOf(record, 'signal_kind'),
      body: nonEmptyStringOf(record, 'body'),
    };
  },
};

const parseRecord = (record: Record<string, unknown>): RelayFrame => {
  if (record.v !== PROTOCOL_VERSION) throw invalidFrame();
  const type = stringOf(record, 'type');
  const parser = Object.hasOwn(FRAME_PARSERS, type)
    ? FRAME_PARSERS[type]
    : undefined;
  if (!parser) throw invalidFrame();
  return parser(record);
};

export const parseRelayFrame = (value: string): RelayFrame => {
  try {
    return parseRecord(recordOf(JSON.parse(value)));
  } catch {
    throw invalidFrame();
  }
};

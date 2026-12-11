import {
  parseGroupId,
  parseNomeGruppo,
  type GroupId,
  type MembroGruppo,
  type MembroStatoGruppo,
  type RevocaGruppo,
} from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { parseTacitusId } from '../../domain/tacitusId';
import { fromBase64Url } from '../encoding/base64Url';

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
      tipo: 'gruppo-stato';
      richiesta: string;
      groupId: GroupId;
      nome: string;
      creatoreId: TacitusId;
      membri: MembroStatoGruppo[];
      membriAutoritativi: boolean;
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
      passkey: { credentialId: string; publicKey: string; rpId: string };
    }
  | {
      tipo: 'dispositivo-autorizzato';
      richiesta?: string;
      dispositivo: {
        deviceId: string;
        label: string;
        devicePublicKey: string;
        epoch: number;
        online: boolean;
      };
    }
  | {
      tipo: 'dispositivo-revocato';
      richiesta?: string;
      revoca: {
        targetDeviceId: string;
        epoch: number;
        authKind: string;
        signature: string;
      };
    }
  | {
      tipo: 'dispositivi-stato';
      richiesta: string;
      dispositivi: Array<{
        deviceId: string;
        label: string;
        devicePublicKey: string;
        epoch: number;
        online: boolean;
      }>;
      passkey?: { credentialId: string; publicKey: string; rpId: string };
      revoche: Array<{
        targetDeviceId: string;
        epoch: number;
        authKind: string;
        signature: string;
      }>;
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
    };

const BASE64URL = /^[A-Za-z0-9_-]{1,128}$/;

const invalidFrame = () => new Error('Frame ricevuto non valido.');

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

const optionalBooleanOf = (
  record: Record<string, unknown>,
  field: string,
): boolean | undefined => {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw invalidFrame();
  return value;
};

const optionalBooleanDefaultTrueOf = (
  record: Record<string, unknown>,
  field: string,
): boolean => optionalBooleanOf(record, field) ?? true;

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
  if (!BASE64URL.test(encoded)) throw invalidFrame();
  const decoded = fromBase64Url(encoded);
  if (!expectedLengths.includes(decoded.length)) throw invalidFrame();
  return encoded;
};

const optionalVapidKeyOf = (
  record: Record<string, unknown>,
  field: string,
): string | undefined => {
  const raw = record[field];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string' || !BASE64URL.test(raw)) throw invalidFrame();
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

const groupMembersOf = (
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
      online: optionalBooleanDefaultTrueOf(entry, 'online'),
      ...(entry.device_ids !== undefined
        ? { deviceIds: optionalStringArrayOf(entry, 'device_ids') }
        : {}),
    };
  });
  return { membri, membriAutoritativi };
};

const groupRevocationsOf = (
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
      firma: base64UrlOf(entry, 'revocation_signature', [64]),
    };
  });
};

const parseRecord = (record: Record<string, unknown>): RelayFrame => {
  if (record.v !== 3) throw invalidFrame();
  switch (stringOf(record, 'type')) {
    case 'auth.challenge':
      return {
        tipo: 'autenticazione-richiesta',
        nonce: stringOf(record, 'nonce'),
      };
    case 'auth.ready': {
      const vapidPublicKey = optionalVapidKeyOf(record, 'vapid_public_key');
      const identityNickname = optionalStringOf(record, 'identity_nickname');
      const nicknameUpdatedAt = optionalPositiveSafeIntOf(
        record,
        'nickname_updated_at',
      );
      const deviceId = optionalStringOf(record, 'device_id');
      const keyBundle = optionalStringOf(record, 'key_bundle');
      const blockedIds = optionalTacitusIdArrayOf(record, 'blocked_ids');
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
      };
    }
    case 'queue.drained':
      return { tipo: 'coda-drenata' };
    case 'error': {
      return {
        tipo: 'errore',
        codice: stringOf(record, 'code'),
        richiesta: optionalStringOf(record, 'request_id'),
      };
    }
    case 'message.sent': {
      const richiesta = stringOf(record, 'request_id');
      const queued = optionalBooleanOf(record, 'queued');
      return {
        tipo: 'conferma',
        richiesta,
        ...(queued !== undefined ? { queued } : {}),
      };
    }
    case 'handshake.sent':
    case 'contact.blocked':
    case 'contact.reconnect.synced': {
      const richiesta = stringOf(record, 'request_id');
      if (record.type === 'contact.blocked') {
        tacitusIdOf(record, 'tacitus_id');
      }
      return { tipo: 'conferma', richiesta };
    }
    case 'contact.unblocked': {
      const richiesta = optionalStringOf(record, 'request_id');
      return {
        tipo: 'contatto-sbloccato',
        ...(richiesta !== undefined ? { richiesta } : {}),
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
      };
    }
    case 'contact.pending':
      optionalStringOf(record, 'request_id');
      return {
        tipo: 'intento-confermato',
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
      };
    case 'contact.request.sent':
      optionalStringOf(record, 'request_id');
      return {
        tipo: 'richiesta-contatto-inviata',
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
      };
    case 'contact.request.received': {
      const createdAt = optionalNonNegativeIntOf(record, 'created_at') ?? 0;
      return {
        tipo: 'richiesta-contatto-ricevuta',
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
        nickname: nonEmptyStringOf(record, 'nickname'),
        creatoIl: createdAt,
      };
    }
    case 'contact.request.removed':
      optionalStringOf(record, 'request_id');
      return {
        tipo: 'richiesta-contatto-rimossa',
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
      };
    case 'contact.matched':
      return {
        tipo: 'contatto-associato',
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
        nickname: stringOf(record, 'nickname'),
        online: booleanOf(record, 'online'),
        peerFeatures: optionalStringArrayOf(record, 'peer_features'),
        devices: optionalStringArrayOf(record, 'devices'),
      };
    case 'contact.state':
      return {
        tipo: 'relazione-cambiata',
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
        attiva: booleanOf(record, 'active'),
      };
    case 'contact.removed':
      stringOf(record, 'request_id');
      return {
        tipo: 'contatto-rimosso',
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
      };
    case 'presence.changed':
      return {
        tipo: 'presenza-cambiata',
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
        online: booleanOf(record, 'online'),
        devices: optionalStringArrayOf(record, 'devices'),
      };
    case 'handshake.received': {
      const fromDeviceId = optionalStringOf(record, 'from_device_id');
      return {
        tipo: 'handshake-ricevuto',
        tacitusId: tacitusIdOf(record, 'from_id'),
        ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
        body: stringOf(record, 'body'),
      };
    }
    case 'message.received': {
      const fromDeviceId = optionalStringOf(record, 'from_device_id');
      return {
        tipo: 'messaggio-ricevuto',
        tacitusId: tacitusIdOf(record, 'from_id'),
        ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
        body: stringOf(record, 'body'),
      };
    }
    case 'group.state': {
      const { membri, membriAutoritativi } = groupMembersOf(record, 'members');
      return {
        tipo: 'gruppo-stato',
        richiesta: stringOf(record, 'request_id'),
        groupId: groupIdOf(record, 'group_id'),
        nome: groupNameOf(record, 'group_name'),
        creatoreId: tacitusIdOf(record, 'creator_id'),
        membri,
        membriAutoritativi,
        revoche: groupRevocationsOf(record, 'revocations'),
      };
    }
    case 'group.member.online': {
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
    }
    case 'group.member.offline': {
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
    }
    case 'group.member.left':
      return {
        tipo: 'membro-gruppo-uscito',
        groupId: groupIdOf(record, 'group_id'),
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
      };
    case 'group.member.removed':
      return {
        tipo: 'membro-gruppo-rimosso',
        richiesta: optionalStringOf(record, 'request_id'),
        groupId: groupIdOf(record, 'group_id'),
        targetId: tacitusIdOf(record, 'target_id'),
        epoca: positiveEpochOf(record, 'epoch'),
        firma: base64UrlOf(record, 'revocation_signature', [64]),
      };
    case 'group.dissolved':
      return {
        tipo: 'gruppo-sciolto',
        groupId: groupIdOf(record, 'group_id'),
        firma: base64UrlOf(record, 'dissolution_signature', [64]),
      };
    case 'group.invite.received': {
      const creatoreIdentityNickname = optionalStringOf(
        record,
        'creator_identity_nickname',
      );
      return {
        tipo: 'invito-gruppo-ricevuto',
        groupId: groupIdOf(record, 'group_id'),
        nome: groupNameOf(record, 'group_name'),
        creatoreId: tacitusIdOf(record, 'creator_id'),
        creatoreNickname: nonEmptyStringOf(record, 'creator_nickname'),
        ...(creatoreIdentityNickname !== undefined
          ? { creatoreIdentityNickname }
          : {}),
        creatorePublicKey: base64UrlOf(record, 'creator_public_key', [33, 65]),
        epoca: positiveEpochOf(record, 'member_epoch'),
        firma: base64UrlOf(record, 'member_signature', [64]),
      };
    }
    case 'group.invite.sent': {
      const richiesta = stringOf(record, 'request_id');
      groupIdOf(record, 'group_id');
      tacitusIdOf(record, 'target_id');
      return { tipo: 'conferma', richiesta };
    }
    case 'group.invite.cancelled':
      return {
        tipo: 'invito-gruppo-annullato',
        richiesta: optionalStringOf(record, 'request_id'),
        groupId: groupIdOf(record, 'group_id'),
        targetId: tacitusIdOf(record, 'target_id'),
      };
    case 'group.invite.accepted':
      return {
        tipo: 'invito-gruppo-accettato',
        groupId: groupIdOf(record, 'group_id'),
        targetId: tacitusIdOf(record, 'target_id'),
        epoca: positiveEpochOf(record, 'member_epoch'),
      };
    case 'group.invite.declined':
      return {
        tipo: 'invito-gruppo-rifiutato',
        richiesta: optionalStringOf(record, 'request_id'),
        groupId: groupIdOf(record, 'group_id'),
        targetId: tacitusIdOf(record, 'target_id'),
      };
    case 'group.pairwise.sent': {
      const richiesta = stringOf(record, 'request_id');
      groupIdOf(record, 'group_id');
      tacitusIdOf(record, 'to_id');
      pairwiseKindOf(record, 'kind');
      return { tipo: 'conferma', richiesta };
    }
    case 'group.pairwise.received': {
      const fromDeviceId = optionalStringOf(record, 'from_device_id');
      return {
        tipo: 'pairwise-gruppo-ricevuto',
        groupId: groupIdOf(record, 'group_id'),
        fromId: tacitusIdOf(record, 'from_id'),
        ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
        kind: pairwiseKindOf(record, 'kind'),
        body: stringOf(record, 'body'),
      };
    }
    case 'group.message.sent': {
      const richiesta = stringOf(record, 'request_id');
      groupIdOf(record, 'group_id');
      const queuedCount = optionalNonNegativeIntOf(record, 'queued_count');
      return {
        tipo: 'conferma',
        richiesta,
        ...(queuedCount !== undefined ? { queuedCount } : {}),
      };
    }
    case 'group.message.received': {
      const fromDeviceId = optionalStringOf(record, 'from_device_id');
      return {
        tipo: 'messaggio-gruppo-ricevuto',
        groupId: groupIdOf(record, 'group_id'),
        fromId: tacitusIdOf(record, 'from_id'),
        ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
        body: stringOf(record, 'body'),
      };
    }
    case 'group.left':
    case 'group.deleted': {
      const richiesta = stringOf(record, 'request_id');
      groupIdOf(record, 'group_id');
      return { tipo: 'conferma', richiesta };
    }
    case 'push.subscribed':
      return {
        tipo: 'push-iscritto',
        richiesta: nonEmptyStringOf(record, 'request_id'),
      };
    case 'push.unsubscribed':
      return {
        tipo: 'push-disiscritto',
        richiesta: nonEmptyStringOf(record, 'request_id'),
      };
    case 'device.passkey.registered': {
      const pk = recordOf(record.passkey);
      return {
        tipo: 'passkey-registrata',
        richiesta: optionalStringOf(record, 'request_id'),
        passkey: {
          credentialId: nonEmptyStringOf(pk, 'credential_id'),
          publicKey: nonEmptyStringOf(pk, 'public_key'),
          rpId: nonEmptyStringOf(pk, 'rp_id'),
        },
      };
    }
    case 'device.authorized': {
      const dev = recordOf(record.device);
      return {
        tipo: 'dispositivo-autorizzato',
        richiesta: optionalStringOf(record, 'request_id'),
        dispositivo: {
          deviceId: nonEmptyStringOf(dev, 'device_id'),
          label: nonEmptyStringOf(dev, 'label'),
          devicePublicKey: nonEmptyStringOf(dev, 'device_public_key'),
          epoch: positiveEpochOf(dev, 'epoch'),
          online: booleanOf(dev, 'online'),
        },
      };
    }
    case 'device.revoked': {
      const rev = recordOf(record.revocation);
      return {
        tipo: 'dispositivo-revocato',
        richiesta: optionalStringOf(record, 'request_id'),
        revoca: {
          targetDeviceId: nonEmptyStringOf(rev, 'target_device_id'),
          epoch: positiveEpochOf(rev, 'epoch'),
          authKind: nonEmptyStringOf(rev, 'auth_kind'),
          signature: nonEmptyStringOf(rev, 'signature'),
        },
      };
    }
    case 'device.list.state': {
      const devicesRaw = record.devices;
      const revocationsRaw = record.revocations;
      if (!Array.isArray(devicesRaw) || !Array.isArray(revocationsRaw)) {
        throw invalidFrame();
      }
      const dispositivi = devicesRaw.map(item => {
        const dev = recordOf(item);
        return {
          deviceId: nonEmptyStringOf(dev, 'device_id'),
          label: nonEmptyStringOf(dev, 'label'),
          devicePublicKey: nonEmptyStringOf(dev, 'device_public_key'),
          epoch: positiveEpochOf(dev, 'epoch'),
          online: booleanOf(dev, 'online'),
        };
      });
      const revoche = revocationsRaw.map(item => {
        const rev = recordOf(item);
        return {
          targetDeviceId: nonEmptyStringOf(rev, 'target_device_id'),
          epoch: positiveEpochOf(rev, 'epoch'),
          authKind: nonEmptyStringOf(rev, 'auth_kind'),
          signature: nonEmptyStringOf(rev, 'signature'),
        };
      });
      const passkey =
        record.passkey !== undefined && record.passkey !== null
          ? (() => {
              const pk = recordOf(record.passkey);
              return {
                credentialId: nonEmptyStringOf(pk, 'credential_id'),
                publicKey: nonEmptyStringOf(pk, 'public_key'),
                rpId: nonEmptyStringOf(pk, 'rp_id'),
              };
            })()
          : undefined;
      return {
        tipo: 'dispositivi-stato',
        richiesta: nonEmptyStringOf(record, 'request_id'),
        dispositivi,
        ...(passkey ? { passkey } : {}),
        revoche,
      };
    }
    case 'device.presence':
      return {
        tipo: 'presenza-dispositivo',
        deviceId: nonEmptyStringOf(record, 'device_id'),
        label: nonEmptyStringOf(record, 'label'),
        online: booleanOf(record, 'online'),
      };
    case 'device.sync.sent': {
      const delivered = optionalNonNegativeIntOf(record, 'delivered');
      return {
        tipo: 'conferma',
        richiesta: nonEmptyStringOf(record, 'request_id'),
        ...(delivered !== undefined ? { delivered } : {}),
      };
    }
    case 'device.sync.received': {
      const syncKind = stringOf(record, 'sync_kind');
      if (
        syncKind !== 'handshake' &&
        syncKind !== 'delta' &&
        syncKind !== 'webrtc.offer' &&
        syncKind !== 'webrtc.answer' &&
        syncKind !== 'webrtc.ice'
      ) {
        throw invalidFrame();
      }
      return {
        tipo: 'sync-dispositivo-ricevuto',
        fromDeviceId: nonEmptyStringOf(record, 'from_device_id'),
        syncKind,
        body: stringOf(record, 'body'),
      };
    }
    case 'identity.nickname.updated': {
      const richiesta = optionalStringOf(record, 'request_id');
      return {
        tipo: 'nickname-identita-aggiornato',
        ...(richiesta !== undefined ? { richiesta } : {}),
        nickname: nonEmptyStringOf(record, 'nickname'),
        aggiornatoIl: positiveEpochOf(record, 'updated_at'),
      };
    }
    case 'contact.nickname.updated':
      return {
        tipo: 'nickname-contatto-aggiornato',
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
        nickname: nonEmptyStringOf(record, 'nickname'),
        aggiornatoIl: positiveEpochOf(record, 'updated_at'),
      };
    case 'group.member.nickname.updated':
      return {
        tipo: 'nickname-membro-gruppo-aggiornato',
        groupId: groupIdOf(record, 'group_id'),
        tacitusId: tacitusIdOf(record, 'tacitus_id'),
        nickname: nonEmptyStringOf(record, 'nickname'),
        aggiornatoIl: positiveEpochOf(record, 'updated_at'),
      };
    default:
      throw invalidFrame();
  }
};

export const parseRelayFrame = (value: string): RelayFrame => {
  try {
    return parseRecord(recordOf(JSON.parse(value)));
  } catch {
    throw invalidFrame();
  }
};

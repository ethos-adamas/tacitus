import type {
  PreferenzeAlbum,
  ConsensoFoto,
} from '../../application/store/albumSlice';
import { validAlbumId, validateWebP } from '../album/album';
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { ConversazioniState } from '../../application/store/conversazioniSlice';
import type { GruppiState } from '../../application/store/gruppiSlice';
import type { OutboxItem } from '../../application/store/outboxSlice';
import type { RelazioniState } from '../../application/store/relazioniSlice';
import type { Conversazione } from '../../domain/conversazioni';
import { parseNickname } from '../../domain/identitaLocale';
import {
  MAX_GROUP_MENTIONS,
  parseGroupId,
  parseNomeGruppo,
  type CertificatoMembroGruppo,
  type GroupId,
  type Gruppo,
  type InvitoGruppoInviato,
  type MembroGruppo,
  type MessaggioGruppo,
  type MuteGruppo,
  type RevocaGruppo,
} from '../../domain/gruppi';
import {
  isValidFileMimeType,
  isValidFileName,
  isValidReactionEmoji,
  isValidReplyExcerpt,
  isValidReplyMessageId,
  MAX_FILE_BYTES,
  type AllegatoFile,
  type ContattoCondiviso,
  type Messaggio,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import type { MessaggiSalvati } from '../../domain/messaggiSalvati';
import {
  MAX_SYNC_LOG_ENTRIES,
  type EventoLogSync,
  type HlcTimestamp,
  type OperazioneSync,
  type VettoreStatoSync,
} from '../../domain/sincronizzazioneDispositivi';
import {
  parseNicknameLocale,
  type Blocco,
  type Contatto,
  type IntentoDiContatto,
  type Relazione,
  type RicevutaRiconnessione,
} from '../../domain/relazioni';
import {
  parseBundleMigrazione,
  type BundleMigrazione,
} from '../../domain/mergeIdentita';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import { REACTION_FREQUENCY_KEY } from '../emoji/reactionFrequency';
import { fromBase64Url, toBase64Url } from '../encoding/base64Url';
import type { LocalIdentity } from '../identity/identityProvider';
import { SIDEBAR_WIDTH_KEY } from '../layout/sidebarWidth';
import {
  CHAT_SCROLL_POSITIONS_KEY,
  clearChatScrollPositions,
} from '../layout/chatScrollPositions';
import { NOTIFICATION_SOUND_KEY } from '../notifications/notificationSound';
import {
  clearActiveLockKey,
  getActiveLockKey,
  isLockWrappedSnapshot,
  openWithLockKey,
  parseAppLockRecord,
  sealWithLockKey,
  type AppLockRecord,
  type LockWrappedSnapshot,
} from '../security/appLock';
import type { PersistedGroupSession } from '../secure-session/sessioniGruppo';

const DATABASE = 'tacitus-v3';
const LEGACY_DATABASE = 'tacitus-v2';
const VERSION = 2;
const ASSET_STORE = 'assets';
const IDENTITY_STORE = 'identity';
const SNAPSHOT_STORE = 'snapshot';
const STORAGE_VERSION_KEY = 'tacitus.storage.version';
const SNAPSHOT_AAD = new TextEncoder().encode('tacitus/local-snapshot/v3');

export type PersistedDeviceSyncState = {
  vettoreSync: VettoreStatoSync;
  minSeqPerOrigine?: VettoreStatoSync;
  logSync: EventoLogSync[];
  hlc?: HlcTimestamp;
  ultimoSyncIl?: number;
};

export type PersistedState = {
  album?: PreferenzeAlbum;
  conversazioni: Pick<ConversazioniState, 'perContatto'>;
  gruppi?: Pick<GruppiState, 'perGruppo'>;
  messaggiSalvati?: Pick<MessaggiSalvati, 'bozza' | 'messaggi'>;
  outbox?: OutboxItem[];
  relazioni: Omit<
    RelazioniState,
    'dispositiviOnlinePerContatto' | 'peerFeatures' | 'richiesteRicevute'
  >;
  sessioniSicure?: Record<string, string>;
  sessioniGruppo?: Record<GroupId, PersistedGroupSession>;
  syncDispositivi?: PersistedDeviceSyncState;
  nicknameUpdatedAt?: number;
};

export type EncryptedSnapshot = {
  nonce: Uint8Array;
  ciphertext: Uint8Array;
};

type StoredSnapshot =
  EncryptedSnapshot | { native: string } | LockWrappedSnapshot;

let pendingSave = Promise.resolve();
let clearing = false;

const bytes = (value: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(value);

export const encryptSnapshot = async (
  key: CryptoKey,
  value: unknown,
): Promise<EncryptedSnapshot> => {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: SNAPSHOT_AAD },
    key,
    plaintext,
  );
  return { nonce, ciphertext: new Uint8Array(ciphertext) };
};

export const decryptSnapshot = async (
  key: CryptoKey,
  value: EncryptedSnapshot,
): Promise<unknown> => {
  const plaintext = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: bytes(value.nonce),
      additionalData: SNAPSHOT_AAD,
    },
    key,
    bytes(value.ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
};

const invalidData = (): never => {
  throw new Error('Dati salvati non validi.');
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const record = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) {
    return invalidData();
  }
  return value;
};

const string = (value: unknown): string =>
  typeof value === 'string' ? value : invalidData();

const number = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : invalidData();

const entriesByTacitusId = <T>(
  value: unknown,
  parse: (value: Record<string, unknown>, tacitusId: TacitusId) => T,
): Record<TacitusId, T> => {
  const result: Record<TacitusId, T> = {};
  Object.entries(record(value)).forEach(([key, item]) => {
    const tacitusId = parseTacitusId(key);
    result[tacitusId] = parse(record(item), tacitusId);
  });
  return result;
};

const parseTacitusIdStrict = (value: unknown): TacitusId => {
  try {
    return parseTacitusId(string(value));
  } catch {
    return invalidData();
  }
};

const parseScopeIdStrict = (value: TacitusId | GroupId): string =>
  parseTacitusIdStrict(value);

const parseAlbumMeta = (
  value: unknown,
): { id: string; count: number } | undefined => {
  if (value === undefined) return undefined;
  const data = record(value);
  const count = number(data.count);
  if (
    !validAlbumId(data.id) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10
  ) {
    return invalidData();
  }
  return { id: data.id, count };
};

const parseReplyReference = (
  value: unknown,
): RiferimentoRisposta | undefined => {
  if (value === undefined) return undefined;
  const item = record(value);
  const messageId = string(item.messageId);
  if (!isValidReplyMessageId(messageId)) return invalidData();
  const excerpt = string(item.excerpt);
  if (!isValidReplyExcerpt(excerpt)) {
    return invalidData();
  }
  const senderId =
    item.senderId !== undefined
      ? parseTacitusIdStrict(item.senderId)
      : undefined;
  return {
    messageId,
    ...(senderId !== undefined ? { senderId } : {}),
    excerpt,
  };
};

const parseReactions = (
  value: unknown,
): Record<TacitusId, string> | undefined => {
  if (value === undefined) return undefined;
  const entries = Object.entries(record(value));
  if (entries.length === 0) return undefined;
  const result: Record<TacitusId, string> = {};
  for (const [rawId, rawEmoji] of entries) {
    const autoreId = parseTacitusIdStrict(rawId);
    const emoji = string(rawEmoji);
    if (!isValidReactionEmoji(emoji)) return invalidData();
    result[autoreId] = emoji;
  }
  return result;
};

const parseUnreadReactions = (value: unknown): string[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return invalidData();
  const unique = new Set<string>();
  for (const entry of value) {
    const id = string(entry);
    if (!isValidReplyMessageId(id)) return invalidData();
    unique.add(id);
  }
  return unique.size > 0 ? [...unique] : undefined;
};

const parseFileMeta = (value: unknown): AllegatoFile | undefined => {
  if (value === undefined) return undefined;
  const data = record(value);
  const size = number(data.size);
  const name = string(data.name);
  const mimeType = string(data.mimeType);
  if (
    !validAlbumId(data.id) ||
    !isValidFileName(name) ||
    !isValidFileMimeType(mimeType) ||
    !Number.isInteger(size) ||
    size < 1 ||
    size > MAX_FILE_BYTES
  ) {
    return invalidData();
  }
  return { id: data.id, name, mimeType, size };
};

const parseSharedContactMeta = (
  value: unknown,
): ContattoCondiviso | undefined => {
  if (value === undefined) return undefined;
  const data = record(value);
  const nickname = nonEmptyString(data.nickname);
  if ([...nickname].length > 24 || /\p{Cc}/u.test(nickname)) {
    return invalidData();
  }
  return {
    tacitusId: parseTacitusId(string(data.tacitusId)),
    nickname,
  };
};

const parseMessage = (value: unknown): Messaggio => {
  const item = record(value);
  const direzione = item.direzione;
  if (direzione !== 'ricevuto' && direzione !== 'inviato') return invalidData();
  const album = parseAlbumMeta(item.album);
  const file = parseFileMeta(item.file);
  const contattoCondiviso = parseSharedContactMeta(item.contattoCondiviso);
  const rispostaA = parseReplyReference(item.rispostaA);
  const reazioni = parseReactions(item.reazioni);
  return {
    ...(album ? { album } : {}),
    ...(file ? { file } : {}),
    ...(contattoCondiviso ? { contattoCondiviso } : {}),
    ...(rispostaA ? { rispostaA } : {}),
    ...(reazioni ? { reazioni } : {}),
    id: string(item.id),
    direzione,
    testo: string(item.testo),
    creatoIl: positiveInteger(item.creatoIl),
  };
};

const parseConversation = (
  value: Record<string, unknown>,
  tacitusId: TacitusId,
): Conversazione => {
  if (parseTacitusId(string(value.tacitusId)) !== tacitusId) {
    return invalidData();
  }
  if (!Array.isArray(value.messaggi)) return invalidData();
  const nonLetti = number(value.nonLetti);
  if (!Number.isInteger(nonLetti) || nonLetti < 0) return invalidData();
  const reazioniNonLette = parseUnreadReactions(value.reazioniNonLette);
  return {
    tacitusId,
    bozza: string(value.bozza),
    messaggi: value.messaggi.map(parseMessage),
    nonLetti,
    ...(reazioniNonLette ? { reazioniNonLette } : {}),
  };
};

const parseAlbumPreferences = (value: unknown): PreferenzeAlbum => {
  const item = record(value);
  if (typeof item.abilitate !== 'boolean') return invalidData();
  const contatti: Record<TacitusId, ConsensoFoto> = {};
  Object.entries(record(item.contatti)).forEach(([key, consent]) => {
    if (consent !== 'ask' && consent !== 'allow' && consent !== 'block')
      return invalidData();
    contatti[parseTacitusId(key)] = consent;
  });
  return { abilitate: item.abilitate, contatti };
};

const BASE64URL = /^[A-Za-z0-9_-]{1,128}$/;

const parseBase64UrlLengths = (
  value: unknown,
  expectedLengths: readonly number[],
): string => {
  const encoded = string(value);
  if (!BASE64URL.test(encoded)) return invalidData();
  try {
    if (!expectedLengths.includes(fromBase64Url(encoded).length)) {
      return invalidData();
    }
  } catch {
    return invalidData();
  }
  return encoded;
};

const parseReconnectReceipt = (value: unknown): RicevutaRiconnessione => {
  const item = record(value);
  const nickname = string(item.nickname);
  if (!nickname.trim()) return invalidData();
  return {
    nickname,
    publicKey: parseBase64UrlLengths(item.publicKey, [65]),
    signature: parseBase64UrlLengths(item.signature, [64]),
  };
};

const positiveInteger = (value: unknown): number => {
  const parsed = number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return invalidData();
  return parsed;
};

const nonEmptyString = (value: unknown): string => {
  const parsed = string(value);
  if (!parsed.trim()) return invalidData();
  return parsed;
};

const parseGroupIdStrict = (value: unknown): GroupId => {
  try {
    return parseGroupId(string(value));
  } catch {
    return invalidData();
  }
};

const parseGroupNameStrict = (value: unknown): string => {
  try {
    return parseNomeGruppo(string(value));
  } catch {
    return invalidData();
  }
};

const parseGroupCertificate = (
  value: unknown,
  allowArchivedEmpty = false,
): CertificatoMembroGruppo => {
  const item = record(value);
  if (
    allowArchivedEmpty &&
    item.creatoreNickname === '' &&
    item.creatorePublicKey === '' &&
    item.firma === ''
  ) {
    return {
      creatoreNickname: '',
      ...(typeof item.creatoreIdentityNickname === 'string' &&
      item.creatoreIdentityNickname.trim()
        ? { creatoreIdentityNickname: item.creatoreIdentityNickname }
        : {}),
      creatorePublicKey: '',
      epoca: positiveInteger(item.epoca),
      firma: '',
    };
  }
  return {
    creatoreNickname: nonEmptyString(item.creatoreNickname),
    ...(item.creatoreIdentityNickname !== undefined
      ? {
          creatoreIdentityNickname: nonEmptyString(
            item.creatoreIdentityNickname,
          ),
        }
      : {}),
    creatorePublicKey: parseBase64UrlLengths(item.creatorePublicKey, [33, 65]),
    epoca: positiveInteger(item.epoca),
    firma: parseBase64UrlLengths(item.firma, [64]),
  };
};

const parseGroupMember = (
  value: Record<string, unknown>,
  tacitusId: TacitusId,
): MembroGruppo => {
  if (parseTacitusId(string(value.tacitusId)) !== tacitusId) {
    return invalidData();
  }
  return {
    tacitusId,
    nickname: nonEmptyString(value.nickname),
    epoca: positiveInteger(value.epoca),
  };
};

const parseGroupPendingInvite = (
  value: Record<string, unknown>,
  tacitusId: TacitusId,
): InvitoGruppoInviato => {
  if (parseTacitusId(string(value.tacitusId)) !== tacitusId) {
    return invalidData();
  }
  return {
    tacitusId,
    nickname: nonEmptyString(value.nickname),
    epoca: positiveInteger(value.epoca),
    firma: parseBase64UrlLengths(value.firma, [64]),
  };
};

const parseGroupRevocation = (
  value: Record<string, unknown>,
  targetId: TacitusId,
): RevocaGruppo => {
  if (parseTacitusId(string(value.targetId)) !== targetId) {
    return invalidData();
  }
  return {
    targetId,
    epoca: positiveInteger(value.epoca),
    firma: parseBase64UrlLengths(value.firma, [64]),
  };
};

const parseGroupMentions = (value: unknown): TacitusId[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_GROUP_MENTIONS) {
    return invalidData();
  }
  const unique = new Set<TacitusId>();
  for (const item of value) {
    unique.add(parseTacitusId(string(item)));
  }
  return unique.size > 0 ? Array.from(unique) : undefined;
};

const parseGroupMute = (value: unknown): MuteGruppo | undefined => {
  if (value === undefined) return undefined;
  if (value === 'sempre') return 'sempre';
  const until = number(value);
  if (!Number.isInteger(until) || until <= 0) return invalidData();
  return until;
};

const parseGroupMessage = (value: unknown): MessaggioGruppo => {
  const item = record(value);
  const direzione = item.direzione;
  if (direzione !== 'ricevuto' && direzione !== 'inviato') {
    return invalidData();
  }
  const album = parseAlbumMeta(item.album);
  const file = parseFileMeta(item.file);
  const contattoCondiviso = parseSharedContactMeta(item.contattoCondiviso);
  const rispostaA = parseReplyReference(item.rispostaA);
  const reazioni = parseReactions(item.reazioni);
  const menzioni = parseGroupMentions(item.menzioni);
  return {
    ...(album ? { album } : {}),
    ...(file ? { file } : {}),
    ...(contattoCondiviso ? { contattoCondiviso } : {}),
    ...(rispostaA ? { rispostaA } : {}),
    ...(reazioni ? { reazioni } : {}),
    ...(menzioni ? { menzioni } : {}),
    id: string(item.id),
    mittenteId: parseTacitusId(string(item.mittenteId)),
    mittenteNickname: nonEmptyString(item.mittenteNickname),
    direzione,
    testo: string(item.testo),
    creatoIl: positiveInteger(item.creatoIl),
  };
};

const parseGroup = (
  value: Record<string, unknown>,
  groupId: GroupId,
): Gruppo => {
  if (parseGroupIdStrict(value.groupId) !== groupId) return invalidData();
  const stato = value.stato;
  if (stato !== 'attivo' && stato !== 'rimosso' && stato !== 'eliminato') {
    return invalidData();
  }
  if (!Array.isArray(value.messaggi)) return invalidData();
  const nonLetti = number(value.nonLetti);
  if (!Number.isInteger(nonLetti) || nonLetti < 0) return invalidData();
  const reazioniNonLette = parseUnreadReactions(value.reazioniNonLette);
  const silenziatoFinoA = parseGroupMute(value.silenziatoFinoA);
  const notificaMenzioniQuandoSilenziato =
    value.notificaMenzioniQuandoSilenziato === undefined
      ? undefined
      : typeof value.notificaMenzioniQuandoSilenziato === 'boolean'
        ? value.notificaMenzioniQuandoSilenziato
        : invalidData();
  return {
    groupId,
    nome: parseGroupNameStrict(value.nome),
    creatoreId: parseTacitusId(string(value.creatoreId)),
    stato,
    epocaCorrente: positiveInteger(value.epocaCorrente),
    certificatoMembro: parseGroupCertificate(
      value.certificatoMembro,
      stato !== 'attivo',
    ),
    membri: entriesByTacitusId(value.membri, parseGroupMember),
    invitatiInAttesa: entriesByTacitusId(
      value.invitatiInAttesa ?? {},
      parseGroupPendingInvite,
    ),
    revoche: entriesByTacitusId(value.revoche ?? {}, parseGroupRevocation),
    messaggi: value.messaggi.map(parseGroupMessage),
    bozza: string(value.bozza),
    nonLetti,
    ...(reazioniNonLette ? { reazioniNonLette } : {}),
    ...(silenziatoFinoA !== undefined ? { silenziatoFinoA } : {}),
    ...(notificaMenzioniQuandoSilenziato !== undefined
      ? { notificaMenzioniQuandoSilenziato }
      : {}),
  };
};

const parsePersistedGroups = (
  value: unknown,
): Pick<GruppiState, 'perGruppo'> => {
  const groups = record(value);
  const perGruppo: Record<GroupId, Gruppo> = {};
  Object.entries(record(groups.perGruppo ?? {})).forEach(([key, item]) => {
    const groupId = parseGroupIdStrict(key);
    perGruppo[groupId] = parseGroup(record(item), groupId);
  });
  return { perGruppo };
};

const jsonObjectString = (value: unknown): string => {
  const raw = nonEmptyString(value);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return invalidData();
  }
  if (!isRecord(parsed)) return invalidData();
  return raw;
};

const DEVICE_ID_SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;

const parseSessionCompositeKey = (value: string): string => {
  if (!value.includes('::')) {
    return parseTacitusIdStrict(value);
  }
  const parts = value.split('::');
  if (parts.length !== 2) return invalidData();
  const peerId = parseTacitusIdStrict(parts[0]);
  const deviceId = parts[1];
  if (!DEVICE_ID_SEGMENT.test(deviceId)) return invalidData();
  return `${peerId}::${deviceId}`;
};

const parsePersistedSecureSessions = (
  value: unknown,
): Record<string, string> => {
  const result: Record<string, string> = {};
  Object.entries(record(value)).forEach(([key, item]) => {
    const compositeKey = parseSessionCompositeKey(key);
    result[compositeKey] = jsonObjectString(item);
  });
  return result;
};

const parsePersistedGroupSession = (
  value: Record<string, unknown>,
): PersistedGroupSession => {
  const pairwise: Record<string, string> = {};
  Object.entries(record(value.pairwise ?? {})).forEach(([key, item]) => {
    pairwise[parseSessionCompositeKey(key)] = jsonObjectString(item);
  });
  const distributedKeyIds: Record<string, string> = {};
  Object.entries(record(value.distributedKeyIds ?? {})).forEach(
    ([key, item]) => {
      distributedKeyIds[parseSessionCompositeKey(key)] = nonEmptyString(item);
    },
  );
  const receiverKeys: Record<string, Record<string, string>> = {};
  Object.entries(record(value.receiverKeys ?? {})).forEach(([key, item]) => {
    const senderKey = parseSessionCompositeKey(key);
    const keyMap: Record<string, string> = {};
    Object.entries(record(item)).forEach(([keyId, rawJson]) => {
      keyMap[nonEmptyString(keyId)] = jsonObjectString(rawJson);
    });
    receiverKeys[senderKey] = keyMap;
  });
  if (!Array.isArray(value.lastSyncedPeers)) return invalidData();
  const lastSyncedPeers = value.lastSyncedPeers.map(peer =>
    parseTacitusId(string(peer)),
  );
  return {
    pairwise,
    ...(value.senderKey !== undefined
      ? { senderKey: jsonObjectString(value.senderKey) }
      : {}),
    distributedKeyIds,
    receiverKeys,
    lastSyncedPeers,
  };
};

const parsePersistedGroupSessions = (
  value: unknown,
): Record<GroupId, PersistedGroupSession> => {
  const result: Record<GroupId, PersistedGroupSession> = {};
  Object.entries(record(value)).forEach(([key, item]) => {
    const groupId = parseGroupIdStrict(key);
    result[groupId] = parsePersistedGroupSession(record(item));
  });
  return result;
};

const parsePersistedSavedMessages = (
  value: unknown,
): Pick<MessaggiSalvati, 'bozza' | 'messaggi'> => {
  const item = record(value);
  if (!Array.isArray(item.messaggi)) return invalidData();
  return {
    bozza: string(item.bozza),
    messaggi: item.messaggi.map(parseMessage),
  };
};

const nonNegativeInteger = (value: unknown): number => {
  const parsed = number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return invalidData();
  return parsed;
};

const parseContactItem = (
  item: Record<string, unknown>,
  tacitusId: TacitusId,
): Contatto => {
  if (parseTacitusId(string(item.tacitusId)) !== tacitusId) {
    return invalidData();
  }
  const nickname = string(item.nickname);
  let nicknameLocale: string | undefined;
  if (item.nicknameLocale !== undefined) {
    try {
      nicknameLocale = parseNicknameLocale(string(item.nicknameLocale));
    } catch {
      return invalidData();
    }
  }
  return {
    tacitusId,
    nickname,
    ...(nicknameLocale && nicknameLocale !== nickname
      ? { nicknameLocale }
      : {}),
    ...(item.ricevutaRiconnessione !== undefined
      ? {
          ricevutaRiconnessione: parseReconnectReceipt(
            item.ricevutaRiconnessione,
          ),
        }
      : {}),
  };
};

const parseRelationItem = (
  item: Record<string, unknown>,
  tacitusId: TacitusId,
): Relazione => {
  if (parseTacitusId(string(item.tacitusId)) !== tacitusId) {
    return invalidData();
  }
  const stato = item.stato;
  if (stato !== 'attiva' && stato !== 'da-riattivare') {
    return invalidData();
  }
  if (
    item.offlineCapable !== undefined &&
    typeof item.offlineCapable !== 'boolean'
  ) {
    return invalidData();
  }
  return {
    tacitusId,
    stato,
    ...(item.offlineCapable ? { offlineCapable: true } : {}),
  };
};

const parseOutboxItem = (value: unknown): OutboxItem => {
  const item = record(value);
  const id = nonEmptyString(item.id);
  const creatoIl = positiveInteger(item.creatoIl);
  if (item.kind === 'contatto.messaggio') {
    const rispostaA = parseReplyReference(item.rispostaA);
    const contattoCondiviso = parseSharedContactMeta(item.contattoCondiviso);
    return {
      id,
      kind: 'contatto.messaggio',
      contattoId: parseTacitusIdStrict(item.contattoId),
      testo: string(item.testo),
      creatoIl,
      ...(rispostaA ? { rispostaA } : {}),
      ...(contattoCondiviso ? { contattoCondiviso } : {}),
    };
  }
  if (item.kind === 'contatto.reazione') {
    const emoji =
      item.emoji === null
        ? null
        : isValidReactionEmoji(string(item.emoji))
          ? string(item.emoji)
          : invalidData();
    return {
      id,
      kind: 'contatto.reazione',
      contattoId: parseTacitusIdStrict(item.contattoId),
      messageId: nonEmptyString(item.messageId),
      emoji,
      creatoIl,
    };
  }
  if (item.kind === 'gruppo.messaggio') {
    const rispostaA = parseReplyReference(item.rispostaA);
    const menzioni = parseGroupMentions(item.menzioni);
    const contattoCondiviso = parseSharedContactMeta(item.contattoCondiviso);
    return {
      id,
      kind: 'gruppo.messaggio',
      groupId: parseGroupIdStrict(item.groupId),
      testo: string(item.testo),
      creatoIl,
      ...(rispostaA ? { rispostaA } : {}),
      ...(menzioni ? { menzioni } : {}),
      ...(contattoCondiviso ? { contattoCondiviso } : {}),
    };
  }
  if (item.kind === 'gruppo.reazione') {
    const emoji =
      item.emoji === null
        ? null
        : isValidReactionEmoji(string(item.emoji))
          ? string(item.emoji)
          : invalidData();
    return {
      id,
      kind: 'gruppo.reazione',
      groupId: parseGroupIdStrict(item.groupId),
      messageId: nonEmptyString(item.messageId),
      emoji,
      creatoIl,
    };
  }
  return invalidData();
};

const parseOutbox = (value: unknown): OutboxItem[] => {
  if (!Array.isArray(value)) return invalidData();
  return value.map(parseOutboxItem);
};

const parseHlcTimestamp = (value: unknown): HlcTimestamp => {
  const item = record(value);
  return {
    wallMs: nonNegativeInteger(item.wallMs),
    counter: nonNegativeInteger(item.counter),
    deviceId: nonEmptyString(item.deviceId),
  };
};

const parseSyncOperation = (value: unknown): OperazioneSync => {
  const op = record(value);
  switch (op.kind) {
    case 'messaggio.contatto':
      return {
        kind: 'messaggio.contatto',
        contattoId: parseTacitusIdStrict(op.contattoId),
        messaggio: parseMessage(op.messaggio),
      };
    case 'messaggio.gruppo':
      return {
        kind: 'messaggio.gruppo',
        groupId: parseGroupIdStrict(op.groupId),
        messaggio: parseGroupMessage(op.messaggio),
      };
    case 'messaggio.salvato':
      return {
        kind: 'messaggio.salvato',
        messaggio: parseMessage(op.messaggio),
      };
    case 'reazione.imposta': {
      const scopeKind = op.scopeKind;
      if (
        scopeKind !== 'contatto' &&
        scopeKind !== 'gruppo' &&
        scopeKind !== 'salvati'
      ) {
        return invalidData();
      }
      const emoji =
        op.emoji === null
          ? null
          : isValidReactionEmoji(string(op.emoji))
            ? string(op.emoji)
            : invalidData();
      return {
        kind: 'reazione.imposta',
        scopeKind,
        scopeId: string(op.scopeId),
        targetMessageId: nonEmptyString(op.targetMessageId),
        autoreId: parseTacitusIdStrict(op.autoreId),
        emoji,
      };
    }
    case 'lettura.avanza': {
      const scopeKind = op.scopeKind;
      if (scopeKind !== 'contatto' && scopeKind !== 'gruppo') {
        return invalidData();
      }
      return {
        kind: 'lettura.avanza',
        scopeKind,
        scopeId: nonEmptyString(op.scopeId),
        lettoFinoA: nonNegativeInteger(op.lettoFinoA),
      };
    }
    case 'gruppo.mute': {
      const silenziatoFinoA = parseGroupMute(op.silenziatoFinoA);
      const notificaMenzioniQuandoSilenziato =
        op.notificaMenzioniQuandoSilenziato === undefined
          ? undefined
          : typeof op.notificaMenzioniQuandoSilenziato === 'boolean'
            ? op.notificaMenzioniQuandoSilenziato
            : invalidData();
      return {
        kind: 'gruppo.mute',
        groupId: parseGroupIdStrict(op.groupId),
        ...(silenziatoFinoA !== undefined ? { silenziatoFinoA } : {}),
        ...(notificaMenzioniQuandoSilenziato !== undefined
          ? { notificaMenzioniQuandoSilenziato }
          : {}),
      };
    }
    case 'relazione.imposta': {
      const contattoRec = record(op.contatto);
      const contattoId = parseTacitusIdStrict(contattoRec.tacitusId);
      const relazioneRec = record(op.relazione);
      return {
        kind: 'relazione.imposta',
        contatto: parseContactItem(contattoRec, contattoId),
        relazione: parseRelationItem(relazioneRec, contattoId),
      };
    }
    case 'contatto.rimuovi':
      return {
        kind: 'contatto.rimuovi',
        contattoId: parseTacitusIdStrict(op.contattoId),
      };
    case 'contatto.blocco':
      if (typeof op.bloccato !== 'boolean') return invalidData();
      return {
        kind: 'contatto.blocco',
        contattoId: parseTacitusIdStrict(op.contattoId),
        bloccato: op.bloccato,
      };
    case 'gruppo.stato': {
      const stato = op.stato;
      if (stato !== 'attivo' && stato !== 'rimosso' && stato !== 'eliminato') {
        return invalidData();
      }
      const silenziatoFinoA = parseGroupMute(op.silenziatoFinoA);
      const notificaMenzioniQuandoSilenziato =
        op.notificaMenzioniQuandoSilenziato === undefined
          ? undefined
          : typeof op.notificaMenzioniQuandoSilenziato === 'boolean'
            ? op.notificaMenzioniQuandoSilenziato
            : invalidData();
      return {
        kind: 'gruppo.stato',
        groupId: parseGroupIdStrict(op.groupId),
        nome: parseGroupNameStrict(op.nome),
        creatoreId: parseTacitusIdStrict(op.creatoreId),
        stato,
        epocaCorrente: positiveInteger(op.epocaCorrente),
        certificatoMembro: parseGroupCertificate(
          op.certificatoMembro,
          stato !== 'attivo',
        ),
        membri: entriesByTacitusId(op.membri, parseGroupMember),
        invitatiInAttesa: entriesByTacitusId(
          op.invitatiInAttesa ?? {},
          parseGroupPendingInvite,
        ),
        revoche: entriesByTacitusId(op.revoche ?? {}, parseGroupRevocation),
        ...(silenziatoFinoA !== undefined ? { silenziatoFinoA } : {}),
        ...(notificaMenzioniQuandoSilenziato !== undefined
          ? { notificaMenzioniQuandoSilenziato }
          : {}),
      };
    }
    case 'gruppo.rimosso': {
      const motivo = op.motivo;
      if (motivo !== 'rimosso' && motivo !== 'eliminato') return invalidData();
      return {
        kind: 'gruppo.rimosso',
        groupId: parseGroupIdStrict(op.groupId),
        motivo,
      };
    }
    case 'identita.nickname': {
      try {
        return {
          kind: 'identita.nickname',
          nickname: parseNickname(string(op.nickname)),
          aggiornatoIl: positiveInteger(op.aggiornatoIl),
        };
      } catch {
        return invalidData();
      }
    }
    case 'tombstone': {
      const scopeKind = op.scopeKind;
      if (
        scopeKind !== 'contatto' &&
        scopeKind !== 'gruppo' &&
        scopeKind !== 'salvati'
      ) {
        return invalidData();
      }
      return {
        kind: 'tombstone',
        scopeKind,
        entityId: nonEmptyString(op.entityId),
      };
    }
    default:
      return invalidData();
  }
};

const parsePersistedDeviceSyncState = (
  value: unknown,
): PersistedDeviceSyncState => {
  const item = record(value);
  const vettoreSync: VettoreStatoSync = {};
  Object.entries(record(item.vettoreSync ?? {})).forEach(([key, seq]) => {
    vettoreSync[nonEmptyString(key)] = nonNegativeInteger(seq);
  });
  const minSeqPerOrigine: VettoreStatoSync = {};
  if (item.minSeqPerOrigine !== undefined) {
    Object.entries(record(item.minSeqPerOrigine)).forEach(([key, seq]) => {
      minSeqPerOrigine[nonEmptyString(key)] = positiveInteger(seq);
    });
  }
  if (!Array.isArray(item.logSync)) return invalidData();
  const logSync: EventoLogSync[] = item.logSync
    .slice(-MAX_SYNC_LOG_ENTRIES)
    .map(rawEntry => {
      const entry = record(rawEntry);
      return {
        originDeviceId: nonEmptyString(entry.originDeviceId),
        seq: positiveInteger(entry.seq),
        hlc: parseHlcTimestamp(entry.hlc),
        op: parseSyncOperation(entry.op),
      };
    });
  return {
    vettoreSync,
    ...(Object.keys(minSeqPerOrigine).length > 0 ? { minSeqPerOrigine } : {}),
    logSync,
    ...(item.hlc !== undefined ? { hlc: parseHlcTimestamp(item.hlc) } : {}),
    ...(item.ultimoSyncIl !== undefined
      ? { ultimoSyncIl: positiveInteger(item.ultimoSyncIl) }
      : {}),
  };
};

export const parsePersistedState = (value: unknown): PersistedState => {
  const snapshot = record(value);
  const conversazioni = record(snapshot.conversazioni);
  const relazioni = record(snapshot.relazioni);
  const perContatto = entriesByTacitusId(
    conversazioni.perContatto,
    parseConversation,
  );
  const parsedContatti = entriesByTacitusId<Contatto>(
    relazioni.contatti,
    parseContactItem,
  );
  const parsedRelazioni = entriesByTacitusId<Relazione>(
    relazioni.relazioni,
    parseRelationItem,
  );
  // Auto-heal snapshots where a synced/migrated contact was persisted before its empty conversation or relation entry.
  for (const tacitusId of Object.keys(parsedContatti) as TacitusId[]) {
    if (!perContatto[tacitusId]) {
      perContatto[tacitusId] = {
        tacitusId,
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      };
    }
    if (!parsedRelazioni[tacitusId]) {
      parsedRelazioni[tacitusId] = {
        tacitusId,
        stato: 'da-riattivare',
      };
    }
  }
  return {
    ...(snapshot.album !== undefined
      ? { album: parseAlbumPreferences(snapshot.album) }
      : {}),
    conversazioni: {
      perContatto,
    },
    ...(snapshot.gruppi !== undefined
      ? { gruppi: parsePersistedGroups(snapshot.gruppi) }
      : {}),
    ...(snapshot.messaggiSalvati !== undefined
      ? {
          messaggiSalvati: parsePersistedSavedMessages(
            snapshot.messaggiSalvati,
          ),
        }
      : {}),
    ...(snapshot.outbox !== undefined
      ? { outbox: parseOutbox(snapshot.outbox) }
      : {}),
    relazioni: {
      blocchi: entriesByTacitusId<Blocco>(
        relazioni.blocchi ?? {},
        (item, tacitusId) => {
          if (parseTacitusId(string(item.tacitusId)) !== tacitusId) {
            return invalidData();
          }
          return { tacitusId };
        },
      ),
      intenti: entriesByTacitusId<IntentoDiContatto>(
        relazioni.intenti,
        (item, tacitusId) => {
          if (parseTacitusId(string(item.tacitusId)) !== tacitusId) {
            return invalidData();
          }
          return { tacitusId };
        },
      ),
      contatti: parsedContatti,
      relazioni: parsedRelazioni,
    },
    ...(snapshot.sessioniSicure !== undefined
      ? {
          sessioniSicure: parsePersistedSecureSessions(snapshot.sessioniSicure),
        }
      : {}),
    ...(snapshot.sessioniGruppo !== undefined
      ? { sessioniGruppo: parsePersistedGroupSessions(snapshot.sessioniGruppo) }
      : {}),
    ...(snapshot.syncDispositivi !== undefined
      ? {
          syncDispositivi: parsePersistedDeviceSyncState(
            snapshot.syncDispositivi,
          ),
        }
      : {}),
    ...(snapshot.nicknameUpdatedAt !== undefined
      ? { nicknameUpdatedAt: positiveInteger(snapshot.nicknameUpdatedAt) }
      : {}),
  };
};

const parseSealedIdentityKey = (
  value: unknown,
): { iv: Uint8Array; ciphertext: Uint8Array } => {
  const sealed = record(value);
  if (
    !(sealed.iv instanceof Uint8Array) ||
    !(sealed.ciphertext instanceof Uint8Array)
  ) {
    return invalidData();
  }
  return {
    iv: new Uint8Array(sealed.iv),
    ciphertext: new Uint8Array(sealed.ciphertext),
  };
};

const parseLocalIdentity = (value: unknown): LocalIdentity => {
  const identity = record(value);
  const provider = identity.provider;
  const optionalMetadata = {
    ...(identity.identityNickname !== undefined
      ? { identityNickname: nonEmptyString(identity.identityNickname) }
      : {}),
    ...(identity.deviceId !== undefined
      ? { deviceId: nonEmptyString(identity.deviceId) }
      : {}),
    ...(identity.label !== undefined ? { label: string(identity.label) } : {}),
    ...(identity.nicknameUpdatedAt !== undefined
      ? { nicknameUpdatedAt: positiveInteger(identity.nicknameUpdatedAt) }
      : {}),
  };
  const base = {
    nickname: string(identity.nickname),
    ...optionalMetadata,
    tacitusId: parseTacitusId(string(identity.tacitusId)),
    publicKey:
      identity.publicKey instanceof Uint8Array
        ? new Uint8Array(identity.publicKey)
        : invalidData(),
  };
  if (provider === 'native') return { ...base, provider };
  if (
    provider !== 'browser' ||
    typeof CryptoKey === 'undefined' ||
    !(identity.privateKey instanceof CryptoKey) ||
    !(identity.storageKey instanceof CryptoKey)
  ) {
    return invalidData();
  }
  return {
    ...base,
    provider,
    privateKey: identity.privateKey,
    storageKey: identity.storageKey,
    ...(identity.sealedIdentityKey !== undefined
      ? {
          sealedIdentityKey: parseSealedIdentityKey(identity.sealedIdentityKey),
        }
      : {}),
  };
};

const parseEncryptedSnapshot = (value: unknown): EncryptedSnapshot => {
  const snapshot = record(value);
  if (
    !(snapshot.nonce instanceof Uint8Array) ||
    !(snapshot.ciphertext instanceof Uint8Array)
  ) {
    return invalidData();
  }
  return {
    nonce: new Uint8Array(snapshot.nonce),
    ciphertext: new Uint8Array(snapshot.ciphertext),
  };
};

const openDatabase = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    if (clearing) {
      reject(new Error('Cancellazione dati in corso.'));
      return;
    }
    const request = indexedDB.open(DATABASE, VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(ASSET_STORE))
        request.result.createObjectStore(ASSET_STORE);
      if (!request.result.objectStoreNames.contains(IDENTITY_STORE)) {
        request.result.createObjectStore(IDENTITY_STORE);
        request.result.createObjectStore(SNAPSHOT_STORE);
      }
    };
    request.onsuccess = () => {
      if (clearing) {
        request.result.close();
        reject(new Error('Cancellazione dati in corso.'));
        return;
      }
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });

const request = <T>(operation: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });

const write = (
  database: IDBDatabase,
  store: string,
  value: unknown,
  key: IDBValidKey = 'current',
): Promise<void> =>
  new Promise((resolve, reject) => {
    const transaction = database.transaction(store, 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(
        transaction.error ??
          new DOMException('Salvataggio interrotto.', 'AbortError'),
      );
    if (store === ASSET_STORE) transaction.objectStore(store).add(value, key);
    else transaction.objectStore(store).put(value, key);
  });

const deleteDatabase = (name: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const deletion = indexedDB.deleteDatabase(name);
    deletion.onsuccess = () => resolve();
    deletion.onerror = () => reject(deletion.error);
    // A closing connection can still have an active transaction. Wait for deletion's completion.
  });

export const resetLegacyData = async (): Promise<void> => {
  if (localStorage.getItem(STORAGE_VERSION_KEY) === '3') return;
  if (isTauri()) await invoke('plugin:identity|delete');
  await deleteDatabase(LEGACY_DATABASE);
  localStorage.removeItem('tacitus.theme');
  localStorage.removeItem('tacitus.notifications');
  localStorage.removeItem('tacitus.notifications.denied');
  localStorage.setItem(STORAGE_VERSION_KEY, '3');
};

export const loadIdentity = async (): Promise<LocalIdentity | undefined> => {
  const database = await openDatabase();
  try {
    const value = await request(
      database
        .transaction(IDENTITY_STORE)
        .objectStore(IDENTITY_STORE)
        .get('current'),
    );
    if (!value) return undefined;
    return parseLocalIdentity(value);
  } finally {
    database.close();
  }
};

export const saveIdentity = async (identity: LocalIdentity): Promise<void> => {
  const database = await openDatabase();
  try {
    await write(database, IDENTITY_STORE, identity);
  } finally {
    database.close();
  }
};

export const loadAppLockRecord = async (): Promise<
  AppLockRecord | undefined
> => {
  const database = await openDatabase();
  try {
    const value = await request(
      database
        .transaction(IDENTITY_STORE)
        .objectStore(IDENTITY_STORE)
        .get('app-lock'),
    );
    if (!value) return undefined;
    return parseAppLockRecord(value);
  } finally {
    database.close();
  }
};

export const saveAppLockRecord = async (
  appLockRecord: AppLockRecord,
): Promise<void> => {
  const database = await openDatabase();
  try {
    await write(database, IDENTITY_STORE, appLockRecord, 'app-lock');
  } finally {
    database.close();
  }
};

export const deleteAppLockRecord = async (): Promise<void> => {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(IDENTITY_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(
          tx.error ??
            new Error('Rimozione configurazione blocco non riuscita.'),
        );
      tx.objectStore(IDENTITY_STORE).delete('app-lock');
    });
  } finally {
    database.close();
  }
};

export const loadState = async (
  identity: LocalIdentity,
): Promise<PersistedState | undefined> => {
  const database = await openDatabase();
  try {
    const encrypted = await request(
      database
        .transaction(SNAPSHOT_STORE)
        .objectStore(SNAPSHOT_STORE)
        .get('current'),
    );
    if (!encrypted) return undefined;
    return parsePersistedState(await openValue(identity, encrypted));
  } finally {
    database.close();
  }
};

const openValue = async (
  identity: LocalIdentity,
  encrypted: unknown,
): Promise<unknown> => {
  let inner: unknown = encrypted;
  if (isLockWrappedSnapshot(encrypted)) {
    const lockKey = getActiveLockKey();
    if (!lockKey) {
      throw new Error('App bloccata: inserisci il codice di sblocco.');
    }
    inner = await openWithLockKey(lockKey, encrypted);
  }
  if (identity.provider === 'native') {
    const stored = record(inner);
    const response = await invoke<{ value: string }>('plugin:identity|open', {
      payload: { value: string(stored.native) },
    });
    return JSON.parse(new TextDecoder().decode(fromBase64Url(response.value)));
  }
  return decryptSnapshot(identity.storageKey, parseEncryptedSnapshot(inner));
};

const sealValue = async (
  identity: LocalIdentity,
  state: unknown,
): Promise<StoredSnapshot> => {
  let encrypted: EncryptedSnapshot | { native: string };
  if (identity.provider === 'native') {
    const plaintext = new TextEncoder().encode(JSON.stringify(state));
    const response = await invoke<{ value: string }>('plugin:identity|seal', {
      payload: { value: toBase64Url(plaintext) },
    });
    encrypted = { native: response.value };
  } else {
    encrypted = await encryptSnapshot(identity.storageKey, state);
  }
  const lockKey = getActiveLockKey();
  if (lockKey) {
    return sealWithLockKey(lockKey, encrypted);
  }
  return encrypted;
};

export const saveState = async (
  identity: LocalIdentity,
  state: PersistedState,
): Promise<void> => {
  const encrypted = await sealValue(identity, state);
  const database = await openDatabase();
  try {
    await write(database, SNAPSHOT_STORE, encrypted);
  } finally {
    database.close();
  }
};

export const savePendingMigration = async (
  identity: LocalIdentity,
  bundle: BundleMigrazione,
): Promise<void> => {
  const encrypted = await sealValue(identity, bundle);
  const database = await openDatabase();
  try {
    await write(database, SNAPSHOT_STORE, encrypted, 'pending-migration');
  } finally {
    database.close();
  }
};

export const loadPendingMigration = async (
  identity: LocalIdentity,
): Promise<BundleMigrazione | undefined> => {
  const database = await openDatabase();
  try {
    const encrypted = await request(
      database
        .transaction(SNAPSHOT_STORE)
        .objectStore(SNAPSHOT_STORE)
        .get('pending-migration'),
    );
    if (!encrypted) return undefined;
    return parseBundleMigrazione(await openValue(identity, encrypted));
  } finally {
    database.close();
  }
};

export const deletePendingMigration = async (): Promise<void> => {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(SNAPSHOT_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(
          tx.error ??
            new Error('Rimozione pacchetto di migrazione non riuscita.'),
        );
      tx.objectStore(SNAPSHOT_STORE).delete('pending-migration');
    });
  } finally {
    database.close();
  }
};

export const enqueueStateSave = (
  identity: LocalIdentity,
  state: PersistedState,
): Promise<void> => {
  if (clearing)
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  pendingSave = pendingSave
    .catch(() => undefined)
    .then(() => saveState(identity, state));
  return pendingSave;
};

export const saveAlbum = (
  identity: LocalIdentity,
  scopeId: TacitusId | GroupId,
  id: string,
  images: Uint8Array[],
): Promise<void> => {
  if (clearing)
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  pendingSave = pendingSave
    .catch(() => undefined)
    .then(async () => {
      const normalizedScopeId = parseScopeIdStrict(scopeId);
      if (!validAlbumId(id) || !images.length || images.length > 10)
        return invalidData();
      images.forEach(validateWebP);
      const encrypted = await sealValue(identity, {
        scopeId: normalizedScopeId,
        id,
        images: images.map(toBase64Url),
      });
      const database = await openDatabase();
      try {
        await write(database, ASSET_STORE, encrypted, id);
      } finally {
        database.close();
      }
    });
  return pendingSave;
};

export const loadAlbum = async (
  identity: LocalIdentity,
  scopeId: TacitusId | GroupId,
  id: string,
): Promise<string[]> => {
  const normalizedScopeId = parseScopeIdStrict(scopeId);
  const database = await openDatabase();
  try {
    const encrypted = await request(
      database.transaction(ASSET_STORE).objectStore(ASSET_STORE).get(id),
    );
    if (!encrypted)
      throw new Error('Foto non disponibili su questo dispositivo.');
    const data = record(await openValue(identity, encrypted));
    const storedScope = data.scopeId ?? data.tacitusId;
    if (
      data.id !== id ||
      storedScope !== normalizedScopeId ||
      !Array.isArray(data.images) ||
      !data.images.length ||
      data.images.length > 10
    )
      return invalidData();
    return data.images.map(value => {
      const encoded = string(value);
      validateWebP(fromBase64Url(encoded));
      return (
        'data:image/webp;base64,' +
        encoded.replace(/-/g, '+').replace(/_/g, '/')
      );
    });
  } finally {
    database.close();
  }
};

export const saveFile = (
  identity: LocalIdentity,
  scopeId: TacitusId | GroupId,
  file: AllegatoFile,
  fileBytes: Uint8Array,
): Promise<void> => {
  if (clearing)
    return Promise.reject(new Error('Cancellazione dati in corso.'));
  pendingSave = pendingSave
    .catch(() => undefined)
    .then(async () => {
      const normalizedScopeId = parseScopeIdStrict(scopeId);
      if (
        !validAlbumId(file.id) ||
        !isValidFileName(file.name) ||
        !isValidFileMimeType(file.mimeType) ||
        fileBytes.length < 1 ||
        fileBytes.length > MAX_FILE_BYTES ||
        fileBytes.length !== file.size
      ) {
        return invalidData();
      }
      const encrypted = await sealValue(identity, {
        kind: 'file',
        scopeId: normalizedScopeId,
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        data: toBase64Url(fileBytes),
      });
      const database = await openDatabase();
      try {
        await write(database, ASSET_STORE, encrypted, file.id);
      } finally {
        database.close();
      }
    });
  return pendingSave;
};

export const loadFile = async (
  identity: LocalIdentity,
  scopeId: TacitusId | GroupId,
  id: string,
): Promise<{ name: string; mimeType: string; bytes: Uint8Array }> => {
  const normalizedScopeId = parseScopeIdStrict(scopeId);
  const database = await openDatabase();
  try {
    const encrypted = await request(
      database.transaction(ASSET_STORE).objectStore(ASSET_STORE).get(id),
    );
    if (!encrypted)
      throw new Error('File non disponibile su questo dispositivo.');
    const data = record(await openValue(identity, encrypted));
    const storedScope = data.scopeId ?? data.tacitusId;
    const name = string(data.name);
    const mimeType = string(data.mimeType);
    const encoded = string(data.data);
    if (
      data.kind !== 'file' ||
      data.id !== id ||
      storedScope !== normalizedScopeId ||
      !isValidFileName(name) ||
      !isValidFileMimeType(mimeType)
    ) {
      return invalidData();
    }
    const decoded = fromBase64Url(encoded);
    if (decoded.length < 1 || decoded.length > MAX_FILE_BYTES) {
      return invalidData();
    }
    return { name, mimeType, bytes: decoded };
  } finally {
    database.close();
  }
};

export const deleteContactAlbums = (
  scopeId: TacitusId | GroupId,
  id?: string,
): Promise<void> => {
  if (clearing) return Promise.resolve();
  pendingSave = pendingSave
    .catch(() => undefined)
    .then(async () => {
      const normalizedScopeId = parseScopeIdStrict(scopeId);
      const identity = await loadIdentity();
      if (!identity) return;
      const database = await openDatabase();
      try {
        // ponytail: sequential scan keeps scope IDs encrypted; add an encrypted index if deletion becomes slow.
        const keys = id
          ? [id]
          : await request(
              database
                .transaction(ASSET_STORE)
                .objectStore(ASSET_STORE)
                .getAllKeys(),
            );
        for (const key of keys) {
          const encrypted = await request(
            database.transaction(ASSET_STORE).objectStore(ASSET_STORE).get(key),
          );
          if (!encrypted) continue;
          const stored = record(await openValue(identity, encrypted));
          const storedScope = stored.scopeId ?? stored.tacitusId;
          if (storedScope !== normalizedScopeId) continue;
          await new Promise<void>((resolve, reject) => {
            const tx = database.transaction(ASSET_STORE, 'readwrite');
            tx.oncomplete = () => resolve();
            tx.onabort = () =>
              reject(tx.error ?? new Error('Cancellazione foto non riuscita.'));
            tx.objectStore(ASSET_STORE).delete(key);
          });
        }
      } finally {
        database.close();
      }
    });
  return pendingSave;
};

export const clearLocalData = async (): Promise<void> => {
  clearing = true;
  clearActiveLockKey();
  try {
    await pendingSave.catch(() => undefined);
    if (isTauri()) await invoke('plugin:identity|delete');
    await deleteDatabase(DATABASE);
    localStorage.removeItem(NOTIFICATION_SOUND_KEY);
    localStorage.removeItem(SIDEBAR_WIDTH_KEY);
    localStorage.removeItem(REACTION_FREQUENCY_KEY);
    localStorage.removeItem(CHAT_SCROLL_POSITIONS_KEY);
    clearChatScrollPositions();
    localStorage.clear();
  } catch (reason) {
    clearing = false;
    throw reason;
  }
};

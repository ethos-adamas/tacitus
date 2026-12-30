import { parseAggiornamentiAlbum } from '../../domain/album';
import {
  unisciMessaggiFissati,
  type Conversazione,
} from '../../domain/conversazioni';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
  MAX_CHAT_ARCHIVIATE,
  MAX_CHAT_FISSATE,
  parseChiaveChat,
  type ChiaveChat,
} from '../../domain/elencoChat';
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
  MAX_GROUP_ROLE_CHANGES,
  type RuoliGruppo,
} from '../../domain/ruoliGruppo';
import { parseNickname } from '../../domain/identitaLocale';
import { parseArchivioFotoProfilo } from '../identity/fotoProfiloCodec';
import { conDatiPersonali } from '../../domain/messaggiSalvati';
import { parseSondaggioSalvato } from '../../domain/sondaggi';
import {
  isValidPinTargetMessageId,
  isValidReactionEmoji,
  isValidReplyExcerpt,
  isValidReplyMessageId,
  MAX_PINNED_MESSAGES_PER_CHAT,
  parseAllegatoFile,
  parseMessaggioVocale,
  parseRegistrazioneVocale,
  type AllegatoFile,
  type ContattoCondiviso,
  type Messaggio,
  type MessaggioFissato,
  type MessaggioVocale,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import type {
  ConsensoFoto,
  OutboxItem,
  PersistedChatArchiviate,
  PersistedChatFissate,
  PersistedDeviceSyncState,
  PersistedGroupSession,
  PersistedGruppi,
  PersistedMessaggiSalvati,
  PersistedState,
  PreferenzeAlbum,
} from '../../domain/persistenza';
import type { PreferenzeChat, SceltaTema } from '../../domain/preferenze';
import {
  parseNicknameContestoGruppo,
  parseNicknameLocale,
  type Blocco,
  type Contatto,
  type IntentoDiContatto,
  type Relazione,
  type RicevutaRiconnessione,
} from '../../domain/relazioni';
import {
  MAX_SYNC_LOG_ENTRIES,
  type EventoLogSync,
  type HlcTimestamp,
  type OperazioneSync,
  type VettoreStatoSync,
} from '../../domain/sincronizzazioneDispositivi';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import { validAlbumId } from '../album/album';
import { base64UrlDecodedByteLength } from '../encoding/base64Url';
import type { LocalIdentity } from '../identity/localIdentityTypes';
import {
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SIGNATURE_BYTES,
  isHybridPublicKeyBytes,
} from '../protocol/protocolAdapter';
import { parseStrictPersistedCompositePeerKey } from '../secure-session/compositePeerKey';
import {
  getActiveLockKey,
  isLockWrappedSnapshot,
  openWithLockKey,
  sealWithLockKey,
  type LockWrappedSnapshot,
} from '../security/appLock';

const SNAPSHOT_AAD = new TextEncoder().encode('tacitus/local-snapshot/v3');

export type EncryptedSnapshot = {
  nonce: Uint8Array;
  ciphertext: Uint8Array;
};

export type StoredSnapshot = EncryptedSnapshot | LockWrappedSnapshot;

const bytes = (value: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(value);

export const invalidData = (): never => {
  throw new Error('Dati salvati non validi.');
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const record = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) {
    return invalidData();
  }
  return value;
};

export const string = (value: unknown): string =>
  typeof value === 'string' ? value : invalidData();

const number = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : invalidData();

const positiveInteger = (value: unknown): number => {
  const parsed = number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return invalidData();
  return parsed;
};

const nonNegativeInteger = (value: unknown): number => {
  const parsed = number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return invalidData();
  return parsed;
};

const nonEmptyString = (value: unknown): string => {
  const parsed = string(value);
  if (!parsed.trim()) return invalidData();
  return parsed;
};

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

export const parseScopeIdStrict = (value: TacitusId | GroupId): string =>
  parseTacitusIdStrict(value);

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

export const parseEncryptedSnapshot = (value: unknown): EncryptedSnapshot => {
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

export type OpenValueOptions = Readonly<{
  lockKey?: CryptoKey;
}>;

export const openValue = async (
  identity: LocalIdentity,
  encrypted: unknown,
  options?: OpenValueOptions,
): Promise<unknown> => {
  let inner: unknown = encrypted;
  if (isLockWrappedSnapshot(encrypted)) {
    const lockKey =
      options !== undefined && 'lockKey' in options
        ? options.lockKey
        : getActiveLockKey();
    if (!lockKey) {
      throw new Error('App bloccata: inserisci il codice di sblocco.');
    }
    inner = await openWithLockKey(lockKey, encrypted);
  }
  return decryptSnapshot(identity.storageKey, parseEncryptedSnapshot(inner));
};

export type SealValueOptions = Readonly<{
  lockKey?: CryptoKey;
  expectedLockEnabled?: boolean;
}>;

export const sealValue = async (
  identity: LocalIdentity,
  state: unknown,
  options?: SealValueOptions,
): Promise<StoredSnapshot> => {
  const lockKey =
    options !== undefined && 'lockKey' in options
      ? options.lockKey
      : getActiveLockKey();
  if (options?.expectedLockEnabled && !lockKey) {
    throw new Error('App bloccata: inserisci il codice di sblocco.');
  }
  const encrypted = await encryptSnapshot(identity.storageKey, state);
  if (lockKey) {
    return sealWithLockKey(lockKey, encrypted);
  }
  return encrypted;
};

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

const unreadReactionCount = (value: unknown, total: number) => {
  if (value === undefined) return {};
  const count = number(value);
  if (!Number.isInteger(count) || count < 0 || count > total)
    return invalidData();
  return { reazioniNelContatore: count };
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

const parsePinnedMessages = (
  value: unknown,
): MessaggioFissato[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_PINNED_MESSAGES_PER_CHAT) {
    return invalidData();
  }
  if (value.length === 0) return undefined;
  const items: MessaggioFissato[] = [];
  for (const rawEntry of value) {
    const entry = record(rawEntry);
    const messageId = string(entry.messageId);
    if (!isValidPinTargetMessageId(messageId)) return invalidData();
    items.push({
      messageId,
      fissatoIl: nonNegativeInteger(entry.fissatoIl),
      fissatoDa: parseTacitusIdStrict(entry.fissatoDa),
    });
  }
  return unisciMessaggiFissati([], items);
};

const parseVoiceMeta = (value: unknown): MessaggioVocale | undefined => {
  if (value === undefined) return undefined;
  const parsed = parseMessaggioVocale(value);
  if (!parsed) return invalidData();
  return parsed;
};

const parseFileMeta = (value: unknown): AllegatoFile | undefined => {
  if (value === undefined) return undefined;
  const file = parseAllegatoFile(value);
  return file && validAlbumId(file.id) ? file : invalidData();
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
  const vocale = parseVoiceMeta(item.vocale);
  const rispostaA = parseReplyReference(item.rispostaA);
  const reazioni = parseReactions(item.reazioni);
  return {
    ...(item.modificatoIl !== undefined
      ? { modificatoIl: positiveInteger(item.modificatoIl) }
      : {}),
    ...(album ? { album } : {}),
    ...(file ? { file } : {}),
    ...(contattoCondiviso ? { contattoCondiviso } : {}),
    ...(vocale ? { vocale } : {}),
    ...(vocale && direzione === 'ricevuto' && item.vocaleAscoltato === true
      ? { vocaleAscoltato: true as const }
      : {}),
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
  const messaggiFissati = parsePinnedMessages(value.messaggiFissati);
  return {
    tacitusId,
    bozza: string(value.bozza),
    messaggi: value.messaggi.map(parseMessage),
    nonLetti,
    ...unreadReactionCount(value.reazioniNelContatore, nonLetti),
    ...(reazioniNonLette ? { reazioniNonLette } : {}),
    ...(messaggiFissati ? { messaggiFissati } : {}),
  };
};

const parseAlbumPreferences = (value: unknown): PreferenzeAlbum => {
  const item = record(value);
  if (typeof item.abilitate !== 'boolean') return invalidData();
  const contatti: Record<TacitusId, ConsensoFoto> = {};
  Object.entries(record(item.contatti)).forEach(([key, consent]) => {
    if (consent !== 'ask' && consent !== 'allow' && consent !== 'block') {
      return invalidData();
    }
    contatti[parseTacitusId(key)] = consent;
  });
  const aggiornamenti = parseAggiornamentiAlbum(item.aggiornamenti);
  if (item.aggiornamenti !== undefined && !aggiornamenti) return invalidData();
  return {
    abilitate: item.abilitate,
    contatti,
    ...(aggiornamenti && { aggiornamenti }),
  };
};

const parsePersistedChatFissate = (value: unknown): PersistedChatFissate => {
  const item = record(value);
  if (!Array.isArray(item.ordine) || item.ordine.length > MAX_CHAT_FISSATE) {
    return invalidData();
  }
  const unique = new Set<ChiaveChat>();
  for (const entry of item.ordine) {
    const parsed = parseChiaveChat(string(entry));
    if (!parsed) return invalidData();
    unique.add(
      parsed.tipo === 'contatto'
        ? chiaveChatContatto(parsed.id)
        : chiaveChatGruppo(parsed.id),
    );
  }
  return {
    ordine: [...unique],
    ...(item.aggiornatoIl !== undefined
      ? { aggiornatoIl: positiveInteger(item.aggiornatoIl) }
      : {}),
  };
};

const parsePersistedChatArchiviate = (
  value: unknown,
): PersistedChatArchiviate => {
  const item = record(value);
  if (!Array.isArray(item.chiavi) || item.chiavi.length > MAX_CHAT_ARCHIVIATE) {
    return invalidData();
  }
  const unique = new Set<ChiaveChat>();
  for (const entry of item.chiavi) {
    const parsed = parseChiaveChat(string(entry));
    if (!parsed) return invalidData();
    unique.add(
      parsed.tipo === 'contatto'
        ? chiaveChatContatto(parsed.id)
        : chiaveChatGruppo(parsed.id),
    );
  }
  const rimuoviAllArrivoMessaggio =
    item.rimuoviAllArrivoMessaggio === undefined
      ? true
      : typeof item.rimuoviAllArrivoMessaggio === 'boolean'
        ? item.rimuoviAllArrivoMessaggio
        : invalidData();
  return {
    chiavi: [...unique],
    rimuoviAllArrivoMessaggio,
    ...(item.aggiornatoIl !== undefined
      ? { aggiornatoIl: positiveInteger(item.aggiornatoIl) }
      : {}),
  };
};

const parseBase64UrlLengths = (
  value: unknown,
  expectedLengths: readonly number[],
): string => {
  const encoded = string(value);
  const maxEncodedLength = Math.ceil((Math.max(...expectedLengths) * 4) / 3);
  if (encoded.length < 1 || encoded.length > maxEncodedLength) {
    return invalidData();
  }
  const decodedLength = base64UrlDecodedByteLength(encoded);
  if (decodedLength === undefined || !expectedLengths.includes(decodedLength)) {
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
    publicKey: parseBase64UrlLengths(item.publicKey, [HYBRID_PUBLIC_KEY_BYTES]),
    signature: parseBase64UrlLengths(item.signature, [HYBRID_SIGNATURE_BYTES]),
  };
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
    ...(item.fondatoreId !== undefined
      ? { fondatoreId: parseTacitusIdStrict(item.fondatoreId) }
      : {}),
    creatoreNickname: nonEmptyString(item.creatoreNickname),
    ...(item.creatoreIdentityNickname !== undefined
      ? {
          creatoreIdentityNickname: nonEmptyString(
            item.creatoreIdentityNickname,
          ),
        }
      : {}),
    creatorePublicKey: parseBase64UrlLengths(item.creatorePublicKey, [
      HYBRID_PUBLIC_KEY_BYTES,
    ]),
    epoca: positiveInteger(item.epoca),
    firma: parseBase64UrlLengths(item.firma, [HYBRID_SIGNATURE_BYTES]),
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
    firma: parseBase64UrlLengths(value.firma, [HYBRID_SIGNATURE_BYTES]),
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
    ...(value.firmatarioId !== undefined
      ? { firmatarioId: parseTacitusIdStrict(value.firmatarioId) }
      : {}),
    targetId,
    epoca: positiveInteger(value.epoca),
    firma: parseBase64UrlLengths(value.firma, [HYBRID_SIGNATURE_BYTES]),
  };
};

const parseGroupRoles = (raw: unknown): RuoliGruppo => {
  const value = record(raw);
  const revisione = positiveInteger(value.revisione);
  const proprietarioId = parseTacitusIdStrict(value.proprietarioId);
  const documenti = entriesByTacitusId(value.documenti, (doc, id) => {
    if (parseTacitusIdStrict(doc.id) !== id) return invalidData();
    return {
      id,
      nickname: nonEmptyString(doc.nickname),
      publicKey: parseBase64UrlLengths(doc.publicKey, [
        HYBRID_PUBLIC_KEY_BYTES,
      ]),
    };
  });
  if (
    revisione > MAX_GROUP_ROLE_CHANGES ||
    !documenti[proprietarioId] ||
    Object.keys(documenti).length > revisione + 1
  )
    return invalidData();
  const epoche = (entries: unknown) => {
    const result: Record<TacitusId, number> = {};
    for (const [key, epoch] of Object.entries(record(entries))) {
      const id = parseTacitusIdStrict(key);
      if (!documenti[id]) return invalidData();
      result[id] = positiveInteger(epoch);
    }
    return result;
  };
  return {
    revisione,
    proprietarioId,
    documenti,
    amministratori: epoche(value.amministratori),
    ultimeEpoche: epoche(value.ultimeEpoche),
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

const parseSavedMessage = (value: unknown): Messaggio => {
  const message = parseMessage(value);
  const item = record(value);
  return conDatiPersonali(message, item) ?? invalidData();
};

const parseGroupMessage = (value: unknown): MessaggioGruppo => {
  const item = record(value);
  const message = parseMessage(value);
  if (item.sondaggio !== undefined) {
    const poll = parseSondaggioSalvato(message.testo, item.sondaggio);
    if (
      !poll ||
      message.album ||
      message.file ||
      message.vocale ||
      message.contattoCondiviso ||
      message.modificatoIl
    )
      return invalidData();
    message.sondaggio = poll;
  }
  const menzioni = parseGroupMentions(item.menzioni);
  return {
    ...message,
    ...(menzioni ? { menzioni } : {}),
    mittenteId: parseTacitusId(string(item.mittenteId)),
    mittenteNickname: nonEmptyString(item.mittenteNickname),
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
  const messaggiFissati = parsePinnedMessages(value.messaggiFissati);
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
    ...(value.ruoli !== undefined
      ? { ruoli: parseGroupRoles(value.ruoli) }
      : {}),
    membri: entriesByTacitusId(value.membri, parseGroupMember),
    invitatiInAttesa: entriesByTacitusId(
      value.invitatiInAttesa ?? {},
      parseGroupPendingInvite,
    ),
    revoche: entriesByTacitusId(value.revoche ?? {}, parseGroupRevocation),
    messaggi: value.messaggi.map(parseGroupMessage),
    bozza: string(value.bozza),
    nonLetti,
    ...unreadReactionCount(value.reazioniNelContatore, nonLetti),
    ...(reazioniNonLette ? { reazioniNonLette } : {}),
    ...(messaggiFissati ? { messaggiFissati } : {}),
    ...(silenziatoFinoA !== undefined ? { silenziatoFinoA } : {}),
    ...(notificaMenzioniQuandoSilenziato !== undefined
      ? { notificaMenzioniQuandoSilenziato }
      : {}),
    ...(value.creatoIl !== undefined
      ? { creatoIl: positiveInteger(value.creatoIl) }
      : {}),
  };
};

const parsePersistedGroups = (value: unknown): PersistedGruppi => {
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

const parseSessionCompositeKey = (value: string): string => {
  try {
    return parseStrictPersistedCompositePeerKey(value);
  } catch {
    return invalidData();
  }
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
): PersistedMessaggiSalvati => {
  const item = record(value);
  if (!Array.isArray(item.messaggi)) return invalidData();
  const messaggiFissati = parsePinnedMessages(item.messaggiFissati);
  return {
    bozza: string(item.bozza),
    messaggi: item.messaggi.map(parseSavedMessage),
    ...(messaggiFissati ? { messaggiFissati } : {}),
  };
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
    ...(item.aggiuntoIl !== undefined
      ? { aggiuntoIl: positiveInteger(item.aggiuntoIl) }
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

const parsePreviousPinned = (
  value: unknown,
): { fissatoIl: number; fissatoDa: TacitusId } | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const entry = record(value);
  return {
    fissatoIl: nonNegativeInteger(entry.fissatoIl),
    fissatoDa: parseTacitusIdStrict(entry.fissatoDa),
  };
};

const parseOutboxItem = (value: unknown): OutboxItem => {
  const item = record(value);
  const id = nonEmptyString(item.id);
  const creatoIl = positiveInteger(item.creatoIl);
  if (
    item.kind === 'contatto.modifica' ||
    item.kind === 'gruppo.modifica' ||
    item.kind === 'gruppo.sondaggio' ||
    item.kind === 'gruppo.voto'
  ) {
    const messageId = string(item.messageId);
    if (!isValidPinTargetMessageId(messageId)) return invalidData();
    return item.kind === 'contatto.modifica'
      ? {
          id,
          kind: item.kind,
          contattoId: parseTacitusIdStrict(item.contattoId),
          messageId,
          creatoIl,
        }
      : {
          id,
          kind: item.kind,
          groupId: parseGroupIdStrict(item.groupId),
          messageId,
          creatoIl,
        };
  }
  if (
    item.kind === 'contatto.registrazione' ||
    item.kind === 'gruppo.registrazione'
  ) {
    const recording = parseRegistrazioneVocale(item);
    if (!recording || !/^[A-Za-z0-9_-]{22}$/.test(id)) return invalidData();
    return item.kind === 'contatto.registrazione'
      ? {
          id,
          creatoIl,
          ...recording,
          kind: item.kind,
          contattoId: parseTacitusIdStrict(item.contattoId),
        }
      : {
          id,
          creatoIl,
          ...recording,
          kind: item.kind,
          groupId: parseGroupIdStrict(item.groupId),
        };
  }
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
  if (item.kind === 'contatto.pin') {
    const messageId = string(item.messageId);
    if (
      !isValidPinTargetMessageId(messageId) ||
      typeof item.pinned !== 'boolean'
    ) {
      return invalidData();
    }
    const previousPinned = parsePreviousPinned(item.previousPinned);
    return {
      id,
      kind: 'contatto.pin',
      contattoId: parseTacitusIdStrict(item.contattoId),
      messageId,
      pinned: item.pinned,
      pinnedAt: nonNegativeInteger(item.pinnedAt),
      creatoIl,
      ...(previousPinned !== undefined ? { previousPinned } : {}),
    };
  }
  if (item.kind === 'contatto.vocale') {
    const vocale = parseVoiceMeta(item.vocale);
    if (!vocale) return invalidData();
    return {
      id,
      kind: 'contatto.vocale',
      contattoId: parseTacitusIdStrict(item.contattoId),
      vocale,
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
  if (item.kind === 'gruppo.pin') {
    const messageId = string(item.messageId);
    if (
      !isValidPinTargetMessageId(messageId) ||
      typeof item.pinned !== 'boolean'
    ) {
      return invalidData();
    }
    const previousPinned = parsePreviousPinned(item.previousPinned);
    return {
      id,
      kind: 'gruppo.pin',
      groupId: parseGroupIdStrict(item.groupId),
      messageId,
      pinned: item.pinned,
      pinnedAt: nonNegativeInteger(item.pinnedAt),
      creatoIl,
      ...(previousPinned !== undefined ? { previousPinned } : {}),
    };
  }
  if (item.kind === 'gruppo.vocale') {
    const vocale = parseVoiceMeta(item.vocale);
    if (!vocale) return invalidData();
    return {
      id,
      kind: 'gruppo.vocale',
      groupId: parseGroupIdStrict(item.groupId),
      vocale,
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
        messaggio: parseSavedMessage(op.messaggio),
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
    case 'messaggio.fissa': {
      const scopeKind = op.scopeKind;
      if (
        scopeKind !== 'contatto' &&
        scopeKind !== 'gruppo' &&
        scopeKind !== 'salvati'
      ) {
        return invalidData();
      }
      const targetMessageId = string(op.targetMessageId);
      if (
        !isValidPinTargetMessageId(targetMessageId) ||
        typeof op.fissato !== 'boolean'
      ) {
        return invalidData();
      }
      return {
        kind: 'messaggio.fissa',
        scopeKind,
        scopeId: string(op.scopeId),
        targetMessageId,
        fissato: op.fissato,
        fissatoIl: nonNegativeInteger(op.fissatoIl),
        fissatoDa: parseTacitusIdStrict(op.fissatoDa),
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
        ...(op.creatoIl !== undefined
          ? { creatoIl: positiveInteger(op.creatoIl) }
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
        ...(op.creatoIl !== undefined
          ? { creatoIl: positiveInteger(op.creatoIl) }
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
    case 'chat.fissate': {
      const parsed = parsePersistedChatFissate({
        ordine: op.ordine,
        aggiornatoIl: op.aggiornatoIl,
      });
      if (parsed.aggiornatoIl === undefined) return invalidData();
      return {
        kind: 'chat.fissate',
        ordine: parsed.ordine,
        aggiornatoIl: parsed.aggiornatoIl,
      };
    }
    case 'chat.archiviate': {
      const parsed = parsePersistedChatArchiviate({
        chiavi: op.chiavi,
        ...(op.rimuoviAllArrivoMessaggio !== undefined
          ? { rimuoviAllArrivoMessaggio: op.rimuoviAllArrivoMessaggio }
          : {}),
        aggiornatoIl: op.aggiornatoIl,
      });
      if (parsed.aggiornatoIl === undefined) return invalidData();
      return {
        kind: 'chat.archiviate',
        chiavi: parsed.chiavi,
        ...(op.rimuoviAllArrivoMessaggio !== undefined
          ? { rimuoviAllArrivoMessaggio: parsed.rimuoviAllArrivoMessaggio }
          : {}),
        aggiornatoIl: parsed.aggiornatoIl,
      };
    }
    case 'contatto.nickname_locale': {
      let nicknameLocale: string | null;
      if (op.nicknameLocale === null) {
        nicknameLocale = null;
      } else {
        try {
          nicknameLocale =
            parseNicknameLocale(string(op.nicknameLocale)) ?? null;
        } catch {
          return invalidData();
        }
      }
      return {
        kind: 'contatto.nickname_locale',
        contattoId: parseTacitusIdStrict(op.contattoId),
        nicknameLocale,
        ...(op.aggiornatoIl !== undefined
          ? { aggiornatoIl: positiveInteger(op.aggiornatoIl) }
          : {}),
      };
    }
    case 'preferenze.aggiorna': {
      let tema: SceltaTema | undefined;
      if (op.tema !== undefined) {
        if (
          op.tema !== 'light' &&
          op.tema !== 'dark' &&
          op.tema !== 'retro' &&
          op.tema !== 'evangelion' &&
          op.tema !== 'system'
        ) {
          return invalidData();
        }
        tema = op.tema;
      }
      let albumAbilitate: boolean | undefined;
      if (op.albumAbilitate !== undefined) {
        if (typeof op.albumAbilitate !== 'boolean') return invalidData();
        albumAbilitate = op.albumAbilitate;
      }
      let consensoFotoContatti: Record<TacitusId, ConsensoFoto> | undefined;
      if (op.consensoFotoContatti !== undefined) {
        consensoFotoContatti = {};
        Object.entries(record(op.consensoFotoContatti)).forEach(
          ([key, consent]) => {
            if (
              consent !== 'ask' &&
              consent !== 'allow' &&
              consent !== 'block'
            ) {
              return invalidData();
            }
            consensoFotoContatti![parseTacitusIdStrict(key)] = consent;
          },
        );
      }
      let suonoNotifiche: boolean | undefined;
      if (op.suonoNotifiche !== undefined) {
        if (typeof op.suonoNotifiche !== 'boolean') return invalidData();
        suonoNotifiche = op.suonoNotifiche;
      }
      let rimuoviArchivioSuMessaggio: boolean | undefined;
      if (op.rimuoviArchivioSuMessaggio !== undefined) {
        if (typeof op.rimuoviArchivioSuMessaggio !== 'boolean') {
          return invalidData();
        }
        rimuoviArchivioSuMessaggio = op.rimuoviArchivioSuMessaggio;
      }
      return {
        kind: 'preferenze.aggiorna',
        ...(tema !== undefined ? { tema } : {}),
        ...(albumAbilitate !== undefined ? { albumAbilitate } : {}),
        ...(consensoFotoContatti !== undefined ? { consensoFotoContatti } : {}),
        ...(suonoNotifiche !== undefined ? { suonoNotifiche } : {}),
        ...(rimuoviArchivioSuMessaggio !== undefined
          ? { rimuoviArchivioSuMessaggio }
          : {}),
        aggiornatoIl: positiveInteger(op.aggiornatoIl),
      };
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

const parsePreferenzeChat = (raw: unknown): PreferenzeChat => {
  const item = record(raw);
  if (
    typeof item.ultraPrivacy !== 'boolean' ||
    (item.ricercaGifOnline !== undefined &&
      typeof item.ricercaGifOnline !== 'boolean') ||
    typeof item.anteprimaUltimoMessaggio !== 'boolean'
  )
    return invalidData();
  const silenziaContatti: PreferenzeChat['silenziaContatti'] = {};
  for (const [id, value] of Object.entries(record(item.silenziaContatti))) {
    silenziaContatti[parseTacitusIdStrict(id)] =
      value === 'sempre' ? value : positiveInteger(value);
  }
  return {
    ultraPrivacy: item.ultraPrivacy,
    anteprimaUltimoMessaggio: item.anteprimaUltimoMessaggio,
    ...(item.ricercaGifOnline !== undefined
      ? { ricercaGifOnline: item.ricercaGifOnline }
      : {}),
    silenziaContatti,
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
  const fotoProfilo = parseArchivioFotoProfilo(snapshot.fotoProfilo);
  return {
    ...(fotoProfilo ? { fotoProfilo } : {}),
    ...(snapshot.album !== undefined
      ? { album: parseAlbumPreferences(snapshot.album) }
      : {}),
    ...(snapshot.preferenzeChat !== undefined
      ? { preferenzeChat: parsePreferenzeChat(snapshot.preferenzeChat) }
      : {}),
    ...(snapshot.chatArchiviate !== undefined
      ? {
          chatArchiviate: parsePersistedChatArchiviate(snapshot.chatArchiviate),
        }
      : {}),
    ...(snapshot.chatFissate !== undefined
      ? { chatFissate: parsePersistedChatFissate(snapshot.chatFissate) }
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
          if (item.nicknameContestoGruppo === undefined) {
            return { tacitusId };
          }
          try {
            const nicknameContestoGruppo = parseNicknameContestoGruppo(
              string(item.nicknameContestoGruppo),
            );
            return { tacitusId, nicknameContestoGruppo };
          } catch {
            return invalidData();
          }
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

export const parseLocalIdentity = (value: unknown): LocalIdentity => {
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
      identity.publicKey instanceof Uint8Array &&
      isHybridPublicKeyBytes(identity.publicKey)
        ? new Uint8Array(identity.publicKey)
        : invalidData(),
  };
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

import { unisciMessaggiFissati } from '../../../domain/conversazioni';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
  MAX_CHAT_FISSATE,
  parseChiaveChat,
  type ChiaveChat,
} from '../../../domain/elencoChat';
import {
  parseGroupId,
  parseMessaggioGruppo,
  parseMuteGruppo,
  parseNomeGruppo,
  type CertificatoMembroGruppo,
  type GroupId,
  type InvitoGruppoInviato,
  type MembroGruppo,
  type MessaggioGruppo,
  type MuteGruppo,
  type RevocaGruppo,
  type StatoGruppo,
} from '../../../domain/gruppi';
import {
  normalizzaNickname,
  validaNickname,
} from '../../../domain/identitaLocale';
import type { ContattoMigrazione } from '../../../domain/mergeIdentita';
import {
  isValidPinTargetMessageId,
  isValidReactionEmoji,
  MAX_PINNED_MESSAGES_PER_CHAT,
  parseMessaggio,
  type Messaggio,
  type MessaggioFissato,
} from '../../../domain/messaggi';
import {
  parseNicknameLocale,
  type Contatto,
  type Relazione,
  type RicevutaRiconnessione,
} from '../../../domain/relazioni';
import type {
  EventoLogSync,
  HlcTimestamp,
  OperazioneSync,
  VettoreStatoSync,
} from '../../../domain/sincronizzazioneDispositivi';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import { fromBase64Url } from '../../../infrastructure/encoding/base64Url';

export type SnapshotContactEntry = ContattoMigrazione & {
  ricevutaRiconnessione?: Contatto['ricevutaRiconnessione'];
  offlineCapable?: boolean;
};

export type DeviceSyncEnvelope =
  | { kind: 'sync.vector'; vector: VettoreStatoSync }
  | { kind: 'sync.delta'; entries: EventoLogSync[] }
  | { kind: 'sync.snapshot_request' }
  | {
      kind: 'sync.snapshot_identity';
      nickname: string;
      nicknameUpdatedAt: number;
    }
  | {
      kind: 'sync.snapshot_pinned';
      ordine: ChiaveChat[];
      aggiornatoIl: number;
    }
  | { kind: 'sync.snapshot_contacts'; contatti: SnapshotContactEntry[] }
  | {
      kind: 'sync.snapshot_conv';
      tacitusId: TacitusId;
      messaggi: Messaggio[];
      messaggiFissati?: MessaggioFissato[];
    }
  | {
      kind: 'sync.snapshot_group';
      groupId: GroupId;
      nome: string;
      creatoreId: TacitusId;
      stato?: StatoGruppo;
      epocaCorrente?: number;
      certificatoMembro?: CertificatoMembroGruppo;
      membri?: Record<TacitusId, MembroGruppo>;
      invitatiInAttesa?: Record<TacitusId, InvitoGruppoInviato>;
      revoche?: Record<TacitusId, RevocaGruppo>;
      messaggi: MessaggioGruppo[];
      messaggiFissati?: MessaggioFissato[];
      silenziatoFinoA?: MuteGruppo | null;
      notificaMenzioniQuandoSilenziato?: boolean;
    }
  | {
      kind: 'sync.snapshot_saved';
      messaggi: Messaggio[];
      messaggiFissati?: MessaggioFissato[];
    }
  | { kind: 'sync.migration_contacts'; contatti: ContattoMigrazione[] }
  | {
      kind: 'sync.migration_conv';
      tacitusId: TacitusId;
      messaggi: Messaggio[];
    }
  | {
      kind: 'sync.migration_group';
      groupId: GroupId;
      nome: string;
      creatoreId: TacitusId;
      messaggi: MessaggioGruppo[];
      messaggiFissati?: MessaggioFissato[];
      silenziatoFinoA?: MuteGruppo;
    }
  | { kind: 'sync.migration_saved'; messaggi: Messaggio[] }
  | {
      kind: 'sync.migration_done';
      sorgenteTacitusId: TacitusId;
      contatti: ContattoMigrazione[];
    }
  | { kind: 'sync.migration_ack' };

export const MAX_CHUNK_ITEMS = 25;
export const MAX_PLAINTEXT_BYTES = 24_000;
export const MAX_ENCRYPTED_BYTES = 48_000;

const utf8Encoder = new TextEncoder();
const BASE64URL_RE = /^[A-Za-z0-9_-]{1,128}$/;

export const utf8ByteLength = (value: string): number =>
  utf8Encoder.encode(value).length;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isNonNegativeSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isPositiveSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

const tryParseTacitusId = (value: unknown): TacitusId | undefined => {
  if (typeof value !== 'string') return undefined;
  try {
    return parseTacitusId(value);
  } catch {
    return undefined;
  }
};

const tryParseGroupId = (value: unknown): GroupId | undefined => {
  if (typeof value !== 'string') return undefined;
  try {
    return parseGroupId(value);
  } catch {
    return undefined;
  }
};

const tryParseGroupName = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  try {
    return parseNomeGruppo(value);
  } catch {
    return undefined;
  }
};

const parsePinnedChatList = (value: unknown): ChiaveChat[] | undefined => {
  if (!Array.isArray(value) || value.length > MAX_CHAT_FISSATE) {
    return undefined;
  }
  const unique = new Set<ChiaveChat>();
  for (const item of value) {
    if (typeof item !== 'string') return undefined;
    const parsed = parseChiaveChat(item);
    if (!parsed) return undefined;
    unique.add(
      parsed.tipo === 'contatto'
        ? chiaveChatContatto(parsed.id)
        : chiaveChatGruppo(parsed.id),
    );
  }
  return [...unique];
};

const isStatoGruppo = (value: unknown): value is StatoGruppo =>
  value === 'attivo' || value === 'rimosso' || value === 'eliminato';

export const isBase64UrlWithLength = (
  value: unknown,
  allowedLengths: readonly number[],
): value is string => {
  if (typeof value !== 'string' || !BASE64URL_RE.test(value)) return false;
  try {
    return allowedLengths.includes(fromBase64Url(value).length);
  } catch {
    return false;
  }
};

const parseReconnectReceipt = (
  value: unknown,
): RicevutaRiconnessione | undefined => {
  if (!isRecord(value)) return undefined;
  if (
    !isNonEmptyString(value.nickname) ||
    !isBase64UrlWithLength(value.publicKey, [33, 65]) ||
    !isBase64UrlWithLength(value.signature, [64])
  ) {
    return undefined;
  }
  return {
    nickname: value.nickname,
    publicKey: value.publicKey,
    signature: value.signature,
  };
};

const parseSyncVector = (value: unknown): VettoreStatoSync | undefined => {
  if (!isRecord(value)) return undefined;
  const vector: VettoreStatoSync = {};
  for (const [deviceId, seq] of Object.entries(value)) {
    if (!isNonEmptyString(deviceId) || !isNonNegativeSafeInt(seq)) {
      return undefined;
    }
    vector[deviceId] = seq;
  }
  return vector;
};

const parseHlcTimestamp = (value: unknown): HlcTimestamp | undefined => {
  if (!isRecord(value)) return undefined;
  if (
    !isNonNegativeSafeInt(value.wallMs) ||
    !isNonNegativeSafeInt(value.counter) ||
    !isNonEmptyString(value.deviceId)
  ) {
    return undefined;
  }
  return {
    wallMs: value.wallMs,
    counter: value.counter,
    deviceId: value.deviceId,
  };
};

const parseGroupCertificatePayload = (
  value: unknown,
  allowArchivedEmpty: boolean,
): CertificatoMembroGruppo | undefined => {
  if (!isRecord(value)) return undefined;
  if (!isPositiveSafeInt(value.epoca)) return undefined;
  if (
    allowArchivedEmpty &&
    value.creatoreNickname === '' &&
    value.creatorePublicKey === '' &&
    value.firma === ''
  ) {
    return {
      creatoreNickname: '',
      ...(isNonEmptyString(value.creatoreIdentityNickname)
        ? { creatoreIdentityNickname: value.creatoreIdentityNickname }
        : {}),
      creatorePublicKey: '',
      epoca: value.epoca,
      firma: '',
    };
  }
  if (
    !isNonEmptyString(value.creatoreNickname) ||
    !isBase64UrlWithLength(value.creatorePublicKey, [33, 65]) ||
    !isBase64UrlWithLength(value.firma, [64])
  ) {
    return undefined;
  }
  if (
    value.creatoreIdentityNickname !== undefined &&
    !isNonEmptyString(value.creatoreIdentityNickname)
  ) {
    return undefined;
  }
  return {
    creatoreNickname: value.creatoreNickname,
    ...(value.creatoreIdentityNickname !== undefined
      ? { creatoreIdentityNickname: value.creatoreIdentityNickname }
      : {}),
    creatorePublicKey: value.creatorePublicKey,
    epoca: value.epoca,
    firma: value.firma,
  };
};

const parseGroupMembersMap = (
  value: unknown,
): Record<TacitusId, MembroGruppo> | undefined => {
  if (!isRecord(value)) return undefined;
  const result: Record<TacitusId, MembroGruppo> = {};
  for (const [rawKey, rawItem] of Object.entries(value)) {
    const keyId = tryParseTacitusId(rawKey);
    if (!keyId || !isRecord(rawItem)) return undefined;
    const itemId = tryParseTacitusId(rawItem.tacitusId);
    if (
      itemId !== keyId ||
      !isNonEmptyString(rawItem.nickname) ||
      !isPositiveSafeInt(rawItem.epoca)
    ) {
      return undefined;
    }
    result[keyId] = {
      tacitusId: keyId,
      nickname: rawItem.nickname,
      epoca: rawItem.epoca,
    };
  }
  return result;
};

const parseGroupInvitesMap = (
  value: unknown,
): Record<TacitusId, InvitoGruppoInviato> | undefined => {
  if (!isRecord(value)) return undefined;
  const result: Record<TacitusId, InvitoGruppoInviato> = {};
  for (const [rawKey, rawItem] of Object.entries(value)) {
    const keyId = tryParseTacitusId(rawKey);
    if (!keyId || !isRecord(rawItem)) return undefined;
    const itemId = tryParseTacitusId(rawItem.tacitusId);
    if (
      itemId !== keyId ||
      !isNonEmptyString(rawItem.nickname) ||
      !isPositiveSafeInt(rawItem.epoca) ||
      !isBase64UrlWithLength(rawItem.firma, [64])
    ) {
      return undefined;
    }
    result[keyId] = {
      tacitusId: keyId,
      nickname: rawItem.nickname,
      epoca: rawItem.epoca,
      firma: rawItem.firma,
    };
  }
  return result;
};

const parseGroupRevokesMap = (
  value: unknown,
): Record<TacitusId, RevocaGruppo> | undefined => {
  if (!isRecord(value)) return undefined;
  const result: Record<TacitusId, RevocaGruppo> = {};
  for (const [rawKey, rawItem] of Object.entries(value)) {
    const keyId = tryParseTacitusId(rawKey);
    if (!keyId || !isRecord(rawItem)) return undefined;
    const targetId = tryParseTacitusId(rawItem.targetId);
    if (
      targetId !== keyId ||
      !isPositiveSafeInt(rawItem.epoca) ||
      !isBase64UrlWithLength(rawItem.firma, [64])
    ) {
      return undefined;
    }
    result[keyId] = {
      targetId: keyId,
      epoca: rawItem.epoca,
      firma: rawItem.firma,
    };
  }
  return result;
};

const parseContactRecord = (value: unknown): Contatto | undefined => {
  if (!isRecord(value)) return undefined;
  const tacitusId = tryParseTacitusId(value.tacitusId);
  if (!tacitusId || !isNonEmptyString(value.nickname)) return undefined;
  let nicknameLocale: string | undefined;
  if (value.nicknameLocale !== undefined) {
    if (typeof value.nicknameLocale !== 'string') return undefined;
    try {
      nicknameLocale = parseNicknameLocale(value.nicknameLocale);
    } catch {
      return undefined;
    }
  }
  let ricevutaRiconnessione: RicevutaRiconnessione | undefined;
  if (value.ricevutaRiconnessione !== undefined) {
    ricevutaRiconnessione = parseReconnectReceipt(value.ricevutaRiconnessione);
    if (!ricevutaRiconnessione) return undefined;
  }
  return {
    tacitusId,
    nickname: value.nickname,
    ...(nicknameLocale && nicknameLocale !== value.nickname
      ? { nicknameLocale }
      : {}),
    ...(ricevutaRiconnessione ? { ricevutaRiconnessione } : {}),
  };
};

const parseRelationRecord = (
  value: unknown,
  expectedId: TacitusId,
): Relazione | undefined => {
  if (!isRecord(value)) return undefined;
  const tacitusId = tryParseTacitusId(value.tacitusId);
  if (tacitusId !== expectedId) return undefined;
  if (value.stato !== 'attiva' && value.stato !== 'da-riattivare') {
    return undefined;
  }
  if (
    value.offlineCapable !== undefined &&
    typeof value.offlineCapable !== 'boolean'
  ) {
    return undefined;
  }
  return {
    tacitusId,
    stato: value.stato,
    ...(value.offlineCapable ? { offlineCapable: true } : {}),
  };
};

const parseSyncOperation = (value: unknown): OperazioneSync | undefined => {
  if (!isRecord(value) || typeof value.kind !== 'string') return undefined;
  switch (value.kind) {
    case 'messaggio.contatto': {
      const contattoId = tryParseTacitusId(value.contattoId);
      const messaggio = parseMessaggio(value.messaggio);
      if (!contattoId || !messaggio) return undefined;
      return { kind: 'messaggio.contatto', contattoId, messaggio };
    }
    case 'messaggio.gruppo': {
      const groupId = tryParseGroupId(value.groupId);
      const messaggio = parseMessaggioGruppo(value.messaggio);
      if (!groupId || !messaggio) return undefined;
      return { kind: 'messaggio.gruppo', groupId, messaggio };
    }
    case 'messaggio.salvato': {
      const messaggio = parseMessaggio(value.messaggio);
      if (!messaggio) return undefined;
      return { kind: 'messaggio.salvato', messaggio };
    }
    case 'reazione.imposta': {
      const { scopeKind, targetMessageId, emoji } = value;
      if (
        scopeKind !== 'contatto' &&
        scopeKind !== 'gruppo' &&
        scopeKind !== 'salvati'
      ) {
        return undefined;
      }
      const autoreId = tryParseTacitusId(value.autoreId);
      if (!autoreId || !isNonEmptyString(targetMessageId)) return undefined;
      if (
        emoji !== null &&
        (typeof emoji !== 'string' || !isValidReactionEmoji(emoji))
      ) {
        return undefined;
      }
      let scopeId: string | undefined;
      if (scopeKind === 'contatto') {
        scopeId = tryParseTacitusId(value.scopeId);
      } else if (scopeKind === 'gruppo') {
        scopeId = tryParseGroupId(value.scopeId);
      } else if (typeof value.scopeId === 'string') {
        scopeId = value.scopeId;
      }
      if (scopeId === undefined) return undefined;
      return {
        kind: 'reazione.imposta',
        scopeKind,
        scopeId,
        targetMessageId,
        autoreId,
        emoji,
      };
    }
    case 'messaggio.fissa': {
      const { fissato, fissatoIl, scopeKind, targetMessageId } = value;
      if (
        scopeKind !== 'contatto' &&
        scopeKind !== 'gruppo' &&
        scopeKind !== 'salvati'
      ) {
        return undefined;
      }
      const fissatoDa = tryParseTacitusId(value.fissatoDa);
      if (
        !fissatoDa ||
        typeof targetMessageId !== 'string' ||
        !isValidPinTargetMessageId(targetMessageId) ||
        typeof fissato !== 'boolean' ||
        !isNonNegativeSafeInt(fissatoIl)
      ) {
        return undefined;
      }
      let scopeId: string | undefined;
      if (scopeKind === 'contatto') {
        scopeId = tryParseTacitusId(value.scopeId);
      } else if (scopeKind === 'gruppo') {
        scopeId = tryParseGroupId(value.scopeId);
      } else if (typeof value.scopeId === 'string') {
        scopeId = value.scopeId;
      }
      if (scopeId === undefined) return undefined;
      return {
        kind: 'messaggio.fissa',
        scopeKind,
        scopeId,
        targetMessageId,
        fissato,
        fissatoIl,
        fissatoDa,
      };
    }
    case 'lettura.avanza': {
      const { scopeKind, lettoFinoA } = value;
      if (scopeKind !== 'contatto' && scopeKind !== 'gruppo') return undefined;
      if (!isNonNegativeSafeInt(lettoFinoA)) return undefined;
      const scopeId =
        scopeKind === 'contatto'
          ? tryParseTacitusId(value.scopeId)
          : tryParseGroupId(value.scopeId);
      if (!scopeId) return undefined;
      return { kind: 'lettura.avanza', scopeKind, scopeId, lettoFinoA };
    }
    case 'gruppo.mute': {
      const groupId = tryParseGroupId(value.groupId);
      if (!groupId) return undefined;
      let silenziatoFinoA: MuteGruppo | undefined;
      if (value.silenziatoFinoA !== undefined) {
        silenziatoFinoA = parseMuteGruppo(value.silenziatoFinoA);
        if (silenziatoFinoA === undefined) return undefined;
      }
      if (
        value.notificaMenzioniQuandoSilenziato !== undefined &&
        typeof value.notificaMenzioniQuandoSilenziato !== 'boolean'
      ) {
        return undefined;
      }
      return {
        kind: 'gruppo.mute',
        groupId,
        ...(silenziatoFinoA !== undefined ? { silenziatoFinoA } : {}),
        ...(value.notificaMenzioniQuandoSilenziato !== undefined
          ? {
              notificaMenzioniQuandoSilenziato:
                value.notificaMenzioniQuandoSilenziato,
            }
          : {}),
      };
    }
    case 'relazione.imposta': {
      const contatto = parseContactRecord(value.contatto);
      if (!contatto) return undefined;
      const relazione = parseRelationRecord(
        value.relazione,
        contatto.tacitusId,
      );
      if (!relazione) return undefined;
      return { kind: 'relazione.imposta', contatto, relazione };
    }
    case 'contatto.rimuovi': {
      const contattoId = tryParseTacitusId(value.contattoId);
      if (!contattoId) return undefined;
      return { kind: 'contatto.rimuovi', contattoId };
    }
    case 'contatto.blocco': {
      const contattoId = tryParseTacitusId(value.contattoId);
      if (!contattoId || typeof value.bloccato !== 'boolean') return undefined;
      return {
        kind: 'contatto.blocco',
        contattoId,
        bloccato: value.bloccato,
      };
    }
    case 'gruppo.stato': {
      const groupId = tryParseGroupId(value.groupId);
      const nome = tryParseGroupName(value.nome);
      const creatoreId = tryParseTacitusId(value.creatoreId);
      if (!groupId || !nome || !creatoreId || !isStatoGruppo(value.stato)) {
        return undefined;
      }
      if (!isPositiveSafeInt(value.epocaCorrente)) return undefined;
      const certificatoMembro = parseGroupCertificatePayload(
        value.certificatoMembro,
        value.stato !== 'attivo',
      );
      const membri = parseGroupMembersMap(value.membri);
      const invitatiInAttesa = parseGroupInvitesMap(
        value.invitatiInAttesa ?? {},
      );
      const revoche = parseGroupRevokesMap(value.revoche ?? {});
      if (!certificatoMembro || !membri || !invitatiInAttesa || !revoche) {
        return undefined;
      }
      let silenziatoFinoA: MuteGruppo | undefined;
      if (value.silenziatoFinoA !== undefined) {
        silenziatoFinoA = parseMuteGruppo(value.silenziatoFinoA);
        if (silenziatoFinoA === undefined) return undefined;
      }
      if (
        value.notificaMenzioniQuandoSilenziato !== undefined &&
        typeof value.notificaMenzioniQuandoSilenziato !== 'boolean'
      ) {
        return undefined;
      }
      return {
        kind: 'gruppo.stato',
        groupId,
        nome,
        creatoreId,
        stato: value.stato,
        epocaCorrente: value.epocaCorrente,
        certificatoMembro,
        membri,
        invitatiInAttesa,
        revoche,
        ...(silenziatoFinoA !== undefined ? { silenziatoFinoA } : {}),
        ...(value.notificaMenzioniQuandoSilenziato !== undefined
          ? {
              notificaMenzioniQuandoSilenziato:
                value.notificaMenzioniQuandoSilenziato,
            }
          : {}),
      };
    }
    case 'gruppo.rimosso': {
      const groupId = tryParseGroupId(value.groupId);
      if (
        !groupId ||
        (value.motivo !== 'rimosso' && value.motivo !== 'eliminato')
      ) {
        return undefined;
      }
      return { kind: 'gruppo.rimosso', groupId, motivo: value.motivo };
    }
    case 'identita.nickname': {
      if (
        typeof value.nickname !== 'string' ||
        !isPositiveSafeInt(value.aggiornatoIl)
      ) {
        return undefined;
      }
      const normalized = normalizzaNickname(value.nickname);
      if (validaNickname(normalized)) return undefined;
      return {
        kind: 'identita.nickname',
        nickname: normalized,
        aggiornatoIl: value.aggiornatoIl,
      };
    }
    case 'chat.fissate': {
      if (!isPositiveSafeInt(value.aggiornatoIl)) return undefined;
      const ordine = parsePinnedChatList(value.ordine);
      if (!ordine) return undefined;
      return {
        kind: 'chat.fissate',
        ordine,
        aggiornatoIl: value.aggiornatoIl,
      };
    }
    case 'tombstone': {
      if (
        (value.scopeKind !== 'contatto' &&
          value.scopeKind !== 'gruppo' &&
          value.scopeKind !== 'salvati') ||
        !isNonEmptyString(value.entityId)
      ) {
        return undefined;
      }
      return {
        kind: 'tombstone',
        scopeKind: value.scopeKind,
        entityId: value.entityId,
      };
    }
    default:
      return undefined;
  }
};

const parseSyncLogEntry = (value: unknown): EventoLogSync | undefined => {
  if (!isRecord(value)) return undefined;
  if (
    !isNonEmptyString(value.originDeviceId) ||
    !isPositiveSafeInt(value.seq)
  ) {
    return undefined;
  }
  const hlc = parseHlcTimestamp(value.hlc);
  const op = parseSyncOperation(value.op);
  if (!hlc || !op) return undefined;
  return {
    originDeviceId: value.originDeviceId,
    seq: value.seq,
    hlc,
    op,
  };
};

const parseMessaggioArray = (value: unknown): Messaggio[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const items: Messaggio[] = [];
  for (const item of value) {
    const parsed = parseMessaggio(item);
    if (!parsed) return undefined;
    items.push(parsed);
  }
  return items;
};

const parseMessaggioGruppoArray = (
  value: unknown,
): MessaggioGruppo[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const items: MessaggioGruppo[] = [];
  for (const item of value) {
    const parsed = parseMessaggioGruppo(item);
    if (!parsed) return undefined;
    items.push(parsed);
  }
  return items;
};

const parsePinnedMessagesArray = (
  value: unknown,
): MessaggioFissato[] | undefined => {
  if (!Array.isArray(value) || value.length > MAX_PINNED_MESSAGES_PER_CHAT) {
    return undefined;
  }
  const items: MessaggioFissato[] = [];
  for (const rawItem of value) {
    if (!isRecord(rawItem)) return undefined;
    const fissatoDa = tryParseTacitusId(rawItem.fissatoDa);
    if (
      !fissatoDa ||
      typeof rawItem.messageId !== 'string' ||
      !isValidPinTargetMessageId(rawItem.messageId) ||
      !isNonNegativeSafeInt(rawItem.fissatoIl)
    ) {
      return undefined;
    }
    items.push({
      messageId: rawItem.messageId,
      fissatoIl: rawItem.fissatoIl,
      fissatoDa,
    });
  }
  return unisciMessaggiFissati([], items);
};

const parseMigrationContactsArray = (
  value: unknown,
): ContattoMigrazione[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const contatti: ContattoMigrazione[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const tacitusId = tryParseTacitusId(item.tacitusId);
    if (!tacitusId || !isNonEmptyString(item.nickname)) return undefined;
    contatti.push({ tacitusId, nickname: item.nickname });
  }
  return contatti;
};

const parseSnapshotContactsArray = (
  value: unknown,
): SnapshotContactEntry[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const contatti: SnapshotContactEntry[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const tacitusId = tryParseTacitusId(item.tacitusId);
    if (!tacitusId || !isNonEmptyString(item.nickname)) return undefined;
    let ricevutaRiconnessione: RicevutaRiconnessione | undefined;
    if (item.ricevutaRiconnessione !== undefined) {
      ricevutaRiconnessione = parseReconnectReceipt(item.ricevutaRiconnessione);
      if (!ricevutaRiconnessione) return undefined;
    }
    if (
      item.offlineCapable !== undefined &&
      typeof item.offlineCapable !== 'boolean'
    ) {
      return undefined;
    }
    contatti.push({
      tacitusId,
      nickname: item.nickname,
      ...(ricevutaRiconnessione ? { ricevutaRiconnessione } : {}),
      ...(item.offlineCapable !== undefined
        ? { offlineCapable: item.offlineCapable }
        : {}),
    });
  }
  return contatti;
};

export const parseDecryptedEnvelope = (
  value: unknown,
): DeviceSyncEnvelope | undefined => {
  if (!isRecord(value) || typeof value.kind !== 'string') return undefined;
  switch (value.kind) {
    case 'sync.vector': {
      const vector = parseSyncVector(value.vector);
      return vector ? { kind: 'sync.vector', vector } : undefined;
    }
    case 'sync.delta': {
      if (!Array.isArray(value.entries)) return undefined;
      const entries: EventoLogSync[] = [];
      for (const item of value.entries) {
        const parsed = parseSyncLogEntry(item);
        if (!parsed) return undefined;
        entries.push(parsed);
      }
      return { kind: 'sync.delta', entries };
    }
    case 'sync.snapshot_request':
      return { kind: 'sync.snapshot_request' };
    case 'sync.snapshot_identity': {
      if (
        typeof value.nickname !== 'string' ||
        !isPositiveSafeInt(value.nicknameUpdatedAt)
      ) {
        return undefined;
      }
      const normalized = normalizzaNickname(value.nickname);
      if (validaNickname(normalized)) return undefined;
      return {
        kind: 'sync.snapshot_identity',
        nickname: normalized,
        nicknameUpdatedAt: value.nicknameUpdatedAt,
      };
    }
    case 'sync.snapshot_pinned': {
      if (!isPositiveSafeInt(value.aggiornatoIl)) return undefined;
      const ordine = parsePinnedChatList(value.ordine);
      if (!ordine) return undefined;
      return {
        kind: 'sync.snapshot_pinned',
        ordine,
        aggiornatoIl: value.aggiornatoIl,
      };
    }
    case 'sync.snapshot_contacts': {
      const contatti = parseSnapshotContactsArray(value.contatti);
      return contatti
        ? { kind: 'sync.snapshot_contacts', contatti }
        : undefined;
    }
    case 'sync.snapshot_conv': {
      const tacitusId = tryParseTacitusId(value.tacitusId);
      const messaggi = parseMessaggioArray(value.messaggi);
      if (!tacitusId || !messaggi) return undefined;
      let messaggiFissati: MessaggioFissato[] | undefined;
      if (value.messaggiFissati !== undefined) {
        messaggiFissati = parsePinnedMessagesArray(value.messaggiFissati);
        if (!messaggiFissati) return undefined;
      }
      return {
        kind: 'sync.snapshot_conv',
        tacitusId,
        messaggi,
        ...(messaggiFissati !== undefined ? { messaggiFissati } : {}),
      };
    }
    case 'sync.snapshot_group': {
      const groupId = tryParseGroupId(value.groupId);
      const nome = tryParseGroupName(value.nome);
      const creatoreId = tryParseTacitusId(value.creatoreId);
      const messaggi = parseMessaggioGruppoArray(value.messaggi);
      if (!groupId || !nome || !creatoreId || !messaggi) return undefined;
      let stato: StatoGruppo | undefined;
      if (value.stato !== undefined) {
        if (!isStatoGruppo(value.stato)) return undefined;
        stato = value.stato;
      }
      let epocaCorrente: number | undefined;
      if (value.epocaCorrente !== undefined) {
        if (!isPositiveSafeInt(value.epocaCorrente)) return undefined;
        epocaCorrente = value.epocaCorrente;
      }
      let certificatoMembro: CertificatoMembroGruppo | undefined;
      if (value.certificatoMembro !== undefined) {
        certificatoMembro = parseGroupCertificatePayload(
          value.certificatoMembro,
          stato !== undefined && stato !== 'attivo',
        );
        if (!certificatoMembro) return undefined;
      }
      let membri: Record<TacitusId, MembroGruppo> | undefined;
      if (value.membri !== undefined) {
        membri = parseGroupMembersMap(value.membri);
        if (!membri) return undefined;
      }
      let invitatiInAttesa: Record<TacitusId, InvitoGruppoInviato> | undefined;
      if (value.invitatiInAttesa !== undefined) {
        invitatiInAttesa = parseGroupInvitesMap(value.invitatiInAttesa);
        if (!invitatiInAttesa) return undefined;
      }
      let revoche: Record<TacitusId, RevocaGruppo> | undefined;
      if (value.revoche !== undefined) {
        revoche = parseGroupRevokesMap(value.revoche);
        if (!revoche) return undefined;
      }
      let silenziatoFinoA: MuteGruppo | null | undefined;
      if (value.silenziatoFinoA === null) {
        silenziatoFinoA = null;
      } else if (value.silenziatoFinoA !== undefined) {
        const parsedMute = parseMuteGruppo(value.silenziatoFinoA);
        if (parsedMute === undefined) return undefined;
        silenziatoFinoA = parsedMute;
      }
      if (
        value.notificaMenzioniQuandoSilenziato !== undefined &&
        typeof value.notificaMenzioniQuandoSilenziato !== 'boolean'
      ) {
        return undefined;
      }
      let messaggiFissati: MessaggioFissato[] | undefined;
      if (value.messaggiFissati !== undefined) {
        messaggiFissati = parsePinnedMessagesArray(value.messaggiFissati);
        if (!messaggiFissati) return undefined;
      }
      return {
        kind: 'sync.snapshot_group',
        groupId,
        nome,
        creatoreId,
        ...(stato !== undefined ? { stato } : {}),
        ...(epocaCorrente !== undefined ? { epocaCorrente } : {}),
        ...(certificatoMembro !== undefined ? { certificatoMembro } : {}),
        ...(membri !== undefined ? { membri } : {}),
        ...(invitatiInAttesa !== undefined ? { invitatiInAttesa } : {}),
        ...(revoche !== undefined ? { revoche } : {}),
        messaggi,
        ...(messaggiFissati !== undefined ? { messaggiFissati } : {}),
        ...(silenziatoFinoA !== undefined ? { silenziatoFinoA } : {}),
        ...(value.notificaMenzioniQuandoSilenziato !== undefined
          ? {
              notificaMenzioniQuandoSilenziato:
                value.notificaMenzioniQuandoSilenziato,
            }
          : {}),
      };
    }
    case 'sync.snapshot_saved': {
      const messaggi = parseMessaggioArray(value.messaggi);
      if (!messaggi) return undefined;
      let messaggiFissati: MessaggioFissato[] | undefined;
      if (value.messaggiFissati !== undefined) {
        messaggiFissati = parsePinnedMessagesArray(value.messaggiFissati);
        if (!messaggiFissati) return undefined;
      }
      return {
        kind: 'sync.snapshot_saved',
        messaggi,
        ...(messaggiFissati !== undefined ? { messaggiFissati } : {}),
      };
    }
    case 'sync.migration_contacts': {
      const contatti = parseMigrationContactsArray(value.contatti);
      return contatti
        ? { kind: 'sync.migration_contacts', contatti }
        : undefined;
    }
    case 'sync.migration_conv': {
      const tacitusId = tryParseTacitusId(value.tacitusId);
      const messaggi = parseMessaggioArray(value.messaggi);
      if (!tacitusId || !messaggi) return undefined;
      return { kind: 'sync.migration_conv', tacitusId, messaggi };
    }
    case 'sync.migration_group': {
      const groupId = tryParseGroupId(value.groupId);
      const nome = tryParseGroupName(value.nome);
      const creatoreId = tryParseTacitusId(value.creatoreId);
      const messaggi = parseMessaggioGruppoArray(value.messaggi);
      if (!groupId || !nome || !creatoreId || !messaggi) return undefined;
      let messaggiFissati: MessaggioFissato[] | undefined;
      if (value.messaggiFissati !== undefined) {
        messaggiFissati = parsePinnedMessagesArray(value.messaggiFissati);
        if (!messaggiFissati) return undefined;
      }
      let silenziatoFinoA: MuteGruppo | undefined;
      if (value.silenziatoFinoA !== undefined) {
        silenziatoFinoA = parseMuteGruppo(value.silenziatoFinoA);
        if (silenziatoFinoA === undefined) return undefined;
      }
      return {
        kind: 'sync.migration_group',
        groupId,
        nome,
        creatoreId,
        messaggi,
        ...(messaggiFissati !== undefined ? { messaggiFissati } : {}),
        ...(silenziatoFinoA !== undefined ? { silenziatoFinoA } : {}),
      };
    }
    case 'sync.migration_saved': {
      const messaggi = parseMessaggioArray(value.messaggi);
      return messaggi ? { kind: 'sync.migration_saved', messaggi } : undefined;
    }
    case 'sync.migration_done': {
      const sorgenteTacitusId = tryParseTacitusId(value.sorgenteTacitusId);
      const contatti = parseMigrationContactsArray(value.contatti);
      if (!sorgenteTacitusId || !contatti) return undefined;
      return { kind: 'sync.migration_done', sorgenteTacitusId, contatti };
    }
    case 'sync.migration_ack':
      return { kind: 'sync.migration_ack' };
    default:
      return undefined;
  }
};

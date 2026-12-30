import { unisciMessaggiFissati } from '../../../domain/conversazioni';
import {
  parseAggiornamentiAlbum,
  type AggiornamentiAlbum,
} from '../../../domain/album';
import { parseGifLibrary, type GifLibrary } from '../../../domain/gif';
import type { FotoProfilo } from '../../../domain/fotoProfilo';
import {
  isFotoProfiloId,
  parseFotoProfilo,
} from '../../../infrastructure/identity/fotoProfiloCodec';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
  MAX_CHAT_ARCHIVIATE,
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
  isValidFileMimeType,
  isValidFileName,
  isValidPinTargetMessageId,
  isValidReactionEmoji,
  isValidVoiceMimeType,
  MAX_FILE_BYTES,
  MAX_GIF_BYTES,
  MAX_PINNED_MESSAGES_PER_CHAT,
  MAX_VOICE_BLOB_BYTES,
  parseMessaggio,
  type Messaggio,
  type MessaggioFissato,
} from '../../../domain/messaggi';
import type { ConsensoFoto } from '../../../domain/persistenza';
import {
  parseMessaggioSalvato,
  parseOrigineSalvata,
  type OrigineNota,
} from '../../../domain/messaggiSalvati';
import type { SceltaTema } from '../../../domain/preferenze';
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
import {
  base64UrlDecodedByteLength,
  fromBase64Url,
} from '../../../infrastructure/encoding/base64Url';
import type { SyncedAssetKind as ChatAssetKind } from '../../../infrastructure/media/assetSyncBridge';
import {
  parseAttachmentManifest,
  type AttachmentManifest,
} from '../../../infrastructure/messaging/attachmentManifest';
import {
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SIGNATURE_BYTES,
} from '../../../infrastructure/protocol/protocolAdapter';

export type SnapshotContactEntry = ContattoMigrazione & {
  nicknameLocale?: string;
  aggiuntoIl?: number;
  ricevutaRiconnessione?: Contatto['ricevutaRiconnessione'];
  offlineCapable?: boolean;
};

export type SnapshotReadCursor = Readonly<{
  scopeKind: 'contatto' | 'gruppo';
  scopeId: string;
  lettoFinoA: number;
}>;

export const SYNC_ASSET_CHUNK_BYTES = 16_000;
const SYNC_ALBUM_MAX_IMAGES = 10;
const SYNC_ALBUM_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_SYNC_ALBUM_PACKED_BYTES =
  4 + SYNC_ALBUM_MAX_IMAGES * (4 + SYNC_ALBUM_MAX_IMAGE_BYTES);

export type SyncedAssetKind = ChatAssetKind | 'gif';

export type DeviceSyncEnvelope =
  | {
      kind: 'sync.asset_check';
      requestId: string;
      assetKind: SyncedAssetKind;
      scopeId: string;
      assetId: string;
    }
  | { kind: 'sync.asset_status'; requestId: string; available: boolean }
  | { kind: 'sync.vector'; vector: VettoreStatoSync; savedOrigins?: string }
  | {
      kind: 'sync.delta';
      entries: EventoLogSync[];
      attachment?: AttachmentManifest;
    }
  | { kind: 'sync.snapshot_request' }
  | { kind: 'sync.gif_library'; library: GifLibrary; request: boolean }
  | { kind: 'sync.snapshot_profile'; ownerId: TacitusId; foto: FotoProfilo }
  | {
      kind: 'sync.profile_request';
      known: Array<{ ownerId: TacitusId; id?: string }>;
    }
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
  | {
      kind: 'sync.snapshot_archived';
      chiavi: ChiaveChat[];
      rimuoviAllArrivoMessaggio: boolean;
      aggiornatoIl: number;
    }
  | {
      kind: 'sync.snapshot_preferences';
      albumAbilitate: boolean;
      consensoFotoContatti: Record<TacitusId, ConsensoFoto>;
      aggiornamentiAlbum?: AggiornamentiAlbum;
      tema?: SceltaTema;
      suonoNotifiche?: boolean;
      aggiornatoIl?: number;
    }
  | {
      kind: 'sync.snapshot_read';
      cursori: SnapshotReadCursor[];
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
      creatoIl?: number;
    }
  | {
      kind: 'sync.snapshot_saved';
      messaggi: Messaggio[];
      messaggiFissati?: MessaggioFissato[];
      origini?: OrigineNota[];
    }
  | {
      kind: 'sync.album_copy';
      scopeId: TacitusId | GroupId;
      attachment: AttachmentManifest;
    }
  | {
      kind: 'sync.asset_blob';
      assetKind: SyncedAssetKind;
      scopeId: string;
      assetId: string;
      blobId: string;
      key: string;
      iv: string;
      sha256: string;
      mimeType?: string;
      fileName?: string;
    }
  | {
      kind: 'sync.asset_request';
      assetKind: SyncedAssetKind;
      scopeId: string;
      assetId: string;
    }
  | {
      kind: 'sync.asset_meta';
      transferId: string;
      assetKind: SyncedAssetKind;
      scopeId: string;
      assetId: string;
      totalBytes: number;
      totalChunks: number;
      sha256: string;
      mimeType?: string;
      fileName?: string;
    }
  | {
      kind: 'sync.asset_chunk';
      transferId: string;
      index: number;
      data: string;
    }
  | {
      kind: 'sync.asset_ack';
      transferId: string;
      ackedIndex: number;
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
export const MAX_PLAINTEXT_BYTES = 40_000;
export const MAX_ENCRYPTED_BYTES = 60_000;

const utf8Encoder = new TextEncoder();
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const SYNC_BLOB_ID_RE = /^[A-Za-z0-9_-]{16,128}$/;
const SYNC_KEY_32B_RE = /^[A-Za-z0-9_-]{43}$/;
const SYNC_IV_12B_RE = /^[A-Za-z0-9_-]{16}$/;
const SYNC_SHA256_32B_RE = /^[A-Za-z0-9_-]{43}$/;
const SAFE_ASSET_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_TRANSFER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_SYNC_ASSET_CHUNKS = 4_096;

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

const parseChatKeyList = (
  value: unknown,
  maxItems: number,
): ChiaveChat[] | undefined => {
  if (!Array.isArray(value) || value.length > maxItems) {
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

const parsePinnedChatList = (value: unknown): ChiaveChat[] | undefined =>
  parseChatKeyList(value, MAX_CHAT_FISSATE);

const parseArchivedChatList = (value: unknown): ChiaveChat[] | undefined =>
  parseChatKeyList(value, MAX_CHAT_ARCHIVIATE);

const isSceltaTema = (value: unknown): value is SceltaTema =>
  value === 'system' ||
  value === 'light' ||
  value === 'dark' ||
  value === 'retro' ||
  value === 'evangelion';

const isConsensoFoto = (value: unknown): value is ConsensoFoto =>
  value === 'ask' || value === 'allow' || value === 'block';

const parseConsensoFotoMap = (
  value: unknown,
): Record<TacitusId, ConsensoFoto> | undefined => {
  if (!isRecord(value)) return undefined;
  const result: Record<TacitusId, ConsensoFoto> = {};
  for (const [rawId, rawConsent] of Object.entries(value)) {
    const id = tryParseTacitusId(rawId);
    if (!id || !isConsensoFoto(rawConsent)) return undefined;
    result[id] = rawConsent;
  }
  return result;
};

const isSyncedAssetKind = (value: unknown): value is SyncedAssetKind =>
  value === 'album' || value === 'file' || value === 'voice' || value === 'gif';

const tryParseAssetScopeId = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  return tryParseTacitusId(value) ?? tryParseGroupId(value);
};

const maxBytesForSyncedAssetKind = (assetKind: SyncedAssetKind): number => {
  switch (assetKind) {
    case 'gif':
      return MAX_GIF_BYTES;
    case 'voice':
      return MAX_VOICE_BLOB_BYTES;
    case 'file':
      return MAX_FILE_BYTES;
    case 'album':
      return MAX_SYNC_ALBUM_PACKED_BYTES;
  }
};

const isValidOptionalAssetMime = (
  assetKind: SyncedAssetKind,
  value: unknown,
): value is string | undefined => {
  if (value === undefined) return true;
  if (typeof value !== 'string') return false;
  return assetKind === 'voice'
    ? isValidVoiceMimeType(value) || isValidFileMimeType(value)
    : isValidFileMimeType(value);
};

const isStatoGruppo = (value: unknown): value is StatoGruppo =>
  value === 'attivo' || value === 'rimosso' || value === 'eliminato';

export const isBase64UrlWithLength = (
  value: unknown,
  allowedLengths: readonly number[],
): value is string => {
  if (typeof value !== 'string') return false;
  const maxEncodedLength = Math.ceil((Math.max(...allowedLengths) * 4) / 3);
  if (
    value.length < 1 ||
    value.length > maxEncodedLength ||
    !BASE64URL_RE.test(value)
  ) {
    return false;
  }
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
    !isBase64UrlWithLength(value.publicKey, [HYBRID_PUBLIC_KEY_BYTES]) ||
    !isBase64UrlWithLength(value.signature, [HYBRID_SIGNATURE_BYTES])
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
    !isBase64UrlWithLength(value.creatorePublicKey, [
      HYBRID_PUBLIC_KEY_BYTES,
    ]) ||
    !isBase64UrlWithLength(value.firma, [HYBRID_SIGNATURE_BYTES])
  ) {
    return undefined;
  }
  if (
    value.creatoreIdentityNickname !== undefined &&
    !isNonEmptyString(value.creatoreIdentityNickname)
  ) {
    return undefined;
  }
  const fondatoreId = tryParseTacitusId(value.fondatoreId);
  if (value.fondatoreId !== undefined && !fondatoreId) return undefined;
  return {
    ...(fondatoreId ? { fondatoreId } : {}),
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
      !isBase64UrlWithLength(rawItem.firma, [HYBRID_SIGNATURE_BYTES])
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
      !isBase64UrlWithLength(rawItem.firma, [HYBRID_SIGNATURE_BYTES])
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
  let aggiuntoIl: number | undefined;
  if (value.aggiuntoIl !== undefined) {
    if (!isPositiveSafeInt(value.aggiuntoIl)) return undefined;
    aggiuntoIl = value.aggiuntoIl;
  }
  return {
    tacitusId,
    nickname: value.nickname,
    ...(nicknameLocale && nicknameLocale !== value.nickname
      ? { nicknameLocale }
      : {}),
    ...(ricevutaRiconnessione ? { ricevutaRiconnessione } : {}),
    ...(aggiuntoIl !== undefined ? { aggiuntoIl } : {}),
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
      const messaggio = parseMessaggioSalvato(value.messaggio);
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
      let creatoIl: number | undefined;
      if (value.creatoIl !== undefined) {
        if (!isPositiveSafeInt(value.creatoIl)) return undefined;
        creatoIl = value.creatoIl;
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
        ...(creatoIl !== undefined ? { creatoIl } : {}),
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
    case 'chat.archiviate': {
      if (!isPositiveSafeInt(value.aggiornatoIl)) return undefined;
      const chiavi = parseArchivedChatList(value.chiavi);
      if (!chiavi) return undefined;
      if (
        value.rimuoviAllArrivoMessaggio !== undefined &&
        typeof value.rimuoviAllArrivoMessaggio !== 'boolean'
      ) {
        return undefined;
      }
      return {
        kind: 'chat.archiviate',
        chiavi,
        ...(value.rimuoviAllArrivoMessaggio !== undefined
          ? { rimuoviAllArrivoMessaggio: value.rimuoviAllArrivoMessaggio }
          : {}),
        aggiornatoIl: value.aggiornatoIl,
      };
    }
    case 'contatto.nickname_locale': {
      const contattoId = tryParseTacitusId(value.contattoId);
      if (!contattoId) return undefined;
      let nicknameLocale: string | null;
      if (value.nicknameLocale === null) {
        nicknameLocale = null;
      } else if (typeof value.nicknameLocale === 'string') {
        try {
          nicknameLocale = parseNicknameLocale(value.nicknameLocale) ?? null;
        } catch {
          return undefined;
        }
      } else {
        return undefined;
      }
      if (
        value.aggiornatoIl !== undefined &&
        !isPositiveSafeInt(value.aggiornatoIl)
      ) {
        return undefined;
      }
      return {
        kind: 'contatto.nickname_locale',
        contattoId,
        nicknameLocale,
        ...(value.aggiornatoIl !== undefined
          ? { aggiornatoIl: value.aggiornatoIl }
          : {}),
      };
    }
    case 'preferenze.aggiorna': {
      if (!isPositiveSafeInt(value.aggiornatoIl)) return undefined;
      let tema: SceltaTema | undefined;
      if (value.tema !== undefined) {
        if (!isSceltaTema(value.tema)) return undefined;
        tema = value.tema;
      }
      if (
        value.albumAbilitate !== undefined &&
        typeof value.albumAbilitate !== 'boolean'
      ) {
        return undefined;
      }
      let consensoFotoContatti: Record<TacitusId, ConsensoFoto> | undefined;
      if (value.consensoFotoContatti !== undefined) {
        consensoFotoContatti = parseConsensoFotoMap(value.consensoFotoContatti);
        if (!consensoFotoContatti) return undefined;
      }
      if (
        value.suonoNotifiche !== undefined &&
        typeof value.suonoNotifiche !== 'boolean'
      ) {
        return undefined;
      }
      if (
        value.rimuoviArchivioSuMessaggio !== undefined &&
        typeof value.rimuoviArchivioSuMessaggio !== 'boolean'
      ) {
        return undefined;
      }
      return {
        kind: 'preferenze.aggiorna',
        ...(tema !== undefined ? { tema } : {}),
        ...(value.albumAbilitate !== undefined
          ? { albumAbilitate: value.albumAbilitate }
          : {}),
        ...(consensoFotoContatti !== undefined ? { consensoFotoContatti } : {}),
        ...(value.suonoNotifiche !== undefined
          ? { suonoNotifiche: value.suonoNotifiche }
          : {}),
        ...(value.rimuoviArchivioSuMessaggio !== undefined
          ? { rimuoviArchivioSuMessaggio: value.rimuoviArchivioSuMessaggio }
          : {}),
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

const parseMessaggioArray = (
  value: unknown,
  parse = parseMessaggio,
): Messaggio[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const items: Messaggio[] = [];
  for (const item of value) {
    const parsed = parse(item);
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
    let nicknameLocale: string | undefined;
    if (item.nicknameLocale !== undefined) {
      if (typeof item.nicknameLocale !== 'string') return undefined;
      try {
        nicknameLocale = parseNicknameLocale(item.nicknameLocale);
      } catch {
        return undefined;
      }
    }
    let aggiuntoIl: number | undefined;
    if (item.aggiuntoIl !== undefined) {
      if (!isPositiveSafeInt(item.aggiuntoIl)) return undefined;
      aggiuntoIl = item.aggiuntoIl;
    }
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
      ...(nicknameLocale && nicknameLocale !== item.nickname
        ? { nicknameLocale }
        : {}),
      ...(aggiuntoIl !== undefined ? { aggiuntoIl } : {}),
      ...(ricevutaRiconnessione ? { ricevutaRiconnessione } : {}),
      ...(item.offlineCapable !== undefined
        ? { offlineCapable: item.offlineCapable }
        : {}),
    });
  }
  return contatti;
};

const parseSnapshotReadCursors = (
  value: unknown,
): SnapshotReadCursor[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const result: SnapshotReadCursor[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const { scopeKind, lettoFinoA } = item;
    if (scopeKind !== 'contatto' && scopeKind !== 'gruppo') return undefined;
    if (!isPositiveSafeInt(lettoFinoA)) return undefined;
    const scopeId =
      scopeKind === 'contatto'
        ? tryParseTacitusId(item.scopeId)
        : tryParseGroupId(item.scopeId);
    if (!scopeId) return undefined;
    result.push({ scopeKind, scopeId, lettoFinoA });
  }
  return result;
};

export const parseDecryptedEnvelope = (
  value: unknown,
): DeviceSyncEnvelope | undefined => {
  if (!isRecord(value) || typeof value.kind !== 'string') return undefined;
  switch (value.kind) {
    case 'sync.vector': {
      const vector = parseSyncVector(value.vector);
      const { savedOrigins } = value;
      if (!vector) return;
      if (savedOrigins === undefined) return { kind: 'sync.vector', vector };
      if (
        typeof savedOrigins !== 'string' ||
        !SYNC_SHA256_32B_RE.test(savedOrigins)
      )
        return;
      return { kind: 'sync.vector', vector, savedOrigins };
    }
    case 'sync.delta': {
      if (!Array.isArray(value.entries)) return undefined;
      const entries: EventoLogSync[] = [];
      for (const item of value.entries) {
        const parsed = parseSyncLogEntry(item);
        if (!parsed) return undefined;
        entries.push(parsed);
      }
      if (value.attachment === undefined)
        return { kind: 'sync.delta', entries };
      const op = entries[0]?.op;
      if (
        entries.length !== 1 ||
        (op.kind !== 'messaggio.contatto' && op.kind !== 'messaggio.gruppo')
      )
        return;
      try {
        const attachment = parseAttachmentManifest(value.attachment);
        const { id, album, file } = op.messaggio;
        if (id !== attachment.id || attachment.caption !== '') return;
        if (attachment.file) {
          if (
            album ||
            !file ||
            file.id !== id ||
            file.name !== attachment.file.name ||
            file.kind !== attachment.file.kind ||
            file.reaction !== attachment.file.reaction ||
            file.size !== attachment.file.size ||
            file.mimeType !== attachment.file.mimeType
          )
            return;
        } else if (
          file ||
          album?.id !== id ||
          album.count !== attachment.sizes.length
        )
          return;
        return { kind: 'sync.delta', entries, attachment };
      } catch {
        return;
      }
    }
    case 'sync.snapshot_request':
      return { kind: 'sync.snapshot_request' };
    case 'sync.gif_library': {
      const library = parseGifLibrary(value.library);
      if (!library || typeof value.request !== 'boolean') return;
      return { kind: value.kind, library, request: value.request };
    }
    case 'sync.snapshot_profile': {
      const ownerId = tryParseTacitusId(value.ownerId);
      const foto = parseFotoProfilo(value.foto);
      return ownerId && foto ? { kind: value.kind, ownerId, foto } : undefined;
    }
    case 'sync.profile_request': {
      if (!Array.isArray(value.known) || value.known.length > MAX_CHUNK_ITEMS)
        return;
      const known: Array<{ ownerId: TacitusId; id?: string }> = [];
      for (const entry of value.known) {
        if (!isRecord(entry)) return;
        const ownerId = tryParseTacitusId(entry.ownerId);
        if (!ownerId) return;
        if (entry.id === undefined) known.push({ ownerId });
        else if (isFotoProfiloId(entry.id))
          known.push({ ownerId, id: entry.id });
        else return;
      }
      return { kind: value.kind, known };
    }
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
    case 'sync.snapshot_archived': {
      if (
        !isPositiveSafeInt(value.aggiornatoIl) ||
        typeof value.rimuoviAllArrivoMessaggio !== 'boolean'
      ) {
        return undefined;
      }
      const chiavi = parseArchivedChatList(value.chiavi);
      if (!chiavi) return undefined;
      return {
        kind: 'sync.snapshot_archived',
        chiavi,
        rimuoviAllArrivoMessaggio: value.rimuoviAllArrivoMessaggio,
        aggiornatoIl: value.aggiornatoIl,
      };
    }
    case 'sync.snapshot_preferences': {
      if (typeof value.albumAbilitate !== 'boolean') return undefined;
      const aggiornamentiAlbum = parseAggiornamentiAlbum(
        value.aggiornamentiAlbum,
      );
      if (value.aggiornamentiAlbum !== undefined && !aggiornamentiAlbum) return;
      const consensoFotoContatti = parseConsensoFotoMap(
        value.consensoFotoContatti ?? {},
      );
      if (!consensoFotoContatti) return undefined;
      let tema: SceltaTema | undefined;
      if (value.tema !== undefined) {
        if (!isSceltaTema(value.tema)) return undefined;
        tema = value.tema;
      }
      if (
        value.suonoNotifiche !== undefined &&
        typeof value.suonoNotifiche !== 'boolean'
      ) {
        return undefined;
      }
      if (
        value.aggiornatoIl !== undefined &&
        !isPositiveSafeInt(value.aggiornatoIl)
      ) {
        return undefined;
      }
      return {
        kind: 'sync.snapshot_preferences',
        albumAbilitate: value.albumAbilitate,
        consensoFotoContatti,
        ...(aggiornamentiAlbum && { aggiornamentiAlbum }),
        ...(tema !== undefined ? { tema } : {}),
        ...(value.suonoNotifiche !== undefined
          ? { suonoNotifiche: value.suonoNotifiche }
          : {}),
        ...(value.aggiornatoIl !== undefined
          ? { aggiornatoIl: value.aggiornatoIl }
          : {}),
      };
    }
    case 'sync.snapshot_read': {
      const cursori = parseSnapshotReadCursors(value.cursori);
      return cursori ? { kind: 'sync.snapshot_read', cursori } : undefined;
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
      let creatoIl: number | undefined;
      if (value.creatoIl !== undefined) {
        if (!isPositiveSafeInt(value.creatoIl)) return undefined;
        creatoIl = value.creatoIl;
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
        ...(creatoIl !== undefined ? { creatoIl } : {}),
      };
    }
    case 'sync.snapshot_saved': {
      const messaggi = parseMessaggioArray(
        value.messaggi,
        parseMessaggioSalvato,
      );
      if (!messaggi) return undefined;
      if (value.origini !== undefined) {
        if (
          !Array.isArray(value.origini) ||
          value.origini.length > MAX_CHUNK_ITEMS ||
          messaggi.length ||
          value.messaggiFissati !== undefined
        )
          return;
        const origini: OrigineNota[] = [];
        const seen = new Set<string>();
        for (const entry of value.origini) {
          if (!isRecord(entry)) return;
          const { id, creatoIl } = entry;
          const origine = parseOrigineSalvata(entry.origine);
          if (
            !origine ||
            typeof id !== 'string' ||
            !isValidPinTargetMessageId(id) ||
            seen.has(id) ||
            !isPositiveSafeInt(creatoIl)
          )
            return;
          seen.add(id);
          origini.push({ id, creatoIl, origine });
        }
        return { kind: value.kind, messaggi, origini };
      }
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
    case 'sync.album_copy': {
      const scopeId =
        tryParseTacitusId(value.scopeId) ?? tryParseGroupId(value.scopeId);
      if (!scopeId) return;
      try {
        const attachment = parseAttachmentManifest(value.attachment);
        if (attachment.file || attachment.caption !== '') return;
        return { kind: value.kind, scopeId, attachment };
      } catch {
        return;
      }
    }
    case 'sync.asset_blob': {
      if (!isSyncedAssetKind(value.assetKind)) return undefined;
      const scopeId = tryParseAssetScopeId(value.scopeId);
      if (
        !scopeId ||
        typeof value.assetId !== 'string' ||
        !SAFE_ASSET_ID_RE.test(value.assetId) ||
        typeof value.blobId !== 'string' ||
        !SYNC_BLOB_ID_RE.test(value.blobId) ||
        typeof value.key !== 'string' ||
        !SYNC_KEY_32B_RE.test(value.key) ||
        typeof value.iv !== 'string' ||
        !SYNC_IV_12B_RE.test(value.iv) ||
        typeof value.sha256 !== 'string' ||
        !SYNC_SHA256_32B_RE.test(value.sha256) ||
        !isValidOptionalAssetMime(value.assetKind, value.mimeType) ||
        (value.fileName !== undefined &&
          (typeof value.fileName !== 'string' ||
            !isValidFileName(value.fileName)))
      ) {
        return undefined;
      }
      return {
        kind: 'sync.asset_blob',
        assetKind: value.assetKind,
        scopeId,
        assetId: value.assetId,
        blobId: value.blobId,
        key: value.key,
        iv: value.iv,
        sha256: value.sha256,
        ...(value.mimeType !== undefined ? { mimeType: value.mimeType } : {}),
        ...(value.fileName !== undefined ? { fileName: value.fileName } : {}),
      };
    }
    case 'sync.asset_status': {
      if (
        typeof value.requestId !== 'string' ||
        !SAFE_TRANSFER_ID_RE.test(value.requestId) ||
        typeof value.available !== 'boolean'
      )
        return undefined;
      return {
        kind: value.kind,
        requestId: value.requestId,
        available: value.available,
      };
    }
    case 'sync.asset_check':
    case 'sync.asset_request': {
      if (!isSyncedAssetKind(value.assetKind)) return undefined;
      const scopeId = tryParseAssetScopeId(value.scopeId);
      if (
        !scopeId ||
        typeof value.assetId !== 'string' ||
        !SAFE_ASSET_ID_RE.test(value.assetId)
      ) {
        return undefined;
      }
      const asset = {
        assetKind: value.assetKind,
        scopeId,
        assetId: value.assetId,
      };
      if (value.kind === 'sync.asset_request')
        return { kind: value.kind, ...asset };
      if (
        typeof value.requestId !== 'string' ||
        !SAFE_TRANSFER_ID_RE.test(value.requestId)
      )
        return undefined;
      return { kind: value.kind, requestId: value.requestId, ...asset };
    }
    case 'sync.asset_meta': {
      if (!isSyncedAssetKind(value.assetKind)) return undefined;
      const scopeId = tryParseAssetScopeId(value.scopeId);
      const maxBytes = maxBytesForSyncedAssetKind(value.assetKind);
      if (
        !scopeId ||
        typeof value.transferId !== 'string' ||
        !SAFE_TRANSFER_ID_RE.test(value.transferId) ||
        typeof value.assetId !== 'string' ||
        !SAFE_ASSET_ID_RE.test(value.assetId) ||
        !isPositiveSafeInt(value.totalBytes) ||
        value.totalBytes > maxBytes ||
        !isPositiveSafeInt(value.totalChunks) ||
        value.totalChunks > MAX_SYNC_ASSET_CHUNKS ||
        value.totalChunks !==
          Math.ceil(value.totalBytes / SYNC_ASSET_CHUNK_BYTES) ||
        typeof value.sha256 !== 'string' ||
        !SYNC_SHA256_32B_RE.test(value.sha256) ||
        !isValidOptionalAssetMime(value.assetKind, value.mimeType) ||
        (value.fileName !== undefined &&
          (typeof value.fileName !== 'string' ||
            !isValidFileName(value.fileName)))
      ) {
        return undefined;
      }
      return {
        kind: 'sync.asset_meta',
        transferId: value.transferId,
        assetKind: value.assetKind,
        scopeId,
        assetId: value.assetId,
        totalBytes: value.totalBytes,
        totalChunks: value.totalChunks,
        sha256: value.sha256,
        ...(value.mimeType !== undefined ? { mimeType: value.mimeType } : {}),
        ...(value.fileName !== undefined ? { fileName: value.fileName } : {}),
      };
    }
    case 'sync.asset_chunk': {
      if (
        typeof value.transferId !== 'string' ||
        !SAFE_TRANSFER_ID_RE.test(value.transferId) ||
        !isNonNegativeSafeInt(value.index) ||
        value.index >= MAX_SYNC_ASSET_CHUNKS ||
        typeof value.data !== 'string' ||
        value.data.length < 2 ||
        value.data.length > 22_000
      ) {
        return undefined;
      }
      const decodedLen = base64UrlDecodedByteLength(value.data);
      if (
        decodedLen === undefined ||
        decodedLen < 1 ||
        decodedLen > SYNC_ASSET_CHUNK_BYTES
      ) {
        return undefined;
      }
      return {
        kind: 'sync.asset_chunk',
        transferId: value.transferId,
        index: value.index,
        data: value.data,
      };
    }
    case 'sync.asset_ack': {
      if (
        typeof value.transferId !== 'string' ||
        !SAFE_TRANSFER_ID_RE.test(value.transferId) ||
        !isNonNegativeSafeInt(value.ackedIndex) ||
        value.ackedIndex >= MAX_SYNC_ASSET_CHUNKS
      ) {
        return undefined;
      }
      return {
        kind: 'sync.asset_ack',
        transferId: value.transferId,
        ackedIndex: value.ackedIndex,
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
      const messaggi = parseMessaggioArray(
        value.messaggi,
        parseMessaggioSalvato,
      );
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

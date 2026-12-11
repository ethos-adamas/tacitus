import { isAnyOf } from '@reduxjs/toolkit';
import {
  IdentityDocument,
  solveContactRequestPow,
  verifyGroupMember,
  verifyGroupRevoke,
} from '../../generated/tacitus_protocol';
import {
  normalizzaNickname,
  validaNickname,
} from '../../domain/identitaLocale';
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
} from '../../domain/gruppi';
import {
  isValidReactionEmoji,
  parseMessaggio,
  type Messaggio,
} from '../../domain/messaggi';
import {
  calcolaContattiDaRichiedere,
  type BundleMigrazione,
  type ContattoMigrazione,
} from '../../domain/mergeIdentita';
import {
  parseNicknameLocale,
  type Contatto,
  type Relazione,
  type RicevutaRiconnessione,
} from '../../domain/relazioni';
import {
  applicaDeltaIdempotente,
  calcolaDeltaMancante,
  haGapLogSyncPerPeer,
  type EventoLogSync,
  type HlcTimestamp,
  type OperazioneSync,
  type VettoreStatoSync,
} from '../../domain/sincronizzazioneDispositivi';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import {
  fromBase64Url,
  toBase64Url,
} from '../../infrastructure/encoding/base64Url';
import {
  leggiIdentitaLocale,
  memorizzaIdentitaLocale,
} from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  updateStoredIdentityNickname,
  type LocalIdentity,
} from '../../infrastructure/identity/identityProvider';
import {
  deletePendingMigration,
  loadPendingMigration,
} from '../../infrastructure/persistence/localPersistence';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import {
  createSignedSyncHandshake,
  decryptSyncPayload,
  deletePeerSyncKey,
  encryptSyncPayload,
  getPeerSyncKey,
  parseSyncHandshake,
  resetDeviceSyncCrypto,
  resetDeviceSyncSession,
  verifyAndEstablishPeerSyncKey,
  type SyncHandshakeMessage,
} from '../../infrastructure/security/deviceSyncCrypto';
import {
  conversazioneSelezionata,
  letturaConversazioneSincronizzata,
  messaggiConversazioneUniti,
  reazioneSincronizzataApplicata,
} from '../store/conversazioniSlice';
import {
  deltaSyncRemotoApplicato,
  operazioneSyncLocaleAccodata,
  presenzaDispositivoAggiornata,
  statoDispositiviAggiornato,
  statoDispositiviResettato,
} from '../store/dispositiviSlice';
import {
  codaDrenata,
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  contattoSbloccato,
  gruppoRecuperatoDaSync,
  gruppoSciolto,
  gruppoSelezionato,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoAnnullatoRicevuto,
  invitoGruppoRifiutatoRicevuto,
  membroGruppoRimosso,
  membroGruppoUscitoRicevuto,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioRicevuto,
  reazioneApplicata,
  reazioneGruppoApplicata,
  relayDisconnesso,
  ricevutaRiconnessioneSalvata,
  sincronizzazioneManualeRichiesta,
  statoApplicazioneBloccato,
  statoGruppoApplicato,
  syncDispositivoRicevuto,
} from '../store/eventi';
import { avvisoMostrato } from '../store/feedbackSlice';
import {
  gruppoCreato,
  gruppoEliminatoLocalmente,
  gruppoSincronizzatoUnito,
  gruppoStatoCambiato,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoInviatoLocale,
  letturaGruppoSincronizzata,
  membroGruppoRimossoLocalmente,
  muteGruppoAggiornato,
  muteGruppoSincronizzatoApplicato,
  nicknameProprioInGruppiAggiornato,
  reazioneGruppoSincronizzataApplicata,
} from '../store/gruppiSlice';
import { nicknameLocaleAggiornato } from '../store/identitaLocaleSlice';
import type { StartListening } from '../store/listenerMiddleware';
import {
  messaggiSalvatiUniti,
  messaggioSalvatoAggiunto,
  reazioneSalvataApplicata,
  reazioneSalvataSincronizzataApplicata,
} from '../store/messaggiSalvatiSlice';
import {
  contattiSincronizzatiUniti,
  relazioneSincronizzataApplicata,
} from '../store/relazioniSlice';
import type { RootState } from '../store/store';

type SnapshotContactEntry = ContattoMigrazione & {
  ricevutaRiconnessione?: Contatto['ricevutaRiconnessione'];
  offlineCapable?: boolean;
};

type DeviceSyncEnvelope =
  | { kind: 'sync.vector'; vector: VettoreStatoSync }
  | { kind: 'sync.delta'; entries: EventoLogSync[] }
  | { kind: 'sync.snapshot_request' }
  | {
      kind: 'sync.snapshot_identity';
      nickname: string;
      nicknameUpdatedAt: number;
    }
  | { kind: 'sync.snapshot_contacts'; contatti: SnapshotContactEntry[] }
  | {
      kind: 'sync.snapshot_conv';
      tacitusId: TacitusId;
      messaggi: Messaggio[];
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
      silenziatoFinoA?: MuteGruppo | null;
      notificaMenzioniQuandoSilenziato?: boolean;
    }
  | { kind: 'sync.snapshot_saved'; messaggi: Messaggio[] }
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
      silenziatoFinoA?: MuteGruppo;
    }
  | { kind: 'sync.migration_saved'; messaggi: Messaggio[] }
  | {
      kind: 'sync.migration_done';
      sorgenteTacitusId: TacitusId;
      contatti: ContattoMigrazione[];
    }
  | { kind: 'sync.migration_ack' };

const MAX_CHUNK_ITEMS = 25;
const MAX_PLAINTEXT_BYTES = 24_000;
const MAX_ENCRYPTED_BYTES = 48_000;
const utf8Encoder = new TextEncoder();
const utf8ByteLength = (value: string): number =>
  utf8Encoder.encode(value).length;

const isRecord = (value: unknown): value is Record<string, unknown> =>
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

const isStatoGruppo = (value: unknown): value is StatoGruppo =>
  value === 'attivo' || value === 'rimosso' || value === 'eliminato';

const BASE64URL_RE = /^[A-Za-z0-9_-]{1,128}$/;

const isBase64UrlWithLength = (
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
      return { kind: 'sync.snapshot_conv', tacitusId, messaggi };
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
      return messaggi ? { kind: 'sync.snapshot_saved', messaggi } : undefined;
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

const readLocalIdentitySafe = (): LocalIdentity | undefined => {
  try {
    return leggiIdentitaLocale();
  } catch {
    return undefined;
  }
};

const getOnlineSiblingDevices = (state: RootState) =>
  state.dispositivi.dispositivi.filter(
    d => d.deviceId !== state.dispositivi.deviceIdLocale && d.online,
  );

const isValidGroupCertificate = (cert?: CertificatoMembroGruppo): boolean =>
  Boolean(
    cert &&
    typeof cert.creatoreNickname === 'string' &&
    cert.creatoreNickname.trim() &&
    isBase64UrlWithLength(cert.creatorePublicKey, [33, 65]) &&
    isBase64UrlWithLength(cert.firma, [64]) &&
    Number.isSafeInteger(cert.epoca) &&
    cert.epoca >= 1,
  );

const verifyRecoveredGroupPayload = (params: {
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  ownId: TacitusId;
  cert: CertificatoMembroGruppo;
  existingRevoche: Record<TacitusId, RevocaGruppo>;
  incomingRevoche?: Record<TacitusId, RevocaGruppo>;
}):
  | { nome: string; mergedRevoche: Record<TacitusId, RevocaGruppo> }
  | undefined => {
  if (!isValidGroupCertificate(params.cert)) return undefined;
  let validNome: string;
  try {
    validNome = parseNomeGruppo(params.nome);
  } catch {
    return undefined;
  }
  let creatorDoc: IdentityDocument | undefined;
  try {
    creatorDoc = new IdentityDocument(
      params.cert.creatoreIdentityNickname ?? params.cert.creatoreNickname,
      fromBase64Url(params.cert.creatorePublicKey),
    );
    if (parseTacitusId(creatorDoc.id) !== params.creatoreId) return undefined;
    verifyGroupMember(
      params.groupId,
      creatorDoc,
      params.ownId,
      BigInt(params.cert.epoca),
      validNome,
      fromBase64Url(params.cert.firma),
    );
    const mergedRevoche: Record<TacitusId, RevocaGruppo> = {
      ...params.existingRevoche,
    };
    if (params.incomingRevoche && isRecord(params.incomingRevoche)) {
      for (const rev of Object.values(params.incomingRevoche)) {
        if (
          !isRecord(rev) ||
          typeof rev.targetId !== 'string' ||
          !Number.isSafeInteger(rev.epoca) ||
          rev.epoca < 1 ||
          !isBase64UrlWithLength(rev.firma, [64])
        ) {
          continue;
        }
        try {
          const targetId = parseTacitusId(rev.targetId);
          verifyGroupRevoke(
            params.groupId,
            creatorDoc,
            targetId,
            BigInt(rev.epoca),
            fromBase64Url(rev.firma),
          );
          const prev = mergedRevoche[targetId];
          if (!prev || rev.epoca > prev.epoca) {
            mergedRevoche[targetId] = {
              targetId,
              epoca: rev.epoca,
              firma: rev.firma,
            };
          }
        } catch {
          continue;
        }
      }
    }
    const ownRevoked = mergedRevoche[params.ownId];
    if (ownRevoked && ownRevoked.epoca >= params.cert.epoca) {
      return undefined;
    }
    return { nome: validNome, mergedRevoche };
  } catch {
    return undefined;
  } finally {
    creatorDoc?.free();
  }
};

const sanitizeRecoveredMembers = (
  existingMembri: Record<TacitusId, MembroGruppo>,
  incomingMembri?: Record<TacitusId, MembroGruppo>,
): Record<TacitusId, MembroGruppo> => {
  const merged: Record<TacitusId, MembroGruppo> = { ...existingMembri };
  if (!incomingMembri || !isRecord(incomingMembri)) return merged;
  for (const member of Object.values(incomingMembri)) {
    if (
      !isRecord(member) ||
      typeof member.tacitusId !== 'string' ||
      typeof member.nickname !== 'string' ||
      !member.nickname.trim() ||
      !Number.isSafeInteger(member.epoca) ||
      member.epoca < 1
    ) {
      continue;
    }
    try {
      const tacitusId = parseTacitusId(member.tacitusId);
      const prev = merged[tacitusId];
      if (!prev || member.epoca >= prev.epoca) {
        merged[tacitusId] = {
          tacitusId,
          nickname: member.nickname.trim(),
          epoca: member.epoca,
        };
      }
    } catch {
      continue;
    }
  }
  return merged;
};

const sendEncryptedEnvelope = async (
  targetDeviceId: string,
  envelope: DeviceSyncEnvelope,
): Promise<boolean> => {
  const key = getPeerSyncKey(targetDeviceId);
  if (!key) return false;
  try {
    const encrypted = await encryptSyncPayload(key, envelope);
    if (utf8ByteLength(encrypted) > MAX_ENCRYPTED_BYTES) return false;
    leggiRelay().inviaSyncDispositivo?.('delta', encrypted, targetDeviceId);
    return true;
  } catch {
    return false;
  }
};

const sendChunkedItems = async <T>(
  targetDeviceId: string,
  items: readonly T[],
  buildEnvelope: (chunk: T[]) => DeviceSyncEnvelope,
): Promise<void> => {
  if (items.length === 0) return;
  const baseBytes = utf8ByteLength(JSON.stringify(buildEnvelope([])));
  let batch: T[] = [];
  let batchBytes = baseBytes;
  for (const item of items) {
    const itemBytes = utf8ByteLength(JSON.stringify(item));
    const addedBytes = batch.length === 0 ? itemBytes : 1 + itemBytes;
    if (
      batch.length + 1 <= MAX_CHUNK_ITEMS &&
      batchBytes + addedBytes <= MAX_PLAINTEXT_BYTES
    ) {
      batch.push(item);
      batchBytes += addedBytes;
    } else {
      if (batch.length > 0) {
        await sendEncryptedEnvelope(targetDeviceId, buildEnvelope(batch));
      }
      if (baseBytes + itemBytes <= MAX_PLAINTEXT_BYTES) {
        batch = [item];
        batchBytes = baseBytes + itemBytes;
      } else {
        batch = [];
        batchBytes = baseBytes;
      }
    }
  }
  if (batch.length > 0) {
    await sendEncryptedEnvelope(targetDeviceId, buildEnvelope(batch));
  }
};

const sendGroupSnapshotToPeer = async (
  state: RootState,
  targetDeviceId: string,
  groupId: GroupId,
  includeMessages: boolean,
): Promise<void> => {
  const gruppo = state.gruppi.perGruppo[groupId];
  if (!gruppo) return;
  const baseMeta = {
    kind: 'sync.snapshot_group' as const,
    groupId,
    nome: gruppo.nome,
    creatoreId: gruppo.creatoreId,
    stato: gruppo.stato,
    epocaCorrente: gruppo.epocaCorrente,
    certificatoMembro: gruppo.certificatoMembro,
    membri: gruppo.membri,
    invitatiInAttesa: gruppo.invitatiInAttesa,
    messaggi: [] as MessaggioGruppo[],
    silenziatoFinoA: gruppo.silenziatoFinoA ?? null,
    ...(gruppo.notificaMenzioniQuandoSilenziato !== undefined
      ? {
          notificaMenzioniQuandoSilenziato:
            gruppo.notificaMenzioniQuandoSilenziato,
        }
      : {}),
  };
  let metaSent = await sendEncryptedEnvelope(targetDeviceId, {
    ...baseMeta,
    revoche: gruppo.revoche,
  });
  if (!metaSent && Object.keys(gruppo.revoche).length > 0) {
    const sortedRevoche = Object.values(gruppo.revoche).sort(
      (a, b) => b.epoca - a.epoca,
    );
    const boundedRevoche: Record<TacitusId, RevocaGruppo> = {};
    for (const rev of sortedRevoche) {
      const next = { ...boundedRevoche, [rev.targetId]: rev };
      if (
        utf8ByteLength(JSON.stringify({ ...baseMeta, revoche: next })) >
        MAX_PLAINTEXT_BYTES
      ) {
        break;
      }
      boundedRevoche[rev.targetId] = rev;
    }
    metaSent = await sendEncryptedEnvelope(targetDeviceId, {
      ...baseMeta,
      revoche: boundedRevoche,
    });
  }
  if (metaSent && includeMessages && gruppo.messaggi.length > 0) {
    await sendChunkedItems(targetDeviceId, gruppo.messaggi, chunk => ({
      kind: 'sync.snapshot_group',
      groupId,
      nome: gruppo.nome,
      creatoreId: gruppo.creatoreId,
      messaggi: chunk,
    }));
  }
};

const sendFullSnapshotToPeer = async (
  getState: () => unknown,
  targetDeviceId: string,
): Promise<void> => {
  const initial = getState() as RootState;
  if (
    initial.identitaLocale.stato === 'pronta' &&
    initial.identitaLocale.nicknameUpdatedAt !== undefined
  ) {
    await sendEncryptedEnvelope(targetDeviceId, {
      kind: 'sync.snapshot_identity',
      nickname: initial.identitaLocale.identita.nickname,
      nicknameUpdatedAt: initial.identitaLocale.nicknameUpdatedAt,
    });
  }
  const contatti: SnapshotContactEntry[] = Object.values(
    initial.relazioni.contatti,
  ).map(c => ({
    tacitusId: c.tacitusId,
    nickname: c.nickname,
    ...(c.ricevutaRiconnessione
      ? { ricevutaRiconnessione: c.ricevutaRiconnessione }
      : {}),
    ...(initial.relazioni.relazioni[c.tacitusId]?.offlineCapable
      ? { offlineCapable: true }
      : {}),
  }));
  if (contatti.length > 0) {
    await sendChunkedItems(targetDeviceId, contatti, chunk => ({
      kind: 'sync.snapshot_contacts',
      contatti: chunk,
    }));
  }
  const convIds = Object.keys(
    (getState() as RootState).conversazioni.perContatto,
  ) as TacitusId[];
  for (const tacitusId of convIds) {
    const conv = (getState() as RootState).conversazioni.perContatto[tacitusId];
    if (!conv || conv.messaggi.length === 0) continue;
    await sendChunkedItems(targetDeviceId, conv.messaggi, chunk => ({
      kind: 'sync.snapshot_conv',
      tacitusId,
      messaggi: chunk,
    }));
  }
  const groupIds = Object.keys(
    (getState() as RootState).gruppi.perGruppo,
  ) as GroupId[];
  for (const groupId of groupIds) {
    await sendGroupSnapshotToPeer(
      getState() as RootState,
      targetDeviceId,
      groupId,
      true,
    );
  }
  const savedMessages = (getState() as RootState).messaggiSalvati.dati.messaggi;
  if (savedMessages.length > 0) {
    await sendChunkedItems(targetDeviceId, savedMessages, chunk => ({
      kind: 'sync.snapshot_saved',
      messaggi: chunk,
    }));
  }
};

const sendMigrationBundleToPeer = async (
  bundle: BundleMigrazione,
  targetDeviceId: string,
): Promise<void> => {
  if (bundle.contatti.length > 0) {
    await sendChunkedItems(targetDeviceId, bundle.contatti, chunk => ({
      kind: 'sync.migration_contacts',
      contatti: chunk,
    }));
  }
  for (const [tacitusId, messaggi] of Object.entries(
    bundle.conversazioni,
  ) as Array<[TacitusId, Messaggio[]]>) {
    await sendChunkedItems(targetDeviceId, messaggi, chunk => ({
      kind: 'sync.migration_conv',
      tacitusId,
      messaggi: chunk,
    }));
  }
  for (const groupId of Object.keys(bundle.gruppi) as GroupId[]) {
    const gruppo = bundle.gruppi[groupId];
    if (!gruppo) continue;
    await sendChunkedItems(targetDeviceId, gruppo.messaggi, chunk => ({
      kind: 'sync.migration_group',
      groupId,
      nome: gruppo.nome,
      creatoreId: gruppo.creatoreId,
      messaggi: chunk,
      ...(gruppo.mute !== undefined ? { silenziatoFinoA: gruppo.mute } : {}),
    }));
  }
  if (bundle.messaggiSalvati.length > 0) {
    await sendChunkedItems(targetDeviceId, bundle.messaggiSalvati, chunk => ({
      kind: 'sync.migration_saved',
      messaggi: chunk,
    }));
  }
  await sendEncryptedEnvelope(targetDeviceId, {
    kind: 'sync.migration_done',
    sorgenteTacitusId: bundle.sorgenteTacitusId,
    contatti: bundle.contatti,
  });
};

const extractGroupIdFromAction = (action: unknown): GroupId | undefined => {
  if (gruppoSciolto.match(action)) {
    return action.payload;
  }
  if (gruppoCreato.match(action)) {
    return action.payload.groupId;
  }
  if (
    statoGruppoApplicato.match(action) ||
    gruppoStatoCambiato.match(action) ||
    membroGruppoUscitoRicevuto.match(action) ||
    membroGruppoRimosso.match(action) ||
    membroGruppoRimossoLocalmente.match(action) ||
    invitoGruppoInviatoLocale.match(action) ||
    invitoGruppoAnnullatoLocalmente.match(action) ||
    invitoGruppoAnnullatoRicevuto.match(action) ||
    invitoGruppoAccettatoRicevuto.match(action) ||
    invitoGruppoRifiutatoRicevuto.match(action)
  ) {
    return action.payload.groupId;
  }
  return undefined;
};

const isSyncableLocalEvent = isAnyOf(
  messaggioInviato,
  messaggioRicevuto,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioSalvatoAggiunto,
  muteGruppoAggiornato,
  reazioneApplicata,
  reazioneGruppoApplicata,
  reazioneSalvataApplicata,
  conversazioneSelezionata,
  gruppoSelezionato,
  contattoAssociato,
  ricevutaRiconnessioneSalvata,
  contattoRimosso,
  contattoBloccato,
  contattoSbloccato,
  gruppoCreato,
  statoGruppoApplicato,
  membroGruppoRimosso,
  membroGruppoRimossoLocalmente,
  membroGruppoUscitoRicevuto,
  gruppoSciolto,
  gruppoStatoCambiato,
  gruppoEliminatoLocalmente,
  invitoGruppoInviatoLocale,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoAnnullatoRicevuto,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoRifiutatoRicevuto,
  nicknameLocaleAggiornato,
);

export const registerDispositiviSyncListeners = (
  startListening: StartListening,
): void => {
  const handshakeSentToPeer = new Set<string>();
  const lastRepliedPeerNonce = new Map<string, string>();
  const pendingHandshakes = new Map<string, SyncHandshakeMessage>();
  const migrationSendingToPeer = new Set<string>();
  const snapshotRequestedFromPeer = new Set<string>();
  const peerQueues = new Map<string, Promise<void>>();
  const lastReadCursorByScope = new Map<string, number>();
  let applyingRemoteSync = false;

  const applyRemoteNicknameUpdate = (
    dispatch: (action: { type: string; payload?: unknown }) => unknown,
    getState: () => unknown,
    rawNickname: string,
    aggiornatoIl: number,
  ) => {
    const latest = getState() as RootState;
    if (latest.identitaLocale.stato !== 'pronta') return;
    if (!Number.isSafeInteger(aggiornatoIl) || aggiornatoIl < 1) return;
    const currentUpdatedAt = latest.identitaLocale.nicknameUpdatedAt ?? 0;
    if (aggiornatoIl <= currentUpdatedAt) return;
    const normalized = normalizzaNickname(rawNickname);
    if (validaNickname(normalized)) return;
    dispatch(
      nicknameLocaleAggiornato({
        nickname: normalized,
        aggiornatoIl,
      }),
    );
    dispatch(
      nicknameProprioInGruppiAggiornato({
        tacitusId: latest.identitaLocale.identita.tacitusId,
        nickname: normalized,
      }),
    );
    try {
      const local = leggiIdentitaLocale();
      memorizzaIdentitaLocale({
        ...local,
        ...(local.identityNickname ? {} : { identityNickname: local.nickname }),
        nickname: normalized,
      });
    } catch {
      // Ignore if local identity is not mounted in unit test.
    }
    void updateStoredIdentityNickname(normalized).catch(() => undefined);
  };

  const enqueuePeerTask = (
    peerDeviceId: string,
    task: () => Promise<void>,
  ): Promise<void> => {
    const previous = peerQueues.get(peerDeviceId) ?? Promise.resolve();
    const next = previous.then(task, task);
    const cleaned = next
      .catch(() => undefined)
      .finally(() => {
        if (peerQueues.get(peerDeviceId) === cleaned) {
          peerQueues.delete(peerDeviceId);
        }
      });
    peerQueues.set(peerDeviceId, cleaned);
    return next;
  };

  const resetSyncSessionState = (preserveReplayHistory: boolean) => {
    handshakeSentToPeer.clear();
    lastRepliedPeerNonce.clear();
    pendingHandshakes.clear();
    migrationSendingToPeer.clear();
    snapshotRequestedFromPeer.clear();
    peerQueues.clear();
    if (preserveReplayHistory) {
      resetDeviceSyncSession();
    } else {
      lastReadCursorByScope.clear();
      resetDeviceSyncCrypto();
    }
  };

  const initiateHandshakeWithPeer = async (
    state: RootState,
    peerDeviceId: string,
    force = false,
  ) => {
    if (state.connessioneRelay !== 'online') return;
    if (state.identitaLocale.stato !== 'pronta') return;
    if (!state.dispositivi.deviceIdLocale) return;
    if (!force && handshakeSentToPeer.has(peerDeviceId)) return;
    try {
      const localIdentity = leggiIdentitaLocale();
      const handshake = await createSignedSyncHandshake(
        localIdentity,
        state.dispositivi.deviceIdLocale,
        peerDeviceId,
      );
      handshakeSentToPeer.add(peerDeviceId);
      leggiRelay().inviaSyncDispositivo?.(
        'handshake',
        JSON.stringify(handshake),
        peerDeviceId,
      );
    } catch {
      handshakeSentToPeer.delete(peerDeviceId);
    }
  };

  const runPostHandshakeSync = async (
    getState: () => unknown,
    peerDeviceId: string,
  ) => {
    const state = getState() as RootState;
    if (state.connessioneRelay !== 'online') return;
    if (state.identitaLocale.stato !== 'pronta') return;
    const localIdentity = readLocalIdentitySafe();
    if (!localIdentity) return;

    if (!migrationSendingToPeer.has(peerDeviceId)) {
      try {
        const pendingMigration = await loadPendingMigration(
          localIdentity,
        ).catch(() => undefined);
        if (pendingMigration) {
          migrationSendingToPeer.add(peerDeviceId);
          await sendMigrationBundleToPeer(pendingMigration, peerDeviceId);
        }
      } catch {
        // Ignore storage read failure; normal sync continues.
      }
    }

    const latest = getState() as RootState;
    await sendEncryptedEnvelope(peerDeviceId, {
      kind: 'sync.vector',
      vector: latest.dispositivi.vettoreSync,
    });

    if (
      Object.keys(latest.dispositivi.vettoreSync).length === 0 &&
      !snapshotRequestedFromPeer.has(peerDeviceId)
    ) {
      snapshotRequestedFromPeer.add(peerDeviceId);
      await sendEncryptedEnvelope(peerDeviceId, {
        kind: 'sync.snapshot_request',
      });
    }
  };

  const processPeerHandshake = async (
    getState: () => unknown,
    fromDeviceId: string,
    handshake: SyncHandshakeMessage,
  ): Promise<boolean> => {
    const state = getState() as RootState;
    if (state.identitaLocale.stato !== 'pronta') return false;
    if (
      state.dispositivi.revoche.some(r => r.targetDeviceId === fromDeviceId)
    ) {
      pendingHandshakes.delete(fromDeviceId);
      return false;
    }
    const localIdentity = readLocalIdentitySafe();
    if (!localIdentity) return false;
    const peerDevice = state.dispositivi.dispositivi.find(
      d => d.deviceId === fromDeviceId,
    );
    const hadPeerKeyBefore = Boolean(getPeerSyncKey(fromDeviceId));
    try {
      await verifyAndEstablishPeerSyncKey({
        tacitusId: state.identitaLocale.identita.tacitusId,
        localDeviceId: state.dispositivi.deviceIdLocale,
        peerDeviceId: fromDeviceId,
        peerIdentityPublicKeyB64: toBase64Url(localIdentity.publicKey),
        fallbackPeerPublicKeyB64: peerDevice?.devicePublicKey,
        handshake,
      });
    } catch {
      if (!peerDevice) {
        pendingHandshakes.set(fromDeviceId, handshake);
        try {
          leggiRelay().elencaDispositivi?.();
        } catch {
          // Ignore if disconnected.
        }
      }
      return false;
    }
    pendingHandshakes.delete(fromDeviceId);
    if (!peerDevice) {
      try {
        leggiRelay().elencaDispositivi?.();
      } catch {
        // Best-effort device directory refresh.
      }
    }
    if (!handshakeSentToPeer.has(fromDeviceId)) {
      await initiateHandshakeWithPeer(state, fromDeviceId, false);
    } else if (
      hadPeerKeyBefore &&
      lastRepliedPeerNonce.get(fromDeviceId) !== handshake.handshakeNonce
    ) {
      lastRepliedPeerNonce.set(fromDeviceId, handshake.handshakeNonce);
      await initiateHandshakeWithPeer(state, fromDeviceId, true);
    }
    await runPostHandshakeSync(getState, fromDeviceId);
    return true;
  };

  startListening({
    actionCreator: relayDisconnesso,
    effect: () => {
      resetSyncSessionState(true);
    },
  });

  startListening({
    matcher: isAnyOf(statoApplicazioneBloccato, statoDispositiviResettato),
    effect: () => {
      resetSyncSessionState(false);
    },
  });

  startListening({
    actionCreator: codaDrenata,
    effect: (_action, { getState }) => {
      const state = getState() as RootState;
      if (state.identitaLocale.stato !== 'pronta') return;
      try {
        leggiRelay().elencaDispositivi?.();
      } catch {
        // Best-effort device directory refresh.
      }
    },
  });

  startListening({
    actionCreator: sincronizzazioneManualeRichiesta,
    effect: async (_action, { dispatch, getState }) => {
      const state = getState() as RootState;
      if (state.connessioneRelay !== 'online') return;
      try {
        leggiRelay().elencaDispositivi?.();
      } catch {
        return;
      }
      const siblings = getOnlineSiblingDevices(state);
      for (const peer of siblings) {
        if (getPeerSyncKey(peer.deviceId)) {
          await runPostHandshakeSync(getState, peer.deviceId);
        } else {
          await initiateHandshakeWithPeer(state, peer.deviceId, true);
        }
      }
      dispatch(
        avvisoMostrato(
          siblings.length > 0
            ? 'Sincronizzazione avviata con gli altri dispositivi online.'
            : 'Nessun altro dispositivo online al momento.',
        ),
      );
    },
  });

  startListening({
    matcher: isAnyOf(statoDispositiviAggiornato, presenzaDispositivoAggiornata),
    effect: async (action, { getState }) => {
      const state = getState() as RootState;
      if (presenzaDispositivoAggiornata.match(action)) {
        const peerDeviceId = action.payload.deviceId;
        if (peerDeviceId === state.dispositivi.deviceIdLocale) {
          return;
        }
        await enqueuePeerTask(peerDeviceId, async () => {
          const latest = getState() as RootState;
          if (action.payload.online) {
            const known = latest.dispositivi.dispositivi.some(
              d => d.deviceId === peerDeviceId,
            );
            if (!known) {
              try {
                leggiRelay().elencaDispositivi?.();
              } catch {
                // Ignore.
              }
            }
            deletePeerSyncKey(peerDeviceId);
            handshakeSentToPeer.delete(peerDeviceId);
            snapshotRequestedFromPeer.delete(peerDeviceId);
            await initiateHandshakeWithPeer(latest, peerDeviceId, true);
          } else {
            deletePeerSyncKey(peerDeviceId);
            handshakeSentToPeer.delete(peerDeviceId);
            migrationSendingToPeer.delete(peerDeviceId);
            snapshotRequestedFromPeer.delete(peerDeviceId);
          }
        });
        return;
      }

      for (const device of state.dispositivi.dispositivi) {
        if (device.deviceId === state.dispositivi.deviceIdLocale) continue;
        if (!device.online) {
          await enqueuePeerTask(device.deviceId, async () => {
            deletePeerSyncKey(device.deviceId);
            handshakeSentToPeer.delete(device.deviceId);
            migrationSendingToPeer.delete(device.deviceId);
            snapshotRequestedFromPeer.delete(device.deviceId);
          });
        }
      }

      const syncedInPending = new Set<string>();
      for (const [fromId, pending] of [...pendingHandshakes.entries()]) {
        const completed = await enqueuePeerTask(fromId, async () => {
          const ok = await processPeerHandshake(getState, fromId, pending);
          if (ok) syncedInPending.add(fromId);
        }).then(
          () => syncedInPending.has(fromId),
          () => false,
        );
        if (completed) syncedInPending.add(fromId);
      }

      const latestState = getState() as RootState;
      for (const peer of getOnlineSiblingDevices(latestState)) {
        if (syncedInPending.has(peer.deviceId)) continue;
        await enqueuePeerTask(peer.deviceId, async () => {
          const current = getState() as RootState;
          if (getPeerSyncKey(peer.deviceId)) {
            await runPostHandshakeSync(getState, peer.deviceId);
          } else {
            await initiateHandshakeWithPeer(current, peer.deviceId, false);
          }
        });
      }
    },
  });

  startListening({
    matcher: isSyncableLocalEvent,
    effect: async (action, { dispatch, getOriginalState, getState }) => {
      if (applyingRemoteSync) return;
      const state = getState() as RootState;
      if (state.identitaLocale.stato !== 'pronta') return;
      if (!state.dispositivi?.deviceIdLocale) return;

      let op: OperazioneSync | undefined;
      if (messaggioInviato.match(action) || messaggioRicevuto.match(action)) {
        op = {
          kind: 'messaggio.contatto',
          contattoId: action.payload.tacitusId,
          messaggio: action.payload.messaggio,
        };
      } else if (
        messaggioGruppoInviato.match(action) ||
        messaggioGruppoRicevuto.match(action)
      ) {
        op = {
          kind: 'messaggio.gruppo',
          groupId: action.payload.groupId,
          messaggio: action.payload.messaggio,
        };
      } else if (messaggioSalvatoAggiunto.match(action)) {
        op = {
          kind: 'messaggio.salvato',
          messaggio: action.payload,
        };
      } else if (muteGruppoAggiornato.match(action)) {
        op = {
          kind: 'gruppo.mute',
          groupId: action.payload.groupId,
          silenziatoFinoA: action.payload.silenziatoFinoA,
          notificaMenzioniQuandoSilenziato:
            action.payload.notificaMenzioniQuandoSilenziato,
        };
      } else if (reazioneApplicata.match(action)) {
        op = {
          kind: 'reazione.imposta',
          scopeKind: 'contatto',
          scopeId: action.payload.tacitusId,
          targetMessageId: action.payload.targetMessageId,
          autoreId: action.payload.autoreId,
          emoji: action.payload.emoji,
        };
      } else if (reazioneGruppoApplicata.match(action)) {
        op = {
          kind: 'reazione.imposta',
          scopeKind: 'gruppo',
          scopeId: action.payload.groupId,
          targetMessageId: action.payload.targetMessageId,
          autoreId: action.payload.autoreId,
          emoji: action.payload.emoji,
        };
      } else if (reazioneSalvataApplicata.match(action)) {
        op = {
          kind: 'reazione.imposta',
          scopeKind: 'salvati',
          scopeId: 'salvati',
          targetMessageId: action.payload.targetMessageId,
          autoreId: action.payload.autoreId,
          emoji: action.payload.emoji,
        };
      } else if (conversazioneSelezionata.match(action)) {
        if (!action.payload) return;
        const prevConv = (getOriginalState() as RootState).conversazioni
          .perContatto[action.payload];
        const conv = state.conversazioni.perContatto[action.payload];
        if (!conv || conv.messaggi.length === 0) return;
        let maxCreatedAt = 0;
        for (let i = 0; i < conv.messaggi.length; i += 1) {
          const ts = conv.messaggi[i].creatoIl;
          if (ts > maxCreatedAt) maxCreatedAt = ts;
        }
        if (!maxCreatedAt) return;
        const scopeKey = `contatto:${action.payload}`;
        const prevCursor = lastReadCursorByScope.get(scopeKey) ?? 0;
        const hadUnread = (prevConv?.nonLetti ?? 0) > 0;
        if (!hadUnread && maxCreatedAt <= prevCursor) return;
        if (!hadUnread && prevCursor === 0) {
          lastReadCursorByScope.set(scopeKey, maxCreatedAt);
          return;
        }
        lastReadCursorByScope.set(scopeKey, Math.max(prevCursor, maxCreatedAt));
        op = {
          kind: 'lettura.avanza',
          scopeKind: 'contatto',
          scopeId: action.payload,
          lettoFinoA: maxCreatedAt,
        };
      } else if (gruppoSelezionato.match(action)) {
        if (!action.payload) return;
        const prevGruppo = (getOriginalState() as RootState).gruppi.perGruppo[
          action.payload
        ];
        const gruppo = state.gruppi.perGruppo[action.payload];
        if (!gruppo || gruppo.messaggi.length === 0) return;
        let maxCreatedAt = 0;
        for (let i = 0; i < gruppo.messaggi.length; i += 1) {
          const ts = gruppo.messaggi[i].creatoIl;
          if (ts > maxCreatedAt) maxCreatedAt = ts;
        }
        if (!maxCreatedAt) return;
        const scopeKey = `gruppo:${action.payload}`;
        const prevCursor = lastReadCursorByScope.get(scopeKey) ?? 0;
        const hadUnread = (prevGruppo?.nonLetti ?? 0) > 0;
        if (!hadUnread && maxCreatedAt <= prevCursor) return;
        if (!hadUnread && prevCursor === 0) {
          lastReadCursorByScope.set(scopeKey, maxCreatedAt);
          return;
        }
        lastReadCursorByScope.set(scopeKey, Math.max(prevCursor, maxCreatedAt));
        op = {
          kind: 'lettura.avanza',
          scopeKind: 'gruppo',
          scopeId: action.payload,
          lettoFinoA: maxCreatedAt,
        };
      } else if (
        contattoAssociato.match(action) ||
        ricevutaRiconnessioneSalvata.match(action)
      ) {
        const contatto = state.relazioni.contatti[action.payload.tacitusId];
        const relazione = state.relazioni.relazioni[action.payload.tacitusId];
        if (!contatto || !relazione) return;
        op = {
          kind: 'relazione.imposta',
          contatto,
          relazione,
        };
      } else if (contattoRimosso.match(action)) {
        op = {
          kind: 'contatto.rimuovi',
          contattoId: action.payload,
        };
      } else if (contattoBloccato.match(action)) {
        op = {
          kind: 'contatto.blocco',
          contattoId: action.payload,
          bloccato: true,
        };
      } else if (contattoSbloccato.match(action)) {
        op = {
          kind: 'contatto.blocco',
          contattoId: action.payload,
          bloccato: false,
        };
      } else if (gruppoEliminatoLocalmente.match(action)) {
        op = {
          kind: 'gruppo.rimosso',
          groupId: action.payload,
          motivo: 'eliminato',
        };
      } else if (nicknameLocaleAggiornato.match(action)) {
        if (
          typeof action.payload !== 'object' ||
          action.payload.aggiornatoIl === undefined
        ) {
          return;
        }
        const { aggiornatoIl, nickname } = action.payload;
        const alreadyQueued = state.dispositivi.logSync.some(
          entry =>
            entry.op.kind === 'identita.nickname' &&
            entry.op.aggiornatoIl >= aggiornatoIl &&
            entry.op.nickname === nickname,
        );
        if (alreadyQueued) return;
        op = {
          kind: 'identita.nickname',
          nickname,
          aggiornatoIl,
        };
      } else {
        const groupId = extractGroupIdFromAction(action);
        const gruppo = groupId ? state.gruppi.perGruppo[groupId] : undefined;
        if (!groupId || !gruppo) return;
        op = {
          kind: 'gruppo.stato',
          groupId,
          nome: gruppo.nome,
          creatoreId: gruppo.creatoreId,
          stato: gruppo.stato,
          epocaCorrente: gruppo.epocaCorrente,
          certificatoMembro: gruppo.certificatoMembro,
          membri: gruppo.membri,
          invitatiInAttesa: gruppo.invitatiInAttesa,
          revoche: gruppo.revoche,
          ...(gruppo.silenziatoFinoA !== undefined
            ? { silenziatoFinoA: gruppo.silenziatoFinoA }
            : {}),
          ...(gruppo.notificaMenzioniQuandoSilenziato !== undefined
            ? {
                notificaMenzioniQuandoSilenziato:
                  gruppo.notificaMenzioniQuandoSilenziato,
              }
            : {}),
        };
      }

      if (!op) return;
      dispatch(operazioneSyncLocaleAccodata({ op, nowMs: Date.now() }));
      const nextState = getState() as RootState;
      const latest = nextState.dispositivi.logSync.at(-1);
      if (!latest) return;
      for (const peer of getOnlineSiblingDevices(nextState)) {
        await enqueuePeerTask(peer.deviceId, async () => {
          await sendEncryptedEnvelope(peer.deviceId, {
            kind: 'sync.delta',
            entries: [latest],
          });
        });
      }
    },
  });

  startListening({
    actionCreator: syncDispositivoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      void enqueuePeerTask(payload.fromDeviceId, async () => {
        if (payload.syncKind === 'handshake') {
          const handshake = parseSyncHandshake(payload.body);
          if (!handshake) return;
          await processPeerHandshake(getState, payload.fromDeviceId, handshake);
          return;
        }
        if (payload.syncKind !== 'delta') return;

        const peerKey = getPeerSyncKey(payload.fromDeviceId);
        if (!peerKey) {
          const state = getState() as RootState;
          await initiateHandshakeWithPeer(state, payload.fromDeviceId, true);
          return;
        }

        let decrypted: unknown;
        try {
          decrypted = await decryptSyncPayload(peerKey, payload.body);
        } catch {
          return;
        }
        const envelope = parseDecryptedEnvelope(decrypted);
        if (!envelope) return;

        const state = getState() as RootState;
        const ownId =
          state.identitaLocale.stato === 'pronta'
            ? state.identitaLocale.identita.tacitusId
            : undefined;

        switch (envelope.kind) {
          case 'sync.vector': {
            if (
              haGapLogSyncPerPeer({
                logLocale: state.dispositivi.logSync,
                vettoreLocale: state.dispositivi.vettoreSync,
                vettoreRemoto: envelope.vector,
                minSeqPerOrigine: state.dispositivi.minSeqPerOrigine,
              })
            ) {
              await sendFullSnapshotToPeer(getState, payload.fromDeviceId);
              return;
            }
            const missing = calcolaDeltaMancante(
              state.dispositivi.logSync,
              envelope.vector,
            );
            await sendChunkedItems(payload.fromDeviceId, missing, entries => ({
              kind: 'sync.delta',
              entries,
            }));
            return;
          }
          case 'sync.snapshot_request': {
            await sendFullSnapshotToPeer(getState, payload.fromDeviceId);
            return;
          }
          case 'sync.snapshot_identity': {
            applyingRemoteSync = true;
            try {
              applyRemoteNicknameUpdate(
                dispatch,
                getState,
                envelope.nickname,
                envelope.nicknameUpdatedAt,
              );
            } finally {
              applyingRemoteSync = false;
            }
            return;
          }
          case 'sync.snapshot_contacts':
          case 'sync.migration_contacts': {
            applyingRemoteSync = true;
            try {
              const simpleContacts: ContattoMigrazione[] = [];
              for (const entry of envelope.contatti) {
                if (
                  'ricevutaRiconnessione' in entry &&
                  entry.ricevutaRiconnessione
                ) {
                  dispatch(
                    relazioneSincronizzataApplicata({
                      contatto: {
                        tacitusId: entry.tacitusId,
                        nickname: entry.nickname,
                        ricevutaRiconnessione: entry.ricevutaRiconnessione,
                      },
                      relazione: {
                        tacitusId: entry.tacitusId,
                        stato: 'da-riattivare',
                        ...(entry.offlineCapable
                          ? { offlineCapable: true }
                          : {}),
                      },
                    }),
                  );
                  dispatch(
                    messaggiConversazioneUniti({
                      tacitusId: entry.tacitusId,
                      messaggi: [],
                    }),
                  );
                } else {
                  simpleContacts.push({
                    tacitusId: entry.tacitusId,
                    nickname: entry.nickname,
                  });
                }
              }
              if (simpleContacts.length > 0) {
                dispatch(contattiSincronizzatiUniti(simpleContacts));
              }
            } finally {
              applyingRemoteSync = false;
            }
            return;
          }
          case 'sync.snapshot_conv':
          case 'sync.migration_conv': {
            applyingRemoteSync = true;
            try {
              dispatch(
                messaggiConversazioneUniti({
                  tacitusId: envelope.tacitusId,
                  messaggi: envelope.messaggi,
                }),
              );
            } finally {
              applyingRemoteSync = false;
            }
            return;
          }
          case 'sync.snapshot_group': {
            const existing = state.gruppi.perGruppo[envelope.groupId];
            const wasActive = existing?.stato === 'attivo';
            const verified =
              ownId && envelope.certificatoMembro
                ? verifyRecoveredGroupPayload({
                    groupId: envelope.groupId,
                    nome: envelope.nome,
                    creatoreId: envelope.creatoreId,
                    ownId,
                    cert: envelope.certificatoMembro,
                    existingRevoche: existing?.revoche ?? {},
                    incomingRevoche: envelope.revoche,
                  })
                : undefined;
            const archivedState =
              envelope.stato === 'eliminato' || envelope.stato === 'rimosso';
            const hasAuthoritativeMeta = Boolean(verified) || archivedState;
            const effectiveStato: StatoGruppo | undefined = verified
              ? 'attivo'
              : archivedState
                ? envelope.stato
                : undefined;

            applyingRemoteSync = true;
            try {
              dispatch(
                gruppoSincronizzatoUnito({
                  groupId: envelope.groupId,
                  nome: verified?.nome ?? envelope.nome,
                  creatoreId: envelope.creatoreId,
                  autorevole: hasAuthoritativeMeta,
                  ...(effectiveStato !== undefined
                    ? { stato: effectiveStato }
                    : {}),
                  ...(envelope.epocaCorrente !== undefined
                    ? { epocaCorrente: envelope.epocaCorrente }
                    : {}),
                  ...(envelope.certificatoMembro !== undefined
                    ? { certificatoMembro: envelope.certificatoMembro }
                    : {}),
                  ...(verified
                    ? {
                        membri: sanitizeRecoveredMembers(
                          existing?.membri ?? {},
                          envelope.membri,
                        ),
                      }
                    : envelope.membri !== undefined
                      ? { membri: envelope.membri }
                      : {}),
                  ...(envelope.invitatiInAttesa !== undefined
                    ? { invitatiInAttesa: envelope.invitatiInAttesa }
                    : {}),
                  ...(verified
                    ? { revoche: verified.mergedRevoche }
                    : envelope.revoche !== undefined
                      ? { revoche: envelope.revoche }
                      : {}),
                  messaggi: envelope.messaggi,
                  ...(envelope.silenziatoFinoA !== undefined
                    ? { silenziatoFinoA: envelope.silenziatoFinoA }
                    : {}),
                  ...(envelope.notificaMenzioniQuandoSilenziato !== undefined
                    ? {
                        notificaMenzioniQuandoSilenziato:
                          envelope.notificaMenzioniQuandoSilenziato,
                      }
                    : {}),
                }),
              );
            } finally {
              applyingRemoteSync = false;
            }
            if (!wasActive && verified) {
              dispatch(gruppoRecuperatoDaSync(envelope.groupId));
            }
            return;
          }
          case 'sync.migration_group': {
            applyingRemoteSync = true;
            try {
              dispatch(
                gruppoSincronizzatoUnito({
                  groupId: envelope.groupId,
                  nome: envelope.nome,
                  creatoreId: envelope.creatoreId,
                  autorevole: false,
                  messaggi: envelope.messaggi,
                  ...(envelope.silenziatoFinoA !== undefined
                    ? { silenziatoFinoA: envelope.silenziatoFinoA }
                    : {}),
                }),
              );
            } finally {
              applyingRemoteSync = false;
            }
            return;
          }
          case 'sync.snapshot_saved':
          case 'sync.migration_saved': {
            applyingRemoteSync = true;
            try {
              dispatch(messaggiSalvatiUniti(envelope.messaggi));
            } finally {
              applyingRemoteSync = false;
            }
            return;
          }
          case 'sync.migration_done': {
            if (!ownId) return;
            const daRichiedere = calcolaContattiDaRichiedere(
              state.relazioni.contatti,
              state.relazioni.blocchi,
              ownId,
              { contatti: envelope.contatti },
              state.relazioni.relazioni,
            ).filter(targetId => !state.relazioni.intenti[targetId]);
            applyingRemoteSync = true;
            try {
              dispatch(contattiSincronizzatiUniti(envelope.contatti));
            } finally {
              applyingRemoteSync = false;
            }
            for (const targetId of daRichiedere) {
              try {
                const nonce = solveContactRequestPow(ownId, targetId);
                leggiRelay().inviaRichiestaContatto(targetId, nonce);
              } catch {
                // Best-effort contact request for migrated-only contacts.
              }
            }
            await sendEncryptedEnvelope(payload.fromDeviceId, {
              kind: 'sync.migration_ack',
            });
            await sendFullSnapshotToPeer(getState, payload.fromDeviceId);
            dispatch(
              avvisoMostrato(
                daRichiedere.length > 0
                  ? `Chat unite. Inviata richiesta di contatto a ${daRichiedere.length} ${daRichiedere.length === 1 ? 'nuovo contatto' : 'nuovi contatti'}.`
                  : 'Chat unite e sincronizzate.',
              ),
            );
            return;
          }
          case 'sync.migration_ack': {
            migrationSendingToPeer.delete(payload.fromDeviceId);
            await deletePendingMigration().catch(() => undefined);
            dispatch(
              avvisoMostrato(
                'Unione completata: entrambi i dispositivi ora usano lo stesso Tacitus ID.',
              ),
            );
            return;
          }
          case 'sync.delta': {
            const merged = applicaDeltaIdempotente(
              state.dispositivi.logSync,
              state.dispositivi.vettoreSync,
              envelope.entries,
              state.dispositivi.minSeqPerOrigine,
            );
            const { nuoviEventi } = merged;
            if (nuoviEventi.length === 0) return;

            dispatch(
              deltaSyncRemotoApplicato({
                delta: nuoviEventi,
                nowMs: Date.now(),
                precomputed: merged,
              }),
            );

            const recoveredGroups: GroupId[] = [];
            applyingRemoteSync = true;
            try {
              for (const entry of nuoviEventi) {
                const { op } = entry;
                if (op.kind === 'messaggio.contatto') {
                  dispatch(
                    messaggiConversazioneUniti({
                      tacitusId: op.contattoId,
                      messaggi: [op.messaggio],
                    }),
                  );
                } else if (op.kind === 'messaggio.gruppo') {
                  const latest = getState() as RootState;
                  const existingGroup = latest.gruppi.perGruppo[op.groupId];
                  if (existingGroup) {
                    dispatch(
                      gruppoSincronizzatoUnito({
                        groupId: op.groupId,
                        nome: existingGroup.nome,
                        creatoreId: existingGroup.creatoreId,
                        autorevole: false,
                        messaggi: [op.messaggio],
                        incrementaNonLetti: true,
                      }),
                    );
                  }
                } else if (op.kind === 'messaggio.salvato') {
                  dispatch(messaggiSalvatiUniti([op.messaggio]));
                } else if (op.kind === 'gruppo.mute') {
                  dispatch(
                    muteGruppoSincronizzatoApplicato({
                      groupId: op.groupId,
                      silenziatoFinoA: op.silenziatoFinoA,
                      notificaMenzioniQuandoSilenziato:
                        op.notificaMenzioniQuandoSilenziato,
                    }),
                  );
                } else if (op.kind === 'reazione.imposta') {
                  if (op.scopeKind === 'contatto') {
                    dispatch(
                      reazioneSincronizzataApplicata({
                        tacitusId: op.scopeId as TacitusId,
                        targetMessageId: op.targetMessageId,
                        autoreId: op.autoreId,
                        emoji: op.emoji,
                      }),
                    );
                  } else if (op.scopeKind === 'gruppo') {
                    dispatch(
                      reazioneGruppoSincronizzataApplicata({
                        groupId: op.scopeId as GroupId,
                        targetMessageId: op.targetMessageId,
                        autoreId: op.autoreId,
                        emoji: op.emoji,
                      }),
                    );
                  } else if (op.scopeKind === 'salvati') {
                    dispatch(
                      reazioneSalvataSincronizzataApplicata({
                        targetMessageId: op.targetMessageId,
                        autoreId: op.autoreId,
                        emoji: op.emoji,
                      }),
                    );
                  }
                } else if (op.kind === 'lettura.avanza') {
                  const scopeKey = `${op.scopeKind}:${op.scopeId}`;
                  const prevCursor = lastReadCursorByScope.get(scopeKey) ?? 0;
                  if (op.lettoFinoA > prevCursor) {
                    lastReadCursorByScope.set(scopeKey, op.lettoFinoA);
                  }
                  if (op.scopeKind === 'contatto') {
                    dispatch(
                      letturaConversazioneSincronizzata({
                        tacitusId: op.scopeId as TacitusId,
                        lettoFinoA: op.lettoFinoA,
                      }),
                    );
                  } else if (op.scopeKind === 'gruppo') {
                    dispatch(
                      letturaGruppoSincronizzata({
                        groupId: op.scopeId as GroupId,
                        lettoFinoA: op.lettoFinoA,
                      }),
                    );
                  }
                } else if (op.kind === 'relazione.imposta') {
                  dispatch(
                    relazioneSincronizzataApplicata({
                      contatto: op.contatto,
                      relazione: op.relazione,
                    }),
                  );
                  dispatch(
                    messaggiConversazioneUniti({
                      tacitusId: op.contatto.tacitusId,
                      messaggi: [],
                    }),
                  );
                  if (
                    op.contatto.ricevutaRiconnessione &&
                    (getState() as RootState).connessioneRelay === 'online'
                  ) {
                    try {
                      leggiRelay().sincronizzaRiconnessioni([
                        {
                          tacitusId: op.contatto.tacitusId,
                          nickname: op.contatto.ricevutaRiconnessione.nickname,
                          publicKey:
                            op.contatto.ricevutaRiconnessione.publicKey,
                          signature:
                            op.contatto.ricevutaRiconnessione.signature,
                        },
                      ]);
                    } catch {
                      // Best effort reconnect receipt sync.
                    }
                  }
                } else if (op.kind === 'contatto.rimuovi') {
                  if (
                    (getState() as RootState).relazioni.contatti[op.contattoId]
                  ) {
                    dispatch(contattoRimosso(op.contattoId));
                  }
                } else if (op.kind === 'contatto.blocco') {
                  if (op.bloccato) {
                    dispatch(contattoBloccato(op.contattoId));
                  } else {
                    dispatch(contattoSbloccato(op.contattoId));
                  }
                } else if (op.kind === 'gruppo.stato') {
                  const latest = getState() as RootState;
                  const existingGroup = latest.gruppi.perGruppo[op.groupId];
                  const wasActive = existingGroup?.stato === 'attivo';
                  const verified = ownId
                    ? verifyRecoveredGroupPayload({
                        groupId: op.groupId,
                        nome: op.nome,
                        creatoreId: op.creatoreId,
                        ownId,
                        cert: op.certificatoMembro,
                        existingRevoche: existingGroup?.revoche ?? {},
                        incomingRevoche: op.revoche,
                      })
                    : undefined;
                  const isArchived =
                    op.stato === 'eliminato' || op.stato === 'rimosso';
                  const effectiveStato: StatoGruppo =
                    op.stato === 'attivo' && verified
                      ? 'attivo'
                      : isArchived
                        ? op.stato
                        : 'rimosso';
                  dispatch(
                    gruppoSincronizzatoUnito({
                      groupId: op.groupId,
                      nome: verified?.nome ?? op.nome,
                      creatoreId: op.creatoreId,
                      autorevole: Boolean(verified) || isArchived,
                      stato: effectiveStato,
                      epocaCorrente: op.epocaCorrente,
                      certificatoMembro: op.certificatoMembro,
                      membri: verified
                        ? sanitizeRecoveredMembers(
                            existingGroup?.membri ?? {},
                            op.membri,
                          )
                        : op.membri,
                      invitatiInAttesa: op.invitatiInAttesa,
                      revoche: verified ? verified.mergedRevoche : op.revoche,
                      messaggi: [],
                      silenziatoFinoA: op.silenziatoFinoA ?? null,
                      ...(op.notificaMenzioniQuandoSilenziato !== undefined
                        ? {
                            notificaMenzioniQuandoSilenziato:
                              op.notificaMenzioniQuandoSilenziato,
                          }
                        : {}),
                    }),
                  );
                  if (!wasActive && effectiveStato === 'attivo' && verified) {
                    recoveredGroups.push(op.groupId);
                  }
                } else if (op.kind === 'gruppo.rimosso') {
                  const latest = getState() as RootState;
                  if (latest.gruppi.perGruppo[op.groupId]) {
                    if (op.motivo === 'eliminato') {
                      dispatch(gruppoEliminatoLocalmente(op.groupId));
                    } else {
                      dispatch(
                        gruppoStatoCambiato({
                          groupId: op.groupId,
                          stato: 'rimosso',
                        }),
                      );
                    }
                  }
                } else if (op.kind === 'identita.nickname') {
                  applyRemoteNicknameUpdate(
                    dispatch,
                    getState,
                    op.nickname,
                    op.aggiornatoIl,
                  );
                }
              }
            } finally {
              applyingRemoteSync = false;
            }
            for (const groupId of recoveredGroups) {
              dispatch(gruppoRecuperatoDaSync(groupId));
            }
            return;
          }
        }
      });
    },
  });
};

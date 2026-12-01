import { isAnyOf } from '@reduxjs/toolkit';
import {
  IdentityDocument,
  solveContactRequestPow,
  verifyGroupMember,
  verifyGroupRevoke,
} from '../../generated/tacitus_protocol';
import {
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
  isValidReplyMessageId,
  MAX_MESSAGE_LENGTH,
  type ContattoCondiviso,
  type Messaggio,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import {
  calcolaContattiDaRichiedere,
  type BundleMigrazione,
  type ContattoMigrazione,
} from '../../domain/mergeIdentita';
import {
  applicaDeltaIdempotente,
  calcolaDeltaMancante,
  PRIMARY_DEVICE_ID,
  type EventoLogSync,
  type OperazioneSync,
  type VettoreStatoSync,
} from '../../domain/sincronizzazioneDispositivi';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import { fromBase64Url } from '../../infrastructure/encoding/base64Url';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import type { LocalIdentity } from '../../infrastructure/identity/identityProvider';
import { serializeContenutoMessaggio } from '../../infrastructure/messaging/contenutiMessaggio';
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
  verifyAndEstablishPeerSyncKey,
  type SyncHandshakeMessage,
} from '../../infrastructure/security/deviceSyncCrypto';
import { generaMessaggioId } from '../../infrastructure/secure-session/sessioniSicure';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';
import {
  bozzaAggiornata,
  messaggiConversazioneUniti,
  reazioneSincronizzataApplicata,
  rispostaImpostata,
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
  erroreGruppoRelayRicevuto,
  gruppoRecuperatoDaSync,
  gruppoSciolto,
  invioContattoCondivisoGruppoRemotoDispositivoRichiesto,
  invioContattoCondivisoRemotoDispositivoRichiesto,
  invioRemotoDispositivoRichiesto,
  invioRemotoGruppoDispositivoRichiesto,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoAnnullatoRicevuto,
  invitoGruppoRifiutatoRicevuto,
  membroGruppoOfflineRicevuto,
  membroGruppoOnlineRicevuto,
  membroGruppoRimosso,
  membroGruppoUscitoRicevuto,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioRicevuto,
  reazioneApplicata,
  reazioneGruppoApplicata,
  reazioneGruppoRemotaDispositivoRichiesta,
  reazioneRemotaDispositivoRichiesta,
  relayDisconnesso,
  sessioneSicuraAzzerata,
  sessioneSicuraStabilita,
  sincronizzazioneManualeRichiesta,
  statoApplicazioneBloccato,
  statoGruppoApplicato,
  syncDispositivoRicevuto,
} from '../store/eventi';
import { avvisoMostrato, erroreMostrato } from '../store/feedbackSlice';
import {
  bozzaGruppoAggiornata,
  gruppoCreato,
  gruppoEliminatoLocalmente,
  gruppoSincronizzatoUnito,
  gruppoStatoCambiato,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoInviatoLocale,
  membroGruppoRimossoLocalmente,
  muteGruppoAggiornato,
  muteGruppoSincronizzatoApplicato,
  presenzeGruppiAzzerate,
  prontezzaGruppoCambiata,
  reazioneGruppoSincronizzataApplicata,
  rispostaGruppoImpostata,
} from '../store/gruppiSlice';
import type { StartListening } from '../store/listenerMiddleware';
import {
  messaggiSalvatiUniti,
  messaggioSalvatoAggiunto,
  reazioneSalvataApplicata,
  reazioneSalvataSincronizzataApplicata,
} from '../store/messaggiSalvatiSlice';
import { contattiSincronizzatiUniti } from '../store/relazioniSlice';
import type { RootState } from '../store/store';

type DeviceSyncEnvelope =
  | { kind: 'sync.vector'; vector: VettoreStatoSync }
  | { kind: 'sync.delta'; entries: EventoLogSync[] }
  | { kind: 'sync.snapshot_request' }
  | { kind: 'sync.snapshot_contacts'; contatti: ContattoMigrazione[] }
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
      presenze?: Record<TacitusId, boolean>;
      messaggi: MessaggioGruppo[];
      silenziatoFinoA?: MuteGruppo | null;
      notificaMenzioniQuandoSilenziato?: boolean;
    }
  | {
      kind: 'sync.group_cert_recovery';
      groupId: GroupId;
      nome: string;
      creatoreId: TacitusId;
      epocaCorrente: number;
      certificatoMembro: CertificatoMembroGruppo;
      membri?: Record<TacitusId, MembroGruppo>;
      revoche?: Record<TacitusId, RevocaGruppo>;
    }
  | { kind: 'sync.group_deleted'; groupId: GroupId }
  | { kind: 'sync.snapshot_group_ids'; groupIds: GroupId[] }
  | { kind: 'sync.snapshot_saved'; messaggi: Messaggio[] }
  | { kind: 'sync.snapshot_ready_contacts'; contatti: TacitusId[] }
  | { kind: 'sync.snapshot_ready_groups'; gruppi: GroupId[] }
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
  | { kind: 'sync.migration_ack' }
  | {
      kind: 'sync.remote_send_1to1';
      requestId: string;
      tacitusId: TacitusId;
      testo: string;
      rispostaA?: RiferimentoRisposta;
    }
  | {
      kind: 'sync.remote_send_group';
      requestId: string;
      groupId: GroupId;
      testo: string;
      rispostaA?: RiferimentoRisposta;
      menzioni?: TacitusId[];
    }
  | {
      kind: 'sync.remote_react_1to1';
      requestId: string;
      tacitusId: TacitusId;
      targetMessageId: string;
      emoji: string | null;
    }
  | {
      kind: 'sync.remote_react_group';
      requestId: string;
      groupId: GroupId;
      targetMessageId: string;
      emoji: string | null;
    }
  | {
      kind: 'sync.remote_contact_1to1';
      requestId: string;
      tacitusId: TacitusId;
      contatto: ContattoCondiviso;
    }
  | {
      kind: 'sync.remote_contact_group';
      requestId: string;
      groupId: GroupId;
      contatto: ContattoCondiviso;
    }
  | { kind: 'sync.remote_send_ack'; requestId: string }
  | { kind: 'sync.remote_send_error'; requestId: string; message: string };

type PendingRemoteRequest =
  | { scope: 'contatto'; tacitusId: TacitusId; testo: string }
  | { scope: 'gruppo'; groupId: GroupId; testo: string };

const MAX_CHUNK_ITEMS = 25;
const MAX_PLAINTEXT_BYTES = 24_000;
const MAX_ENCRYPTED_BYTES = 48_000;
const utf8Encoder = new TextEncoder();
const utf8ByteLength = (value: string): number =>
  utf8Encoder.encode(value).length;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseDecryptedEnvelope = (
  value: unknown,
): DeviceSyncEnvelope | undefined => {
  if (!isRecord(value) || typeof value.kind !== 'string') return undefined;
  return value as DeviceSyncEnvelope;
};

const readLocalIdentitySafe = (): LocalIdentity | undefined => {
  try {
    return leggiIdentitaLocale();
  } catch {
    return undefined;
  }
};

const isLinkedDevice = (): boolean =>
  readLocalIdentitySafe()?.provider === 'linked-device';

const getOnlineSiblingDevices = (state: RootState) =>
  state.dispositivi.dispositivi.filter(
    d => d.deviceId !== state.dispositivi.deviceIdLocale && d.online,
  );

const getOnlinePrimaryDevice = (state: RootState) =>
  getOnlineSiblingDevices(state).find(d => d.deviceId === PRIMARY_DEVICE_ID);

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
      params.cert.creatoreNickname,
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
  let batch: T[] = [];
  for (const item of items) {
    const candidate = [...batch, item];
    const fitsCount = candidate.length <= MAX_CHUNK_ITEMS;
    const fitsSize =
      utf8ByteLength(JSON.stringify(buildEnvelope(candidate))) <=
      MAX_PLAINTEXT_BYTES;
    if (fitsCount && fitsSize) {
      batch = candidate;
    } else {
      if (batch.length > 0) {
        await sendEncryptedEnvelope(targetDeviceId, buildEnvelope(batch));
      }
      if (
        utf8ByteLength(JSON.stringify(buildEnvelope([item]))) <=
        MAX_PLAINTEXT_BYTES
      ) {
        batch = [item];
      } else {
        batch = [];
      }
    }
  }
  if (batch.length > 0) {
    await sendEncryptedEnvelope(targetDeviceId, buildEnvelope(batch));
  }
};

const collectReadyContacts = (state: RootState): TacitusId[] =>
  (Object.entries(state.sessioniSicure) as Array<[TacitusId, string]>)
    .filter(
      ([tacitusId, status]) =>
        status === 'pronta' && sessioniSicureAttive.pronta(tacitusId),
    )
    .map(([tacitusId]) => tacitusId);

const collectReadyGroups = (state: RootState): GroupId[] =>
  (Object.keys(state.gruppi.prontiPerGruppo) as GroupId[]).filter(
    groupId =>
      state.gruppi.perGruppo[groupId]?.stato === 'attivo' &&
      state.gruppi.prontiPerGruppo[groupId] === true &&
      sessioniGruppoAttive.pronto(groupId),
  );

const sendReadyContactsSnapshot = async (
  state: RootState,
  targetDeviceId: string,
): Promise<void> => {
  await sendEncryptedEnvelope(targetDeviceId, {
    kind: 'sync.snapshot_ready_contacts',
    contatti: collectReadyContacts(state),
  });
};

const sendReadyGroupsSnapshot = async (
  state: RootState,
  targetDeviceId: string,
): Promise<void> => {
  await sendEncryptedEnvelope(targetDeviceId, {
    kind: 'sync.snapshot_ready_groups',
    gruppi: collectReadyGroups(state),
  });
};

const sendGroupSnapshotToPeer = async (
  state: RootState,
  targetDeviceId: string,
  groupId: GroupId,
  includeMessages: boolean,
): Promise<void> => {
  const gruppo = state.gruppi.perGruppo[groupId];
  if (!gruppo) return;
  const presenze = state.gruppi.presenzePerGruppo[groupId] ?? {};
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
    presenze,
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
    // Se revoche eccede il limite frame del relay, invia prima le revoche più recenti che stanno nel budget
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
  if (isLinkedDevice()) return;
  const initial = getState() as RootState;
  const contatti: ContattoMigrazione[] = Object.values(
    initial.relazioni.contatti,
  ).map(c => ({ tacitusId: c.tacitusId, nickname: c.nickname }));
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
    if (!conv) continue;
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
  const latest = getState() as RootState;
  await sendEncryptedEnvelope(targetDeviceId, {
    kind: 'sync.snapshot_group_ids',
    groupIds: Object.keys(latest.gruppi.perGruppo) as GroupId[],
  });
  await sendReadyContactsSnapshot(latest, targetDeviceId);
  await sendReadyGroupsSnapshot(latest, targetDeviceId);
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

const isPrimaryGroupSyncAction = isAnyOf(
  gruppoCreato,
  statoGruppoApplicato,
  gruppoStatoCambiato,
  prontezzaGruppoCambiata,
  membroGruppoOnlineRicevuto,
  membroGruppoOfflineRicevuto,
  membroGruppoUscitoRicevuto,
  membroGruppoRimosso,
  membroGruppoRimossoLocalmente,
  gruppoSciolto,
  invitoGruppoInviatoLocale,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoAnnullatoRicevuto,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoRifiutatoRicevuto,
  erroreGruppoRelayRicevuto,
  gruppoEliminatoLocalmente,
);

const extractGroupIdFromAction = (
  action: ReturnType<typeof isPrimaryGroupSyncAction> extends boolean
    ? Parameters<typeof isPrimaryGroupSyncAction>[0]
    : never,
): GroupId | undefined => {
  if (gruppoEliminatoLocalmente.match(action) || gruppoSciolto.match(action)) {
    return action.payload;
  }
  if (gruppoCreato.match(action)) {
    return action.payload.groupId;
  }
  if (
    statoGruppoApplicato.match(action) ||
    gruppoStatoCambiato.match(action) ||
    prontezzaGruppoCambiata.match(action) ||
    membroGruppoOnlineRicevuto.match(action) ||
    membroGruppoOfflineRicevuto.match(action) ||
    membroGruppoUscitoRicevuto.match(action) ||
    membroGruppoRimosso.match(action) ||
    membroGruppoRimossoLocalmente.match(action) ||
    invitoGruppoInviatoLocale.match(action) ||
    invitoGruppoAnnullatoLocalmente.match(action) ||
    invitoGruppoAnnullatoRicevuto.match(action) ||
    invitoGruppoAccettatoRicevuto.match(action) ||
    invitoGruppoRifiutatoRicevuto.match(action) ||
    erroreGruppoRelayRicevuto.match(action)
  ) {
    return action.payload.groupId;
  }
  return undefined;
};

export const registerDispositiviSyncListeners = (
  startListening: StartListening,
): void => {
  const handshakeSentToPeer = new Set<string>();
  const pendingHandshakes = new Map<string, SyncHandshakeMessage>();
  const migrationSendingToPeer = new Set<string>();
  const peerQueues = new Map<string, Promise<void>>();
  const pendingRemoteRequests = new Map<string, PendingRemoteRequest>();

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

  const resetSyncSessionState = () => {
    handshakeSentToPeer.clear();
    pendingHandshakes.clear();
    migrationSendingToPeer.clear();
    pendingRemoteRequests.clear();
    peerQueues.clear();
    resetDeviceSyncCrypto();
  };

  const resetLinkedDeviceRemoteState = (
    state: RootState,
    dispatch: (action: unknown) => unknown,
  ) => {
    if (!isLinkedDevice()) return;
    const hadPendingRequests = pendingRemoteRequests.size > 0;
    pendingRemoteRequests.clear();
    if (hadPendingRequests) {
      dispatch(
        erroreMostrato(
          'Dispositivo principale disconnesso durante l’invio. Riprova appena torna online.',
        ),
      );
    }
    for (const tacitusId of Object.keys(state.sessioniSicure) as TacitusId[]) {
      if (
        state.sessioniSicure[tacitusId] === 'pronta' &&
        !sessioniSicureAttive.pronta(tacitusId)
      ) {
        dispatch(sessioneSicuraAzzerata(tacitusId));
      }
    }
    for (const groupId of Object.keys(
      state.gruppi.prontiPerGruppo,
    ) as GroupId[]) {
      if (
        state.gruppi.prontiPerGruppo[groupId] === true &&
        !sessioniGruppoAttive.pronto(groupId)
      ) {
        dispatch(prontezzaGruppoCambiata({ groupId, pronto: false }));
      }
    }
    if (Object.keys(state.gruppi.presenzePerGruppo).length > 0) {
      dispatch(presenzeGruppiAzzerate());
    }
  };

  const initiateHandshakeWithPeer = async (
    state: RootState,
    peerDeviceId: string,
    force = false,
  ) => {
    if (state.connessioneRelay !== 'online') return;
    if (state.identitaLocale.stato !== 'pronta') return;
    if (!force && handshakeSentToPeer.has(peerDeviceId)) return;
    try {
      const localIdentity = leggiIdentitaLocale();
      const handshake = await createSignedSyncHandshake(
        localIdentity,
        state.dispositivi.deviceIdLocale,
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

    if (
      localIdentity.provider === 'linked-device' &&
      peerDeviceId === PRIMARY_DEVICE_ID &&
      !migrationSendingToPeer.has(peerDeviceId)
    ) {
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
    if (
      localIdentity.provider === 'linked-device' &&
      peerDeviceId === PRIMARY_DEVICE_ID
    ) {
      for (const gruppo of Object.values(latest.gruppi.perGruppo)) {
        if (
          gruppo.stato === 'attivo' &&
          isValidGroupCertificate(gruppo.certificatoMembro)
        ) {
          await sendEncryptedEnvelope(peerDeviceId, {
            kind: 'sync.group_cert_recovery',
            groupId: gruppo.groupId,
            nome: gruppo.nome,
            creatoreId: gruppo.creatoreId,
            epocaCorrente: gruppo.epocaCorrente,
            certificatoMembro: gruppo.certificatoMembro,
            membri: gruppo.membri,
            revoche: gruppo.revoche,
          });
        }
      }
    }

    await sendEncryptedEnvelope(peerDeviceId, {
      kind: 'sync.vector',
      vector: latest.dispositivi.vettoreSync,
    });

    if (
      localIdentity.provider === 'linked-device' &&
      peerDeviceId === PRIMARY_DEVICE_ID
    ) {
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
    const peerDevice = state.dispositivi.dispositivi.find(
      d => d.deviceId === fromDeviceId,
    );
    if (!peerDevice) {
      pendingHandshakes.set(fromDeviceId, handshake);
      try {
        leggiRelay().elencaDispositivi?.();
      } catch {
        // Ignore if disconnected.
      }
      return false;
    }
    pendingHandshakes.delete(fromDeviceId);
    try {
      await verifyAndEstablishPeerSyncKey({
        tacitusId: state.identitaLocale.identita.tacitusId,
        peerDeviceId: fromDeviceId,
        peerIdentityPublicKeyB64: peerDevice.devicePublicKey,
        handshake,
      });
    } catch {
      return false;
    }
    await initiateHandshakeWithPeer(state, fromDeviceId, false);
    await runPostHandshakeSync(getState, fromDeviceId);
    return true;
  };

  startListening({
    matcher: isAnyOf(
      relayDisconnesso,
      statoApplicazioneBloccato,
      statoDispositiviResettato,
    ),
    effect: () => {
      resetSyncSessionState();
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
            ? 'Sincronizzazione E2EE avviata con i tuoi dispositivi online.'
            : 'Nessun altro dispositivo online al momento. Si sincronizzerà automaticamente appena torna online.',
        ),
      );
    },
  });

  startListening({
    matcher: isAnyOf(statoDispositiviAggiornato, presenzaDispositivoAggiornata),
    effect: async (action, { dispatch, getState }) => {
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
            await initiateHandshakeWithPeer(latest, peerDeviceId, true);
          } else {
            deletePeerSyncKey(peerDeviceId);
            handshakeSentToPeer.delete(peerDeviceId);
            migrationSendingToPeer.delete(peerDeviceId);
            if (peerDeviceId === PRIMARY_DEVICE_ID) {
              resetLinkedDeviceRemoteState(latest, dispatch);
            }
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
          });
        }
      }

      if (isLinkedDevice() && !getOnlinePrimaryDevice(state)) {
        resetLinkedDeviceRemoteState(state, dispatch);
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
    matcher: isAnyOf(sessioneSicuraStabilita, sessioneSicuraAzzerata),
    effect: async (_action, { getState }) => {
      if (isLinkedDevice()) return;
      const peers = getOnlineSiblingDevices(getState() as RootState);
      if (peers.length === 0) return;
      for (const peer of peers) {
        await enqueuePeerTask(peer.deviceId, async () => {
          await sendReadyContactsSnapshot(
            getState() as RootState,
            peer.deviceId,
          );
        });
      }
    },
  });

  startListening({
    matcher: isPrimaryGroupSyncAction,
    effect: async (action, { getState }) => {
      if (isLinkedDevice()) return;
      const peers = getOnlineSiblingDevices(getState() as RootState);
      if (peers.length === 0) return;

      if (gruppoEliminatoLocalmente.match(action)) {
        for (const peer of peers) {
          await enqueuePeerTask(peer.deviceId, async () => {
            await sendEncryptedEnvelope(peer.deviceId, {
              kind: 'sync.group_deleted',
              groupId: action.payload,
            });
            await sendReadyGroupsSnapshot(
              getState() as RootState,
              peer.deviceId,
            );
          });
        }
        return;
      }

      const targetGroupId = extractGroupIdFromAction(action);
      for (const peer of peers) {
        await enqueuePeerTask(peer.deviceId, async () => {
          const latest = getState() as RootState;
          if (targetGroupId) {
            await sendGroupSnapshotToPeer(
              latest,
              peer.deviceId,
              targetGroupId,
              false,
            );
          } else {
            for (const groupId of Object.keys(
              latest.gruppi.perGruppo,
            ) as GroupId[]) {
              await sendGroupSnapshotToPeer(
                latest,
                peer.deviceId,
                groupId,
                false,
              );
            }
          }
          await sendReadyGroupsSnapshot(getState() as RootState, peer.deviceId);
        });
      }
    },
  });

  startListening({
    actionCreator: invioRemotoGruppoDispositivoRichiesto,
    effect: async ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const primary = getOnlinePrimaryDevice(state);
      if (!primary || !getPeerSyncKey(primary.deviceId)) {
        dispatch(
          erroreMostrato(
            'Per inviare nel Gruppo da questo dispositivo collegato, tieni online il dispositivo principale per completare la cifratura E2EE.',
          ),
        );
        return;
      }
      const requestId = generaMessaggioId();
      pendingRemoteRequests.set(requestId, {
        scope: 'gruppo',
        groupId: payload.groupId,
        testo: payload.testo,
      });
      const sent = await sendEncryptedEnvelope(primary.deviceId, {
        kind: 'sync.remote_send_group',
        requestId,
        groupId: payload.groupId,
        testo: payload.testo,
        ...(payload.rispostaA ? { rispostaA: payload.rispostaA } : {}),
        ...(payload.menzioni && payload.menzioni.length > 0
          ? { menzioni: payload.menzioni }
          : {}),
      });
      if (!sent) {
        pendingRemoteRequests.delete(requestId);
        dispatch(
          erroreMostrato(
            'Invio nel Gruppo tramite dispositivo principale non riuscito.',
          ),
        );
      }
    },
  });

  startListening({
    actionCreator: invioRemotoDispositivoRichiesto,
    effect: async ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const primary = getOnlinePrimaryDevice(state);
      if (!primary || !getPeerSyncKey(primary.deviceId)) {
        dispatch(
          erroreMostrato(
            'Per inviare da questo dispositivo collegato, tieni online il dispositivo principale per completare la cifratura E2EE.',
          ),
        );
        return;
      }
      const requestId = generaMessaggioId();
      pendingRemoteRequests.set(requestId, {
        scope: 'contatto',
        tacitusId: payload.tacitusId,
        testo: payload.testo,
      });
      const sent = await sendEncryptedEnvelope(primary.deviceId, {
        kind: 'sync.remote_send_1to1',
        requestId,
        tacitusId: payload.tacitusId,
        testo: payload.testo,
        ...(payload.rispostaA ? { rispostaA: payload.rispostaA } : {}),
      });
      if (!sent) {
        pendingRemoteRequests.delete(requestId);
        dispatch(
          erroreMostrato('Invio tramite dispositivo principale non riuscito.'),
        );
      }
    },
  });

  startListening({
    actionCreator: reazioneGruppoRemotaDispositivoRichiesta,
    effect: async ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const primary = getOnlinePrimaryDevice(state);
      if (!primary || !getPeerSyncKey(primary.deviceId)) {
        dispatch(
          erroreMostrato(
            'Tieni online il dispositivo principale per inviare reazioni nel Gruppo.',
          ),
        );
        return;
      }
      const requestId = generaMessaggioId();
      const sent = await sendEncryptedEnvelope(primary.deviceId, {
        kind: 'sync.remote_react_group',
        requestId,
        groupId: payload.groupId,
        targetMessageId: payload.targetMessageId,
        emoji: payload.emoji,
      });
      if (!sent) {
        dispatch(
          erroreMostrato(
            'Invio reazione tramite dispositivo principale fallito.',
          ),
        );
      }
    },
  });

  startListening({
    actionCreator: reazioneRemotaDispositivoRichiesta,
    effect: async ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const primary = getOnlinePrimaryDevice(state);
      if (!primary || !getPeerSyncKey(primary.deviceId)) {
        dispatch(
          erroreMostrato(
            'Tieni online il dispositivo principale per inviare reazioni.',
          ),
        );
        return;
      }
      const requestId = generaMessaggioId();
      const sent = await sendEncryptedEnvelope(primary.deviceId, {
        kind: 'sync.remote_react_1to1',
        requestId,
        tacitusId: payload.tacitusId,
        targetMessageId: payload.targetMessageId,
        emoji: payload.emoji,
      });
      if (!sent) {
        dispatch(
          erroreMostrato(
            'Invio reazione tramite dispositivo principale fallito.',
          ),
        );
      }
    },
  });

  startListening({
    actionCreator: invioContattoCondivisoGruppoRemotoDispositivoRichiesto,
    effect: async ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const primary = getOnlinePrimaryDevice(state);
      if (!primary || !getPeerSyncKey(primary.deviceId)) {
        dispatch(
          erroreMostrato(
            'Tieni online il dispositivo principale per condividere contatti nel Gruppo.',
          ),
        );
        return;
      }
      const requestId = generaMessaggioId();
      const sent = await sendEncryptedEnvelope(primary.deviceId, {
        kind: 'sync.remote_contact_group',
        requestId,
        groupId: payload.groupId,
        contatto: payload.contatto,
      });
      if (!sent) {
        dispatch(
          erroreMostrato(
            'Condivisione contatto tramite dispositivo principale non riuscita.',
          ),
        );
      }
    },
  });

  startListening({
    actionCreator: invioContattoCondivisoRemotoDispositivoRichiesto,
    effect: async ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const primary = getOnlinePrimaryDevice(state);
      if (!primary || !getPeerSyncKey(primary.deviceId)) {
        dispatch(
          erroreMostrato(
            'Tieni online il dispositivo principale per condividere contatti.',
          ),
        );
        return;
      }
      const requestId = generaMessaggioId();
      const sent = await sendEncryptedEnvelope(primary.deviceId, {
        kind: 'sync.remote_contact_1to1',
        requestId,
        tacitusId: payload.tacitusId,
        contatto: payload.contatto,
      });
      if (!sent) {
        dispatch(
          erroreMostrato(
            'Condivisione contatto tramite dispositivo principale non riuscita.',
          ),
        );
      }
    },
  });

  startListening({
    matcher: isAnyOf(
      messaggioInviato,
      messaggioRicevuto,
      messaggioGruppoInviato,
      messaggioGruppoRicevuto,
      messaggioSalvatoAggiunto,
      muteGruppoAggiornato,
      reazioneApplicata,
      reazioneGruppoApplicata,
      reazioneSalvataApplicata,
    ),
    effect: async (action, { dispatch, getState }) => {
      const state = getState() as RootState;
      if (state.identitaLocale.stato !== 'pronta') return;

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
        const linked = isLinkedDevice();
        const fromPrimary = payload.fromDeviceId === PRIMARY_DEVICE_ID;

        switch (envelope.kind) {
          case 'sync.vector': {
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
            if (linked) return;
            await sendFullSnapshotToPeer(getState, payload.fromDeviceId);
            return;
          }
          case 'sync.group_cert_recovery': {
            if (linked || state.identitaLocale.stato !== 'pronta') return;
            const ownId = state.identitaLocale.identita.tacitusId;
            const existing = state.gruppi.perGruppo[envelope.groupId];
            if (!existing) return;
            if (existing.creatoreId !== envelope.creatoreId) return;
            if (
              existing.stato !== 'rimosso' ||
              existing.certificatoMembro.firma.trim().length > 0
            ) {
              return;
            }
            const verified = verifyRecoveredGroupPayload({
              groupId: envelope.groupId,
              nome: envelope.nome,
              creatoreId: envelope.creatoreId,
              ownId,
              cert: envelope.certificatoMembro,
              existingRevoche: existing.revoche,
              incomingRevoche: envelope.revoche,
            });
            if (!verified) return;
            const safeEpoca =
              Number.isSafeInteger(envelope.epocaCorrente) &&
              envelope.epocaCorrente >= envelope.certificatoMembro.epoca
                ? envelope.epocaCorrente
                : envelope.certificatoMembro.epoca;
            const mergedMembri = sanitizeRecoveredMembers(
              existing.membri,
              envelope.membri,
            );
            dispatch(
              gruppoSincronizzatoUnito({
                groupId: envelope.groupId,
                nome: verified.nome,
                creatoreId: envelope.creatoreId,
                autorevole: true,
                stato: 'attivo',
                epocaCorrente: safeEpoca,
                certificatoMembro: envelope.certificatoMembro,
                membri: mergedMembri,
                revoche: verified.mergedRevoche,
                messaggi: [],
              }),
            );
            dispatch(gruppoRecuperatoDaSync(envelope.groupId));
            return;
          }
          case 'sync.snapshot_contacts': {
            if (!linked || !fromPrimary) return;
            dispatch(contattiSincronizzatiUniti(envelope.contatti));
            return;
          }
          case 'sync.migration_contacts': {
            if (linked) return;
            dispatch(contattiSincronizzatiUniti(envelope.contatti));
            return;
          }
          case 'sync.snapshot_conv': {
            if (!linked || !fromPrimary) return;
            dispatch(
              messaggiConversazioneUniti({
                tacitusId: envelope.tacitusId,
                messaggi: envelope.messaggi,
              }),
            );
            return;
          }
          case 'sync.migration_conv': {
            if (linked) return;
            dispatch(
              messaggiConversazioneUniti({
                tacitusId: envelope.tacitusId,
                messaggi: envelope.messaggi,
              }),
            );
            return;
          }
          case 'sync.snapshot_group': {
            if (!linked || !fromPrimary) return;
            const isMetaSnapshot =
              envelope.stato !== undefined ||
              envelope.certificatoMembro !== undefined ||
              envelope.membri !== undefined ||
              envelope.presenze !== undefined;
            dispatch(
              gruppoSincronizzatoUnito({
                groupId: envelope.groupId,
                nome: envelope.nome,
                creatoreId: envelope.creatoreId,
                autorevole: isMetaSnapshot,
                ...(envelope.stato !== undefined
                  ? { stato: envelope.stato }
                  : {}),
                ...(envelope.epocaCorrente !== undefined
                  ? { epocaCorrente: envelope.epocaCorrente }
                  : {}),
                ...(envelope.certificatoMembro !== undefined
                  ? { certificatoMembro: envelope.certificatoMembro }
                  : {}),
                ...(envelope.membri !== undefined
                  ? { membri: envelope.membri }
                  : {}),
                ...(envelope.invitatiInAttesa !== undefined
                  ? { invitatiInAttesa: envelope.invitatiInAttesa }
                  : {}),
                ...(envelope.revoche !== undefined
                  ? { revoche: envelope.revoche }
                  : {}),
                ...(envelope.presenze !== undefined
                  ? { presenze: envelope.presenze }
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
            return;
          }
          case 'sync.group_deleted': {
            if (!linked || !fromPrimary) return;
            if (state.gruppi.perGruppo[envelope.groupId]) {
              dispatch(gruppoEliminatoLocalmente(envelope.groupId));
            }
            return;
          }
          case 'sync.snapshot_group_ids': {
            if (
              !linked ||
              !fromPrimary ||
              migrationSendingToPeer.has(PRIMARY_DEVICE_ID)
            ) {
              return;
            }
            const authoritativeIds = new Set<GroupId>(envelope.groupIds);
            const latest = getState() as RootState;
            for (const groupId of Object.keys(
              latest.gruppi.perGruppo,
            ) as GroupId[]) {
              if (!authoritativeIds.has(groupId)) {
                dispatch(gruppoEliminatoLocalmente(groupId));
              }
            }
            return;
          }
          case 'sync.migration_group': {
            if (linked) return;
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
            return;
          }
          case 'sync.snapshot_saved': {
            if (!linked || !fromPrimary) return;
            dispatch(messaggiSalvatiUniti(envelope.messaggi));
            return;
          }
          case 'sync.migration_saved': {
            if (linked) return;
            dispatch(messaggiSalvatiUniti(envelope.messaggi));
            return;
          }
          case 'sync.snapshot_ready_contacts': {
            if (!linked || !fromPrimary) return;
            const latest = getState() as RootState;
            const readySet = new Set<TacitusId>(envelope.contatti);
            for (const tacitusId of readySet) {
              if (
                latest.relazioni.relazioni[tacitusId]?.stato === 'attiva' &&
                latest.sessioniSicure[tacitusId] !== 'pronta'
              ) {
                dispatch(sessioneSicuraStabilita(tacitusId));
              }
            }
            for (const tacitusId of Object.keys(
              latest.sessioniSicure,
            ) as TacitusId[]) {
              if (
                !readySet.has(tacitusId) &&
                latest.sessioniSicure[tacitusId] === 'pronta' &&
                !sessioniSicureAttive.pronta(tacitusId)
              ) {
                dispatch(sessioneSicuraAzzerata(tacitusId));
              }
            }
            return;
          }
          case 'sync.snapshot_ready_groups': {
            if (!linked || !fromPrimary) return;
            const latest = getState() as RootState;
            const readySet = new Set<GroupId>(envelope.gruppi);
            for (const groupId of readySet) {
              if (
                latest.gruppi.perGruppo[groupId]?.stato === 'attivo' &&
                latest.gruppi.prontiPerGruppo[groupId] !== true
              ) {
                dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));
              }
            }
            for (const groupId of Object.keys(
              latest.gruppi.prontiPerGruppo,
            ) as GroupId[]) {
              if (
                !readySet.has(groupId) &&
                latest.gruppi.prontiPerGruppo[groupId] === true &&
                !sessioniGruppoAttive.pronto(groupId)
              ) {
                dispatch(prontezzaGruppoCambiata({ groupId, pronto: false }));
              }
            }
            return;
          }
          case 'sync.migration_done': {
            if (linked || state.identitaLocale.stato !== 'pronta') return;
            const localTacitusId = state.identitaLocale.identita.tacitusId;
            const daRichiedere = calcolaContattiDaRichiedere(
              state.relazioni.contatti,
              state.relazioni.blocchi,
              localTacitusId,
              { contatti: envelope.contatti },
            );
            dispatch(contattiSincronizzatiUniti(envelope.contatti));
            for (const targetId of daRichiedere) {
              try {
                const nonce = solveContactRequestPow(localTacitusId, targetId);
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
                  ? `Chat unite senza perdite! Inviata richiesta di contatto a ${daRichiedere.length} ${daRichiedere.length === 1 ? 'nuovo contatto' : 'nuovi contatti'} migrati.`
                  : 'Chat dell’altro dispositivo unite e sincronizzate senza perdite!',
              ),
            );
            return;
          }
          case 'sync.migration_ack': {
            if (!linked || !fromPrimary) return;
            migrationSendingToPeer.delete(payload.fromDeviceId);
            await deletePendingMigration().catch(() => undefined);
            dispatch(
              avvisoMostrato(
                'Unione completata: entrambi i dispositivi condividono lo stesso Tacitus ID e tutte le chat.',
              ),
            );
            return;
          }
          case 'sync.remote_send_ack': {
            if (!linked || !fromPrimary) return;
            const pending = pendingRemoteRequests.get(envelope.requestId);
            if (!pending) return;
            pendingRemoteRequests.delete(envelope.requestId);
            const latest = getState() as RootState;
            if (pending.scope === 'gruppo') {
              const currentDraft =
                latest.gruppi.perGruppo[pending.groupId]?.bozza ?? '';
              if (currentDraft.trim() === pending.testo.trim()) {
                dispatch(
                  bozzaGruppoAggiornata({
                    groupId: pending.groupId,
                    bozza: '',
                  }),
                );
              }
              dispatch(
                rispostaGruppoImpostata({
                  groupId: pending.groupId,
                  rispostaA: undefined,
                }),
              );
            } else {
              const currentDraft =
                latest.conversazioni.perContatto[pending.tacitusId]?.bozza ??
                '';
              if (currentDraft.trim() === pending.testo.trim()) {
                dispatch(
                  bozzaAggiornata({ tacitusId: pending.tacitusId, bozza: '' }),
                );
              }
              dispatch(
                rispostaImpostata({
                  tacitusId: pending.tacitusId,
                  rispostaA: undefined,
                }),
              );
            }
            return;
          }
          case 'sync.remote_send_error': {
            if (!linked || !fromPrimary) return;
            pendingRemoteRequests.delete(envelope.requestId);
            dispatch(erroreMostrato(envelope.message));
            return;
          }
          case 'sync.remote_send_1to1': {
            if (linked) return;
            const trimmed =
              typeof envelope.testo === 'string' ? envelope.testo.trim() : '';
            if (!trimmed || trimmed.length > MAX_MESSAGE_LENGTH) {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message: 'Messaggio non valido.',
              });
              return;
            }
            if (!sessioniSicureAttive.pronta(envelope.tacitusId)) {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message:
                  'La Sessione sicura non è pronta sul dispositivo principale.',
              });
              return;
            }
            const creatoIl = Date.now();
            const messageId = generaMessaggioId();
            try {
              const body = envelope.rispostaA
                ? sessioniSicureAttive.cifraContenuto(
                    envelope.tacitusId,
                    serializeContenutoMessaggio({
                      type: 'chat.reply',
                      text: envelope.testo,
                      replyTo: envelope.rispostaA,
                    }),
                    creatoIl,
                    messageId,
                  )
                : sessioniSicureAttive.cifra(
                    envelope.tacitusId,
                    envelope.testo,
                    creatoIl,
                    messageId,
                  );
              leggiRelay().inviaMessaggio(envelope.tacitusId, body);
            } catch {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message: 'Invio tramite dispositivo principale non riuscito.',
              });
              return;
            }
            dispatch(
              messaggioInviato({
                tacitusId: envelope.tacitusId,
                messaggio: {
                  id: messageId,
                  direzione: 'inviato',
                  testo: envelope.testo,
                  creatoIl,
                  ...(envelope.rispostaA
                    ? { rispostaA: envelope.rispostaA }
                    : {}),
                },
              }),
            );
            await sendEncryptedEnvelope(payload.fromDeviceId, {
              kind: 'sync.remote_send_ack',
              requestId: envelope.requestId,
            });
            return;
          }
          case 'sync.remote_send_group': {
            if (linked) return;
            const trimmed =
              typeof envelope.testo === 'string' ? envelope.testo.trim() : '';
            if (!trimmed || trimmed.length > MAX_MESSAGE_LENGTH) {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message: 'Messaggio non valido.',
              });
              return;
            }
            const gruppo = state.gruppi.perGruppo[envelope.groupId];
            if (
              !gruppo ||
              gruppo.stato !== 'attivo' ||
              !sessioniGruppoAttive.pronto(envelope.groupId)
            ) {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message:
                  'Nessun altro membro pronto a ricevere nel Gruppo sul dispositivo principale.',
              });
              return;
            }
            const localIdentity = readLocalIdentitySafe();
            if (!localIdentity) return;
            const creatoIl = Date.now();
            const messageId = generaMessaggioId();
            const menzioni = envelope.menzioni ?? [];
            try {
              const body = envelope.rispostaA
                ? sessioniGruppoAttive.cifraContenuto(
                    envelope.groupId,
                    serializeContenutoMessaggio({
                      type: 'chat.reply',
                      text: envelope.testo,
                      replyTo: envelope.rispostaA,
                      ...(menzioni.length > 0 ? { mentions: menzioni } : {}),
                    }),
                    creatoIl,
                    messageId,
                  )
                : menzioni.length > 0
                  ? sessioniGruppoAttive.cifraContenuto(
                      envelope.groupId,
                      serializeContenutoMessaggio({
                        type: 'chat.mention',
                        text: envelope.testo,
                        mentions: menzioni,
                      }),
                      creatoIl,
                      messageId,
                    )
                  : sessioniGruppoAttive.cifraMessaggio(
                      envelope.groupId,
                      envelope.testo,
                      creatoIl,
                      messageId,
                    );
              leggiRelay().inviaMessaggioGruppo(envelope.groupId, body);
            } catch {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message:
                  'Invio nel Gruppo tramite dispositivo principale non riuscito.',
              });
              return;
            }
            dispatch(
              messaggioGruppoInviato({
                groupId: envelope.groupId,
                messaggio: {
                  id: messageId,
                  mittenteId: localIdentity.tacitusId,
                  mittenteNickname: localIdentity.nickname,
                  direzione: 'inviato',
                  testo: envelope.testo,
                  creatoIl,
                  ...(envelope.rispostaA
                    ? { rispostaA: envelope.rispostaA }
                    : {}),
                  ...(menzioni.length > 0 ? { menzioni } : {}),
                },
              }),
            );
            await sendEncryptedEnvelope(payload.fromDeviceId, {
              kind: 'sync.remote_send_ack',
              requestId: envelope.requestId,
            });
            return;
          }
          case 'sync.remote_react_1to1': {
            if (linked || state.identitaLocale.stato !== 'pronta') return;
            if (
              !isValidReplyMessageId(envelope.targetMessageId) ||
              (envelope.emoji !== null && !isValidReactionEmoji(envelope.emoji))
            ) {
              return;
            }
            const conv = state.conversazioni.perContatto[envelope.tacitusId];
            if (!conv?.messaggi.some(m => m.id === envelope.targetMessageId)) {
              return;
            }
            if (!sessioniSicureAttive.pronta(envelope.tacitusId)) {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message:
                  'La Sessione sicura non è pronta sul dispositivo principale.',
              });
              return;
            }
            const ownId = state.identitaLocale.identita.tacitusId;
            try {
              const content = serializeContenutoMessaggio({
                type: 'chat.reaction',
                targetMessageId: envelope.targetMessageId,
                emoji: envelope.emoji,
              });
              const body = sessioniSicureAttive.cifraContenuto(
                envelope.tacitusId,
                content,
                Date.now(),
                generaMessaggioId(),
              );
              leggiRelay().inviaMessaggio(envelope.tacitusId, body);
            } catch {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message: 'Invio reazione non riuscito.',
              });
              return;
            }
            dispatch(
              reazioneApplicata({
                tacitusId: envelope.tacitusId,
                targetMessageId: envelope.targetMessageId,
                autoreId: ownId,
                emoji: envelope.emoji,
                ricevuta: false,
              }),
            );
            return;
          }
          case 'sync.remote_react_group': {
            if (linked || state.identitaLocale.stato !== 'pronta') return;
            if (
              !isValidReplyMessageId(envelope.targetMessageId) ||
              (envelope.emoji !== null && !isValidReactionEmoji(envelope.emoji))
            ) {
              return;
            }
            const gruppo = state.gruppi.perGruppo[envelope.groupId];
            if (
              !gruppo?.messaggi.some(m => m.id === envelope.targetMessageId)
            ) {
              return;
            }
            if (
              gruppo.stato !== 'attivo' ||
              !sessioniGruppoAttive.pronto(envelope.groupId)
            ) {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message:
                  'Nessun altro membro pronto a ricevere nel Gruppo sul dispositivo principale.',
              });
              return;
            }
            const ownId = state.identitaLocale.identita.tacitusId;
            try {
              const content = serializeContenutoMessaggio({
                type: 'chat.reaction',
                targetMessageId: envelope.targetMessageId,
                emoji: envelope.emoji,
              });
              const body = sessioniGruppoAttive.cifraContenuto(
                envelope.groupId,
                content,
                Date.now(),
                generaMessaggioId(),
              );
              leggiRelay().inviaMessaggioGruppo(envelope.groupId, body);
            } catch {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message: 'Invio reazione nel Gruppo non riuscito.',
              });
              return;
            }
            dispatch(
              reazioneGruppoApplicata({
                groupId: envelope.groupId,
                targetMessageId: envelope.targetMessageId,
                autoreId: ownId,
                emoji: envelope.emoji,
                ricevuta: false,
              }),
            );
            return;
          }
          case 'sync.remote_contact_1to1': {
            if (linked) return;
            if (!sessioniSicureAttive.pronta(envelope.tacitusId)) {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message:
                  'La Sessione sicura non è pronta sul dispositivo principale.',
              });
              return;
            }
            const creatoIl = Date.now();
            const messageId = generaMessaggioId();
            try {
              const body = sessioniSicureAttive.cifraContenuto(
                envelope.tacitusId,
                serializeContenutoMessaggio({
                  type: 'chat.contact',
                  tacitusId: envelope.contatto.tacitusId,
                  nickname: envelope.contatto.nickname,
                }),
                creatoIl,
                messageId,
              );
              leggiRelay().inviaMessaggio(envelope.tacitusId, body);
            } catch {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message: 'Condivisione contatto non riuscita.',
              });
              return;
            }
            dispatch(
              messaggioInviato({
                tacitusId: envelope.tacitusId,
                messaggio: {
                  id: messageId,
                  direzione: 'inviato',
                  testo: '',
                  creatoIl,
                  contattoCondiviso: envelope.contatto,
                },
              }),
            );
            return;
          }
          case 'sync.remote_contact_group': {
            if (linked) return;
            const gruppo = state.gruppi.perGruppo[envelope.groupId];
            if (
              !gruppo ||
              gruppo.stato !== 'attivo' ||
              !sessioniGruppoAttive.pronto(envelope.groupId)
            ) {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message:
                  'Nessun altro membro pronto a ricevere nel Gruppo sul dispositivo principale.',
              });
              return;
            }
            const localIdentity = readLocalIdentitySafe();
            if (!localIdentity) return;
            const creatoIl = Date.now();
            const messageId = generaMessaggioId();
            try {
              const body = sessioniGruppoAttive.cifraContenuto(
                envelope.groupId,
                serializeContenutoMessaggio({
                  type: 'chat.contact',
                  tacitusId: envelope.contatto.tacitusId,
                  nickname: envelope.contatto.nickname,
                }),
                creatoIl,
                messageId,
              );
              leggiRelay().inviaMessaggioGruppo(envelope.groupId, body);
            } catch {
              await sendEncryptedEnvelope(payload.fromDeviceId, {
                kind: 'sync.remote_send_error',
                requestId: envelope.requestId,
                message: 'Condivisione contatto nel Gruppo non riuscita.',
              });
              return;
            }
            dispatch(
              messaggioGruppoInviato({
                groupId: envelope.groupId,
                messaggio: {
                  id: messageId,
                  mittenteId: localIdentity.tacitusId,
                  mittenteNickname: localIdentity.nickname,
                  direzione: 'inviato',
                  testo: '',
                  creatoIl,
                  contattoCondiviso: envelope.contatto,
                },
              }),
            );
            return;
          }
          case 'sync.delta': {
            const { nuoviEventi } = applicaDeltaIdempotente(
              state.dispositivi.logSync,
              state.dispositivi.vettoreSync,
              envelope.entries,
            );
            if (nuoviEventi.length === 0) return;

            dispatch(
              deltaSyncRemotoApplicato({
                delta: nuoviEventi,
                nowMs: Date.now(),
              }),
            );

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
              }
            }
            return;
          }
        }
      });
    },
  });
};

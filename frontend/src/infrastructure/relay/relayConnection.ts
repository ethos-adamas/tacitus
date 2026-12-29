import {
  MAX_GROUP_REVOCATIONS_PER_FRAME,
  type GroupId,
} from '../../domain/gruppi';
import {
  MASSIMO_BLOCCHI_PER_IDENTITA,
  MAX_RECONNECT_RECEIPTS,
  MAX_RECONNECT_RECEIPTS_PER_FRAME,
  type RicevutaRiconnessione,
  type RispostaRichiestaContatto,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import {
  authenticationSignature,
  type LocalIdentity,
} from '../identity/identityProvider';
import { toBase64Url } from '../encoding/base64Url';
import {
  probeLinkedDeviceAuthorization,
  publishPairingPrekeyBundle,
  type LinkedDeviceAuthProbe,
  type PublishedPairingPrekey,
} from './devicePairingProbe';
import { createReconnectBackoffPolicy } from './reconnectPolicy';
import {
  parseRelayFrame,
  PROTOCOL_VERSION,
  RELAY_CLIENT_FEATURES,
  RELAY_ERROR_LABELS,
  resolveRelaySocketUrl,
  type CallEndReason,
  type GroupCallSignalKind,
  type IceServerConfig,
  type RelayFrame,
} from './relayFrame';

export {
  probeLinkedDeviceAuthorization,
  publishPairingPrekeyBundle,
  type LinkedDeviceAuthProbe,
  type PublishedPairingPrekey,
  type CallEndReason,
  type GroupCallSignalKind,
  type IceServerConfig,
};

type RelayState = 'connecting' | 'online';

export type VoceRiconnessione = RicevutaRiconnessione & {
  tacitusId: TacitusId;
};

export type AzioneGruppoRelay =
  | 'join'
  | 'revocations-sync'
  | 'invite-send'
  | 'invite-cancel'
  | 'invite-respond'
  | 'role-update'
  | 'member-remove'
  | 'delete'
  | 'leave'
  | 'pairwise-send'
  | 'message-send';

export type ErroreGruppoRelay = {
  codice: string;
  groupId: GroupId;
  azione: AzioneGruppoRelay;
  targetId?: TacitusId;
};

export type AzioneChiamataRelay =
  | 'invite'
  | 'accept'
  | 'ice'
  | 'end'
  | 'media-state'
  | 'group-join'
  | 'group-leave'
  | 'group-signal';

export type ErroreChiamataRelay = {
  codice: string;
  richiesta: string;
  azione: AzioneChiamataRelay;
  callId?: string;
  groupId?: GroupId;
  toId?: TacitusId;
};

export type InviaInvitoChiamataPayload = {
  toId: TacitusId;
  callId: string;
  video: boolean;
  body: string;
};

export type AccettaChiamataPayload = {
  toId: TacitusId;
  toDeviceId?: string;
  callId: string;
  video: boolean;
  body: string;
};

export type InviaIceChiamataPayload = {
  toId: TacitusId;
  toDeviceId?: string;
  callId: string;
  body: string;
};

export type TerminaChiamataPayload = {
  toId: TacitusId;
  toDeviceId?: string;
  callId: string;
  reason: CallEndReason;
};

export type InviaStatoMediaChiamataPayload = {
  toId: TacitusId;
  toDeviceId?: string;
  callId: string;
  body: string;
};

export type InviaSegnaleChiamataGruppoPayload = {
  groupId: GroupId;
  toId: TacitusId;
  toDeviceId?: string;
  signalKind: GroupCallSignalKind;
  body: string;
};

export type SincronizzaRevocheGruppoPayload = {
  groupId: GroupId;
  offset: number;
  revocations: Array<{
    targetId: TacitusId;
    epoch: number;
    revocationSignature: string;
  }>;
};

export type PubblicaPrekeyPairingPayload = {
  tacitusId: TacitusId;
  deviceId: string;
  bundle: string;
};

export type PrekeyPairingRecuperata = {
  deviceId: string;
  bundle: string;
  commitment: string;
  expiresAt: number;
};

export type UniscitiAlGruppoPayload = {
  groupId: GroupId;
  groupName: string;
  creatorId: TacitusId;
  creatorNickname: string;
  creatorIdentityNickname?: string;
  creatorPublicKey: string;
  memberEpoch: number;
  memberSignature: string;
  revocations: Array<{
    targetId: TacitusId;
    epoch: number;
    revocationSignature: string;
  }>;
};

export type InviaInvitoGruppoPayload = {
  groupId: GroupId;
  groupName: string;
  targetId: TacitusId;
  creatorNickname: string;
  creatorIdentityNickname?: string;
  creatorPublicKey: string;
  memberEpoch: number;
  memberSignature: string;
};

export type RimuoviMembroGruppoPayload = {
  groupId: GroupId;
  targetId: TacitusId;
  epoch: number;
  revocationSignature: string;
};

export type ChiaviPush = {
  p256dh: string;
  auth: string;
};

type RelayConnectionOptions = {
  leggiBlocchi: () => TacitusId[];
  onDisconnected: () => void;
  onError: (message: string) => void;
  onCallError?: (error: ErroreChiamataRelay) => void;
  onGroupError?: (error: ErroreGruppoRelay) => void;
  onGroupMessageConfirmed?: (richiesta: string) => void;
  onGroupMessageRejected?: (richiesta: string, codice: string) => void;
  onMessageConfirmed?: (richiesta: string) => void;
  onMessageRejected?: (richiesta: string, codice: string) => void;
  onPushError?: (message: string) => void;
  onSessionReplaced?: () => void;
  onDeviceRevoked?: () => void;
  onFrame: (frame: Exclude<RelayFrame, { tipo: 'conferma' }>) => void;
  onStateChanged: (
    state: RelayState,
    meta?: {
      vapidPublicKey: string | null;
      nickname?: string;
      identityNickname?: string;
      nicknameUpdatedAt?: number;
      blockedIds?: TacitusId[];
      mediaToken?: string;
      iceServers?: IceServerConfig[];
    },
  ) => void;
  random?: () => number;
};

export type RegistraPasskeyPayload = {
  credentialId: string;
  publicKey: string;
  rpId: string;
};

export type AutorizzaDispositivoPayload = {
  deviceId: string;
  label: string;
  devicePublicKey: string;
  epoch: number;
  authKind: 'direct' | 'webauthn';
  signature: string;
  keyBundle?: string;
  authenticatorData?: string;
  clientDataJson?: string;
};

export type RevocaDispositivoPayload = {
  targetDeviceId: string;
  epoch: number;
  authKind: 'direct' | 'webauthn';
  signature: string;
  authenticatorData?: string;
  clientDataJson?: string;
};

export type TipoSyncDispositivoWire =
  'handshake' | 'delta' | 'webrtc.offer' | 'webrtc.answer' | 'webrtc.ice';

export type RelayCommands = {
  aggiungiContatto: (tacitusId: TacitusId) => void;
  annullaIntento: (tacitusId: TacitusId) => void;
  inviaRichiestaContatto: (tacitusId: TacitusId, powNonce: number) => void;
  annullaRichiestaContatto: (tacitusId: TacitusId) => void;
  rispondiRichiestaContatto: (
    tacitusId: TacitusId,
    action: RispostaRichiestaContatto,
  ) => void;
  bloccaContatto: (tacitusId: TacitusId) => void;
  rimuoviContatto: (tacitusId: TacitusId) => void;
  sbloccaContatto: (tacitusId: TacitusId) => void;
  sincronizzaRiconnessioni: (contacts: readonly VoceRiconnessione[]) => void;
  inviaHandshake: (
    tacitusId: TacitusId,
    body: string,
    toDeviceId?: string,
  ) => void;
  inviaMessaggio: (
    tacitusId: TacitusId,
    body: string,
    toDeviceId?: string,
  ) => string | void;
  uniscitiAlGruppo: (params: UniscitiAlGruppoPayload) => void;
  sincronizzaRevocheGruppo?: (params: SincronizzaRevocheGruppoPayload) => void;
  inviaInvitoGruppo: (params: InviaInvitoGruppoPayload) => void;
  annullaInvitoGruppo: (groupId: GroupId, targetId: TacitusId) => void;
  rispondiInvitoGruppo: (groupId: GroupId, accepted: boolean) => void;
  aggiornaRuoloGruppo?: (params: {
    groupId: GroupId;
    targetId: TacitusId;
    azione: import('../../domain/ruoliGruppo').AzioneRuolo;
    epocaMembro: number;
    revisione: number;
    firma: string;
  }) => void;
  rimuoviMembroGruppo: (params: RimuoviMembroGruppoPayload) => void;
  eliminaGruppo: (groupId: GroupId, dissolutionSignature: string) => void;
  abbandonaGruppo: (groupId: GroupId) => void;
  inviaPairwiseGruppo: (
    groupId: GroupId,
    toId: TacitusId,
    kind: 'handshake' | 'sender_key',
    body: string,
    toDeviceId?: string,
  ) => void;
  inviaMessaggioGruppo: (groupId: GroupId, body: string) => string | void;
  iscriviPush: (endpoint: string, keys: ChiaviPush) => void;
  disiscriviPush: (endpoint: string) => void;
  registraPasskey?: (params: RegistraPasskeyPayload) => void;
  autorizzaDispositivo?: (params: AutorizzaDispositivoPayload) => void;
  revocaDispositivo?: (params: RevocaDispositivoPayload) => void;
  elencaDispositivi?: () => void;
  inviaSyncDispositivo?: (
    syncKind: TipoSyncDispositivoWire,
    body: string,
    toDeviceId?: string,
  ) => void;
  pubblicaPrekeyPairing?: (
    params: PubblicaPrekeyPairingPayload,
  ) => Promise<PublishedPairingPrekey>;
  recuperaPrekeyPairing?: (
    deviceId: string,
  ) => Promise<PrekeyPairingRecuperata>;
  aggiornaNickname?: (
    nickname: string,
    updatedAt: number,
    signature: Uint8Array,
  ) => Promise<{ nickname: string; updatedAt: number }>;
  inviaInvitoChiamata?: (params: InviaInvitoChiamataPayload) => string | void;
  accettaChiamata?: (params: AccettaChiamataPayload) => string | void;
  inviaIceChiamata?: (params: InviaIceChiamataPayload) => string | void;
  terminaChiamata?: (params: TerminaChiamataPayload) => string | void;
  inviaStatoMediaChiamata?: (
    params: InviaStatoMediaChiamataPayload,
  ) => string | void;
  entraChiamataGruppo?: (groupId: GroupId, video: boolean) => string | void;
  esciChiamataGruppo?: (groupId: GroupId) => void;
  inviaSegnaleChiamataGruppo?: (
    params: InviaSegnaleChiamataGruppoPayload,
  ) => string | void;
};

export type RelayConnection = RelayCommands & {
  close: () => void;
  connect: (identity: LocalIdentity) => void;
};

const CONNECTION_ERROR_MESSAGE = 'Connessione non riuscita.';
const NICKNAME_UPDATE_TIMEOUT_MS = 10_000;
const PAIRING_PREKEY_TIMEOUT_MS = 10_000;
const MAX_PENDING_CALL_REQUESTS = 256;

export const createRelayConnection = ({
  leggiBlocchi,
  onDisconnected,
  onError,
  onCallError,
  onGroupError,
  onGroupMessageConfirmed,
  onGroupMessageRejected,
  onMessageConfirmed,
  onMessageRejected,
  onPushError,
  onSessionReplaced,
  onDeviceRevoked,
  onFrame,
  onStateChanged,
  random = Math.random,
}: RelayConnectionOptions): RelayConnection => {
  let currentIdentity: LocalIdentity | undefined;
  let reconnectTimer: number | undefined;
  const reconnectPolicy = createReconnectBackoffPolicy({ random });
  let lifecycleListenersAttached = false;
  const richiesteModificaBlocchiPendenti = new Set<string>();
  const richiesteMessaggiPendenti = new Map<string, TacitusId>();
  const richiesteGruppoPendenti = new Map<
    string,
    Omit<ErroreGruppoRelay, 'codice'>
  >();
  const richiesteChiamataPendenti = new Map<
    string,
    Omit<ErroreChiamataRelay, 'codice' | 'richiesta'>
  >();
  const richiestePushPendenti = new Map<string, 'subscribe' | 'unsubscribe'>();
  const richiesteSyncPendenti = new Set<string>();
  const richiesteNicknamePendenti = new Map<
    string,
    {
      resolve: (value: { nickname: string; updatedAt: number }) => void;
      reject: (reason: Error) => void;
      timer: number;
    }
  >();
  const richiestePairingPublishPendenti = new Map<
    string,
    {
      resolve: (value: PublishedPairingPrekey) => void;
      reject: (reason: Error) => void;
      timer: number;
    }
  >();
  const richiestePairingFetchPendenti = new Map<
    string,
    {
      resolve: (value: PrekeyPairingRecuperata) => void;
      reject: (reason: Error) => void;
      timer: number;
    }
  >();
  let socket: WebSocket | undefined;

  const rejectPendingNicknameRequests = (message: string) => {
    for (const pending of richiesteNicknamePendenti.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
    richiesteNicknamePendenti.clear();
  };

  const rejectPendingPairingRequests = (message: string) => {
    for (const pending of richiestePairingPublishPendenti.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
    richiestePairingPublishPendenti.clear();
    for (const pending of richiestePairingFetchPendenti.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
    richiestePairingFetchPendenti.clear();
  };

  const clearPendingRequests = () => {
    richiesteModificaBlocchiPendenti.clear();
    richiesteMessaggiPendenti.clear();
    richiesteGruppoPendenti.clear();
    richiesteChiamataPendenti.clear();
    richiestePushPendenti.clear();
    richiesteSyncPendenti.clear();
    rejectPendingNicknameRequests('Connessione interrotta.');
    rejectPendingPairingRequests('Connessione interrotta.');
  };

  const shouldReportConnectionError = (): boolean => {
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
      return false;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return false;
    }
    return true;
  };

  const send = (type: string, fields: Record<string, unknown>) => {
    if (socket?.readyState !== WebSocket.OPEN) {
      throw new Error('Connessione non disponibile.');
    }
    const requestId = crypto.randomUUID();
    socket.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type,
        request_id: requestId,
        ...fields,
      }),
    );
    return requestId;
  };

  const sendGroup = (
    type: string,
    fields: Record<string, unknown>,
    pending: Omit<ErroreGruppoRelay, 'codice'>,
  ) => {
    const requestId = send(type, fields);
    richiesteGruppoPendenti.set(requestId, pending);
    return requestId;
  };

  const sendCall = (
    type: string,
    fields: Record<string, unknown>,
    pending: Omit<ErroreChiamataRelay, 'codice' | 'richiesta'>,
  ) => {
    const requestId = send(type, fields);
    if (richiesteChiamataPendenti.size >= MAX_PENDING_CALL_REQUESTS) {
      const oldest = richiesteChiamataPendenti.keys().next().value;
      if (oldest !== undefined) richiesteChiamataPendenti.delete(oldest);
    }
    richiesteChiamataPendenti.set(requestId, pending);
    return requestId;
  };

  const handleFrame = async (
    value: string,
    identity: LocalIdentity,
    source: WebSocket,
  ) => {
    if (socket !== source || source.readyState !== WebSocket.OPEN) return;
    const frame = parseRelayFrame(value);
    if (frame.tipo === 'autenticazione-richiesta') {
      const signature = await authenticationSignature(identity, frame.nonce);
      if (
        currentIdentity !== identity ||
        socket !== source ||
        source.readyState !== WebSocket.OPEN
      )
        return;
      socket.send(
        JSON.stringify({
          v: PROTOCOL_VERSION,
          type: 'auth.respond',
          nickname: identity.nickname,
          ...(identity.identityNickname
            ? { identity_nickname: identity.identityNickname }
            : {}),
          public_key: toBase64Url(identity.publicKey),
          signature: toBase64Url(signature),
          features: [...RELAY_CLIENT_FEATURES],
          ...(identity.deviceId ? { device_id: identity.deviceId } : {}),
          ...(identity.label ? { label: identity.label } : {}),
          tacitus_id: identity.tacitusId,
        }),
      );
      socket.send(
        JSON.stringify({
          v: PROTOCOL_VERSION,
          type: 'contact.blocks.sync',
          tacitus_ids: leggiBlocchi().slice(0, MASSIMO_BLOCCHI_PER_IDENTITA),
        }),
      );
      return;
    }
    if (frame.tipo === 'autenticazione-completata') {
      reconnectPolicy.reset();
      onStateChanged('online', {
        vapidPublicKey: frame.vapidPublicKey ?? null,
        nickname: frame.nickname,
        ...(frame.identityNickname
          ? { identityNickname: frame.identityNickname }
          : {}),
        ...(frame.nicknameUpdatedAt !== undefined
          ? { nicknameUpdatedAt: frame.nicknameUpdatedAt }
          : {}),
        ...(frame.blockedIds !== undefined
          ? { blockedIds: frame.blockedIds }
          : {}),
        ...(frame.mediaToken !== undefined
          ? { mediaToken: frame.mediaToken }
          : {}),
        ...(frame.iceServers !== undefined
          ? { iceServers: frame.iceServers }
          : {}),
      });
      return;
    }
    if (frame.tipo === 'errore') {
      const pendente = frame.richiesta
        ? richiesteGruppoPendenti.get(frame.richiesta)
        : undefined;
      const chiamataPendente = frame.richiesta
        ? richiesteChiamataPendenti.get(frame.richiesta)
        : undefined;
      const pushPendente = frame.richiesta
        ? richiestePushPendenti.get(frame.richiesta)
        : undefined;
      const syncPendente = frame.richiesta
        ? richiesteSyncPendenti.delete(frame.richiesta)
        : false;
      const messaggioPendente = frame.richiesta
        ? richiesteMessaggiPendenti.has(frame.richiesta)
        : false;
      const nicknamePendente = frame.richiesta
        ? richiesteNicknamePendenti.get(frame.richiesta)
        : undefined;
      const pairingPublishPendente = frame.richiesta
        ? richiestePairingPublishPendenti.get(frame.richiesta)
        : undefined;
      const pairingFetchPendente = frame.richiesta
        ? richiestePairingFetchPendenti.get(frame.richiesta)
        : undefined;
      if (frame.richiesta) {
        richiesteGruppoPendenti.delete(frame.richiesta);
        richiesteChiamataPendenti.delete(frame.richiesta);
        richiestePushPendenti.delete(frame.richiesta);
        richiesteMessaggiPendenti.delete(frame.richiesta);
        richiesteNicknamePendenti.delete(frame.richiesta);
        richiestePairingPublishPendenti.delete(frame.richiesta);
        richiestePairingFetchPendenti.delete(frame.richiesta);
      }
      if (pendente) {
        onGroupError?.({ codice: frame.codice, ...pendente });
        if (pendente.azione === 'message-send' && frame.richiesta) {
          onGroupMessageRejected?.(frame.richiesta, frame.codice);
        }
      }
      if (chiamataPendente && frame.richiesta) {
        onCallError?.({
          codice: frame.codice,
          richiesta: frame.richiesta,
          ...chiamataPendente,
        });
      }
      if (messaggioPendente && frame.richiesta) {
        onMessageRejected?.(frame.richiesta, frame.codice);
      }
      const errorMessage =
        RELAY_ERROR_LABELS[frame.codice] ?? 'Operazione rifiutata.';
      if (nicknamePendente) {
        clearTimeout(nicknamePendente.timer);
        nicknamePendente.reject(new Error(errorMessage));
      }
      if (pairingPublishPendente) {
        clearTimeout(pairingPublishPendente.timer);
        pairingPublishPendente.reject(new Error(errorMessage));
      }
      if (pairingFetchPendente) {
        clearTimeout(pairingFetchPendente.timer);
        pairingFetchPendente.reject(new Error(errorMessage));
      }
      if (pushPendente === 'subscribe') {
        onPushError?.(errorMessage);
      }
      const suppressRaceToast =
        Boolean(nicknamePendente) ||
        Boolean(pairingPublishPendente) ||
        Boolean(pairingFetchPendente) ||
        syncPendente ||
        (pushPendente === 'subscribe' && onPushError !== undefined) ||
        pushPendente === 'unsubscribe' ||
        (pendente?.azione === 'pairwise-send' &&
          frame.codice === 'contact_unavailable') ||
        (pendente?.azione === 'leave' &&
          frame.codice === 'group_unavailable') ||
        ((chiamataPendente?.azione === 'ice' ||
          chiamataPendente?.azione === 'end' ||
          chiamataPendente?.azione === 'media-state') &&
          frame.codice === 'contact_unavailable') ||
        (chiamataPendente?.azione === 'group-signal' &&
          (frame.codice === 'contact_unavailable' ||
            frame.codice === 'group_unavailable')) ||
        (chiamataPendente?.azione === 'group-leave' &&
          frame.codice === 'group_unavailable');
      if (!suppressRaceToast) {
        onError(errorMessage);
      }
      if (
        frame.richiesta &&
        richiesteModificaBlocchiPendenti.delete(frame.richiesta)
      ) {
        socket?.close();
      }
      return;
    }
    if (frame.tipo === 'conferma') {
      richiesteModificaBlocchiPendenti.delete(frame.richiesta);
      richiesteSyncPendenti.delete(frame.richiesta);
      const gruppoPendente = richiesteGruppoPendenti.get(frame.richiesta);
      richiesteGruppoPendenti.delete(frame.richiesta);
      richiesteChiamataPendenti.delete(frame.richiesta);
      richiestePushPendenti.delete(frame.richiesta);
      if (richiesteMessaggiPendenti.delete(frame.richiesta)) {
        onMessageConfirmed?.(frame.richiesta);
      }
      if (gruppoPendente?.azione === 'message-send') {
        onGroupMessageConfirmed?.(frame.richiesta);
      }
      return;
    }
    if (frame.tipo === 'push-iscritto' || frame.tipo === 'push-disiscritto') {
      richiestePushPendenti.delete(frame.richiesta);
      onFrame(frame);
      return;
    }
    if (frame.tipo === 'contatto-sbloccato') {
      if (frame.richiesta) {
        richiesteModificaBlocchiPendenti.delete(frame.richiesta);
      }
      onFrame(frame);
      return;
    }
    if (frame.tipo === 'prekey-pairing-pubblicata') {
      const pending = richiestePairingPublishPendenti.get(frame.richiesta);
      if (pending) {
        clearTimeout(pending.timer);
        richiestePairingPublishPendenti.delete(frame.richiesta);
        pending.resolve({
          commitment: frame.commitment,
          expiresAt: frame.scadeIl,
        });
        return;
      }
    }
    if (frame.tipo === 'prekey-pairing-ricevuta') {
      const pending = richiestePairingFetchPendenti.get(frame.richiesta);
      if (pending) {
        clearTimeout(pending.timer);
        richiestePairingFetchPendenti.delete(frame.richiesta);
        pending.resolve({
          deviceId: frame.deviceId,
          bundle: frame.bundle,
          commitment: frame.commitment,
          expiresAt: frame.scadeIl,
        });
        return;
      }
    }
    if (frame.tipo === 'nickname-identita-aggiornato' && frame.richiesta) {
      const nicknamePendente = richiesteNicknamePendenti.get(frame.richiesta);
      if (nicknamePendente) {
        clearTimeout(nicknamePendente.timer);
        richiesteNicknamePendenti.delete(frame.richiesta);
        nicknamePendente.resolve({
          nickname: frame.nickname,
          updatedAt: frame.aggiornatoIl,
        });
      }
    }
    if (
      frame.tipo !== 'nickname-identita-aggiornato' &&
      'richiesta' in frame &&
      frame.richiesta
    ) {
      richiesteGruppoPendenti.delete(frame.richiesta);
      richiesteChiamataPendenti.delete(frame.richiesta);
    }
    onFrame(frame);
  };

  const openSocket = (identity: LocalIdentity, isReconnect: boolean) => {
    if (!isReconnect) {
      reconnectPolicy.reset();
    }
    currentIdentity = identity;
    clearPendingRequests();
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    socket?.close();
    onDisconnected();
    onStateChanged('connecting');

    const nextSocket = new WebSocket(resolveRelaySocketUrl());
    socket = nextSocket;
    let receiveQueue = Promise.resolve();
    let failureRecorded = false;
    const recordFailure = () => {
      if (failureRecorded) return;
      failureRecorded = true;
      if (reconnectPolicy.recordFailure(shouldReportConnectionError())) {
        onError(CONNECTION_ERROR_MESSAGE);
      }
    };
    nextSocket.onmessage = ({ data }) => {
      receiveQueue = receiveQueue
        .then(() => handleFrame(String(data), identity, nextSocket))
        .catch(() => {
          if (socket === nextSocket) onError('Frame ricevuto non valido.');
        });
    };
    nextSocket.onerror = () => {
      if (socket === nextSocket) recordFailure();
    };
    nextSocket.onclose = event => {
      if (socket !== nextSocket) return;
      socket = undefined;
      clearPendingRequests();
      onDisconnected();
      const closeReason = event?.reason;
      const closeCode = event?.code;
      if (closeReason === 'session replaced') {
        currentIdentity = undefined;
        detachLifecycleListeners();
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
        onSessionReplaced?.();
        return;
      }
      if (closeCode === 4001 || closeReason === 'device revoked') {
        currentIdentity = undefined;
        detachLifecycleListeners();
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
        if (onDeviceRevoked) {
          onDeviceRevoked();
        } else {
          onError('Questo dispositivo è stato rimosso.');
        }
        return;
      }
      if (currentIdentity === identity) {
        recordFailure();
        if (typeof navigator === 'undefined' || navigator.onLine !== false) {
          const delayMs = reconnectPolicy.nextDelayMs();
          reconnectTimer = window.setTimeout(
            () => openSocket(identity, true),
            delayMs,
          );
        }
      }
    };
  };

  const pauseReconnectWhileOffline = () => {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
  };

  const reconnectIfResumed = () => {
    if (!currentIdentity) return;
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }
    if (
      socket === undefined ||
      socket.readyState === WebSocket.CLOSED ||
      socket.readyState === WebSocket.CLOSING
    ) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      openSocket(currentIdentity, true);
    }
  };

  const reconnectOnOnline = () => {
    reconnectPolicy.resetAttempts();
    reconnectIfResumed();
  };

  const attachLifecycleListeners = () => {
    if (lifecycleListenersAttached) return;
    lifecycleListenersAttached = true;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', reconnectIfResumed);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', reconnectOnOnline);
      window.addEventListener('offline', pauseReconnectWhileOffline);
    }
  };

  const detachLifecycleListeners = () => {
    if (!lifecycleListenersAttached) return;
    lifecycleListenersAttached = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', reconnectIfResumed);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', reconnectOnOnline);
      window.removeEventListener('offline', pauseReconnectWhileOffline);
    }
  };

  const connect = (identity: LocalIdentity) => {
    attachLifecycleListeners();
    openSocket(identity, false);
  };

  const close = () => {
    currentIdentity = undefined;
    reconnectPolicy.reset();
    detachLifecycleListeners();
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    clearPendingRequests();
    const currentSocket = socket;
    socket = undefined;
    currentSocket?.close();
    onDisconnected();
  };

  return {
    abbandonaGruppo: groupId => {
      sendGroup(
        'group.leave',
        { group_id: groupId },
        { groupId, azione: 'leave' },
      );
    },
    aggiungiContatto: tacitusId =>
      send('contact.add', { tacitus_id: tacitusId }),
    annullaIntento: tacitusId =>
      send('contact.cancel', { tacitus_id: tacitusId }),
    annullaInvitoGruppo: (groupId, targetId) => {
      sendGroup(
        'group.invite.cancel',
        { group_id: groupId, target_id: targetId },
        { groupId, azione: 'invite-cancel', targetId },
      );
    },
    bloccaContatto: tacitusId => {
      richiesteModificaBlocchiPendenti.add(
        send('contact.block', { tacitus_id: tacitusId }),
      );
    },
    close,
    connect,
    disiscriviPush: endpoint => {
      richiestePushPendenti.set(
        send('push.unsubscribe', { endpoint }),
        'unsubscribe',
      );
    },
    eliminaGruppo: (groupId, dissolutionSignature) => {
      sendGroup(
        'group.delete',
        {
          group_id: groupId,
          dissolution_signature: dissolutionSignature,
        },
        { groupId, azione: 'delete' },
      );
    },
    annullaRichiestaContatto: tacitusId =>
      send('contact.request.cancel', { tacitus_id: tacitusId }),
    inviaRichiestaContatto: (tacitusId, powNonce) =>
      send('contact.request', {
        tacitus_id: tacitusId,
        pow_nonce: powNonce,
      }),
    rispondiRichiestaContatto: (tacitusId, action) =>
      send('contact.request.respond', {
        tacitus_id: tacitusId,
        action,
      }),
    inviaHandshake: (tacitusId, body, toDeviceId) =>
      send('handshake.send', {
        to_id: tacitusId,
        body,
        ...(toDeviceId ? { to_device_id: toDeviceId } : {}),
      }),
    inviaInvitoGruppo: params => {
      sendGroup(
        'group.invite.send',
        {
          group_id: params.groupId,
          group_name: params.groupName,
          target_id: params.targetId,
          creator_nickname: params.creatorNickname,
          ...(params.creatorIdentityNickname
            ? { creator_identity_nickname: params.creatorIdentityNickname }
            : {}),
          creator_public_key: params.creatorPublicKey,
          member_epoch: params.memberEpoch,
          member_signature: params.memberSignature,
        },
        {
          groupId: params.groupId,
          azione: 'invite-send',
          targetId: params.targetId,
        },
      );
    },
    inviaMessaggio: (tacitusId, body, toDeviceId) => {
      const requestId = send('message.send', {
        to_id: tacitusId,
        body,
        ...(toDeviceId ? { to_device_id: toDeviceId } : {}),
      });
      richiesteMessaggiPendenti.set(requestId, tacitusId);
      return requestId;
    },
    inviaMessaggioGruppo: (groupId, body) =>
      sendGroup(
        'group.message.send',
        { group_id: groupId, body },
        { groupId, azione: 'message-send' },
      ),
    inviaPairwiseGruppo: (groupId, toId, kind, body, toDeviceId) => {
      sendGroup(
        'group.pairwise.send',
        {
          group_id: groupId,
          to_id: toId,
          kind,
          body,
          ...(toDeviceId ? { to_device_id: toDeviceId } : {}),
        },
        { groupId, azione: 'pairwise-send', targetId: toId },
      );
    },
    iscriviPush: (endpoint, keys) => {
      richiestePushPendenti.set(
        send('push.subscribe', {
          endpoint,
          keys: {
            p256dh: keys.p256dh,
            auth: keys.auth,
          },
        }),
        'subscribe',
      );
    },
    rimuoviContatto: tacitusId =>
      send('contact.remove', { tacitus_id: tacitusId }),
    aggiornaRuoloGruppo: params => {
      sendGroup(
        'group.roles.update',
        {
          group_id: params.groupId,
          target_id: params.targetId,
          action: params.azione,
          revision: params.revisione,
          member_epoch: params.epocaMembro,
          signature: params.firma,
        },
        {
          groupId: params.groupId,
          azione: 'role-update',
          targetId: params.targetId,
        },
      );
    },
    rimuoviMembroGruppo: params => {
      sendGroup(
        'group.member.remove',
        {
          group_id: params.groupId,
          target_id: params.targetId,
          epoch: params.epoch,
          revocation_signature: params.revocationSignature,
        },
        {
          groupId: params.groupId,
          azione: 'member-remove',
          targetId: params.targetId,
        },
      );
    },
    rispondiInvitoGruppo: (groupId, accepted) => {
      sendGroup(
        'group.invite.respond',
        { group_id: groupId, accepted },
        { groupId, azione: 'invite-respond' },
      );
    },
    sbloccaContatto: tacitusId => {
      richiesteModificaBlocchiPendenti.add(
        send('contact.unblock', { tacitus_id: tacitusId }),
      );
    },
    sincronizzaRiconnessioni: contacts => {
      if (contacts.length === 0) return;
      const bounded = contacts.slice(0, MAX_RECONNECT_RECEIPTS);
      for (
        let offset = 0;
        offset < bounded.length;
        offset += MAX_RECONNECT_RECEIPTS_PER_FRAME
      ) {
        const chunk = bounded.slice(
          offset,
          offset + MAX_RECONNECT_RECEIPTS_PER_FRAME,
        );
        send('contact.reconnect.sync', {
          contacts: chunk.map(contact => ({
            tacitus_id: contact.tacitusId,
            nickname: contact.nickname,
            public_key: contact.publicKey,
            signature: contact.signature,
          })),
        });
      }
    },
    uniscitiAlGruppo: params => {
      const initialRevocations = params.revocations.slice(
        0,
        MAX_GROUP_REVOCATIONS_PER_FRAME,
      );
      sendGroup(
        'group.join',
        {
          group_id: params.groupId,
          group_name: params.groupName,
          creator_id: params.creatorId,
          creator_nickname: params.creatorNickname,
          ...(params.creatorIdentityNickname
            ? { creator_identity_nickname: params.creatorIdentityNickname }
            : {}),
          creator_public_key: params.creatorPublicKey,
          member_epoch: params.memberEpoch,
          member_signature: params.memberSignature,
          revocations: initialRevocations.map(rev => ({
            target_id: rev.targetId,
            epoch: rev.epoch,
            revocation_signature: rev.revocationSignature,
          })),
        },
        { groupId: params.groupId, azione: 'join' },
      );
      for (
        let offset = MAX_GROUP_REVOCATIONS_PER_FRAME;
        offset < params.revocations.length;
        offset += MAX_GROUP_REVOCATIONS_PER_FRAME
      ) {
        const chunk = params.revocations.slice(
          offset,
          offset + MAX_GROUP_REVOCATIONS_PER_FRAME,
        );
        sendGroup(
          'group.revocations.sync',
          {
            group_id: params.groupId,
            offset,
            revocations: chunk.map(rev => ({
              target_id: rev.targetId,
              epoch: rev.epoch,
              revocation_signature: rev.revocationSignature,
            })),
          },
          { groupId: params.groupId, azione: 'revocations-sync' },
        );
      }
    },
    sincronizzaRevocheGruppo: params => {
      if (params.revocations.length === 0) {
        sendGroup(
          'group.revocations.sync',
          {
            group_id: params.groupId,
            offset: params.offset,
            revocations: [],
          },
          { groupId: params.groupId, azione: 'revocations-sync' },
        );
        return;
      }
      for (
        let i = 0;
        i < params.revocations.length;
        i += MAX_GROUP_REVOCATIONS_PER_FRAME
      ) {
        const chunk = params.revocations.slice(
          i,
          i + MAX_GROUP_REVOCATIONS_PER_FRAME,
        );
        sendGroup(
          'group.revocations.sync',
          {
            group_id: params.groupId,
            offset: params.offset + i,
            revocations: chunk.map(rev => ({
              target_id: rev.targetId,
              epoch: rev.epoch,
              revocation_signature: rev.revocationSignature,
            })),
          },
          { groupId: params.groupId, azione: 'revocations-sync' },
        );
      }
    },
    registraPasskey: params => {
      send('device.passkey.register', {
        credential_id: params.credentialId,
        public_key: params.publicKey,
        rp_id: params.rpId,
      });
    },
    autorizzaDispositivo: params => {
      send('device.authorize', {
        device_id: params.deviceId,
        label: params.label,
        device_public_key: params.devicePublicKey,
        epoch: params.epoch,
        auth_kind: params.authKind,
        signature: params.signature,
        ...(params.keyBundle ? { key_bundle: params.keyBundle } : {}),
        ...(params.authenticatorData
          ? { authenticator_data: params.authenticatorData }
          : {}),
        ...(params.clientDataJson
          ? { client_data_json: params.clientDataJson }
          : {}),
      });
    },
    revocaDispositivo: params => {
      send('device.revoke', {
        target_device_id: params.targetDeviceId,
        epoch: params.epoch,
        auth_kind: params.authKind,
        signature: params.signature,
        ...(params.authenticatorData
          ? { authenticator_data: params.authenticatorData }
          : {}),
        ...(params.clientDataJson
          ? { client_data_json: params.clientDataJson }
          : {}),
      });
    },
    elencaDispositivi: () => {
      send('device.list', {});
    },
    inviaSyncDispositivo: (syncKind, body, toDeviceId) => {
      const requestId = send('device.sync.send', {
        sync_kind: syncKind,
        body,
        ...(toDeviceId ? { to_device_id: toDeviceId } : {}),
      });
      richiesteSyncPendenti.add(requestId);
    },
    pubblicaPrekeyPairing: params =>
      new Promise((resolve, reject) => {
        if (socket?.readyState !== WebSocket.OPEN) {
          reject(new Error('Connessione non disponibile.'));
          return;
        }
        const requestId = send('device.pairing.publish', {
          tacitus_id: params.tacitusId,
          device_id: params.deviceId,
          bundle: params.bundle,
        });
        const timer = window.setTimeout(() => {
          if (!richiestePairingPublishPendenti.delete(requestId)) return;
          reject(
            new Error(
              'Tempo scaduto durante la pubblicazione del codice di collegamento.',
            ),
          );
        }, PAIRING_PREKEY_TIMEOUT_MS);
        richiestePairingPublishPendenti.set(requestId, {
          resolve,
          reject,
          timer,
        });
      }),
    recuperaPrekeyPairing: deviceId =>
      new Promise((resolve, reject) => {
        if (socket?.readyState !== WebSocket.OPEN) {
          reject(new Error('Connessione non disponibile.'));
          return;
        }
        const requestId = send('device.pairing.fetch', {
          device_id: deviceId,
        });
        const timer = window.setTimeout(() => {
          if (!richiestePairingFetchPendenti.delete(requestId)) return;
          reject(
            new Error(
              'Tempo scaduto durante il recupero dei dati del dispositivo.',
            ),
          );
        }, PAIRING_PREKEY_TIMEOUT_MS);
        richiestePairingFetchPendenti.set(requestId, {
          resolve,
          reject,
          timer,
        });
      }),
    aggiornaNickname: (nickname, updatedAt, signature) =>
      new Promise((resolve, reject) => {
        if (socket?.readyState !== WebSocket.OPEN) {
          reject(
            new Error(
              'Connettiti alla rete per cambiare nickname e aggiornare i tuoi contatti.',
            ),
          );
          return;
        }
        const requestId = send('identity.nickname.update', {
          nickname,
          updated_at: updatedAt,
          signature: toBase64Url(signature),
        });
        const timer = window.setTimeout(() => {
          if (!richiesteNicknamePendenti.delete(requestId)) return;
          reject(
            new Error('Tempo scaduto durante l’aggiornamento del nickname.'),
          );
        }, NICKNAME_UPDATE_TIMEOUT_MS);
        richiesteNicknamePendenti.set(requestId, { resolve, reject, timer });
      }),
    inviaInvitoChiamata: params =>
      sendCall(
        'call.invite',
        {
          to_id: params.toId,
          call_id: params.callId,
          video: params.video,
          body: params.body,
        },
        { azione: 'invite', callId: params.callId, toId: params.toId },
      ),
    accettaChiamata: params =>
      sendCall(
        'call.accept',
        {
          to_id: params.toId,
          ...(params.toDeviceId ? { to_device_id: params.toDeviceId } : {}),
          call_id: params.callId,
          video: params.video,
          body: params.body,
        },
        { azione: 'accept', callId: params.callId, toId: params.toId },
      ),
    inviaIceChiamata: params =>
      sendCall(
        'call.ice',
        {
          to_id: params.toId,
          ...(params.toDeviceId ? { to_device_id: params.toDeviceId } : {}),
          call_id: params.callId,
          body: params.body,
        },
        { azione: 'ice', callId: params.callId, toId: params.toId },
      ),
    terminaChiamata: params =>
      sendCall(
        'call.hangup',
        {
          to_id: params.toId,
          ...(params.toDeviceId ? { to_device_id: params.toDeviceId } : {}),
          call_id: params.callId,
          reason: params.reason,
        },
        { azione: 'end', callId: params.callId, toId: params.toId },
      ),
    inviaStatoMediaChiamata: params =>
      sendCall(
        'call.media_state',
        {
          to_id: params.toId,
          ...(params.toDeviceId ? { to_device_id: params.toDeviceId } : {}),
          call_id: params.callId,
          body: params.body,
        },
        { azione: 'media-state', callId: params.callId, toId: params.toId },
      ),
    entraChiamataGruppo: (groupId, video) =>
      sendCall(
        'group.call.join',
        {
          group_id: groupId,
          video,
        },
        { azione: 'group-join', groupId },
      ),
    esciChiamataGruppo: groupId => {
      sendCall(
        'group.call.leave',
        {
          group_id: groupId,
        },
        { azione: 'group-leave', groupId },
      );
    },
    inviaSegnaleChiamataGruppo: params =>
      sendCall(
        'group.call.signal',
        {
          group_id: params.groupId,
          to_id: params.toId,
          ...(params.toDeviceId ? { to_device_id: params.toDeviceId } : {}),
          signal_kind: params.signalKind,
          body: params.body,
        },
        {
          azione: 'group-signal',
          groupId: params.groupId,
          toId: params.toId,
        },
      ),
  };
};

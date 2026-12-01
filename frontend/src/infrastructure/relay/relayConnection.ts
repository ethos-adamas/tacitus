import { isTauri } from '@tauri-apps/api/core';
import type { GroupId } from '../../domain/gruppi';
import {
  MAX_RECONNECT_RECEIPTS,
  OFFLINE_DELIVERY_FEATURE,
  RECONNECT_RECEIPT_FEATURE,
  type RicevutaRiconnessione,
  type RispostaRichiestaContatto,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import {
  authenticationSignature,
  type LinkedDeviceIdentity,
  type LocalIdentity,
} from '../identity/identityProvider';
import { toBase64Url } from '../encoding/base64Url';
import { parseRelayFrame, type RelayFrame } from './relayFrame';

const CLIENT_FEATURES = [
  RECONNECT_RECEIPT_FEATURE,
  'groups',
  OFFLINE_DELIVERY_FEATURE,
] as const;

type RelayState = 'connecting' | 'online';

export type VoceRiconnessione = RicevutaRiconnessione & {
  tacitusId: TacitusId;
};

export type AzioneGruppoRelay =
  | 'join'
  | 'invite-send'
  | 'invite-cancel'
  | 'invite-respond'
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

export type UniscitiAlGruppoPayload = {
  groupId: GroupId;
  groupName: string;
  creatorId: TacitusId;
  creatorNickname: string;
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
    meta?: { vapidPublicKey: string | null; nickname?: string },
  ) => void;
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
  inviaHandshake: (tacitusId: TacitusId, body: string) => void;
  inviaMessaggio: (tacitusId: TacitusId, body: string) => string | void;
  uniscitiAlGruppo: (params: UniscitiAlGruppoPayload) => void;
  inviaInvitoGruppo: (params: InviaInvitoGruppoPayload) => void;
  annullaInvitoGruppo: (groupId: GroupId, targetId: TacitusId) => void;
  rispondiInvitoGruppo: (groupId: GroupId, accepted: boolean) => void;
  rimuoviMembroGruppo: (params: RimuoviMembroGruppoPayload) => void;
  eliminaGruppo: (groupId: GroupId, dissolutionSignature: string) => void;
  abbandonaGruppo: (groupId: GroupId) => void;
  inviaPairwiseGruppo: (
    groupId: GroupId,
    toId: TacitusId,
    kind: 'handshake' | 'sender_key',
    body: string,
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
};

export type RelayConnection = RelayCommands & {
  close: () => void;
  connect: (identity: LocalIdentity) => void;
};

const errorLabels: Record<string, string> = {
  authentication_failed: 'Autenticazione fallita.',
  contact_unavailable: 'Il contatto non è disponibile.',
  group_dissolved: 'Questo Gruppo è stato eliminato dal Creatore.',
  group_member_revoked: 'Sei stato rimosso da questo Gruppo.',
  group_unavailable: 'Il Gruppo non è disponibile.',
  identity_collision: 'Collisione del Tacitus ID: crea una nuova Identità.',
  invalid_request: 'Richiesta non valida.',
  offline_queue_full:
    'La coda offline del contatto è piena (massimo 200 messaggi). Riprova quando torna online.',
  payload_too_large: 'Dati inviati troppo grandi.',
  rate_limited:
    'Hai inviato troppe richieste di contatto. Attendi qualche minuto e riprova.',
  server_busy: 'Server temporaneamente occupato.',
  server_unavailable: 'Server temporaneamente non disponibile.',
  too_many_contacts:
    'Puoi avere al massimo 5 Intenti in attesa. Annullane uno prima di aggiungerne un altro.',
  too_many_groups: 'Hai raggiunto il limite massimo di Gruppi o inviti.',
};

const CONNECTION_ERROR_MESSAGE = 'Connessione al server non riuscita.';
const CONSECUTIVE_CONNECTION_FAILURES_FOR_ERROR = 3;

const socketUrl = () =>
  import.meta.env.VITE_RELAY_URL ??
  (isTauri()
    ? 'wss://tacitus.ethos-adamas.it/ws'
    : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);

export type LinkedDeviceAuthProbe =
  | { authorized: true; nickname: string }
  | { authorized: false; reason: string };

export const probeLinkedDeviceAuthorization = (
  identity: LinkedDeviceIdentity,
): Promise<LinkedDeviceAuthProbe> =>
  new Promise(resolve => {
    let settled = false;
    const probeSocket = new WebSocket(socketUrl());
    const finish = (result: LinkedDeviceAuthProbe) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        probeSocket.close();
      } catch {
        // Ignore close errors.
      }
      resolve(result);
    };
    const timer = window.setTimeout(
      () =>
        finish({
          authorized: false,
          reason: 'Server non raggiungibile. Riprova tra qualche secondo.',
        }),
      8_000,
    );
    probeSocket.onmessage = ({ data }) => {
      void (async () => {
        try {
          const frame = parseRelayFrame(String(data));
          if (frame.tipo === 'autenticazione-richiesta') {
            const signature = await authenticationSignature(
              identity,
              frame.nonce,
            );
            if (settled || probeSocket.readyState !== WebSocket.OPEN) return;
            probeSocket.send(
              JSON.stringify({
                v: 3,
                type: 'auth.respond',
                nickname: identity.nickname,
                public_key: toBase64Url(identity.publicKey),
                signature: toBase64Url(signature),
                features: [...CLIENT_FEATURES],
                device_id: identity.deviceId,
                tacitus_id: identity.tacitusId,
              }),
            );
            probeSocket.send(
              JSON.stringify({
                v: 3,
                type: 'contact.blocks.sync',
                tacitus_ids: [],
              }),
            );
            return;
          }
          if (frame.tipo === 'autenticazione-completata') {
            finish({ authorized: true, nickname: frame.nickname });
            return;
          }
          if (frame.tipo === 'errore') {
            finish({
              authorized: false,
              reason:
                frame.codice === 'authentication_failed'
                  ? 'Dispositivo non ancora autorizzato. Approva il codice sull’altro dispositivo e riprova.'
                  : (errorLabels[frame.codice] ??
                    'Autorizzazione non completata.'),
            });
          }
        } catch {
          finish({
            authorized: false,
            reason: 'Risposta del server non valida.',
          });
        }
      })();
    };
    probeSocket.onerror = () =>
      finish({
        authorized: false,
        reason: 'Connessione al server non riuscita.',
      });
    probeSocket.onclose = () =>
      finish({
        authorized: false,
        reason: 'In attesa di autorizzazione sull’altro dispositivo.',
      });
  });

export const createRelayConnection = ({
  leggiBlocchi,
  onDisconnected,
  onError,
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
}: RelayConnectionOptions): RelayConnection => {
  let currentIdentity: LocalIdentity | undefined;
  let reconnectTimer: number | undefined;
  let consecutiveFailures = 0;
  let reportedConnectionError = false;
  let lifecycleListenersAttached = false;
  const richiesteModificaBlocchiPendenti = new Set<string>();
  const richiesteMessaggiPendenti = new Map<string, TacitusId>();
  const richiesteGruppoPendenti = new Map<
    string,
    Omit<ErroreGruppoRelay, 'codice'>
  >();
  const richiestePushPendenti = new Map<string, 'subscribe' | 'unsubscribe'>();
  let socket: WebSocket | undefined;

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
        v: 3,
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
          v: 3,
          type: 'auth.respond',
          nickname: identity.nickname,
          public_key: toBase64Url(identity.publicKey),
          signature: toBase64Url(signature),
          features: [...CLIENT_FEATURES],
          ...(identity.provider === 'linked-device'
            ? {
                device_id: identity.deviceId,
                tacitus_id: identity.tacitusId,
              }
            : {}),
        }),
      );
      socket.send(
        JSON.stringify({
          v: 3,
          type: 'contact.blocks.sync',
          tacitus_ids: leggiBlocchi(),
        }),
      );
      return;
    }
    if (frame.tipo === 'autenticazione-completata') {
      consecutiveFailures = 0;
      reportedConnectionError = false;
      onStateChanged('online', {
        vapidPublicKey: frame.vapidPublicKey ?? null,
        nickname: frame.nickname,
      });
      return;
    }
    if (frame.tipo === 'errore') {
      const pendente = frame.richiesta
        ? richiesteGruppoPendenti.get(frame.richiesta)
        : undefined;
      const pushPendente = frame.richiesta
        ? richiestePushPendenti.get(frame.richiesta)
        : undefined;
      const messaggioPendente = frame.richiesta
        ? richiesteMessaggiPendenti.has(frame.richiesta)
        : false;
      if (frame.richiesta) {
        richiesteGruppoPendenti.delete(frame.richiesta);
        richiestePushPendenti.delete(frame.richiesta);
        richiesteMessaggiPendenti.delete(frame.richiesta);
      }
      if (pendente) {
        onGroupError?.({ codice: frame.codice, ...pendente });
        if (pendente.azione === 'message-send' && frame.richiesta) {
          onGroupMessageRejected?.(frame.richiesta, frame.codice);
        }
      }
      if (messaggioPendente && frame.richiesta) {
        onMessageRejected?.(frame.richiesta, frame.codice);
      }
      const errorMessage =
        errorLabels[frame.codice] ?? 'Il server ha rifiutato la richiesta.';
      if (pushPendente === 'subscribe') {
        onPushError?.(errorMessage);
      }
      const suppressRaceToast =
        (pushPendente === 'subscribe' && onPushError !== undefined) ||
        pushPendente === 'unsubscribe' ||
        (pendente?.azione === 'pairwise-send' &&
          frame.codice === 'contact_unavailable') ||
        (pendente?.azione === 'leave' && frame.codice === 'group_unavailable');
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
      const gruppoPendente = richiesteGruppoPendenti.get(frame.richiesta);
      richiesteGruppoPendenti.delete(frame.richiesta);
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
    }
    if ('richiesta' in frame && frame.richiesta) {
      richiesteGruppoPendenti.delete(frame.richiesta);
    }
    onFrame(frame);
  };

  const openSocket = (identity: LocalIdentity, isReconnect: boolean) => {
    if (!isReconnect) {
      consecutiveFailures = 0;
      reportedConnectionError = false;
    }
    currentIdentity = identity;
    richiesteModificaBlocchiPendenti.clear();
    richiesteMessaggiPendenti.clear();
    richiesteGruppoPendenti.clear();
    richiestePushPendenti.clear();
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    socket?.close();
    onDisconnected();
    onStateChanged('connecting');

    const nextSocket = new WebSocket(socketUrl());
    socket = nextSocket;
    let receiveQueue = Promise.resolve();
    let failureRecorded = false;
    const recordFailure = () => {
      if (failureRecorded) return;
      failureRecorded = true;
      consecutiveFailures += 1;
      if (
        consecutiveFailures >= CONSECUTIVE_CONNECTION_FAILURES_FOR_ERROR &&
        !reportedConnectionError &&
        shouldReportConnectionError()
      ) {
        reportedConnectionError = true;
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
      richiesteMessaggiPendenti.clear();
      richiesteGruppoPendenti.clear();
      richiestePushPendenti.clear();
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
          onError('Questo dispositivo è stato revocato.');
        }
        return;
      }
      if (currentIdentity === identity) {
        recordFailure();
        reconnectTimer = window.setTimeout(
          () => openSocket(identity, true),
          2_000,
        );
      }
    };
  };

  const reconnectIfResumed = () => {
    if (!currentIdentity) return;
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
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

  const attachLifecycleListeners = () => {
    if (lifecycleListenersAttached) return;
    lifecycleListenersAttached = true;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', reconnectIfResumed);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', reconnectIfResumed);
    }
  };

  const detachLifecycleListeners = () => {
    if (!lifecycleListenersAttached) return;
    lifecycleListenersAttached = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', reconnectIfResumed);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', reconnectIfResumed);
    }
  };

  const connect = (identity: LocalIdentity) => {
    attachLifecycleListeners();
    openSocket(identity, false);
  };

  const close = () => {
    currentIdentity = undefined;
    consecutiveFailures = 0;
    reportedConnectionError = false;
    detachLifecycleListeners();
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    richiesteMessaggiPendenti.clear();
    richiesteGruppoPendenti.clear();
    richiestePushPendenti.clear();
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
    inviaHandshake: (tacitusId, body) =>
      send('handshake.send', { to_id: tacitusId, body }),
    inviaInvitoGruppo: params => {
      sendGroup(
        'group.invite.send',
        {
          group_id: params.groupId,
          group_name: params.groupName,
          target_id: params.targetId,
          creator_nickname: params.creatorNickname,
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
    inviaMessaggio: (tacitusId, body) => {
      const requestId = send('message.send', { to_id: tacitusId, body });
      richiesteMessaggiPendenti.set(requestId, tacitusId);
      return requestId;
    },
    inviaMessaggioGruppo: (groupId, body) =>
      sendGroup(
        'group.message.send',
        { group_id: groupId, body },
        { groupId, azione: 'message-send' },
      ),
    inviaPairwiseGruppo: (groupId, toId, kind, body) => {
      sendGroup(
        'group.pairwise.send',
        { group_id: groupId, to_id: toId, kind, body },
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
      send('contact.reconnect.sync', {
        contacts: contacts.slice(0, MAX_RECONNECT_RECEIPTS).map(contact => ({
          tacitus_id: contact.tacitusId,
          nickname: contact.nickname,
          public_key: contact.publicKey,
          signature: contact.signature,
        })),
      });
    },
    uniscitiAlGruppo: params => {
      sendGroup(
        'group.join',
        {
          group_id: params.groupId,
          group_name: params.groupName,
          creator_id: params.creatorId,
          creator_nickname: params.creatorNickname,
          creator_public_key: params.creatorPublicKey,
          member_epoch: params.memberEpoch,
          member_signature: params.memberSignature,
          revocations: params.revocations.map(rev => ({
            target_id: rev.targetId,
            epoch: rev.epoch,
            revocation_signature: rev.revocationSignature,
          })),
        },
        { groupId: params.groupId, azione: 'join' },
      );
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
      send('device.sync.send', {
        sync_kind: syncKind,
        body,
        ...(toDeviceId ? { to_device_id: toDeviceId } : {}),
      });
    },
  };
};

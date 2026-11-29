import { isTauri } from '@tauri-apps/api/core';
import {
  MAX_RECONNECT_RECEIPTS,
  RECONNECT_RECEIPT_FEATURE,
  type RicevutaRiconnessione,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import {
  authenticationSignature,
  type LocalIdentity,
} from '../identity/identityProvider';
import { toBase64Url } from '../encoding/base64Url';
import { parseRelayFrame, type RelayFrame } from './relayFrame';

const CLIENT_FEATURES = [RECONNECT_RECEIPT_FEATURE, 'groups'] as const;

type RelayState = 'connecting' | 'online';

export type VoceRiconnessione = RicevutaRiconnessione & {
  tacitusId: TacitusId;
};

type RelayConnectionOptions = {
  leggiBlocchi: () => TacitusId[];
  onDisconnected: () => void;
  onError: (message: string) => void;
  onFrame: (frame: Exclude<RelayFrame, { tipo: 'conferma' }>) => void;
  onStateChanged: (state: RelayState) => void;
};

export type RelayCommands = {
  aggiungiContatto: (tacitusId: TacitusId) => void;
  annullaIntento: (tacitusId: TacitusId) => void;
  bloccaContatto: (tacitusId: TacitusId) => void;
  rimuoviContatto: (tacitusId: TacitusId) => void;
  sbloccaContatto: (tacitusId: TacitusId) => void;
  sincronizzaRiconnessioni: (contacts: readonly VoceRiconnessione[]) => void;
  inviaHandshake: (tacitusId: TacitusId, body: string) => void;
  inviaMessaggio: (tacitusId: TacitusId, body: string) => void;
};

export type RelayConnection = RelayCommands & {
  close: () => void;
  connect: (identity: LocalIdentity) => void;
};

const errorLabels: Record<string, string> = {
  authentication_failed: 'Autenticazione fallita.',
  contact_unavailable: 'Il contatto non è disponibile.',
  identity_collision: 'Collisione del Tacitus ID: crea una nuova Identità.',
  invalid_request: 'Richiesta non valida.',
  payload_too_large: 'Dati inviati troppo grandi.',
  server_busy: 'Server temporaneamente occupato.',
  server_unavailable: 'Server temporaneamente non disponibile.',
  too_many_contacts:
    'Puoi avere al massimo 5 Intenti in attesa. Annullane uno prima di aggiungerne un altro.',
};

const socketUrl = () =>
  import.meta.env.VITE_RELAY_URL ??
  (isTauri()
    ? 'wss://tacitus.ethos-adamas.it/ws'
    : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);

export const createRelayConnection = ({
  leggiBlocchi,
  onDisconnected,
  onError,
  onFrame,
  onStateChanged,
}: RelayConnectionOptions): RelayConnection => {
  let currentIdentity: LocalIdentity | undefined;
  let reconnectTimer: number | undefined;
  const richiesteModificaBlocchiPendenti = new Set<string>();
  let socket: WebSocket | undefined;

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
      onStateChanged('online');
      return;
    }
    if (frame.tipo === 'errore') {
      onError(
        errorLabels[frame.codice] ?? 'Il server ha rifiutato la richiesta.',
      );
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
      return;
    }
    onFrame(frame);
  };

  const connect = (identity: LocalIdentity) => {
    currentIdentity = identity;
    richiesteModificaBlocchiPendenti.clear();
    clearTimeout(reconnectTimer);
    socket?.close();
    onDisconnected();
    onStateChanged('connecting');

    const nextSocket = new WebSocket(socketUrl());
    socket = nextSocket;
    let receiveQueue = Promise.resolve();
    nextSocket.onmessage = ({ data }) => {
      receiveQueue = receiveQueue
        .then(() => handleFrame(String(data), identity, nextSocket))
        .catch(() => {
          if (socket === nextSocket) onError('Frame ricevuto non valido.');
        });
    };
    nextSocket.onerror = () => {
      if (socket === nextSocket) onError('Connessione al server non riuscita.');
    };
    nextSocket.onclose = () => {
      if (socket !== nextSocket) return;
      socket = undefined;
      onDisconnected();
      if (currentIdentity === identity) {
        reconnectTimer = window.setTimeout(() => connect(identity), 2_000);
      }
    };
  };

  const close = () => {
    currentIdentity = undefined;
    clearTimeout(reconnectTimer);
    const currentSocket = socket;
    socket = undefined;
    currentSocket?.close();
    onDisconnected();
  };

  return {
    aggiungiContatto: tacitusId =>
      send('contact.add', { tacitus_id: tacitusId }),
    annullaIntento: tacitusId =>
      send('contact.cancel', { tacitus_id: tacitusId }),
    bloccaContatto: tacitusId => {
      richiesteModificaBlocchiPendenti.add(
        send('contact.block', { tacitus_id: tacitusId }),
      );
    },
    close,
    connect,
    inviaHandshake: (tacitusId, body) =>
      send('handshake.send', { to_id: tacitusId, body }),
    inviaMessaggio: (tacitusId, body) =>
      send('message.send', { to_id: tacitusId, body }),
    rimuoviContatto: tacitusId =>
      send('contact.remove', { tacitus_id: tacitusId }),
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
  };
};

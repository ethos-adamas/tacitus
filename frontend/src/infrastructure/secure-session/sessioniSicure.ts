import { PeerSession } from '../../generated/tacitus_protocol';
import { toBase64Url } from '../encoding/base64Url';
import {
  identityDocument,
  sign,
  type LocalIdentity,
} from '../identity/identityProvider';
import type { TacitusId } from '../../domain/tacitusId';

export const generaMessaggioId = (): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(16)));

export type MessaggioDecifrato = {
  message_id: string;
  created_at: number;
  text: string;
  content?: string;
};

export const LEGACY_DEVICE_ID = 'legacy';

const sessionKey = (tacitusId: TacitusId, deviceId?: string): string =>
  `${tacitusId}::${deviceId || LEGACY_DEVICE_ID}`;

const parseSessionKey = (
  key: string,
): { tacitusId: TacitusId; deviceId: string } => {
  const separator = key.indexOf('::');
  if (separator < 0) {
    return { tacitusId: key as TacitusId, deviceId: LEGACY_DEVICE_ID };
  }
  return {
    tacitusId: key.slice(0, separator) as TacitusId,
    deviceId: key.slice(separator + 2) || LEGACY_DEVICE_ID,
  };
};

const formatPersistedKey = (tacitusId: TacitusId, deviceId: string): string =>
  deviceId === LEGACY_DEVICE_ID ? tacitusId : `${tacitusId}::${deviceId}`;

export type GestoreSessioniSicure = {
  avvia: (
    identita: LocalIdentity,
    tacitusId: TacitusId,
    options?: { forza?: boolean; deviceId?: string },
  ) => void;
  chiavePubblicaPeer: (
    tacitusId: TacitusId,
    deviceId?: string,
  ) => Uint8Array | undefined;
  nicknamePeer?: (
    tacitusId: TacitusId,
    deviceId?: string,
  ) => string | undefined;
  cifraContenuto: (
    tacitusId: TacitusId,
    contenuto: string,
    creatoIl: number,
    messageId?: string,
    deviceId?: string,
  ) => string;
  cifra: (
    tacitusId: TacitusId,
    testo: string,
    creatoIl: number,
    messageId?: string,
    deviceId?: string,
  ) => string;
  decifra: (
    tacitusId: TacitusId,
    body: string,
    deviceId?: string,
  ) => MessaggioDecifrato;
  dispositiviPronti: (tacitusId: TacitusId) => string[];
  elencaChiavi?: () => string[];
  elimina: (tacitusId: TacitusId, deviceId?: string) => void;
  eliminaTutte: () => void;
  esportaStati: () => Record<string, string>;
  inNegoziazione: (tacitusId: TacitusId, deviceId?: string) => boolean;
  pronta: (tacitusId: TacitusId, deviceId?: string) => boolean;
  ricevi: (
    identita: LocalIdentity,
    tacitusId: TacitusId,
    body: string,
    deviceId?: string,
  ) => Promise<{ nickname?: string; pronta: boolean }>;
  ripristinaStati: (
    identita: LocalIdentity,
    stati: Record<string, string>,
  ) => TacitusId[];
};

export const parseMessaggioDecifrato = (value: string): MessaggioDecifrato => {
  const parsed: unknown = JSON.parse(value);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('message_id' in parsed) ||
    typeof parsed.message_id !== 'string' ||
    !('created_at' in parsed) ||
    typeof parsed.created_at !== 'number' ||
    !Number.isFinite(parsed.created_at) ||
    !('text' in parsed) ||
    typeof parsed.text !== 'string' ||
    ('content' in parsed && typeof parsed.content !== 'string')
  ) {
    throw new Error('Messaggio decifrato non valido.');
  }
  return {
    message_id: parsed.message_id,
    created_at: parsed.created_at,
    text: parsed.text,
    ...('content' in parsed && typeof parsed.content === 'string'
      ? { content: parsed.content }
      : {}),
  };
};

const extractHandshakeType = (body: string): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === 'object' &&
      parsed !== null &&
      'type' in parsed &&
      typeof parsed.type === 'string'
      ? parsed.type
      : undefined;
  } catch {
    return undefined;
  }
};

export const createSessioniSicure = (
  inviaHandshake: (
    tacitusId: TacitusId,
    body: string,
    toDeviceId?: string,
  ) => void,
): GestoreSessioniSicure => {
  const sessioni = new Map<string, PeerSession>();

  const matchingKeysForPeer = (tacitusId: TacitusId): string[] => {
    const prefix = `${tacitusId}::`;
    const matches: string[] = [];
    sessioni.forEach((_sessione, key) => {
      if (key.startsWith(prefix)) matches.push(key);
    });
    return matches;
  };

  const elimina = (tacitusId: TacitusId, deviceId?: string) => {
    if (deviceId !== undefined) {
      const key = sessionKey(tacitusId, deviceId);
      sessioni.get(key)?.free();
      sessioni.delete(key);
      return;
    }
    for (const key of matchingKeysForPeer(tacitusId)) {
      sessioni.get(key)?.free();
      sessioni.delete(key);
    }
  };

  const eliminaTutte = () => {
    sessioni.forEach(sessione => sessione.free());
    sessioni.clear();
  };

  const inviaInUscita = (
    tacitusId: TacitusId,
    deviceId: string,
    sessione: PeerSession,
  ) => {
    const body = sessione.takeOutbound();
    if (!body) return;
    if (deviceId !== LEGACY_DEVICE_ID) {
      inviaHandshake(tacitusId, body, deviceId);
    } else {
      inviaHandshake(tacitusId, body);
    }
  };

  const shouldLocalInitiate = (
    identita: LocalIdentity,
    peerId: TacitusId,
    peerDeviceId: string,
  ): boolean => {
    const localDevice = identita.deviceId || LEGACY_DEVICE_ID;
    return (
      `${identita.tacitusId}::${localDevice}` < `${peerId}::${peerDeviceId}`
    );
  };

  const avvia = (
    identita: LocalIdentity,
    tacitusId: TacitusId,
    options?: { forza?: boolean; deviceId?: string },
  ) => {
    const deviceId = options?.deviceId || LEGACY_DEVICE_ID;
    const key = sessionKey(tacitusId, deviceId);
    if (sessioni.has(key)) return;
    if (
      !options?.forza &&
      !shouldLocalInitiate(identita, tacitusId, deviceId)
    ) {
      return;
    }
    const sessione = PeerSession.start(identityDocument(identita), tacitusId);
    sessioni.set(key, sessione);
    inviaInUscita(tacitusId, deviceId, sessione);
  };

  const ricevi = async (
    identita: LocalIdentity,
    tacitusId: TacitusId,
    body: string,
    deviceId = LEGACY_DEVICE_ID,
  ) => {
    const parsedType = extractHandshakeType(body);
    const key = sessionKey(tacitusId, deviceId);
    const existing = sessioni.get(key);
    const wasReady = existing?.ready === true;
    let cleanupSession: PeerSession | undefined;
    try {
      let sessione: PeerSession;
      if (parsedType === 'offer') {
        if (
          existing &&
          !wasReady &&
          shouldLocalInitiate(identita, tacitusId, deviceId)
        ) {
          return { pronta: false };
        }
        sessione = PeerSession.answer(
          identityDocument(identita),
          tacitusId,
          body,
        );
        existing?.free();
        sessioni.set(key, sessione);
        cleanupSession = sessione;
      } else if (!existing) {
        throw new Error('Offerta di handshake mancante.');
      } else if (wasReady) {
        throw new Error('Frame di handshake inatteso su sessione pronta.');
      } else {
        sessione = existing;
        cleanupSession = sessione;
        sessione.receiveHandshake(body);
      }
      const payload = sessione.signaturePayload();
      if (payload) {
        const signature = await sign(identita, payload);
        if (sessioni.get(key) !== sessione) return { pronta: false };
        sessione.completeSignature(signature);
      }
      inviaInUscita(tacitusId, deviceId, sessione);
      return { nickname: sessione.peerNickname, pronta: sessione.ready };
    } catch (reason) {
      if (cleanupSession && sessioni.get(key) === cleanupSession) {
        elimina(tacitusId, deviceId);
      }
      throw reason;
    }
  };

  const pronta = (tacitusId: TacitusId, deviceId?: string) => {
    if (deviceId !== undefined) {
      return sessioni.get(sessionKey(tacitusId, deviceId))?.ready === true;
    }
    return matchingKeysForPeer(tacitusId).some(
      key => sessioni.get(key)?.ready === true,
    );
  };

  const inNegoziazione = (tacitusId: TacitusId, deviceId?: string) => {
    if (deviceId !== undefined) {
      const sessione = sessioni.get(sessionKey(tacitusId, deviceId));
      return sessione !== undefined && !sessione.ready;
    }
    if (pronta(tacitusId)) return false;
    return matchingKeysForPeer(tacitusId).some(key => {
      const sessione = sessioni.get(key);
      return sessione !== undefined && !sessione.ready;
    });
  };

  const dispositiviPronti = (tacitusId: TacitusId): string[] => {
    const readyDevices: string[] = [];
    for (const key of matchingKeysForPeer(tacitusId)) {
      if (sessioni.get(key)?.ready === true) {
        readyDevices.push(parseSessionKey(key).deviceId);
      }
    }
    return readyDevices;
  };

  const elencaChiavi = (): string[] => Array.from(sessioni.keys());

  const esportaStati = (): Record<string, string> => {
    const result: Record<string, string> = {};
    sessioni.forEach((sessione, compositeKey) => {
      if (!sessione.ready) return;
      try {
        const { tacitusId, deviceId } = parseSessionKey(compositeKey);
        result[formatPersistedKey(tacitusId, deviceId)] =
          sessione.exportStateJson();
      } catch {
        return;
      }
    });
    return result;
  };

  const ripristinaStati = (
    identita: LocalIdentity,
    stati: Record<string, string>,
  ): TacitusId[] => {
    eliminaTutte();
    const restoredPeers = new Set<TacitusId>();
    Object.entries(stati).forEach(([rawKey, json]) => {
      const { tacitusId, deviceId } = parseSessionKey(rawKey);
      try {
        const sessione = PeerSession.importStateJson(
          identityDocument(identita),
          tacitusId,
          json,
        );
        if (sessione.ready) {
          sessioni.set(sessionKey(tacitusId, deviceId), sessione);
          restoredPeers.add(tacitusId);
        } else {
          sessione.free();
        }
      } catch {
        return;
      }
    });
    return Array.from(restoredPeers);
  };

  const chiavePubblicaPeer = (tacitusId: TacitusId, deviceId?: string) => {
    if (deviceId !== undefined) {
      const sessione = sessioni.get(sessionKey(tacitusId, deviceId));
      return sessione?.ready ? sessione.peerPublicKey : undefined;
    }
    for (const key of matchingKeysForPeer(tacitusId)) {
      const sessione = sessioni.get(key);
      if (sessione?.ready) return sessione.peerPublicKey;
    }
    return undefined;
  };

  const nicknamePeer = (tacitusId: TacitusId, deviceId?: string) => {
    if (deviceId !== undefined) {
      const sessione = sessioni.get(sessionKey(tacitusId, deviceId));
      return sessione?.ready ? sessione.peerNickname : undefined;
    }
    for (const key of matchingKeysForPeer(tacitusId)) {
      const sessione = sessioni.get(key);
      if (sessione?.ready) return sessione.peerNickname;
    }
    return undefined;
  };

  const requireReadySession = (
    tacitusId: TacitusId,
    deviceId?: string,
  ): PeerSession => {
    if (deviceId !== undefined) {
      const sessione = sessioni.get(sessionKey(tacitusId, deviceId));
      if (!sessione?.ready) throw new Error('Sessione sicura assente.');
      return sessione;
    }
    const legacy = sessioni.get(sessionKey(tacitusId, LEGACY_DEVICE_ID));
    if (legacy?.ready) return legacy;
    for (const key of matchingKeysForPeer(tacitusId)) {
      const sessione = sessioni.get(key);
      if (sessione?.ready) return sessione;
    }
    throw new Error('Sessione sicura assente.');
  };

  const cifra = (
    tacitusId: TacitusId,
    testo: string,
    creatoIl: number,
    messageId?: string,
    deviceId?: string,
  ) => {
    const sessione = requireReadySession(tacitusId, deviceId);
    return messageId !== undefined
      ? sessione.encryptWithId(testo, BigInt(creatoIl), messageId)
      : sessione.encrypt(testo, BigInt(creatoIl));
  };

  const cifraContenuto = (
    tacitusId: TacitusId,
    contenuto: string,
    creatoIl: number,
    messageId?: string,
    deviceId?: string,
  ) => {
    const sessione = requireReadySession(tacitusId, deviceId);
    return messageId !== undefined
      ? sessione.encryptContentWithId(contenuto, BigInt(creatoIl), messageId)
      : sessione.encryptContent(contenuto, BigInt(creatoIl));
  };

  const decifra = (tacitusId: TacitusId, body: string, deviceId?: string) =>
    parseMessaggioDecifrato(
      requireReadySession(tacitusId, deviceId).decrypt(body),
    );

  return {
    avvia,
    chiavePubblicaPeer,
    cifra,
    cifraContenuto,
    decifra,
    dispositiviPronti,
    elencaChiavi,
    elimina,
    eliminaTutte,
    esportaStati,
    inNegoziazione,
    nicknamePeer,
    pronta,
    ricevi,
    ripristinaStati,
  };
};

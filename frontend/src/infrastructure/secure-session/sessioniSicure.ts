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

export type GestoreSessioniSicure = {
  avvia: (
    identita: LocalIdentity,
    tacitusId: TacitusId,
    options?: { forza?: boolean },
  ) => void;
  chiavePubblicaPeer: (tacitusId: TacitusId) => Uint8Array | undefined;
  cifraContenuto: (
    tacitusId: TacitusId,
    contenuto: string,
    creatoIl: number,
    messageId?: string,
  ) => string;
  cifra: (
    tacitusId: TacitusId,
    testo: string,
    creatoIl: number,
    messageId?: string,
  ) => string;
  decifra: (tacitusId: TacitusId, body: string) => MessaggioDecifrato;
  elimina: (tacitusId: TacitusId) => void;
  eliminaTutte: () => void;
  esportaStati: () => Record<TacitusId, string>;
  inNegoziazione: (tacitusId: TacitusId) => boolean;
  pronta: (tacitusId: TacitusId) => boolean;
  ricevi: (
    identita: LocalIdentity,
    tacitusId: TacitusId,
    body: string,
  ) => Promise<{ nickname?: string; pronta: boolean }>;
  ripristinaStati: (
    identita: LocalIdentity,
    stati: Record<TacitusId, string>,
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
  inviaHandshake: (tacitusId: TacitusId, body: string) => void,
): GestoreSessioniSicure => {
  const sessioni = new Map<TacitusId, PeerSession>();

  const elimina = (tacitusId: TacitusId) => {
    sessioni.get(tacitusId)?.free();
    sessioni.delete(tacitusId);
  };

  const eliminaTutte = () => {
    sessioni.forEach(sessione => sessione.free());
    sessioni.clear();
  };

  const inviaInUscita = (tacitusId: TacitusId, sessione: PeerSession) => {
    const body = sessione.takeOutbound();
    if (body) inviaHandshake(tacitusId, body);
  };

  const avvia = (
    identita: LocalIdentity,
    tacitusId: TacitusId,
    options?: { forza?: boolean },
  ) => {
    if (sessioni.has(tacitusId)) return;
    if (!options?.forza && identita.tacitusId >= tacitusId) return;
    const sessione = PeerSession.start(identityDocument(identita), tacitusId);
    sessioni.set(tacitusId, sessione);
    inviaInUscita(tacitusId, sessione);
  };

  const ricevi = async (
    identita: LocalIdentity,
    tacitusId: TacitusId,
    body: string,
  ) => {
    const parsedType = extractHandshakeType(body);
    const existing = sessioni.get(tacitusId);
    const wasReady = existing?.ready === true;
    let cleanupSession: PeerSession | undefined;
    try {
      let sessione: PeerSession;
      if (parsedType === 'offer') {
        if (existing && !wasReady && identita.tacitusId < tacitusId) {
          return { pronta: false };
        }
        sessione = PeerSession.answer(
          identityDocument(identita),
          tacitusId,
          body,
        );
        existing?.free();
        sessioni.set(tacitusId, sessione);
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
        if (sessioni.get(tacitusId) !== sessione) return { pronta: false };
        sessione.completeSignature(signature);
      }
      inviaInUscita(tacitusId, sessione);
      return { nickname: sessione.peerNickname, pronta: sessione.ready };
    } catch (reason) {
      if (cleanupSession && sessioni.get(tacitusId) === cleanupSession) {
        elimina(tacitusId);
      }
      throw reason;
    }
  };

  const pronta = (tacitusId: TacitusId) =>
    sessioni.get(tacitusId)?.ready === true;

  const inNegoziazione = (tacitusId: TacitusId) => {
    const sessione = sessioni.get(tacitusId);
    return sessione !== undefined && !sessione.ready;
  };

  const esportaStati = (): Record<TacitusId, string> => {
    const result: Record<TacitusId, string> = {};
    sessioni.forEach((sessione, tacitusId) => {
      if (!sessione.ready) return;
      try {
        result[tacitusId] = sessione.exportStateJson();
      } catch {
        return;
      }
    });
    return result;
  };

  const ripristinaStati = (
    identita: LocalIdentity,
    stati: Record<TacitusId, string>,
  ): TacitusId[] => {
    eliminaTutte();
    const restored: TacitusId[] = [];
    Object.entries(stati).forEach(([rawId, json]) => {
      const tacitusId = rawId as TacitusId;
      try {
        const sessione = PeerSession.importStateJson(
          identityDocument(identita),
          tacitusId,
          json,
        );
        if (sessione.ready) {
          sessioni.set(tacitusId, sessione);
          restored.push(tacitusId);
        } else {
          sessione.free();
        }
      } catch {
        return;
      }
    });
    return restored;
  };

  const chiavePubblicaPeer = (tacitusId: TacitusId) => {
    const sessione = sessioni.get(tacitusId);
    return sessione?.ready ? sessione.peerPublicKey : undefined;
  };

  const requireReadySession = (tacitusId: TacitusId): PeerSession => {
    const sessione = sessioni.get(tacitusId);
    if (!sessione?.ready) throw new Error('Sessione sicura assente.');
    return sessione;
  };

  const cifra = (
    tacitusId: TacitusId,
    testo: string,
    creatoIl: number,
    messageId?: string,
  ) => {
    const sessione = requireReadySession(tacitusId);
    return messageId !== undefined
      ? sessione.encryptWithId(testo, BigInt(creatoIl), messageId)
      : sessione.encrypt(testo, BigInt(creatoIl));
  };

  const cifraContenuto = (
    tacitusId: TacitusId,
    contenuto: string,
    creatoIl: number,
    messageId?: string,
  ) => {
    const sessione = requireReadySession(tacitusId);
    return messageId !== undefined
      ? sessione.encryptContentWithId(contenuto, BigInt(creatoIl), messageId)
      : sessione.encryptContent(contenuto, BigInt(creatoIl));
  };

  const decifra = (tacitusId: TacitusId, body: string) =>
    parseMessaggioDecifrato(requireReadySession(tacitusId).decrypt(body));

  return {
    avvia,
    chiavePubblicaPeer,
    cifra,
    cifraContenuto,
    decifra,
    elimina,
    eliminaTutte,
    esportaStati,
    inNegoziazione,
    pronta,
    ricevi,
    ripristinaStati,
  };
};

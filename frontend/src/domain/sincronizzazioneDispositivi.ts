import type {
  CertificatoMembroGruppo,
  GroupId,
  InvitoGruppoInviato,
  MembroGruppo,
  MessaggioGruppo,
  MuteGruppo,
  RevocaGruppo,
  StatoGruppo,
} from './gruppi';
import type { Messaggio } from './messaggi';
import type { Contatto, Relazione } from './relazioni';
import { parseTacitusId, type TacitusId } from './tacitusId';

export const MAX_SYNC_LOG_ENTRIES = 500;

export type HlcTimestamp = Readonly<{
  wallMs: number;
  counter: number;
  deviceId: string;
}>;

export type VettoreStatoSync = Record<string, number>;

export type OperazioneSync =
  | {
      kind: 'messaggio.contatto';
      contattoId: TacitusId;
      messaggio: Messaggio;
    }
  | {
      kind: 'messaggio.gruppo';
      groupId: GroupId;
      messaggio: MessaggioGruppo;
    }
  | {
      kind: 'messaggio.salvato';
      messaggio: Messaggio;
    }
  | {
      kind: 'reazione.imposta';
      scopeKind: 'contatto' | 'gruppo' | 'salvati';
      scopeId: string;
      targetMessageId: string;
      autoreId: TacitusId;
      emoji: string | null;
    }
  | {
      kind: 'lettura.avanza';
      scopeKind: 'contatto' | 'gruppo';
      scopeId: string;
      lettoFinoA: number;
    }
  | {
      kind: 'gruppo.mute';
      groupId: GroupId;
      silenziatoFinoA?: MuteGruppo;
      notificaMenzioniQuandoSilenziato?: boolean;
    }
  | {
      kind: 'relazione.imposta';
      contatto: Contatto;
      relazione: Relazione;
    }
  | {
      kind: 'contatto.rimuovi';
      contattoId: TacitusId;
    }
  | {
      kind: 'contatto.blocco';
      contattoId: TacitusId;
      bloccato: boolean;
    }
  | {
      kind: 'gruppo.stato';
      groupId: GroupId;
      nome: string;
      creatoreId: TacitusId;
      stato: StatoGruppo;
      epocaCorrente: number;
      certificatoMembro: CertificatoMembroGruppo;
      membri: Record<TacitusId, MembroGruppo>;
      invitatiInAttesa: Record<TacitusId, InvitoGruppoInviato>;
      revoche: Record<TacitusId, RevocaGruppo>;
      silenziatoFinoA?: MuteGruppo;
      notificaMenzioniQuandoSilenziato?: boolean;
    }
  | {
      kind: 'gruppo.rimosso';
      groupId: GroupId;
      motivo: 'rimosso' | 'eliminato';
    }
  | {
      kind: 'identita.nickname';
      nickname: string;
      aggiornatoIl: number;
    }
  | {
      kind: 'tombstone';
      scopeKind: 'contatto' | 'gruppo' | 'salvati';
      entityId: string;
    };

export type EventoLogSync = Readonly<{
  originDeviceId: string;
  seq: number;
  hlc: HlcTimestamp;
  op: OperazioneSync;
}>;

export type PayloadAccoppiamentoDispositivoV1 = Readonly<{
  version: 1;
  deviceId: string;
  devicePublicKey: string;
  label: string;
}>;

export type PayloadAccoppiamentoDispositivoV2 = Readonly<{
  v: 2;
  deviceId: string;
  devicePublicKey: string;
  ephPublicKey: string;
  label: string;
}>;

export type PayloadAccoppiamentoDispositivo =
  PayloadAccoppiamentoDispositivoV1 | PayloadAccoppiamentoDispositivoV2;

export const confrontaHlc = (a: HlcTimestamp, b: HlcTimestamp): -1 | 0 | 1 => {
  if (a.wallMs !== b.wallMs) return a.wallMs < b.wallMs ? -1 : 1;
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
  if (a.deviceId !== b.deviceId) return a.deviceId < b.deviceId ? -1 : 1;
  return 0;
};

export const avanzaHlc = (
  corrente: HlcTimestamp | undefined,
  nowMs: number,
  deviceId: string,
): HlcTimestamp => {
  const prevWall = corrente?.wallMs ?? 0;
  if (nowMs > prevWall) {
    return { wallMs: nowMs, counter: 0, deviceId };
  }
  return {
    wallMs: prevWall,
    counter: (corrente?.counter ?? 0) + 1,
    deviceId,
  };
};

export const fondiHlc = (
  corrente: HlcTimestamp | undefined,
  remoto: HlcTimestamp,
  nowMs: number,
  deviceId: string,
): HlcTimestamp => {
  const localWall = corrente?.wallMs ?? 0;
  const maxWall = Math.max(nowMs, localWall, remoto.wallMs);
  if (maxWall === localWall && maxWall === remoto.wallMs) {
    return {
      wallMs: maxWall,
      counter: Math.max(corrente?.counter ?? 0, remoto.counter) + 1,
      deviceId,
    };
  }
  if (maxWall === localWall) {
    return {
      wallMs: maxWall,
      counter: (corrente?.counter ?? 0) + 1,
      deviceId,
    };
  }
  if (maxWall === remoto.wallMs) {
    return {
      wallMs: maxWall,
      counter: remoto.counter + 1,
      deviceId,
    };
  }
  return { wallMs: maxWall, counter: 0, deviceId };
};

export const calcolaMinSeqPerOrigine = (
  log: readonly EventoLogSync[],
  vettore: Readonly<VettoreStatoSync>,
  precedente?: Readonly<VettoreStatoSync>,
): VettoreStatoSync => {
  const minInLog: Record<string, number> = {};
  for (const entry of log) {
    const prev = minInLog[entry.originDeviceId];
    if (prev === undefined || entry.seq < prev) {
      minInLog[entry.originDeviceId] = entry.seq;
    }
  }
  const result: VettoreStatoSync = {};
  for (const [origin, maxSeq] of Object.entries(vettore)) {
    if (maxSeq <= 0) continue;
    const inLog = minInLog[origin];
    if (inLog !== undefined) {
      result[origin] = Math.max(inLog, precedente?.[origin] ?? 1);
    } else {
      result[origin] = maxSeq + 1;
    }
  }
  return result;
};

export const haGapLogSyncPerPeer = (params: {
  logLocale: readonly EventoLogSync[];
  vettoreLocale: Readonly<VettoreStatoSync>;
  vettoreRemoto: Readonly<VettoreStatoSync>;
  minSeqPerOrigine?: Readonly<VettoreStatoSync>;
}): boolean => {
  const minSeqs = calcolaMinSeqPerOrigine(
    params.logLocale,
    params.vettoreLocale,
    params.minSeqPerOrigine,
  );
  for (const [origin, localMax] of Object.entries(params.vettoreLocale)) {
    if (localMax <= 0) continue;
    const peerSeq = params.vettoreRemoto[origin] ?? 0;
    if (peerSeq >= localMax) continue;
    const minRetained = minSeqs[origin] ?? localMax + 1;
    if (peerSeq + 1 < minRetained) {
      return true;
    }
  }
  return false;
};

export const calcolaDeltaMancante = (
  logLocale: readonly EventoLogSync[],
  vettoreRemoto: Readonly<VettoreStatoSync>,
): EventoLogSync[] =>
  logLocale.filter(
    entry => entry.seq > (vettoreRemoto[entry.originDeviceId] ?? 0),
  );

export const applicaDeltaIdempotente = (
  logLocale: readonly EventoLogSync[],
  vettoreLocale: Readonly<VettoreStatoSync>,
  deltaRemoto: readonly EventoLogSync[],
  minSeqPrecedente?: Readonly<VettoreStatoSync>,
): {
  log: EventoLogSync[];
  vettore: VettoreStatoSync;
  nuoviEventi: EventoLogSync[];
  minSeqPerOrigine: VettoreStatoSync;
} => {
  if (deltaRemoto.length === 0) {
    return {
      log: [...logLocale],
      vettore: { ...vettoreLocale },
      nuoviEventi: [],
      minSeqPerOrigine: calcolaMinSeqPerOrigine(
        logLocale,
        vettoreLocale,
        minSeqPrecedente,
      ),
    };
  }

  // O(1) tail-append fast-path for a single strictly newer event.
  if (deltaRemoto.length === 1) {
    const entry = deltaRemoto[0];
    const prevSeq = vettoreLocale[entry.originDeviceId] ?? 0;
    const last =
      logLocale.length > 0 ? logLocale[logLocale.length - 1] : undefined;
    if (
      entry.seq > prevSeq &&
      (!last || confrontaHlc(last.hlc, entry.hlc) < 0)
    ) {
      const nextVettore: VettoreStatoSync = {
        ...vettoreLocale,
        [entry.originDeviceId]: entry.seq,
      };
      const willEvict = logLocale.length >= MAX_SYNC_LOG_ENTRIES;
      const nextLog = willEvict
        ? [
            ...logLocale.slice(logLocale.length - MAX_SYNC_LOG_ENTRIES + 1),
            entry,
          ]
        : [...logLocale, entry];
      let nextMinSeq: VettoreStatoSync;
      if (!willEvict && minSeqPrecedente !== undefined) {
        nextMinSeq = { ...minSeqPrecedente };
        const prevMin = minSeqPrecedente[entry.originDeviceId];
        if (prevMin === undefined || prevMin > prevSeq) {
          nextMinSeq[entry.originDeviceId] = Math.max(entry.seq, prevMin ?? 1);
        }
      } else {
        nextMinSeq = calcolaMinSeqPerOrigine(
          nextLog,
          nextVettore,
          minSeqPrecedente,
        );
      }
      return {
        log: nextLog,
        vettore: nextVettore,
        nuoviEventi: [entry],
        minSeqPerOrigine: nextMinSeq,
      };
    }
  }

  const seen = new Set(
    logLocale.map(entry => `${entry.originDeviceId}:${entry.seq}`),
  );
  const nextVettore: VettoreStatoSync = { ...vettoreLocale };
  const nuoviEventi: EventoLogSync[] = [];
  const combined = [...logLocale];

  for (const entry of deltaRemoto) {
    const key = `${entry.originDeviceId}:${entry.seq}`;
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(entry);
    nuoviEventi.push(entry);
    const prevSeq = nextVettore[entry.originDeviceId] ?? 0;
    if (entry.seq > prevSeq) {
      nextVettore[entry.originDeviceId] = entry.seq;
    }
  }

  combined.sort((a, b) => confrontaHlc(a.hlc, b.hlc));
  nuoviEventi.sort((a, b) => confrontaHlc(a.hlc, b.hlc));

  const trimmed =
    combined.length > MAX_SYNC_LOG_ENTRIES
      ? combined.slice(combined.length - MAX_SYNC_LOG_ENTRIES)
      : combined;

  return {
    log: trimmed,
    vettore: nextVettore,
    nuoviEventi,
    minSeqPerOrigine: calcolaMinSeqPerOrigine(
      trimmed,
      nextVettore,
      minSeqPrecedente,
    ),
  };
};

const encodeUtf8Base64Url = (value: string): string => {
  const utf8 = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of utf8) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
};

const decodeUtf8Base64Url = (encoded: string): string => {
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(
    normalized.length + ((4 - (normalized.length % 4)) % 4),
    '=',
  );
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
};

export const creaCodiceAccoppiamento = (
  payload: PayloadAccoppiamentoDispositivo,
): string => {
  const encoded = encodeUtf8Base64Url(JSON.stringify(payload));
  if ('v' in payload && payload.v === 2) {
    return `tacitus-pair://v2/${encoded}`;
  }
  return `tacitus-pair://v1/${encoded}`;
};

export const parseCodiceAccoppiamento = (
  raw: string,
): PayloadAccoppiamentoDispositivo => {
  const trimmed = raw.trim();
  const v2Prefix = 'tacitus-pair://v2/';
  const v1Prefix = 'tacitus-pair://v1/';
  const version = trimmed.startsWith(v2Prefix)
    ? 2
    : trimmed.startsWith(v1Prefix)
      ? 1
      : 0;
  if (version === 0) {
    throw new Error('Codice di collegamento dispositivo non valido.');
  }
  const encoded = trimmed.slice(
    version === 2 ? v2Prefix.length : v1Prefix.length,
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeUtf8Base64Url(encoded));
  } catch {
    throw new Error('Codice di collegamento dispositivo corrotto.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Codice di collegamento dispositivo non valido.');
  }
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.deviceId !== 'string' ||
    typeof record.devicePublicKey !== 'string' ||
    !record.devicePublicKey.trim() ||
    typeof record.label !== 'string' ||
    record.label.trim().length < 1 ||
    record.label.trim().length > 32
  ) {
    throw new Error('Dati di collegamento dispositivo non validi.');
  }
  // Validates Crockford Base32 26-char device ID format
  parseTacitusId(record.deviceId);
  if (version === 2) {
    if (
      record.v !== 2 ||
      typeof record.ephPublicKey !== 'string' ||
      !record.ephPublicKey.trim()
    ) {
      throw new Error('Dati di collegamento dispositivo non validi.');
    }
    return {
      v: 2,
      deviceId: record.deviceId.trim().toUpperCase(),
      devicePublicKey: record.devicePublicKey.trim(),
      ephPublicKey: record.ephPublicKey.trim(),
      label: record.label.trim(),
    };
  }
  if (record.version !== 1) {
    throw new Error('Dati di collegamento dispositivo non validi.');
  }
  return {
    version: 1,
    deviceId: record.deviceId.trim().toUpperCase(),
    devicePublicKey: record.devicePublicKey.trim(),
    label: record.label.trim(),
  };
};

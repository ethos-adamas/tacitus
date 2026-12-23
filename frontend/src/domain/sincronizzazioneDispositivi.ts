import type { ConsensoFoto } from './album';
import type { ChiaveChat } from './elencoChat';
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
import type { SceltaTema } from './preferenze';
import type { Contatto, Relazione } from './relazioni';
import { parseTacitusId, type TacitusId } from './tacitusId';

export const MAX_SYNC_LOG_ENTRIES = 500;
export const MAX_HLC_DRIFT_MS = 300_000;
export const MAX_PAIRING_PREKEY_BYTES = 8_192;
export const PAIRING_PREKEY_TTL_SECS = 600;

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
      kind: 'messaggio.fissa';
      scopeKind: 'contatto' | 'gruppo' | 'salvati';
      scopeId: string;
      targetMessageId: string;
      fissato: boolean;
      fissatoIl: number;
      fissatoDa: TacitusId;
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
      creatoIl?: number;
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
      kind: 'chat.fissate';
      ordine: ChiaveChat[];
      aggiornatoIl: number;
    }
  | {
      kind: 'chat.archiviate';
      chiavi: ChiaveChat[];
      rimuoviAllArrivoMessaggio?: boolean;
      aggiornatoIl: number;
    }
  | {
      kind: 'contatto.nickname_locale';
      contattoId: TacitusId;
      nicknameLocale: string | null;
      aggiornatoIl?: number;
    }
  | {
      kind: 'preferenze.aggiorna';
      tema?: SceltaTema;
      albumAbilitate?: boolean;
      consensoFotoContatti?: Record<TacitusId, ConsensoFoto>;
      suonoNotifiche?: boolean;
      rimuoviArchivioSuMessaggio?: boolean;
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

export type PayloadAccoppiamentoDispositivoV3 = Readonly<{
  v: 3;
  tacitusId: TacitusId;
  deviceId: string;
  label: string;
  commitment: string;
}>;

export type BundlePrekeyPairingV3 = Readonly<{
  v: 3;
  tacitusId: TacitusId;
  deviceId: string;
  label: string;
  devicePublicKey: string;
  ephKemEk: string;
}>;

export type PayloadAccoppiamentoDispositivo = PayloadAccoppiamentoDispositivoV3;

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
  const clampedRemoteWall = Math.min(remoto.wallMs, nowMs + MAX_HLC_DRIFT_MS);
  const maxWall = Math.max(nowMs, localWall, clampedRemoteWall);
  const remoteCounter =
    clampedRemoteWall === remoto.wallMs ? remoto.counter : 0;
  if (maxWall === localWall && maxWall === clampedRemoteWall) {
    return {
      wallMs: maxWall,
      counter: Math.max(corrente?.counter ?? 0, remoteCounter) + 1,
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
  if (maxWall === clampedRemoteWall) {
    return {
      wallMs: maxWall,
      counter: remoteCounter + 1,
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

const clampEntryHlc = (
  entry: EventoLogSync,
  nowMs: number | undefined,
): EventoLogSync => {
  if (nowMs === undefined) return entry;
  const maxAllowedWallMs = nowMs + MAX_HLC_DRIFT_MS;
  if (entry.hlc.wallMs <= maxAllowedWallMs) return entry;
  return {
    ...entry,
    hlc: {
      wallMs: maxAllowedWallMs,
      counter: 0,
      deviceId: entry.hlc.deviceId,
    },
  };
};

export const applicaDeltaIdempotente = (
  logLocale: readonly EventoLogSync[],
  vettoreLocale: Readonly<VettoreStatoSync>,
  deltaRemoto: readonly EventoLogSync[],
  minSeqPrecedente?: Readonly<VettoreStatoSync>,
  nowMs?: number,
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
    const entry = clampEntryHlc(deltaRemoto[0], nowMs);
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
  const logAtCapacity = logLocale.length >= MAX_SYNC_LOG_ENTRIES;
  const minRetained: Record<string, number> = {};
  if (logAtCapacity) {
    for (const existing of logLocale) {
      const prevMin = minRetained[existing.originDeviceId];
      if (prevMin === undefined || existing.seq < prevMin) {
        minRetained[existing.originDeviceId] = existing.seq;
      }
    }
  }
  const nextVettore: VettoreStatoSync = { ...vettoreLocale };
  const nuoviEventi: EventoLogSync[] = [];
  const combined = [...logLocale];

  for (const rawEntry of deltaRemoto) {
    const entry = clampEntryHlc(rawEntry, nowMs);
    const origin = entry.originDeviceId;
    const key = `${origin}:${entry.seq}`;
    if (seen.has(key)) continue;
    if (logAtCapacity) {
      const originFloor = minRetained[origin];
      if (originFloor !== undefined) {
        if (entry.seq < originFloor) continue;
      } else {
        const localMax = vettoreLocale[origin] ?? 0;
        if (localMax > 0 && entry.seq <= localMax) continue;
      }
    }
    seen.add(key);
    combined.push(entry);
    nuoviEventi.push(entry);
    const prevSeq = nextVettore[origin] ?? 0;
    if (entry.seq > prevSeq) {
      nextVettore[origin] = entry.seq;
    }
  }

  if (nuoviEventi.length === 0) {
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

const SHA256_COMMITMENT_HEX_RE = /^[0-9a-f]{64}$/;

export const validaPayloadAccoppiamento = (
  parsed: unknown,
): PayloadAccoppiamentoDispositivo => {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Codice di collegamento dispositivo non valido.');
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.v !== 3 ||
    typeof record.tacitusId !== 'string' ||
    typeof record.deviceId !== 'string' ||
    typeof record.label !== 'string' ||
    record.label.trim().length < 1 ||
    record.label.trim().length > 32 ||
    typeof record.commitment !== 'string' ||
    !SHA256_COMMITMENT_HEX_RE.test(record.commitment)
  ) {
    throw new Error('Dati di collegamento dispositivo non validi.');
  }
  const tacitusId = parseTacitusId(record.tacitusId);
  const deviceId = parseTacitusId(record.deviceId);
  return {
    v: 3,
    tacitusId,
    deviceId,
    label: record.label.trim(),
    commitment: record.commitment,
  };
};

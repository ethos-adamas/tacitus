import type { GroupId, MessaggioGruppo, MuteGruppo } from './gruppi';
import type { Messaggio } from './messaggi';
import { parseTacitusId, type TacitusId } from './tacitusId';

export const MAX_SYNC_LOG_ENTRIES = 500;
export const PRIMARY_DEVICE_ID = 'primary';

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

export type PayloadAccoppiamentoDispositivo = Readonly<{
  version: 1;
  deviceId: string;
  devicePublicKey: string;
  label: string;
}>;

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
): {
  log: EventoLogSync[];
  vettore: VettoreStatoSync;
  nuoviEventi: EventoLogSync[];
} => {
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
  };
};

export const creaCodiceAccoppiamento = (
  payload: PayloadAccoppiamentoDispositivo,
): string => {
  const encoded = btoa(JSON.stringify(payload))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `tacitus-pair://v1/${encoded}`;
};

export const parseCodiceAccoppiamento = (
  raw: string,
): PayloadAccoppiamentoDispositivo => {
  const trimmed = raw.trim();
  const prefix = 'tacitus-pair://v1/';
  if (!trimmed.startsWith(prefix)) {
    throw new Error('Codice di collegamento dispositivo non valido.');
  }
  const b64 = trimmed
    .slice(prefix.length)
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  let parsed: unknown;
  try {
    parsed = JSON.parse(atob(b64));
  } catch {
    throw new Error('Codice di collegamento dispositivo corrotto.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Codice di collegamento dispositivo non valido.');
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.version !== 1 ||
    typeof record.deviceId !== 'string' ||
    typeof record.devicePublicKey !== 'string' ||
    typeof record.label !== 'string' ||
    record.label.trim().length < 1 ||
    record.label.trim().length > 32
  ) {
    throw new Error('Dati di collegamento dispositivo non validi.');
  }
  // Validates Crockford Base32 26-char device ID format
  parseTacitusId(record.deviceId);
  return {
    version: 1,
    deviceId: record.deviceId.trim().toUpperCase(),
    devicePublicKey: record.devicePublicKey.trim(),
    label: record.label.trim(),
  };
};

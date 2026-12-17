import type { GroupId } from './gruppi';
import type { TacitusId } from './tacitusId';

export const MAX_PARTECIPANTI_CHIAMATA_GRUPPO = 8;
export const TIMEOUT_SQUILLO_CHIAMATA_MS = 45_000;
export const DISPOSITIVO_CHIAMATA_LEGACY = 'legacy';
export const MIN_VOLUME_PARTECIPANTE = 0;
export const DEFAULT_VOLUME_PARTECIPANTE = 100;
export const MAX_VOLUME_PARTECIPANTE = 200;

export type TipoAmbitoChiamata = 'contatto' | 'gruppo';
export type ScopeChiamata = TipoAmbitoChiamata;

export type ModalitaAccessoChiamata = 'standard' | 'companion' | 'transfer';

export type StatoChiamata = 'in-uscita' | 'connessione' | 'attiva';

export type MotivoFineChiamata =
  'hangup' | 'decline' | 'busy' | 'timeout' | 'answered_elsewhere';

export type ModalitaE2eeMedia = 'sframe-dtls' | 'dtls-verified';

export type AdattamentoVideoChiamata = 'cover' | 'contain';

export type IceServerChiamata = {
  urls: string[];
  username?: string;
  credential?: string;
};

export type PartecipanteChiamata = {
  chiave: string;
  tacitusId: TacitusId;
  deviceId?: string;
  video: boolean;
  condivisioneSchermo?: boolean;
  audioMuto: boolean;
  parlando: boolean;
  connesso: boolean;
};

export type ChiamataAttiva = {
  callId: string;
  scopeKind: TipoAmbitoChiamata;
  scopeId: TacitusId | GroupId;
  peerDeviceId?: string;
  remoteSupportsMultiDevice?: boolean;
  stato: StatoChiamata;
  videoLocale: boolean;
  condivisioneSchermoLocale?: boolean;
  audioMuto: boolean;
  parlandoLocale: boolean;
  modalitaE2ee: ModalitaE2eeMedia;
  epocaChiave: number;
  iniziataIl: number;
  connessaIl?: number;
  partecipanti: Record<string, PartecipanteChiamata>;
  vistaEspansaMobile: boolean;
};

export type DiagnosticaPeerChiamata = Readonly<{
  chiave: string;
  tacitusId: TacitusId;
  deviceId?: string;
  signalingState: string;
  iceConnectionState: string;
  connectionState: string;
  sframeActive: boolean;
  audioBytesReceived: number;
  audioPacketsReceived: number;
  videoFramesDecoded: number;
  videoFrameWidth: number;
  videoFrameHeight: number;
  videoBytesSent: number;
  audioBytesSent: number;
}>;

export type DiagnosticaChiamata = Readonly<{
  callId: string;
  scopeKind: TipoAmbitoChiamata;
  scopeId: TacitusId | GroupId;
  stato: StatoChiamata;
  videoLocale: boolean;
  condivisioneSchermoLocale: boolean;
  peers: readonly DiagnosticaPeerChiamata[];
}>;

export type ChiamataInArrivo = {
  callId: string;
  fromId: TacitusId;
  fromDeviceId?: string;
  video: boolean;
  body: string;
  ricevutaIl: number;
};

export type PartecipanteGruppoOnlineChiamata = {
  tacitusId: TacitusId;
  deviceId?: string;
  video: boolean;
};

export type ChiamataAltroDispositivo = {
  ownerDeviceId: string;
  callId: string;
  scopeKind: ScopeChiamata;
  scopeId: TacitusId | GroupId;
  remotePeerDevices?: string[];
  remoteSupportsMultiDevice?: boolean;
  videoActive: boolean;
  screenShareActive?: boolean;
  iniziataIl: number;
  connessaIl?: number;
};

export type PartecipanteRaggruppabile = {
  chiave: string;
  tacitusId: TacitusId;
  deviceId?: string;
  video: boolean;
  condivisioneSchermo?: boolean;
  audioMuto: boolean;
  parlando: boolean;
  connesso: boolean;
};

export type GruppoIdentitaChiamata<
  T extends PartecipanteRaggruppabile = PartecipanteChiamata,
> = {
  tacitusId: TacitusId;
  principale: T;
  dispositivi: T[];
  numeroDispositivi: number;
  parlando: boolean;
  audioMuto: boolean;
  connesso: boolean;
  haVideo: boolean;
  haCondivisioneSchermo: boolean;
};

const VALID_CALL_ID_PATTERN = /^[^\p{Cc}\s]{1,128}$/u;

const VALID_MOTIVI_FINE = new Set<MotivoFineChiamata>([
  'hangup',
  'decline',
  'busy',
  'timeout',
  'answered_elsewhere',
]);

export const chiavePartecipanteChiamata = (
  tacitusId: TacitusId,
  deviceId?: string,
): string => {
  const normalizedDevice = deviceId?.trim() || DISPOSITIVO_CHIAMATA_LEGACY;
  return `${tacitusId}::${normalizedDevice}`;
};

export const shouldInitiateCallOffer = (
  localKey: string,
  remoteKey: string,
): boolean => {
  if (!localKey || !remoteKey || localKey === remoteKey) return false;
  return localKey < remoteKey;
};

const padTwoDigits = (value: number): string => String(value).padStart(2, '0');

export const formatDurataChiamata = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${padTwoDigits(hours)}:${padTwoDigits(minutes)}:${padTwoDigits(seconds)}`;
  }
  return `${padTwoDigits(minutes)}:${padTwoDigits(seconds)}`;
};

export const creaCallId = (generatore?: () => string): string => {
  const raw =
    generatore !== undefined
      ? generatore()
      : typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const candidate = raw.trim();
  if (!VALID_CALL_ID_PATTERN.test(candidate)) {
    throw new Error('Identificativo chiamata non valido.');
  }
  return candidate;
};

export const isMotivoFineChiamata = (
  value: unknown,
): value is MotivoFineChiamata =>
  typeof value === 'string' &&
  VALID_MOTIVI_FINE.has(value as MotivoFineChiamata);

export const motivoFineChiamataLabel = (motivo: MotivoFineChiamata): string => {
  switch (motivo) {
    case 'hangup':
      return 'Chiamata terminata.';
    case 'decline':
      return 'Chiamata rifiutata.';
    case 'busy':
      return 'Contatto occupato in un’altra chiamata.';
    case 'timeout':
      return 'Nessuna risposta.';
    case 'answered_elsewhere':
      return 'Chiamata gestita su un altro dispositivo.';
  }
};

export const clampVolumePartecipante = (value: number): number => {
  if (!Number.isFinite(value)) return DEFAULT_VOLUME_PARTECIPANTE;
  return Math.round(
    Math.max(MIN_VOLUME_PARTECIPANTE, Math.min(MAX_VOLUME_PARTECIPANTE, value)),
  );
};

export const contaPartecipantiChiamata = (
  chiamata: Pick<ChiamataAttiva, 'partecipanti'>,
  localTacitusId?: TacitusId,
): number => {
  const uniqueIdentities = new Set<TacitusId>();
  if (localTacitusId !== undefined) {
    uniqueIdentities.add(localTacitusId);
  }
  for (const partecipante of Object.values(chiamata.partecipanti)) {
    uniqueIdentities.add(partecipante.tacitusId);
  }
  return localTacitusId !== undefined
    ? uniqueIdentities.size
    : 1 + uniqueIdentities.size;
};

export const contaPartecipantiGruppoUnici = (
  partecipanti: readonly PartecipanteGruppoOnlineChiamata[],
): number => new Set(partecipanti.map(p => p.tacitusId)).size;

const participantMediaPriority = (item: PartecipanteRaggruppabile): number => {
  let score = 0;
  if (item.condivisioneSchermo) score += 8;
  if (item.video) score += 4;
  if (item.connesso) score += 2;
  if (item.parlando) score += 1;
  return score;
};

export const raggruppaPartecipantiPerIdentita = <
  T extends PartecipanteRaggruppabile,
>(
  partecipanti: readonly T[],
): GruppoIdentitaChiamata<T>[] => {
  const byIdentity = new Map<TacitusId, T[]>();
  for (const item of partecipanti) {
    const existing = byIdentity.get(item.tacitusId);
    if (existing) {
      existing.push(item);
    } else {
      byIdentity.set(item.tacitusId, [item]);
    }
  }
  const result: GruppoIdentitaChiamata<T>[] = [];
  for (const [tacitusId, dispositivi] of byIdentity.entries()) {
    let principale = dispositivi[0];
    let bestScore = participantMediaPriority(principale);
    for (let i = 1; i < dispositivi.length; i += 1) {
      const candidate = dispositivi[i];
      const score = participantMediaPriority(candidate);
      if (score > bestScore) {
        principale = candidate;
        bestScore = score;
      }
    }
    result.push({
      tacitusId,
      principale,
      dispositivi,
      numeroDispositivi: dispositivi.length,
      parlando: dispositivi.some(d => d.parlando),
      audioMuto: dispositivi.every(d => d.audioMuto),
      connesso: dispositivi.some(d => d.connesso),
      haVideo: dispositivi.some(d => d.video),
      haCondivisioneSchermo: dispositivi.some(d =>
        Boolean(d.condivisioneSchermo),
      ),
    });
  }
  return result;
};

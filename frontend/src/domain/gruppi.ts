import { isChatSilenziata, type MuteChat } from './preferenze';
import { unisciMessaggiFissati } from './conversazioni';
import {
  parseMessaggio,
  unisciMessaggiCronologici,
  type Messaggio,
  type MessaggioFissato,
  type RiferimentoRisposta,
} from './messaggi';
import type { RuoliGruppo } from './ruoliGruppo';
import { parseTacitusId, type TacitusId } from './tacitusId';
import { parseSondaggioSalvato } from './sondaggi';

declare const groupIdBrand: unique symbol;

export type GroupId = string & { readonly [groupIdBrand]: true };

export const MIN_GROUP_NAME_LENGTH = 3;
export const MAX_GROUP_NAME_LENGTH = 32;
export const MAX_ACTIVE_GROUPS = 16;
export const MAX_GROUP_MEMBERS = 32;
export const MAX_GROUP_PENDING_INVITES = 32;
export const MAX_GROUP_REVOCATIONS = 256;
export const MAX_GROUP_REVOCATIONS_PER_FRAME = 16;
export const MAX_GROUP_MENTIONS = MAX_GROUP_MEMBERS;

export type MuteGruppo = MuteChat;

export type StatoGruppo = 'attivo' | 'rimosso' | 'eliminato';

export type CertificatoMembroGruppo = {
  fondatoreId?: TacitusId;
  creatoreNickname: string;
  creatoreIdentityNickname?: string;
  creatorePublicKey: string;
  epoca: number;
  firma: string;
};

export type MembroGruppo = {
  tacitusId: TacitusId;
  nickname: string;
  epoca: number;
};

export type MembroStatoGruppo = MembroGruppo & {
  online: boolean;
  deviceIds?: string[];
};

export type InvitoGruppoRicevuto = {
  fondatoreId?: TacitusId;
  ruoli?: RuoliGruppo;
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  creatoreNickname: string;
  creatoreIdentityNickname?: string;
  creatorePublicKey: string;
  epoca: number;
  firma: string;
};

export type InvitoGruppoInviato = {
  tacitusId: TacitusId;
  nickname: string;
  epoca: number;
  firma: string;
};

export type RevocaGruppo = {
  firmatarioId?: TacitusId;
  targetId: TacitusId;
  epoca: number;
  firma: string;
};

export type MessaggioGruppo = Messaggio & {
  mittenteId: TacitusId;
  mittenteNickname: string;
  menzioni?: TacitusId[];
};

export type Gruppo = {
  ruoli?: RuoliGruppo;
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  stato: StatoGruppo;
  epocaCorrente: number;
  certificatoMembro: CertificatoMembroGruppo;
  membri: Record<TacitusId, MembroGruppo>;
  invitatiInAttesa: Record<TacitusId, InvitoGruppoInviato>;
  revoche: Record<TacitusId, RevocaGruppo>;
  messaggi: MessaggioGruppo[];
  bozza: string;
  nonLetti: number;
  reazioniNelContatore?: number;
  rispostaInCorso?: RiferimentoRisposta;
  reazioniNonLette?: string[];
  messaggiFissati?: MessaggioFissato[];
  silenziatoFinoA?: MuteGruppo;
  notificaMenzioniQuandoSilenziato?: boolean;
  creatoIl?: number;
};

export const parseGroupId = (value: string): GroupId => {
  try {
    return parseTacitusId(value) as unknown as GroupId;
  } catch {
    throw new Error('Inserisci un Group ID valido di 26 caratteri.');
  }
};

export const parseNomeGruppo = (name: string): string => {
  const trimmed = name.trim();
  const chars = [...trimmed];
  if (
    chars.length < MIN_GROUP_NAME_LENGTH ||
    chars.length > MAX_GROUP_NAME_LENGTH ||
    chars.some(
      character =>
        /\p{Cc}/u.test(character) ||
        (/\s/u.test(character) && character !== ' '),
    )
  ) {
    throw new Error(
      'Inserisci un nome del gruppo valido (3–32 caratteri stampabili).',
    );
  }
  return trimmed;
};

export const parseMuteGruppo = (value: unknown): MuteGruppo | undefined => {
  if (value === 'sempre') return 'sempre';
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  return undefined;
};

export const parseMessaggioGruppo = (
  value: unknown,
): MessaggioGruppo | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const base = parseMessaggio(value);
  if (!base) return undefined;
  const item = value as Record<string, unknown>;
  if (item.sondaggio !== undefined) {
    const poll = parseSondaggioSalvato(base.testo, item.sondaggio);
    if (
      !poll ||
      base.file ||
      base.album ||
      base.vocale ||
      base.contattoCondiviso
    )
      return undefined;
    base.sondaggio = poll;
  }
  if (
    typeof item.mittenteId !== 'string' ||
    typeof item.mittenteNickname !== 'string' ||
    !item.mittenteNickname.trim()
  ) {
    return undefined;
  }
  let mittenteId: TacitusId;
  try {
    mittenteId = parseTacitusId(item.mittenteId);
  } catch {
    return undefined;
  }
  let menzioni: TacitusId[] | undefined;
  if (item.menzioni !== undefined) {
    if (
      !Array.isArray(item.menzioni) ||
      item.menzioni.length > MAX_GROUP_MENTIONS
    ) {
      return undefined;
    }
    const unique = new Set<TacitusId>();
    for (const rawMention of item.menzioni) {
      if (typeof rawMention !== 'string') return undefined;
      try {
        unique.add(parseTacitusId(rawMention));
      } catch {
        return undefined;
      }
    }
    if (unique.size > 0) {
      menzioni = [...unique];
    }
  }
  return {
    ...base,
    mittenteId,
    mittenteNickname: item.mittenteNickname,
    ...(menzioni ? { menzioni } : {}),
  };
};

export const isGruppoSilenziato = (
  gruppo: Pick<Gruppo, 'silenziatoFinoA'>,
  oraMs = Date.now(),
): boolean => {
  return isChatSilenziata(gruppo.silenziatoFinoA, oraMs);
};

const MENTION_TOKEN_PATTERN = /(?:^|[\s([{"'`])@([a-zA-Z0-9._-]{1,24})\b/g;

export const estraiMenzioniGruppo = (
  testo: string,
  membri: Readonly<Record<TacitusId, MembroGruppo>>,
  excludeId?: TacitusId,
): TacitusId[] => {
  if (!testo.includes('@')) return [];
  const byNickname = new Map<string, TacitusId>();
  const allOtherIds: TacitusId[] = [];
  for (const membro of Object.values(membri)) {
    if (excludeId && membro.tacitusId === excludeId) continue;
    byNickname.set(membro.nickname.toLowerCase(), membro.tacitusId);
    allOtherIds.push(membro.tacitusId);
  }
  if (allOtherIds.length === 0) return [];
  const found = new Set<TacitusId>();
  MENTION_TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_TOKEN_PATTERN.exec(testo)) !== null) {
    const token = match[1].toLowerCase();
    if (token === 'all') {
      for (const id of allOtherIds) {
        found.add(id);
        if (found.size >= MAX_GROUP_MENTIONS) break;
      }
      if (found.size >= MAX_GROUP_MENTIONS) break;
      continue;
    }
    const id = byNickname.get(token);
    if (id) {
      found.add(id);
      if (found.size >= MAX_GROUP_MENTIONS) break;
    }
  }
  return Array.from(found);
};

export const isUtenteMenzionato = (
  messaggio: Pick<MessaggioGruppo, 'menzioni' | 'testo'>,
  ownId?: TacitusId,
  ownNickname?: string,
): boolean => {
  if (ownId && messaggio.menzioni?.includes(ownId)) return true;
  if (!messaggio.testo.includes('@')) return false;
  const target = ownNickname?.toLowerCase();
  MENTION_TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_TOKEN_PATTERN.exec(messaggio.testo)) !== null) {
    const token = match[1].toLowerCase();
    if (token === 'all' || (target !== undefined && token === target)) {
      return true;
    }
  }
  return false;
};

export type GruppoSincronizzatoInput = {
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  autorevole?: boolean;
  stato?: StatoGruppo;
  epocaCorrente?: number;
  certificatoMembro?: CertificatoMembroGruppo;
  membri?: Record<TacitusId, MembroGruppo>;
  invitatiInAttesa?: Record<TacitusId, InvitoGruppoInviato>;
  revoche?: Record<TacitusId, RevocaGruppo>;
  presenze?: Record<TacitusId, boolean>;
  messaggi: MessaggioGruppo[];
  messaggiFissati?: MessaggioFissato[];
  silenziatoFinoA?: MuteGruppo | null;
  notificaMenzioniQuandoSilenziato?: boolean;
  creatoIl?: number;
  incrementaNonLetti?: boolean;
};

export type RisultatoRiconciliazioneGruppo = {
  gruppo: Gruppo;
  presenze?: Record<TacitusId, boolean>;
  pulisciSessioneAttiva: boolean;
};

const hasValidGroupCertificate = (cert?: CertificatoMembroGruppo): boolean =>
  Boolean(
    cert &&
    cert.creatoreNickname.trim() &&
    cert.creatorePublicKey.trim() &&
    cert.firma.trim() &&
    Number.isSafeInteger(cert.epoca) &&
    cert.epoca >= 1,
  );

const canonicalArchivedCertificate = (
  cert?: CertificatoMembroGruppo,
): CertificatoMembroGruppo => ({
  creatoreNickname: '',
  creatorePublicKey: '',
  epoca:
    cert && Number.isSafeInteger(cert.epoca) && cert.epoca >= 1
      ? cert.epoca
      : 1,
  firma: '',
});

const safeGroupEpoch = (value?: number): number | undefined =>
  value !== undefined && Number.isSafeInteger(value) && value >= 1
    ? value
    : undefined;

const isPositiveSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const mergeGroupCreatedAt = (
  existing?: number,
  incoming?: number,
): number | undefined => {
  const left = isPositiveSafeInt(existing) ? existing : undefined;
  const right = isPositiveSafeInt(incoming) ? incoming : undefined;
  if (left !== undefined && right !== undefined) {
    return Math.min(left, right);
  }
  return left ?? right;
};

export const riconciliaGruppoSincronizzato = (
  esistente: Gruppo | undefined,
  payload: GruppoSincronizzatoInput,
  gruppoAttivo: boolean,
): RisultatoRiconciliazioneGruppo => {
  let gruppo: Gruppo;
  let presenze: Record<TacitusId, boolean> | undefined;
  let pulisciSessioneAttiva = false;
  const mergedCreatedAt = mergeGroupCreatedAt(
    esistente?.creatoIl,
    payload.creatoIl,
  );

  if (!esistente) {
    const requestedStato = payload.autorevole
      ? (payload.stato ?? 'rimosso')
      : 'rimosso';
    const certValid = hasValidGroupCertificate(payload.certificatoMembro);
    const effectiveStato: StatoGruppo =
      requestedStato === 'attivo' && !certValid ? 'rimosso' : requestedStato;
    gruppo = {
      groupId: payload.groupId,
      nome: payload.nome,
      creatoreId: payload.creatoreId,
      certificatoMembro:
        certValid && payload.certificatoMembro
          ? payload.certificatoMembro
          : canonicalArchivedCertificate(payload.certificatoMembro),
      stato: effectiveStato,
      epocaCorrente: safeGroupEpoch(payload.epocaCorrente) ?? 1,
      membri: payload.membri ?? {},
      invitatiInAttesa: payload.invitatiInAttesa ?? {},
      revoche: payload.revoche ?? {},
      messaggi: [],
      messaggiFissati: [],
      nonLetti: 0,
      bozza: '',
      ...(payload.silenziatoFinoA != null
        ? { silenziatoFinoA: payload.silenziatoFinoA }
        : {}),
      ...(payload.notificaMenzioniQuandoSilenziato !== undefined
        ? {
            notificaMenzioniQuandoSilenziato:
              payload.notificaMenzioniQuandoSilenziato,
          }
        : {}),
      ...(mergedCreatedAt !== undefined ? { creatoIl: mergedCreatedAt } : {}),
    };
    if (effectiveStato === 'attivo' && payload.presenze) {
      presenze = { ...payload.presenze };
    }
  } else if (payload.autorevole) {
    gruppo = { ...esistente, nome: payload.nome };
    if (mergedCreatedAt !== undefined) {
      gruppo.creatoIl = mergedCreatedAt;
    } else {
      delete gruppo.creatoIl;
    }
    const nextCert = payload.certificatoMembro ?? gruppo.certificatoMembro;
    const nextCertValid = hasValidGroupCertificate(nextCert);
    if (payload.stato !== undefined) {
      const nextStato: StatoGruppo =
        payload.stato === 'attivo' && !nextCertValid
          ? 'rimosso'
          : payload.stato;
      gruppo.stato = nextStato;
      if (nextStato !== 'attivo') {
        pulisciSessioneAttiva = true;
        delete gruppo.rispostaInCorso;
      }
    }
    const incomingEpoch = safeGroupEpoch(payload.epocaCorrente);
    if (incomingEpoch !== undefined) {
      gruppo.epocaCorrente = Math.max(gruppo.epocaCorrente, incomingEpoch);
    }
    if (payload.certificatoMembro) {
      if (hasValidGroupCertificate(payload.certificatoMembro)) {
        gruppo.creatoreId = payload.creatoreId;
        gruppo.certificatoMembro = payload.certificatoMembro;
      } else if (gruppo.stato !== 'attivo') {
        gruppo.certificatoMembro = canonicalArchivedCertificate(
          payload.certificatoMembro,
        );
      }
    }
    if (payload.membri) {
      gruppo.membri = payload.membri;
    }
    if (payload.invitatiInAttesa) {
      gruppo.invitatiInAttesa = payload.invitatiInAttesa;
    }
    if (payload.revoche) {
      gruppo.revoche = payload.revoche;
    }
    if (payload.notificaMenzioniQuandoSilenziato !== undefined) {
      gruppo.notificaMenzioniQuandoSilenziato =
        payload.notificaMenzioniQuandoSilenziato;
    }
    if (payload.silenziatoFinoA === null) {
      delete gruppo.silenziatoFinoA;
    } else if (payload.silenziatoFinoA !== undefined) {
      gruppo.silenziatoFinoA = payload.silenziatoFinoA;
    }
    if (gruppo.stato === 'attivo' && payload.presenze) {
      presenze = { ...payload.presenze };
    }
  } else {
    gruppo = { ...esistente };
    if (mergedCreatedAt !== undefined) {
      gruppo.creatoIl = mergedCreatedAt;
    } else {
      delete gruppo.creatoIl;
    }
    if (payload.silenziatoFinoA != null && !gruppo.silenziatoFinoA) {
      gruppo.silenziatoFinoA = payload.silenziatoFinoA;
    }
  }

  const existingIds = new Set(gruppo.messaggi.map(m => m.id));
  const { uniti } = unisciMessaggiCronologici(
    gruppo.messaggi,
    payload.messaggi,
  );
  gruppo.messaggi = uniti;
  if (payload.messaggiFissati !== undefined) {
    gruppo.messaggiFissati = unisciMessaggiFissati(
      gruppo.messaggiFissati ?? [],
      payload.messaggiFissati,
    );
  } else if (gruppo.messaggiFissati === undefined) {
    gruppo.messaggiFissati = [];
  }
  if (payload.incrementaNonLetti && !gruppoAttivo) {
    const nuoviRicevuti = payload.messaggi.filter(
      m => m.direzione === 'ricevuto' && !existingIds.has(m.id),
    ).length;
    if (nuoviRicevuti > 0) {
      gruppo.nonLetti += nuoviRicevuti;
    }
  }

  return {
    gruppo,
    ...(presenze ? { presenze } : {}),
    pulisciSessioneAttiva,
  };
};

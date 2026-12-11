import type { GroupId, MessaggioGruppo, MuteGruppo } from './gruppi';
import {
  parseGroupId,
  parseMessaggioGruppo,
  parseMuteGruppo,
  parseNomeGruppo,
} from './gruppi';
import { parseMessaggio, type Messaggio } from './messaggi';
import type { Blocco, Contatto, Relazione } from './relazioni';
import { parseTacitusId, type TacitusId } from './tacitusId';

export type ContattoMigrazione = {
  tacitusId: TacitusId;
  nickname: string;
};

export type GruppoMigrazione = {
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  messaggi: MessaggioGruppo[];
  mute?: MuteGruppo;
};

export type BundleMigrazione = {
  version: 1;
  sorgenteTacitusId: TacitusId;
  creatoIl: number;
  contatti: ContattoMigrazione[];
  conversazioni: Record<TacitusId, Messaggio[]>;
  gruppi: Record<GroupId, GruppoMigrazione>;
  messaggiSalvati: Messaggio[];
};

export type RiepilogoMerge = {
  contattiUniti: number;
  messaggiContattiAggiunti: number;
  gruppiUniti: number;
  messaggiGruppiAggiunti: number;
  messaggiSalvatiAggiunti: number;
  contattiDaRichiedere: TacitusId[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const mergeReactions = (
  first?: Record<TacitusId, string>,
  second?: Record<TacitusId, string>,
): Record<TacitusId, string> | undefined => {
  if (!first && !second) return undefined;
  return { ...(first ?? {}), ...(second ?? {}) };
};

export const unisciMessaggiCronologici = <
  T extends {
    id: string;
    creatoIl: number;
    reazioni?: Record<TacitusId, string>;
  },
>(
  esistenti: readonly T[],
  inArrivo: readonly T[],
): { uniti: T[]; aggiunti: number } => {
  if (inArrivo.length === 0) {
    return { uniti: [...esistenti], aggiunti: 0 };
  }
  if (inArrivo.length === 1) {
    const incoming = inArrivo[0];
    if (esistenti.length === 0) {
      return { uniti: [incoming], aggiunti: 1 };
    }
    const last = esistenti[esistenti.length - 1];
    if (
      incoming.creatoIl > last.creatoIl ||
      (incoming.creatoIl === last.creatoIl &&
        incoming.id.localeCompare(last.id) > 0)
    ) {
      return { uniti: [...esistenti, incoming], aggiunti: 1 };
    }
  }
  const byId = new Map<string, T>();
  for (const item of esistenti) {
    byId.set(item.id, item);
  }
  let aggiunti = 0;
  for (const item of inArrivo) {
    const existing = byId.get(item.id);
    if (!existing) {
      byId.set(item.id, item);
      aggiunti += 1;
    } else {
      const mergedReactions = mergeReactions(existing.reazioni, item.reazioni);
      if (mergedReactions) {
        byId.set(item.id, { ...existing, reazioni: mergedReactions });
      }
    }
  }
  const uniti = [...byId.values()].sort((a, b) => {
    if (a.creatoIl !== b.creatoIl) return a.creatoIl - b.creatoIl;
    return a.id.localeCompare(b.id);
  });
  return { uniti, aggiunti };
};

export const creaBundleMigrazione = (params: {
  sorgenteTacitusId: TacitusId;
  contatti: Record<TacitusId, Contatto>;
  conversazioni: Record<TacitusId, { messaggi: Messaggio[] }>;
  gruppi: Record<
    GroupId,
    {
      groupId: GroupId;
      nome: string;
      creatoreId: TacitusId;
      messaggi: MessaggioGruppo[];
      mute?: MuteGruppo;
      silenziatoFinoA?: MuteGruppo;
    }
  >;
  messaggiSalvati: Messaggio[];
  nowMs?: number;
}): BundleMigrazione => {
  const contatti: ContattoMigrazione[] = Object.values(params.contatti).map(
    contatto => ({
      tacitusId: contatto.tacitusId,
      nickname: contatto.nickname,
    }),
  );
  const conversazioni: Record<TacitusId, Messaggio[]> = {};
  (
    Object.entries(params.conversazioni) as Array<
      [TacitusId, { messaggi: Messaggio[] }]
    >
  ).forEach(([tacitusId, conv]) => {
    if (conv.messaggi.length > 0) {
      conversazioni[tacitusId] = [...conv.messaggi];
    }
  });
  const gruppi: Record<GroupId, GruppoMigrazione> = {};
  (
    Object.entries(params.gruppi) as Array<
      [
        GroupId,
        {
          groupId: GroupId;
          nome: string;
          creatoreId: TacitusId;
          messaggi: MessaggioGruppo[];
          mute?: MuteGruppo;
          silenziatoFinoA?: MuteGruppo;
        },
      ]
    >
  ).forEach(([groupId, gruppo]) => {
    const effectiveMute = gruppo.silenziatoFinoA ?? gruppo.mute;
    gruppi[groupId] = {
      groupId: gruppo.groupId,
      nome: gruppo.nome,
      creatoreId: gruppo.creatoreId,
      messaggi: [...gruppo.messaggi],
      ...(effectiveMute ? { mute: effectiveMute } : {}),
    };
  });
  return {
    version: 1,
    sorgenteTacitusId: params.sorgenteTacitusId,
    creatoIl: params.nowMs ?? Date.now(),
    contatti,
    conversazioni,
    gruppi,
    messaggiSalvati: [...params.messaggiSalvati],
  };
};

export const calcolaContattiDaRichiedere = (
  contattiEsistenti: Record<TacitusId, Contatto>,
  blocchi: Record<TacitusId, Blocco>,
  identitaLocaleId: TacitusId,
  bundle: Pick<BundleMigrazione, 'contatti'>,
  relazioniEsistenti?: Record<TacitusId, Relazione>,
): TacitusId[] => {
  const result: TacitusId[] = [];
  const seen = new Set<TacitusId>();
  for (const contatto of bundle.contatti) {
    const alreadyActive = relazioniEsistenti
      ? relazioniEsistenti[contatto.tacitusId]?.stato === 'attiva'
      : Boolean(contattiEsistenti[contatto.tacitusId]);
    if (
      contatto.tacitusId === identitaLocaleId ||
      alreadyActive ||
      blocchi[contatto.tacitusId] ||
      seen.has(contatto.tacitusId)
    ) {
      continue;
    }
    seen.add(contatto.tacitusId);
    result.push(contatto.tacitusId);
  }
  return result;
};

export const parseBundleMigrazione = (
  raw: unknown,
): BundleMigrazione | undefined => {
  if (!isRecord(raw) || raw.version !== 1) return undefined;
  if (typeof raw.sorgenteTacitusId !== 'string') return undefined;
  if (typeof raw.creatoIl !== 'number' || !Number.isFinite(raw.creatoIl)) {
    return undefined;
  }
  if (!Array.isArray(raw.contatti) || !Array.isArray(raw.messaggiSalvati)) {
    return undefined;
  }
  if (!isRecord(raw.conversazioni) || !isRecord(raw.gruppi)) {
    return undefined;
  }
  try {
    const sorgenteTacitusId = parseTacitusId(raw.sorgenteTacitusId);
    const contatti: ContattoMigrazione[] = [];
    for (const item of raw.contatti) {
      if (
        !isRecord(item) ||
        typeof item.tacitusId !== 'string' ||
        typeof item.nickname !== 'string' ||
        !item.nickname.trim()
      ) {
        return undefined;
      }
      contatti.push({
        tacitusId: parseTacitusId(item.tacitusId),
        nickname: item.nickname,
      });
    }
    const conversazioni: Record<TacitusId, Messaggio[]> = {};
    for (const [key, value] of Object.entries(raw.conversazioni)) {
      if (!Array.isArray(value)) return undefined;
      const messaggi: Messaggio[] = [];
      for (const item of value) {
        const parsedMessage = parseMessaggio(item);
        if (!parsedMessage) return undefined;
        messaggi.push(parsedMessage);
      }
      conversazioni[parseTacitusId(key)] = messaggi;
    }
    const gruppi: Record<GroupId, GruppoMigrazione> = {};
    for (const [key, value] of Object.entries(raw.gruppi)) {
      if (
        !isRecord(value) ||
        typeof value.nome !== 'string' ||
        typeof value.creatoreId !== 'string' ||
        !Array.isArray(value.messaggi)
      ) {
        return undefined;
      }
      const groupId = parseGroupId(key);
      const messaggi: MessaggioGruppo[] = [];
      for (const item of value.messaggi) {
        const parsedGroupMessage = parseMessaggioGruppo(item);
        if (!parsedGroupMessage) return undefined;
        messaggi.push(parsedGroupMessage);
      }
      let mute: MuteGruppo | undefined;
      if (value.mute !== undefined) {
        mute = parseMuteGruppo(value.mute);
        if (mute === undefined) return undefined;
      }
      gruppi[groupId] = {
        groupId,
        nome: parseNomeGruppo(value.nome),
        creatoreId: parseTacitusId(value.creatoreId),
        messaggi,
        ...(mute !== undefined ? { mute } : {}),
      };
    }
    const messaggiSalvati: Messaggio[] = [];
    for (const item of raw.messaggiSalvati) {
      const parsedMessage = parseMessaggio(item);
      if (!parsedMessage) return undefined;
      messaggiSalvati.push(parsedMessage);
    }
    return {
      version: 1,
      sorgenteTacitusId,
      creatoIl: raw.creatoIl,
      contatti,
      conversazioni,
      gruppi,
      messaggiSalvati,
    };
  } catch {
    return undefined;
  }
};

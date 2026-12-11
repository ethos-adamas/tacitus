import { createSelector } from '@reduxjs/toolkit';
import type { Conversazione } from '../../domain/conversazioni';
import {
  isGruppoSilenziato,
  type GroupId,
  type Gruppo,
  type StatoGruppo,
} from '../../domain/gruppi';
import {
  haNicknameLocale,
  nomeVisualizzatoContatto,
  type StatoContatto,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import type { RootState } from './store';

const EMPTY_PRESENCES: Record<TacitusId, boolean> = {};

const sameShallowRecord = <T extends Record<string, unknown>>(
  left: T,
  right: T,
): boolean => {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(key => Object.is(left[key], right[key]));
};

const sameShallowList = <T extends Record<string, unknown>>(
  left: readonly T[],
  right: readonly T[],
): boolean =>
  left.length === right.length &&
  left.every((item, index) => sameShallowRecord(item, right[index]));

export type ConversazioneAttivaView = Omit<Conversazione, 'bozza'>;
export type GruppoAttivoView = Omit<Gruppo, 'bozza'>;

export const selectConversazione = (state: RootState, tacitusId: TacitusId) =>
  state.conversazioni.perContatto[tacitusId];

export const selectBozzaConversazione = (
  state: RootState,
  tacitusId: TacitusId,
): string => state.conversazioni.perContatto[tacitusId]?.bozza ?? '';

export const selectBozzaGruppo = (state: RootState, groupId: GroupId): string =>
  state.gruppi.perGruppo[groupId]?.bozza ?? '';

export const selectContatti = createSelector(
  [(state: RootState) => state.relazioni.contatti],
  contatti => Object.values(contatti),
);

export const selectIdentitaBloccate = createSelector(
  [(state: RootState) => state.relazioni.blocchi],
  blocchi => Object.values(blocchi),
);

export const selectRichiesteContattoRicevute = createSelector(
  [(state: RootState) => state.relazioni.richiesteRicevute],
  richieste => Object.values(richieste),
);

const statoContatto = (
  relazioni: RootState['relazioni'],
  presenzeContatti: RootState['presenzeContatti'],
  sessioniSicure: RootState['sessioniSicure'],
  tacitusId: TacitusId,
): StatoContatto => {
  if (relazioni.intenti[tacitusId]) return 'in-attesa';
  if (relazioni.relazioni[tacitusId]?.stato !== 'attiva') {
    return 'riattivazione-necessaria';
  }
  if (presenzeContatti[tacitusId] === 'offline') return 'offline';
  return sessioniSicure[tacitusId] === 'pronta'
    ? 'sessione-sicura'
    : 'negoziazione';
};

export const selectStatoContatto = (
  state: RootState,
  tacitusId: TacitusId,
): StatoContatto =>
  statoContatto(
    state.relazioni,
    state.presenzeContatti,
    state.sessioniSicure,
    tacitusId,
  );

export type VoceElencoConversazioni =
  | {
      tipo: 'intento';
      tacitusId: TacitusId;
      stato: 'in-attesa';
    }
  | {
      tipo: 'conversazione';
      tacitusId: TacitusId;
      nickname: string;
      nicknameOriginale: string;
      rinominato: boolean;
      nonLetti: number;
      attiva: boolean;
      stato: StatoContatto;
    };

export const selectElencoConversazioni = createSelector(
  [
    (state: RootState) => state.relazioni,
    (state: RootState) => state.conversazioni,
    (state: RootState) => state.presenzeContatti,
    (state: RootState) => state.sessioniSicure,
  ],
  (
    relazioni,
    conversazioni,
    presenzeContatti,
    sessioniSicure,
  ): VoceElencoConversazioni[] => [
    ...Object.values(relazioni.intenti)
      .filter(({ tacitusId }) => !relazioni.contatti[tacitusId])
      .map(({ tacitusId }) => ({
        tipo: 'intento' as const,
        tacitusId,
        stato: 'in-attesa' as const,
      })),
    ...Object.values(relazioni.contatti).map(contatto => {
      const tacitusId = contatto.tacitusId;
      return {
        tipo: 'conversazione' as const,
        tacitusId,
        nickname: nomeVisualizzatoContatto(contatto),
        nicknameOriginale: contatto.nickname,
        rinominato: haNicknameLocale(contatto),
        nonLetti: conversazioni.perContatto[tacitusId]?.nonLetti ?? 0,
        attiva: conversazioni.idConversazioneAttiva === tacitusId,
        stato: statoContatto(
          relazioni,
          presenzeContatti,
          sessioniSicure,
          tacitusId,
        ),
      };
    }),
  ],
  {
    memoizeOptions: {
      resultEqualityCheck: sameShallowList,
    },
  },
);

export const selectConversazioneAttiva = createSelector(
  [
    (state: RootState) => state.conversazioni.idConversazioneAttiva,
    (state: RootState) => {
      const id = state.conversazioni.idConversazioneAttiva;
      return id ? state.relazioni.contatti[id] : undefined;
    },
    (state: RootState) => {
      const id = state.conversazioni.idConversazioneAttiva;
      return id ? state.conversazioni.perContatto[id]?.messaggi : undefined;
    },
    (state: RootState) => {
      const id = state.conversazioni.idConversazioneAttiva;
      return id ? state.conversazioni.perContatto[id]?.nonLetti : undefined;
    },
    (state: RootState) => {
      const id = state.conversazioni.idConversazioneAttiva;
      return id
        ? state.conversazioni.perContatto[id]?.rispostaInCorso
        : undefined;
    },
    (state: RootState) => {
      const id = state.conversazioni.idConversazioneAttiva;
      return id
        ? state.conversazioni.perContatto[id]?.reazioniNonLette
        : undefined;
    },
    (state: RootState) => {
      const id = state.conversazioni.idConversazioneAttiva;
      return id ? state.relazioni.intenti[id] !== undefined : false;
    },
    (state: RootState) => {
      const id = state.conversazioni.idConversazioneAttiva;
      return id ? state.presenzeContatti[id] : undefined;
    },
    (state: RootState) => {
      const id = state.conversazioni.idConversazioneAttiva;
      return id ? state.relazioni.relazioni[id] : undefined;
    },
    (state: RootState) => {
      const id = state.conversazioni.idConversazioneAttiva;
      return id ? state.sessioniSicure[id] : undefined;
    },
  ],
  (
    tacitusId,
    contatto,
    messaggi,
    nonLetti,
    rispostaInCorso,
    reazioniNonLette,
    intentoInCorso,
    presenza,
    relazione,
    sessioneSicura,
  ) => {
    if (
      !tacitusId ||
      !contatto ||
      !messaggi ||
      nonLetti === undefined ||
      !relazione
    ) {
      return undefined;
    }
    const conversazione: ConversazioneAttivaView = {
      tacitusId,
      messaggi,
      nonLetti,
      ...(rispostaInCorso !== undefined ? { rispostaInCorso } : {}),
      ...(reazioniNonLette !== undefined ? { reazioniNonLette } : {}),
    };
    return {
      contatto,
      conversazione,
      intentoInCorso,
      presenza,
      relazione,
      sessioneSicura,
    };
  },
);

export type VoceElencoGruppo = {
  groupId: GroupId;
  nome: string;
  creatoreId: TacitusId;
  stato: StatoGruppo;
  nonLetti: number;
  attiva: boolean;
  onlineCount: number;
  pronto: boolean;
  silenziato: boolean;
};

export const selectGruppo = (state: RootState, groupId: GroupId) =>
  state.gruppi.perGruppo[groupId];

export const selectInvitiGruppoRicevuti = createSelector(
  [(state: RootState) => state.gruppi.invitiRicevuti],
  inviti => Object.values(inviti),
);

export const selectElencoGruppi = createSelector(
  [(state: RootState) => state.gruppi],
  (gruppi): VoceElencoGruppo[] =>
    Object.values(gruppi.perGruppo).map(gruppo => ({
      groupId: gruppo.groupId,
      nome: gruppo.nome,
      creatoreId: gruppo.creatoreId,
      stato: gruppo.stato,
      nonLetti: gruppo.nonLetti,
      attiva: gruppi.idGruppoAttivo === gruppo.groupId,
      onlineCount: Object.values(
        gruppi.presenzePerGruppo[gruppo.groupId] ?? {},
      ).filter(Boolean).length,
      pronto: gruppi.prontiPerGruppo[gruppo.groupId] === true,
      silenziato: isGruppoSilenziato(gruppo),
    })),
  {
    memoizeOptions: {
      resultEqualityCheck: sameShallowList,
    },
  },
);

export const selectGruppoAttivo = createSelector(
  [
    (state: RootState) => state.gruppi.idGruppoAttivo,
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.nome : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.creatoreId : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.stato : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.epocaCorrente : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.certificatoMembro : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.membri : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.invitatiInAttesa : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.revoche : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.messaggi : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.nonLetti : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.rispostaInCorso : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.reazioniNonLette : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.perGruppo[id]?.silenziatoFinoA : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id
        ? state.gruppi.perGruppo[id]?.notificaMenzioniQuandoSilenziato
        : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.presenzePerGruppo[id] : undefined;
    },
    (state: RootState) => {
      const id = state.gruppi.idGruppoAttivo;
      return id ? state.gruppi.prontiPerGruppo[id] === true : false;
    },
    (state: RootState) =>
      state.identitaLocale.stato === 'pronta'
        ? state.identitaLocale.identita.tacitusId
        : undefined,
  ],
  (
    groupId,
    nome,
    creatoreId,
    stato,
    epocaCorrente,
    certificatoMembro,
    membri,
    invitatiInAttesa,
    revoche,
    messaggi,
    nonLetti,
    rispostaInCorso,
    reazioniNonLette,
    silenziatoFinoA,
    notificaMenzioniQuandoSilenziato,
    presenze,
    pronto,
    ownId,
  ) => {
    if (
      !groupId ||
      nome === undefined ||
      !creatoreId ||
      !stato ||
      epocaCorrente === undefined ||
      !certificatoMembro ||
      !membri ||
      !invitatiInAttesa ||
      !revoche ||
      !messaggi ||
      nonLetti === undefined
    ) {
      return undefined;
    }
    const effectivePresences = presenze ?? EMPTY_PRESENCES;
    const onlineCount =
      Object.values(effectivePresences).filter(Boolean).length;
    const gruppo: GruppoAttivoView = {
      groupId,
      nome,
      creatoreId,
      stato,
      epocaCorrente,
      certificatoMembro,
      membri,
      invitatiInAttesa,
      revoche,
      messaggi,
      nonLetti,
      ...(rispostaInCorso !== undefined ? { rispostaInCorso } : {}),
      ...(reazioniNonLette !== undefined ? { reazioniNonLette } : {}),
      ...(silenziatoFinoA !== undefined ? { silenziatoFinoA } : {}),
      ...(notificaMenzioniQuandoSilenziato !== undefined
        ? { notificaMenzioniQuandoSilenziato }
        : {}),
    };
    return {
      gruppo,
      presenze: effectivePresences,
      onlineCount,
      pronto,
      sonoCreatore: ownId !== undefined && creatoreId === ownId,
    };
  },
);

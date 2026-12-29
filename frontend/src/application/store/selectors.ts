import { createSelector } from '@reduxjs/toolkit';
import type { Conversazione } from '../../domain/conversazioni';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
  ordinaVociChat,
  ultimoTimestampChat,
  type ChiaveChat,
} from '../../domain/elencoChat';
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
import { proprietarioGruppo } from '../../domain/ruoliGruppo';
import type { RootState } from './rootReducer';

const EMPTY_PRESENCES: Record<TacitusId, boolean> = {};
const EMPTY_CHAT_FISSATE: readonly ChiaveChat[] = [];
const EMPTY_CHAT_ARCHIVIATE: readonly ChiaveChat[] = [];
const MAX_ANTEPRIMA_NOMI_ARCHIVIO = 3;

const lastTimestampByMessagesRef = new WeakMap<
  readonly { creatoIl: number }[],
  { length: number; value: number }
>();

const cachedUltimoTimestampChat = (
  messaggi: readonly { creatoIl: number }[],
): number => {
  const cached = lastTimestampByMessagesRef.get(messaggi);
  if (cached !== undefined && cached.length === messaggi.length) {
    return cached.value;
  }
  const value = ultimoTimestampChat(messaggi);
  lastTimestampByMessagesRef.set(messaggi, { length: messaggi.length, value });
  return value;
};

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
  intenti: RootState['relazioni']['intenti'],
  relazioni: RootState['relazioni']['relazioni'],
  presenzeContatti: RootState['presenzeContatti'],
  sessioniSicure: RootState['sessioniSicure'],
  tacitusId: TacitusId,
): StatoContatto => {
  if (intenti[tacitusId]) return 'in-attesa';
  if (relazioni[tacitusId]?.stato !== 'attiva') {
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
    state.relazioni.intenti,
    state.relazioni.relazioni,
    state.presenzeContatti,
    state.sessioniSicure,
    tacitusId,
  );

const selectNonLettiPerContatto = createSelector(
  [(state: RootState) => state.conversazioni.perContatto],
  (perContatto): Record<string, number> => {
    const map: Record<string, number> = {};
    for (const id of Object.keys(perContatto)) {
      const count = perContatto[id as TacitusId].nonLetti;
      if (count > 0) map[id] = count;
    }
    return map;
  },
  {
    memoizeOptions: {
      resultEqualityCheck: sameShallowRecord,
    },
  },
);

const selectNonLettiPerGruppo = createSelector(
  [(state: RootState) => state.gruppi.perGruppo],
  (perGruppo): Record<string, number> => {
    const map: Record<string, number> = {};
    for (const id of Object.keys(perGruppo)) {
      const count = perGruppo[id as GroupId].nonLetti;
      if (count > 0) map[id] = count;
    }
    return map;
  },
  {
    memoizeOptions: {
      resultEqualityCheck: sameShallowRecord,
    },
  },
);

const selectUltimoMessaggioPerContatto = createSelector(
  [(state: RootState) => state.conversazioni.perContatto],
  (perContatto): Record<string, number> => {
    const map: Record<string, number> = {};
    for (const id of Object.keys(perContatto)) {
      const ts = cachedUltimoTimestampChat(
        perContatto[id as TacitusId].messaggi,
      );
      if (ts > 0) map[id] = ts;
    }
    return map;
  },
  {
    memoizeOptions: {
      resultEqualityCheck: sameShallowRecord,
    },
  },
);

const selectUltimoMessaggioPerGruppo = createSelector(
  [(state: RootState) => state.gruppi.perGruppo],
  (perGruppo): Record<string, number> => {
    const map: Record<string, number> = {};
    for (const id of Object.keys(perGruppo)) {
      const ts = cachedUltimoTimestampChat(perGruppo[id as GroupId].messaggi);
      if (ts > 0) map[id] = ts;
    }
    return map;
  },
  {
    memoizeOptions: {
      resultEqualityCheck: sameShallowRecord,
    },
  },
);

export const selectChatFissate = (state: RootState): readonly ChiaveChat[] =>
  state.chatFissate?.ordine ?? EMPTY_CHAT_FISSATE;

export const selectIsChatFissata = (
  state: RootState,
  chiave: ChiaveChat,
): boolean => selectChatFissate(state).includes(chiave);

export const selectChatArchiviate = (state: RootState): readonly ChiaveChat[] =>
  state.chatArchiviate?.chiavi ?? EMPTY_CHAT_ARCHIVIATE;

export const selectRimuoviArchivioSuMessaggio = (state: RootState): boolean =>
  state.chatArchiviate?.rimuoviAllArrivoMessaggio ?? true;

export const selectIsChatArchiviata = (
  state: RootState,
  chiave: ChiaveChat,
): boolean => selectChatArchiviate(state).includes(chiave);

export const selectArchivioAperto = (state: RootState): boolean =>
  state.navigazione?.archivioAperto ?? false;

export const selectChiamateAltriDispositivi = (state: RootState) =>
  state.chiamate.chiamateAltriDispositivi;

export const selectAssetSyncRevision = (
  state: RootState,
  assetKind: 'album' | 'file' | 'voice',
  scopeId: string,
  assetId: string,
): number =>
  state.dispositivi?.assetSyncRevision?.[
    `${assetKind}:${scopeId}:${assetId}`
  ] ?? 0;

export const selectTotalUnread = createSelector(
  [selectNonLettiPerContatto, selectNonLettiPerGruppo],
  (nonLettiContatti, nonLettiGruppi): number => {
    let count = 0;
    for (const value of Object.values(nonLettiContatti)) {
      count += value;
    }
    for (const value of Object.values(nonLettiGruppi)) {
      count += value;
    }
    return count;
  },
);

export const selectSendingAlbumScopeId = createSelector(
  [(state: RootState) => state.album.anteprime],
  (anteprime): string | undefined => {
    for (const scopeId of Object.keys(anteprime)) {
      if (anteprime[scopeId as TacitusId | GroupId]?.invio) {
        return scopeId;
      }
    }
    return undefined;
  },
);

export const selectDispositiviView = createSelector(
  [
    (state: RootState) => state.dispositivi.dispositivi,
    (state: RootState) => state.dispositivi.deviceIdLocale,
    (state: RootState) => state.dispositivi.passkey,
    (state: RootState) => state.dispositivi.revoche,
    (state: RootState) => state.dispositivi.ultimoSyncIl,
  ],
  (dispositivi, deviceIdLocale, passkey, revoche, ultimoSyncIl) => ({
    dispositivi,
    deviceIdLocale,
    passkey,
    revoche,
    ultimoSyncIl,
  }),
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
      aggiuntoIl?: number;
    };

export const selectElencoConversazioni = createSelector(
  [
    (state: RootState) => state.relazioni.intenti,
    (state: RootState) => state.relazioni.contatti,
    (state: RootState) => state.relazioni.relazioni,
    (state: RootState) => state.conversazioni.idConversazioneAttiva,
    selectNonLettiPerContatto,
    (state: RootState) => state.presenzeContatti,
    (state: RootState) => state.sessioniSicure,
  ],
  (
    intenti,
    contatti,
    relazioni,
    idConversazioneAttiva,
    nonLettiPerContatto,
    presenzeContatti,
    sessioniSicure,
  ): VoceElencoConversazioni[] => [
    ...Object.values(intenti)
      .filter(({ tacitusId }) => !contatti[tacitusId])
      .map(({ tacitusId }) => ({
        tipo: 'intento' as const,
        tacitusId,
        stato: 'in-attesa' as const,
      })),
    ...Object.values(contatti).map(contatto => {
      const tacitusId = contatto.tacitusId;
      return {
        tipo: 'conversazione' as const,
        tacitusId,
        nickname: nomeVisualizzatoContatto(contatto),
        nicknameOriginale: contatto.nickname,
        rinominato: haNicknameLocale(contatto),
        nonLetti: nonLettiPerContatto[tacitusId] ?? 0,
        attiva: idConversazioneAttiva === tacitusId,
        stato: statoContatto(
          intenti,
          relazioni,
          presenzeContatti,
          sessioniSicure,
          tacitusId,
        ),
        ...(contatto.aggiuntoIl !== undefined
          ? { aggiuntoIl: contatto.aggiuntoIl }
          : {}),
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
      return id
        ? state.conversazioni.perContatto[id]?.messaggiFissati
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
    messaggiFissati,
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
      ...(messaggiFissati !== undefined ? { messaggiFissati } : {}),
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
  creatoIl?: number;
};

export const selectInvitiGruppoRicevuti = createSelector(
  [(state: RootState) => state.gruppi.invitiRicevuti],
  inviti => Object.values(inviti),
);

const selectGruppiSommarioBase = createSelector(
  [(state: RootState) => state.gruppi.perGruppo],
  perGruppo =>
    Object.values(perGruppo).map(gruppo => ({
      groupId: gruppo.groupId,
      nome: gruppo.nome,
      creatoreId: gruppo.creatoreId,
      stato: gruppo.stato,
      nonLetti: gruppo.nonLetti,
      silenziatoFinoA: gruppo.silenziatoFinoA,
      ...(gruppo.creatoIl !== undefined ? { creatoIl: gruppo.creatoIl } : {}),
    })),
  {
    memoizeOptions: {
      resultEqualityCheck: sameShallowList,
    },
  },
);

export const selectElencoGruppi = createSelector(
  [
    selectGruppiSommarioBase,
    (state: RootState) => state.gruppi.idGruppoAttivo,
    (state: RootState) => state.gruppi.presenzePerGruppo,
    (state: RootState) => state.gruppi.prontiPerGruppo,
  ],
  (
    gruppiBase,
    idGruppoAttivo,
    presenzePerGruppo,
    prontiPerGruppo,
  ): VoceElencoGruppo[] =>
    gruppiBase.map(gruppo => ({
      groupId: gruppo.groupId,
      nome: gruppo.nome,
      creatoreId: gruppo.creatoreId,
      stato: gruppo.stato,
      nonLetti: gruppo.nonLetti,
      attiva: idGruppoAttivo === gruppo.groupId,
      onlineCount: Object.values(
        presenzePerGruppo[gruppo.groupId] ?? EMPTY_PRESENCES,
      ).filter(Boolean).length,
      pronto: prontiPerGruppo[gruppo.groupId] === true,
      silenziato: isGruppoSilenziato(gruppo),
      ...(gruppo.creatoIl !== undefined ? { creatoIl: gruppo.creatoIl } : {}),
    })),
  {
    memoizeOptions: {
      resultEqualityCheck: sameShallowList,
    },
  },
);

export type VoceChatElenco =
  | (Extract<VoceElencoConversazioni, { tipo: 'conversazione' }> & {
      chiave: ChiaveChat;
      ultimoMessaggioIl: number;
      fissata: boolean;
      archiviata?: boolean;
    })
  | (VoceElencoGruppo & {
      tipo: 'gruppo';
      chiave: ChiaveChat;
      ultimoMessaggioIl: number;
      fissata: boolean;
      archiviata?: boolean;
    });

const sameOrderedChatList = (
  left: {
    fissate: readonly VoceChatElenco[];
    recenti: readonly VoceChatElenco[];
    archiviate: readonly VoceChatElenco[];
  },
  right: {
    fissate: readonly VoceChatElenco[];
    recenti: readonly VoceChatElenco[];
    archiviate: readonly VoceChatElenco[];
  },
): boolean =>
  sameShallowList(left.fissate, right.fissate) &&
  sameShallowList(left.recenti, right.recenti) &&
  sameShallowList(left.archiviate, right.archiviate);

export const selectElencoChatOrdinato = createSelector(
  [
    selectElencoGruppi,
    selectElencoConversazioni,
    selectUltimoMessaggioPerGruppo,
    selectUltimoMessaggioPerContatto,
    selectChatFissate,
    selectChatArchiviate,
  ],
  (
    gruppi,
    conversazioni,
    ultimoPerGruppo,
    ultimoPerContatto,
    chatFissate,
    chatArchiviate,
  ): {
    fissate: VoceChatElenco[];
    recenti: VoceChatElenco[];
    archiviate: VoceChatElenco[];
  } => {
    const pinnedSet = new Set<ChiaveChat>(chatFissate);
    const archivedSet = new Set<ChiaveChat>(chatArchiviate);
    const voci: VoceChatElenco[] = [
      ...gruppi.map(gruppo => {
        const chiave = chiaveChatGruppo(gruppo.groupId);
        const archiviata = archivedSet.has(chiave);
        return {
          ...gruppo,
          tipo: 'gruppo' as const,
          chiave,
          ultimoMessaggioIl: Math.max(
            ultimoPerGruppo[gruppo.groupId] ?? 0,
            gruppo.creatoIl ?? 0,
          ),
          fissata: pinnedSet.has(chiave) && !archiviata,
          archiviata,
        };
      }),
      ...conversazioni
        .filter(
          (
            voce,
          ): voce is Extract<
            VoceElencoConversazioni,
            { tipo: 'conversazione' }
          > => voce.tipo === 'conversazione',
        )
        .map(conv => {
          const chiave = chiaveChatContatto(conv.tacitusId);
          const archiviata = archivedSet.has(chiave);
          return {
            ...conv,
            chiave,
            ultimoMessaggioIl: Math.max(
              ultimoPerContatto[conv.tacitusId] ?? 0,
              conv.aggiuntoIl ?? 0,
            ),
            fissata: pinnedSet.has(chiave) && !archiviata,
            archiviata,
          };
        }),
    ];
    return ordinaVociChat(voci, chatFissate, chatArchiviate);
  },
  {
    memoizeOptions: {
      resultEqualityCheck: sameOrderedChatList,
    },
  },
);

export type RiepilogoArchivio = {
  count: number;
  anteprimaNomi: string[];
  nonLettiTotali: number;
  tuttiNonLettiSilenziati: boolean;
};

const sameRiepilogoArchivio = (
  left: RiepilogoArchivio,
  right: RiepilogoArchivio,
): boolean =>
  left.count === right.count &&
  left.nonLettiTotali === right.nonLettiTotali &&
  left.tuttiNonLettiSilenziati === right.tuttiNonLettiSilenziati &&
  left.anteprimaNomi.length === right.anteprimaNomi.length &&
  left.anteprimaNomi.every((name, idx) => name === right.anteprimaNomi[idx]);

export const selectRiepilogoArchivio = createSelector(
  [selectElencoChatOrdinato, selectRimuoviArchivioSuMessaggio],
  ({ archiviate }, rimuoviAllArrivoMessaggio): RiepilogoArchivio => {
    let nonLettiTotali = 0;
    let hasUnsilencedUnread = false;
    const anteprimaNomi: string[] = [];

    for (const voce of archiviate) {
      if (anteprimaNomi.length < MAX_ANTEPRIMA_NOMI_ARCHIVIO) {
        anteprimaNomi.push(voce.tipo === 'gruppo' ? voce.nome : voce.nickname);
      }
      if (voce.nonLetti > 0) {
        nonLettiTotali += voce.nonLetti;
        const isSilenced =
          !rimuoviAllArrivoMessaggio ||
          (voce.tipo === 'gruppo' && voce.silenziato);
        if (!isSilenced) {
          hasUnsilencedUnread = true;
        }
      }
    }

    return {
      count: archiviate.length,
      anteprimaNomi,
      nonLettiTotali,
      tuttiNonLettiSilenziati: nonLettiTotali > 0 && !hasUnsilencedUnread,
    };
  },
  {
    memoizeOptions: {
      resultEqualityCheck: sameRiepilogoArchivio,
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
      return id ? state.gruppi.perGruppo[id]?.ruoli : undefined;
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
      return id ? state.gruppi.perGruppo[id]?.messaggiFissati : undefined;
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
    ruoli,
    certificatoMembro,
    membri,
    invitatiInAttesa,
    revoche,
    messaggi,
    nonLetti,
    rispostaInCorso,
    reazioniNonLette,
    messaggiFissati,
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
      ...(ruoli ? { ruoli } : {}),
      certificatoMembro,
      membri,
      invitatiInAttesa,
      revoche,
      messaggi,
      nonLetti,
      ...(rispostaInCorso !== undefined ? { rispostaInCorso } : {}),
      ...(reazioniNonLette !== undefined ? { reazioniNonLette } : {}),
      ...(messaggiFissati !== undefined ? { messaggiFissati } : {}),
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
      sonoCreatore: ownId !== undefined && proprietarioGruppo(gruppo) === ownId,
    };
  },
);

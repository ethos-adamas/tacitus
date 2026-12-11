import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type {
  CertificatoMembroGruppo,
  GroupId,
  Gruppo,
  InvitoGruppoInviato,
  InvitoGruppoRicevuto,
  MembroGruppo,
  MessaggioGruppo,
  MuteGruppo,
  RevocaGruppo,
  StatoGruppo,
} from '../../domain/gruppi';
import {
  accodaReazioneNonLetta,
  applicaReazione,
  rimuoviReazioneNonLetta,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import { unisciMessaggiCronologici } from '../../domain/mergeIdentita';
import type { TacitusId } from '../../domain/tacitusId';
import { conversazioneSelezionata } from './conversazioniSlice';
import {
  contattoBloccato,
  erroreGruppoRelayRicevuto,
  gruppoSciolto,
  gruppoSelezionato,
  messaggiSalvatiSelezionati,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoAnnullatoRicevuto,
  invitoGruppoRicevuto,
  invitoGruppoRifiutatoRicevuto,
  membroGruppoOfflineRicevuto,
  membroGruppoOnlineRicevuto,
  membroGruppoRimosso,
  membroGruppoUscitoRicevuto,
  messaggioGruppoInviato,
  messaggioGruppoNonInviato,
  messaggioGruppoRicevuto,
  reazioneGruppoApplicata,
  relayConnesso,
  relayDisconnesso,
  sessioniGruppoRipristinate,
  statoGruppoApplicato,
} from './eventi';

export type GruppiState = {
  perGruppo: Record<GroupId, Gruppo>;
  invitiRicevuti: Record<GroupId, InvitoGruppoRicevuto>;
  invitiInAccettazione: Record<GroupId, InvitoGruppoRicevuto>;
  idGruppoAttivo?: GroupId;
  presenzePerGruppo: Record<GroupId, Record<TacitusId, boolean>>;
  dispositiviOnlinePerMembro: Record<GroupId, Record<TacitusId, string[]>>;
  prontiPerGruppo: Record<GroupId, boolean>;
};

const initialState: GruppiState = {
  perGruppo: {},
  invitiRicevuti: {},
  invitiInAccettazione: {},
  presenzePerGruppo: {},
  dispositiviOnlinePerMembro: {},
  prontiPerGruppo: {},
};

const resetVolatileState = (state: GruppiState) => {
  state.presenzePerGruppo = {};
  state.dispositiviOnlinePerMembro = {};
  state.invitiRicevuti = {};
  state.invitiInAccettazione = {};
};

const isRevokedMember = (
  revoche: Record<TacitusId, RevocaGruppo>,
  tacitusId: TacitusId,
  epoca: number,
): boolean => {
  const revoca = revoche[tacitusId];
  return revoca !== undefined && revoca.epoca >= epoca;
};

const clearActiveSessionState = (state: GruppiState, groupId: GroupId) => {
  delete state.presenzePerGruppo[groupId];
  delete state.dispositiviOnlinePerMembro[groupId];
  delete state.prontiPerGruppo[groupId];
  if (state.perGruppo[groupId]) {
    delete state.perGruppo[groupId].rispostaInCorso;
  }
};

const gruppiSlice = createSlice({
  name: 'gruppi',
  initialState,
  reducers: {
    gruppiCaricati: (
      _state,
      { payload }: PayloadAction<Pick<GruppiState, 'perGruppo'>>,
    ): GruppiState => ({
      perGruppo: payload.perGruppo,
      invitiRicevuti: {},
      invitiInAccettazione: {},
      idGruppoAttivo: undefined,
      presenzePerGruppo: {},
      dispositiviOnlinePerMembro: {},
      prontiPerGruppo: {},
    }),
    bozzaGruppoAggiornata: (
      state,
      { payload }: PayloadAction<{ groupId: GroupId; bozza: string }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo || gruppo.stato !== 'attivo') return;
      gruppo.bozza = payload.bozza;
    },
    rispostaGruppoImpostata: (
      state,
      {
        payload,
      }: PayloadAction<{
        groupId: GroupId;
        rispostaA?: RiferimentoRisposta;
      }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo || gruppo.stato !== 'attivo') return;
      if (payload.rispostaA) {
        gruppo.rispostaInCorso = payload.rispostaA;
      } else {
        delete gruppo.rispostaInCorso;
      }
    },
    reazioneGruppoNonLettaVisitata: (
      state,
      { payload }: PayloadAction<{ groupId: GroupId; messageId: string }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo) return;
      rimuoviReazioneNonLetta(gruppo, payload.messageId);
    },
    gruppoCreato: (state, { payload }: PayloadAction<Gruppo>) => {
      state.perGruppo[payload.groupId] = payload;
    },
    invitoGruppoInviatoLocale: (
      state,
      {
        payload,
      }: PayloadAction<{
        groupId: GroupId;
        invito: InvitoGruppoInviato;
        epocaCorrente: number;
      }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo || gruppo.stato !== 'attivo') return;
      gruppo.invitatiInAttesa[payload.invito.tacitusId] = payload.invito;
      gruppo.epocaCorrente = Math.max(
        gruppo.epocaCorrente,
        payload.epocaCorrente,
      );
    },
    invitoGruppoAnnullatoLocalmente: (
      state,
      { payload }: PayloadAction<{ groupId: GroupId; targetId: TacitusId }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo) return;
      delete gruppo.invitatiInAttesa[payload.targetId];
    },
    invitoGruppoAccettazioneInviata: (
      state,
      { payload: groupId }: PayloadAction<GroupId>,
    ) => {
      const invito = state.invitiRicevuti[groupId];
      if (!invito) return;
      state.invitiInAccettazione[groupId] = invito;
      delete state.invitiRicevuti[groupId];
    },
    invitoGruppoRifiutatoLocalmente: (
      state,
      { payload: groupId }: PayloadAction<GroupId>,
    ) => {
      delete state.invitiRicevuti[groupId];
      delete state.invitiInAccettazione[groupId];
    },
    membroGruppoRimossoLocalmente: (
      state,
      {
        payload,
      }: PayloadAction<{
        groupId: GroupId;
        targetId: TacitusId;
        epoca: number;
        firma: string;
      }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo) return;
      gruppo.epocaCorrente = Math.max(gruppo.epocaCorrente, payload.epoca);
      gruppo.revoche[payload.targetId] = {
        targetId: payload.targetId,
        epoca: payload.epoca,
        firma: payload.firma,
      };
      if (
        gruppo.membri[payload.targetId] &&
        gruppo.membri[payload.targetId].epoca <= payload.epoca
      ) {
        delete gruppo.membri[payload.targetId];
      }
      if (
        gruppo.invitatiInAttesa[payload.targetId] &&
        gruppo.invitatiInAttesa[payload.targetId].epoca <= payload.epoca
      ) {
        delete gruppo.invitatiInAttesa[payload.targetId];
      }
      if (state.presenzePerGruppo[payload.groupId]) {
        delete state.presenzePerGruppo[payload.groupId][payload.targetId];
      }
      if (state.dispositiviOnlinePerMembro[payload.groupId]) {
        delete state.dispositiviOnlinePerMembro[payload.groupId][
          payload.targetId
        ];
      }
    },
    gruppoEliminatoLocalmente: (
      state,
      { payload: groupId }: PayloadAction<GroupId>,
    ) => {
      delete state.perGruppo[groupId];
      clearActiveSessionState(state, groupId);
      if (state.idGruppoAttivo === groupId) {
        state.idGruppoAttivo = undefined;
      }
    },
    gruppoStatoCambiato: (
      state,
      { payload }: PayloadAction<{ groupId: GroupId; stato: StatoGruppo }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo) return;
      gruppo.stato = payload.stato;
      if (payload.stato !== 'attivo') {
        clearActiveSessionState(state, payload.groupId);
      }
    },
    prontezzaGruppoCambiata: (
      state,
      { payload }: PayloadAction<{ groupId: GroupId; pronto: boolean }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo || gruppo.stato !== 'attivo') {
        delete state.prontiPerGruppo[payload.groupId];
        return;
      }
      state.prontiPerGruppo[payload.groupId] = payload.pronto;
    },
    muteGruppoAggiornato: (
      state,
      {
        payload,
      }: PayloadAction<{
        groupId: GroupId;
        silenziatoFinoA?: MuteGruppo;
        notificaMenzioniQuandoSilenziato?: boolean;
      }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo) return;
      if (payload.silenziatoFinoA === undefined) {
        delete gruppo.silenziatoFinoA;
      } else {
        gruppo.silenziatoFinoA = payload.silenziatoFinoA;
      }
      if (payload.notificaMenzioniQuandoSilenziato !== undefined) {
        gruppo.notificaMenzioniQuandoSilenziato =
          payload.notificaMenzioniQuandoSilenziato;
      }
    },
    gruppoSincronizzatoUnito: (
      state,
      {
        payload,
      }: PayloadAction<{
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
        silenziatoFinoA?: MuteGruppo | null;
        notificaMenzioniQuandoSilenziato?: boolean;
        incrementaNonLetti?: boolean;
      }>,
    ) => {
      const hasValidCertificate = (cert?: CertificatoMembroGruppo): boolean =>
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
      const safeEpoch = (value?: number): number | undefined =>
        value !== undefined && Number.isSafeInteger(value) && value >= 1
          ? value
          : undefined;
      let gruppo = state.perGruppo[payload.groupId];
      if (!gruppo) {
        const requestedStato = payload.autorevole
          ? (payload.stato ?? 'rimosso')
          : 'rimosso';
        const certValid = hasValidCertificate(payload.certificatoMembro);
        const effectiveStato: StatoGruppo =
          requestedStato === 'attivo' && !certValid
            ? 'rimosso'
            : requestedStato;
        gruppo = {
          groupId: payload.groupId,
          nome: payload.nome,
          creatoreId: payload.creatoreId,
          certificatoMembro:
            certValid && payload.certificatoMembro
              ? payload.certificatoMembro
              : canonicalArchivedCertificate(payload.certificatoMembro),
          stato: effectiveStato,
          epocaCorrente: safeEpoch(payload.epocaCorrente) ?? 1,
          membri: payload.membri ?? {},
          invitatiInAttesa: payload.invitatiInAttesa ?? {},
          revoche: payload.revoche ?? {},
          messaggi: [],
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
        };
        state.perGruppo[payload.groupId] = gruppo;
        if (effectiveStato === 'attivo' && payload.presenze) {
          state.presenzePerGruppo[payload.groupId] = { ...payload.presenze };
        }
      } else if (payload.autorevole) {
        gruppo.nome = payload.nome;
        const nextCert = payload.certificatoMembro ?? gruppo.certificatoMembro;
        const nextCertValid = hasValidCertificate(nextCert);
        if (payload.stato !== undefined) {
          const nextStato: StatoGruppo =
            payload.stato === 'attivo' && !nextCertValid
              ? 'rimosso'
              : payload.stato;
          gruppo.stato = nextStato;
          if (nextStato !== 'attivo') {
            clearActiveSessionState(state, payload.groupId);
          }
        }
        const incomingEpoch = safeEpoch(payload.epocaCorrente);
        if (incomingEpoch !== undefined) {
          gruppo.epocaCorrente = Math.max(gruppo.epocaCorrente, incomingEpoch);
        }
        if (payload.certificatoMembro) {
          if (hasValidCertificate(payload.certificatoMembro)) {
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
          state.presenzePerGruppo[payload.groupId] = { ...payload.presenze };
        }
      } else if (payload.silenziatoFinoA != null && !gruppo.silenziatoFinoA) {
        gruppo.silenziatoFinoA = payload.silenziatoFinoA;
      }
      const existingIds = new Set(gruppo.messaggi.map(m => m.id));
      const { uniti } = unisciMessaggiCronologici(
        gruppo.messaggi,
        payload.messaggi,
      );
      gruppo.messaggi = uniti;
      if (
        payload.incrementaNonLetti &&
        state.idGruppoAttivo !== payload.groupId
      ) {
        const nuoviRicevuti = payload.messaggi.filter(
          m => m.direzione === 'ricevuto' && !existingIds.has(m.id),
        ).length;
        if (nuoviRicevuti > 0) {
          gruppo.nonLetti += nuoviRicevuti;
        }
      }
    },
    presenzeGruppiAzzerate: state => {
      state.presenzePerGruppo = {};
      state.dispositiviOnlinePerMembro = {};
    },
    letturaGruppoSincronizzata: (
      state,
      { payload }: PayloadAction<{ groupId: GroupId; lettoFinoA: number }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo) return;
      const ricevutiDopo = gruppo.messaggi.filter(
        m => m.direzione === 'ricevuto' && m.creatoIl > payload.lettoFinoA,
      ).length;
      gruppo.nonLetti = Math.min(gruppo.nonLetti, ricevutiDopo);
      if (gruppo.nonLetti === 0) {
        delete gruppo.reazioniNonLette;
      }
    },
    muteGruppoSincronizzatoApplicato: (
      state,
      {
        payload,
      }: PayloadAction<{
        groupId: GroupId;
        silenziatoFinoA?: MuteGruppo;
        notificaMenzioniQuandoSilenziato?: boolean;
      }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo) return;
      if (payload.silenziatoFinoA === undefined) {
        delete gruppo.silenziatoFinoA;
      } else {
        gruppo.silenziatoFinoA = payload.silenziatoFinoA;
      }
      if (payload.notificaMenzioniQuandoSilenziato !== undefined) {
        gruppo.notificaMenzioniQuandoSilenziato =
          payload.notificaMenzioniQuandoSilenziato;
      }
    },
    reazioneGruppoSincronizzataApplicata: (
      state,
      {
        payload,
      }: PayloadAction<{
        groupId: GroupId;
        targetMessageId: string;
        autoreId: TacitusId;
        emoji: string | null;
      }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (!gruppo) return;
      const { messaggi } = applicaReazione(
        gruppo.messaggi,
        payload.targetMessageId,
        payload.autoreId,
        payload.emoji,
      );
      gruppo.messaggi = messaggi;
    },
    membroGruppoNicknameAggiornato: (
      state,
      {
        payload,
      }: PayloadAction<{
        groupId: GroupId;
        tacitusId: TacitusId;
        nickname: string;
      }>,
    ) => {
      const gruppo = state.perGruppo[payload.groupId];
      if (gruppo) {
        const membro = gruppo.membri[payload.tacitusId];
        if (membro) {
          membro.nickname = payload.nickname;
        }
        const invitoInAttesa = gruppo.invitatiInAttesa[payload.tacitusId];
        if (invitoInAttesa) {
          invitoInAttesa.nickname = payload.nickname;
        }
        if (
          gruppo.creatoreId === payload.tacitusId &&
          (gruppo.stato === 'attivo' ||
            gruppo.certificatoMembro.creatoreNickname !== '')
        ) {
          if (!gruppo.certificatoMembro.creatoreIdentityNickname) {
            gruppo.certificatoMembro.creatoreIdentityNickname =
              gruppo.certificatoMembro.creatoreNickname;
          }
          gruppo.certificatoMembro.creatoreNickname = payload.nickname;
        }
      }
      const invitoRicevutoItem = state.invitiRicevuti[payload.groupId];
      if (
        invitoRicevutoItem &&
        invitoRicevutoItem.creatoreId === payload.tacitusId
      ) {
        if (!invitoRicevutoItem.creatoreIdentityNickname) {
          invitoRicevutoItem.creatoreIdentityNickname =
            invitoRicevutoItem.creatoreNickname;
        }
        invitoRicevutoItem.creatoreNickname = payload.nickname;
      }
      const invitoInAcc = state.invitiInAccettazione[payload.groupId];
      if (invitoInAcc && invitoInAcc.creatoreId === payload.tacitusId) {
        if (!invitoInAcc.creatoreIdentityNickname) {
          invitoInAcc.creatoreIdentityNickname = invitoInAcc.creatoreNickname;
        }
        invitoInAcc.creatoreNickname = payload.nickname;
      }
    },
    nicknameProprioInGruppiAggiornato: (
      state,
      { payload }: PayloadAction<{ tacitusId: TacitusId; nickname: string }>,
    ) => {
      Object.values(state.perGruppo).forEach(gruppo => {
        const membro = gruppo.membri[payload.tacitusId];
        if (membro) {
          membro.nickname = payload.nickname;
        }
        if (
          gruppo.creatoreId === payload.tacitusId &&
          (gruppo.stato === 'attivo' ||
            gruppo.certificatoMembro.creatoreNickname !== '')
        ) {
          if (!gruppo.certificatoMembro.creatoreIdentityNickname) {
            gruppo.certificatoMembro.creatoreIdentityNickname =
              gruppo.certificatoMembro.creatoreNickname;
          }
          gruppo.certificatoMembro.creatoreNickname = payload.nickname;
        }
      });
    },
  },
  extraReducers: builder => {
    builder
      .addCase(gruppoSelezionato, (state, { payload }) => {
        if (payload && !state.perGruppo[payload]) return;
        state.idGruppoAttivo = payload;
        if (payload) state.perGruppo[payload].nonLetti = 0;
      })
      .addCase(conversazioneSelezionata, (state, { payload }) => {
        if (payload !== undefined) {
          state.idGruppoAttivo = undefined;
        }
      })
      .addCase(messaggiSalvatiSelezionati, (state, { payload }) => {
        if (payload) {
          state.idGruppoAttivo = undefined;
        }
      })
      .addCase(invitoGruppoRicevuto, (state, { payload }) => {
        const existing = state.perGruppo[payload.groupId];
        if (existing?.stato === 'eliminato') return;
        if (existing && existing.certificatoMembro.epoca >= payload.epoca) {
          return;
        }
        state.invitiRicevuti[payload.groupId] = payload;
      })
      .addCase(invitoGruppoAnnullatoRicevuto, (state, { payload }) => {
        const gruppo = state.perGruppo[payload.groupId];
        if (gruppo?.invitatiInAttesa[payload.targetId]) {
          delete gruppo.invitatiInAttesa[payload.targetId];
          return;
        }
        delete state.invitiRicevuti[payload.groupId];
        delete state.invitiInAccettazione[payload.groupId];
      })
      .addCase(invitoGruppoAccettatoRicevuto, (state, { payload }) => {
        const gruppo = state.perGruppo[payload.groupId];
        if (!gruppo || gruppo.stato !== 'attivo') return;
        if (isRevokedMember(gruppo.revoche, payload.targetId, payload.epoca)) {
          return;
        }
        const pending = gruppo.invitatiInAttesa[payload.targetId];
        const nickname =
          pending?.nickname ?? gruppo.membri[payload.targetId]?.nickname;
        if (pending && pending.epoca <= payload.epoca) {
          delete gruppo.invitatiInAttesa[payload.targetId];
        }
        if (nickname) {
          gruppo.membri[payload.targetId] = {
            tacitusId: payload.targetId,
            nickname,
            epoca: Math.max(
              gruppo.membri[payload.targetId]?.epoca ?? 0,
              payload.epoca,
            ),
          };
        }
      })
      .addCase(invitoGruppoRifiutatoRicevuto, (state, { payload }) => {
        if (payload.richiesta) {
          delete state.invitiRicevuti[payload.groupId];
          delete state.invitiInAccettazione[payload.groupId];
        }
        const gruppo = state.perGruppo[payload.groupId];
        if (gruppo) {
          delete gruppo.invitatiInAttesa[payload.targetId];
        }
      })
      .addCase(statoGruppoApplicato, (state, { payload }) => {
        const pendingInvite = state.invitiInAccettazione[payload.groupId];
        delete state.invitiInAccettazione[payload.groupId];
        delete state.invitiRicevuti[payload.groupId];
        const existing = state.perGruppo[payload.groupId];
        if (!existing && !pendingInvite) return;
        if (existing?.stato === 'eliminato') return;
        if (!pendingInvite && existing?.stato !== 'attivo') return;

        const expectedCreatorId = pendingInvite
          ? pendingInvite.creatoreId
          : existing!.creatoreId;
        const expectedNome = pendingInvite
          ? pendingInvite.nome
          : existing!.nome;
        if (
          payload.creatoreId !== expectedCreatorId ||
          payload.nome !== expectedNome
        ) {
          return;
        }

        const certificatoMembro = pendingInvite
          ? {
              creatoreNickname: pendingInvite.creatoreNickname,
              ...(pendingInvite.creatoreIdentityNickname
                ? {
                    creatoreIdentityNickname:
                      pendingInvite.creatoreIdentityNickname,
                  }
                : {}),
              creatorePublicKey: pendingInvite.creatorePublicKey,
              epoca: pendingInvite.epoca,
              firma: pendingInvite.firma,
            }
          : existing!.certificatoMembro;

        const mergedRevoche: Record<TacitusId, RevocaGruppo> = {
          ...(existing?.revoche ?? {}),
        };
        for (const revoca of payload.revoche) {
          const prev = mergedRevoche[revoca.targetId];
          if (!prev || revoca.epoca > prev.epoca) {
            mergedRevoche[revoca.targetId] = revoca;
          }
        }

        const nextMembri: Record<TacitusId, MembroGruppo> = {};
        if (!payload.membriAutoritativi && existing) {
          Object.values(existing.membri).forEach(membro => {
            if (
              !isRevokedMember(mergedRevoche, membro.tacitusId, membro.epoca)
            ) {
              nextMembri[membro.tacitusId] = membro;
            }
          });
        }
        const presenze: Record<TacitusId, boolean> = {};
        const dispositiviPerMembro: Record<TacitusId, string[]> = {};
        for (const membro of payload.membri) {
          if (isRevokedMember(mergedRevoche, membro.tacitusId, membro.epoca)) {
            continue;
          }
          nextMembri[membro.tacitusId] = {
            tacitusId: membro.tacitusId,
            nickname: membro.nickname,
            epoca: Math.max(
              nextMembri[membro.tacitusId]?.epoca ?? 0,
              membro.epoca,
            ),
          };
          const online = membro.online ?? true;
          presenze[membro.tacitusId] = online;
          dispositiviPerMembro[membro.tacitusId] = online
            ? membro.deviceIds && membro.deviceIds.length > 0
              ? Array.from(new Set(membro.deviceIds))
              : ['legacy']
            : [];
        }

        const nextInvitati: Record<TacitusId, InvitoGruppoInviato> = {};
        if (existing) {
          Object.values(existing.invitatiInAttesa).forEach(invito => {
            const added = nextMembri[invito.tacitusId];
            if (added && added.epoca >= invito.epoca) return;
            if (
              isRevokedMember(mergedRevoche, invito.tacitusId, invito.epoca)
            ) {
              return;
            }
            nextInvitati[invito.tacitusId] = invito;
          });
        }

        const maxRevokedEpoch = Object.values(mergedRevoche).reduce(
          (max, rev) => Math.max(max, rev.epoca),
          0,
        );

        state.perGruppo[payload.groupId] = {
          groupId: payload.groupId,
          nome: payload.nome,
          creatoreId: payload.creatoreId,
          stato: 'attivo',
          epocaCorrente: Math.max(
            existing?.epocaCorrente ?? 1,
            certificatoMembro.epoca,
            maxRevokedEpoch,
          ),
          certificatoMembro,
          membri: nextMembri,
          invitatiInAttesa: nextInvitati,
          revoche: mergedRevoche,
          messaggi: existing?.messaggi ?? [],
          bozza: existing?.bozza ?? '',
          nonLetti: existing?.nonLetti ?? 0,
          ...(existing?.rispostaInCorso
            ? { rispostaInCorso: existing.rispostaInCorso }
            : {}),
          ...(existing?.reazioniNonLette?.length
            ? { reazioniNonLette: existing.reazioniNonLette }
            : {}),
        };
        state.presenzePerGruppo[payload.groupId] = presenze;
        state.dispositiviOnlinePerMembro[payload.groupId] =
          dispositiviPerMembro;
      })
      .addCase(membroGruppoOnlineRicevuto, (state, { payload }) => {
        const gruppo = state.perGruppo[payload.groupId];
        if (!gruppo || gruppo.stato !== 'attivo') return;
        if (
          isRevokedMember(
            gruppo.revoche,
            payload.membro.tacitusId,
            payload.membro.epoca,
          )
        ) {
          return;
        }
        gruppo.membri[payload.membro.tacitusId] = {
          tacitusId: payload.membro.tacitusId,
          nickname: payload.membro.nickname,
          epoca: Math.max(
            gruppo.membri[payload.membro.tacitusId]?.epoca ?? 0,
            payload.membro.epoca,
          ),
        };
        const pending = gruppo.invitatiInAttesa[payload.membro.tacitusId];
        if (pending && pending.epoca <= payload.membro.epoca) {
          delete gruppo.invitatiInAttesa[payload.membro.tacitusId];
        }
        state.presenzePerGruppo[payload.groupId] ??= {};
        state.presenzePerGruppo[payload.groupId][payload.membro.tacitusId] =
          true;
        state.dispositiviOnlinePerMembro[payload.groupId] ??= {};
        const devicesMap = state.dispositiviOnlinePerMembro[payload.groupId];
        if (payload.deviceIds !== undefined) {
          devicesMap[payload.membro.tacitusId] =
            payload.deviceIds.length > 0
              ? Array.from(new Set(payload.deviceIds))
              : ['legacy'];
        } else if (payload.deviceId) {
          const prev = (devicesMap[payload.membro.tacitusId] ?? []).filter(
            id => id !== 'legacy',
          );
          if (!prev.includes(payload.deviceId)) {
            devicesMap[payload.membro.tacitusId] = [...prev, payload.deviceId];
          }
        } else if (!devicesMap[payload.membro.tacitusId]?.length) {
          devicesMap[payload.membro.tacitusId] = ['legacy'];
        }
      })
      .addCase(membroGruppoOfflineRicevuto, (state, { payload }) => {
        const devicesMap = state.dispositiviOnlinePerMembro[payload.groupId];
        if (devicesMap) {
          if (payload.deviceIds !== undefined) {
            devicesMap[payload.tacitusId] = Array.from(
              new Set(payload.deviceIds),
            );
          } else if (payload.deviceId) {
            devicesMap[payload.tacitusId] = (
              devicesMap[payload.tacitusId] ?? []
            ).filter(id => id !== payload.deviceId);
          } else {
            delete devicesMap[payload.tacitusId];
          }
        }
        const remainingCount = devicesMap?.[payload.tacitusId]?.length ?? 0;
        const stillOnline =
          payload.online ??
          (payload.deviceIds !== undefined
            ? payload.deviceIds.length > 0
            : payload.deviceId !== undefined
              ? remainingCount > 0
              : false);
        if (stillOnline) {
          state.presenzePerGruppo[payload.groupId] ??= {};
          state.presenzePerGruppo[payload.groupId][payload.tacitusId] = true;
        } else if (state.presenzePerGruppo[payload.groupId]) {
          delete state.presenzePerGruppo[payload.groupId][payload.tacitusId];
        }
      })
      .addCase(membroGruppoUscitoRicevuto, (state, { payload }) => {
        const gruppo = state.perGruppo[payload.groupId];
        if (!gruppo) return;
        delete gruppo.membri[payload.tacitusId];
        if (state.presenzePerGruppo[payload.groupId]) {
          delete state.presenzePerGruppo[payload.groupId][payload.tacitusId];
        }
        if (state.dispositiviOnlinePerMembro[payload.groupId]) {
          delete state.dispositiviOnlinePerMembro[payload.groupId][
            payload.tacitusId
          ];
        }
      })
      .addCase(membroGruppoRimosso, (state, { payload }) => {
        const gruppo = state.perGruppo[payload.groupId];
        if (!gruppo) return;
        const existingRev = gruppo.revoche[payload.targetId];
        if (!existingRev || payload.epoca > existingRev.epoca) {
          gruppo.revoche[payload.targetId] = {
            targetId: payload.targetId,
            epoca: payload.epoca,
            firma: payload.firma,
          };
        }
        gruppo.epocaCorrente = Math.max(gruppo.epocaCorrente, payload.epoca);
        if (
          gruppo.membri[payload.targetId] &&
          gruppo.membri[payload.targetId].epoca <= payload.epoca
        ) {
          delete gruppo.membri[payload.targetId];
        }
        if (
          gruppo.invitatiInAttesa[payload.targetId] &&
          gruppo.invitatiInAttesa[payload.targetId].epoca <= payload.epoca
        ) {
          delete gruppo.invitatiInAttesa[payload.targetId];
        }
        if (state.presenzePerGruppo[payload.groupId]) {
          delete state.presenzePerGruppo[payload.groupId][payload.targetId];
        }
        if (state.dispositiviOnlinePerMembro[payload.groupId]) {
          delete state.dispositiviOnlinePerMembro[payload.groupId][
            payload.targetId
          ];
        }
        if (
          payload.targetId === payload.proprioTacitusId &&
          gruppo.certificatoMembro.epoca <= payload.epoca
        ) {
          gruppo.stato = 'rimosso';
          clearActiveSessionState(state, payload.groupId);
        }
      })
      .addCase(gruppoSciolto, (state, { payload: groupId }) => {
        const gruppo = state.perGruppo[groupId];
        if (!gruppo) return;
        gruppo.stato = 'eliminato';
        clearActiveSessionState(state, groupId);
      })
      .addCase(messaggioGruppoRicevuto, (state, { payload }) => {
        const gruppo = state.perGruppo[payload.groupId];
        if (!gruppo || gruppo.stato !== 'attivo') return;
        if (gruppo.messaggi.some(({ id }) => id === payload.messaggio.id)) {
          return;
        }
        gruppo.messaggi.push(payload.messaggio);
        if (
          payload.messaggio.direzione === 'ricevuto' &&
          state.idGruppoAttivo !== payload.groupId
        ) {
          gruppo.nonLetti += 1;
        }
      })
      .addCase(messaggioGruppoInviato, (state, { payload }) => {
        const gruppo = state.perGruppo[payload.groupId];
        if (!gruppo || gruppo.stato !== 'attivo') return;
        if (!gruppo.messaggi.some(({ id }) => id === payload.messaggio.id)) {
          gruppo.messaggi.push(payload.messaggio);
        }
        if (!payload.messaggio.album && !payload.messaggio.file) {
          gruppo.bozza = '';
          delete gruppo.rispostaInCorso;
        }
      })
      .addCase(messaggioGruppoNonInviato, (state, { payload }) => {
        const gruppo = state.perGruppo[payload.groupId];
        if (!gruppo || gruppo.stato !== 'attivo') return;
        const removed = gruppo.messaggi.find(
          messaggio => messaggio.id === payload.messageId,
        );
        gruppo.messaggi = gruppo.messaggi.filter(
          messaggio => messaggio.id !== payload.messageId,
        );
        if (gruppo.bozza === '') {
          gruppo.bozza = payload.testo;
        }
        const risposta = payload.rispostaA ?? removed?.rispostaA;
        if (risposta && !gruppo.rispostaInCorso) {
          gruppo.rispostaInCorso = risposta;
        }
      })
      .addCase(reazioneGruppoApplicata, (state, { payload }) => {
        const gruppo = state.perGruppo[payload.groupId];
        if (!gruppo || gruppo.stato !== 'attivo') return;
        const { direzione: appliedDirection, messaggi } = applicaReazione(
          gruppo.messaggi,
          payload.targetMessageId,
          payload.autoreId,
          payload.emoji,
        );
        gruppo.messaggi = messaggi;
        if (
          appliedDirection !== 'inviato' ||
          !payload.ricevuta ||
          payload.emoji === null
        ) {
          return;
        }
        const attivo = state.idGruppoAttivo === payload.groupId;
        if (!attivo) {
          gruppo.nonLetti += 1;
        }
        if (!(attivo && payload.vistaInTempoReale)) {
          accodaReazioneNonLetta(gruppo, payload.targetMessageId);
        }
      })
      .addCase(sessioniGruppoRipristinate, (state, { payload }) => {
        payload.forEach(groupId => {
          const gruppo = state.perGruppo[groupId];
          if (gruppo && gruppo.stato === 'attivo') {
            state.prontiPerGruppo[groupId] = true;
          }
        });
      })
      .addCase(erroreGruppoRelayRicevuto, (state, { payload }) => {
        const gruppo = state.perGruppo[payload.groupId];
        if (payload.codice === 'group_member_revoked') {
          if (
            payload.azione === 'join' ||
            payload.azione === 'invite-respond'
          ) {
            if (gruppo) {
              gruppo.stato = 'rimosso';
              clearActiveSessionState(state, payload.groupId);
            }
            delete state.invitiInAccettazione[payload.groupId];
            delete state.invitiRicevuti[payload.groupId];
          } else if (
            payload.azione === 'invite-send' &&
            payload.targetId &&
            gruppo
          ) {
            delete gruppo.invitatiInAttesa[payload.targetId];
          }
          return;
        }
        if (payload.codice === 'group_dissolved') {
          if (gruppo) {
            gruppo.stato = 'eliminato';
            clearActiveSessionState(state, payload.groupId);
          }
          delete state.invitiInAccettazione[payload.groupId];
          delete state.invitiRicevuti[payload.groupId];
          return;
        }
        if (payload.azione === 'invite-respond') {
          const pending = state.invitiInAccettazione[payload.groupId];
          delete state.invitiInAccettazione[payload.groupId];
          if (payload.codice === 'too_many_groups' && pending) {
            state.invitiRicevuti[payload.groupId] = pending;
          } else if (payload.codice === 'group_unavailable') {
            delete state.invitiRicevuti[payload.groupId];
          }
          return;
        }
        if (
          payload.azione === 'invite-send' &&
          payload.targetId &&
          gruppo &&
          (payload.codice === 'contact_unavailable' ||
            payload.codice === 'too_many_groups' ||
            payload.codice === 'invalid_request')
        ) {
          delete gruppo.invitatiInAttesa[payload.targetId];
        }
      })
      .addCase(contattoBloccato, (state, { payload: targetId }) => {
        Object.values(state.invitiRicevuti).forEach(invito => {
          if (invito.creatoreId === targetId) {
            delete state.invitiRicevuti[invito.groupId];
          }
        });
        Object.values(state.invitiInAccettazione).forEach(invito => {
          if (invito.creatoreId === targetId) {
            delete state.invitiInAccettazione[invito.groupId];
          }
        });
        Object.values(state.perGruppo).forEach(gruppo => {
          delete gruppo.invitatiInAttesa[targetId];
        });
      })
      .addCase(relayDisconnesso, resetVolatileState)
      .addCase(relayConnesso, resetVolatileState);
  },
});

export { gruppoSelezionato };
export const {
  bozzaGruppoAggiornata,
  gruppiCaricati,
  gruppoCreato,
  gruppoEliminatoLocalmente,
  gruppoSincronizzatoUnito,
  gruppoStatoCambiato,
  invitoGruppoAccettazioneInviata,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoInviatoLocale,
  invitoGruppoRifiutatoLocalmente,
  letturaGruppoSincronizzata,
  membroGruppoNicknameAggiornato,
  membroGruppoRimossoLocalmente,
  muteGruppoAggiornato,
  muteGruppoSincronizzatoApplicato,
  nicknameProprioInGruppiAggiornato,
  presenzeGruppiAzzerate,
  prontezzaGruppoCambiata,
  reazioneGruppoNonLettaVisitata,
  reazioneGruppoSincronizzataApplicata,
  rispostaGruppoImpostata,
} = gruppiSlice.actions;
export const gruppiReducer = gruppiSlice.reducer;

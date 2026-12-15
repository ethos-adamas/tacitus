import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  applicaMessaggioFissato,
  creaConversazione,
  unisciMessaggiFissati,
  type Conversazione,
} from '../../domain/conversazioni';
import {
  accodaReazioneNonLetta,
  applicaReazione,
  rimuoviReazioneNonLetta,
  type Messaggio,
  type MessaggioFissato,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import { unisciMessaggiCronologici } from '../../domain/mergeIdentita';
import type { TacitusId } from '../../domain/tacitusId';
import {
  contattiSincronizzatiUniti,
  relazioneSincronizzataApplicata,
} from './relazioniSlice';
import {
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  gruppoSelezionato,
  messaggiSalvatiSelezionati,
  messaggioFissatoApplicato,
  messaggioInviato,
  messaggioNonInviato,
  messaggioRicevuto,
  reazioneApplicata,
} from './eventi';

export type ConversazioniState = {
  perContatto: Record<TacitusId, Conversazione>;
  idConversazioneAttiva?: TacitusId;
};

const initialState: ConversazioniState = { perContatto: {} };

const conversazioniSlice = createSlice({
  name: 'conversazioni',
  initialState,
  reducers: {
    conversazioniCaricate: (
      _state,
      { payload }: PayloadAction<ConversazioniState>,
    ) => {
      const perContatto: Record<TacitusId, Conversazione> = {};
      for (const [id, conv] of Object.entries(payload.perContatto) as Array<
        [TacitusId, Conversazione]
      >) {
        perContatto[id] = {
          ...conv,
          messaggiFissati: conv.messaggiFissati ?? [],
        };
      }
      return { perContatto, idConversazioneAttiva: undefined };
    },
    conversazioneSelezionata: (
      state,
      { payload }: PayloadAction<TacitusId | undefined>,
    ) => {
      if (payload && !state.perContatto[payload]) return;
      state.idConversazioneAttiva = payload;
      if (payload) state.perContatto[payload].nonLetti = 0;
    },
    bozzaAggiornata: (
      state,
      { payload }: PayloadAction<{ tacitusId: TacitusId; bozza: string }>,
    ) => {
      const conversazione =
        state.perContatto[payload.tacitusId] ??
        (state.perContatto[payload.tacitusId] = creaConversazione(
          payload.tacitusId,
        ));
      conversazione.bozza = payload.bozza;
    },
    rispostaImpostata: (
      state,
      {
        payload,
      }: PayloadAction<{
        tacitusId: TacitusId;
        rispostaA?: RiferimentoRisposta;
      }>,
    ) => {
      const conversazione = state.perContatto[payload.tacitusId];
      if (!conversazione) return;
      if (payload.rispostaA) {
        conversazione.rispostaInCorso = payload.rispostaA;
      } else {
        delete conversazione.rispostaInCorso;
      }
    },
    reazioneNonLettaVisitata: (
      state,
      { payload }: PayloadAction<{ tacitusId: TacitusId; messageId: string }>,
    ) => {
      const conversazione = state.perContatto[payload.tacitusId];
      if (!conversazione) return;
      rimuoviReazioneNonLetta(conversazione, payload.messageId);
    },
    messaggiConversazioneUniti: (
      state,
      {
        payload,
      }: PayloadAction<{
        tacitusId: TacitusId;
        messaggi: Messaggio[];
        messaggiFissati?: MessaggioFissato[];
      }>,
    ) => {
      const conversazione =
        state.perContatto[payload.tacitusId] ??
        (state.perContatto[payload.tacitusId] = creaConversazione(
          payload.tacitusId,
        ));
      const { uniti } = unisciMessaggiCronologici(
        conversazione.messaggi,
        payload.messaggi,
      );
      conversazione.messaggi = uniti;
      if (payload.messaggiFissati !== undefined) {
        conversazione.messaggiFissati = unisciMessaggiFissati(
          conversazione.messaggiFissati ?? [],
          payload.messaggiFissati,
        );
      }
    },
    messaggioFissatoSincronizzatoApplicato: (
      state,
      {
        payload,
      }: PayloadAction<{
        tacitusId: TacitusId;
        targetMessageId: string;
        fissato: boolean;
        fissatoIl: number;
        fissatoDa: TacitusId;
      }>,
    ) => {
      const conversazione = state.perContatto[payload.tacitusId];
      if (!conversazione) return;
      conversazione.messaggiFissati = applicaMessaggioFissato(
        conversazione.messaggiFissati ?? [],
        payload.targetMessageId,
        payload.fissato,
        payload.fissatoIl,
        payload.fissatoDa,
      );
    },
    reazioneSincronizzataApplicata: (
      state,
      {
        payload,
      }: PayloadAction<{
        tacitusId: TacitusId;
        targetMessageId: string;
        autoreId: TacitusId;
        emoji: string | null;
      }>,
    ) => {
      const conversazione = state.perContatto[payload.tacitusId];
      if (!conversazione) return;
      const { messaggi } = applicaReazione(
        conversazione.messaggi,
        payload.targetMessageId,
        payload.autoreId,
        payload.emoji,
      );
      conversazione.messaggi = messaggi;
    },
    letturaConversazioneSincronizzata: (
      state,
      { payload }: PayloadAction<{ tacitusId: TacitusId; lettoFinoA: number }>,
    ) => {
      const conversazione = state.perContatto[payload.tacitusId];
      if (!conversazione) return;
      const ricevutiDopo = conversazione.messaggi.filter(
        m => m.direzione === 'ricevuto' && m.creatoIl > payload.lettoFinoA,
      ).length;
      conversazione.nonLetti = Math.min(conversazione.nonLetti, ricevutiDopo);
      if (conversazione.nonLetti === 0) {
        delete conversazione.reazioniNonLette;
      }
    },
  },
  extraReducers: builder => {
    builder
      .addCase(contattoAssociato, (state, { payload }) => {
        state.perContatto[payload.tacitusId] ??= creaConversazione(
          payload.tacitusId,
        );
      })
      .addCase(relazioneSincronizzataApplicata, (state, { payload }) => {
        const id = payload.contatto.tacitusId;
        state.perContatto[id] ??= creaConversazione(id);
      })
      .addCase(contattiSincronizzatiUniti, (state, { payload }) => {
        for (const item of payload) {
          state.perContatto[item.tacitusId] ??= creaConversazione(
            item.tacitusId,
          );
        }
      })
      .addCase(contattoRimosso, (state, { payload }) => {
        delete state.perContatto[payload];
        if (state.idConversazioneAttiva === payload) {
          state.idConversazioneAttiva = undefined;
        }
      })
      .addCase(contattoBloccato, (state, { payload }) => {
        delete state.perContatto[payload];
        if (state.idConversazioneAttiva === payload) {
          state.idConversazioneAttiva = undefined;
        }
      })
      .addCase(messaggioRicevuto, (state, { payload }) => {
        const conversazione =
          state.perContatto[payload.tacitusId] ??
          (state.perContatto[payload.tacitusId] = creaConversazione(
            payload.tacitusId,
          ));
        if (
          conversazione.messaggi.some(({ id }) => id === payload.messaggio.id)
        )
          return;
        conversazione.messaggi.push(payload.messaggio);
        if (state.idConversazioneAttiva !== payload.tacitusId) {
          conversazione.nonLetti += 1;
        }
      })
      .addCase(messaggioInviato, (state, { payload }) => {
        const conversazione =
          state.perContatto[payload.tacitusId] ??
          (state.perContatto[payload.tacitusId] = creaConversazione(
            payload.tacitusId,
          ));
        if (
          !conversazione.messaggi.some(({ id }) => id === payload.messaggio.id)
        ) {
          conversazione.messaggi.push(payload.messaggio);
        }
        if (
          !payload.messaggio.album &&
          !payload.messaggio.file &&
          !payload.messaggio.vocale
        ) {
          conversazione.bozza = '';
          delete conversazione.rispostaInCorso;
        }
      })
      .addCase(messaggioNonInviato, (state, { payload }) => {
        const conversazione = state.perContatto[payload.tacitusId];
        if (!conversazione) return;
        const removed = conversazione.messaggi.find(
          messaggio => messaggio.id === payload.messageId,
        );
        conversazione.messaggi = conversazione.messaggi.filter(
          messaggio => messaggio.id !== payload.messageId,
        );
        if (conversazione.messaggiFissati?.length) {
          conversazione.messaggiFissati = conversazione.messaggiFissati.filter(
            item => item.messageId !== payload.messageId,
          );
        }
        if (conversazione.bozza === '') {
          conversazione.bozza = payload.testo;
        }
        const risposta = payload.rispostaA ?? removed?.rispostaA;
        if (risposta && !conversazione.rispostaInCorso) {
          conversazione.rispostaInCorso = risposta;
        }
      })
      .addCase(reazioneApplicata, (state, { payload }) => {
        const conversazione = state.perContatto[payload.tacitusId];
        if (!conversazione) return;
        const { direzione: appliedDirection, messaggi } = applicaReazione(
          conversazione.messaggi,
          payload.targetMessageId,
          payload.autoreId,
          payload.emoji,
        );
        conversazione.messaggi = messaggi;
        if (
          appliedDirection !== 'inviato' ||
          !payload.ricevuta ||
          payload.emoji === null
        ) {
          return;
        }
        const attiva = state.idConversazioneAttiva === payload.tacitusId;
        if (!attiva) {
          conversazione.nonLetti += 1;
        }
        if (!(attiva && payload.vistaInTempoReale)) {
          accodaReazioneNonLetta(conversazione, payload.targetMessageId);
        }
      })
      .addCase(messaggioFissatoApplicato, (state, { payload }) => {
        const conversazione = state.perContatto[payload.tacitusId];
        if (!conversazione) return;
        conversazione.messaggiFissati = applicaMessaggioFissato(
          conversazione.messaggiFissati ?? [],
          payload.targetMessageId,
          payload.fissato,
          payload.fissatoIl,
          payload.fissatoDa,
        );
      })
      .addCase(gruppoSelezionato, (state, { payload }) => {
        if (payload !== undefined) {
          state.idConversazioneAttiva = undefined;
        }
      })
      .addCase(messaggiSalvatiSelezionati, (state, { payload }) => {
        if (payload) {
          state.idConversazioneAttiva = undefined;
        }
      });
  },
});

export const {
  bozzaAggiornata,
  conversazioneSelezionata,
  conversazioniCaricate,
  letturaConversazioneSincronizzata,
  messaggiConversazioneUniti,
  messaggioFissatoSincronizzatoApplicato,
  reazioneNonLettaVisitata,
  reazioneSincronizzataApplicata,
  rispostaImpostata,
} = conversazioniSlice.actions;
export const conversazioniReducer = conversazioniSlice.reducer;

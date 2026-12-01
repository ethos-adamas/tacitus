import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  OFFLINE_DELIVERY_FEATURE,
  type Blocco,
  type Contatto,
  type IntentoDiContatto,
  type Relazione,
  type RichiestaContattoRicevuta,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import {
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  contattoSbloccato,
  intentoDiContattoAnnullato,
  intentoDiContattoCreato,
  relazioneDisattivata,
  relayConnesso,
  ricevutaRiconnessioneSalvata,
  richiestaContattoRicevuta,
  richiestaContattoRimossa,
} from './eventi';

export type RelazioniState = {
  blocchi: Record<TacitusId, Blocco>;
  intenti: Record<TacitusId, IntentoDiContatto>;
  richiesteRicevute: Record<TacitusId, RichiestaContattoRicevuta>;
  contatti: Record<TacitusId, Contatto>;
  relazioni: Record<TacitusId, Relazione>;
  peerFeatures: Record<TacitusId, string[]>;
};

const initialState: RelazioniState = {
  blocchi: {},
  intenti: {},
  richiesteRicevute: {},
  contatti: {},
  relazioni: {},
  peerFeatures: {},
};

const relazioniSlice = createSlice({
  name: 'relazioni',
  initialState,
  reducers: {
    relazioniCaricate: (
      _state,
      {
        payload,
      }: PayloadAction<
        Omit<RelazioniState, 'peerFeatures' | 'richiesteRicevute'>
      >,
    ) => ({
      blocchi: payload.blocchi,
      intenti: payload.intenti,
      richiesteRicevute: {},
      contatti: payload.contatti,
      relazioni: payload.relazioni,
      peerFeatures: {},
    }),
    contattiSincronizzatiUniti: (
      state,
      {
        payload,
      }: PayloadAction<Array<{ tacitusId: TacitusId; nickname: string }>>,
    ) => {
      for (const item of payload) {
        if (state.blocchi[item.tacitusId]) continue;
        if (!state.contatti[item.tacitusId]) {
          state.contatti[item.tacitusId] = {
            tacitusId: item.tacitusId,
            nickname: item.nickname,
          };
        }
        if (!state.relazioni[item.tacitusId]) {
          state.relazioni[item.tacitusId] = {
            tacitusId: item.tacitusId,
            stato: 'da-riattivare',
          };
        }
      }
    },
  },
  extraReducers: builder => {
    builder
      .addCase(intentoDiContattoCreato, (state, { payload }) => {
        state.intenti[payload] = { tacitusId: payload };
      })
      .addCase(intentoDiContattoAnnullato, (state, { payload }) => {
        delete state.intenti[payload];
      })
      .addCase(richiestaContattoRicevuta, (state, { payload }) => {
        if (
          state.blocchi[payload.tacitusId] ||
          state.contatti[payload.tacitusId]
        ) {
          return;
        }
        state.richiesteRicevute[payload.tacitusId] = payload;
      })
      .addCase(richiestaContattoRimossa, (state, { payload }) => {
        delete state.intenti[payload];
        delete state.richiesteRicevute[payload];
      })
      .addCase(contattoAssociato, (state, { payload }) => {
        delete state.intenti[payload.tacitusId];
        delete state.richiesteRicevute[payload.tacitusId];
        const ricevuta =
          state.contatti[payload.tacitusId]?.ricevutaRiconnessione;
        state.contatti[payload.tacitusId] = {
          tacitusId: payload.tacitusId,
          nickname: payload.nickname,
          ...(ricevuta ? { ricevutaRiconnessione: ricevuta } : {}),
        };
        const offlineCapable =
          payload.peerFeatures?.includes(OFFLINE_DELIVERY_FEATURE) === true;
        state.relazioni[payload.tacitusId] = {
          tacitusId: payload.tacitusId,
          stato: 'attiva',
          ...(offlineCapable ? { offlineCapable: true } : {}),
        };
        state.peerFeatures[payload.tacitusId] = [
          ...(payload.peerFeatures ?? []),
        ];
      })
      .addCase(ricevutaRiconnessioneSalvata, (state, { payload }) => {
        const contatto = state.contatti[payload.tacitusId];
        if (!contatto) return;
        contatto.ricevutaRiconnessione = payload.ricevuta;
      })
      .addCase(relazioneDisattivata, (state, { payload }) => {
        const relazione = state.relazioni[payload];
        if (relazione) {
          relazione.stato = 'da-riattivare';
          delete relazione.offlineCapable;
        }
        delete state.peerFeatures[payload];
      })
      .addCase(relayConnesso, state => {
        state.intenti = {};
        state.richiesteRicevute = {};
        state.peerFeatures = {};
        Object.values(state.relazioni).forEach(relazione => {
          relazione.stato = 'da-riattivare';
        });
      })
      .addCase(contattoRimosso, (state, { payload }) => {
        delete state.intenti[payload];
        delete state.richiesteRicevute[payload];
        delete state.contatti[payload];
        delete state.relazioni[payload];
        delete state.peerFeatures[payload];
      })
      .addCase(contattoBloccato, (state, { payload }) => {
        state.blocchi[payload] = { tacitusId: payload };
        delete state.intenti[payload];
        delete state.richiesteRicevute[payload];
        delete state.contatti[payload];
        delete state.relazioni[payload];
        delete state.peerFeatures[payload];
      })
      .addCase(contattoSbloccato, (state, { payload }) => {
        delete state.blocchi[payload];
      });
  },
});

export const { contattiSincronizzatiUniti, relazioniCaricate } =
  relazioniSlice.actions;
export const relazioniReducer = relazioniSlice.reducer;

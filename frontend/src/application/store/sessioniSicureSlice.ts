import { createSlice } from '@reduxjs/toolkit';
import {
  OFFLINE_DELIVERY_FEATURE,
  type StatoSessioneSicura,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import {
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  presenzaContattoCambiata,
  relazioneDisattivata,
  relayDisconnesso,
  sessioneSicuraAzzerata,
  sessioneSicuraInNegoziazione,
  sessioneSicuraStabilita,
  sessioniSicureRipristinate,
} from './eventi';
import { relazioniCaricate } from './relazioniSlice';

export type SessioniSicureState = Record<TacitusId, StatoSessioneSicura>;

const sessioniSicureSlice = createSlice({
  name: 'sessioniSicure',
  initialState: {} as SessioniSicureState,
  reducers: {},
  extraReducers: builder => {
    builder
      .addCase(contattoAssociato, (state, { payload }) => {
        const offlineCapable =
          payload.peerFeatures?.includes(OFFLINE_DELIVERY_FEATURE) === true;
        if (!payload.online) {
          if (!(offlineCapable && state[payload.tacitusId] === 'pronta')) {
            state[payload.tacitusId] = 'assente';
          }
        } else if (state[payload.tacitusId] !== 'pronta') {
          state[payload.tacitusId] = 'negoziazione';
        }
      })
      .addCase(sessioneSicuraInNegoziazione, (state, { payload }) => {
        state[payload] = 'negoziazione';
      })
      .addCase(sessioneSicuraStabilita, (state, { payload }) => {
        state[payload] = 'pronta';
      })
      .addCase(sessioneSicuraAzzerata, (state, { payload }) => {
        state[payload] = 'assente';
      })
      .addCase(sessioniSicureRipristinate, (state, { payload }) => {
        payload.forEach(tacitusId => {
          state[tacitusId] = 'pronta';
        });
      })
      .addCase(presenzaContattoCambiata, (state, { payload }) => {
        if (!payload.online) {
          if (
            payload.offlineCapable === false ||
            state[payload.tacitusId] !== 'pronta'
          ) {
            state[payload.tacitusId] = 'assente';
          }
        } else if (state[payload.tacitusId] !== 'pronta') {
          state[payload.tacitusId] = 'negoziazione';
        }
      })
      .addCase(relazioneDisattivata, (state, { payload }) => {
        state[payload] = 'assente';
      })
      .addCase(contattoRimosso, (state, { payload }) => {
        delete state[payload];
      })
      .addCase(contattoBloccato, (state, { payload }) => {
        delete state[payload];
      })
      .addCase(relazioniCaricate, (_state, { payload }) =>
        Object.fromEntries(
          Object.keys(payload.contatti).map(tacitusId => [
            tacitusId,
            'assente' as const,
          ]),
        ),
      )
      .addCase(relayDisconnesso, state => {
        Object.keys(state).forEach(tacitusId => {
          if (state[tacitusId as TacitusId] !== 'pronta') {
            state[tacitusId as TacitusId] = 'assente';
          }
        });
      });
  },
});

export const sessioniSicureReducer = sessioniSicureSlice.reducer;

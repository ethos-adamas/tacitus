import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { TacitusId } from '../../domain/tacitusId';
import { contattoBloccato, contattoRimosso, relayConnesso } from './eventi';
import type { MuteChat, PreferenzeChat } from '../../domain/preferenze';

const initialState: PreferenzeChat = {
  silenziaContatti: {},
  ultraPrivacy: false,
  anteprimaUltimoMessaggio: false,
  ricercaGifOnline: true,
};

const preferenzeChatSlice = createSlice({
  name: 'preferenzeChat',
  initialState,
  reducers: {
    preferenzeChatCaricate: (
      _state,
      { payload }: PayloadAction<PreferenzeChat>,
    ) => ({ ...initialState, ...payload }),
    muteContattiAggiornato: (
      state,
      { payload }: PayloadAction<{ contatti: TacitusId[]; finoA?: MuteChat }>,
    ) => {
      for (const id of payload.contatti) {
        if (payload.finoA === undefined) delete state.silenziaContatti[id];
        else state.silenziaContatti[id] = payload.finoA;
      }
    },
    ultraPrivacyImpostata: (state, { payload }: PayloadAction<boolean>) => {
      state.ultraPrivacy = payload;
    },
    anteprimaImpostata: (state, { payload }: PayloadAction<boolean>) => {
      state.anteprimaUltimoMessaggio = payload;
    },
    ricercaGifOnlineImpostata: (state, { payload }: PayloadAction<boolean>) => {
      state.ricercaGifOnline = payload;
    },
  },
  extraReducers: builder => {
    builder
      .addCase(contattoRimosso, (state, { payload }) => {
        delete state.silenziaContatti[payload];
      })
      .addCase(contattoBloccato, (state, { payload }) => {
        delete state.silenziaContatti[payload];
      })
      .addCase(relayConnesso, (state, { payload }) => {
        for (const id of payload?.blockedIds ?? [])
          delete state.silenziaContatti[id];
      });
  },
});

export const {
  preferenzeChatCaricate,
  muteContattiAggiornato,
  ultraPrivacyImpostata,
  anteprimaImpostata,
  ricercaGifOnlineImpostata,
} = preferenzeChatSlice.actions;
export const preferenzeChatReducer = preferenzeChatSlice.reducer;

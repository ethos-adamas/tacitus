import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { PermessoNotifiche } from '../../domain/preferenze';
import { relayConnesso, relayDisconnesso } from './eventi';

export type StatoPush = 'inattiva' | 'sincronizzazione' | 'attiva' | 'errore';

export type NotificheState = {
  abilitate: boolean;
  permesso: PermessoNotifiche;
  suonoAbilitato: boolean;
  vapidPublicKey: string | null;
  pushStato: StatoPush;
  pushErrore: string | null;
};

type NotificheConfigPayload = {
  abilitate: boolean;
  permesso: PermessoNotifiche;
  suonoAbilitato?: boolean;
};

const initialState: NotificheState = {
  abilitate: false,
  permesso: 'default',
  suonoAbilitato: false,
  vapidPublicKey: null,
  pushStato: 'inattiva',
  pushErrore: null,
};

const notificheSlice = createSlice({
  name: 'notifiche',
  initialState,
  reducers: {
    notificheConfigurate: (
      state,
      { payload }: PayloadAction<NotificheConfigPayload>,
    ) => {
      const abilitazioneCambiata = state.abilitate !== payload.abilitate;
      state.abilitate = payload.abilitate;
      state.permesso = payload.permesso;
      state.suonoAbilitato = payload.suonoAbilitato ?? state.suonoAbilitato;
      if (!payload.abilitate || abilitazioneCambiata) {
        state.pushStato = 'inattiva';
        state.pushErrore = null;
      }
    },
    notificheDisabilitate: state => {
      state.abilitate = false;
      state.pushStato = 'inattiva';
      state.pushErrore = null;
    },
    suonoNotificheCambiato: (state, { payload }: PayloadAction<boolean>) => {
      state.suonoAbilitato = payload;
    },
    pushSincronizzazioneAvviata: state => {
      if (!state.abilitate) return;
      state.pushStato = 'sincronizzazione';
      state.pushErrore = null;
    },
    pushSincronizzazioneCompletata: state => {
      if (!state.abilitate) return;
      state.pushStato = 'attiva';
      state.pushErrore = null;
    },
    pushSincronizzazioneFallita: (
      state,
      { payload }: PayloadAction<string>,
    ) => {
      if (!state.abilitate) return;
      state.pushStato = 'errore';
      state.pushErrore = payload;
    },
  },
  extraReducers: builder => {
    builder
      .addCase(relayConnesso, (state, { payload }) => {
        state.vapidPublicKey = payload?.vapidPublicKey ?? null;
        state.pushStato = 'inattiva';
        state.pushErrore = null;
      })
      .addCase(relayDisconnesso, state => {
        state.vapidPublicKey = null;
        state.pushStato = 'inattiva';
        state.pushErrore = null;
      });
  },
});

export const {
  notificheConfigurate,
  notificheDisabilitate,
  pushSincronizzazioneAvviata,
  pushSincronizzazioneCompletata,
  pushSincronizzazioneFallita,
  suonoNotificheCambiato,
} = notificheSlice.actions;
export const notificheReducer = notificheSlice.reducer;

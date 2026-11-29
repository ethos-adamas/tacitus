import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { PermessoNotifiche } from '../../domain/preferenze';

export type NotificheState = {
  abilitate: boolean;
  permesso: PermessoNotifiche;
  suonoAbilitato: boolean;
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
};

const notificheSlice = createSlice({
  name: 'notifiche',
  initialState,
  reducers: {
    notificheConfigurate: (
      state,
      { payload }: PayloadAction<NotificheConfigPayload>,
    ) => ({
      abilitate: payload.abilitate,
      permesso: payload.permesso,
      suonoAbilitato: payload.suonoAbilitato ?? state.suonoAbilitato,
    }),
    notificheDisabilitate: state => {
      state.abilitate = false;
    },
    suonoNotificheCambiato: (state, { payload }: PayloadAction<boolean>) => {
      state.suonoAbilitato = payload;
    },
  },
});

export const {
  notificheConfigurate,
  notificheDisabilitate,
  suonoNotificheCambiato,
} = notificheSlice.actions;
export const notificheReducer = notificheSlice.reducer;

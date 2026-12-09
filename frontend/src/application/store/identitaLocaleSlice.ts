import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { IdentitaLocale } from '../../domain/identitaLocale';
import type { AutoLockMinutes } from '../../infrastructure/security/appLock';

export type IdentitaLocaleState =
  | { stato: 'caricamento' }
  | { stato: 'assente' }
  | {
      stato: 'bloccata';
      identita: IdentitaLocale;
      autoLockMinutes: AutoLockMinutes;
    }
  | {
      stato: 'altra-scheda';
      identita: IdentitaLocale;
    }
  | {
      stato: 'pronta';
      identita: IdentitaLocale;
      appLockAttivo: boolean;
      autoLockMinutes: AutoLockMinutes;
      nicknameUpdatedAt?: number;
    };

const identitaLocaleSlice = createSlice({
  name: 'identitaLocale',
  initialState: { stato: 'caricamento' } as IdentitaLocaleState,
  reducers: {
    identitaLocaleAssente: () => ({ stato: 'assente' }) as const,
    identitaLocaleBloccata: (
      _state,
      {
        payload,
      }: PayloadAction<{
        identita: IdentitaLocale;
        autoLockMinutes: AutoLockMinutes;
      }>,
    ) =>
      ({
        stato: 'bloccata',
        identita: payload.identita,
        autoLockMinutes: payload.autoLockMinutes,
      }) as const,
    identitaLocaleDisponibile: (
      _state,
      {
        payload,
      }: PayloadAction<
        IdentitaLocale & {
          appLockAttivo?: boolean;
          autoLockMinutes?: AutoLockMinutes;
          nicknameUpdatedAt?: number;
        }
      >,
    ) =>
      ({
        stato: 'pronta',
        identita: {
          nickname: payload.nickname,
          tacitusId: payload.tacitusId,
        },
        appLockAttivo: payload.appLockAttivo ?? false,
        autoLockMinutes: payload.autoLockMinutes ?? 0,
        ...(payload.nicknameUpdatedAt !== undefined
          ? { nicknameUpdatedAt: payload.nicknameUpdatedAt }
          : {}),
      }) as const,
    appLockStatoAggiornato: (
      state,
      {
        payload,
      }: PayloadAction<{
        appLockAttivo: boolean;
        autoLockMinutes: AutoLockMinutes;
      }>,
    ) => {
      if (state.stato !== 'pronta') return;
      state.appLockAttivo = payload.appLockAttivo;
      state.autoLockMinutes = payload.autoLockMinutes;
    },
    nicknameLocaleAggiornato: (
      state,
      {
        payload,
      }: PayloadAction<string | { nickname: string; aggiornatoIl?: number }>,
    ) => {
      if (state.stato !== 'pronta') return;
      if (typeof payload === 'string') {
        state.identita.nickname = payload;
        return;
      }
      if (payload.aggiornatoIl !== undefined) {
        if (
          state.nicknameUpdatedAt !== undefined &&
          payload.aggiornatoIl <= state.nicknameUpdatedAt
        ) {
          return;
        }
        state.nicknameUpdatedAt = payload.aggiornatoIl;
      }
      state.identita.nickname = payload.nickname;
    },
    identitaLocaleSostituitaDaAltraScheda: state => {
      if (state.stato !== 'pronta') return state;
      return {
        stato: 'altra-scheda',
        identita: state.identita,
      } as const;
    },
  },
});

export const {
  appLockStatoAggiornato,
  identitaLocaleAssente,
  identitaLocaleBloccata,
  identitaLocaleDisponibile,
  identitaLocaleSostituitaDaAltraScheda,
  nicknameLocaleAggiornato,
} = identitaLocaleSlice.actions;
export const identitaLocaleReducer = identitaLocaleSlice.reducer;

import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  applicaDeltaIdempotente,
  avanzaHlc,
  PRIMARY_DEVICE_ID,
  type EventoLogSync,
  type HlcTimestamp,
  type OperazioneSync,
  type VettoreStatoSync,
} from '../../domain/sincronizzazioneDispositivi';

export type PasskeyRegistrataView = {
  credentialId: string;
  publicKey: string;
  rpId: string;
};

export type DispositivoCollegatoView = {
  deviceId: string;
  label: string;
  devicePublicKey: string;
  epoch: number;
  online: boolean;
};

export type RevocaDispositivoView = {
  targetDeviceId: string;
  epoch: number;
  authKind: string;
  signature: string;
};

export type DispositiviState = {
  deviceIdLocale: string;
  passkey?: PasskeyRegistrataView;
  dispositivi: DispositivoCollegatoView[];
  revoche: RevocaDispositivoView[];
  vettoreSync: VettoreStatoSync;
  logSync: EventoLogSync[];
  hlc?: HlcTimestamp;
  ultimoSyncIl?: number;
};

const initialState: DispositiviState = {
  deviceIdLocale: PRIMARY_DEVICE_ID,
  dispositivi: [],
  revoche: [],
  vettoreSync: {},
  logSync: [],
};

const dispositiviSlice = createSlice({
  name: 'dispositivi',
  initialState,
  reducers: {
    dispositivoLocaleImpostato: (state, { payload }: PayloadAction<string>) => {
      state.deviceIdLocale = payload;
    },
    statoDispositiviResettato: (state, { payload }: PayloadAction<string>) => {
      state.deviceIdLocale = payload;
      state.passkey = undefined;
      state.dispositivi = [];
      state.revoche = [];
      state.vettoreSync = {};
      state.logSync = [];
      state.hlc = undefined;
      state.ultimoSyncIl = undefined;
    },
    statoDispositiviAggiornato: (
      state,
      {
        payload,
      }: PayloadAction<{
        dispositivi: DispositivoCollegatoView[];
        passkey?: PasskeyRegistrataView;
        revoche: RevocaDispositivoView[];
      }>,
    ) => {
      state.dispositivi = payload.dispositivi;
      state.passkey = payload.passkey;
      state.revoche = payload.revoche;
    },
    passkeyAggiornata: (
      state,
      { payload }: PayloadAction<PasskeyRegistrataView>,
    ) => {
      state.passkey = payload;
    },
    dispositivoCollegatoAggiunto: (
      state,
      { payload }: PayloadAction<DispositivoCollegatoView>,
    ) => {
      const existingIndex = state.dispositivi.findIndex(
        d => d.deviceId === payload.deviceId,
      );
      if (existingIndex >= 0) {
        state.dispositivi[existingIndex] = payload;
      } else {
        state.dispositivi.push(payload);
      }
    },
    dispositivoRevocatoRegistrato: (
      state,
      { payload }: PayloadAction<RevocaDispositivoView>,
    ) => {
      state.dispositivi = state.dispositivi.filter(
        d => d.deviceId !== payload.targetDeviceId,
      );
      const idx = state.revoche.findIndex(
        r => r.targetDeviceId === payload.targetDeviceId,
      );
      if (idx >= 0) {
        state.revoche[idx] = payload;
      } else {
        state.revoche.push(payload);
      }
    },
    presenzaDispositivoAggiornata: (
      state,
      {
        payload,
      }: PayloadAction<{ deviceId: string; label: string; online: boolean }>,
    ) => {
      const existing = state.dispositivi.find(
        d => d.deviceId === payload.deviceId,
      );
      if (existing) {
        existing.online = payload.online;
        existing.label = payload.label;
      }
    },
    operazioneSyncLocaleAccodata: (
      state,
      { payload }: PayloadAction<{ op: OperazioneSync; nowMs: number }>,
    ) => {
      const originDeviceId = state.deviceIdLocale;
      const nextSeq = (state.vettoreSync[originDeviceId] ?? 0) + 1;
      const nextHlc = avanzaHlc(state.hlc, payload.nowMs, originDeviceId);
      const entry: EventoLogSync = {
        originDeviceId,
        seq: nextSeq,
        hlc: nextHlc,
        op: payload.op,
      };
      const merged = applicaDeltaIdempotente(state.logSync, state.vettoreSync, [
        entry,
      ]);
      state.logSync = merged.log;
      state.vettoreSync = merged.vettore;
      state.hlc = nextHlc;
    },
    deltaSyncRemotoApplicato: (
      state,
      { payload }: PayloadAction<{ delta: EventoLogSync[]; nowMs: number }>,
    ) => {
      const merged = applicaDeltaIdempotente(
        state.logSync,
        state.vettoreSync,
        payload.delta,
      );
      state.logSync = merged.log;
      state.vettoreSync = merged.vettore;
      state.ultimoSyncIl = payload.nowMs;
    },
  },
});

export const {
  deltaSyncRemotoApplicato,
  dispositivoCollegatoAggiunto,
  dispositivoLocaleImpostato,
  dispositivoRevocatoRegistrato,
  operazioneSyncLocaleAccodata,
  passkeyAggiornata,
  presenzaDispositivoAggiornata,
  statoDispositiviAggiornato,
  statoDispositiviResettato,
} = dispositiviSlice.actions;
export const dispositiviReducer = dispositiviSlice.reducer;

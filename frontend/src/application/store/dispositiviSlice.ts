import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  applicaDeltaIdempotente,
  avanzaHlc,
  calcolaMinSeqPerOrigine,
  confrontaHlc,
  fondiHlc,
  type EventoLogSync,
  type HlcTimestamp,
  type OperazioneSync,
  type VettoreStatoSync,
} from '../../domain/sincronizzazioneDispositivi';
import { assetSincronizzato } from './eventi';

export const chiaveRevisioneAssetSync = (
  assetKind: 'album' | 'file' | 'voice',
  scopeId: string,
  assetId: string,
): string => `${assetKind}:${scopeId}:${assetId}`;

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
  minSeqPerOrigine: VettoreStatoSync;
  logSync: EventoLogSync[];
  hlc?: HlcTimestamp;
  ultimoSyncIl?: number;
  assetSyncRevision: Record<string, number>;
};

const initialState: DispositiviState = {
  deviceIdLocale: '',
  dispositivi: [],
  revoche: [],
  vettoreSync: {},
  minSeqPerOrigine: {},
  logSync: [],
  assetSyncRevision: {},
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
      state.minSeqPerOrigine = {};
      state.logSync = [];
      state.hlc = undefined;
      state.ultimoSyncIl = undefined;
      state.assetSyncRevision = {};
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
      if (!originDeviceId) return;
      const nextSeq = (state.vettoreSync[originDeviceId] ?? 0) + 1;
      const nextHlc = avanzaHlc(state.hlc, payload.nowMs, originDeviceId);
      const entry: EventoLogSync = {
        originDeviceId,
        seq: nextSeq,
        hlc: nextHlc,
        op: payload.op,
      };
      const merged = applicaDeltaIdempotente(
        state.logSync,
        state.vettoreSync,
        [entry],
        state.minSeqPerOrigine,
      );
      state.logSync = merged.log;
      state.vettoreSync = merged.vettore;
      state.minSeqPerOrigine = merged.minSeqPerOrigine;
      state.hlc = nextHlc;
    },
    statoSyncDispositiviCaricato: (
      state,
      {
        payload,
      }: PayloadAction<{
        vettoreSync: VettoreStatoSync;
        minSeqPerOrigine?: VettoreStatoSync;
        logSync: EventoLogSync[];
        hlc?: HlcTimestamp;
        ultimoSyncIl?: number;
      }>,
    ) => {
      state.vettoreSync = { ...payload.vettoreSync };
      state.logSync = [...payload.logSync];
      state.minSeqPerOrigine = calcolaMinSeqPerOrigine(
        payload.logSync,
        payload.vettoreSync,
        payload.minSeqPerOrigine,
      );
      state.hlc = payload.hlc;
      state.ultimoSyncIl = payload.ultimoSyncIl;
    },
    deltaSyncRemotoApplicato: (
      state,
      {
        payload,
      }: PayloadAction<{
        delta: EventoLogSync[];
        nowMs: number;
        precomputed?: {
          log: EventoLogSync[];
          vettore: VettoreStatoSync;
          nuoviEventi: EventoLogSync[];
          minSeqPerOrigine: VettoreStatoSync;
        };
      }>,
    ) => {
      const merged =
        payload.precomputed ??
        applicaDeltaIdempotente(
          state.logSync,
          state.vettoreSync,
          payload.delta,
          state.minSeqPerOrigine,
        );
      state.logSync = merged.log;
      state.vettoreSync = merged.vettore;
      state.minSeqPerOrigine = merged.minSeqPerOrigine;
      const localDeviceId = state.deviceIdLocale || state.hlc?.deviceId || '';
      const entriesToMerge =
        merged.nuoviEventi.length > 0 ? merged.nuoviEventi : payload.delta;
      for (const entry of entriesToMerge) {
        if (
          merged.nuoviEventi.length > 0 ||
          !state.hlc ||
          confrontaHlc(state.hlc, entry.hlc) <= 0
        ) {
          state.hlc = fondiHlc(
            state.hlc,
            entry.hlc,
            payload.nowMs,
            localDeviceId,
          );
        }
      }
      state.ultimoSyncIl = payload.nowMs;
    },
  },
  extraReducers: builder => {
    builder.addCase(assetSincronizzato, (state, { payload }) => {
      const key = chiaveRevisioneAssetSync(
        payload.assetKind,
        payload.scopeId,
        payload.assetId,
      );
      state.assetSyncRevision[key] = (state.assetSyncRevision[key] ?? 0) + 1;
    });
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
  statoSyncDispositiviCaricato,
} = dispositiviSlice.actions;
export const dispositiviReducer = dispositiviSlice.reducer;

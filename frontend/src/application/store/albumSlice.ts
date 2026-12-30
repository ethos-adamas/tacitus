import {
  createAction,
  createSlice,
  type PayloadAction,
} from '@reduxjs/toolkit';
import type { ConsensoFoto, PreferenzeAlbum } from '../../domain/album';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  contattoBloccato,
  contattoRimosso,
  gruppoSciolto,
  membroGruppoRimosso,
  relayDisconnesso,
} from './eventi';
import { gruppoEliminatoLocalmente, gruppoStatoCambiato } from './gruppiSlice';
import { operazioneSyncLocaleAccodata } from './dispositiviSlice';

export type { ConsensoFoto, PreferenzeAlbum };
export const invioAlbumRifiutato = createAction<TacitusId>(
  'album/invioAlbumRifiutato',
);
export const messaggioAlbumRifiutato =
  'Album rifiutato dal contatto. L’invio è stato annullato.';

export type AnteprimaAlbumMeta = {
  fotoIds: string[];
  preparazione: boolean;
  invio: boolean;
};
type AlbumScopeId = TacitusId | GroupId;
type AlbumState = {
  preferenze: PreferenzeAlbum;
  anteprime: Record<AlbumScopeId, AnteprimaAlbumMeta>;
  offerte: Record<TacitusId, { id: string; count: number }>;
  offerteFile: Record<TacitusId, { id: string; name: string; size: number }>;
  progresso: Record<AlbumScopeId, string>;
  sospesi?: Record<AlbumScopeId, boolean>;
};
const initialState: AlbumState = {
  preferenze: { abilitate: true, contatti: {} },
  anteprime: {},
  offerte: {},
  offerteFile: {},
  progresso: {},
};
const albumSlice = createSlice({
  name: 'album',
  initialState,
  reducers: {
    preferenzeAlbumCaricate: (
      state,
      { payload }: PayloadAction<PreferenzeAlbum>,
    ) => {
      state.preferenze = payload;
    },
    ricezioneFotoCambiata: (state, { payload }: PayloadAction<boolean>) => {
      state.preferenze.abilitate = payload;
    },
    anteprimaAlbumAggiornata: (
      state,
      {
        payload,
      }: PayloadAction<{
        tacitusId: AlbumScopeId;
        anteprima: AnteprimaAlbumMeta;
      }>,
    ) => {
      state.anteprime[payload.tacitusId] = payload.anteprima;
    },
    anteprimaAlbumEliminata: (
      state,
      { payload }: PayloadAction<AlbumScopeId>,
    ) => {
      delete state.anteprime[payload];
    },
    anteprimeAlbumSvuotate: state => {
      state.anteprime = {};
    },
    consensoFotoCambiato: (
      state,
      {
        payload,
      }: PayloadAction<{ tacitusId: TacitusId; consenso: ConsensoFoto }>,
    ) => {
      state.preferenze.contatti[payload.tacitusId] = payload.consenso;
    },
    offertaAlbumRicevuta: (
      state,
      {
        payload,
      }: PayloadAction<{ tacitusId: TacitusId; id: string; count: number }>,
    ) => {
      state.offerte[payload.tacitusId] = {
        id: payload.id,
        count: payload.count,
      };
    },
    offertaAlbumChiusa: (state, { payload }: PayloadAction<TacitusId>) => {
      delete state.offerte[payload];
    },
    offertaFileRicevuta: (
      state,
      {
        payload,
      }: PayloadAction<{
        tacitusId: TacitusId;
        id: string;
        name: string;
        size: number;
      }>,
    ) => {
      state.offerteFile[payload.tacitusId] = {
        id: payload.id,
        name: payload.name,
        size: payload.size,
      };
    },
    offertaFileChiusa: (state, { payload }: PayloadAction<TacitusId>) => {
      delete state.offerteFile[payload];
    },
    progressoAlbumCambiato: (
      state,
      {
        payload,
      }: PayloadAction<{
        tacitusId: AlbumScopeId;
        testo?: string;
        paused?: boolean;
      }>,
    ) => {
      if (payload.testo) state.progresso[payload.tacitusId] = payload.testo;
      else delete state.progresso[payload.tacitusId];
      if (payload.paused) (state.sospesi ??= {})[payload.tacitusId] = true;
      else if (state.sospesi) delete state.sospesi[payload.tacitusId];
    },
  },
  extraReducers: builder => {
    const removeContact = (
      state: AlbumState,
      { payload }: PayloadAction<TacitusId>,
    ) => {
      delete state.preferenze.contatti[payload];
      if (state.preferenze.aggiornamenti)
        delete state.preferenze.aggiornamenti[payload];
      delete state.anteprime[payload];
      delete state.offerte[payload];
      delete state.offerteFile[payload];
      delete state.progresso[payload];
      if (state.sospesi) delete state.sospesi[payload];
    };
    const removeGroup = (state: AlbumState, groupId: GroupId) => {
      delete state.anteprime[groupId];
      delete state.progresso[groupId];
      if (state.sospesi) delete state.sospesi[groupId];
    };
    builder
      .addCase(operazioneSyncLocaleAccodata, (state, { payload: { op } }) => {
        if (op.kind !== 'preferenze.aggiorna') return;
        const updates = (state.preferenze.aggiornamenti ??= {});
        if (op.albumAbilitate !== undefined)
          updates.abilitate = op.aggiornatoIl;
        for (const key of Object.keys(
          op.consensoFotoContatti ?? {},
        ) as TacitusId[])
          updates[key] = op.aggiornatoIl;
      })
      .addCase(contattoRimosso, removeContact)
      .addCase(contattoBloccato, removeContact)
      .addCase(gruppoEliminatoLocalmente, (state, { payload }) => {
        removeGroup(state, payload);
      })
      .addCase(gruppoSciolto, (state, { payload }) => {
        removeGroup(state, payload);
      })
      .addCase(gruppoStatoCambiato, (state, { payload }) => {
        if (payload.stato !== 'attivo') {
          removeGroup(state, payload.groupId);
        }
      })
      .addCase(membroGruppoRimosso, (state, { payload }) => {
        if (payload.targetId === payload.proprioTacitusId) {
          removeGroup(state, payload.groupId);
        }
      })
      .addCase(relayDisconnesso, state => {
        state.offerte = {};
        state.offerteFile = {};
        state.progresso = {};
      });
  },
});
export const {
  preferenzeAlbumCaricate,
  ricezioneFotoCambiata,
  anteprimaAlbumAggiornata,
  anteprimaAlbumEliminata,
  anteprimeAlbumSvuotate,
  consensoFotoCambiato,
  offertaAlbumRicevuta,
  offertaAlbumChiusa,
  offertaFileRicevuta,
  offertaFileChiusa,
  progressoAlbumCambiato,
} = albumSlice.actions;
export const albumReducer = albumSlice.reducer;

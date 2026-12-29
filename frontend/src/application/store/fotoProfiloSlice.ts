import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  fotoPiuRecente,
  fotoGiaAccodata,
  type ArchivioFotoProfilo,
  type FotoProfilo,
} from '../../domain/fotoProfilo';
import type { TacitusId } from '../../domain/tacitusId';
import { statoDispositiviResettato } from './dispositiviSlice';
import {
  contattoBloccato,
  contattoRimosso,
  relazioneDisattivata,
  relayConnesso,
} from './eventi';
import {
  identitaLocaleAssente,
  identitaLocaleBloccata,
} from './identitaLocaleSlice';

type Aggiornamento = {
  ownerId: TacitusId;
  foto: FotoProfilo;
  daDispositivo?: string;
};

type FotoProfiloState = {
  archivio: ArchivioFotoProfilo;
  inAttesa: Record<TacitusId, FotoProfilo>;
};

const initialState: FotoProfiloState = {
  archivio: { perIdentita: {}, dispositiviAbilitati: {} },
  inAttesa: {},
};

const dimenticaContatto = (state: FotoProfiloState, id: TacitusId) => {
  delete state.archivio.perIdentita[id];
  delete state.archivio.dispositiviAbilitati[id];
  if (state.archivio.consegne) delete state.archivio.consegne[id];
  delete state.inAttesa[id];
};

export const fotoDaSalvare = ({
  archivio,
  inAttesa,
}: FotoProfiloState): ArchivioFotoProfilo | undefined => {
  if (Object.keys(inAttesa).length > 0) {
    return {
      ...archivio,
      perIdentita: { ...archivio.perIdentita, ...inAttesa },
    };
  }
  if (
    Object.keys(archivio.perIdentita).length ||
    Object.keys(archivio.dispositiviAbilitati).length
  )
    return archivio;
};

const fotoProfiloSlice = createSlice({
  name: 'fotoProfilo',
  initialState,
  reducers: {
    fotoProfiloCaricate: (
      _,
      { payload }: PayloadAction<ArchivioFotoProfilo>,
    ) => ({
      archivio: payload,
      inAttesa: {},
    }),
    fotoProfiloRicevuta: (state, { payload }: PayloadAction<Aggiornamento>) => {
      const { ownerId, foto } = payload;
      const corrente =
        state.inAttesa[ownerId] ?? state.archivio.perIdentita[ownerId];
      if (fotoPiuRecente(foto, corrente)) state.inAttesa[ownerId] = foto;
    },
    fotoProfiloSalvata: (state, { payload }: PayloadAction<Aggiornamento>) => {
      const { ownerId, foto } = payload;
      if (state.inAttesa[ownerId]?.id !== foto.id) return;
      state.archivio.perIdentita[ownerId] = foto;
      delete state.inAttesa[ownerId];
    },
    fotoProfiloNonSalvata: (state, { payload }: PayloadAction<TacitusId>) => {
      delete state.inAttesa[payload];
    },
    fotoProfiloAccodata: (
      state,
      {
        payload,
      }: PayloadAction<{
        ownerId: TacitusId;
        peer: TacitusId;
        deviceId: string;
        id: string;
      }>,
    ) => {
      const { ownerId, peer, deviceId, id } = payload;
      const { archivio } = state;
      if (
        archivio.perIdentita[ownerId]?.id !== id ||
        (peer !== ownerId &&
          !archivio.dispositiviAbilitati[peer]?.includes(deviceId)) ||
        fotoGiaAccodata(archivio, peer, deviceId, id)
      )
        return;
      archivio.consegne ??= {};
      const precedenti = archivio.consegne[peer] ?? [];
      archivio.consegne[peer] = [
        ...precedenti.filter(entry => entry.deviceId !== deviceId).slice(-4),
        { deviceId, id },
      ];
    },
    supportoFotoProfiloRicevuto: (
      state,
      {
        payload,
      }: PayloadAction<{
        peer: TacitusId;
        deviceId: string;
        nota?: string | null;
      }>,
    ) => {
      const { peer, deviceId, nota } = payload;
      const consegne = state.archivio.consegne;
      if (
        consegne?.[peer]?.some(
          entry => entry.deviceId === deviceId && entry.id !== nota,
        )
      ) {
        consegne[peer] = consegne[peer].filter(
          entry => entry.deviceId !== deviceId,
        );
      }
      const abilitati = state.archivio.dispositiviAbilitati;
      const attuali = abilitati[peer] ?? [];
      if (nota === undefined) {
        if (attuali.includes(deviceId))
          abilitati[peer] = attuali.filter(d => d !== deviceId);
      } else if (!attuali.includes(deviceId)) {
        abilitati[peer] = [...attuali.slice(-4), deviceId];
      }
    },
  },
  extraReducers: builder => {
    builder
      .addCase(contattoBloccato, (state, { payload }) =>
        dimenticaContatto(state, payload),
      )
      .addCase(contattoRimosso, (state, { payload }) =>
        dimenticaContatto(state, payload),
      )
      .addCase(relazioneDisattivata, (state, { payload }) => {
        delete state.archivio.dispositiviAbilitati[payload];
        if (state.archivio.consegne) delete state.archivio.consegne[payload];
      })
      .addCase(relayConnesso, (state, { payload }) => {
        for (const id of payload?.blockedIds ?? [])
          dimenticaContatto(state, id);
      })
      .addCase(statoDispositiviResettato, () => initialState)
      .addCase(identitaLocaleBloccata, () => initialState)
      .addCase(identitaLocaleAssente, () => initialState);
  },
});

export const {
  fotoProfiloAccodata,
  fotoProfiloCaricate,
  fotoProfiloRicevuta,
  fotoProfiloSalvata,
  fotoProfiloNonSalvata,
  supportoFotoProfiloRicevuto,
} = fotoProfiloSlice.actions;
export const fotoProfiloReducer = fotoProfiloSlice.reducer;

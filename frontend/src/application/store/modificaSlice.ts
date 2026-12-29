import { createSlice, isAnyOf, type PayloadAction } from '@reduxjs/toolkit';
import { conversazioneSelezionata } from './conversazioniSlice';
import {
  contattoBloccato,
  contattoRimosso,
  gruppoSciolto,
  gruppoSelezionato,
  messaggiSalvatiSelezionati,
  cronologieLocaliEliminate,
} from './eventi';
import { identitaLocaleAssente } from './identitaLocaleSlice';
import type { EditTarget } from './modifiche';

export type ModificaInCorso = {
  target: EditTarget;
  messageId: string;
  originale: string;
  testo: string;
};

// Keep this temporary text separate from the ordinary, persisted chat draft.
const modificaSlice = createSlice({
  name: 'modifica',
  initialState: null as ModificaInCorso | null,
  reducers: {
    modificaIniziata: (_state, { payload }: PayloadAction<ModificaInCorso>) =>
      payload,
    testoModificaCambiato: (state, { payload }: PayloadAction<string>) => {
      if (state) state.testo = payload;
    },
    modificaChiusa: () => null,
  },
  extraReducers: builder => {
    builder
      .addCase(cronologieLocaliEliminate, (state, { payload }) => {
        if (
          state?.target.scope === 'contatto' &&
          payload.contatti.includes(state.target.tacitusId)
        )
          return null;
        if (
          state?.target.scope === 'gruppo' &&
          payload.gruppi.includes(state.target.groupId)
        )
          return null;
        return state;
      })
      .addCase(identitaLocaleAssente, () => null)
      .addCase(gruppoSciolto, (state, { payload }) =>
        state?.target.scope === 'gruppo' && state.target.groupId === payload
          ? null
          : state,
      )
      .addMatcher(
        isAnyOf(contattoBloccato, contattoRimosso),
        (state, { payload }) =>
          state?.target.scope === 'contatto' &&
          state.target.tacitusId === payload
            ? null
            : state,
      )
      .addMatcher(
        isAnyOf(
          conversazioneSelezionata,
          gruppoSelezionato,
          messaggiSalvatiSelezionati,
        ),
        () => null,
      );
  },
});

export const { modificaIniziata, testoModificaCambiato, modificaChiusa } =
  modificaSlice.actions;
export const modificaReducer = modificaSlice.reducer;

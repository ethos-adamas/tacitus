import { createSlice, original, type PayloadAction } from '@reduxjs/toolkit';
import {
  applicaMessaggioFissato,
  unisciMessaggiFissati,
} from '../../domain/conversazioni';
import {
  applicaReazione,
  type Messaggio,
  type MessaggioFissato,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import { unisciMessaggiCronologici } from '../../domain/mergeIdentita';
import {
  creaMessaggiSalvati,
  type MessaggiSalvati,
  type OrigineNota,
} from '../../domain/messaggiSalvati';
import type { TacitusId } from '../../domain/tacitusId';
import { conversazioneSelezionata } from './conversazioniSlice';
import { messaggioAggiornato } from './modifiche';
import { gruppoSelezionato, messaggiSalvatiSelezionati } from './eventi';
import { identitaLocaleAssente } from './identitaLocaleSlice';

export type MessaggiSalvatiState = {
  dati: MessaggiSalvati;
  aperta: boolean;
};

const initialState: MessaggiSalvatiState = {
  dati: creaMessaggiSalvati(),
  aperta: false,
};

const messaggiSalvatiSlice = createSlice({
  name: 'messaggiSalvati',
  initialState,
  reducers: {
    messaggiSalvatiCaricati: (
      _state,
      {
        payload,
      }: PayloadAction<
        Pick<MessaggiSalvati, 'bozza' | 'messaggi' | 'messaggiFissati'>
      >,
    ): MessaggiSalvatiState => ({
      dati: {
        bozza: payload.bozza,
        messaggi: payload.messaggi,
        messaggiFissati: payload.messaggiFissati ?? [],
      },
      aperta: false,
    }),
    bozzaSalvatiAggiornata: (state, { payload }: PayloadAction<string>) => {
      state.dati.bozza = payload;
    },
    rispostaSalvatiImpostata: (
      state,
      { payload }: PayloadAction<RiferimentoRisposta | undefined>,
    ) => {
      if (payload) {
        state.dati.rispostaInCorso = payload;
      } else {
        delete state.dati.rispostaInCorso;
      }
    },
    messaggioSalvatoAggiunto: (
      state,
      { payload }: PayloadAction<Messaggio>,
    ) => {
      if (!state.dati.messaggi.some(item => item.id === payload.id)) {
        state.dati.messaggi.push(payload);
      }
      if (
        !payload.album &&
        !payload.file &&
        !payload.vocale &&
        !payload.origine
      ) {
        state.dati.bozza = '';
        delete state.dati.rispostaInCorso;
      }
    },
    reazioneSalvataApplicata: (
      state,
      {
        payload,
      }: PayloadAction<{
        targetMessageId: string;
        autoreId: TacitusId;
        emoji: string | null;
      }>,
    ) => {
      const { messaggi } = applicaReazione(
        state.dati.messaggi,
        payload.targetMessageId,
        payload.autoreId,
        payload.emoji,
      );
      state.dati.messaggi = messaggi;
    },
    messaggiSalvatiUniti: (
      state,
      { payload }: PayloadAction<Messaggio[] | { origini: OrigineNota[] }>,
    ) => {
      if (!Array.isArray(payload)) {
        const byId = new Map(payload.origini.map(item => [item.id, item]));
        // Only draft notes we actually repair, even on a large saved history.
        const notes = original(state.dati.messaggi)!;
        for (let index = 0; index < notes.length; index += 1) {
          const note = notes[index];
          const item = byId.get(note.id);
          if (!item) continue;
          if (
            !note.origine &&
            note.direzione === 'inviato' &&
            note.creatoIl === item.creatoIl
          )
            state.dati.messaggi[index].origine = item.origine;
          byId.delete(note.id);
          if (!byId.size) break;
        }
        return;
      }
      const { uniti } = unisciMessaggiCronologici(state.dati.messaggi, payload);
      state.dati.messaggi = uniti;
    },
    reazioneSalvataSincronizzataApplicata: (
      state,
      {
        payload,
      }: PayloadAction<{
        targetMessageId: string;
        autoreId: TacitusId;
        emoji: string | null;
      }>,
    ) => {
      const { messaggi } = applicaReazione(
        state.dati.messaggi,
        payload.targetMessageId,
        payload.autoreId,
        payload.emoji,
      );
      state.dati.messaggi = messaggi;
    },
    messaggioSalvatoFissatoApplicato: (
      state,
      {
        payload,
      }: PayloadAction<{
        targetMessageId: string;
        fissato: boolean;
        fissatoIl: number;
        fissatoDa: TacitusId;
      }>,
    ) => {
      if (
        payload.fissato &&
        !state.dati.messaggi.some(item => item.id === payload.targetMessageId)
      ) {
        return;
      }
      state.dati.messaggiFissati = applicaMessaggioFissato(
        state.dati.messaggiFissati ?? [],
        payload.targetMessageId,
        payload.fissato,
        payload.fissatoIl,
        payload.fissatoDa,
      );
    },
    messaggioSalvatoFissatoSincronizzatoApplicato: (
      state,
      {
        payload,
      }: PayloadAction<{
        targetMessageId: string;
        fissato: boolean;
        fissatoIl: number;
        fissatoDa: TacitusId;
      }>,
    ) => {
      state.dati.messaggiFissati = applicaMessaggioFissato(
        state.dati.messaggiFissati ?? [],
        payload.targetMessageId,
        payload.fissato,
        payload.fissatoIl,
        payload.fissatoDa,
      );
    },
    messaggiSalvatiFissatiUniti: (
      state,
      { payload }: PayloadAction<MessaggioFissato[]>,
    ) => {
      state.dati.messaggiFissati = unisciMessaggiFissati(
        state.dati.messaggiFissati ?? [],
        payload,
      );
    },
  },
  extraReducers: builder => {
    builder
      .addCase(messaggioAggiornato, (state, { payload: { index, op } }) => {
        if (
          op.kind === 'messaggio.salvato' &&
          state.dati.messaggi[index]?.id === op.messaggio.id
        ) {
          state.dati.messaggi[index] = op.messaggio;
        }
      })
      .addCase(messaggiSalvatiSelezionati, (state, { payload }) => {
        state.aperta = payload;
      })
      .addCase(conversazioneSelezionata, (state, { payload }) => {
        if (payload !== undefined) {
          state.aperta = false;
        }
      })
      .addCase(gruppoSelezionato, (state, { payload }) => {
        if (payload !== undefined) {
          state.aperta = false;
        }
      })
      .addCase(identitaLocaleAssente, () => initialState);
  },
});

export const {
  bozzaSalvatiAggiornata,
  messaggiSalvatiCaricati,
  messaggiSalvatiFissatiUniti,
  messaggiSalvatiUniti,
  messaggioSalvatoAggiunto,
  messaggioSalvatoFissatoApplicato,
  messaggioSalvatoFissatoSincronizzatoApplicato,
  reazioneSalvataApplicata,
  reazioneSalvataSincronizzataApplicata,
  rispostaSalvatiImpostata,
} = messaggiSalvatiSlice.actions;
export const messaggiSalvatiReducer = messaggiSalvatiSlice.reducer;

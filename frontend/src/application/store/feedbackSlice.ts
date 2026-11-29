import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { relayConnesso } from './eventi';

export type FeedbackState = {
  errore?: string;
  avviso?: string;
};

const CONNECTION_ERROR_MESSAGE = 'Connessione al server non riuscita.';

const feedbackSlice = createSlice({
  name: 'feedback',
  initialState: {} as FeedbackState,
  reducers: {
    erroreMostrato: (state, { payload }: PayloadAction<string>) => {
      state.errore = payload;
    },
    erroreNascosto: state => {
      state.errore = undefined;
    },
    avvisoMostrato: (state, { payload }: PayloadAction<string>) => {
      state.avviso = payload;
    },
    avvisoNascosto: state => {
      state.avviso = undefined;
    },
  },
  extraReducers: builder => {
    builder.addCase(relayConnesso, state => {
      if (state.errore === CONNECTION_ERROR_MESSAGE) {
        state.errore = undefined;
      }
    });
  },
});

export const {
  avvisoMostrato,
  avvisoNascosto,
  erroreMostrato,
  erroreNascosto,
} = feedbackSlice.actions;
export const feedbackReducer = feedbackSlice.reducer;

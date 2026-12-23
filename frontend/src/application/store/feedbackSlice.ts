import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { relayConnesso } from './eventi';

export type FeedbackState = {
  errore?: string;
  erroreSequenza: number;
  avviso?: string;
};

const CONNECTION_ERROR_MESSAGE = 'Connessione non riuscita.';

const initialState: FeedbackState = {
  erroreSequenza: 0,
};

const feedbackSlice = createSlice({
  name: 'feedback',
  initialState,
  reducers: {
    erroreMostrato: (state, { payload }: PayloadAction<string>) => {
      state.errore = payload;
      state.erroreSequenza += 1;
      state.avviso = undefined;
    },
    erroreNascosto: state => {
      state.errore = undefined;
    },
    avvisoMostrato: (state, { payload }: PayloadAction<string>) => {
      state.avviso = payload;
      state.errore = undefined;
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

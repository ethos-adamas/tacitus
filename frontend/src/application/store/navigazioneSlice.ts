import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

export type MessaggioDaRaggiungere = {
  scopeId: string;
  messageId: string;
  nonce: number;
};

type NavigazioneState = {
  contattiRidotti: boolean;
  archivioAperto: boolean;
  messaggioDaRaggiungere?: MessaggioDaRaggiungere;
  prossimoNonceNavigazione: number;
};

const initialState: NavigazioneState = {
  contattiRidotti: false,
  archivioAperto: false,
  prossimoNonceNavigazione: 1,
};

const navigazioneSlice = createSlice({
  name: 'navigazione',
  initialState,
  reducers: {
    pannelloContattiAlternato: state => {
      state.contattiRidotti = !state.contattiRidotti;
    },
    pannelloContattiImpostato: (state, action: PayloadAction<boolean>) => {
      state.contattiRidotti = action.payload;
    },
    vistaArchivioImpostata: (state, action: PayloadAction<boolean>) => {
      state.archivioAperto = action.payload;
    },
    navigazioneMessaggioRichiesta: (
      state,
      action: PayloadAction<{ scopeId: string; messageId: string }>,
    ) => {
      state.messaggioDaRaggiungere = {
        scopeId: action.payload.scopeId,
        messageId: action.payload.messageId,
        nonce: state.prossimoNonceNavigazione,
      };
      state.prossimoNonceNavigazione += 1;
    },
    navigazioneMessaggioCompletata: state => {
      delete state.messaggioDaRaggiungere;
    },
  },
});

export const {
  navigazioneMessaggioCompletata,
  navigazioneMessaggioRichiesta,
  pannelloContattiAlternato,
  pannelloContattiImpostato,
  vistaArchivioImpostata,
} = navigazioneSlice.actions;
export const navigazioneReducer = navigazioneSlice.reducer;

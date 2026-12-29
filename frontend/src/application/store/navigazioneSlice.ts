import type { ChiaveChat } from '../../domain/elencoChat';
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

export type MessaggioDaRaggiungere = {
  scopeId: string;
  messageId: string;
  nonce: number;
};

type NavigazioneState = {
  selezioneChat?: Partial<Record<ChiaveChat, true>>;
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
    selezioneChatAvviata: (
      state,
      { payload }: PayloadAction<ChiaveChat | undefined>,
    ) => {
      state.selezioneChat = {};
      if (payload) state.selezioneChat[payload] = true;
      state.contattiRidotti = false;
    },
    selezioneChatAlternata: (state, { payload }: PayloadAction<ChiaveChat>) => {
      if (!state.selezioneChat) return;
      if (state.selezioneChat[payload]) delete state.selezioneChat[payload];
      else state.selezioneChat[payload] = true;
    },
    selezioneChatChiusa: state => {
      delete state.selezioneChat;
    },
    pannelloContattiAlternato: state => {
      state.contattiRidotti = !state.contattiRidotti;
    },
    pannelloContattiImpostato: (state, action: PayloadAction<boolean>) => {
      if (action.payload) delete state.selezioneChat;
      state.contattiRidotti = action.payload;
    },
    vistaArchivioImpostata: (state, action: PayloadAction<boolean>) => {
      delete state.selezioneChat;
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
  selezioneChatAvviata,
  selezioneChatAlternata,
  selezioneChatChiusa,
  navigazioneMessaggioCompletata,
  navigazioneMessaggioRichiesta,
  pannelloContattiAlternato,
  pannelloContattiImpostato,
  vistaArchivioImpostata,
} = navigazioneSlice.actions;
export const navigazioneReducer = navigazioneSlice.reducer;

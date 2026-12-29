import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { StickerLibrary } from '../../domain/sticker';
import { statoDispositiviResettato } from './dispositiviSlice';
import {
  identitaLocaleAssente,
  identitaLocaleBloccata,
  identitaLocaleSostituitaDaAltraScheda,
} from './identitaLocaleSlice';

const empty: StickerLibrary = { packs: [], recent: [] };
const stickerSlice = createSlice({
  name: 'sticker',
  initialState: empty,
  reducers: {
    catalogoStickerCaricato: (_, { payload }: PayloadAction<StickerLibrary>) =>
      payload,
  },
  extraReducers: builder => {
    builder
      .addCase(statoDispositiviResettato, () => empty)
      .addCase(identitaLocaleAssente, () => empty)
      .addCase(identitaLocaleBloccata, () => empty)
      .addCase(identitaLocaleSostituitaDaAltraScheda, () => empty);
  },
});
export const { catalogoStickerCaricato } = stickerSlice.actions;
export const stickerReducer = stickerSlice.reducer;

import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { emptyGifLibrary, type GifLibrary } from '../../domain/gif';
import { statoDispositiviResettato } from './dispositiviSlice';
import {
  identitaLocaleAssente,
  identitaLocaleBloccata,
  identitaLocaleSostituitaDaAltraScheda,
} from './identitaLocaleSlice';

type GifState = { library: GifLibrary; available: string[] };
const empty: GifState = { library: emptyGifLibrary, available: [] };
const gifSlice = createSlice({
  name: 'gif',
  initialState: empty,
  reducers: {
    gifLibraryLoaded: (_, { payload }: PayloadAction<GifState>) => payload,
    gifChoiceSaved: (_, { payload }: PayloadAction<GifState>) => payload,
  },
  extraReducers: builder => {
    builder
      .addCase(statoDispositiviResettato, () => empty)
      .addCase(identitaLocaleAssente, () => empty)
      .addCase(identitaLocaleBloccata, () => empty)
      .addCase(identitaLocaleSostituitaDaAltraScheda, () => empty);
  },
});
export const { gifLibraryLoaded, gifChoiceSaved } = gifSlice.actions;
export const gifReducer = gifSlice.reducer;

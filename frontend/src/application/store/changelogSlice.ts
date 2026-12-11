import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  confrontaVersioni,
  normalizzaVersioneChangelog,
} from '../../domain/changelog';
import { loadLastReadChangelogVersion } from '../../infrastructure/version/changelogStorage';

export type ChangelogState = {
  ultimaVersioneLetta?: string;
};

const createInitialState = (): ChangelogState => ({
  ultimaVersioneLetta: loadLastReadChangelogVersion(),
});

const changelogSlice = createSlice({
  name: 'changelog',
  initialState: createInitialState,
  reducers: {
    changelogSegnatoComeLetto: (state, { payload }: PayloadAction<string>) => {
      const normalized = normalizzaVersioneChangelog(payload);
      if (!normalized) return;
      if (
        !state.ultimaVersioneLetta ||
        confrontaVersioni(normalized, state.ultimaVersioneLetta) > 0
      ) {
        state.ultimaVersioneLetta = normalized;
      }
    },
    changelogStatoSincronizzato: (
      state,
      { payload }: PayloadAction<string | undefined>,
    ) => {
      state.ultimaVersioneLetta =
        payload !== undefined
          ? normalizzaVersioneChangelog(payload)
          : undefined;
    },
  },
});

export const { changelogSegnatoComeLetto, changelogStatoSincronizzato } =
  changelogSlice.actions;
export const changelogReducer = changelogSlice.reducer;

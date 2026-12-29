import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { GroupId } from '../../domain/gruppi';
import type { OutboxItem } from '../../domain/persistenza';
import { erroreMostrato } from './feedbackSlice';
import type { TacitusId } from '../../domain/tacitusId';

export const MAX_OUTBOX_ITEMS = 500;

export type { OutboxItem };

export type OutboxState = {
  items: OutboxItem[];
};

const initialState: OutboxState = {
  items: [],
};

export const OUTBOX_FULL_MESSAGE =
  'Troppi messaggi in attesa. Riprova dopo la riconnessione.';

export const spazioInOutbox = (
  outbox: OutboxState | undefined,
  id: string,
): boolean =>
  !outbox ||
  outbox.items.length < MAX_OUTBOX_ITEMS ||
  outbox.items.some(item => item.id === id);

export const verificaCapienzaOutbox = (
  outbox: OutboxState | undefined,
  id: string,
  dispatch: (action: ReturnType<typeof erroreMostrato>) => unknown,
): boolean => {
  if (spazioInOutbox(outbox, id)) return true;
  dispatch(erroreMostrato(OUTBOX_FULL_MESSAGE));
  return false;
};

const outboxSlice = createSlice({
  name: 'outbox',
  initialState,
  reducers: {
    outboxCaricata: (state, { payload }: PayloadAction<OutboxItem[]>) => {
      state.items = payload.slice(-MAX_OUTBOX_ITEMS);
    },
    outboxAccodata: (state, { payload }: PayloadAction<OutboxItem>) => {
      if (!spazioInOutbox(state, payload.id)) return;
      const filtered = state.items.filter(item => item.id !== payload.id);
      filtered.push(payload);
      state.items = filtered;
    },
    outboxRimossa: (state, { payload }: PayloadAction<string>) => {
      state.items = state.items.filter(item => item.id !== payload);
    },
    outboxContattoPulita: (state, { payload }: PayloadAction<TacitusId>) => {
      state.items = state.items.filter(
        item => !('contattoId' in item && item.contattoId === payload),
      );
    },
    outboxGruppoPulita: (state, { payload }: PayloadAction<GroupId>) => {
      state.items = state.items.filter(
        item => !('groupId' in item && item.groupId === payload),
      );
    },
    outboxSvuotata: state => {
      state.items = [];
    },
  },
});

export const {
  outboxAccodata,
  outboxCaricata,
  outboxContattoPulita,
  outboxGruppoPulita,
  outboxRimossa,
  outboxSvuotata,
} = outboxSlice.actions;
export const outboxReducer = outboxSlice.reducer;

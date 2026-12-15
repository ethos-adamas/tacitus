import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { GroupId } from '../../domain/gruppi';
import type { OutboxItem } from '../../domain/persistenza';
import type { TacitusId } from '../../domain/tacitusId';

export const MAX_OUTBOX_ITEMS = 500;

export type { OutboxItem };

export type OutboxState = {
  items: OutboxItem[];
};

const initialState: OutboxState = {
  items: [],
};

const outboxSlice = createSlice({
  name: 'outbox',
  initialState,
  reducers: {
    outboxCaricata: (state, { payload }: PayloadAction<OutboxItem[]>) => {
      state.items = payload.slice(-MAX_OUTBOX_ITEMS);
    },
    outboxAccodata: (state, { payload }: PayloadAction<OutboxItem>) => {
      const filtered = state.items.filter(item => item.id !== payload.id);
      filtered.push(payload);
      state.items =
        filtered.length > MAX_OUTBOX_ITEMS
          ? filtered.slice(filtered.length - MAX_OUTBOX_ITEMS)
          : filtered;
    },
    outboxRimossa: (state, { payload }: PayloadAction<string>) => {
      state.items = state.items.filter(item => item.id !== payload);
    },
    outboxContattoPulita: (state, { payload }: PayloadAction<TacitusId>) => {
      state.items = state.items.filter(
        item =>
          !(
            (item.kind === 'contatto.messaggio' ||
              item.kind === 'contatto.reazione' ||
              item.kind === 'contatto.pin' ||
              item.kind === 'contatto.vocale') &&
            item.contattoId === payload
          ),
      );
    },
    outboxGruppoPulita: (state, { payload }: PayloadAction<GroupId>) => {
      state.items = state.items.filter(
        item =>
          !(
            (item.kind === 'gruppo.messaggio' ||
              item.kind === 'gruppo.reazione' ||
              item.kind === 'gruppo.pin' ||
              item.kind === 'gruppo.vocale') &&
            item.groupId === payload
          ),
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

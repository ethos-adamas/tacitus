import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { GroupId } from '../../domain/gruppi';
import type {
  ContattoCondiviso,
  RiferimentoRisposta,
} from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';

export const MAX_OUTBOX_ITEMS = 500;

export type OutboxItem =
  | {
      id: string;
      kind: 'contatto.messaggio';
      contattoId: TacitusId;
      testo: string;
      creatoIl: number;
      rispostaA?: RiferimentoRisposta;
      contattoCondiviso?: ContattoCondiviso;
    }
  | {
      id: string;
      kind: 'contatto.reazione';
      contattoId: TacitusId;
      messageId: string;
      emoji: string | null;
      creatoIl: number;
    }
  | {
      id: string;
      kind: 'gruppo.messaggio';
      groupId: GroupId;
      testo: string;
      creatoIl: number;
      rispostaA?: RiferimentoRisposta;
      menzioni?: TacitusId[];
      contattoCondiviso?: ContattoCondiviso;
    }
  | {
      id: string;
      kind: 'gruppo.reazione';
      groupId: GroupId;
      messageId: string;
      emoji: string | null;
      creatoIl: number;
    };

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
              item.kind === 'contatto.reazione') &&
            item.contattoId === payload
          ),
      );
    },
    outboxGruppoPulita: (state, { payload }: PayloadAction<GroupId>) => {
      state.items = state.items.filter(
        item =>
          !(
            (item.kind === 'gruppo.messaggio' ||
              item.kind === 'gruppo.reazione') &&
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

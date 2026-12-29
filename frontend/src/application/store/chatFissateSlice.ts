import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  alternaChatFissata,
  chiaveChatContatto,
  chiaveChatGruppo,
  normalizzaChatArchiviate,
  normalizzaChatFissate,
  riordinaChatFissate,
  type ChiaveChat,
} from '../../domain/elencoChat';
import {
  archivioChatImpostato,
  chatArchiviataAlternata,
  chatArchiviateSincronizzateApplicate,
} from './chatArchiviateSlice';
import { contattoBloccato, contattoRimosso, relayConnesso } from './eventi';
import { gruppoEliminatoLocalmente } from './gruppiSlice';

export type ChatFissateState = {
  ordine: ChiaveChat[];
  aggiornatoIl?: number;
};

const initialState: ChatFissateState = {
  ordine: [],
};

const nextUpdatedAt = (
  current: number | undefined,
  provided?: number,
): number => {
  const candidate =
    provided !== undefined && Number.isSafeInteger(provided) && provided > 0
      ? provided
      : Math.max(1, Date.now());
  return current !== undefined ? Math.max(candidate, current + 1) : candidate;
};

const sameOrder = (
  left: readonly ChiaveChat[],
  right: readonly ChiaveChat[],
): boolean =>
  left.length === right.length &&
  left.every((item, index) => item === right[index]);

const removePinnedKey = (state: ChatFissateState, chiave: ChiaveChat): void => {
  if (!state.ordine.includes(chiave)) return;
  state.ordine = state.ordine.filter(item => item !== chiave);
};

const chatFissateSlice = createSlice({
  name: 'chatFissate',
  initialState,
  reducers: {
    chatFissateCaricate: (
      _state,
      { payload }: PayloadAction<ChatFissateState>,
    ): ChatFissateState => ({
      ordine: normalizzaChatFissate(payload.ordine),
      ...(payload.aggiornatoIl !== undefined
        ? { aggiornatoIl: payload.aggiornatoIl }
        : {}),
    }),
    chatFissataAlternata: (
      state,
      {
        payload,
      }: PayloadAction<
        ChiaveChat | { chiave: ChiaveChat; aggiornatoIl?: number }
      >,
    ) => {
      const chiave = typeof payload === 'string' ? payload : payload.chiave;
      const providedUpdatedAt =
        typeof payload === 'string' ? undefined : payload.aggiornatoIl;
      const next = alternaChatFissata(state.ordine, chiave);
      if (sameOrder(state.ordine, next)) return;
      state.ordine = next;
      state.aggiornatoIl = nextUpdatedAt(state.aggiornatoIl, providedUpdatedAt);
    },
    chatFissateRiordinate: (
      state,
      {
        payload,
      }: PayloadAction<{
        chiave: ChiaveChat;
        nuovoIndice: number;
        chiaviVisibili?: readonly ChiaveChat[];
        aggiornatoIl?: number;
      }>,
    ) => {
      const next = riordinaChatFissate(
        state.ordine,
        payload.chiave,
        payload.nuovoIndice,
        payload.chiaviVisibili,
      );
      if (sameOrder(state.ordine, next)) return;
      state.ordine = next;
      state.aggiornatoIl = nextUpdatedAt(
        state.aggiornatoIl,
        payload.aggiornatoIl,
      );
    },
    chatFissateSincronizzateApplicate: (
      state,
      {
        payload,
      }: PayloadAction<{ ordine: ChiaveChat[]; aggiornatoIl: number }>,
    ) => {
      if (
        state.aggiornatoIl !== undefined &&
        payload.aggiornatoIl <= state.aggiornatoIl
      ) {
        return;
      }
      state.ordine = normalizzaChatFissate(payload.ordine);
      state.aggiornatoIl = payload.aggiornatoIl;
    },
  },
  extraReducers: builder => {
    builder
      .addCase(contattoRimosso, (state, { payload }) => {
        removePinnedKey(state, chiaveChatContatto(payload));
      })
      .addCase(contattoBloccato, (state, { payload }) => {
        removePinnedKey(state, chiaveChatContatto(payload));
      })
      .addCase(relayConnesso, (state, { payload }) => {
        if (!payload?.blockedIds?.length || state.ordine.length === 0) return;
        const blockedKeys = new Set<ChiaveChat>(
          payload.blockedIds.map(chiaveChatContatto),
        );
        const filtered = state.ordine.filter(item => !blockedKeys.has(item));
        if (filtered.length !== state.ordine.length) {
          state.ordine = filtered;
        }
      })
      .addCase(gruppoEliminatoLocalmente, (state, { payload }) => {
        removePinnedKey(state, chiaveChatGruppo(payload));
      })
      .addCase(archivioChatImpostato, (state, { payload }) => {
        const archived = new Set(payload.chiavi);
        state.ordine = state.ordine.filter(key => !archived.has(key));
      })
      .addCase(chatArchiviataAlternata, (state, { payload }) => {
        const chiave = typeof payload === 'string' ? payload : payload.chiave;
        removePinnedKey(state, chiave);
      })
      .addCase(chatArchiviateSincronizzateApplicate, (state, { payload }) => {
        if (state.ordine.length === 0 || payload.chiavi.length === 0) return;
        const archivedKeys = new Set<ChiaveChat>(
          normalizzaChatArchiviate(payload.chiavi),
        );
        const filtered = state.ordine.filter(item => !archivedKeys.has(item));
        if (filtered.length !== state.ordine.length) {
          state.ordine = filtered;
        }
      });
  },
});

export const {
  chatFissataAlternata,
  chatFissateCaricate,
  chatFissateRiordinate,
  chatFissateSincronizzateApplicate,
} = chatFissateSlice.actions;
export const chatFissateReducer = chatFissateSlice.reducer;

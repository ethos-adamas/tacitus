import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  alternaChatArchiviata,
  chiaveChatContatto,
  chiaveChatGruppo,
  normalizzaChatArchiviate,
  type ChiaveChat,
} from '../../domain/elencoChat';
import { contattoBloccato, contattoRimosso, relayConnesso } from './eventi';
import { gruppoEliminatoLocalmente } from './gruppiSlice';

export type ChatArchiviateState = {
  chiavi: ChiaveChat[];
  rimuoviAllArrivoMessaggio: boolean;
  aggiornatoIl?: number;
};

const initialState: ChatArchiviateState = {
  chiavi: [],
  rimuoviAllArrivoMessaggio: true,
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

const sameKeys = (
  left: readonly ChiaveChat[],
  right: readonly ChiaveChat[],
): boolean =>
  left.length === right.length &&
  left.every((item, index) => item === right[index]);

const removeArchivedKey = (
  state: ChatArchiviateState,
  chiave: ChiaveChat,
): void => {
  if (!state.chiavi.includes(chiave)) return;
  state.chiavi = state.chiavi.filter(item => item !== chiave);
};

const chatArchiviateSlice = createSlice({
  name: 'chatArchiviate',
  initialState,
  reducers: {
    chatArchiviateCaricate: (
      _state,
      {
        payload,
      }: PayloadAction<{
        chiavi: readonly ChiaveChat[];
        rimuoviAllArrivoMessaggio?: boolean;
        aggiornatoIl?: number;
      }>,
    ): ChatArchiviateState => ({
      chiavi: normalizzaChatArchiviate(payload.chiavi),
      rimuoviAllArrivoMessaggio: payload.rimuoviAllArrivoMessaggio ?? true,
      ...(payload.aggiornatoIl !== undefined
        ? { aggiornatoIl: payload.aggiornatoIl }
        : {}),
    }),
    archivioChatImpostato: (
      state,
      {
        payload,
      }: PayloadAction<{ chiavi: ChiaveChat[]; aggiornatoIl: number }>,
    ) => {
      if (sameKeys(state.chiavi, payload.chiavi)) return;
      state.chiavi = payload.chiavi;
      state.aggiornatoIl = nextUpdatedAt(
        state.aggiornatoIl,
        payload.aggiornatoIl,
      );
    },
    chatArchiviataAlternata: (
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
      const next = alternaChatArchiviata(state.chiavi, chiave);
      if (sameKeys(state.chiavi, next)) return;
      state.chiavi = next;
      state.aggiornatoIl = nextUpdatedAt(state.aggiornatoIl, providedUpdatedAt);
    },
    chatRimossaDaArchivio: (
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
      if (!state.chiavi.includes(chiave)) return;
      state.chiavi = state.chiavi.filter(item => item !== chiave);
      state.aggiornatoIl = nextUpdatedAt(state.aggiornatoIl, providedUpdatedAt);
    },
    rimuoviArchivioSuMessaggioImpostato: (
      state,
      {
        payload,
      }: PayloadAction<boolean | { valore: boolean; aggiornatoIl?: number }>,
    ) => {
      const valore = typeof payload === 'boolean' ? payload : payload.valore;
      const providedUpdatedAt =
        typeof payload === 'boolean' ? undefined : payload.aggiornatoIl;
      if (state.rimuoviAllArrivoMessaggio === valore) return;
      state.rimuoviAllArrivoMessaggio = valore;
      state.aggiornatoIl = nextUpdatedAt(state.aggiornatoIl, providedUpdatedAt);
    },
    chatArchiviateSincronizzateApplicate: (
      state,
      {
        payload,
      }: PayloadAction<{
        chiavi: ChiaveChat[];
        rimuoviAllArrivoMessaggio?: boolean;
        aggiornatoIl: number;
      }>,
    ) => {
      if (
        state.aggiornatoIl !== undefined &&
        payload.aggiornatoIl <= state.aggiornatoIl
      ) {
        return;
      }
      state.chiavi = normalizzaChatArchiviate(payload.chiavi);
      if (payload.rimuoviAllArrivoMessaggio !== undefined) {
        state.rimuoviAllArrivoMessaggio = payload.rimuoviAllArrivoMessaggio;
      }
      state.aggiornatoIl = payload.aggiornatoIl;
    },
  },
  extraReducers: builder => {
    builder
      .addCase(contattoRimosso, (state, { payload }) => {
        removeArchivedKey(state, chiaveChatContatto(payload));
      })
      .addCase(contattoBloccato, (state, { payload }) => {
        removeArchivedKey(state, chiaveChatContatto(payload));
      })
      .addCase(relayConnesso, (state, { payload }) => {
        if (!payload?.blockedIds?.length || state.chiavi.length === 0) return;
        const blockedKeys = new Set<ChiaveChat>(
          payload.blockedIds.map(chiaveChatContatto),
        );
        const filtered = state.chiavi.filter(item => !blockedKeys.has(item));
        if (filtered.length !== state.chiavi.length) {
          state.chiavi = filtered;
        }
      })
      .addCase(gruppoEliminatoLocalmente, (state, { payload }) => {
        removeArchivedKey(state, chiaveChatGruppo(payload));
      });
  },
});

export const {
  archivioChatImpostato,
  chatArchiviataAlternata,
  chatArchiviateCaricate,
  chatArchiviateSincronizzateApplicate,
  chatRimossaDaArchivio,
  rimuoviArchivioSuMessaggioImpostato,
} = chatArchiviateSlice.actions;
export const chatArchiviateReducer = chatArchiviateSlice.reducer;

import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  normalizzaNicknameContestoGruppo,
  normalizzaNicknameLocale,
  OFFLINE_DELIVERY_FEATURE,
  type Blocco,
  type Contatto,
  type IntentoDiContatto,
  type Relazione,
  type RichiestaContattoRicevuta,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import {
  codaDrenata,
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  contattoSbloccato,
  intentoDiContattoAnnullato,
  intentoDiContattoCreato,
  presenzaContattoCambiata,
  relazioneDisattivata,
  relayConnesso,
  ricevutaRiconnessioneSalvata,
  richiestaContattoRicevuta,
  richiestaContattoRimossa,
} from './eventi';

export type RelazioniState = {
  blocchi: Record<TacitusId, Blocco>;
  intenti: Record<TacitusId, IntentoDiContatto>;
  richiesteRicevute: Record<TacitusId, RichiestaContattoRicevuta>;
  contatti: Record<TacitusId, Contatto>;
  relazioni: Record<TacitusId, Relazione>;
  peerFeatures: Record<TacitusId, string[]>;
  dispositiviOnlinePerContatto: Record<TacitusId, string[]>;
  nicknamesIntentiSospesi: Record<TacitusId, string>;
};

const initialState: RelazioniState = {
  blocchi: {},
  intenti: {},
  richiesteRicevute: {},
  contatti: {},
  relazioni: {},
  peerFeatures: {},
  dispositiviOnlinePerContatto: {},
  nicknamesIntentiSospesi: {},
};

const isPositiveSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const mergeAddedAt = (
  existing?: number,
  incoming?: number,
): number | undefined => {
  const left = isPositiveSafeInt(existing) ? existing : undefined;
  const right = isPositiveSafeInt(incoming) ? incoming : undefined;
  if (left !== undefined && right !== undefined) {
    return Math.min(left, right);
  }
  return left ?? right;
};

const relazioniSlice = createSlice({
  name: 'relazioni',
  initialState,
  reducers: {
    relazioniCaricate: (
      _state,
      {
        payload,
      }: PayloadAction<
        Omit<
          RelazioniState,
          | 'dispositiviOnlinePerContatto'
          | 'nicknamesIntentiSospesi'
          | 'peerFeatures'
          | 'richiesteRicevute'
        >
      >,
    ) => ({
      blocchi: payload.blocchi,
      intenti: payload.intenti,
      richiesteRicevute: {},
      contatti: payload.contatti,
      relazioni: payload.relazioni,
      peerFeatures: {},
      dispositiviOnlinePerContatto: {},
      nicknamesIntentiSospesi: {},
    }),
    intentoCreato: (
      state,
      {
        payload,
      }: PayloadAction<
        TacitusId | { tacitusId: TacitusId; nicknameContestoGruppo?: string }
      >,
    ) => {
      const tacitusId =
        typeof payload === 'string' ? payload : payload.tacitusId;
      const incomingNickname =
        typeof payload === 'string'
          ? undefined
          : normalizzaNicknameContestoGruppo(payload.nicknameContestoGruppo);
      const effectiveNickname =
        incomingNickname ??
        state.intenti[tacitusId]?.nicknameContestoGruppo ??
        state.nicknamesIntentiSospesi[tacitusId];
      delete state.nicknamesIntentiSospesi[tacitusId];
      state.intenti[tacitusId] = effectiveNickname
        ? { tacitusId, nicknameContestoGruppo: effectiveNickname }
        : { tacitusId };
    },
    relazioneSincronizzataApplicata: (
      state,
      {
        payload,
      }: PayloadAction<{
        contatto: Contatto;
        relazione: Relazione;
        nicknameLocale?: string | null;
      }>,
    ) => {
      const id = payload.contatto.tacitusId;
      if (state.blocchi[id]) return;
      const existingContact = state.contatti[id];
      let nicknameLocale: string | undefined;
      if (payload.nicknameLocale !== undefined) {
        const normalized =
          payload.nicknameLocale !== null
            ? normalizzaNicknameLocale(payload.nicknameLocale)
            : '';
        nicknameLocale = normalized || undefined;
      } else {
        nicknameLocale =
          existingContact?.nicknameLocale ?? payload.contatto.nicknameLocale;
      }
      const ricevutaRiconnessione =
        payload.contatto.ricevutaRiconnessione ??
        existingContact?.ricevutaRiconnessione;
      const aggiuntoIl = mergeAddedAt(
        existingContact?.aggiuntoIl,
        payload.contatto.aggiuntoIl,
      );
      state.contatti[id] = {
        tacitusId: payload.contatto.tacitusId,
        nickname: payload.contatto.nickname,
        ...(nicknameLocale && nicknameLocale !== payload.contatto.nickname
          ? { nicknameLocale }
          : {}),
        ...(ricevutaRiconnessione !== undefined
          ? { ricevutaRiconnessione }
          : {}),
        ...(aggiuntoIl !== undefined ? { aggiuntoIl } : {}),
      };
      const existingRelazione = state.relazioni[id];
      if (!existingRelazione) {
        state.relazioni[id] = {
          tacitusId: id,
          stato: 'da-riattivare',
          ...(payload.relazione.offlineCapable ? { offlineCapable: true } : {}),
        };
      } else if (
        payload.relazione.offlineCapable &&
        !existingRelazione.offlineCapable
      ) {
        existingRelazione.offlineCapable = true;
      }
    },
    contattiSincronizzatiUniti: (
      state,
      {
        payload,
      }: PayloadAction<
        Array<{
          tacitusId: TacitusId;
          nickname: string;
          nicknameLocale?: string;
          aggiuntoIl?: number;
        }>
      >,
    ) => {
      for (const item of payload) {
        if (state.blocchi[item.tacitusId]) continue;
        const existing = state.contatti[item.tacitusId];
        const incomingNicknameLocale = item.nicknameLocale
          ? normalizzaNicknameLocale(item.nicknameLocale)
          : undefined;
        const incomingAddedAt = isPositiveSafeInt(item.aggiuntoIl)
          ? item.aggiuntoIl
          : undefined;
        if (!existing) {
          state.contatti[item.tacitusId] = {
            tacitusId: item.tacitusId,
            nickname: item.nickname,
            ...(incomingNicknameLocale &&
            incomingNicknameLocale !== item.nickname
              ? { nicknameLocale: incomingNicknameLocale }
              : {}),
            ...(incomingAddedAt !== undefined
              ? { aggiuntoIl: incomingAddedAt }
              : {}),
          };
        } else {
          if (existing.nickname !== item.nickname) {
            existing.nickname = item.nickname;
            if (existing.nicknameLocale === item.nickname) {
              delete existing.nicknameLocale;
            }
          }
          if (
            !existing.nicknameLocale &&
            incomingNicknameLocale &&
            incomingNicknameLocale !== existing.nickname
          ) {
            existing.nicknameLocale = incomingNicknameLocale;
          }
          const mergedAddedAt = mergeAddedAt(
            existing.aggiuntoIl,
            incomingAddedAt,
          );
          if (mergedAddedAt !== undefined) {
            existing.aggiuntoIl = mergedAddedAt;
          }
        }
        if (!state.relazioni[item.tacitusId]) {
          state.relazioni[item.tacitusId] = {
            tacitusId: item.tacitusId,
            stato: 'da-riattivare',
          };
        }
      }
    },
    contattoNicknameAggiornato: (
      state,
      { payload }: PayloadAction<{ tacitusId: TacitusId; nickname: string }>,
    ) => {
      const contatto = state.contatti[payload.tacitusId];
      if (contatto) {
        contatto.nickname = payload.nickname;
        if (contatto.nicknameLocale === payload.nickname) {
          delete contatto.nicknameLocale;
        }
      }
      const richiesta = state.richiesteRicevute[payload.tacitusId];
      if (richiesta) {
        richiesta.nickname = payload.nickname;
      }
    },
    contattoNicknameLocaleImpostato: (
      state,
      {
        payload,
      }: PayloadAction<{ tacitusId: TacitusId; nicknameLocale?: string }>,
    ) => {
      const contatto = state.contatti[payload.tacitusId];
      if (!contatto) return;
      const normalized = payload.nicknameLocale
        ? normalizzaNicknameLocale(payload.nicknameLocale)
        : '';
      if (!normalized || normalized === contatto.nickname) {
        delete contatto.nicknameLocale;
      } else {
        contatto.nicknameLocale = normalized;
      }
    },
    contattoNicknameLocaleSincronizzato: (
      state,
      {
        payload,
      }: PayloadAction<{ tacitusId: TacitusId; nicknameLocale: string | null }>,
    ) => {
      const contatto = state.contatti[payload.tacitusId];
      if (!contatto) return;
      const normalized =
        payload.nicknameLocale !== null
          ? normalizzaNicknameLocale(payload.nicknameLocale)
          : '';
      if (!normalized || normalized === contatto.nickname) {
        delete contatto.nicknameLocale;
      } else {
        contatto.nicknameLocale = normalized;
      }
    },
  },
  extraReducers: builder => {
    builder
      .addCase(intentoDiContattoCreato, (state, { payload }) => {
        const existingNickname =
          state.intenti[payload]?.nicknameContestoGruppo ??
          state.nicknamesIntentiSospesi[payload];
        delete state.nicknamesIntentiSospesi[payload];
        state.intenti[payload] = existingNickname
          ? { tacitusId: payload, nicknameContestoGruppo: existingNickname }
          : { tacitusId: payload };
      })
      .addCase(intentoDiContattoAnnullato, (state, { payload }) => {
        delete state.intenti[payload];
        delete state.nicknamesIntentiSospesi[payload];
      })
      .addCase(richiestaContattoRicevuta, (state, { payload }) => {
        if (
          state.blocchi[payload.tacitusId] ||
          state.contatti[payload.tacitusId]
        ) {
          return;
        }
        state.richiesteRicevute[payload.tacitusId] = payload;
      })
      .addCase(richiestaContattoRimossa, (state, { payload }) => {
        delete state.intenti[payload];
        delete state.nicknamesIntentiSospesi[payload];
        delete state.richiesteRicevute[payload];
      })
      .addCase(contattoAssociato, (state, { payload }) => {
        delete state.intenti[payload.tacitusId];
        delete state.nicknamesIntentiSospesi[payload.tacitusId];
        delete state.richiesteRicevute[payload.tacitusId];
        const existingContact = state.contatti[payload.tacitusId];
        const ricevuta = existingContact?.ricevutaRiconnessione;
        const existingNicknameLocale = existingContact?.nicknameLocale;
        const aggiuntoIl = existingContact
          ? existingContact.aggiuntoIl
          : isPositiveSafeInt(payload.associatoIl)
            ? payload.associatoIl
            : undefined;
        state.contatti[payload.tacitusId] = {
          tacitusId: payload.tacitusId,
          nickname: payload.nickname,
          ...(existingNicknameLocale &&
          existingNicknameLocale !== payload.nickname
            ? { nicknameLocale: existingNicknameLocale }
            : {}),
          ...(ricevuta ? { ricevutaRiconnessione: ricevuta } : {}),
          ...(aggiuntoIl !== undefined ? { aggiuntoIl } : {}),
        };
        const offlineCapable =
          payload.peerFeatures?.includes(OFFLINE_DELIVERY_FEATURE) === true;
        state.relazioni[payload.tacitusId] = {
          tacitusId: payload.tacitusId,
          stato: 'attiva',
          ...(offlineCapable ? { offlineCapable: true } : {}),
        };
        state.peerFeatures[payload.tacitusId] = [
          ...(payload.peerFeatures ?? []),
        ];
        state.dispositiviOnlinePerContatto[payload.tacitusId] = payload.online
          ? payload.devices && payload.devices.length > 0
            ? Array.from(new Set(payload.devices))
            : ['legacy']
          : [];
      })
      .addCase(presenzaContattoCambiata, (state, { payload }) => {
        state.dispositiviOnlinePerContatto[payload.tacitusId] = payload.online
          ? payload.devices && payload.devices.length > 0
            ? Array.from(new Set(payload.devices))
            : ['legacy']
          : [];
      })
      .addCase(ricevutaRiconnessioneSalvata, (state, { payload }) => {
        const contatto = state.contatti[payload.tacitusId];
        if (!contatto) return;
        contatto.ricevutaRiconnessione = payload.ricevuta;
      })
      .addCase(relazioneDisattivata, (state, { payload }) => {
        const relazione = state.relazioni[payload];
        if (relazione) {
          relazione.stato = 'da-riattivare';
          delete relazione.offlineCapable;
        }
        delete state.peerFeatures[payload];
        delete state.dispositiviOnlinePerContatto[payload];
      })
      .addCase(relayConnesso, (state, { payload }) => {
        const preservedGroupNicknames: Record<TacitusId, string> = {
          ...state.nicknamesIntentiSospesi,
        };
        for (const [id, intento] of Object.entries(state.intenti) as Array<
          [TacitusId, IntentoDiContatto]
        >) {
          if (intento.nicknameContestoGruppo) {
            preservedGroupNicknames[id] = intento.nicknameContestoGruppo;
          }
        }
        state.nicknamesIntentiSospesi = preservedGroupNicknames;
        state.intenti = {};
        state.richiesteRicevute = {};
        state.peerFeatures = {};
        state.dispositiviOnlinePerContatto = {};
        Object.values(state.relazioni).forEach(relazione => {
          relazione.stato = 'da-riattivare';
        });
        if (payload?.blockedIds !== undefined) {
          const serverBlocked = new Set(payload.blockedIds);
          for (const existingId of Object.keys(state.blocchi) as TacitusId[]) {
            if (!serverBlocked.has(existingId)) {
              delete state.blocchi[existingId];
            }
          }
          for (const blockedId of payload.blockedIds) {
            state.blocchi[blockedId] = { tacitusId: blockedId };
            delete state.intenti[blockedId];
            delete state.nicknamesIntentiSospesi[blockedId];
            delete state.richiesteRicevute[blockedId];
            delete state.contatti[blockedId];
            delete state.relazioni[blockedId];
            delete state.peerFeatures[blockedId];
            delete state.dispositiviOnlinePerContatto[blockedId];
          }
        }
      })
      .addCase(codaDrenata, state => {
        state.nicknamesIntentiSospesi = {};
      })
      .addCase(contattoRimosso, (state, { payload }) => {
        delete state.intenti[payload];
        delete state.nicknamesIntentiSospesi[payload];
        delete state.richiesteRicevute[payload];
        delete state.contatti[payload];
        delete state.relazioni[payload];
        delete state.peerFeatures[payload];
        delete state.dispositiviOnlinePerContatto[payload];
      })
      .addCase(contattoBloccato, (state, { payload }) => {
        state.blocchi[payload] = { tacitusId: payload };
        delete state.intenti[payload];
        delete state.nicknamesIntentiSospesi[payload];
        delete state.richiesteRicevute[payload];
        delete state.contatti[payload];
        delete state.relazioni[payload];
        delete state.peerFeatures[payload];
        delete state.dispositiviOnlinePerContatto[payload];
      })
      .addCase(contattoSbloccato, (state, { payload }) => {
        delete state.blocchi[payload];
      });
  },
});

export const {
  contattiSincronizzatiUniti,
  contattoNicknameAggiornato,
  contattoNicknameLocaleImpostato,
  contattoNicknameLocaleSincronizzato,
  intentoCreato,
  relazioneSincronizzataApplicata,
  relazioniCaricate,
} = relazioniSlice.actions;
export const relazioniReducer = relazioniSlice.reducer;

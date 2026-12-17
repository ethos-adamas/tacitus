import {
  chiaveChatContatto,
  chiaveChatGruppo,
  type ChiaveChat,
} from '../../domain/elencoChat';
import { isGruppoSilenziato, isUtenteMenzionato } from '../../domain/gruppi';
import { chatRimossaDaArchivio } from '../store/chatArchiviateSlice';
import {
  messaggioGruppoRicevuto,
  messaggioRicevuto,
  notificaGruppoRichiesta,
  notificaMenzioneGruppoRichiesta,
  notificaMessaggioRichiesta,
  reazioneApplicata,
  reazioneGruppoApplicata,
} from '../store/eventi';
import type { StartListening } from '../store/listenerMiddleware';
import type { RootState } from '../store/rootReducer';

const rimuoviSeArchiviata = (
  state: Partial<RootState>,
  chiave: ChiaveChat,
  dispatch: (action: ReturnType<typeof chatRimossaDaArchivio>) => unknown,
): void => {
  const archivio = state.chatArchiviate;
  if (!archivio || !archivio.rimuoviAllArrivoMessaggio) return;
  if (!archivio.chiavi.includes(chiave)) return;
  dispatch(chatRimossaDaArchivio({ chiave, aggiornatoIl: Date.now() }));
};

export const registerChatArchiviateListeners = (
  startListening: StartListening,
): void => {
  startListening({
    actionCreator: messaggioRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      if (payload.messaggio.direzione !== 'ricevuto') return;
      rimuoviSeArchiviata(
        getState() as Partial<RootState>,
        chiaveChatContatto(payload.tacitusId),
        dispatch,
      );
    },
  });

  startListening({
    actionCreator: messaggioGruppoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      if (payload.messaggio.direzione !== 'ricevuto') return;
      const state = getState() as Partial<RootState>;
      const gruppo = state.gruppi?.perGruppo[payload.groupId];
      if (gruppo && isGruppoSilenziato(gruppo)) {
        if (gruppo.notificaMenzioniQuandoSilenziato === false) return;
        const ownIdentity =
          state.identitaLocale?.stato === 'pronta'
            ? state.identitaLocale.identita
            : undefined;
        if (
          !isUtenteMenzionato(
            payload.messaggio,
            ownIdentity?.tacitusId,
            ownIdentity?.nickname,
          )
        ) {
          return;
        }
      }
      rimuoviSeArchiviata(state, chiaveChatGruppo(payload.groupId), dispatch);
    },
  });

  startListening({
    actionCreator: reazioneApplicata,
    effect: ({ payload }, { dispatch, getState }) => {
      if (!payload.ricevuta || payload.emoji === null) return;
      rimuoviSeArchiviata(
        getState() as Partial<RootState>,
        chiaveChatContatto(payload.tacitusId),
        dispatch,
      );
    },
  });

  startListening({
    actionCreator: reazioneGruppoApplicata,
    effect: ({ payload }, { dispatch, getState }) => {
      if (!payload.ricevuta || payload.emoji === null) return;
      const state = getState() as Partial<RootState>;
      const gruppo = state.gruppi?.perGruppo[payload.groupId];
      if (gruppo && isGruppoSilenziato(gruppo)) return;
      rimuoviSeArchiviata(state, chiaveChatGruppo(payload.groupId), dispatch);
    },
  });

  startListening({
    actionCreator: notificaMessaggioRichiesta,
    effect: ({ payload }, { dispatch, getState }) => {
      rimuoviSeArchiviata(
        getState() as Partial<RootState>,
        chiaveChatContatto(payload),
        dispatch,
      );
    },
  });

  startListening({
    actionCreator: notificaGruppoRichiesta,
    effect: ({ payload: groupId }, { dispatch, getState }) => {
      const state = getState() as Partial<RootState>;
      const gruppo = state.gruppi?.perGruppo[groupId];
      if (gruppo && isGruppoSilenziato(gruppo)) return;
      rimuoviSeArchiviata(state, chiaveChatGruppo(groupId), dispatch);
    },
  });

  startListening({
    actionCreator: notificaMenzioneGruppoRichiesta,
    effect: ({ payload: groupId }, { dispatch, getState }) => {
      const state = getState() as Partial<RootState>;
      const gruppo = state.gruppi?.perGruppo[groupId];
      if (
        gruppo &&
        isGruppoSilenziato(gruppo) &&
        gruppo.notificaMenzioniQuandoSilenziato === false
      ) {
        return;
      }
      rimuoviSeArchiviata(state, chiaveChatGruppo(groupId), dispatch);
    },
  });
};

import { isChatSilenziata } from '../../domain/preferenze';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
  type ChiaveChat,
} from '../../domain/elencoChat';
import { isGruppoSilenziato } from '../../domain/gruppi';
import { conversazioneSelezionata } from '../store/conversazioniSlice';
import {
  gruppoSelezionato,
  messaggiSalvatiSelezionati,
  notificaGruppoRichiesta,
  notificaMenzioneGruppoRichiesta,
  notificaMessaggioRichiesta,
  notificaRichiestaContattoRichiesta,
} from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import {
  pannelloContattiImpostato,
  vistaArchivioImpostata,
} from '../store/navigazioneSlice';
import type { RootState } from '../store/rootReducer';
import {
  shouldNotify,
  showContactRequestNotification,
  showGroupNotification,
  showMessageNotification,
} from '../../infrastructure/notifications/notifications';
import { playNotificationSound } from '../../infrastructure/notifications/notificationSound';

const isChatArchiviata = (
  state: Partial<RootState>,
  chiave: ChiaveChat,
): boolean => state.chatArchiviate?.chiavi.includes(chiave) === true;

const inviaNotifica = async (
  state: Partial<RootState>,
  mostra: () => Promise<void>,
  dispatch: (action: ReturnType<typeof erroreMostrato>) => unknown,
): Promise<void> => {
  if (
    !shouldNotify(
      state.notifiche?.abilitate ?? false,
      document.visibilityState,
      document.hasFocus(),
    )
  ) {
    return;
  }
  try {
    await mostra();
    if (state.notifiche?.suonoAbilitato) {
      playNotificationSound();
    }
  } catch {
    dispatch(erroreMostrato('Notifica non riuscita.'));
  }
};

export const registerNotificheListeners = (
  startListening: StartListening,
): void => {
  startListening({
    actionCreator: notificaMessaggioRichiesta,
    effect: async ({ payload }, { dispatch, getState }) => {
      const state = getState() as Partial<RootState>;
      if (
        isChatArchiviata(state, chiaveChatContatto(payload)) ||
        isChatSilenziata(state.preferenzeChat?.silenziaContatti[payload])
      ) {
        return;
      }
      await inviaNotifica(
        state,
        () =>
          showMessageNotification(() =>
            dispatch(conversazioneSelezionata(payload)),
          ),
        dispatch,
      );
    },
  });

  startListening({
    actionCreator: notificaGruppoRichiesta,
    effect: async ({ payload: groupId }, { dispatch, getState }) => {
      const state = getState() as Partial<RootState>;
      if (isChatArchiviata(state, chiaveChatGruppo(groupId))) {
        return;
      }
      const gruppo = state.gruppi?.perGruppo[groupId];
      if (gruppo && isGruppoSilenziato(gruppo)) {
        return;
      }
      await inviaNotifica(
        state,
        () => showGroupNotification(() => dispatch(gruppoSelezionato(groupId))),
        dispatch,
      );
    },
  });

  startListening({
    actionCreator: notificaMenzioneGruppoRichiesta,
    effect: async ({ payload: groupId }, { dispatch, getState }) => {
      const state = getState() as Partial<RootState>;
      if (isChatArchiviata(state, chiaveChatGruppo(groupId))) {
        return;
      }
      const gruppo = state.gruppi?.perGruppo[groupId];
      if (
        gruppo &&
        isGruppoSilenziato(gruppo) &&
        gruppo.notificaMenzioniQuandoSilenziato === false
      ) {
        return;
      }
      await inviaNotifica(
        state,
        () => showGroupNotification(() => dispatch(gruppoSelezionato(groupId))),
        dispatch,
      );
    },
  });

  startListening({
    actionCreator: notificaRichiestaContattoRichiesta,
    effect: async (_action, { dispatch, getState }) => {
      const state = getState() as Partial<RootState>;
      await inviaNotifica(
        state,
        () =>
          showContactRequestNotification(() => {
            dispatch(vistaArchivioImpostata(false));
            dispatch(pannelloContattiImpostato(false));
            dispatch(conversazioneSelezionata(undefined));
            dispatch(gruppoSelezionato(undefined));
            dispatch(messaggiSalvatiSelezionati(false));
          }),
        dispatch,
      );
    },
  });
};

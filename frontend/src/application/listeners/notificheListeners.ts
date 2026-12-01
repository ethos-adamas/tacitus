import { isGruppoSilenziato } from '../../domain/gruppi';
import { conversazioneSelezionata } from '../store/conversazioniSlice';
import {
  gruppoSelezionato,
  notificaGruppoRichiesta,
  notificaMenzioneGruppoRichiesta,
  notificaMessaggioRichiesta,
  notificaRichiestaContattoRichiesta,
} from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { RootState } from '../store/store';
import {
  notificationSoundSupported,
  shouldNotify,
  showGroupNotification,
  showMessageNotification,
} from '../../infrastructure/notifications/notifications';
import { playNotificationSound } from '../../infrastructure/notifications/notificationSound';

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
    if (state.notifiche?.suonoAbilitato && notificationSoundSupported()) {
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
      await inviaNotifica(
        state,
        () =>
          showMessageNotification(payload, () =>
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
      const gruppo = state.gruppi?.perGruppo[groupId];
      if (gruppo && isGruppoSilenziato(gruppo)) {
        return;
      }
      await inviaNotifica(
        state,
        () =>
          showGroupNotification(groupId, () =>
            dispatch(gruppoSelezionato(groupId)),
          ),
        dispatch,
      );
    },
  });

  startListening({
    actionCreator: notificaMenzioneGruppoRichiesta,
    effect: async ({ payload: groupId }, { dispatch, getState }) => {
      const state = getState() as Partial<RootState>;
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
        () =>
          showGroupNotification(groupId, () =>
            dispatch(gruppoSelezionato(groupId)),
          ),
        dispatch,
      );
    },
  });

  startListening({
    actionCreator: notificaRichiestaContattoRichiesta,
    effect: async ({ payload: tacitusId }, { dispatch, getState }) => {
      const state = getState() as Partial<RootState>;
      await inviaNotifica(
        state,
        () => showMessageNotification(tacitusId, () => undefined),
        dispatch,
      );
    },
  });
};

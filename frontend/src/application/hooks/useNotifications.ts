import { useEffect } from 'react';
import { conversazioneSelezionata } from '../store/conversazioniSlice';
import { erroreMostrato } from '../store/feedbackSlice';
import { gruppoSelezionato } from '../store/gruppiSlice';
import { useDispatch, useSelector } from '../store/hooks';
import {
  notificheConfigurate,
  notificheDisabilitate,
  suonoNotificheCambiato,
} from '../store/notificheSlice';
import {
  listenForNotificationClicks,
  notificationPermission,
  notificationSoundSupported,
  notificationsEnabled,
  requestNotificationPermission,
  saveNotificationsEnabled,
} from '../../infrastructure/notifications/notifications';
import {
  notificationSoundEnabled,
  playNotificationSound,
  saveNotificationSoundEnabled,
} from '../../infrastructure/notifications/notificationSound';

export const useNotifications = (): void => {
  const dispatch = useDispatch();

  useEffect(() => {
    let active = true;
    let stopListening: (() => void) | undefined;
    void notificationPermission()
      .then(permesso => {
        if (!active) return;
        dispatch(
          notificheConfigurate({
            abilitate: permesso === 'granted' && notificationsEnabled(),
            permesso,
            suonoAbilitato:
              notificationSoundSupported() && notificationSoundEnabled(),
          }),
        );
      })
      .catch(() => {
        if (active) {
          dispatch(
            notificheConfigurate({
              abilitate: false,
              permesso: 'unsupported',
              suonoAbilitato: false,
            }),
          );
        }
      });
    void listenForNotificationClicks(
      tacitusId => dispatch(conversazioneSelezionata(tacitusId)),
      groupId => dispatch(gruppoSelezionato(groupId)),
    )
      .then(stop => {
        if (active) stopListening = stop;
        else stop();
      })
      .catch(() => {
        if (active) {
          dispatch(erroreMostrato('Ascolto delle notifiche non disponibile.'));
        }
      });
    return () => {
      active = false;
      stopListening?.();
    };
  }, [dispatch]);
};

export const useImpostazioniNotifiche = () => {
  const dispatch = useDispatch();
  const notifiche = useSelector(state => state.notifiche);
  const suonoSupportato = notificationSoundSupported();

  const cambiaNotifiche = async () => {
    if (notifiche.abilitate) {
      saveNotificationsEnabled(false);
      dispatch(notificheDisabilitate());
      return;
    }
    const permesso =
      notifiche.permesso === 'granted'
        ? 'granted'
        : await requestNotificationPermission();
    const abilitate = permesso === 'granted';
    saveNotificationsEnabled(abilitate);
    dispatch(notificheConfigurate({ abilitate, permesso }));
    if (!abilitate) {
      dispatch(
        erroreMostrato(
          permesso === 'denied'
            ? 'Notifiche bloccate: abilitale dalle impostazioni del dispositivo.'
            : 'Le notifiche non sono supportate.',
        ),
      );
    }
  };

  const cambiaSuonoNotifiche = (abilitato: boolean) => {
    if (!notificationSoundSupported()) return;
    saveNotificationSoundEnabled(abilitato);
    dispatch(suonoNotificheCambiato(abilitato));
    if (abilitato) {
      playNotificationSound();
    }
  };

  return {
    cambiaNotifiche,
    cambiaSuonoNotifiche,
    notifiche,
    suonoSupportato,
  };
};

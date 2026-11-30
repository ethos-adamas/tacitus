import { useEffect, useRef } from 'react';
import { conversazioneSelezionata } from '../store/conversazioniSlice';
import { erroreMostrato } from '../store/feedbackSlice';
import { gruppoSelezionato } from '../store/gruppiSlice';
import { useDispatch, useSelector, useStore } from '../store/hooks';
import {
  notificheConfigurate,
  notificheDisabilitate,
  pushSincronizzazioneAvviata,
  pushSincronizzazioneFallita,
  suonoNotificheCambiato,
} from '../store/notificheSlice';
import type { AppDispatch, RootState } from '../store/store';
import {
  listenForNotificationClicks,
  listenForServiceWorkerNotificationClicks,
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
import {
  syncWebPushSubscription,
  unsubscribeWebPush,
  webPushSupported,
} from '../../infrastructure/notifications/webPush';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';

const PUSH_SYNC_ERROR = 'Attivazione delle notifiche push non riuscita.';
const OPEN_UNREAD_QUERY_PARAM = 'openUnread';
const PENDING_OPEN_UNREAD_TIMEOUT_MS = 10_000;

const trovaChatNonLettaPiuRecente = (
  state: RootState,
):
  | { tipo: 'contatto'; id: keyof RootState['conversazioni']['perContatto'] }
  | { tipo: 'gruppo'; id: keyof RootState['gruppi']['perGruppo'] }
  | undefined => {
  let latestTimestamp = -1;
  let candidate:
    | { tipo: 'contatto'; id: keyof RootState['conversazioni']['perContatto'] }
    | { tipo: 'gruppo'; id: keyof RootState['gruppi']['perGruppo'] }
    | undefined;

  for (const conversazione of Object.values(state.conversazioni.perContatto)) {
    if (conversazione.nonLetti <= 0) continue;
    const timestamp = conversazione.messaggi.at(-1)?.creatoIl ?? 0;
    if (timestamp >= latestTimestamp) {
      latestTimestamp = timestamp;
      candidate = { tipo: 'contatto', id: conversazione.tacitusId };
    }
  }
  for (const gruppo of Object.values(state.gruppi.perGruppo)) {
    if (gruppo.nonLetti <= 0) continue;
    const timestamp = gruppo.messaggi.at(-1)?.creatoIl ?? 0;
    if (timestamp >= latestTimestamp) {
      latestTimestamp = timestamp;
      candidate = { tipo: 'gruppo', id: gruppo.groupId };
    }
  }
  return candidate;
};

const apriChatNonLettaPiuRecente = (
  state: RootState,
  dispatch: AppDispatch,
): boolean => {
  const target = trovaChatNonLettaPiuRecente(state);
  if (!target) return false;
  if (target.tipo === 'contatto') {
    dispatch(conversazioneSelezionata(target.id));
  } else {
    dispatch(gruppoSelezionato(target.id));
  }
  return true;
};

const consumeOpenUnreadQueryFlag = (): boolean => {
  if (typeof window === 'undefined') return false;
  const url = new URL(window.location.href);
  if (url.searchParams.get(OPEN_UNREAD_QUERY_PARAM) !== '1') return false;
  url.searchParams.delete(OPEN_UNREAD_QUERY_PARAM);
  window.history.replaceState(
    window.history.state,
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );
  return true;
};

const sincronizzaWebPush = async (
  vapidPublicKey: string,
  dispatch: AppDispatch,
  canCommit: () => boolean,
  showErrorToast: boolean,
): Promise<void> => {
  dispatch(pushSincronizzazioneAvviata());
  try {
    await syncWebPushSubscription(vapidPublicKey, subscription => {
      if (!canCommit()) return false;
      leggiRelay().iscriviPush(subscription.endpoint, subscription.keys);
      return true;
    });
  } catch {
    if (!canCommit()) return;
    dispatch(pushSincronizzazioneFallita(PUSH_SYNC_ERROR));
    if (showErrorToast) {
      dispatch(erroreMostrato(PUSH_SYNC_ERROR));
    }
  }
};

export const useNotifications = (): void => {
  const dispatch = useDispatch();
  const store = useStore();
  const connessioneRelay = useSelector(state => state.connessioneRelay);
  const { abilitate, permesso, pushStato, vapidPublicKey } = useSelector(
    state => state.notifiche,
  );
  const totalUnread = useSelector(state => {
    let count = 0;
    for (const conversazione of Object.values(
      state.conversazioni.perContatto,
    )) {
      count += conversazione.nonLetti;
    }
    for (const gruppo of Object.values(state.gruppi.perGruppo)) {
      count += gruppo.nonLetti;
    }
    return count;
  });
  const syncTokenRef = useRef(0);
  const pendingOpenUnreadUntilRef = useRef<number>(0);

  useEffect(() => {
    let active = true;
    let stopListening: (() => void) | undefined;

    const triggerOpenUnread = () => {
      if (apriChatNonLettaPiuRecente(store.getState(), dispatch)) {
        pendingOpenUnreadUntilRef.current = 0;
        return;
      }
      pendingOpenUnreadUntilRef.current =
        Date.now() + PENDING_OPEN_UNREAD_TIMEOUT_MS;
    };

    if (consumeOpenUnreadQueryFlag()) {
      triggerOpenUnread();
    }

    const stopServiceWorkerClicks =
      listenForServiceWorkerNotificationClicks(triggerOpenUnread);

    void notificationPermission()
      .then(nextPermission => {
        if (!active) return;
        dispatch(
          notificheConfigurate({
            abilitate: nextPermission === 'granted' && notificationsEnabled(),
            permesso: nextPermission,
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
      stopServiceWorkerClicks();
    };
  }, [dispatch, store]);

  useEffect(() => {
    if (
      totalUnread > 0 &&
      pendingOpenUnreadUntilRef.current > Date.now() &&
      apriChatNonLettaPiuRecente(store.getState(), dispatch)
    ) {
      pendingOpenUnreadUntilRef.current = 0;
    }
  }, [dispatch, store, totalUnread]);

  useEffect(() => {
    if (!abilitate || connessioneRelay !== 'online') {
      syncTokenRef.current += 1;
    }
  }, [abilitate, connessioneRelay]);

  useEffect(
    () => () => {
      syncTokenRef.current += 1;
    },
    [],
  );

  useEffect(() => {
    if (
      connessioneRelay !== 'online' ||
      !abilitate ||
      permesso !== 'granted' ||
      !vapidPublicKey ||
      pushStato !== 'inattiva' ||
      !webPushSupported()
    ) {
      return;
    }
    const token = ++syncTokenRef.current;
    void sincronizzaWebPush(
      vapidPublicKey,
      dispatch,
      () =>
        syncTokenRef.current === token &&
        store.getState().notifiche.abilitate &&
        store.getState().connessioneRelay === 'online' &&
        store.getState().notifiche.pushStato === 'sincronizzazione',
      false,
    );
  }, [
    abilitate,
    connessioneRelay,
    dispatch,
    permesso,
    pushStato,
    store,
    vapidPublicKey,
  ]);
};

export const useImpostazioniNotifiche = () => {
  const dispatch = useDispatch();
  const store = useStore();
  const notifiche = useSelector(state => state.notifiche);
  const suonoSupportato = notificationSoundSupported();

  const cambiaNotifiche = async () => {
    if (notifiche.abilitate) {
      saveNotificationsEnabled(false);
      dispatch(notificheDisabilitate());
      if (webPushSupported()) {
        await unsubscribeWebPush(endpoint => {
          leggiRelay().disiscriviPush(endpoint);
        });
      }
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
      return;
    }
    const {
      connessioneRelay: freshRelayState,
      notifiche: { vapidPublicKey: freshVapidPublicKey },
    } = store.getState();
    if (
      freshRelayState === 'online' &&
      freshVapidPublicKey &&
      webPushSupported()
    ) {
      await sincronizzaWebPush(
        freshVapidPublicKey,
        dispatch,
        () =>
          store.getState().notifiche.abilitate &&
          store.getState().connessioneRelay === 'online' &&
          store.getState().notifiche.pushStato === 'sincronizzazione',
        true,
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

import { registerAlbumListeners } from '../album/trasferimentiAlbum';
import { registerAlbumGruppoListeners } from '../album/trasferimentiAlbumGruppo';
import { registerAnteprimeAlbum } from '../album/anteprimeAlbum';
import { registerFileListeners } from '../files/trasferimentiFile';
import { albumReducer } from './albumSlice';
import { changelogReducer } from './changelogSlice';
import {
  combineReducers,
  configureStore,
  type UnknownAction,
} from '@reduxjs/toolkit';
import { statoApplicazioneBloccato } from './eventi';
import { registerDispositiviSyncListeners } from '../listeners/dispositiviSyncListeners';
import { registerGruppiListeners } from '../listeners/gruppiListeners';
import { registerMessaggiListeners } from '../listeners/messaggiListeners';
import { registerNotificheListeners } from '../listeners/notificheListeners';
import { registerPersistenzaListeners } from '../listeners/persistenzaListeners';
import { registerSessioniSicureListeners } from '../listeners/sessioniSicureListeners';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';
import { connessioneRelayReducer } from './connessioneRelaySlice';
import { conversazioniReducer } from './conversazioniSlice';
import { dispositiviReducer } from './dispositiviSlice';
import { feedbackReducer } from './feedbackSlice';
import { gruppiReducer } from './gruppiSlice';
import { identitaLocaleReducer } from './identitaLocaleSlice';
import { messaggiSalvatiReducer } from './messaggiSalvatiSlice';
import { notificheReducer } from './notificheSlice';
import { navigazioneReducer } from './navigazioneSlice';
import { outboxReducer } from './outboxSlice';
import { presenzeContattiReducer } from './presenzeContattiSlice';
import { relazioniReducer } from './relazioniSlice';
import { sessioniSicureReducer } from './sessioniSicureSlice';
import { temaReducer } from './temaSlice';
import { listenerMiddleware } from './listenerMiddleware';

const reducers = {
  album: albumReducer,
  changelog: changelogReducer,
  connessioneRelay: connessioneRelayReducer,
  conversazioni: conversazioniReducer,
  dispositivi: dispositiviReducer,
  feedback: feedbackReducer,
  gruppi: gruppiReducer,
  identitaLocale: identitaLocaleReducer,
  messaggiSalvati: messaggiSalvatiReducer,
  notifiche: notificheReducer,
  navigazione: navigazioneReducer,
  outbox: outboxReducer,
  presenzeContatti: presenzeContattiReducer,
  relazioni: relazioniReducer,
  sessioniSicure: sessioniSicureReducer,
  tema: temaReducer,
};

const combinedReducer = combineReducers(reducers);

const rootReducer = (
  state: ReturnType<typeof combinedReducer> | undefined,
  action: UnknownAction,
) => {
  if (statoApplicazioneBloccato.match(action) && state) {
    return combinedReducer(
      {
        changelog: state.changelog,
        identitaLocale: state.identitaLocale,
        tema: state.tema,
        notifiche: state.notifiche,
        feedback: state.feedback,
      } as ReturnType<typeof combinedReducer>,
      action,
    );
  }
  return combinedReducer(state, action);
};

export const createTestStore = () =>
  configureStore({
    reducer: rootReducer,
  });

registerSessioniSicureListeners(
  listenerMiddleware.startListening,
  sessioniSicureAttive,
);
registerMessaggiListeners(
  listenerMiddleware.startListening,
  sessioniSicureAttive,
);
registerGruppiListeners(
  listenerMiddleware.startListening,
  sessioniGruppoAttive,
);
registerNotificheListeners(listenerMiddleware.startListening);
registerDispositiviSyncListeners(listenerMiddleware.startListening);
registerPersistenzaListeners(listenerMiddleware.startListening);

export const store = configureStore({
  reducer: rootReducer,
  middleware: getDefaultMiddleware =>
    getDefaultMiddleware().prepend(listenerMiddleware.middleware),
});

registerAlbumListeners(listenerMiddleware.startListening, store);
registerAlbumGruppoListeners(listenerMiddleware.startListening, store);
registerAnteprimeAlbum(listenerMiddleware.startListening, store);
registerFileListeners(listenerMiddleware.startListening, store);

export type AppDispatch = typeof store.dispatch;
export type AppStore = typeof store;
export type RootState = ReturnType<typeof store.getState>;

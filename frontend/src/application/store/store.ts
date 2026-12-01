import { registerAlbumListeners } from '../album/trasferimentiAlbum';
import { registerAlbumGruppoListeners } from '../album/trasferimentiAlbumGruppo';
import { registerAnteprimeAlbum } from '../album/anteprimeAlbum';
import { registerFileListeners } from '../files/trasferimentiFile';
import { albumReducer } from './albumSlice';
import { configureStore } from '@reduxjs/toolkit';
import { registerGruppiListeners } from '../listeners/gruppiListeners';
import { registerMessaggiListeners } from '../listeners/messaggiListeners';
import { registerNotificheListeners } from '../listeners/notificheListeners';
import { registerPersistenzaListeners } from '../listeners/persistenzaListeners';
import { registerSessioniSicureListeners } from '../listeners/sessioniSicureListeners';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';
import { connessioneRelayReducer } from './connessioneRelaySlice';
import { conversazioniReducer } from './conversazioniSlice';
import { feedbackReducer } from './feedbackSlice';
import { gruppiReducer } from './gruppiSlice';
import { identitaLocaleReducer } from './identitaLocaleSlice';
import { messaggiSalvatiReducer } from './messaggiSalvatiSlice';
import { notificheReducer } from './notificheSlice';
import { navigazioneReducer } from './navigazioneSlice';
import { presenzeContattiReducer } from './presenzeContattiSlice';
import { relazioniReducer } from './relazioniSlice';
import { sessioniSicureReducer } from './sessioniSicureSlice';
import { temaReducer } from './temaSlice';
import { listenerMiddleware } from './listenerMiddleware';

const reducers = {
  album: albumReducer,
  connessioneRelay: connessioneRelayReducer,
  conversazioni: conversazioniReducer,
  feedback: feedbackReducer,
  gruppi: gruppiReducer,
  identitaLocale: identitaLocaleReducer,
  messaggiSalvati: messaggiSalvatiReducer,
  notifiche: notificheReducer,
  navigazione: navigazioneReducer,
  presenzeContatti: presenzeContattiReducer,
  relazioni: relazioniReducer,
  sessioniSicure: sessioniSicureReducer,
  tema: temaReducer,
};

export const createTestStore = () =>
  configureStore({
    reducer: reducers,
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
registerPersistenzaListeners(listenerMiddleware.startListening);

export const store = configureStore({
  reducer: reducers,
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

import {
  combineReducers,
  configureStore,
  createListenerMiddleware,
  type UnknownAction,
} from '@reduxjs/toolkit';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';
import { registerAnteprimeAlbum } from '../album/anteprimeAlbum';
import { registerAlbumListeners } from '../album/trasferimentiAlbum';
import { registerAlbumGruppoListeners } from '../album/trasferimentiAlbumGruppo';
import { registerFileListeners } from '../files/trasferimentiFile';
import { registerChatArchiviateListeners } from '../listeners/chatArchiviateListeners';
import { registerDispositiviSyncListeners } from '../listeners/dispositiviSyncListeners';
import { registerGruppiListeners } from '../listeners/gruppiListeners';
import { registerMessaggiListeners } from '../listeners/messaggiListeners';
import { registerNotificheListeners } from '../listeners/notificheListeners';
import { registerPersistenzaListeners } from '../listeners/persistenzaListeners';
import { registerSessioniSicureListeners } from '../listeners/sessioniSicureListeners';
import {
  resolveApplicationPorts,
  type ApplicationPorts,
} from '../runtime/applicationPorts';
import { albumReducer } from './albumSlice';
import { changelogReducer } from './changelogSlice';
import { chatArchiviateReducer } from './chatArchiviateSlice';
import { chatFissateReducer } from './chatFissateSlice';
import { chiamateReducer } from './chiamateSlice';
import { connessioneRelayReducer } from './connessioneRelaySlice';
import { conversazioniReducer } from './conversazioniSlice';
import { dispositiviReducer } from './dispositiviSlice';
import { statoApplicazioneBloccato } from './eventi';
import { feedbackReducer } from './feedbackSlice';
import { gruppiReducer } from './gruppiSlice';
import { identitaLocaleReducer } from './identitaLocaleSlice';
import { listenerMiddleware, type StartListening } from './listenerMiddleware';
import { messaggiSalvatiReducer } from './messaggiSalvatiSlice';
import { navigazioneReducer } from './navigazioneSlice';
import { notificheReducer } from './notificheSlice';
import { outboxReducer } from './outboxSlice';
import { presenzeContattiReducer } from './presenzeContattiSlice';
import { relazioniReducer } from './relazioniSlice';
import { sessioniSicureReducer } from './sessioniSicureSlice';
import { temaReducer } from './temaSlice';

const reducers = {
  album: albumReducer,
  changelog: changelogReducer,
  chatArchiviate: chatArchiviateReducer,
  chatFissate: chatFissateReducer,
  chiamate: chiamateReducer,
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

type CombinedRootState = ReturnType<typeof combinedReducer>;

const rootReducer = (
  state: CombinedRootState | undefined,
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
      } as CombinedRootState,
      action,
    );
  }
  return combinedReducer(state, action);
};

const mergePreloadedState = (
  preloadedState?: Partial<CombinedRootState>,
): CombinedRootState | undefined =>
  preloadedState
    ? {
        ...rootReducer(undefined, { type: '@@INIT' }),
        ...preloadedState,
      }
    : undefined;

const registerCoreListeners = (
  startListening: StartListening,
  ports?: Partial<ApplicationPorts>,
): void => {
  const resolved = resolveApplicationPorts(ports);
  registerSessioniSicureListeners(
    startListening,
    resolved.secureSessions,
    resolved,
  );
  registerMessaggiListeners(
    startListening,
    resolved.secureSessions,
    resolved.getRelay,
    resolved,
  );
  registerGruppiListeners(
    startListening,
    resolved.groupSessions,
    resolved.getRelay,
    resolved,
  );
  registerChatArchiviateListeners(startListening);
  registerNotificheListeners(startListening);
  registerDispositiviSyncListeners(startListening, resolved);
  registerPersistenzaListeners(
    startListening,
    resolved.secureSessions,
    resolved.groupSessions,
    resolved,
  );
};

export const createAppStore = (
  ports?: Partial<ApplicationPorts>,
  preloadedState?: Partial<CombinedRootState>,
) => {
  const isolatedListenerMiddleware = createListenerMiddleware();
  registerCoreListeners(
    isolatedListenerMiddleware.startListening as StartListening,
    ports,
  );
  const merged = mergePreloadedState(preloadedState);
  return configureStore({
    reducer: rootReducer,
    ...(merged ? { preloadedState: merged } : {}),
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware().prepend(isolatedListenerMiddleware.middleware),
  });
};

export const createTestStore = (
  preloadedState?: Partial<CombinedRootState>,
  ports?: Partial<ApplicationPorts>,
) => {
  if (ports !== undefined) {
    return createAppStore(ports, preloadedState);
  }
  const merged = mergePreloadedState(preloadedState);
  return configureStore({
    reducer: rootReducer,
    ...(merged ? { preloadedState: merged } : {}),
  });
};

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
registerChatArchiviateListeners(listenerMiddleware.startListening);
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
export type RootState = CombinedRootState;

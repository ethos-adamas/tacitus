import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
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
import {
  listenerMiddleware,
  type AppListenerDispatch,
  type StartListening,
} from './listenerMiddleware';
import {
  rootReducer,
  type AppDispatch,
  type AppStore,
  type RootState,
} from './rootReducer';

const mergePreloadedState = (
  preloadedState?: Partial<RootState>,
): RootState | undefined =>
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
  preloadedState?: Partial<RootState>,
) => {
  const isolatedListenerMiddleware = createListenerMiddleware<
    RootState,
    AppListenerDispatch
  >();
  registerCoreListeners(isolatedListenerMiddleware.startListening, ports);
  const merged = mergePreloadedState(preloadedState);
  return configureStore({
    reducer: rootReducer,
    ...(merged ? { preloadedState: merged } : {}),
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware().prepend(isolatedListenerMiddleware.middleware),
  });
};

export const createTestStore = (
  preloadedState?: Partial<RootState>,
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

export type { AppDispatch, AppStore, RootState };

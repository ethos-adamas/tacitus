import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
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
  ports?: ApplicationPorts,
): void => {
  registerSessioniSicureListeners(startListening, ports?.secureSessions, ports);
  registerMessaggiListeners(
    startListening,
    ports?.secureSessions,
    ports?.getRelay,
    ports,
  );
  registerGruppiListeners(
    startListening,
    ports?.groupSessions,
    ports?.getRelay,
    ports,
  );
  registerChatArchiviateListeners(startListening);
  registerNotificheListeners(startListening);
  registerDispositiviSyncListeners(startListening, ports);
  registerPersistenzaListeners(
    startListening,
    ports?.secureSessions,
    ports?.groupSessions,
    ports,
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
  registerCoreListeners(
    isolatedListenerMiddleware.startListening,
    resolveApplicationPorts(ports),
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

registerCoreListeners(listenerMiddleware.startListening);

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

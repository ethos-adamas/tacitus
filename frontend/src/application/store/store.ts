import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { registerAnteprimeAlbum } from '../album/anteprimeAlbum';
import { registerAlbumListeners } from '../album/trasferimentiAlbum';
import { registerAlbumGruppoListeners } from '../album/trasferimentiAlbumGruppo';
import { registerFileListeners } from '../files/trasferimentiFile';
import {
  createAttachmentTransfers,
  registerAllegati,
} from '../transfers/allegati';
import { registerChatArchiviateListeners } from '../listeners/chatArchiviateListeners';
import { registerDispositiviSyncListeners } from '../listeners/dispositiviSyncListeners';
import { registerGruppiListeners } from '../listeners/gruppiListeners';
import { registerVoiceQueue } from '../media/voiceOutbox';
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
  activeStore: AppStore,
  adapters: ApplicationPorts,
) => {
  const transfers = createAttachmentTransfers(activeStore, adapters);
  const ports: ApplicationPorts = { ...adapters, attachmentInbox: transfers };
  registerSessioniSicureListeners(startListening, ports.secureSessions, ports);
  registerMessaggiListeners(
    startListening,
    ports.secureSessions,
    ports.getRelay,
    ports,
  );
  registerGruppiListeners(
    startListening,
    ports.groupSessions,
    ports.getRelay,
    ports,
  );
  registerChatArchiviateListeners(startListening);
  registerVoiceQueue(startListening, ports);
  registerNotificheListeners(startListening);
  registerDispositiviSyncListeners(startListening, ports);
  const awaitHistorySave = registerPersistenzaListeners(
    startListening,
    ports.secureSessions,
    ports.groupSessions,
    ports,
  );
  return { transfers, awaitHistorySave };
};

export const createAppStore = (
  ports?: Partial<ApplicationPorts>,
  preloadedState?: Partial<RootState>,
) => {
  const isolatedListenerMiddleware = createListenerMiddleware<
    RootState,
    AppListenerDispatch
  >();
  const merged = mergePreloadedState(preloadedState);
  const isolatedStore = configureStore({
    reducer: rootReducer,
    ...(merged ? { preloadedState: merged } : {}),
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware().prepend(isolatedListenerMiddleware.middleware),
  });
  const { transfers, awaitHistorySave } = registerCoreListeners(
    isolatedListenerMiddleware.startListening,
    isolatedStore,
    resolveApplicationPorts(ports),
  );
  transfers.registerListeners(
    isolatedListenerMiddleware.startListening,
    awaitHistorySave,
  );
  return isolatedStore;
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

export const store = configureStore({
  reducer: rootReducer,
  middleware: getDefaultMiddleware =>
    getDefaultMiddleware().prepend(listenerMiddleware.middleware),
});

const { transfers, awaitHistorySave } = registerCoreListeners(
  listenerMiddleware.startListening,
  store,
  resolveApplicationPorts(),
);

registerAlbumListeners(listenerMiddleware.startListening, store);
registerAlbumGruppoListeners(listenerMiddleware.startListening, store);
registerAnteprimeAlbum(listenerMiddleware.startListening, store);
registerFileListeners(listenerMiddleware.startListening, store);
registerAllegati(
  listenerMiddleware.startListening,
  store,
  awaitHistorySave,
  transfers,
);

export type { AppDispatch, AppStore, RootState };

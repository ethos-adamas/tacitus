import { OFFLINE_DELIVERY_FEATURE } from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import {
  codaDrenata,
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  handshakeRicevuto,
  presenzaContattoCambiata,
  relazioneDisattivata,
  relayConnesso,
  relayDisconnesso,
  sessioneSicuraAzzerata,
  sessioneSicuraInNegoziazione,
  sessioneSicuraStabilita,
} from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { RootState } from '../store/rootReducer';
import {
  resolveApplicationPorts,
  type ApplicationPorts,
} from '../runtime/applicationPorts';
import {
  LEGACY_DEVICE_ID,
  extractPeerIdFromCompositeKey,
} from '../../infrastructure/secure-session/compositePeerKey';
import type { GestoreSessioniSicure } from '../../infrastructure/secure-session/sessioniSicure';

export const registerSessioniSicureListeners = (
  startListening: StartListening,
  sessioni?: GestoreSessioniSicure,
  ports?: Partial<ApplicationPorts>,
): void => {
  const resolvedPorts = resolveApplicationPorts(ports);
  const activeSessions = sessioni ?? resolvedPorts.secureSessions;
  type DrainPhase = 'pre-drain' | 'draining-buffer' | 'ready';
  let phase: DrainPhase = 'pre-drain';
  let drainGeneration = 0;
  const pendingHandshakes: Array<{
    tacitusId: TacitusId;
    fromDeviceId?: string;
    body: string;
  }> = [];
  let handshakeQueue: Promise<void> = Promise.resolve();

  const enqueueHandshake = (step: () => void | Promise<void>) => {
    handshakeQueue = handshakeQueue.then(() => step()).catch(() => undefined);
  };

  const removeBufferedHandshakes = (tacitusId: TacitusId) => {
    for (let index = pendingHandshakes.length - 1; index >= 0; index -= 1) {
      if (pendingHandshakes[index].tacitusId === tacitusId) {
        pendingHandshakes.splice(index, 1);
      }
    }
  };

  const initiateIfNeeded = (
    state: RootState,
    tacitusId: TacitusId,
    dispatch: (
      action: ReturnType<typeof sessioneSicuraInNegoziazione>,
    ) => unknown,
  ) => {
    const rel = state.relazioni?.relazioni?.[tacitusId];
    if (rel?.stato !== 'attiva') return;
    if (state.presenzeContatti?.[tacitusId] !== 'online') return;
    const localIdentity = resolvedPorts.getIdentity();
    if (!localIdentity) return;
    const onlineDevices =
      state.relazioni?.dispositiviOnlinePerContatto?.[tacitusId];
    const targetDevices =
      onlineDevices && onlineDevices.length > 0
        ? onlineDevices
        : [LEGACY_DEVICE_ID];
    const offlineCapable = rel.offlineCapable === true;
    for (const deviceId of targetDevices) {
      if (
        activeSessions.pronta(tacitusId, deviceId) ||
        activeSessions.inNegoziazione(tacitusId, deviceId)
      ) {
        continue;
      }
      try {
        activeSessions.avvia(localIdentity, tacitusId, {
          forza: offlineCapable,
          ...(deviceId !== LEGACY_DEVICE_ID ? { deviceId } : {}),
        });
      } catch {
        continue;
      }
    }
    if (
      !activeSessions.pronta(tacitusId) &&
      activeSessions.inNegoziazione(tacitusId) &&
      state.sessioniSicure?.[tacitusId] !== 'negoziazione'
    ) {
      dispatch(sessioneSicuraInNegoziazione(tacitusId));
    }
  };

  const runPostDrainInitiation = (
    getState: () => unknown,
    dispatch: (action: { type: string; payload?: unknown }) => unknown,
  ) => {
    const state = getState() as RootState;
    for (const tacitusId of Object.keys(
      state.relazioni?.contatti ?? {},
    ) as TacitusId[]) {
      const rel = state.relazioni.relazioni[tacitusId];
      if (rel?.stato === 'da-riattivare') {
        if (
          activeSessions.pronta(tacitusId) ||
          activeSessions.inNegoziazione(tacitusId)
        ) {
          activeSessions.elimina(tacitusId);
          dispatch(sessioneSicuraAzzerata(tacitusId));
        }
        continue;
      }
      initiateIfNeeded(state, tacitusId, dispatch);
    }
  };

  const scheduleOnlineInitiation = (
    tacitusId: TacitusId,
    dispatch: (
      action: ReturnType<typeof sessioneSicuraInNegoziazione>,
    ) => unknown,
    getState: () => unknown,
  ) => {
    if (phase === 'ready') {
      initiateIfNeeded(getState() as RootState, tacitusId, dispatch);
      return;
    }
    if (phase === 'draining-buffer') {
      const myGen = drainGeneration;
      enqueueHandshake(() => {
        if (drainGeneration === myGen && phase === 'ready') {
          initiateIfNeeded(getState() as RootState, tacitusId, dispatch);
        }
      });
    }
  };

  const processHandshake = async (
    tacitusId: TacitusId,
    fromDeviceId: string | undefined,
    body: string,
    dispatch: (action: { type: string; payload?: unknown }) => unknown,
    getState: () => unknown,
  ) => {
    const identita = resolvedPorts.getIdentity();
    if (!identita) return;
    const currentState = getState() as RootState;
    if (
      !currentState.relazioni?.contatti?.[tacitusId] ||
      currentState.relazioni?.blocchi?.[tacitusId]
    ) {
      return;
    }
    try {
      const result = await activeSessions.ricevi(
        identita,
        tacitusId,
        body,
        fromDeviceId,
      );
      if (result.pronta) {
        dispatch(sessioneSicuraStabilita(tacitusId));
      } else if (
        !activeSessions.pronta(tacitusId) &&
        activeSessions.inNegoziazione(tacitusId) &&
        (getState() as RootState).sessioniSicure?.[tacitusId] !== 'negoziazione'
      ) {
        dispatch(sessioneSicuraInNegoziazione(tacitusId));
      }
    } catch {
      if (!activeSessions.pronta(tacitusId)) {
        dispatch(sessioneSicuraAzzerata(tacitusId));
      }
      dispatch(erroreMostrato('Connessione protetta non riuscita.'));
    }
  };

  startListening({
    actionCreator: relayConnesso,
    effect: () => {
      drainGeneration += 1;
      phase = 'pre-drain';
      pendingHandshakes.length = 0;
    },
  });

  startListening({
    actionCreator: codaDrenata,
    effect: (_action, { dispatch, getState }) => {
      const myGen = drainGeneration;
      if (pendingHandshakes.length === 0) {
        phase = 'ready';
        runPostDrainInitiation(getState, dispatch);
        return;
      }
      phase = 'draining-buffer';
      const buffered = pendingHandshakes.splice(0, pendingHandshakes.length);
      enqueueHandshake(async () => {
        for (const item of buffered) {
          if (drainGeneration !== myGen) return;
          try {
            await processHandshake(
              item.tacitusId,
              item.fromDeviceId,
              item.body,
              dispatch,
              getState,
            );
          } catch {
            // Isolate per-handshake failures so remaining buffered handshakes still drain.
          }
        }
        if (drainGeneration !== myGen) return;
        phase = 'ready';
        runPostDrainInitiation(getState, dispatch);
      });
    },
  });

  startListening({
    actionCreator: contattoAssociato,
    effect: ({ payload }, { dispatch, getState }) => {
      const offlineCapable =
        payload.peerFeatures?.includes(OFFLINE_DELIVERY_FEATURE) === true;
      if (!payload.online) {
        if (!offlineCapable || !activeSessions.pronta(payload.tacitusId)) {
          activeSessions.elimina(payload.tacitusId);
          if (
            (getState() as RootState).sessioniSicure?.[payload.tacitusId] !==
            'assente'
          ) {
            dispatch(sessioneSicuraAzzerata(payload.tacitusId));
          }
        }
        return;
      }
      scheduleOnlineInitiation(payload.tacitusId, dispatch, getState);
    },
  });

  startListening({
    actionCreator: presenzaContattoCambiata,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const offlineCapable =
        state.relazioni?.relazioni?.[payload.tacitusId]?.offlineCapable ===
        true;
      if (!payload.online) {
        if (!offlineCapable || !activeSessions.pronta(payload.tacitusId)) {
          activeSessions.elimina(payload.tacitusId);
          if (state.sessioniSicure?.[payload.tacitusId] !== 'assente') {
            dispatch(sessioneSicuraAzzerata(payload.tacitusId));
          }
        }
        return;
      }
      scheduleOnlineInitiation(payload.tacitusId, dispatch, getState);
    },
  });

  startListening({
    actionCreator: handshakeRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      if (phase === 'pre-drain') {
        pendingHandshakes.push(payload);
        return;
      }
      enqueueHandshake(() =>
        processHandshake(
          payload.tacitusId,
          payload.fromDeviceId,
          payload.body,
          dispatch,
          getState,
        ),
      );
    },
  });

  startListening({
    actionCreator: relazioneDisattivata,
    effect: ({ payload }) => {
      removeBufferedHandshakes(payload);
      activeSessions.elimina(payload);
    },
  });

  startListening({
    actionCreator: contattoRimosso,
    effect: ({ payload }) => {
      removeBufferedHandshakes(payload);
      activeSessions.elimina(payload);
    },
  });

  startListening({
    actionCreator: contattoBloccato,
    effect: ({ payload }) => {
      removeBufferedHandshakes(payload);
      activeSessions.elimina(payload);
    },
  });

  startListening({
    actionCreator: relayDisconnesso,
    effect: (_action, { dispatch, getState }) => {
      drainGeneration += 1;
      phase = 'pre-drain';
      pendingHandshakes.length = 0;
      const state = getState() as RootState;
      const sessionKeys = activeSessions.elencaChiavi
        ? activeSessions.elencaChiavi()
        : Object.keys(activeSessions.esportaStati());
      const ids = new Set<TacitusId>([
        ...(Object.keys(state.relazioni?.contatti ?? {}) as TacitusId[]),
        ...(Object.keys(state.sessioniSicure ?? {}) as TacitusId[]),
        ...sessionKeys.map(extractPeerIdFromCompositeKey),
      ]);
      ids.forEach(tacitusId => {
        const offlineCapable =
          state.relazioni?.relazioni?.[tacitusId]?.offlineCapable === true;
        if (!offlineCapable || !activeSessions.pronta(tacitusId)) {
          activeSessions.elimina(tacitusId);
          if (state.sessioniSicure?.[tacitusId] === 'pronta') {
            dispatch(sessioneSicuraAzzerata(tacitusId));
          }
        }
      });
    },
  });
};

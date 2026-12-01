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
import type { RootState } from '../store/store';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import type { GestoreSessioniSicure } from '../../infrastructure/secure-session/sessioniSicure';

export const registerSessioniSicureListeners = (
  startListening: StartListening,
  sessioni: GestoreSessioniSicure,
): void => {
  type DrainPhase = 'pre-drain' | 'draining-buffer' | 'ready';
  let phase: DrainPhase = 'pre-drain';
  let drainGeneration = 0;
  const pendingHandshakes: Array<{ tacitusId: TacitusId; body: string }> = [];
  let handshakeQueue = Promise.resolve();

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
    if (sessioni.pronta(tacitusId) || sessioni.inNegoziazione(tacitusId)) {
      return;
    }
    const localIdentity = leggiIdentitaLocale();
    if (localIdentity.provider === 'linked-device') {
      return;
    }
    const offlineCapable = rel.offlineCapable === true;
    sessioni.avvia(localIdentity, tacitusId, { forza: offlineCapable });
    if (
      sessioni.inNegoziazione(tacitusId) &&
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
        if (sessioni.pronta(tacitusId) || sessioni.inNegoziazione(tacitusId)) {
          sessioni.elimina(tacitusId);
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
      handshakeQueue = handshakeQueue.then(() => {
        if (drainGeneration === myGen && phase === 'ready') {
          initiateIfNeeded(getState() as RootState, tacitusId, dispatch);
        }
      });
    }
  };

  const processHandshake = async (
    tacitusId: TacitusId,
    body: string,
    dispatch: (action: { type: string; payload?: unknown }) => unknown,
    getState: () => unknown,
  ) => {
    try {
      if (leggiIdentitaLocale().provider === 'linked-device') return;
    } catch {
      return;
    }
    const currentState = getState() as RootState;
    if (
      !currentState.relazioni?.contatti?.[tacitusId] ||
      currentState.relazioni?.blocchi?.[tacitusId]
    ) {
      return;
    }
    try {
      const result = await sessioni.ricevi(
        leggiIdentitaLocale(),
        tacitusId,
        body,
      );
      if (result.pronta) {
        dispatch(sessioneSicuraStabilita(tacitusId));
      } else if (
        sessioni.inNegoziazione(tacitusId) &&
        (getState() as RootState).sessioniSicure?.[tacitusId] !== 'negoziazione'
      ) {
        dispatch(sessioneSicuraInNegoziazione(tacitusId));
      }
    } catch {
      if (!sessioni.pronta(tacitusId)) {
        dispatch(sessioneSicuraAzzerata(tacitusId));
      }
      dispatch(erroreMostrato('Negoziazione della Sessione sicura fallita.'));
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
      handshakeQueue = handshakeQueue.then(async () => {
        for (const item of buffered) {
          if (drainGeneration !== myGen) return;
          await processHandshake(item.tacitusId, item.body, dispatch, getState);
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
        if (!offlineCapable || !sessioni.pronta(payload.tacitusId)) {
          sessioni.elimina(payload.tacitusId);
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
        if (!offlineCapable || !sessioni.pronta(payload.tacitusId)) {
          sessioni.elimina(payload.tacitusId);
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
      handshakeQueue = handshakeQueue.then(() =>
        processHandshake(payload.tacitusId, payload.body, dispatch, getState),
      );
    },
  });

  startListening({
    actionCreator: relazioneDisattivata,
    effect: ({ payload }) => {
      removeBufferedHandshakes(payload);
      sessioni.elimina(payload);
    },
  });

  startListening({
    actionCreator: contattoRimosso,
    effect: ({ payload }) => {
      removeBufferedHandshakes(payload);
      sessioni.elimina(payload);
    },
  });

  startListening({
    actionCreator: contattoBloccato,
    effect: ({ payload }) => {
      removeBufferedHandshakes(payload);
      sessioni.elimina(payload);
    },
  });

  startListening({
    actionCreator: relayDisconnesso,
    effect: (_action, { dispatch, getState }) => {
      drainGeneration += 1;
      phase = 'pre-drain';
      pendingHandshakes.length = 0;
      const state = getState() as RootState;
      const ids = new Set<TacitusId>([
        ...(Object.keys(state.relazioni?.contatti ?? {}) as TacitusId[]),
        ...(Object.keys(state.sessioniSicure ?? {}) as TacitusId[]),
        ...(Object.keys(sessioni.esportaStati()) as TacitusId[]),
      ]);
      ids.forEach(tacitusId => {
        const offlineCapable =
          state.relazioni?.relazioni?.[tacitusId]?.offlineCapable === true;
        if (!offlineCapable || !sessioni.pronta(tacitusId)) {
          sessioni.elimina(tacitusId);
          if (state.sessioniSicure?.[tacitusId] === 'pronta') {
            dispatch(sessioneSicuraAzzerata(tacitusId));
          }
        }
      });
    },
  });
};

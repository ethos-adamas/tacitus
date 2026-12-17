import type { UnknownAction } from '@reduxjs/toolkit';
import type {
  CallStateSink,
  CallStateSnapshot,
} from '../../infrastructure/calls/callPorts';
import {
  chiamataAltroDispositivoAggiornata,
  chiamataAvviata,
  chiamataInArrivoAzzerata,
  chiamataInArrivoImpostata,
  chiamataTerminata,
  epocaChiaveAggiornata,
  erroreChiamataImpostato,
  mediaLocaleAggiornato,
  partecipanteChiamataAggiornato,
  partecipanteChiamataGruppoEntrato,
  partecipanteChiamataGruppoUscito,
  partecipanteChiamataRimosso,
  statoChiamataAggiornato,
  statoChiamataGruppoImpostato,
  vistaEspansaMobileImpostata,
  type ChiamateState,
} from '../store/chiamateSlice';

export type ReduxCallStateStoreSlice = {
  chiamate: ChiamateState;
  dispositivi?: {
    deviceIdLocale: string;
    dispositivi: ReadonlyArray<{ deviceId: string; online: boolean }>;
  };
};

export const createReduxCallStateSink = (
  dispatch: (action: UnknownAction) => unknown,
  getState: () => ReduxCallStateStoreSlice,
): CallStateSink => ({
  getState: (): CallStateSnapshot => {
    const state = getState();
    return {
      chiamataAttiva: state.chiamate.chiamataAttiva,
      chiamataInArrivo: state.chiamate.chiamataInArrivo,
      chiamateGruppoAttive: state.chiamate.chiamateGruppoAttive,
      chiamateAltriDispositivi: state.chiamate.chiamateAltriDispositivi,
      iceServers: state.chiamate.iceServers,
      ...(state.dispositivi ? { dispositivi: state.dispositivi } : {}),
    };
  },
  startCall: call => {
    dispatch(chiamataAvviata(call));
  },
  updateCallState: patch => {
    dispatch(statoChiamataAggiornato(patch));
  },
  updateLocalMedia: patch => {
    dispatch(mediaLocaleAggiornato(patch));
  },
  updateKeyEpoch: patch => {
    dispatch(epocaChiaveAggiornata(patch));
  },
  upsertParticipant: patch => {
    dispatch(partecipanteChiamataAggiornato(patch));
  },
  removeParticipant: participantKey => {
    dispatch(partecipanteChiamataRimosso(participantKey));
  },
  setExpandedView: expanded => {
    dispatch(vistaEspansaMobileImpostata(expanded));
  },
  endCall: callId => {
    dispatch(chiamataTerminata(callId));
  },
  setIncomingCall: incoming => {
    dispatch(chiamataInArrivoImpostata(incoming));
  },
  clearIncomingCall: callId => {
    dispatch(chiamataInArrivoAzzerata(callId));
  },
  setGroupCallState: (groupId, participants) => {
    dispatch(statoChiamataGruppoImpostato({ groupId, participants }));
  },
  addGroupCallParticipant: (groupId, participant) => {
    dispatch(partecipanteChiamataGruppoEntrato({ groupId, participant }));
  },
  removeGroupCallParticipant: (groupId, tacitusId, deviceId) => {
    dispatch(
      partecipanteChiamataGruppoUscito({
        groupId,
        tacitusId,
        ...(deviceId !== undefined ? { deviceId } : {}),
      }),
    );
  },
  setError: message => {
    dispatch(erroreChiamataImpostato(message));
  },
  updateSiblingDeviceCall: patch => {
    dispatch(chiamataAltroDispositivoAggiornata(patch));
  },
});

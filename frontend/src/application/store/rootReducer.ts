import {
  combineReducers,
  type Store,
  type ThunkDispatch,
  type UnknownAction,
} from '@reduxjs/toolkit';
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

export type RootState = ReturnType<typeof combinedReducer>;
export type AppDispatch = ThunkDispatch<RootState, unknown, UnknownAction>;
export type AppStore = Store<RootState, UnknownAction> & {
  dispatch: AppDispatch;
};

export const rootReducer = (
  state: RootState | undefined,
  action: UnknownAction,
): RootState => {
  if (statoApplicazioneBloccato.match(action) && state) {
    return combinedReducer(
      {
        changelog: state.changelog,
        identitaLocale: state.identitaLocale,
        tema: state.tema,
        notifiche: state.notifiche,
        feedback: state.feedback,
      } as RootState,
      action,
    );
  }
  return combinedReducer(state, action);
};

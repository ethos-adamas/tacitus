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
import { fotoProfiloReducer } from './fotoProfiloSlice';
import { gifReducer } from './gifSlice';
import { gruppiReducer } from './gruppiSlice';
import { identitaLocaleReducer } from './identitaLocaleSlice';
import { messaggiSalvatiReducer } from './messaggiSalvatiSlice';
import { modificaReducer } from './modificaSlice';
import { navigazioneReducer } from './navigazioneSlice';
import { notificheReducer } from './notificheSlice';
import { outboxReducer } from './outboxSlice';
import { preferenzeChatReducer } from './preferenzeChatSlice';
import { presenzeContattiReducer } from './presenzeContattiSlice';
import { relazioniReducer } from './relazioniSlice';
import { sessioniSicureReducer } from './sessioniSicureSlice';
import { stickerReducer } from './stickerSlice';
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
  fotoProfilo: fotoProfiloReducer,
  gif: gifReducer,
  gruppi: gruppiReducer,
  identitaLocale: identitaLocaleReducer,
  messaggiSalvati: messaggiSalvatiReducer,
  modifica: modificaReducer,
  notifiche: notificheReducer,
  navigazione: navigazioneReducer,
  outbox: outboxReducer,
  preferenzeChat: preferenzeChatReducer,
  presenzeContatti: presenzeContattiReducer,
  relazioni: relazioniReducer,
  sessioniSicure: sessioniSicureReducer,
  sticker: stickerReducer,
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

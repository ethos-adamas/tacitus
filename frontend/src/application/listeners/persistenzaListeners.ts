import {
  consensoFotoCambiato,
  ricezioneFotoCambiata,
} from '../store/albumSlice';
import { isAnyOf } from '@reduxjs/toolkit';
import {
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  contattoSbloccato,
  erroreGruppoRelayRicevuto,
  gruppoSciolto,
  gruppoSelezionato,
  intentoDiContattoAnnullato,
  intentoDiContattoCreato,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoAnnullatoRicevuto,
  invitoGruppoRifiutatoRicevuto,
  membroGruppoOnlineRicevuto,
  membroGruppoRimosso,
  membroGruppoUscitoRicevuto,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioRicevuto,
  relazioneDisattivata,
  relayConnesso,
  ricevutaRiconnessioneSalvata,
  statoGruppoApplicato,
} from '../store/eventi';
import {
  bozzaAggiornata,
  conversazioneSelezionata,
  conversazioniCaricate,
} from '../store/conversazioniSlice';
import {
  bozzaGruppoAggiornata,
  gruppiCaricati,
  gruppoCreato,
  gruppoEliminatoLocalmente,
  gruppoStatoCambiato,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoInviatoLocale,
  membroGruppoRimossoLocalmente,
} from '../store/gruppiSlice';
import { erroreMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import { relazioniCaricate } from '../store/relazioniSlice';
import type { RootState } from '../store/store';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  enqueueStateSave,
  type PersistedState,
} from '../../infrastructure/persistence/localPersistence';

const DRAFT_SAVE_DELAY_MS = 500;

export const registerPersistenzaListeners = (
  startListening: StartListening,
): void => {
  startListening({
    matcher: isAnyOf(
      consensoFotoCambiato,
      ricezioneFotoCambiata,
      bozzaAggiornata,
      bozzaGruppoAggiornata,
      contattoAssociato,
      contattoBloccato,
      contattoRimosso,
      contattoSbloccato,
      conversazioneSelezionata,
      conversazioniCaricate,
      erroreGruppoRelayRicevuto,
      gruppiCaricati,
      gruppoCreato,
      gruppoEliminatoLocalmente,
      gruppoSciolto,
      gruppoSelezionato,
      gruppoStatoCambiato,
      intentoDiContattoAnnullato,
      intentoDiContattoCreato,
      invitoGruppoAccettatoRicevuto,
      invitoGruppoAnnullatoLocalmente,
      invitoGruppoAnnullatoRicevuto,
      invitoGruppoInviatoLocale,
      invitoGruppoRifiutatoRicevuto,
      membroGruppoOnlineRicevuto,
      membroGruppoRimosso,
      membroGruppoRimossoLocalmente,
      membroGruppoUscitoRicevuto,
      messaggioGruppoInviato,
      messaggioGruppoRicevuto,
      messaggioInviato,
      messaggioRicevuto,
      relazioneDisattivata,
      relazioniCaricate,
      relayConnesso,
      ricevutaRiconnessioneSalvata,
      statoGruppoApplicato,
    ),
    effect: async (
      action,
      { cancelActiveListeners, delay, dispatch, getState },
    ) => {
      // Every keystroke updates the draft; saving the whole encrypted history each time lags typing.
      if (
        bozzaAggiornata.match(action) ||
        bozzaGruppoAggiornata.match(action)
      ) {
        cancelActiveListeners();
        await delay(DRAFT_SAVE_DELAY_MS);
      }
      const state = getState() as RootState;
      if (state.identitaLocale.stato !== 'pronta') return;
      const persisted: PersistedState = {
        album: state.album.preferenze,
        conversazioni: {
          perContatto: state.conversazioni.perContatto,
        },
        ...(state.gruppi
          ? { gruppi: { perGruppo: state.gruppi.perGruppo } }
          : {}),
        relazioni: {
          blocchi: state.relazioni.blocchi,
          intenti: state.relazioni.intenti,
          contatti: state.relazioni.contatti,
          relazioni: state.relazioni.relazioni,
        },
      };
      void enqueueStateSave(leggiIdentitaLocale(), persisted).catch(reason => {
        const message =
          reason instanceof DOMException && reason.name === 'QuotaExceededError'
            ? 'Spazio locale esaurito. I nuovi dati non sono stati salvati.'
            : 'Salvataggio locale non riuscito. I nuovi dati non sono stati salvati.';
        dispatch(erroreMostrato(message));
      });
    },
  });
};

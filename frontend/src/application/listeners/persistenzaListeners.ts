import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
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
  messaggioGruppoNonInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioNonInviato,
  messaggioRicevuto,
  reazioneApplicata,
  reazioneGruppoApplicata,
  relazioneDisattivata,
  relayConnesso,
  ricevutaRiconnessioneSalvata,
  sessioneSicuraAzzerata,
  sessioneSicuraStabilita,
  statoCrittograficoAggiornato,
  statoGruppoApplicato,
} from '../store/eventi';
import {
  bozzaAggiornata,
  conversazioneSelezionata,
  conversazioniCaricate,
  messaggiConversazioneUniti,
  reazioneNonLettaVisitata,
  reazioneSincronizzataApplicata,
} from '../store/conversazioniSlice';
import {
  bozzaGruppoAggiornata,
  gruppiCaricati,
  gruppoCreato,
  gruppoEliminatoLocalmente,
  gruppoSincronizzatoUnito,
  gruppoStatoCambiato,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoInviatoLocale,
  membroGruppoRimossoLocalmente,
  muteGruppoAggiornato,
  muteGruppoSincronizzatoApplicato,
  reazioneGruppoNonLettaVisitata,
  reazioneGruppoSincronizzataApplicata,
} from '../store/gruppiSlice';
import {
  bozzaSalvatiAggiornata,
  messaggiSalvatiCaricati,
  messaggiSalvatiUniti,
  messaggioSalvatoAggiunto,
  reazioneSalvataApplicata,
  reazioneSalvataSincronizzataApplicata,
} from '../store/messaggiSalvatiSlice';
import { erroreMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import {
  contattiSincronizzatiUniti,
  relazioniCaricate,
} from '../store/relazioniSlice';
import type { RootState } from '../store/store';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  enqueueStateSave,
  type PersistedState,
} from '../../infrastructure/persistence/localPersistence';
import type {
  GestoreSessioniGruppo,
  PersistedGroupSession,
} from '../../infrastructure/secure-session/sessioniGruppo';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import type { GestoreSessioniSicure } from '../../infrastructure/secure-session/sessioniSicure';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';

const DRAFT_SAVE_DELAY_MS = 500;

const sanitizeChatEntries = <
  K extends string,
  T extends { rispostaInCorso?: unknown; reazioniNonLette?: string[] },
>(
  entries: Record<K, T>,
): Record<K, T> => {
  const sanitized = {} as Record<K, T>;
  for (const [id, entry] of Object.entries(entries) as Array<[K, T]>) {
    const copy = { ...entry };
    delete copy.rispostaInCorso;
    if (!copy.reazioniNonLette?.length) {
      delete copy.reazioniNonLette;
    }
    sanitized[id] = copy;
  }
  return sanitized;
};

export const buildPersistedState = (
  state: RootState,
  sessioniSicure: Pick<
    GestoreSessioniSicure,
    'esportaStati'
  > = sessioniSicureAttive,
  sessioniGruppo: Pick<
    GestoreSessioniGruppo,
    'esportaStati'
  > = sessioniGruppoAttive,
): PersistedState => {
  const exportedSecure = sessioniSicure.esportaStati();
  const filteredSecure: Record<TacitusId, string> = {};
  (Object.entries(exportedSecure) as Array<[TacitusId, string]>).forEach(
    ([tacitusId, json]) => {
      if (
        state.relazioni.contatti[tacitusId] &&
        !state.relazioni.blocchi[tacitusId] &&
        state.relazioni.relazioni[tacitusId]?.offlineCapable === true
      ) {
        filteredSecure[tacitusId] = json;
      }
    },
  );
  const exportedGroup = sessioniGruppo.esportaStati();
  const filteredGroup: Record<GroupId, PersistedGroupSession> = {};
  (
    Object.entries(exportedGroup) as Array<[GroupId, PersistedGroupSession]>
  ).forEach(([groupId, sessionState]) => {
    if (state.gruppi?.perGruppo[groupId]?.stato === 'attivo') {
      filteredGroup[groupId] = sessionState;
    }
  });
  return {
    album: state.album.preferenze,
    conversazioni: {
      perContatto: sanitizeChatEntries(state.conversazioni.perContatto),
    },
    ...(state.gruppi
      ? {
          gruppi: {
            perGruppo: sanitizeChatEntries(state.gruppi.perGruppo),
          },
        }
      : {}),
    ...(state.messaggiSalvati &&
    (state.messaggiSalvati.dati.messaggi.length > 0 ||
      state.messaggiSalvati.dati.bozza.length > 0)
      ? {
          messaggiSalvati: {
            bozza: state.messaggiSalvati.dati.bozza,
            messaggi: state.messaggiSalvati.dati.messaggi,
          },
        }
      : {}),
    relazioni: {
      blocchi: state.relazioni.blocchi,
      intenti: state.relazioni.intenti,
      contatti: state.relazioni.contatti,
      relazioni: state.relazioni.relazioni,
    },
    ...(Object.keys(filteredSecure).length > 0
      ? { sessioniSicure: filteredSecure }
      : {}),
    ...(Object.keys(filteredGroup).length > 0
      ? { sessioniGruppo: filteredGroup }
      : {}),
  };
};

export const registerPersistenzaListeners = (
  startListening: StartListening,
  sessioniSicure: Pick<
    GestoreSessioniSicure,
    'esportaStati'
  > = sessioniSicureAttive,
  sessioniGruppo: Pick<
    GestoreSessioniGruppo,
    'esportaStati'
  > = sessioniGruppoAttive,
): void => {
  startListening({
    matcher: isAnyOf(
      consensoFotoCambiato,
      ricezioneFotoCambiata,
      bozzaAggiornata,
      bozzaGruppoAggiornata,
      bozzaSalvatiAggiornata,
      contattoAssociato,
      contattoBloccato,
      contattoRimosso,
      contattoSbloccato,
      contattiSincronizzatiUniti,
      conversazioneSelezionata,
      conversazioniCaricate,
      messaggiConversazioneUniti,
      erroreGruppoRelayRicevuto,
      gruppiCaricati,
      gruppoCreato,
      gruppoEliminatoLocalmente,
      gruppoSincronizzatoUnito,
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
      muteGruppoAggiornato,
      muteGruppoSincronizzatoApplicato,
      messaggioGruppoInviato,
      messaggioGruppoNonInviato,
      messaggioGruppoRicevuto,
      messaggioInviato,
      messaggioNonInviato,
      messaggioRicevuto,
      messaggiSalvatiCaricati,
      messaggiSalvatiUniti,
      messaggioSalvatoAggiunto,
      reazioneApplicata,
      reazioneSincronizzataApplicata,
      reazioneGruppoApplicata,
      reazioneGruppoSincronizzataApplicata,
      reazioneSalvataApplicata,
      reazioneSalvataSincronizzataApplicata,
      reazioneGruppoNonLettaVisitata,
      reazioneNonLettaVisitata,
      relazioneDisattivata,
      relazioniCaricate,
      relayConnesso,
      ricevutaRiconnessioneSalvata,
      sessioneSicuraAzzerata,
      sessioneSicuraStabilita,
      statoCrittograficoAggiornato,
      statoGruppoApplicato,
    ),
    effect: async (
      action,
      { cancelActiveListeners, delay, dispatch, getState },
    ) => {
      // Every keystroke updates the draft; saving the whole encrypted history each time lags typing.
      if (
        bozzaAggiornata.match(action) ||
        bozzaGruppoAggiornata.match(action) ||
        bozzaSalvatiAggiornata.match(action)
      ) {
        cancelActiveListeners();
        await delay(DRAFT_SAVE_DELAY_MS);
      }
      const state = getState() as RootState;
      if (state.identitaLocale.stato !== 'pronta') return;
      const persisted = buildPersistedState(
        state,
        sessioniSicure,
        sessioniGruppo,
      );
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

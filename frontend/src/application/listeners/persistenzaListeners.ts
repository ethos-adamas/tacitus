import {
  allegatiCronologie,
  allegatiSenzaRiferimenti,
} from './cronologieLocali';
import {
  anteprimaImpostata,
  muteContattiAggiornato,
  ricercaGifOnlineImpostata,
  ultraPrivacyImpostata,
} from '../store/preferenzeChatSlice';
import { messaggioAggiornato } from '../store/modifiche';
import {
  fotoDaSalvare,
  fotoProfiloAccodata,
  fotoProfiloNonSalvata,
  fotoProfiloRicevuta,
  fotoProfiloSalvata,
  supportoFotoProfiloRicevuto,
} from '../store/fotoProfiloSlice';
import type { GroupId } from '../../domain/gruppi';
import {
  consensoFotoCambiato,
  preferenzeAlbumCaricate,
  ricezioneFotoCambiata,
} from '../store/albumSlice';
import {
  archivioChatImpostato,
  chatArchiviataAlternata,
  chatArchiviateCaricate,
  chatArchiviateSincronizzateApplicate,
  chatRimossaDaArchivio,
  rimuoviArchivioSuMessaggioImpostato,
} from '../store/chatArchiviateSlice';
import {
  chatFissataAlternata,
  chatFissateCaricate,
  chatFissateRiordinate,
  chatFissateSincronizzateApplicate,
} from '../store/chatFissateSlice';
import { isAnyOf } from '@reduxjs/toolkit';
import {
  cronologieLocaliEliminate,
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
  messaggioFissatoApplicato,
  messaggioGruppoFissatoApplicato,
  messaggioGruppoInviato,
  messaggioGruppoNonInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioNonInviato,
  messaggioRicevuto,
  vocaleAscoltato,
  reazioneApplicata,
  reazioneGruppoApplicata,
  relazioneDisattivata,
  relayConnesso,
  ricevutaRiconnessioneSalvata,
  sessioneSicuraAzzerata,
  sessioneSicuraStabilita,
  statoCrittograficoAggiornato,
  ruoliGruppoApplicati,
  statoGruppoApplicato,
} from '../store/eventi';
import {
  bozzaAggiornata,
  conversazioneSelezionata,
  conversazioniCaricate,
  letturaConversazioneSincronizzata,
  messaggiConversazioneUniti,
  messaggioFissatoSincronizzatoApplicato,
  reazioneNonLettaVisitata,
  reazioneSincronizzataApplicata,
} from '../store/conversazioniSlice';
import {
  deltaSyncRemotoApplicato,
  operazioneSyncLocaleAccodata,
} from '../store/dispositiviSlice';
import {
  bozzaGruppoAggiornata,
  gruppiCaricati,
  gruppoCreato,
  gruppoEliminatoLocalmente,
  gruppoSincronizzatoUnito,
  gruppoStatoCambiato,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoInviatoLocale,
  letturaGruppoSincronizzata,
  membroGruppoNicknameAggiornato,
  membroGruppoRimossoLocalmente,
  messaggioGruppoFissatoSincronizzatoApplicato,
  muteGruppoAggiornato,
  muteGruppoSincronizzatoApplicato,
  nicknameProprioInGruppiAggiornato,
  reazioneGruppoNonLettaVisitata,
  reazioneGruppoSincronizzataApplicata,
} from '../store/gruppiSlice';
import {
  identitaLocaleAssente,
  identitaLocaleBloccata,
  nicknameLocaleAggiornato,
} from '../store/identitaLocaleSlice';
import {
  bozzaSalvatiAggiornata,
  messaggiSalvatiCaricati,
  messaggiSalvatiFissatiUniti,
  messaggiSalvatiUniti,
  messaggioSalvatoAggiunto,
  messaggioSalvatoFissatoApplicato,
  messaggioSalvatoFissatoSincronizzatoApplicato,
  reazioneSalvataApplicata,
  reazioneSalvataSincronizzataApplicata,
} from '../store/messaggiSalvatiSlice';
import { erroreMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import {
  outboxAccodata,
  outboxContattoPulita,
  outboxGruppoPulita,
  outboxRimossa,
  outboxSvuotata,
} from '../store/outboxSlice';
import {
  contattiSincronizzatiUniti,
  contattoNicknameAggiornato,
  contattoNicknameLocaleImpostato,
  contattoNicknameLocaleSincronizzato,
  relazioneSincronizzataApplicata,
  relazioniCaricate,
} from '../store/relazioniSlice';
import type { RootState } from '../store/rootReducer';
import type { PersistedState } from '../../domain/persistenza';
import type {
  GestoreSessioniGruppo,
  PersistedGroupSession,
} from '../../infrastructure/secure-session/sessioniGruppo';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { extractPeerIdFromCompositeKey } from '../../infrastructure/secure-session/compositePeerKey';
import type { GestoreSessioniSicure } from '../../infrastructure/secure-session/sessioniSicure';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';
import { getActiveLockKey } from '../../infrastructure/security/appLock';
import {
  resolveApplicationPorts,
  type ApplicationPorts,
} from '../runtime/applicationPorts';

const DRAFT_SAVE_DELAY_MS = 500;

let activeFlushPending:
  ((retryFailed?: boolean) => Promise<boolean> | undefined) | undefined;
let lifecycleListenersAttached = false;

const ensureLifecycleListeners = (): void => {
  if (lifecycleListenersAttached) return;
  lifecycleListenersAttached = true;
  if (
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    window.addEventListener('pagehide', () => {
      activeFlushPending?.();
    });
  }
  if (
    typeof document !== 'undefined' &&
    typeof document.addEventListener === 'function'
  ) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        activeFlushPending?.();
      }
    });
  }
};

export const flushPendingPersistence = (): void => {
  activeFlushPending?.();
};

export const persistBeforeUpdate = async (): Promise<boolean> => {
  let pending = activeFlushPending?.(true);
  while (pending) {
    if (!(await pending)) return false;
    // More edits can arrive while Web Crypto and IndexedDB finish the write.
    const latest = activeFlushPending?.();
    if (latest === pending) break;
    pending = latest;
  }
  return true;
};

const sanitizeChatEntries = <
  K extends string,
  T extends {
    rispostaInCorso?: unknown;
    reazioniNonLette?: string[];
    messaggiFissati?: unknown[];
  },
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
    if (!copy.messaggiFissati?.length) {
      delete copy.messaggiFissati;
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
  const filteredSecure: Record<string, string> = {};
  Object.entries(exportedSecure).forEach(([compositeKey, json]) => {
    const tacitusId = extractPeerIdFromCompositeKey(compositeKey);
    if (
      state.relazioni.contatti[tacitusId] &&
      !state.relazioni.blocchi[tacitusId] &&
      state.relazioni.relazioni[tacitusId]?.offlineCapable === true
    ) {
      filteredSecure[compositeKey] = json;
    }
  });
  const exportedGroup = sessioniGruppo.esportaStati();
  const filteredGroup: Record<GroupId, PersistedGroupSession> = {};
  (
    Object.entries(exportedGroup) as Array<[GroupId, PersistedGroupSession]>
  ).forEach(([groupId, sessionState]) => {
    if (state.gruppi?.perGruppo[groupId]?.stato === 'attivo') {
      filteredGroup[groupId] = sessionState;
    }
  });
  const hasSyncState =
    state.dispositivi &&
    (Object.keys(state.dispositivi.vettoreSync).length > 0 ||
      Object.keys(state.dispositivi.minSeqPerOrigine ?? {}).length > 0 ||
      state.dispositivi.logSync.length > 0 ||
      state.dispositivi.hlc !== undefined ||
      state.dispositivi.ultimoSyncIl !== undefined);
  const hasChatFissate =
    state.chatFissate !== undefined &&
    (state.chatFissate.ordine.length > 0 ||
      state.chatFissate.aggiornatoIl !== undefined);
  const hasChatArchiviate =
    state.chatArchiviate !== undefined &&
    (state.chatArchiviate.chiavi.length > 0 ||
      state.chatArchiviate.rimuoviAllArrivoMessaggio !== true ||
      state.chatArchiviate.aggiornatoIl !== undefined);
  const fotoProfilo = fotoDaSalvare(state.fotoProfilo);
  return {
    ...(fotoProfilo ? { fotoProfilo } : {}),
    album: state.album.preferenze,
    ...(state.preferenzeChat &&
    (state.preferenzeChat.ultraPrivacy ||
      state.preferenzeChat.anteprimaUltimoMessaggio ||
      state.preferenzeChat.ricercaGifOnline === false ||
      Object.keys(state.preferenzeChat.silenziaContatti).length > 0)
      ? { preferenzeChat: state.preferenzeChat }
      : {}),
    ...(hasChatArchiviate
      ? {
          chatArchiviate: {
            chiavi: state.chatArchiviate.chiavi,
            rimuoviAllArrivoMessaggio:
              state.chatArchiviate.rimuoviAllArrivoMessaggio,
            ...(state.chatArchiviate.aggiornatoIl !== undefined
              ? { aggiornatoIl: state.chatArchiviate.aggiornatoIl }
              : {}),
          },
        }
      : {}),
    ...(hasChatFissate
      ? {
          chatFissate: {
            ordine: state.chatFissate.ordine,
            ...(state.chatFissate.aggiornatoIl !== undefined
              ? { aggiornatoIl: state.chatFissate.aggiornatoIl }
              : {}),
          },
        }
      : {}),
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
      state.messaggiSalvati.dati.bozza.length > 0 ||
      (state.messaggiSalvati.dati.messaggiFissati?.length ?? 0) > 0)
      ? {
          messaggiSalvati: {
            bozza: state.messaggiSalvati.dati.bozza,
            messaggi: state.messaggiSalvati.dati.messaggi,
            ...(state.messaggiSalvati.dati.messaggiFissati?.length
              ? { messaggiFissati: state.messaggiSalvati.dati.messaggiFissati }
              : {}),
          },
        }
      : {}),
    ...(state.outbox?.items.length ? { outbox: state.outbox.items } : {}),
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
    ...(hasSyncState
      ? {
          syncDispositivi: {
            vettoreSync: state.dispositivi.vettoreSync,
            ...(Object.keys(state.dispositivi.minSeqPerOrigine ?? {}).length > 0
              ? { minSeqPerOrigine: state.dispositivi.minSeqPerOrigine }
              : {}),
            logSync: state.dispositivi.logSync,
            ...(state.dispositivi.hlc ? { hlc: state.dispositivi.hlc } : {}),
            ...(state.dispositivi.ultimoSyncIl !== undefined
              ? { ultimoSyncIl: state.dispositivi.ultimoSyncIl }
              : {}),
          },
        }
      : {}),
    ...(state.identitaLocale.stato === 'pronta' &&
    state.identitaLocale.nicknameUpdatedAt !== undefined
      ? { nicknameUpdatedAt: state.identitaLocale.nicknameUpdatedAt }
      : {}),
  };
};

const isDraftAction = isAnyOf(
  bozzaAggiornata,
  bozzaGruppoAggiornata,
  bozzaSalvatiAggiornata,
);

const isFrequentSaveAction = isAnyOf(
  fotoProfiloAccodata,
  messaggioAggiornato,
  chatRimossaDaArchivio,
  conversazioneSelezionata,
  deltaSyncRemotoApplicato,
  gruppoSelezionato,
  letturaConversazioneSincronizzata,
  letturaGruppoSincronizzata,
  membroGruppoOnlineRicevuto,
  messaggiConversazioneUniti,
  messaggioGruppoInviato,
  messaggioGruppoNonInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioNonInviato,
  messaggioRicevuto,
  vocaleAscoltato,
  messaggiSalvatiFissatiUniti,
  messaggiSalvatiUniti,
  messaggioFissatoApplicato,
  messaggioFissatoSincronizzatoApplicato,
  messaggioGruppoFissatoApplicato,
  messaggioGruppoFissatoSincronizzatoApplicato,
  messaggioSalvatoAggiunto,
  messaggioSalvatoFissatoApplicato,
  messaggioSalvatoFissatoSincronizzatoApplicato,
  operazioneSyncLocaleAccodata,
  outboxAccodata,
  outboxContattoPulita,
  outboxGruppoPulita,
  outboxRimossa,
  outboxSvuotata,
  reazioneApplicata,
  reazioneGruppoApplicata,
  reazioneGruppoNonLettaVisitata,
  reazioneGruppoSincronizzataApplicata,
  reazioneNonLettaVisitata,
  reazioneSalvataApplicata,
  reazioneSalvataSincronizzataApplicata,
  reazioneSincronizzataApplicata,
  relayConnesso,
  sessioneSicuraAzzerata,
  sessioneSicuraStabilita,
  statoCrittograficoAggiornato,
);

export const registerPersistenzaListeners = (
  startListening: StartListening,
  sessioniSicure?: Pick<GestoreSessioniSicure, 'esportaStati'>,
  sessioniGruppo?: Pick<GestoreSessioniGruppo, 'esportaStati'>,
  ports?: Partial<ApplicationPorts>,
): (() => Promise<boolean>) => {
  const resolvedPorts = resolveApplicationPorts(ports);
  const activeSecureSessions = sessioniSicure ?? resolvedPorts.secureSessions;
  const activeGroupSessions = sessioniGruppo ?? resolvedPorts.groupSessions;
  ensureLifecycleListeners();
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  let microtaskScheduled = false;
  let latestSave: Promise<boolean> | undefined;
  let latestSaveFailed = false;
  let latestContext:
    | {
        getState: () => RootState;
        dispatch: (action: ReturnType<typeof erroreMostrato>) => unknown;
      }
    | undefined;

  const clearScheduledSave = (): void => {
    if (pendingTimer !== undefined) {
      clearTimeout(pendingTimer);
      pendingTimer = undefined;
    }
    microtaskScheduled = false;
  };

  const commitSave = (
    getState: () => RootState,
    dispatch: (action: ReturnType<typeof erroreMostrato>) => unknown,
  ): Promise<boolean> | undefined => {
    const state = getState();
    if (state.identitaLocale.stato !== 'pronta') return;
    const identity = resolvedPorts.getIdentity();
    if (!identity) return;
    if (state.identitaLocale.appLockAttivo && !getActiveLockKey()) return;
    const persisted = buildPersistedState(
      state,
      activeSecureSessions,
      activeGroupSessions,
    );
    latestSaveFailed = false;
    const save = resolvedPorts.persistence
      .enqueueStateSave(identity, persisted)
      .then(() => true)
      .catch(reason => {
        if (save === latestSave) latestSaveFailed = true;
        const message =
          reason instanceof DOMException && reason.name === 'QuotaExceededError'
            ? 'Spazio sul dispositivo esaurito. I nuovi dati non sono stati salvati.'
            : 'Salvataggio non riuscito. I nuovi dati non sono stati salvati.';
        dispatch(erroreMostrato(message));
        return false;
      });
    latestSave = save;
    return save;
  };

  const flushNow = (retryFailed = false): Promise<boolean> | undefined => {
    if (
      pendingTimer === undefined &&
      !microtaskScheduled &&
      !(retryFailed && latestSaveFailed)
    )
      return latestSave;
    clearScheduledSave();
    if (latestContext) {
      return commitSave(latestContext.getState, latestContext.dispatch);
    }
    return latestSave;
  };

  activeFlushPending = flushNow;

  startListening({
    actionCreator: fotoProfiloRicevuta,
    effect: async ({ payload }, { getOriginalState, getState, dispatch }) => {
      const { ownerId, foto } = payload;
      const state = getState();
      if (state.fotoProfilo === getOriginalState().fotoProfilo) return;
      clearScheduledSave();
      const saved = await commitSave(getState, dispatch);
      if (getState().fotoProfilo.inAttesa[ownerId]?.id !== foto.id) return;
      dispatch(
        saved ? fotoProfiloSalvata(payload) : fotoProfiloNonSalvata(ownerId),
      );
    },
  });

  startListening({
    actionCreator: cronologieLocaliEliminate,
    effect: async ({ payload }, { getOriginalState, getState, dispatch }) => {
      const identity = resolvedPorts.getIdentity();
      if (!identity || getState().identitaLocale.stato !== 'pronta') return;
      clearScheduledSave();
      const copies = allegatiCronologie(getOriginalState(), payload);
      if (!(await commitSave(getState, dispatch)) || copies.length === 0)
        return;
      try {
        const { removeLocalCopies } =
          await import('../../infrastructure/persistence/localStorageUsage');
        if (
          resolvedPorts.getIdentity()?.tacitusId !== identity.tacitusId ||
          getState().identitaLocale.stato !== 'pronta'
        )
          return;
        const unused = allegatiSenzaRiferimenti(getState(), copies);
        if (unused.length > 0) await removeLocalCopies(identity, unused);
      } catch {
        dispatch(
          erroreMostrato(
            'Cronologie eliminate. Alcuni allegati sono rimasti sul dispositivo.',
          ),
        );
      }
    },
  });

  startListening({
    matcher: isAnyOf(identitaLocaleAssente, identitaLocaleBloccata),
    effect: () => {
      clearScheduledSave();
    },
  });

  startListening({
    matcher: isAnyOf(
      consensoFotoCambiato,
      preferenzeAlbumCaricate,
      fotoProfiloAccodata,
      supportoFotoProfiloRicevuto,
      ricezioneFotoCambiata,
      archivioChatImpostato,
      chatArchiviataAlternata,
      anteprimaImpostata,
      ricercaGifOnlineImpostata,
      muteContattiAggiornato,
      ultraPrivacyImpostata,
      chatArchiviateCaricate,
      chatArchiviateSincronizzateApplicate,
      chatRimossaDaArchivio,
      rimuoviArchivioSuMessaggioImpostato,
      chatFissataAlternata,
      chatFissateCaricate,
      chatFissateRiordinate,
      chatFissateSincronizzateApplicate,
      bozzaAggiornata,
      bozzaGruppoAggiornata,
      bozzaSalvatiAggiornata,
      contattoAssociato,
      contattoBloccato,
      contattoNicknameAggiornato,
      contattoNicknameLocaleImpostato,
      contattoNicknameLocaleSincronizzato,
      contattoRimosso,
      contattoSbloccato,
      contattiSincronizzatiUniti,
      conversazioneSelezionata,
      conversazioniCaricate,
      deltaSyncRemotoApplicato,
      letturaConversazioneSincronizzata,
      letturaGruppoSincronizzata,
      messaggiConversazioneUniti,
      operazioneSyncLocaleAccodata,
      outboxAccodata,
      outboxContattoPulita,
      outboxGruppoPulita,
      outboxRimossa,
      outboxSvuotata,
      relazioneSincronizzataApplicata,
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
      membroGruppoNicknameAggiornato,
      membroGruppoOnlineRicevuto,
      membroGruppoRimosso,
      membroGruppoRimossoLocalmente,
      membroGruppoUscitoRicevuto,
      muteGruppoAggiornato,
      muteGruppoSincronizzatoApplicato,
      nicknameLocaleAggiornato,
      nicknameProprioInGruppiAggiornato,
      messaggioGruppoInviato,
      messaggioAggiornato,
      messaggioGruppoNonInviato,
      messaggioGruppoRicevuto,
      messaggioInviato,
      messaggioNonInviato,
      messaggioRicevuto,
      vocaleAscoltato,
      messaggiSalvatiCaricati,
      messaggiSalvatiFissatiUniti,
      messaggiSalvatiUniti,
      messaggioFissatoApplicato,
      messaggioFissatoSincronizzatoApplicato,
      messaggioGruppoFissatoApplicato,
      messaggioGruppoFissatoSincronizzatoApplicato,
      messaggioSalvatoAggiunto,
      messaggioSalvatoFissatoApplicato,
      messaggioSalvatoFissatoSincronizzatoApplicato,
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
      ruoliGruppoApplicati,
      statoGruppoApplicato,
    ),
    effect: (action, { dispatch, getState }) => {
      const readState = () => getState() as RootState;
      latestContext = { getState: readState, dispatch };
      if (readState().identitaLocale.stato !== 'pronta') return;

      if (isDraftAction(action)) {
        // Don't delay a scheduled microtask message/sync save behind a 500ms draft debounce.
        if (microtaskScheduled) {
          return;
        }
        clearScheduledSave();
        pendingTimer = setTimeout(() => {
          clearScheduledSave();
          commitSave(readState, dispatch);
        }, DRAFT_SAVE_DELAY_MS);
        return;
      }

      if (isFrequentSaveAction(action)) {
        if (pendingTimer !== undefined) {
          clearTimeout(pendingTimer);
          pendingTimer = undefined;
        }
        if (!microtaskScheduled) {
          microtaskScheduled = true;
          queueMicrotask(() => {
            if (!microtaskScheduled) return;
            microtaskScheduled = false;
            commitSave(readState, dispatch);
          });
        }
        return;
      }

      clearScheduledSave();
      commitSave(readState, dispatch);
    },
  });

  // A transfer can discard its recovery data only once the conversation
  // referencing the newly stored asset is durable in this store.
  return () => flushNow() ?? Promise.resolve(false);
};

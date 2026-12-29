import { useEffect } from 'react';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  codaDrenata,
  contattoAssociato,
  contattoRimosso,
  contattoSbloccato,
  erroreGruppoRelayRicevuto,
  erroreMessaggioGruppoRelayRicevuto,
  erroreMessaggioRelayRicevuto,
  gruppoScioltoDaVerificare,
  handshakeRicevuto,
  intentoDiContattoCreato,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoAnnullatoRicevuto,
  invitoGruppoDaVerificare,
  invitoGruppoRifiutatoRicevuto,
  membroGruppoOfflineRicevuto,
  membroGruppoOnlineRicevuto,
  membroGruppoRimossoDaVerificare,
  membroGruppoUscitoRicevuto,
  messaggioCifratoRicevuto,
  messaggioConfermatoRelay,
  messaggioGruppoCifratoRicevuto,
  messaggioGruppoConfermatoRelay,
  notificaRichiestaContattoRichiesta,
  pairwiseGruppoRicevuto,
  presenzaContattoCambiata,
  relazioneDisattivata,
  relayConnesso,
  relayDisconnesso,
  relayInConnessione,
  revocheGruppoSincronizzateRicevute,
  richiestaContattoRicevuta,
  richiestaContattoRimossa,
  statoCrittograficoAggiornato,
  ruoliGruppoRicevuti,
  statoGruppoRicevuto,
  syncDispositivoRicevuto,
} from '../store/eventi';
import {
  dispositivoCollegatoAggiunto,
  dispositivoRevocatoRegistrato,
  passkeyAggiornata,
  presenzaDispositivoAggiornata,
  statoDispositiviAggiornato,
} from '../store/dispositiviSlice';
import { applyLocalNicknameUpdate } from '../identity/applyLocalNicknameUpdate';
import {
  erroreChiamataImpostato,
  iceServersImpostati,
} from '../store/chiamateSlice';
import { erroreMostrato } from '../store/feedbackSlice';
import { membroGruppoNicknameAggiornato } from '../store/gruppiSlice';
import { identitaLocaleSostituitaDaAltraScheda } from '../store/identitaLocaleSlice';
import {
  pushSincronizzazioneCompletata,
  pushSincronizzazioneFallita,
} from '../store/notificheSlice';
import { contattoNicknameAggiornato } from '../store/relazioniSlice';
import { useDispatch, useSelector, useStore } from '../store/hooks';
import { listenerMiddleware } from '../store/listenerMiddleware';
import { createCallCoordinator } from '../../infrastructure/calls/callCoordinator';
import { createReduxCallStateSink } from '../calls/reduxCallStateSink';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { startTabSessionGuard } from '../../infrastructure/layout/tabSessionGuard';
import {
  azzeraMediaToken,
  impostaMediaToken,
} from '../../infrastructure/media/mediaSessionToken';
import { createRelayConnection } from '../../infrastructure/relay/relayConnection';
import { RELAY_ERROR_LABELS } from '../../infrastructure/relay/relayFrame';
import {
  leggiRelay,
  registraRelay,
  rimuoviRelay,
} from '../../infrastructure/relay/relayAttivo';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';
import {
  createDefaultCallCryptoPort,
  registerCallManager,
  unregisterCallManager,
} from './useChiamate';

export const useRelayConnection = (): void => {
  const dispatch = useDispatch();
  const store = useStore();
  const activeTacitusId = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );

  useEffect(() => {
    if (!activeTacitusId) return;
    let queueDrained = false;
    let superseded = false;
    let disposed = false;
    let isInternalCallCryptoDispatch = false;
    let disconnectedGroupCallId: GroupId | undefined;
    let relay: ReturnType<typeof createRelayConnection> | undefined;
    const readCurrentIdentity = () => {
      try {
        return leggiIdentitaLocale();
      } catch {
        return undefined;
      }
    };
    const dispatchInternalCallCryptoMutated = () => {
      isInternalCallCryptoDispatch = true;
      try {
        store.dispatch(statoCrittograficoAggiornato());
      } finally {
        isInternalCallCryptoDispatch = false;
      }
    };
    const callCoordinator = createCallCoordinator({
      stateSink: createReduxCallStateSink(store.dispatch, store.getState),
      getIdentity: readCurrentIdentity,
      getRelay: leggiRelay,
      crypto: createDefaultCallCryptoPort({
        onCryptoStateMutated: dispatchInternalCallCryptoMutated,
      }),
      onRequestPairwiseRepair: (groupId, peerId, deviceId) => {
        const identity = readCurrentIdentity();
        if (!identity) return;
        try {
          if (
            sessioniGruppoAttive.riparaPairwise(
              identity,
              groupId,
              peerId,
              deviceId,
              true,
            )
          ) {
            dispatchInternalCallCryptoMutated();
          }
        } catch {
          // Ignore repair failures when group or relay state is unavailable.
        }
      },
    });
    registerCallManager(callCoordinator);
    const unsubscribeCryptoListener = listenerMiddleware.startListening({
      actionCreator: statoCrittograficoAggiornato,
      effect: () => {
        if (!disposed && !isInternalCallCryptoDispatch) {
          callCoordinator.notificaSessioneCrittograficaPronta();
        }
      },
    });
    let previousProntiPerGruppo = store.getState().gruppi.prontiPerGruppo;
    const unsubscribeStore = store.subscribe(() => {
      if (disposed) return;
      const state = store.getState();
      const nextPronti = state.gruppi.prontiPerGruppo;
      if (nextPronti !== previousProntiPerGruppo) {
        previousProntiPerGruppo = nextPronti;
        const activeCall = state.chiamate.chiamataAttiva;
        if (activeCall?.scopeKind === 'gruppo') {
          callCoordinator.notificaSessioneCrittograficaPronta();
        }
      }
    });
    const teardownCallRuntime = () => {
      disposed = true;
      disconnectedGroupCallId = undefined;
      unsubscribeStore();
      unsubscribeCryptoListener();
      azzeraMediaToken();
      callCoordinator.terminaChiamata('hangup');
      callCoordinator.dispose();
      unregisterCallManager(callCoordinator);
    };
    const handleSuperseded = () => {
      if (superseded) return;
      superseded = true;
      teardownCallRuntime();
      relay?.close();
      sessioniSicureAttive.eliminaTutte();
      sessioniGruppoAttive.eliminaTutti();
      dispatch(identitaLocaleSostituitaDaAltraScheda());
    };
    const stopTabGuard = startTabSessionGuard({
      tacitusId: activeTacitusId,
      onSuperseded: handleSuperseded,
    });
    relay = createRelayConnection({
      leggiBlocchi: () =>
        Object.keys(store.getState().relazioni.blocchi) as TacitusId[],
      onCallError: error => {
        const label =
          RELAY_ERROR_LABELS[error.codice] ??
          'Operazione di chiamata non riuscita.';
        const active = store.getState().chiamate.chiamataAttiva;
        if (error.azione === 'invite' || error.azione === 'accept') {
          if (
            active?.scopeKind === 'contatto' &&
            (!error.callId || active.callId === error.callId)
          ) {
            callCoordinator.gestisciChiamataTerminata({
              fromId: active.scopeId as TacitusId,
              ...(active.peerDeviceId
                ? { fromDeviceId: active.peerDeviceId }
                : {}),
              callId: active.callId,
              reason: 'hangup',
            });
          }
          dispatch(erroreChiamataImpostato(label));
          return;
        }
        if (error.azione === 'group-join') {
          if (
            active?.scopeKind === 'gruppo' &&
            (!error.groupId || active.scopeId === error.groupId)
          ) {
            callCoordinator.terminaChiamata('hangup');
          }
          dispatch(erroreChiamataImpostato(label));
          return;
        }
        const isExpectedRace =
          error.codice === 'contact_unavailable' ||
          error.codice === 'group_unavailable';
        if (!isExpectedRace) {
          dispatch(erroreChiamataImpostato(label));
        }
      },
      onDeviceRevoked: () => {
        teardownCallRuntime();
        sessioniSicureAttive.eliminaTutte();
        sessioniGruppoAttive.eliminaTutti();
        relay?.close();
        dispatch(erroreMostrato('Questo dispositivo è stato rimosso.'));
      },
      onDisconnected: () => {
        queueDrained = false;
        azzeraMediaToken();
        const activeCall = store.getState().chiamate.chiamataAttiva;
        if (activeCall?.scopeKind === 'gruppo') {
          disconnectedGroupCallId = activeCall.scopeId as GroupId;
        }
        const incoming = store.getState().chiamate.chiamataInArrivo;
        if (incoming) {
          callCoordinator.gestisciChiamataTerminata({
            fromId: incoming.fromId,
            ...(incoming.fromDeviceId
              ? { fromDeviceId: incoming.fromDeviceId }
              : {}),
            callId: incoming.callId,
            reason: 'timeout',
          });
        }
        dispatch(relayDisconnesso());
      },
      onError: message => dispatch(erroreMostrato(message)),
      onGroupError: error => dispatch(erroreGruppoRelayRicevuto(error)),
      onGroupMessageConfirmed: richiesta =>
        dispatch(messaggioGruppoConfermatoRelay(richiesta)),
      onGroupMessageRejected: (richiesta, codice) =>
        dispatch(erroreMessaggioGruppoRelayRicevuto({ richiesta, codice })),
      onMessageConfirmed: richiesta =>
        dispatch(messaggioConfermatoRelay(richiesta)),
      onMessageRejected: (richiesta, codice) =>
        dispatch(erroreMessaggioRelayRicevuto({ richiesta, codice })),
      onPushError: message => dispatch(pushSincronizzazioneFallita(message)),
      onSessionReplaced: handleSuperseded,
      onFrame: frame => {
        switch (frame.tipo) {
          case 'coda-drenata':
            queueDrained = true;
            dispatch(codaDrenata());
            break;
          case 'intento-confermato':
          case 'richiesta-contatto-inviata':
            dispatch(intentoDiContattoCreato(frame.tacitusId));
            break;
          case 'richiesta-contatto-ricevuta':
            dispatch(
              richiestaContattoRicevuta({
                tacitusId: frame.tacitusId,
                nickname: frame.nickname,
                creatoIl: frame.creatoIl,
              }),
            );
            if (queueDrained) {
              dispatch(notificaRichiestaContattoRichiesta(frame.tacitusId));
            }
            break;
          case 'richiesta-contatto-rimossa':
            dispatch(richiestaContattoRimossa(frame.tacitusId));
            break;
          case 'contatto-associato':
            dispatch(
              contattoAssociato({
                tacitusId: frame.tacitusId,
                nickname: frame.nickname,
                online: frame.online,
                peerFeatures: frame.peerFeatures,
                devices: frame.devices,
                associatoIl: Date.now(),
              }),
            );
            break;
          case 'relazione-cambiata':
            if (!frame.attiva) dispatch(relazioneDisattivata(frame.tacitusId));
            break;
          case 'contatto-rimosso':
            dispatch(contattoRimosso(frame.tacitusId));
            break;
          case 'contatto-sbloccato':
            if (store.getState().relazioni.blocchi[frame.tacitusId]) {
              dispatch(contattoSbloccato(frame.tacitusId));
            }
            break;
          case 'presenza-cambiata':
            dispatch(
              presenzaContattoCambiata({
                ...frame,
                offlineCapable:
                  store.getState().relazioni.relazioni[frame.tacitusId]
                    ?.offlineCapable === true,
              }),
            );
            if (!frame.online) {
              callCoordinator.gestisciContattoOffline(frame.tacitusId);
            }
            break;
          case 'handshake-ricevuto':
            dispatch(handshakeRicevuto(frame));
            break;
          case 'messaggio-ricevuto':
            dispatch(messaggioCifratoRicevuto(frame));
            break;
          case 'ruoli-gruppo-aggiornati':
            dispatch(
              ruoliGruppoRicevuti({
                groupId: frame.groupId,
                cambi: frame.cambi,
              }),
            );
            break;
          case 'gruppo-stato':
            dispatch(
              statoGruppoRicevuto({
                revisioneRuoli: frame.revisioneRuoli,
                groupId: frame.groupId,
                nome: frame.nome,
                creatoreId: frame.creatoreId,
                membri: frame.membri,
                membriAutoritativi: frame.membriAutoritativi,
                revoche: frame.revoche,
                ...(frame.totalRevocations !== undefined
                  ? { totalRevocations: frame.totalRevocations }
                  : {}),
              }),
            );
            if (disconnectedGroupCallId === frame.groupId) {
              disconnectedGroupCallId = undefined;
              callCoordinator.gestisciRiconnessioneGruppo(frame.groupId);
            }
            queueMicrotask(() => {
              if (!disposed) {
                callCoordinator.notificaSessioneCrittograficaPronta();
              }
            });
            break;
          case 'revoche-gruppo-sincronizzate':
            dispatch(
              revocheGruppoSincronizzateRicevute({
                groupId: frame.groupId,
                offset: frame.offset,
                totale: frame.totale,
                haAltre: frame.haAltre,
                revoche: frame.revoche,
              }),
            );
            break;
          case 'membro-gruppo-online':
            dispatch(
              membroGruppoOnlineRicevuto({
                groupId: frame.groupId,
                membro: frame.membro,
                ...(frame.deviceId !== undefined
                  ? { deviceId: frame.deviceId }
                  : {}),
                ...(frame.deviceIds !== undefined
                  ? { deviceIds: frame.deviceIds }
                  : {}),
              }),
            );
            break;
          case 'membro-gruppo-offline':
            dispatch(
              membroGruppoOfflineRicevuto({
                groupId: frame.groupId,
                tacitusId: frame.tacitusId,
                ...(frame.deviceId !== undefined
                  ? { deviceId: frame.deviceId }
                  : {}),
                ...(frame.online !== undefined ? { online: frame.online } : {}),
                ...(frame.deviceIds !== undefined
                  ? { deviceIds: frame.deviceIds }
                  : {}),
              }),
            );
            break;
          case 'membro-gruppo-uscito':
            dispatch(
              membroGruppoUscitoRicevuto({
                groupId: frame.groupId,
                tacitusId: frame.tacitusId,
              }),
            );
            break;
          case 'membro-gruppo-rimosso':
            dispatch(
              membroGruppoRimossoDaVerificare({
                firmatarioId: frame.firmatarioId,
                groupId: frame.groupId,
                targetId: frame.targetId,
                epoca: frame.epoca,
                firma: frame.firma,
              }),
            );
            break;
          case 'gruppo-sciolto':
            dispatch(
              gruppoScioltoDaVerificare({
                groupId: frame.groupId,
                firma: frame.firma,
              }),
            );
            break;
          case 'invito-gruppo-ricevuto':
            dispatch(
              invitoGruppoDaVerificare({
                ...(frame.fondatoreId
                  ? { fondatoreId: frame.fondatoreId }
                  : {}),
                groupId: frame.groupId,
                nome: frame.nome,
                creatoreId: frame.creatoreId,
                creatoreNickname: frame.creatoreNickname,
                ...(frame.creatoreIdentityNickname !== undefined
                  ? {
                      creatoreIdentityNickname: frame.creatoreIdentityNickname,
                    }
                  : {}),
                creatorePublicKey: frame.creatorePublicKey,
                epoca: frame.epoca,
                firma: frame.firma,
              }),
            );
            break;
          case 'invito-gruppo-annullato':
            dispatch(
              invitoGruppoAnnullatoRicevuto({
                groupId: frame.groupId,
                targetId: frame.targetId,
                richiesta: frame.richiesta,
              }),
            );
            break;
          case 'invito-gruppo-accettato':
            dispatch(
              invitoGruppoAccettatoRicevuto({
                groupId: frame.groupId,
                targetId: frame.targetId,
                epoca: frame.epoca,
              }),
            );
            break;
          case 'invito-gruppo-rifiutato':
            dispatch(
              invitoGruppoRifiutatoRicevuto({
                groupId: frame.groupId,
                targetId: frame.targetId,
                richiesta: frame.richiesta,
              }),
            );
            break;
          case 'pairwise-gruppo-ricevuto':
            dispatch(
              pairwiseGruppoRicevuto({
                groupId: frame.groupId,
                fromId: frame.fromId,
                ...(frame.fromDeviceId !== undefined
                  ? { fromDeviceId: frame.fromDeviceId }
                  : {}),
                kind: frame.kind,
                body: frame.body,
              }),
            );
            queueMicrotask(() => {
              if (!disposed) {
                callCoordinator.notificaSessioneCrittograficaPronta();
              }
            });
            break;
          case 'messaggio-gruppo-ricevuto':
            dispatch(
              messaggioGruppoCifratoRicevuto({
                groupId: frame.groupId,
                fromId: frame.fromId,
                ...(frame.fromDeviceId !== undefined
                  ? { fromDeviceId: frame.fromDeviceId }
                  : {}),
                body: frame.body,
              }),
            );
            break;
          case 'push-iscritto':
            dispatch(pushSincronizzazioneCompletata());
            break;
          case 'push-disiscritto':
            break;
          case 'passkey-registrata':
            dispatch(passkeyAggiornata(frame.passkey));
            break;
          case 'dispositivo-autorizzato':
            dispatch(dispositivoCollegatoAggiunto(frame.dispositivo));
            break;
          case 'dispositivo-revocato':
            dispatch(dispositivoRevocatoRegistrato(frame.revoca));
            break;
          case 'dispositivi-stato':
            dispatch(
              statoDispositiviAggiornato({
                dispositivi: frame.dispositivi,
                passkey: frame.passkey,
                revoche: frame.revoche,
              }),
            );
            break;
          case 'presenza-dispositivo':
            dispatch(
              presenzaDispositivoAggiornata({
                deviceId: frame.deviceId,
                label: frame.label,
                online: frame.online,
              }),
            );
            break;
          case 'sync-dispositivo-ricevuto':
            dispatch(
              syncDispositivoRicevuto({
                fromDeviceId: frame.fromDeviceId,
                syncKind: frame.syncKind,
                body: frame.body,
              }),
            );
            break;
          case 'prekey-pairing-pubblicata':
          case 'prekey-pairing-ricevuta':
            break;
          case 'nickname-identita-aggiornato':
            void applyLocalNicknameUpdate({
              dispatch,
              getState: store.getState,
              nickname: frame.nickname,
              aggiornatoIl: frame.aggiornatoIl,
            });
            break;
          case 'nickname-contatto-aggiornato':
            dispatch(
              contattoNicknameAggiornato({
                tacitusId: frame.tacitusId,
                nickname: frame.nickname,
              }),
            );
            break;
          case 'nickname-membro-gruppo-aggiornato':
            dispatch(
              membroGruppoNicknameAggiornato({
                groupId: frame.groupId,
                tacitusId: frame.tacitusId,
                nickname: frame.nickname,
              }),
            );
            break;
          case 'chiamata-inviata':
            break;
          case 'chiamata-ricevuta':
            callCoordinator.gestisciChiamataRicevuta(frame);
            break;
          case 'chiamata-accettata':
            void callCoordinator.gestisciChiamataAccettata(frame);
            break;
          case 'chiamata-ice':
            void callCoordinator.gestisciIceRicevuto(frame);
            break;
          case 'chiamata-terminata':
            callCoordinator.gestisciChiamataTerminata(frame);
            break;
          case 'chiamata-stato-media':
            void callCoordinator.gestisciStatoMediaRicevuto(frame);
            break;
          case 'stato-chiamata-gruppo':
            void callCoordinator.gestisciStatoChiamataGruppo(frame);
            break;
          case 'partecipante-chiamata-gruppo-entrato':
            void callCoordinator.gestisciPartecipanteGruppoEntrato(frame);
            break;
          case 'partecipante-chiamata-gruppo-uscito':
            void callCoordinator.gestisciPartecipanteGruppoUscito(frame);
            break;
          case 'segnale-chiamata-gruppo':
            void callCoordinator.gestisciSegnaleChiamataGruppo(frame);
            break;
          case 'autenticazione-richiesta':
          case 'autenticazione-completata':
          case 'errore':
            throw new Error('Frame Relay instradato al livello errato.');
        }
      },
      onStateChanged: (state, meta) => {
        queueDrained = false;
        if (state === 'online') {
          impostaMediaToken(meta?.mediaToken);
          if (meta?.iceServers !== undefined) {
            dispatch(iceServersImpostati(meta.iceServers));
          }
          if (meta?.nickname || meta?.identityNickname) {
            void applyLocalNicknameUpdate({
              dispatch,
              getState: store.getState,
              nickname: meta.nickname,
              aggiornatoIl: meta.nicknameUpdatedAt,
              identityNickname: meta.identityNickname,
            });
          }
        }
        dispatch(
          state === 'online'
            ? relayConnesso({
                vapidPublicKey: meta?.vapidPublicKey ?? null,
                ...(meta?.blockedIds !== undefined
                  ? { blockedIds: meta.blockedIds }
                  : {}),
              })
            : relayInConnessione(),
        );
      },
    });
    registraRelay(relay);
    relay.connect(leggiIdentitaLocale());
    return () => {
      stopTabGuard();
      teardownCallRuntime();
      rimuoviRelay(relay);
      relay.close();
    };
  }, [activeTacitusId, dispatch, store]);
};

import { useEffect } from 'react';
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
  richiestaContattoRicevuta,
  richiestaContattoRimossa,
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
import { erroreMostrato } from '../store/feedbackSlice';
import {
  membroGruppoNicknameAggiornato,
  nicknameProprioInGruppiAggiornato,
} from '../store/gruppiSlice';
import {
  identitaLocaleSostituitaDaAltraScheda,
  nicknameLocaleAggiornato,
} from '../store/identitaLocaleSlice';
import {
  pushSincronizzazioneCompletata,
  pushSincronizzazioneFallita,
} from '../store/notificheSlice';
import { contattoNicknameAggiornato } from '../store/relazioniSlice';
import { useDispatch, useSelector, useStore } from '../store/hooks';
import {
  leggiIdentitaLocale,
  memorizzaIdentitaLocale,
} from '../../infrastructure/identity/identitaLocaleCorrente';
import { updateStoredIdentityNickname } from '../../infrastructure/identity/identityProvider';
import { startTabSessionGuard } from '../../infrastructure/layout/tabSessionGuard';
import { saveIdentity } from '../../infrastructure/persistence/localPersistence';
import { createRelayConnection } from '../../infrastructure/relay/relayConnection';
import {
  registraRelay,
  rimuoviRelay,
} from '../../infrastructure/relay/relayAttivo';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';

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
    let relay: ReturnType<typeof createRelayConnection> | undefined;
    const handleSuperseded = () => {
      if (superseded) return;
      superseded = true;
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
      onDeviceRevoked: () => {
        sessioniSicureAttive.eliminaTutte();
        sessioniGruppoAttive.eliminaTutti();
        relay?.close();
        dispatch(erroreMostrato('Questo dispositivo è stato rimosso.'));
      },
      onDisconnected: () => {
        queueDrained = false;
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
            break;
          case 'handshake-ricevuto':
            dispatch(handshakeRicevuto(frame));
            break;
          case 'messaggio-ricevuto':
            dispatch(messaggioCifratoRicevuto(frame));
            break;
          case 'gruppo-stato':
            dispatch(
              statoGruppoRicevuto({
                groupId: frame.groupId,
                nome: frame.nome,
                creatoreId: frame.creatoreId,
                membri: frame.membri,
                membriAutoritativi: frame.membriAutoritativi,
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
          case 'nickname-identita-aggiornato': {
            const current = store.getState().identitaLocale;
            const shouldApply =
              current.stato === 'pronta' &&
              (current.nicknameUpdatedAt === undefined ||
                frame.aggiornatoIl > current.nicknameUpdatedAt);
            if (current.stato === 'pronta') {
              dispatch(
                nicknameLocaleAggiornato({
                  nickname: frame.nickname,
                  aggiornatoIl: frame.aggiornatoIl,
                }),
              );
              if (shouldApply) {
                dispatch(
                  nicknameProprioInGruppiAggiornato({
                    tacitusId: current.identita.tacitusId,
                    nickname: frame.nickname,
                  }),
                );
              }
            }
            if (shouldApply || current.stato !== 'pronta') {
              try {
                const local = leggiIdentitaLocale();
                if (local.nickname !== frame.nickname) {
                  memorizzaIdentitaLocale({
                    ...local,
                    ...(local.identityNickname
                      ? {}
                      : { identityNickname: local.nickname }),
                    nickname: frame.nickname,
                  });
                }
              } catch {
                // Ignore if local identity is absent.
              }
              void updateStoredIdentityNickname(frame.nickname).catch(
                () => undefined,
              );
            }
            break;
          }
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
          case 'autenticazione-richiesta':
          case 'autenticazione-completata':
          case 'errore':
            throw new Error('Frame Relay instradato al livello errato.');
        }
      },
      onStateChanged: (state, meta) => {
        queueDrained = false;
        if (state === 'online' && (meta?.nickname || meta?.identityNickname)) {
          const current = store.getState().identitaLocale;
          const currentUpdatedAt =
            current.stato === 'pronta' ? (current.nicknameUpdatedAt ?? 0) : 0;
          const hasAuthoritativeTs = meta.nicknameUpdatedAt !== undefined;
          const isNewerNickname =
            meta.nickname !== undefined &&
            (hasAuthoritativeTs
              ? meta.nicknameUpdatedAt! > currentUpdatedAt
              : current.stato === 'pronta' &&
                current.identita.nickname !== meta.nickname);
          if (current.stato === 'pronta' && meta.nickname && isNewerNickname) {
            dispatch(
              nicknameLocaleAggiornato(
                hasAuthoritativeTs
                  ? {
                      nickname: meta.nickname,
                      aggiornatoIl: meta.nicknameUpdatedAt,
                    }
                  : meta.nickname,
              ),
            );
            if (current.identita.nickname !== meta.nickname) {
              dispatch(
                nicknameProprioInGruppiAggiornato({
                  tacitusId: current.identita.tacitusId,
                  nickname: meta.nickname,
                }),
              );
            }
          }
          try {
            const local = leggiIdentitaLocale();
            const nextNickname =
              isNewerNickname && meta.nickname ? meta.nickname : local.nickname;
            const nextIdentityNickname =
              meta.identityNickname ?? local.identityNickname;
            if (
              local.nickname !== nextNickname ||
              local.identityNickname !== nextIdentityNickname
            ) {
              const updated = {
                ...local,
                nickname: nextNickname,
                ...(nextIdentityNickname
                  ? { identityNickname: nextIdentityNickname }
                  : {}),
              };
              memorizzaIdentitaLocale(updated);
              if (local.identityNickname !== nextIdentityNickname) {
                void saveIdentity(updated).catch(() => undefined);
              } else {
                void updateStoredIdentityNickname(nextNickname).catch(
                  () => undefined,
                );
              }
            }
          } catch {
            // Ignore if identity changed mid-flight.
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
      rimuoviRelay(relay);
      relay.close();
    };
  }, [activeTacitusId, dispatch, store]);
};

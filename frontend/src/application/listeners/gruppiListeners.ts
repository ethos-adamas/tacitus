import { isAnyOf, type UnknownAction } from '@reduxjs/toolkit';
import {
  IdentityDocument,
  verifyGroupDissolve,
  verifyGroupMember,
  verifyGroupRevoke,
} from '../../generated/tacitus_protocol';
import type { GroupId, RevocaGruppo } from '../../domain/gruppi';
import { MAX_MESSAGE_LENGTH } from '../../domain/messaggi';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import { fromBase64Url } from '../../infrastructure/encoding/base64Url';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import {
  ChiaveRicezioneGruppoAssenteError,
  type GestoreSessioniGruppo,
} from '../../infrastructure/secure-session/sessioniGruppo';
import {
  contattoBloccato,
  contattoSbloccato,
  erroreGruppoRelayRicevuto,
  erroreMessaggioGruppoRelayRicevuto,
  gruppoSciolto,
  gruppoScioltoDaVerificare,
  invioMessaggioGruppoRichiesto,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoDaVerificare,
  invitoGruppoRicevuto,
  membroGruppoOnlineRicevuto,
  membroGruppoRimosso,
  membroGruppoRimossoDaVerificare,
  membroGruppoUscitoRicevuto,
  messaggioGruppoCifratoRicevuto,
  messaggioGruppoConfermatoRelay,
  messaggioGruppoInviato,
  messaggioGruppoNonInviato,
  messaggioGruppoRicevuto,
  notificaGruppoRichiesta,
  pairwiseGruppoRicevuto,
  relayConnesso,
  relayDisconnesso,
  statoCrittograficoAggiornato,
  statoGruppoApplicato,
  statoGruppoRicevuto,
} from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import {
  gruppoEliminatoLocalmente,
  gruppoStatoCambiato,
  membroGruppoRimossoLocalmente,
  prontezzaGruppoCambiata,
} from '../store/gruppiSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { RootState } from '../store/store';

const ownIdFromState = (state: RootState): TacitusId =>
  state.identitaLocale?.stato === 'pronta'
    ? state.identitaLocale.identita.tacitusId
    : leggiIdentitaLocale().tacitusId;

const isMembershipChangeEvent = isAnyOf(
  membroGruppoOnlineRicevuto,
  membroGruppoUscitoRicevuto,
  invitoGruppoAccettatoRicevuto,
);

const withCreatorDocument = <T>(
  creatorId: TacitusId,
  nickname: string,
  publicKeyB64: string,
  verify: (doc: IdentityDocument) => T,
): T | undefined => {
  let doc: IdentityDocument | undefined;
  try {
    doc = new IdentityDocument(nickname, fromBase64Url(publicKeyB64));
    if (parseTacitusId(doc.id) !== creatorId) return undefined;
    return verify(doc);
  } catch {
    return undefined;
  } finally {
    doc?.free();
  }
};

export const registerGruppiListeners = (
  startListening: StartListening,
  sessioniGruppo: GestoreSessioniGruppo,
  relayAttivo: () => RelayCommands = leggiRelay,
): void => {
  const pendingReconnectSync = new Set<GroupId>();
  const pendingGroupSent = new Map<
    string,
    { groupId: GroupId; messageId: string; testo: string }
  >();
  const pairwiseQueues = new Map<string, Promise<void>>();

  const enqueuePeerTask = (
    groupId: GroupId,
    peerId: TacitusId,
    task: () => Promise<void>,
  ) => {
    const key = `${groupId}:${peerId}`;
    const next = (pairwiseQueues.get(key) ?? Promise.resolve()).then(task);
    const cleaned = next
      .catch(() => undefined)
      .finally(() => {
        if (pairwiseQueues.get(key) === cleaned) {
          pairwiseQueues.delete(key);
        }
      });
    pairwiseQueues.set(key, cleaned);
    return next;
  };

  const syncProntezza = (
    groupId: GroupId,
    state: RootState,
    pronto: boolean,
    dispatch: (action: UnknownAction) => unknown,
  ) => {
    if (Boolean(state.gruppi.prontiPerGruppo[groupId]) !== pronto) {
      dispatch(prontezzaGruppoCambiata({ groupId, pronto }));
    }
  };

  const syncGroupSessions = (
    groupId: GroupId,
    state: RootState,
    dispatch: (action: UnknownAction) => unknown,
  ) => {
    const gruppo = state.gruppi.perGruppo[groupId];
    if (!gruppo || gruppo.stato !== 'attivo') {
      sessioniGruppo.eliminaGruppo(groupId);
      syncProntezza(groupId, state, false, dispatch);
      return;
    }
    const identita = leggiIdentitaLocale();
    const blocchi = state.relazioni?.blocchi ?? {};
    const eligiblePeers = (Object.keys(gruppo.membri) as TacitusId[]).filter(
      peerId => {
        if (peerId === identita.tacitusId) return false;
        if (blocchi[peerId]) return false;
        const member = gruppo.membri[peerId];
        const revoked = gruppo.revoche[peerId];
        if (member && revoked && revoked.epoca >= member.epoca) return false;
        return true;
      },
    );
    const pronto = sessioniGruppo.sincronizzaMembri(
      identita,
      groupId,
      eligiblePeers,
    );
    syncProntezza(groupId, state, pronto, dispatch);
  };

  startListening({
    actionCreator: relayConnesso,
    effect: (_action, { getState }) => {
      pendingReconnectSync.clear();
      const state = getState() as RootState;
      const activeGroups = Object.values(state.gruppi.perGruppo).filter(
        gruppo => gruppo.stato === 'attivo',
      );
      for (const gruppo of activeGroups) {
        pendingReconnectSync.add(gruppo.groupId);
        try {
          relayAttivo().uniscitiAlGruppo({
            groupId: gruppo.groupId,
            groupName: gruppo.nome,
            creatorId: gruppo.creatoreId,
            creatorNickname: gruppo.certificatoMembro.creatoreNickname,
            creatorPublicKey: gruppo.certificatoMembro.creatorePublicKey,
            memberEpoch: gruppo.certificatoMembro.epoca,
            memberSignature: gruppo.certificatoMembro.firma,
            revocations: Object.values(gruppo.revoche).map(rev => ({
              targetId: rev.targetId,
              epoch: rev.epoca,
              revocationSignature: rev.firma,
            })),
          });
        } catch {
          return;
        }
      }
    },
  });

  startListening({
    actionCreator: relayDisconnesso,
    effect: () => {
      pendingReconnectSync.clear();
      pendingGroupSent.clear();
    },
  });

  startListening({
    actionCreator: invitoGruppoDaVerificare,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const ownId = ownIdFromState(state);
      if (payload.creatoreId === ownId) return;
      if (state.relazioni?.blocchi?.[payload.creatoreId]) return;
      const existing = state.gruppi.perGruppo[payload.groupId];
      if (existing?.stato === 'eliminato') return;
      if (existing && existing.certificatoMembro.epoca >= payload.epoca) {
        return;
      }
      const ownRevoked = existing?.revoche[ownId];
      if (ownRevoked && ownRevoked.epoca >= payload.epoca) return;

      const valid = withCreatorDocument(
        payload.creatoreId,
        payload.creatoreNickname,
        payload.creatorePublicKey,
        creatorDoc => {
          verifyGroupMember(
            payload.groupId,
            creatorDoc,
            ownId,
            BigInt(payload.epoca),
            payload.nome,
            fromBase64Url(payload.firma),
          );
          return true;
        },
      );
      if (valid) {
        dispatch(invitoGruppoRicevuto(payload));
      }
    },
  });

  startListening({
    actionCreator: statoGruppoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const pendingInvite = state.gruppi.invitiInAccettazione[payload.groupId];
      const existing = state.gruppi.perGruppo[payload.groupId];
      if (existing?.stato === 'eliminato') return;
      if (!pendingInvite && existing?.stato !== 'attivo') return;
      if (
        pendingInvite &&
        existing &&
        pendingInvite.epoca <= existing.certificatoMembro.epoca
      ) {
        return;
      }

      const expectedCreatorId = pendingInvite
        ? pendingInvite.creatoreId
        : existing!.creatoreId;
      const expectedNome = pendingInvite ? pendingInvite.nome : existing!.nome;
      if (
        payload.creatoreId !== expectedCreatorId ||
        payload.nome !== expectedNome
      ) {
        return;
      }

      const cert = pendingInvite
        ? {
            creatoreNickname: pendingInvite.creatoreNickname,
            creatorePublicKey: pendingInvite.creatorePublicKey,
            epoca: pendingInvite.epoca,
          }
        : existing!.certificatoMembro;

      const verifiedRevocations = withCreatorDocument(
        expectedCreatorId,
        cert.creatoreNickname,
        cert.creatorePublicKey,
        creatorDoc => {
          const valid: RevocaGruppo[] = [];
          for (const rev of payload.revoche) {
            try {
              verifyGroupRevoke(
                payload.groupId,
                creatorDoc,
                rev.targetId,
                BigInt(rev.epoca),
                fromBase64Url(rev.firma),
              );
              valid.push(rev);
            } catch {
              continue;
            }
          }
          return valid;
        },
      );
      if (verifiedRevocations === undefined) return;

      const ownId = ownIdFromState(state);
      const ownRevoked =
        verifiedRevocations.find(r => r.targetId === ownId) ??
        existing?.revoche[ownId];
      if (ownRevoked && ownRevoked.epoca >= cert.epoca) {
        pendingReconnectSync.delete(payload.groupId);
        sessioniGruppo.eliminaGruppo(payload.groupId);
        if (existing) {
          dispatch(
            gruppoStatoCambiato({
              groupId: payload.groupId,
              stato: 'rimosso',
            }),
          );
        }
        return;
      }

      dispatch(
        statoGruppoApplicato({
          ...payload,
          revoche: verifiedRevocations,
        }),
      );

      const nextState = getState() as RootState;
      const gruppo = nextState.gruppi.perGruppo[payload.groupId];
      if (!gruppo || gruppo.stato !== 'attivo') return;

      if (
        pendingReconnectSync.delete(payload.groupId) &&
        gruppo.creatoreId === ownId
      ) {
        const blocchi = nextState.relazioni?.blocchi ?? {};
        for (const invito of Object.values(gruppo.invitatiInAttesa)) {
          if (blocchi[invito.tacitusId]) continue;
          try {
            relayAttivo().inviaInvitoGruppo({
              groupId: gruppo.groupId,
              groupName: gruppo.nome,
              targetId: invito.tacitusId,
              creatorNickname: gruppo.certificatoMembro.creatoreNickname,
              creatorPublicKey: gruppo.certificatoMembro.creatorePublicKey,
              memberEpoch: invito.epoca,
              memberSignature: invito.firma,
            });
          } catch {
            break;
          }
        }
      }

      syncGroupSessions(payload.groupId, nextState, dispatch);
      Object.entries(
        nextState.gruppi.presenzePerGruppo[payload.groupId] ?? {},
      ).forEach(([rawPeerId, online]) => {
        const peerId = rawPeerId as TacitusId;
        if (online && peerId !== ownId) {
          sessioniGruppo.riparaPairwise(
            leggiIdentitaLocale(),
            payload.groupId,
            peerId,
          );
        }
      });
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    matcher: isMembershipChangeEvent,
    effect: (action, { dispatch, getState }) => {
      if (!isMembershipChangeEvent(action)) return;
      const state = getState() as RootState;
      syncGroupSessions(action.payload.groupId, state, dispatch);
      if (membroGruppoOnlineRicevuto.match(action)) {
        const identita = leggiIdentitaLocale();
        if (action.payload.membro.tacitusId !== identita.tacitusId) {
          sessioniGruppo.riparaPairwise(
            identita,
            action.payload.groupId,
            action.payload.membro.tacitusId,
          );
        }
      }
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    actionCreator: membroGruppoRimossoLocalmente,
    effect: ({ payload }, { dispatch, getState }) => {
      syncGroupSessions(payload.groupId, getState() as RootState, dispatch);
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    actionCreator: membroGruppoRimossoDaVerificare,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const gruppo = state.gruppi.perGruppo[payload.groupId];
      if (!gruppo) return;

      const valid = withCreatorDocument(
        gruppo.creatoreId,
        gruppo.certificatoMembro.creatoreNickname,
        gruppo.certificatoMembro.creatorePublicKey,
        creatorDoc => {
          verifyGroupRevoke(
            payload.groupId,
            creatorDoc,
            payload.targetId,
            BigInt(payload.epoca),
            fromBase64Url(payload.firma),
          );
          return true;
        },
      );
      if (!valid) return;

      const ownId = ownIdFromState(state);
      dispatch(
        membroGruppoRimosso({
          ...payload,
          proprioTacitusId: ownId,
        }),
      );
      syncGroupSessions(payload.groupId, getState() as RootState, dispatch);
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    actionCreator: gruppoScioltoDaVerificare,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const gruppo = state.gruppi.perGruppo[payload.groupId];
      if (!gruppo) return;

      const valid = withCreatorDocument(
        gruppo.creatoreId,
        gruppo.certificatoMembro.creatoreNickname,
        gruppo.certificatoMembro.creatorePublicKey,
        creatorDoc => {
          verifyGroupDissolve(
            payload.groupId,
            creatorDoc,
            fromBase64Url(payload.firma),
          );
          return true;
        },
      );
      if (!valid) return;

      pendingReconnectSync.delete(payload.groupId);
      sessioniGruppo.eliminaGruppo(payload.groupId);
      dispatch(gruppoSciolto(payload.groupId));
    },
  });

  startListening({
    actionCreator: gruppoEliminatoLocalmente,
    effect: ({ payload: groupId }) => {
      pendingReconnectSync.delete(groupId);
      sessioniGruppo.eliminaGruppo(groupId);
    },
  });

  startListening({
    actionCreator: erroreGruppoRelayRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const gruppo = state.gruppi.perGruppo[payload.groupId];
      if (!gruppo || gruppo.stato !== 'attivo') {
        pendingReconnectSync.delete(payload.groupId);
        sessioniGruppo.eliminaGruppo(payload.groupId);
        if (state.gruppi.prontiPerGruppo[payload.groupId]) {
          dispatch(
            prontezzaGruppoCambiata({
              groupId: payload.groupId,
              pronto: false,
            }),
          );
        }
      }
    },
  });

  startListening({
    matcher: isAnyOf(contattoBloccato, contattoSbloccato),
    effect: (_action, { dispatch, getState }) => {
      const state = getState() as RootState;
      let syncedActiveGroup = false;
      Object.values(state.gruppi.perGruppo).forEach(gruppo => {
        if (gruppo.stato === 'attivo') {
          syncGroupSessions(gruppo.groupId, state, dispatch);
          syncedActiveGroup = true;
        }
      });
      if (syncedActiveGroup) {
        dispatch(statoCrittograficoAggiornato());
      }
    },
  });

  startListening({
    actionCreator: pairwiseGruppoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      void enqueuePeerTask(payload.groupId, payload.fromId, async () => {
        const state = getState() as RootState;
        const gruppo = state.gruppi.perGruppo[payload.groupId];
        if (!gruppo || gruppo.stato !== 'attivo') return;
        const ownId = ownIdFromState(state);
        if (
          payload.fromId === ownId ||
          state.relazioni?.blocchi?.[payload.fromId]
        ) {
          return;
        }
        const member = gruppo.membri[payload.fromId];
        const revoked = gruppo.revoche[payload.fromId];
        if (!member || (revoked && revoked.epoca >= member.epoca)) return;

        try {
          const result = await sessioniGruppo.riceviPairwise(
            leggiIdentitaLocale(),
            payload.groupId,
            payload.fromId,
            payload.kind,
            payload.body,
          );
          syncProntezza(
            payload.groupId,
            getState() as RootState,
            result.pronto,
            dispatch,
          );
          dispatch(statoCrittograficoAggiornato());
        } catch {
          syncProntezza(
            payload.groupId,
            getState() as RootState,
            sessioniGruppo.pronto(payload.groupId),
            dispatch,
          );
          dispatch(erroreMostrato('Negoziazione sicura di gruppo fallita.'));
        }
      });
    },
  });

  startListening({
    actionCreator: invioMessaggioGruppoRichiesto,
    effect: ({ payload: groupId }, { dispatch, getState }) => {
      try {
        const state = getState() as RootState;
        if (
          state.connessioneRelay !== undefined &&
          state.connessioneRelay !== 'online'
        ) {
          throw new Error('Connessione non disponibile.');
        }
        const gruppo = state.gruppi.perGruppo[groupId];
        if (!gruppo || gruppo.stato !== 'attivo') {
          throw new Error('Il Gruppo non è attivo.');
        }
        const testo = gruppo.bozza.trim();
        if (!testo) return;
        if (testo.length > MAX_MESSAGE_LENGTH) {
          throw new Error('Il Messaggio supera il limite consentito.');
        }
        if (state.gruppi.prontiPerGruppo[groupId] !== true) {
          throw new Error('Nessun altro membro pronto a ricevere nel Gruppo.');
        }
        const creatoIl = Date.now();
        const messageId = crypto.randomUUID();
        const body = sessioniGruppo.cifraMessaggio(groupId, testo, creatoIl);
        const richiesta = relayAttivo().inviaMessaggioGruppo(groupId, body);
        if (typeof richiesta === 'string') {
          pendingGroupSent.set(richiesta, { groupId, messageId, testo });
        }
        const identita = leggiIdentitaLocale();
        dispatch(
          messaggioGruppoInviato({
            groupId,
            messaggio: {
              id: messageId,
              mittenteId: identita.tacitusId,
              mittenteNickname: identita.nickname,
              direzione: 'inviato',
              testo,
              creatoIl,
            },
          }),
        );
      } catch (reason) {
        dispatch(
          erroreMostrato(
            reason instanceof Error ? reason.message : 'Invio non riuscito.',
          ),
        );
      }
    },
  });

  startListening({
    actionCreator: messaggioGruppoConfermatoRelay,
    effect: ({ payload: richiesta }) => {
      pendingGroupSent.delete(richiesta);
    },
  });

  startListening({
    actionCreator: erroreMessaggioGruppoRelayRicevuto,
    effect: ({ payload }, { dispatch }) => {
      const item = pendingGroupSent.get(payload.richiesta);
      pendingGroupSent.delete(payload.richiesta);
      if (item) {
        dispatch(messaggioGruppoNonInviato(item));
      }
    },
  });

  startListening({
    actionCreator: messaggioGruppoCifratoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      void enqueuePeerTask(payload.groupId, payload.fromId, async () => {
        try {
          const state = getState() as RootState;
          const gruppo = state.gruppi.perGruppo[payload.groupId];
          if (!gruppo || gruppo.stato !== 'attivo') return;
          if (state.relazioni?.blocchi?.[payload.fromId]) return;
          const member = gruppo.membri[payload.fromId];
          const revoked = gruppo.revoche[payload.fromId];
          if (!member || (revoked && revoked.epoca >= member.epoca)) return;

          const message = sessioniGruppo.decifraMessaggio(
            payload.groupId,
            payload.fromId,
            payload.body,
          );
          dispatch(
            messaggioGruppoRicevuto({
              groupId: payload.groupId,
              messaggio: {
                id: message.message_id,
                mittenteId: payload.fromId,
                mittenteNickname: member.nickname,
                direzione: 'ricevuto',
                testo: message.text,
                creatoIl: message.created_at,
              },
            }),
          );
          dispatch(notificaGruppoRichiesta(payload.groupId));
        } catch (reason) {
          if (reason instanceof ChiaveRicezioneGruppoAssenteError) {
            const state = getState() as RootState;
            if (
              !sessioniGruppo.prontaPairwise(payload.groupId, payload.fromId) &&
              state.gruppi.presenzePerGruppo[payload.groupId]?.[
                payload.fromId
              ] === true
            ) {
              try {
                if (
                  sessioniGruppo.riparaPairwise(
                    leggiIdentitaLocale(),
                    payload.groupId,
                    payload.fromId,
                  )
                ) {
                  dispatch(statoCrittograficoAggiornato());
                }
              } catch {
                // Skip silently if identity or relay is unavailable.
              }
            }
            return;
          }
          dispatch(erroreMostrato('Messaggio di gruppo ricevuto non valido.'));
        }
      });
    },
  });
};

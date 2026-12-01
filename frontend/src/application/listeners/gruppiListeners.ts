import { isAnyOf, type UnknownAction } from '@reduxjs/toolkit';
import {
  IdentityDocument,
  verifyGroupDissolve,
  verifyGroupMember,
  verifyGroupRevoke,
} from '../../generated/tacitus_protocol';
import {
  estraiMenzioniGruppo,
  isUtenteMenzionato,
  type GroupId,
  type RevocaGruppo,
} from '../../domain/gruppi';
import {
  isValidReactionEmoji,
  isValidReplyMessageId,
  MAX_MESSAGE_LENGTH,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import { fromBase64Url } from '../../infrastructure/encoding/base64Url';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../../infrastructure/messaging/contenutiMessaggio';
import { riceviFrameAlbumGruppo } from '../album/trasferimentiAlbumGruppo';
import { riceviFrameFileGruppo } from '../files/trasferimentiFile';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import {
  ChiaveRicezioneGruppoAssenteError,
  type GestoreSessioniGruppo,
} from '../../infrastructure/secure-session/sessioniGruppo';
import { generaMessaggioId } from '../../infrastructure/secure-session/sessioniSicure';
import {
  codaDrenata,
  contattoBloccato,
  contattoSbloccato,
  erroreGruppoRelayRicevuto,
  erroreMessaggioGruppoRelayRicevuto,
  gruppoRecuperatoDaSync,
  gruppoSciolto,
  gruppoScioltoDaVerificare,
  invioContattoCondivisoGruppoRemotoDispositivoRichiesto,
  invioContattoCondivisoGruppoRichiesto,
  invioMessaggioGruppoRichiesto,
  invioRemotoGruppoDispositivoRichiesto,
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
  notificaMenzioneGruppoRichiesta,
  pairwiseGruppoRicevuto,
  reazioneGruppoApplicata,
  reazioneGruppoRemotaDispositivoRichiesta,
  reazioneGruppoRichiesta,
  relayConnesso,
  relayDisconnesso,
  statoCrittograficoAggiornato,
  statoGruppoApplicato,
  statoGruppoRicevuto,
} from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import {
  gruppiCaricati,
  gruppoEliminatoLocalmente,
  gruppoStatoCambiato,
  membroGruppoRimossoLocalmente,
  prontezzaGruppoCambiata,
} from '../store/gruppiSlice';
import { identitaLocaleAssente } from '../store/identitaLocaleSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { RootState } from '../store/store';

const ownIdFromState = (state: RootState): TacitusId =>
  state.identitaLocale?.stato === 'pronta'
    ? state.identitaLocale.identita.tacitusId
    : leggiIdentitaLocale().tacitusId;

const isLinkedDevice = (): boolean => {
  try {
    return leggiIdentitaLocale().provider === 'linked-device';
  } catch {
    return false;
  }
};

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
  type BufferedGroupFrame =
    | {
        tipo: 'pairwise';
        payload: ReturnType<typeof pairwiseGruppoRicevuto>['payload'];
      }
    | {
        tipo: 'messaggio';
        payload: ReturnType<typeof messaggioGruppoCifratoRicevuto>['payload'];
      };

  type SyncToken = { global: number; group: number };

  const pendingReconnectSync = new Set<GroupId>();
  const pendingReconnectFrames = new Map<GroupId, BufferedGroupFrame[]>();
  const pendingGroupSent = new Map<
    string,
    {
      groupId: GroupId;
      messageId: string;
      testo: string;
      rispostaA?: RiferimentoRisposta;
    }
  >();
  const pendingGroupReactions = new Map<
    string,
    {
      groupId: GroupId;
      targetMessageId: string;
      autoreId: TacitusId;
      previousEmoji: string | null;
    }
  >();
  const pairwiseQueues = new Map<string, Promise<void>>();
  const pendingPairwiseTasks = new Map<string, number>();
  const groupGenerations = new Map<GroupId, number>();
  let globalGeneration = 0;
  let drainingOfflineQueue = false;

  const captureToken = (groupId: GroupId): SyncToken => ({
    global: globalGeneration,
    group: groupGenerations.get(groupId) ?? 0,
  });

  const isTokenCurrent = (groupId: GroupId, token: SyncToken): boolean =>
    token.global === globalGeneration &&
    token.group === (groupGenerations.get(groupId) ?? 0);

  const clearGroupSyncState = (groupId: GroupId) => {
    pendingReconnectSync.delete(groupId);
    pendingReconnectFrames.delete(groupId);
    pendingGroupSent.forEach((item, key) => {
      if (item.groupId === groupId) pendingGroupSent.delete(key);
    });
    pendingGroupReactions.forEach((item, key) => {
      if (item.groupId === groupId) pendingGroupReactions.delete(key);
    });
    groupGenerations.set(groupId, (groupGenerations.get(groupId) ?? 0) + 1);
  };

  const clearAllGroupSyncState = () => {
    pendingReconnectSync.clear();
    pendingReconnectFrames.clear();
    pendingGroupSent.clear();
    pendingGroupReactions.clear();
    globalGeneration += 1;
  };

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

  const isActiveVerifiedPeer = (
    state: RootState,
    groupId: GroupId,
    peerId: TacitusId,
    excludeOwn = false,
  ): { ok: true; nickname: string } | { ok: false } => {
    const gruppo = state.gruppi.perGruppo[groupId];
    if (!gruppo || gruppo.stato !== 'attivo') return { ok: false };
    if (excludeOwn && peerId === ownIdFromState(state)) return { ok: false };
    if (state.relazioni?.blocchi?.[peerId]) return { ok: false };
    const member = gruppo.membri[peerId];
    const revoked = gruppo.revoche[peerId];
    if (!member || (revoked && revoked.epoca >= member.epoca)) {
      return { ok: false };
    }
    return { ok: true, nickname: member.nickname };
  };

  const processPairwise = async (
    payload: ReturnType<typeof pairwiseGruppoRicevuto>['payload'],
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
    token: SyncToken,
  ) => {
    if (isLinkedDevice()) return;
    if (!isTokenCurrent(payload.groupId, token)) return;
    const state = getState() as RootState;
    if (
      !isActiveVerifiedPeer(state, payload.groupId, payload.fromId, true).ok
    ) {
      return;
    }

    try {
      const result = await sessioniGruppo.riceviPairwise(
        leggiIdentitaLocale(),
        payload.groupId,
        payload.fromId,
        payload.kind,
        payload.body,
      );
      if (!isTokenCurrent(payload.groupId, token)) return;
      syncProntezza(
        payload.groupId,
        getState() as RootState,
        result.pronto,
        dispatch,
      );
      dispatch(statoCrittograficoAggiornato());
    } catch {
      if (!isTokenCurrent(payload.groupId, token)) return;
      syncProntezza(
        payload.groupId,
        getState() as RootState,
        sessioniGruppo.pronto(payload.groupId),
        dispatch,
      );
      dispatch(erroreMostrato('Negoziazione sicura di gruppo fallita.'));
    }
  };

  const processGroupMessage = async (
    payload: ReturnType<typeof messaggioGruppoCifratoRicevuto>['payload'],
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
    token: SyncToken,
    suppressNotification: boolean,
  ) => {
    if (isLinkedDevice()) return;
    if (!isTokenCurrent(payload.groupId, token)) return;
    try {
      const state = getState() as RootState;
      const peer = isActiveVerifiedPeer(state, payload.groupId, payload.fromId);
      if (!peer.ok) return;

      const message = sessioniGruppo.decifraMessaggio(
        payload.groupId,
        payload.fromId,
        payload.body,
      );
      if (message.content !== undefined) {
        const contenuto = parseContenutoMessaggio(message.content);
        if (!contenuto) {
          dispatch(statoCrittograficoAggiornato());
          return;
        }
        if (contenuto.type === 'chat.reply') {
          const ownId = ownIdFromState(state);
          const ownNickname =
            state.identitaLocale.stato === 'pronta'
              ? state.identitaLocale.identita.nickname
              : undefined;
          const messaggio = {
            id: message.message_id,
            mittenteId: payload.fromId,
            mittenteNickname: peer.nickname,
            direzione: 'ricevuto' as const,
            testo: contenuto.text,
            creatoIl: message.created_at,
            rispostaA: contenuto.replyTo,
            ...(contenuto.mentions?.length
              ? { menzioni: contenuto.mentions }
              : {}),
          };
          dispatch(
            messaggioGruppoRicevuto({
              groupId: payload.groupId,
              messaggio,
            }),
          );
          if (!suppressNotification) {
            dispatch(
              isUtenteMenzionato(messaggio, ownId, ownNickname)
                ? notificaMenzioneGruppoRichiesta(payload.groupId)
                : notificaGruppoRichiesta(payload.groupId),
            );
          }
          return;
        }
        if (contenuto.type === 'chat.contact') {
          dispatch(
            messaggioGruppoRicevuto({
              groupId: payload.groupId,
              messaggio: {
                id: message.message_id,
                mittenteId: payload.fromId,
                mittenteNickname: peer.nickname,
                direzione: 'ricevuto',
                testo: '',
                creatoIl: message.created_at,
                contattoCondiviso: {
                  tacitusId: contenuto.tacitusId,
                  nickname: contenuto.nickname,
                },
              },
            }),
          );
          if (!suppressNotification) {
            dispatch(notificaGruppoRichiesta(payload.groupId));
          }
          return;
        }
        if (contenuto.type === 'chat.mention') {
          const ownId = ownIdFromState(state);
          const ownNickname =
            state.identitaLocale.stato === 'pronta'
              ? state.identitaLocale.identita.nickname
              : undefined;
          const messaggio = {
            id: message.message_id,
            mittenteId: payload.fromId,
            mittenteNickname: peer.nickname,
            direzione: 'ricevuto' as const,
            testo: contenuto.text,
            creatoIl: message.created_at,
            menzioni: contenuto.mentions,
          };
          dispatch(
            messaggioGruppoRicevuto({
              groupId: payload.groupId,
              messaggio,
            }),
          );
          if (!suppressNotification) {
            dispatch(
              isUtenteMenzionato(messaggio, ownId, ownNickname)
                ? notificaMenzioneGruppoRichiesta(payload.groupId)
                : notificaGruppoRichiesta(payload.groupId),
            );
          }
          return;
        }
        if (contenuto.type === 'chat.reaction') {
          const latestState = getState() as RootState;
          const gruppo = latestState.gruppi.perGruppo[payload.groupId];
          const targetMessage = gruppo?.messaggi.find(
            item => item.id === contenuto.targetMessageId,
          );
          if (!targetMessage) {
            dispatch(statoCrittograficoAggiornato());
            return;
          }
          const isActiveGroup =
            latestState.gruppi.idGruppoAttivo === payload.groupId;
          const vistaInTempoReale = (() => {
            if (
              !isActiveGroup ||
              typeof document === 'undefined' ||
              document.visibilityState !== 'visible'
            ) {
              return false;
            }
            const container = document.querySelector<HTMLElement>('.messages');
            if (!container) return true;
            let target: HTMLElement | undefined;
            for (const node of container.querySelectorAll<HTMLElement>(
              '[data-message-id]',
            )) {
              if (node.dataset.messageId === contenuto.targetMessageId) {
                target = node;
                break;
              }
            }
            if (!target) return false;
            const containerRect = container.getBoundingClientRect();
            if (containerRect.height <= 0) return true;
            const nodeRect = target.getBoundingClientRect();
            return (
              nodeRect.bottom > containerRect.top &&
              nodeRect.top < containerRect.bottom
            );
          })();
          dispatch(
            reazioneGruppoApplicata({
              groupId: payload.groupId,
              targetMessageId: contenuto.targetMessageId,
              autoreId: payload.fromId,
              emoji: contenuto.emoji,
              ricevuta: true,
              vistaInTempoReale,
            }),
          );
          if (
            targetMessage.direzione === 'inviato' &&
            contenuto.emoji !== null &&
            !suppressNotification &&
            !vistaInTempoReale
          ) {
            dispatch(notificaGruppoRichiesta(payload.groupId));
          }
          return;
        }
        if (
          contenuto.type === 'group.album.start' ||
          contenuto.type === 'group.album.chunk' ||
          contenuto.type === 'group.album.cancel'
        ) {
          dispatch(statoCrittograficoAggiornato());
          await riceviFrameAlbumGruppo(
            payload.groupId,
            payload.fromId,
            peer.nickname,
            contenuto,
            suppressNotification,
          );
          return;
        }
        if (
          contenuto.type === 'group.file.start' ||
          contenuto.type === 'group.file.chunk' ||
          contenuto.type === 'group.file.cancel'
        ) {
          dispatch(statoCrittograficoAggiornato());
          await riceviFrameFileGruppo(
            payload.groupId,
            payload.fromId,
            peer.nickname,
            contenuto,
            suppressNotification,
          );
          return;
        }
        dispatch(statoCrittograficoAggiornato());
        return;
      }
      const ownId = ownIdFromState(state);
      const ownNickname =
        state.identitaLocale.stato === 'pronta'
          ? state.identitaLocale.identita.nickname
          : undefined;
      const messaggio = {
        id: message.message_id,
        mittenteId: payload.fromId,
        mittenteNickname: peer.nickname,
        direzione: 'ricevuto' as const,
        testo: message.text,
        creatoIl: message.created_at,
      };
      dispatch(
        messaggioGruppoRicevuto({
          groupId: payload.groupId,
          messaggio,
        }),
      );
      if (!suppressNotification) {
        dispatch(
          isUtenteMenzionato(messaggio, ownId, ownNickname)
            ? notificaMenzioneGruppoRichiesta(payload.groupId)
            : notificaGruppoRichiesta(payload.groupId),
        );
      }
    } catch (reason) {
      if (reason instanceof ChiaveRicezioneGruppoAssenteError) {
        if (!isTokenCurrent(payload.groupId, token)) return;
        const key = `${payload.groupId}:${payload.fromId}`;
        if ((pendingPairwiseTasks.get(key) ?? 0) > 0) return;
        const state = getState() as RootState;
        if (
          isActiveVerifiedPeer(state, payload.groupId, payload.fromId, true)
            .ok &&
          !sessioniGruppo.prontaPairwise(payload.groupId, payload.fromId) &&
          state.gruppi.presenzePerGruppo[payload.groupId]?.[payload.fromId] ===
            true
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
  };

  const dispatchBufferedFrame = (
    frame: BufferedGroupFrame,
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
    token: SyncToken,
    suppressNotification: boolean,
  ) => {
    const { groupId, fromId } = frame.payload;
    if (frame.tipo === 'pairwise') {
      const key = `${groupId}:${fromId}`;
      pendingPairwiseTasks.set(key, (pendingPairwiseTasks.get(key) ?? 0) + 1);
      void enqueuePeerTask(groupId, fromId, async () => {
        try {
          await processPairwise(frame.payload, dispatch, getState, token);
        } finally {
          const remaining = (pendingPairwiseTasks.get(key) ?? 1) - 1;
          if (remaining > 0) {
            pendingPairwiseTasks.set(key, remaining);
          } else {
            pendingPairwiseTasks.delete(key);
          }
        }
      });
      return;
    }
    void enqueuePeerTask(groupId, fromId, () =>
      processGroupMessage(
        frame.payload,
        dispatch,
        getState,
        token,
        suppressNotification,
      ),
    );
  };

  const schedulePairwiseRepair = (
    groupId: GroupId,
    peerId: TacitusId,
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
    token: SyncToken,
  ) => {
    const peerKey = `${groupId}:${peerId}`;
    if (pairwiseQueues.has(peerKey)) {
      void enqueuePeerTask(groupId, peerId, async () => {
        if (!isTokenCurrent(groupId, token)) return;
        const latestState = getState() as RootState;
        if (
          isActiveVerifiedPeer(latestState, groupId, peerId, true).ok &&
          latestState.gruppi.presenzePerGruppo[groupId]?.[peerId] === true &&
          sessioniGruppo.riparaPairwise(leggiIdentitaLocale(), groupId, peerId)
        ) {
          dispatch(statoCrittograficoAggiornato());
        }
      });
      return;
    }
    sessioniGruppo.riparaPairwise(leggiIdentitaLocale(), groupId, peerId);
  };

  const scheduleGroupFrame = (
    frame: BufferedGroupFrame,
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
  ) => {
    const { groupId } = frame.payload;
    if (pendingReconnectSync.has(groupId)) {
      const queue = pendingReconnectFrames.get(groupId) ?? [];
      queue.push(frame);
      pendingReconnectFrames.set(groupId, queue);
      return;
    }
    dispatchBufferedFrame(
      frame,
      dispatch,
      getState,
      captureToken(groupId),
      drainingOfflineQueue,
    );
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
    if (isLinkedDevice()) return;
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

  const joinActiveGroupOnRelay = (
    gruppo: NonNullable<RootState['gruppi']['perGruppo'][GroupId]>,
  ): boolean => {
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
      return true;
    } catch {
      pendingReconnectSync.delete(gruppo.groupId);
      return false;
    }
  };

  startListening({
    actionCreator: relayConnesso,
    effect: (_action, { getState }) => {
      drainingOfflineQueue = true;
      clearAllGroupSyncState();
      if (isLinkedDevice()) {
        return;
      }
      const state = getState() as RootState;
      const activeGroups = Object.values(state.gruppi.perGruppo).filter(
        gruppo => gruppo.stato === 'attivo',
      );
      for (const gruppo of activeGroups) {
        if (!joinActiveGroupOnRelay(gruppo)) {
          return;
        }
      }
    },
  });

  startListening({
    actionCreator: gruppoRecuperatoDaSync,
    effect: ({ payload: groupId }, { getState }) => {
      if (isLinkedDevice()) return;
      const state = getState() as RootState;
      if (state.connessioneRelay !== 'online') return;
      const gruppo = state.gruppi.perGruppo[groupId];
      if (!gruppo || gruppo.stato !== 'attivo') return;
      joinActiveGroupOnRelay(gruppo);
    },
  });

  startListening({
    matcher: isAnyOf(relayDisconnesso, identitaLocaleAssente, gruppiCaricati),
    effect: () => {
      drainingOfflineQueue = false;
      clearAllGroupSyncState();
    },
  });

  startListening({
    actionCreator: codaDrenata,
    effect: () => {
      drainingOfflineQueue = false;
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
      if (isLinkedDevice()) return;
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
        clearGroupSyncState(payload.groupId);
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

      const wasPendingReconnect = pendingReconnectSync.delete(payload.groupId);
      const buffered = pendingReconnectFrames.get(payload.groupId) ?? [];
      pendingReconnectFrames.delete(payload.groupId);

      if (wasPendingReconnect && gruppo.creatoreId === ownId) {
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
      const token = captureToken(payload.groupId);
      for (const frame of buffered) {
        dispatchBufferedFrame(frame, dispatch, getState, token, true);
      }
      Object.entries(
        nextState.gruppi.presenzePerGruppo[payload.groupId] ?? {},
      ).forEach(([rawPeerId, online]) => {
        const peerId = rawPeerId as TacitusId;
        if (online && peerId !== ownId) {
          schedulePairwiseRepair(
            payload.groupId,
            peerId,
            dispatch,
            getState,
            token,
          );
        }
      });
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    matcher: isMembershipChangeEvent,
    effect: (action, { dispatch, getState }) => {
      if (isLinkedDevice()) return;
      if (!isMembershipChangeEvent(action)) return;
      const state = getState() as RootState;
      syncGroupSessions(action.payload.groupId, state, dispatch);
      if (membroGruppoOnlineRicevuto.match(action)) {
        const ownId = ownIdFromState(state);
        const peerId = action.payload.membro.tacitusId;
        if (peerId !== ownId) {
          schedulePairwiseRepair(
            action.payload.groupId,
            peerId,
            dispatch,
            getState,
            captureToken(action.payload.groupId),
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
      const nextState = getState() as RootState;
      if (nextState.gruppi.perGruppo[payload.groupId]?.stato !== 'attivo') {
        clearGroupSyncState(payload.groupId);
      }
      syncGroupSessions(payload.groupId, nextState, dispatch);
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    actionCreator: membroGruppoRimosso,
    effect: ({ payload }, { getState }) => {
      const state = getState() as RootState;
      if (state.gruppi.perGruppo[payload.groupId]?.stato !== 'attivo') {
        clearGroupSyncState(payload.groupId);
        sessioniGruppo.eliminaGruppo(payload.groupId);
      }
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

      clearGroupSyncState(payload.groupId);
      sessioniGruppo.eliminaGruppo(payload.groupId);
      dispatch(gruppoSciolto(payload.groupId));
    },
  });

  startListening({
    actionCreator: gruppoSciolto,
    effect: ({ payload: groupId }) => {
      clearGroupSyncState(groupId);
      sessioniGruppo.eliminaGruppo(groupId);
    },
  });

  startListening({
    actionCreator: gruppoEliminatoLocalmente,
    effect: ({ payload: groupId }) => {
      clearGroupSyncState(groupId);
      sessioniGruppo.eliminaGruppo(groupId);
    },
  });

  startListening({
    actionCreator: gruppoStatoCambiato,
    effect: ({ payload }) => {
      if (payload.stato !== 'attivo') {
        clearGroupSyncState(payload.groupId);
        sessioniGruppo.eliminaGruppo(payload.groupId);
      }
    },
  });

  startListening({
    actionCreator: erroreGruppoRelayRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      pendingReconnectSync.delete(payload.groupId);
      pendingReconnectFrames.delete(payload.groupId);
      const state = getState() as RootState;
      const gruppo = state.gruppi.perGruppo[payload.groupId];
      if (!gruppo || gruppo.stato !== 'attivo') {
        clearGroupSyncState(payload.groupId);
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
      scheduleGroupFrame({ tipo: 'pairwise', payload }, dispatch, getState);
    },
  });

  const requireGroupMessagingReady = (state: RootState, groupId: GroupId) => {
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
    if (state.gruppi.prontiPerGruppo[groupId] !== true) {
      throw new Error('Nessun altro membro pronto a ricevere nel Gruppo.');
    }
    return gruppo;
  };

  startListening({
    actionCreator: invioMessaggioGruppoRichiesto,
    effect: ({ payload: groupId }, { dispatch, getState }) => {
      try {
        const state = getState() as RootState;
        const gruppo = requireGroupMessagingReady(state, groupId);
        const testo = gruppo.bozza.trim();
        if (!testo) return;
        if (testo.length > MAX_MESSAGE_LENGTH) {
          throw new Error('Il Messaggio supera il limite consentito.');
        }
        const creatoIl = Date.now();
        const messageId = generaMessaggioId();
        const rispostaA = gruppo.rispostaInCorso;
        const identita = leggiIdentitaLocale();
        const menzioni = estraiMenzioniGruppo(
          testo,
          gruppo.membri,
          identita.tacitusId,
        );
        if (
          identita.provider === 'linked-device' &&
          !sessioniGruppo.pronto(groupId)
        ) {
          dispatch(
            invioRemotoGruppoDispositivoRichiesto({
              groupId,
              testo,
              ...(rispostaA ? { rispostaA } : {}),
              ...(menzioni.length > 0 ? { menzioni } : {}),
            }),
          );
          return;
        }
        const body = rispostaA
          ? sessioniGruppo.cifraContenuto(
              groupId,
              serializeContenutoMessaggio({
                type: 'chat.reply',
                text: testo,
                replyTo: rispostaA,
                ...(menzioni.length > 0 ? { mentions: menzioni } : {}),
              }),
              creatoIl,
              messageId,
            )
          : menzioni.length > 0
            ? sessioniGruppo.cifraContenuto(
                groupId,
                serializeContenutoMessaggio({
                  type: 'chat.mention',
                  text: testo,
                  mentions: menzioni,
                }),
                creatoIl,
                messageId,
              )
            : sessioniGruppo.cifraMessaggio(
                groupId,
                testo,
                creatoIl,
                messageId,
              );
        const richiesta = relayAttivo().inviaMessaggioGruppo(groupId, body);
        if (typeof richiesta === 'string') {
          pendingGroupSent.set(richiesta, {
            groupId,
            messageId,
            testo,
            ...(rispostaA ? { rispostaA } : {}),
          });
        }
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
              ...(rispostaA ? { rispostaA } : {}),
              ...(menzioni.length > 0 ? { menzioni } : {}),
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
    actionCreator: invioContattoCondivisoGruppoRichiesto,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const state = getState() as RootState;
        requireGroupMessagingReady(state, payload.groupId);
        const creatoIl = Date.now();
        const messageId = generaMessaggioId();
        const identita = leggiIdentitaLocale();
        if (
          identita.provider === 'linked-device' &&
          !sessioniGruppo.pronto(payload.groupId)
        ) {
          dispatch(
            invioContattoCondivisoGruppoRemotoDispositivoRichiesto({
              groupId: payload.groupId,
              contatto: payload.contatto,
            }),
          );
          return;
        }
        const body = sessioniGruppo.cifraContenuto(
          payload.groupId,
          serializeContenutoMessaggio({
            type: 'chat.contact',
            tacitusId: payload.contatto.tacitusId,
            nickname: payload.contatto.nickname,
          }),
          creatoIl,
          messageId,
        );
        relayAttivo().inviaMessaggioGruppo(payload.groupId, body);
        dispatch(
          messaggioGruppoInviato({
            groupId: payload.groupId,
            messaggio: {
              id: messageId,
              mittenteId: identita.tacitusId,
              mittenteNickname: identita.nickname,
              direzione: 'inviato',
              testo: '',
              creatoIl,
              contattoCondiviso: payload.contatto,
            },
          }),
        );
      } catch (reason) {
        dispatch(
          erroreMostrato(
            reason instanceof Error
              ? reason.message
              : 'Condivisione contatto non riuscita.',
          ),
        );
      }
    },
  });

  startListening({
    actionCreator: reazioneGruppoRichiesta,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const { emoji, groupId, targetMessageId } = payload;
        if (
          !isValidReplyMessageId(targetMessageId) ||
          (emoji !== null && !isValidReactionEmoji(emoji))
        ) {
          throw new Error('Reazione non valida.');
        }
        const state = getState() as RootState;
        const gruppo = requireGroupMessagingReady(state, groupId);
        const target = gruppo.messaggi.find(
          messaggio => messaggio.id === targetMessageId,
        );
        if (!target) return;
        const ownId = ownIdFromState(state);
        if (isLinkedDevice() && !sessioniGruppo.pronto(groupId)) {
          dispatch(
            reazioneGruppoRemotaDispositivoRichiesta({
              groupId,
              targetMessageId,
              emoji,
            }),
          );
          return;
        }
        const previousEmoji = target.reazioni?.[ownId] ?? null;
        const content = serializeContenutoMessaggio({
          type: 'chat.reaction',
          targetMessageId,
          emoji,
        });
        const body = sessioniGruppo.cifraContenuto(
          groupId,
          content,
          Date.now(),
          generaMessaggioId(),
        );
        const richiesta = relayAttivo().inviaMessaggioGruppo(groupId, body);
        if (typeof richiesta === 'string') {
          pendingGroupReactions.set(richiesta, {
            groupId,
            targetMessageId,
            autoreId: ownId,
            previousEmoji,
          });
        }
        dispatch(
          reazioneGruppoApplicata({
            groupId,
            targetMessageId,
            autoreId: ownId,
            emoji,
            ricevuta: false,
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
      pendingGroupReactions.delete(richiesta);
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
      const reaction = pendingGroupReactions.get(payload.richiesta);
      pendingGroupReactions.delete(payload.richiesta);
      if (reaction) {
        let superseded = false;
        for (const other of pendingGroupReactions.values()) {
          if (
            other.groupId === reaction.groupId &&
            other.targetMessageId === reaction.targetMessageId
          ) {
            other.previousEmoji = reaction.previousEmoji;
            superseded = true;
            break;
          }
        }
        if (!superseded) {
          dispatch(
            reazioneGruppoApplicata({
              groupId: reaction.groupId,
              targetMessageId: reaction.targetMessageId,
              autoreId: reaction.autoreId,
              emoji: reaction.previousEmoji,
              ricevuta: false,
            }),
          );
        }
      }
    },
  });

  startListening({
    actionCreator: messaggioGruppoCifratoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      scheduleGroupFrame({ tipo: 'messaggio', payload }, dispatch, getState);
    },
  });
};

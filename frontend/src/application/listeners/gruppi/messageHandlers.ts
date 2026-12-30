import { isAnyOf, type UnknownAction } from '@reduxjs/toolkit';
import { registerModificheGruppo } from './modifiche';
import {
  modificaTestoGruppo,
  registraVoto,
} from '../../../domain/modificheGruppo';
import { messaggioAggiornato } from '../../store/modifiche';
import {
  estraiMenzioniGruppo,
  isUtenteMenzionato,
  type GroupId,
} from '../../../domain/gruppi';
import {
  isValidPinTargetMessageId,
  isValidReactionEmoji,
  isValidReplyMessageId,
  MAX_MESSAGE_LENGTH,
  MAX_PINNED_MESSAGES_PER_CHAT,
  parseMessaggioVocale,
  type MessaggioFissato,
} from '../../../domain/messaggi';
import type { TacitusId } from '../../../domain/tacitusId';
import { creaSondaggio } from '../../../domain/sondaggi';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../../../infrastructure/messaging/contenutiMessaggio';
import {
  ChiaveRicezioneGruppoAssenteError,
  StalePairwiseFrameError,
} from '../../../infrastructure/secure-session/sessioniGruppo';
import {
  LEGACY_DEVICE_ID,
  generaMessaggioId,
} from '../../../infrastructure/secure-session/sessioniSicure';
import { riceviFrameAlbumGruppo } from '../../album/trasferimentiAlbumGruppo';
import { riceviFrameFileGruppo } from '../../files/trasferimentiFile';
import { requireIdentity } from '../../runtime/applicationPorts';
import {
  erroreMessaggioGruppoRelayRicevuto,
  invioContattoCondivisoGruppoRichiesto,
  invioMessaggioGruppoRichiesto,
  inoltroTestoGruppoRichiesto,
  messaggioGruppoCifratoRicevuto,
  messaggioGruppoConfermatoRelay,
  messaggioGruppoFissatoApplicato,
  messaggioGruppoFissatoRichiesto,
  messaggioGruppoInviato,
  messaggioGruppoNonInviato,
  messaggioGruppoRicevuto,
  messaggioVocaleGruppoRichiesto,
  notificaGruppoRichiesta,
  notificaMenzioneGruppoRichiesta,
  pairwiseGruppoRicevuto,
  reazioneGruppoApplicata,
  reazioneGruppoRichiesta,
  statoCrittograficoAggiornato,
} from '../../store/eventi';
import { erroreMostrato } from '../../store/feedbackSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { erroreConsegnaTemporaneo } from '../ritentiMessaggi';
import {
  outboxAccodata,
  outboxRimossa,
  verificaCapienzaOutbox,
} from '../../store/outboxSlice';
import type { RootState } from '../../store/rootReducer';
import {
  canDeliverGroupNow,
  encryptAndSendGroupMessage,
  flushGroupOutbox,
} from './outboxCoordinator';
import {
  MISSING_KEY_REPAIR_COOLDOWN_MS,
  type BufferedGroupFrame,
  type GruppiListenerContext,
  type SyncToken,
} from './shared';

const isPeerDeviceOnlineInGroup = (
  state: RootState,
  groupId: GroupId,
  peerId: TacitusId,
  deviceId: string,
  isOwnSibling: boolean,
): boolean => {
  const memberDevices =
    state.gruppi.dispositiviOnlinePerMembro?.[groupId]?.[peerId];
  if (memberDevices !== undefined) {
    return memberDevices.includes(deviceId);
  }
  return (
    !isOwnSibling && state.gruppi.presenzePerGruppo[groupId]?.[peerId] === true
  );
};

const tryCooldownPairwiseRepair = (
  ctx: GruppiListenerContext,
  groupId: GroupId,
  fromId: TacitusId,
  fromDeviceId: string | undefined,
  repairKey: string,
  dispatch: (action: UnknownAction) => unknown,
): void => {
  const now = ctx.ports.clock();
  const lastRepair = ctx.lastPairwiseRepairAt.get(repairKey);
  if (
    lastRepair !== undefined &&
    now - lastRepair < MISSING_KEY_REPAIR_COOLDOWN_MS
  ) {
    return;
  }
  try {
    if (
      ctx.sessioniGruppo.riparaPairwise(
        requireIdentity(ctx.ports),
        groupId,
        fromId,
        fromDeviceId,
        true,
      )
    ) {
      ctx.lastPairwiseRepairAt.set(repairKey, now);
      dispatch(statoCrittograficoAggiornato());
    }
  } catch {
    // Skip silently if identity or relay is unavailable.
  }
};

export const processPairwise = async (
  ctx: GruppiListenerContext,
  payload: ReturnType<typeof pairwiseGruppoRicevuto>['payload'],
  dispatch: (action: UnknownAction) => unknown,
  getState: () => unknown,
  token: SyncToken,
  isOfflineOrReconnect = false,
): Promise<void> => {
  if (!ctx.isTokenCurrent(payload.groupId, token)) return;
  const state = getState() as RootState;
  const peerCheck = ctx.isActiveVerifiedPeer(
    state,
    payload.groupId,
    payload.fromId,
    payload.fromDeviceId,
  );
  if (!peerCheck.ok) {
    return;
  }

  const deviceId = payload.fromDeviceId || LEGACY_DEVICE_ID;
  const repairKey = `${payload.groupId}:${payload.fromId}:${deviceId}`;
  try {
    const result = await ctx.sessioniGruppo.riceviPairwise(
      requireIdentity(ctx.ports),
      payload.groupId,
      payload.fromId,
      payload.kind,
      payload.body,
      payload.fromDeviceId,
    );
    if (!ctx.isTokenCurrent(payload.groupId, token)) return;
    if (payload.kind === 'sender_key') {
      ctx.lastHandshakeGraceAt.delete(repairKey);
    } else {
      ctx.lastHandshakeGraceAt.set(repairKey, ctx.ports.clock());
    }
    ctx.syncProntezza(
      payload.groupId,
      getState() as RootState,
      result.pronto,
      dispatch,
    );
    if (result.pronto) {
      flushGroupOutbox(ctx, payload.groupId, getState, dispatch);
    }
    dispatch(statoCrittograficoAggiornato());
  } catch (reason) {
    if (!ctx.isTokenCurrent(payload.groupId, token)) return;
    const latestState = getState() as RootState;
    ctx.syncProntezza(
      payload.groupId,
      latestState,
      ctx.sessioniGruppo.pronto(payload.groupId),
      dispatch,
    );
    const prontaPairwise = ctx.sessioniGruppo.prontaPairwise(
      payload.groupId,
      payload.fromId,
      deviceId,
    );
    const peerOnline = isPeerDeviceOnlineInGroup(
      latestState,
      payload.groupId,
      payload.fromId,
      deviceId,
      peerCheck.isOwnSibling,
    );
    const noMoreQueuedPairwise =
      (ctx.pendingPairwiseTasks.get(repairKey) ?? 0) <= 1;

    if (payload.kind === 'sender_key') {
      if (
        peerOnline &&
        noMoreQueuedPairwise &&
        (!prontaPairwise || !isOfflineOrReconnect)
      ) {
        tryCooldownPairwiseRepair(
          ctx,
          payload.groupId,
          payload.fromId,
          payload.fromDeviceId,
          repairKey,
          dispatch,
        );
      }
      return;
    }

    if (reason instanceof StalePairwiseFrameError) {
      if (!prontaPairwise && peerOnline && noMoreQueuedPairwise) {
        tryCooldownPairwiseRepair(
          ctx,
          payload.groupId,
          payload.fromId,
          payload.fromDeviceId,
          repairKey,
          dispatch,
        );
      }
      return;
    }

    if (isOfflineOrReconnect && prontaPairwise) {
      return;
    }

    dispatch(
      erroreMostrato('Impossibile completare la protezione del gruppo.'),
    );
  }
};

export const processGroupMessage = async (
  ctx: GruppiListenerContext,
  payload: ReturnType<typeof messaggioGruppoCifratoRicevuto>['payload'],
  dispatch: (action: UnknownAction) => unknown,
  getState: () => unknown,
  token: SyncToken,
  suppressNotification: boolean,
): Promise<void> => {
  if (!ctx.isTokenCurrent(payload.groupId, token)) return;
  try {
    const state = getState() as RootState;
    const peer = ctx.isActiveVerifiedPeer(
      state,
      payload.groupId,
      payload.fromId,
      payload.fromDeviceId,
    );
    if (!peer.ok) return;

    const message = ctx.sessioniGruppo.decifraMessaggio(
      payload.groupId,
      payload.fromId,
      payload.body,
      payload.fromDeviceId,
    );
    const direction = peer.isOwnSibling
      ? ('inviato' as const)
      : ('ricevuto' as const);
    const shouldNotify = !suppressNotification && !peer.isOwnSibling;
    const alreadyExists = state.gruppi.perGruppo[
      payload.groupId
    ]?.messaggi.some(item => item.id === message.message_id);

    if (message.content !== undefined) {
      const contenuto = parseContenutoMessaggio(message.content);
      if (!contenuto) {
        dispatch(statoCrittograficoAggiornato());
        return;
      }
      if (contenuto.type === 'group.poll') {
        if (!alreadyExists) {
          dispatch(
            messaggioGruppoRicevuto({
              groupId: payload.groupId,
              messaggio: {
                id: message.message_id,
                direzione: direction,
                creatoIl: message.created_at,
                mittenteId: payload.fromId,
                mittenteNickname: peer.nickname,
                testo: contenuto.question,
                sondaggio: creaSondaggio(contenuto),
              },
            }),
          );
          if (shouldNotify) dispatch(notificaGruppoRichiesta(payload.groupId));
        }
        dispatch(statoCrittograficoAggiornato());
        return;
      }
      if (
        contenuto.type === 'chat.edit' ||
        contenuto.type === 'group.vote' ||
        contenuto.type === 'group.vote.clear'
      ) {
        const { groupId, fromId } = payload;
        const gruppo = state.gruppi.perGruppo[groupId];
        const index = gruppo.messaggi.findIndex(
          item => item.id === contenuto.targetMessageId,
        );
        const target = gruppo.messaggi[index];
        if (target) {
          const messaggio =
            contenuto.type === 'chat.edit'
              ? modificaTestoGruppo(
                  gruppo,
                  target,
                  fromId,
                  contenuto.text,
                  message.created_at,
                )
              : registraVoto(
                  target,
                  fromId,
                  contenuto.type === 'group.vote.clear'
                    ? { scelta: null, votatoIl: message.created_at }
                    : {
                        scelta: contenuto.option,
                        ...(contenuto.additionalOptions
                          ? { altreScelte: contenuto.additionalOptions }
                          : {}),
                        votatoIl: message.created_at,
                      },
                );
          if (messaggio)
            dispatch(
              messaggioAggiornato({
                index,
                op: { kind: 'messaggio.gruppo', groupId, messaggio },
              }),
            );
        }
        dispatch(statoCrittograficoAggiornato());
        return;
      }
      if (contenuto.type === 'chat.reply') {
        if (alreadyExists) {
          dispatch(statoCrittograficoAggiornato());
          return;
        }
        const ownId = ctx.ownIdFromState(state);
        const ownNickname =
          state.identitaLocale.stato === 'pronta'
            ? state.identitaLocale.identita.nickname
            : undefined;
        const messaggio = {
          id: message.message_id,
          mittenteId: payload.fromId,
          mittenteNickname: peer.nickname,
          direzione: direction,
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
        if (shouldNotify) {
          dispatch(
            isUtenteMenzionato(messaggio, ownId, ownNickname)
              ? notificaMenzioneGruppoRichiesta(payload.groupId)
              : notificaGruppoRichiesta(payload.groupId),
          );
        }
        return;
      }
      if (contenuto.type === 'chat.contact') {
        if (alreadyExists) {
          dispatch(statoCrittograficoAggiornato());
          return;
        }
        dispatch(
          messaggioGruppoRicevuto({
            groupId: payload.groupId,
            messaggio: {
              id: message.message_id,
              mittenteId: payload.fromId,
              mittenteNickname: peer.nickname,
              direzione: direction,
              testo: '',
              creatoIl: message.created_at,
              contattoCondiviso: {
                tacitusId: contenuto.tacitusId,
                nickname: contenuto.nickname,
              },
            },
          }),
        );
        if (shouldNotify) {
          dispatch(notificaGruppoRichiesta(payload.groupId));
        }
        return;
      }
      if (contenuto.type === 'chat.mention') {
        if (alreadyExists) {
          dispatch(statoCrittograficoAggiornato());
          return;
        }
        const ownId = ctx.ownIdFromState(state);
        const ownNickname =
          state.identitaLocale.stato === 'pronta'
            ? state.identitaLocale.identita.nickname
            : undefined;
        const messaggio = {
          id: message.message_id,
          mittenteId: payload.fromId,
          mittenteNickname: peer.nickname,
          direzione: direction,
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
        if (shouldNotify) {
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
        const vistaInTempoReale =
          ctx.ports.messageVisibility.isMessageVisibleInViewport(
            isActiveGroup,
            contenuto.targetMessageId,
          );
        dispatch(
          reazioneGruppoApplicata({
            groupId: payload.groupId,
            targetMessageId: contenuto.targetMessageId,
            autoreId: payload.fromId,
            emoji: contenuto.emoji,
            ricevuta: !peer.isOwnSibling,
            vistaInTempoReale,
          }),
        );
        if (
          targetMessage.direzione === 'inviato' &&
          contenuto.emoji !== null &&
          shouldNotify &&
          !vistaInTempoReale
        ) {
          dispatch(notificaGruppoRichiesta(payload.groupId));
        }
        return;
      }
      if (contenuto.type === 'chat.attachment') {
        dispatch(statoCrittograficoAggiornato());
        await ctx.ports.attachmentInbox?.riceviAllegato({
          scope: 'gruppo',
          scopeId: payload.groupId,
          fromId: payload.fromId,
          nickname: peer.nickname,
          manifest: contenuto,
          creatoIl: message.created_at,
          notify: shouldNotify,
        });
        return;
      }
      if (contenuto.type === 'chat.voice') {
        if (alreadyExists) {
          dispatch(statoCrittograficoAggiornato());
          return;
        }
        dispatch(
          messaggioGruppoRicevuto({
            groupId: payload.groupId,
            messaggio: {
              id: message.message_id,
              mittenteId: payload.fromId,
              mittenteNickname: peer.nickname,
              direzione: direction,
              testo: '',
              creatoIl: message.created_at,
              vocale: contenuto.vocale,
            },
          }),
        );
        if (shouldNotify) {
          dispatch(notificaGruppoRichiesta(payload.groupId));
        }
        return;
      }
      if (contenuto.type === 'chat.pin') {
        const latestState = getState() as RootState;
        const gruppo = latestState.gruppi.perGruppo[payload.groupId];
        const targetMessage = gruppo?.messaggi.find(
          item => item.id === contenuto.targetMessageId,
        );
        if (!targetMessage) {
          dispatch(statoCrittograficoAggiornato());
          return;
        }
        dispatch(
          messaggioGruppoFissatoApplicato({
            groupId: payload.groupId,
            targetMessageId: contenuto.targetMessageId,
            fissato: contenuto.pinned,
            fissatoIl: contenuto.pinnedAt,
            fissatoDa: payload.fromId,
          }),
        );
        dispatch(statoCrittograficoAggiornato());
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
          !shouldNotify,
          payload.fromDeviceId,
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
          !shouldNotify,
          payload.fromDeviceId,
        );
        return;
      }
      dispatch(statoCrittograficoAggiornato());
      return;
    }
    if (alreadyExists) {
      dispatch(statoCrittograficoAggiornato());
      return;
    }
    const ownId = ctx.ownIdFromState(state);
    const ownNickname =
      state.identitaLocale.stato === 'pronta'
        ? state.identitaLocale.identita.nickname
        : undefined;
    const messaggio = {
      id: message.message_id,
      mittenteId: payload.fromId,
      mittenteNickname: peer.nickname,
      direzione: direction,
      testo: message.text,
      creatoIl: message.created_at,
    };
    dispatch(
      messaggioGruppoRicevuto({
        groupId: payload.groupId,
        messaggio,
      }),
    );
    if (shouldNotify) {
      dispatch(
        isUtenteMenzionato(messaggio, ownId, ownNickname)
          ? notificaMenzioneGruppoRichiesta(payload.groupId)
          : notificaGruppoRichiesta(payload.groupId),
      );
    }
  } catch (reason) {
    if (reason instanceof ChiaveRicezioneGruppoAssenteError) {
      if (!ctx.isTokenCurrent(payload.groupId, token)) return;
      const deviceId = payload.fromDeviceId || LEGACY_DEVICE_ID;
      const key = `${payload.groupId}:${payload.fromId}:${deviceId}`;
      if ((ctx.pendingPairwiseTasks.get(key) ?? 0) > 0) return;
      const state = getState() as RootState;
      const verifiedPeer = ctx.isActiveVerifiedPeer(
        state,
        payload.groupId,
        payload.fromId,
        payload.fromDeviceId,
      );
      if (!verifiedPeer.ok) return;
      const isOnlineMemberDevice = isPeerDeviceOnlineInGroup(
        state,
        payload.groupId,
        payload.fromId,
        deviceId,
        verifiedPeer.isOwnSibling,
      );
      const isKnownSiblingDevice =
        verifiedPeer.isOwnSibling &&
        (state.dispositivi?.dispositivi ?? []).some(
          d => d.deviceId === deviceId,
        ) &&
        !(state.dispositivi?.revoche ?? []).some(
          r => r.targetDeviceId === deviceId,
        );
      const now = ctx.ports.clock();
      const lastHandshakeGrace = ctx.lastHandshakeGraceAt.get(key);
      const inHandshakeGrace =
        lastHandshakeGrace !== undefined &&
        now - lastHandshakeGrace < MISSING_KEY_REPAIR_COOLDOWN_MS;
      if ((isOnlineMemberDevice || isKnownSiblingDevice) && !inHandshakeGrace) {
        tryCooldownPairwiseRepair(
          ctx,
          payload.groupId,
          payload.fromId,
          payload.fromDeviceId,
          key,
          dispatch,
        );
      }
      return;
    }
    dispatch(erroreMostrato('Messaggio di gruppo ricevuto non valido.'));
  }
};

export const dispatchBufferedFrame = (
  ctx: GruppiListenerContext,
  frame: BufferedGroupFrame,
  dispatch: (action: UnknownAction) => unknown,
  getState: () => unknown,
  token: SyncToken,
  suppressNotification: boolean,
): void => {
  const { groupId, fromId, fromDeviceId } = frame.payload;
  if (frame.tipo === 'pairwise') {
    const key = `${groupId}:${fromId}:${fromDeviceId || LEGACY_DEVICE_ID}`;
    ctx.pendingPairwiseTasks.set(
      key,
      (ctx.pendingPairwiseTasks.get(key) ?? 0) + 1,
    );
    void ctx.enqueuePeerTask(groupId, fromId, fromDeviceId, async () => {
      try {
        await processPairwise(
          ctx,
          frame.payload,
          dispatch,
          getState,
          token,
          suppressNotification,
        );
      } finally {
        const remaining = (ctx.pendingPairwiseTasks.get(key) ?? 1) - 1;
        if (remaining > 0) {
          ctx.pendingPairwiseTasks.set(key, remaining);
        } else {
          ctx.pendingPairwiseTasks.delete(key);
        }
      }
    });
    return;
  }
  void ctx.enqueuePeerTask(groupId, fromId, fromDeviceId, () =>
    processGroupMessage(
      ctx,
      frame.payload,
      dispatch,
      getState,
      token,
      suppressNotification,
    ),
  );
};

export const scheduleGroupFrame = (
  ctx: GruppiListenerContext,
  frame: BufferedGroupFrame,
  dispatch: (action: UnknownAction) => unknown,
  getState: () => unknown,
): void => {
  const { groupId } = frame.payload;
  if (ctx.pendingReconnectSync.has(groupId)) {
    const queue = ctx.pendingReconnectFrames.get(groupId) ?? [];
    queue.push(frame);
    ctx.pendingReconnectFrames.set(groupId, queue);
    return;
  }
  dispatchBufferedFrame(
    ctx,
    frame,
    dispatch,
    getState,
    ctx.captureToken(groupId),
    ctx.isDrainingOfflineQueue(),
  );
};

export const registerGroupMessageListeners = (
  startListening: StartListening,
  ctx: GruppiListenerContext,
): void => {
  registerModificheGruppo(startListening, ctx);
  startListening({
    actionCreator: pairwiseGruppoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      scheduleGroupFrame(
        ctx,
        { tipo: 'pairwise', payload },
        dispatch,
        getState,
      );
    },
  });

  const invioTesto = isAnyOf(
    invioMessaggioGruppoRichiesto,
    inoltroTestoGruppoRichiesto,
  );
  startListening({
    matcher: invioTesto,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const groupId = typeof payload === 'string' ? payload : payload.groupId;
        const state = getState() as RootState;
        const gruppo = ctx.requireActiveGroup(state, groupId);
        const testo = (
          typeof payload === 'string' ? gruppo.bozza : payload.testo
        ).trim();
        if (!testo) return;
        if (testo.length > MAX_MESSAGE_LENGTH) {
          throw new Error('Il messaggio supera il limite consentito.');
        }
        const creatoIl = ctx.ports.clock();
        const messageId = generaMessaggioId();
        const rispostaA =
          typeof payload === 'string' ? gruppo.rispostaInCorso : undefined;
        const identita =
          state.identitaLocale?.stato === 'pronta'
            ? state.identitaLocale.identita
            : requireIdentity(ctx.ports);
        const menzioni = estraiMenzioniGruppo(
          testo,
          gruppo.membri,
          identita.tacitusId,
        );
        const canSend = canDeliverGroupNow(ctx, state, groupId);

        if (!verificaCapienzaOutbox(state.outbox, messageId, dispatch)) return;
        dispatch(
          messaggioGruppoInviato({
            groupId,
            ...(typeof payload !== 'string' ? { conservaBozza: true } : {}),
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

        if (state.outbox !== undefined) {
          dispatch(
            outboxAccodata({
              id: messageId,
              kind: 'gruppo.messaggio',
              groupId,
              testo,
              creatoIl,
              ...(rispostaA ? { rispostaA } : {}),
              ...(menzioni.length > 0 ? { menzioni } : {}),
            }),
          );
          if (canSend) flushGroupOutbox(ctx, groupId, getState, dispatch);
        } else if (canSend) {
          try {
            encryptAndSendGroupMessage(
              ctx,
              groupId,
              messageId,
              testo,
              creatoIl,
              rispostaA,
              menzioni,
            );
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            dispatch(
              messaggioGruppoNonInviato({
                groupId,
                messageId,
                testo,
                ...(rispostaA ? { rispostaA } : {}),
              }),
            );
            dispatch(
              erroreMostrato(
                reason instanceof Error
                  ? reason.message
                  : 'Invio non riuscito.',
              ),
            );
          }
        } else {
          dispatch(
            messaggioGruppoNonInviato({
              groupId,
              messageId,
              testo,
              ...(rispostaA ? { rispostaA } : {}),
            }),
          );
        }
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
        ctx.requireActiveGroup(state, payload.groupId);
        const creatoIl = ctx.ports.clock();
        const messageId = generaMessaggioId();
        const identita = requireIdentity(ctx.ports);
        const canSend = canDeliverGroupNow(ctx, state, payload.groupId);

        if (!verificaCapienzaOutbox(state.outbox, messageId, dispatch)) return;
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

        if (state.outbox !== undefined) {
          dispatch(
            outboxAccodata({
              id: messageId,
              kind: 'gruppo.messaggio',
              groupId: payload.groupId,
              testo: '',
              creatoIl,
              contattoCondiviso: payload.contatto,
            }),
          );
          if (canSend)
            flushGroupOutbox(ctx, payload.groupId, getState, dispatch);
        } else if (canSend) {
          try {
            encryptAndSendGroupMessage(
              ctx,
              payload.groupId,
              messageId,
              '',
              creatoIl,
              undefined,
              undefined,
              payload.contatto,
            );
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            dispatch(
              messaggioGruppoNonInviato({
                groupId: payload.groupId,
                messageId,
                testo: '',
              }),
            );
            dispatch(
              erroreMostrato(
                reason instanceof Error
                  ? reason.message
                  : 'Condivisione contatto non riuscita.',
              ),
            );
          }
        } else {
          dispatch(
            messaggioGruppoNonInviato({
              groupId: payload.groupId,
              messageId,
              testo: '',
            }),
          );
        }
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
    actionCreator: messaggioVocaleGruppoRichiesto,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const vocale = parseMessaggioVocale(payload.vocale);
        if (!vocale) {
          throw new Error('Messaggio vocale non valido.');
        }
        const state = getState() as RootState;
        ctx.requireActiveGroup(state, payload.groupId);
        const creatoIl = payload.creatoIl ?? ctx.ports.clock();
        const messageId = payload.messageId ?? generaMessaggioId();
        const identita = requireIdentity(ctx.ports);
        const canSend = canDeliverGroupNow(ctx, state, payload.groupId);

        if (!verificaCapienzaOutbox(state.outbox, messageId, dispatch)) return;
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
              vocale,
            },
          }),
        );

        if (state.outbox !== undefined) {
          dispatch(
            outboxAccodata({
              id: messageId,
              kind: 'gruppo.vocale',
              groupId: payload.groupId,
              vocale,
              creatoIl,
            }),
          );
          if (canSend)
            flushGroupOutbox(ctx, payload.groupId, getState, dispatch);
        } else if (canSend) {
          try {
            encryptAndSendGroupMessage(
              ctx,
              payload.groupId,
              messageId,
              '',
              creatoIl,
              undefined,
              undefined,
              undefined,
              vocale,
            );
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            dispatch(
              messaggioGruppoNonInviato({
                groupId: payload.groupId,
                messageId,
                testo: '',
              }),
            );
            dispatch(
              erroreMostrato(
                reason instanceof Error
                  ? reason.message
                  : 'Invio messaggio vocale non riuscito.',
              ),
            );
          }
        } else {
          dispatch(
            messaggioGruppoNonInviato({
              groupId: payload.groupId,
              messageId,
              testo: '',
            }),
          );
        }
      } catch (reason) {
        dispatch(
          erroreMostrato(
            reason instanceof Error
              ? reason.message
              : 'Invio messaggio vocale non riuscito.',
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
        const gruppo = ctx.requireActiveGroup(state, groupId);
        const target = gruppo.messaggi.find(
          messaggio => messaggio.id === targetMessageId,
        );
        if (!target) return;
        const ownId = ctx.ownIdFromState(state);
        const previousEmoji = target.reazioni?.[ownId] ?? null;
        const canSend = canDeliverGroupNow(ctx, state, groupId);
        const nowMs = ctx.ports.clock();

        if (
          !verificaCapienzaOutbox(
            state.outbox,
            `react-group:${groupId}:${targetMessageId}`,
            dispatch,
          )
        )
          return;
        dispatch(
          reazioneGruppoApplicata({
            groupId,
            targetMessageId,
            autoreId: ownId,
            emoji,
            ricevuta: false,
          }),
        );

        if (canSend) {
          try {
            const content = serializeContenutoMessaggio({
              type: 'chat.reaction',
              targetMessageId,
              emoji,
            });
            const body = ctx.sessioniGruppo.cifraContenuto(
              groupId,
              content,
              nowMs,
              generaMessaggioId(),
            );
            const richiesta = ctx
              .relayAttivo()
              .inviaMessaggioGruppo(groupId, body);
            if (typeof richiesta === 'string') {
              ctx.pendingGroupReactions.set(richiesta, {
                groupId,
                targetMessageId,
                autoreId: ownId,
                previousEmoji,
              });
            }
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            if (state.outbox !== undefined) {
              dispatch(
                outboxAccodata({
                  id: `react-group:${groupId}:${targetMessageId}`,
                  kind: 'gruppo.reazione',
                  groupId,
                  messageId: targetMessageId,
                  emoji,
                  creatoIl: nowMs,
                }),
              );
            } else {
              dispatch(
                reazioneGruppoApplicata({
                  groupId,
                  targetMessageId,
                  autoreId: ownId,
                  emoji: previousEmoji,
                  ricevuta: false,
                }),
              );
              dispatch(
                erroreMostrato(
                  reason instanceof Error
                    ? reason.message
                    : 'Invio non riuscito.',
                ),
              );
            }
          }
        } else if (state.outbox !== undefined) {
          dispatch(
            outboxAccodata({
              id: `react-group:${groupId}:${targetMessageId}`,
              kind: 'gruppo.reazione',
              groupId,
              messageId: targetMessageId,
              emoji,
              creatoIl: nowMs,
            }),
          );
        } else {
          dispatch(
            reazioneGruppoApplicata({
              groupId,
              targetMessageId,
              autoreId: ownId,
              emoji: previousEmoji,
              ricevuta: false,
            }),
          );
        }
      } catch (reason) {
        dispatch(
          erroreMostrato(
            reason instanceof Error ? reason.message : 'Invio non riuscito.',
          ),
        );
      }
    },
  });

  const rollbackGroupPin = (
    dispatch: (action: UnknownAction) => unknown,
    groupId: ReturnType<
      typeof messaggioGruppoFissatoRichiesto
    >['payload']['groupId'],
    targetMessageId: string,
    ownId: TacitusId,
    previousEntry: MessaggioFissato | undefined,
    evictedEntry: MessaggioFissato | undefined,
  ) => {
    dispatch(
      messaggioGruppoFissatoApplicato({
        groupId,
        targetMessageId,
        fissato: previousEntry !== undefined,
        fissatoIl: previousEntry?.fissatoIl ?? 0,
        fissatoDa: previousEntry?.fissatoDa ?? ownId,
      }),
    );
    if (evictedEntry) {
      dispatch(
        messaggioGruppoFissatoApplicato({
          groupId,
          targetMessageId: evictedEntry.messageId,
          fissato: true,
          fissatoIl: evictedEntry.fissatoIl,
          fissatoDa: evictedEntry.fissatoDa,
        }),
      );
    }
  };

  startListening({
    actionCreator: messaggioGruppoFissatoRichiesto,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const { fissato, groupId, targetMessageId } = payload;
        if (!isValidPinTargetMessageId(targetMessageId)) {
          throw new Error('Messaggio da fissare non valido.');
        }
        const state = getState() as RootState;
        const gruppo = ctx.requireActiveGroup(state, groupId);
        const target = gruppo.messaggi.find(
          messaggio => messaggio.id === targetMessageId,
        );
        if (!target) return;
        const ownId = ctx.ownIdFromState(state);
        const existingPins = gruppo.messaggiFissati ?? [];
        const previousEntry = existingPins.find(
          entry => entry.messageId === targetMessageId,
        );
        const evictedEntry =
          fissato &&
          !previousEntry &&
          existingPins.length >= MAX_PINNED_MESSAGES_PER_CHAT
            ? existingPins[0]
            : undefined;
        const canSend = canDeliverGroupNow(ctx, state, groupId);
        const nowMs = ctx.ports.clock();

        if (
          !verificaCapienzaOutbox(
            state.outbox,
            `pin-group:${groupId}:${targetMessageId}`,
            dispatch,
          )
        )
          return;
        dispatch(
          messaggioGruppoFissatoApplicato({
            groupId,
            targetMessageId,
            fissato,
            fissatoIl: nowMs,
            fissatoDa: ownId,
          }),
        );

        if (canSend) {
          try {
            const content = serializeContenutoMessaggio({
              type: 'chat.pin',
              targetMessageId,
              pinned: fissato,
              pinnedAt: nowMs,
            });
            const body = ctx.sessioniGruppo.cifraContenuto(
              groupId,
              content,
              nowMs,
              generaMessaggioId(),
            );
            const richiesta = ctx
              .relayAttivo()
              .inviaMessaggioGruppo(groupId, body);
            if (typeof richiesta === 'string') {
              ctx.pendingGroupPins.set(richiesta, {
                groupId,
                targetMessageId,
                ownId,
                previousEntry,
                evictedEntry,
              });
            }
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            if (state.outbox !== undefined) {
              dispatch(
                outboxAccodata({
                  id: `pin-group:${groupId}:${targetMessageId}`,
                  kind: 'gruppo.pin',
                  groupId,
                  messageId: targetMessageId,
                  pinned: fissato,
                  pinnedAt: nowMs,
                  creatoIl: nowMs,
                }),
              );
            } else {
              rollbackGroupPin(
                dispatch,
                groupId,
                targetMessageId,
                ownId,
                previousEntry,
                evictedEntry,
              );
              dispatch(
                erroreMostrato(
                  reason instanceof Error
                    ? reason.message
                    : 'Invio non riuscito.',
                ),
              );
            }
          }
        } else if (state.outbox !== undefined) {
          dispatch(
            outboxAccodata({
              id: `pin-group:${groupId}:${targetMessageId}`,
              kind: 'gruppo.pin',
              groupId,
              messageId: targetMessageId,
              pinned: fissato,
              pinnedAt: nowMs,
              creatoIl: nowMs,
            }),
          );
        } else {
          rollbackGroupPin(
            dispatch,
            groupId,
            targetMessageId,
            ownId,
            previousEntry,
            evictedEntry,
          );
        }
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
    effect: ({ payload: richiesta }, { getState, dispatch }) => {
      ctx.aggiornamenti.conclusa(richiesta, true, getState(), dispatch);
      const item = ctx.pendingGroupSent.get(richiesta);
      ctx.pendingGroupSent.delete(richiesta);
      if (item && getState().outbox) dispatch(outboxRimossa(item.messageId));
      ctx.pendingGroupReactions.delete(richiesta);
      ctx.pendingGroupPins.delete(richiesta);
    },
  });

  startListening({
    actionCreator: erroreMessaggioGruppoRelayRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      const aggiornamento = ctx.aggiornamenti.conclusa(
        payload.richiesta,
        false,
        getState(),
        dispatch,
      );
      if (
        aggiornamento &&
        'groupId' in aggiornamento &&
        erroreConsegnaTemporaneo(payload.codice)
      ) {
        const { groupId } = aggiornamento;
        ctx.ritenti.pianifica(groupId, aggiornamento, getState, () =>
          flushGroupOutbox(ctx, groupId, getState, dispatch),
        );
        return;
      }
      const item = ctx.pendingGroupSent.get(payload.richiesta);
      ctx.pendingGroupSent.delete(payload.richiesta);
      if (item) {
        const queued = getState().outbox?.items.find(
          entry => entry.id === item.messageId,
        );
        if (queued && erroreConsegnaTemporaneo(payload.codice)) {
          ctx.ritenti.pianifica(item.groupId, queued, getState, () =>
            flushGroupOutbox(ctx, item.groupId, getState, dispatch),
          );
          return;
        }
        if (queued) dispatch(outboxRimossa(item.messageId));
        dispatch(messaggioGruppoNonInviato(item));
      }
      const reaction = ctx.pendingGroupReactions.get(payload.richiesta);
      ctx.pendingGroupReactions.delete(payload.richiesta);
      if (reaction) {
        let superseded = false;
        for (const other of ctx.pendingGroupReactions.values()) {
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
      const pin = ctx.pendingGroupPins.get(payload.richiesta);
      ctx.pendingGroupPins.delete(payload.richiesta);
      if (pin) {
        let superseded = false;
        for (const other of ctx.pendingGroupPins.values()) {
          if (
            other.groupId === pin.groupId &&
            other.targetMessageId === pin.targetMessageId
          ) {
            other.previousEntry = pin.previousEntry;
            other.evictedEntry = pin.evictedEntry;
            superseded = true;
            break;
          }
        }
        if (!superseded) {
          rollbackGroupPin(
            dispatch,
            pin.groupId,
            pin.targetMessageId,
            pin.ownId,
            pin.previousEntry,
            pin.evictedEntry,
          );
        }
      }
    },
  });

  startListening({
    actionCreator: messaggioGruppoCifratoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      scheduleGroupFrame(
        ctx,
        { tipo: 'messaggio', payload },
        dispatch,
        getState,
      );
    },
  });
};

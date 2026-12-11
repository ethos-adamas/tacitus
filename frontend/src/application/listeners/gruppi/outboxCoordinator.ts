import type { UnknownAction } from '@reduxjs/toolkit';
import type { GroupId } from '../../../domain/gruppi';
import type { RiferimentoRisposta } from '../../../domain/messaggi';
import type { TacitusId } from '../../../domain/tacitusId';
import { serializeContenutoMessaggio } from '../../../infrastructure/messaging/contenutiMessaggio';
import { generaMessaggioId } from '../../../infrastructure/secure-session/sessioniSicure';
import {
  sessioniGruppoRipristinate,
  statoCrittograficoAggiornato,
} from '../../store/eventi';
import { prontezzaGruppoCambiata } from '../../store/gruppiSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { outboxRimossa } from '../../store/outboxSlice';
import type { RootState } from '../../store/store';
import type { GruppiListenerContext } from './shared';

export const canDeliverGroupNow = (
  ctx: GruppiListenerContext,
  state: RootState,
  groupId: GroupId,
): boolean => {
  if (
    state.connessioneRelay !== undefined &&
    state.connessioneRelay !== 'online'
  ) {
    return false;
  }
  if (ctx.pendingReconnectSync.has(groupId)) return false;
  const gruppo = state.gruppi.perGruppo[groupId];
  if (!gruppo || gruppo.stato !== 'attivo') return false;
  return (
    state.gruppi.prontiPerGruppo[groupId] === true ||
    ctx.sessioniGruppo.pronto(groupId)
  );
};

export const encryptAndSendGroupMessage = (
  ctx: GruppiListenerContext,
  groupId: GroupId,
  messageId: string,
  testo: string,
  creatoIl: number,
  rispostaA?: RiferimentoRisposta,
  menzioni?: TacitusId[],
  contattoCondiviso?: { tacitusId: TacitusId; nickname: string },
): void => {
  const body = contattoCondiviso
    ? ctx.sessioniGruppo.cifraContenuto(
        groupId,
        serializeContenutoMessaggio({
          type: 'chat.contact',
          tacitusId: contattoCondiviso.tacitusId,
          nickname: contattoCondiviso.nickname,
        }),
        creatoIl,
        messageId,
      )
    : rispostaA
      ? ctx.sessioniGruppo.cifraContenuto(
          groupId,
          serializeContenutoMessaggio({
            type: 'chat.reply',
            text: testo,
            replyTo: rispostaA,
            ...(menzioni && menzioni.length > 0 ? { mentions: menzioni } : {}),
          }),
          creatoIl,
          messageId,
        )
      : menzioni && menzioni.length > 0
        ? ctx.sessioniGruppo.cifraContenuto(
            groupId,
            serializeContenutoMessaggio({
              type: 'chat.mention',
              text: testo,
              mentions: menzioni,
            }),
            creatoIl,
            messageId,
          )
        : ctx.sessioniGruppo.cifraMessaggio(
            groupId,
            testo,
            creatoIl,
            messageId,
          );
  const richiesta = ctx.relayAttivo().inviaMessaggioGruppo(groupId, body);
  if (typeof richiesta === 'string') {
    ctx.pendingGroupSent.set(richiesta, {
      groupId,
      messageId,
      testo,
      ...(rispostaA ? { rispostaA } : {}),
    });
  }
};

export const flushGroupOutbox = (
  ctx: GruppiListenerContext,
  groupId: GroupId,
  getState: () => unknown,
  dispatch: (action: UnknownAction) => unknown,
): void => {
  const state = getState() as RootState;
  const outboxItems = state.outbox?.items;
  if (!outboxItems?.length) return;
  if (!canDeliverGroupNow(ctx, state, groupId)) return;
  let sentAny = false;
  for (const item of outboxItems) {
    if (item.kind === 'gruppo.messaggio' && item.groupId === groupId) {
      try {
        encryptAndSendGroupMessage(
          ctx,
          groupId,
          item.id,
          item.testo,
          item.creatoIl,
          item.rispostaA,
          item.menzioni,
          item.contattoCondiviso,
        );
        dispatch(outboxRimossa(item.id));
        sentAny = true;
      } catch {
        break;
      }
    } else if (item.kind === 'gruppo.reazione' && item.groupId === groupId) {
      try {
        const latestState = getState() as RootState;
        const ownId = ctx.ownIdFromState(latestState);
        const gruppo = latestState.gruppi.perGruppo[groupId];
        const target = gruppo?.messaggi.find(m => m.id === item.messageId);
        if (!target) {
          dispatch(outboxRimossa(item.id));
          continue;
        }
        const content = serializeContenutoMessaggio({
          type: 'chat.reaction',
          targetMessageId: item.messageId,
          emoji: item.emoji,
        });
        const body = ctx.sessioniGruppo.cifraContenuto(
          groupId,
          content,
          item.creatoIl,
          generaMessaggioId(),
        );
        const richiesta = ctx.relayAttivo().inviaMessaggioGruppo(groupId, body);
        if (typeof richiesta === 'string') {
          ctx.pendingGroupReactions.set(richiesta, {
            groupId,
            targetMessageId: item.messageId,
            autoreId: ownId,
            previousEmoji: target.reazioni?.[ownId] ?? null,
          });
        }
        dispatch(outboxRimossa(item.id));
        sentAny = true;
      } catch {
        break;
      }
    }
  }
  if (sentAny) {
    dispatch(statoCrittograficoAggiornato());
  }
};

export const registerGroupOutboxListeners = (
  startListening: StartListening,
  ctx: GruppiListenerContext,
): void => {
  startListening({
    actionCreator: prontezzaGruppoCambiata,
    effect: ({ payload }, { dispatch, getState }) => {
      if (payload.pronto) {
        flushGroupOutbox(ctx, payload.groupId, getState, dispatch);
      }
    },
  });

  startListening({
    actionCreator: sessioniGruppoRipristinate,
    effect: ({ payload: groupIds }, { dispatch, getState }) => {
      for (const groupId of groupIds) {
        flushGroupOutbox(ctx, groupId, getState, dispatch);
      }
    },
  });
};

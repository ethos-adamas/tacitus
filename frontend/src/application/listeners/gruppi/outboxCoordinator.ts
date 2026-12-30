import type { UnknownAction } from '@reduxjs/toolkit';
import type { GroupId, MessaggioGruppo } from '../../../domain/gruppi';
import { isEditableMessage } from '../../../domain/messaggi';
import type { AggiornamentoInAttesa } from '../../../domain/persistenza';
import type {
  MessaggioFissato,
  MessaggioVocale,
  RiferimentoRisposta,
} from '../../../domain/messaggi';
import type { TacitusId } from '../../../domain/tacitusId';
import {
  serializeContenutoMessaggio,
  type ContenutoMessaggio,
} from '../../../infrastructure/messaging/contenutiMessaggio';
import { generaMessaggioId } from '../../../infrastructure/secure-session/sessioniSicure';
import {
  messaggioGruppoFissatoRichiesto,
  sessioniGruppoRipristinate,
  statoCrittograficoAggiornato,
} from '../../store/eventi';
import { prontezzaGruppoCambiata } from '../../store/gruppiSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { outboxAccodata, outboxRimossa } from '../../store/outboxSlice';
import type { RootState } from '../../store/rootReducer';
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
  vocale?: MessaggioVocale,
): void => {
  const body = vocale
    ? ctx.sessioniGruppo.cifraContenuto(
        groupId,
        serializeContenutoMessaggio({
          type: 'chat.voice',
          vocale,
        }),
        creatoIl,
        messageId,
      )
    : contattoCondiviso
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
              ...(menzioni && menzioni.length > 0
                ? { mentions: menzioni }
                : {}),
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

const contenutoAggiornamento = (
  item: AggiornamentoInAttesa,
  target: MessaggioGruppo,
  ownId: TacitusId,
): ContenutoMessaggio | undefined => {
  if (item.kind === 'gruppo.voto') {
    if (target.sondaggio?.ritiri?.[ownId] === item.creatoIl) {
      return { type: 'group.vote.clear', targetMessageId: target.id };
    }
    const voto = target.sondaggio?.voti[ownId];
    if (voto?.votatoIl !== item.creatoIl) return undefined;
    return {
      type: 'group.vote',
      targetMessageId: target.id,
      option: voto.scelta,
      ...(voto.altreScelte ? { additionalOptions: voto.altreScelte } : {}),
    };
  }
  if (target.mittenteId !== ownId || target.direzione !== 'inviato')
    return undefined;
  if (item.kind === 'gruppo.sondaggio' && target.sondaggio) {
    return {
      type: 'group.poll',
      question: target.testo,
      options: target.sondaggio.opzioni,
      ...(target.sondaggio.multipla ? { multiple: true } : {}),
    };
  }
  if (
    item.kind === 'gruppo.modifica' &&
    isEditableMessage(target) &&
    target.modificatoIl === item.creatoIl
  ) {
    return {
      type: 'chat.edit',
      targetMessageId: target.id,
      text: target.testo,
    };
  }
  return undefined;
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
  const pendingIds = new Set(
    Array.from(ctx.pendingGroupSent.values(), item => item.messageId),
  );
  let sentAny = false;
  for (const item of outboxItems) {
    if (
      (item.kind === 'gruppo.modifica' ||
        item.kind === 'gruppo.sondaggio' ||
        item.kind === 'gruppo.voto') &&
      item.groupId === groupId
    ) {
      if (ctx.aggiornamenti.inCorso(item)) continue;
      const gruppo = state.gruppi.perGruppo[groupId];
      const ownId = ctx.ownIdFromState(state);
      const target = gruppo.messaggi.find(m => m.id === item.messageId);
      const content =
        target &&
        gruppo.membri[ownId] &&
        contenutoAggiornamento(item, target, ownId);
      if (!content) {
        dispatch(outboxRimossa(item.id));
        continue;
      }
      try {
        const body = ctx.sessioniGruppo.cifraContenuto(
          groupId,
          serializeContenutoMessaggio(content),
          item.creatoIl,
          item.kind === 'gruppo.sondaggio'
            ? item.messageId
            : generaMessaggioId(),
        );
        const richiesta = ctx.relayAttivo().inviaMessaggioGruppo(groupId, body);
        ctx.aggiornamenti.inviata(
          item,
          typeof richiesta === 'string' ? [richiesta] : [],
        );
        sentAny = true;
      } catch {
        break;
      }
    } else if (item.kind === 'gruppo.messaggio' && item.groupId === groupId) {
      if (pendingIds.has(item.id)) continue;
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
    } else if (item.kind === 'gruppo.pin' && item.groupId === groupId) {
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
          type: 'chat.pin',
          targetMessageId: item.messageId,
          pinned: item.pinned,
          pinnedAt: item.pinnedAt,
        });
        const body = ctx.sessioniGruppo.cifraContenuto(
          groupId,
          content,
          item.creatoIl,
          generaMessaggioId(),
        );
        const richiesta = ctx.relayAttivo().inviaMessaggioGruppo(groupId, body);
        if (typeof richiesta === 'string') {
          const previousEntry: MessaggioFissato | undefined =
            item.previousPinned === null
              ? undefined
              : item.previousPinned !== undefined
                ? {
                    messageId: item.messageId,
                    fissatoIl: item.previousPinned.fissatoIl,
                    fissatoDa: item.previousPinned.fissatoDa,
                  }
                : item.pinned
                  ? undefined
                  : {
                      messageId: item.messageId,
                      fissatoIl: item.creatoIl,
                      fissatoDa: ownId,
                    };
          ctx.pendingGroupPins.set(richiesta, {
            groupId,
            targetMessageId: item.messageId,
            ownId,
            previousEntry,
            evictedEntry: undefined,
          });
        }
        dispatch(outboxRimossa(item.id));
        sentAny = true;
      } catch {
        break;
      }
    } else if (item.kind === 'gruppo.vocale' && item.groupId === groupId) {
      if (pendingIds.has(item.id)) continue;
      try {
        encryptAndSendGroupMessage(
          ctx,
          groupId,
          item.id,
          '',
          item.creatoIl,
          undefined,
          undefined,
          undefined,
          item.vocale,
        );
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
  type CapturedPreviousPin = {
    value: { fissatoIl: number; fissatoDa: TacitusId } | null;
    token: number;
  };
  const capturedPreviousPins = new Map<string, CapturedPreviousPin>();
  let nextCaptureToken = 0;

  startListening({
    actionCreator: messaggioGruppoFissatoRichiesto,
    effect: ({ payload }, { getState }) => {
      const { groupId, targetMessageId } = payload;
      const state = getState() as RootState;
      const gruppo = state.gruppi.perGruppo[groupId];
      if (!gruppo || gruppo.stato !== 'attivo') return;
      const outboxId = `pin-group:${groupId}:${targetMessageId}`;
      const existingQueued = state.outbox?.items.find(
        item => item.kind === 'gruppo.pin' && item.id === outboxId,
      );
      const previousEntry = gruppo.messaggiFissati?.find(
        entry => entry.messageId === targetMessageId,
      );
      const value: { fissatoIl: number; fissatoDa: TacitusId } | null =
        existingQueued?.kind === 'gruppo.pin' &&
        existingQueued.previousPinned !== undefined
          ? existingQueued.previousPinned
          : previousEntry
            ? {
                fissatoIl: previousEntry.fissatoIl,
                fissatoDa: previousEntry.fissatoDa,
              }
            : null;
      const token = ++nextCaptureToken;
      capturedPreviousPins.set(outboxId, { value, token });
      queueMicrotask(() => {
        if (capturedPreviousPins.get(outboxId)?.token === token) {
          capturedPreviousPins.delete(outboxId);
        }
      });
    },
  });

  startListening({
    actionCreator: outboxAccodata,
    effect: ({ payload }, { dispatch }) => {
      if (
        payload.kind !== 'gruppo.pin' ||
        payload.previousPinned !== undefined
      ) {
        return;
      }
      const captured = capturedPreviousPins.get(payload.id);
      if (!captured) return;
      capturedPreviousPins.delete(payload.id);
      dispatch(
        outboxAccodata({
          ...payload,
          previousPinned: captured.value,
        }),
      );
    },
  });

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

import {
  isEditableMessage,
  MAX_MESSAGE_LENGTH,
} from '../../../domain/messaggi';
import {
  modificaTestoGruppo,
  registraVoto,
} from '../../../domain/modificheGruppo';
import { parseSondaggio } from '../../../domain/sondaggi';
import { generaMessaggioId } from '../../../infrastructure/secure-session/sessioniSicure';
import { messaggioGruppoInviato } from '../../store/eventi';
import type { StartListening } from '../../store/listenerMiddleware';
import {
  messaggioAggiornato,
  modificaRichiesta,
  sondaggioRichiesto,
  votoRichiesto,
} from '../../store/modifiche';
import {
  outboxAccodata,
  verificaCapienzaOutbox,
} from '../../store/outboxSlice';
import { flushGroupOutbox } from './outboxCoordinator';
import type { GruppiListenerContext } from './shared';

export const registerModificheGruppo = (
  startListening: StartListening,
  ctx: GruppiListenerContext,
): void => {
  startListening({
    actionCreator: sondaggioRichiesto,
    effect: ({ payload }, { dispatch, getState }) => {
      const { groupId } = payload;
      const state = getState();
      const gruppo = state.gruppi.perGruppo[groupId];
      const ownId = ctx.ownIdFromState(state);
      const membro = gruppo?.membri[ownId];
      if (!membro || gruppo.stato !== 'attivo') return;
      const poll = parseSondaggio(payload.question, payload.options);
      if (!poll) return;
      const id = generaMessaggioId();
      if (!verificaCapienzaOutbox(state.outbox, id, dispatch)) return;
      const creatoIl = ctx.ports.clock();
      dispatch(
        messaggioGruppoInviato({
          groupId,
          messaggio: {
            id,
            creatoIl,
            direzione: 'inviato',
            mittenteId: ownId,
            mittenteNickname: membro.nickname,
            testo: poll.question,
            sondaggio: { opzioni: poll.options, voti: {} },
          },
        }),
      );
      dispatch(
        outboxAccodata({
          id,
          groupId,
          kind: 'gruppo.sondaggio',
          messageId: id,
          creatoIl,
        }),
      );
      flushGroupOutbox(ctx, groupId, getState, dispatch);
    },
  });

  startListening({
    actionCreator: votoRichiesto,
    effect: (
      { payload: { groupId, messageId, scelta } },
      { dispatch, getState },
    ) => {
      const state = getState();
      const gruppo = state.gruppi.perGruppo[groupId];
      const ownId = ctx.ownIdFromState(state);
      if (gruppo?.stato !== 'attivo' || !gruppo.membri[ownId]) return;
      const index = gruppo.messaggi.findIndex(item => item.id === messageId);
      const target = gruppo.messaggi[index];
      if (!target?.sondaggio) return;
      const previous = target.sondaggio.voti[ownId];
      if (previous?.scelta === scelta) return;
      const votatoIl = Math.max(
        ctx.ports.clock(),
        (previous?.votatoIl ?? 0) + 1,
      );
      const messaggio = registraVoto(target, ownId, { scelta, votatoIl });
      if (!messaggio) return;
      const outboxId = `vote:${groupId}:${messageId}`;
      if (!verificaCapienzaOutbox(state.outbox, outboxId, dispatch)) return;
      dispatch(
        messaggioAggiornato({
          index,
          op: { kind: 'messaggio.gruppo', groupId, messaggio },
        }),
      );
      dispatch(
        outboxAccodata({
          kind: 'gruppo.voto',
          id: outboxId,
          groupId,
          messageId,
          creatoIl: votatoIl,
        }),
      );
      flushGroupOutbox(ctx, groupId, getState, dispatch);
    },
  });

  startListening({
    actionCreator: modificaRichiesta,
    effect: (
      { payload: { target, messageId, testo } },
      { dispatch, getState },
    ) => {
      if (target.scope !== 'gruppo') return;
      const { groupId } = target;
      const state = getState();
      const gruppo = state.gruppi.perGruppo[groupId];
      const ownId = ctx.ownIdFromState(state);
      if (gruppo?.stato !== 'attivo' || !gruppo.membri[ownId]) return;
      const index = gruppo.messaggi.findIndex(item => item.id === messageId);
      const original = gruppo.messaggi[index];
      const text = testo.trim();
      if (
        !original ||
        !isEditableMessage(original) ||
        !text ||
        text === original.testo ||
        text.length > MAX_MESSAGE_LENGTH
      )
        return;
      const modificatoIl = Math.max(
        ctx.ports.clock(),
        (original.modificatoIl ?? 0) + 1,
      );
      const messaggio = modificaTestoGruppo(
        gruppo,
        original,
        ownId,
        text,
        modificatoIl,
      );
      if (!messaggio) return;
      const outboxId = `edit-group:${groupId}:${messageId}`;
      if (!verificaCapienzaOutbox(state.outbox, outboxId, dispatch)) return;
      dispatch(
        messaggioAggiornato({
          index,
          op: { kind: 'messaggio.gruppo', groupId, messaggio },
        }),
      );
      dispatch(
        outboxAccodata({
          kind: 'gruppo.modifica',
          id: outboxId,
          groupId,
          messageId,
          creatoIl: modificatoIl,
        }),
      );
      flushGroupOutbox(ctx, groupId, getState, dispatch);
    },
  });
};

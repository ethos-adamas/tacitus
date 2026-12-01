import {
  IdentityDocument,
  reconnectReceiptPayload,
  verifyReconnectReceipt,
} from '../../generated/tacitus_protocol';
import { riceviAlbum } from '../album/trasferimentiAlbum';
import { riceviFrameFileContatto } from '../files/trasferimentiFile';
import {
  codaDrenata,
  contattoBloccato,
  contattoRimosso,
  erroreMessaggioRelayRicevuto,
  invioContattoCondivisoRemotoDispositivoRichiesto,
  invioContattoCondivisoRichiesto,
  invioMessaggioRichiesto,
  invioRemotoDispositivoRichiesto,
  messaggioCifratoRicevuto,
  messaggioConfermatoRelay,
  messaggioInviato,
  messaggioNonInviato,
  messaggioRicevuto,
  notificaMessaggioRichiesta,
  reazioneApplicata,
  reazioneRemotaDispositivoRichiesta,
  reazioneRichiesta,
  relayConnesso,
  relayDisconnesso,
  ricevutaRiconnessioneSalvata,
  sessioneSicuraStabilita,
  statoCrittograficoAggiornato,
} from '../store/eventi';
import {
  isValidReactionEmoji,
  isValidReplyMessageId,
  MAX_MESSAGE_LENGTH,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import {
  MAX_RECONNECT_RECEIPTS,
  RECONNECT_RECEIPT_FEATURE,
  type Contatto,
  type RicevutaRiconnessione,
} from '../../domain/relazioni';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import {
  fromBase64Url,
  toBase64Url,
} from '../../infrastructure/encoding/base64Url';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { sign } from '../../infrastructure/identity/identityProvider';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../../infrastructure/messaging/contenutiMessaggio';
import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import { erroreMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { RootState } from '../store/store';
import {
  generaMessaggioId,
  type GestoreSessioniSicure,
} from '../../infrastructure/secure-session/sessioniSicure';

const RECONNECT_RECEIPT_TYPE = 'reconnect.receipt';
const BASE64URL_SIGNATURE = /^[A-Za-z0-9_-]{1,128}$/;

const parseReconnectReceipt = (
  content: string,
): { signature: string } | undefined => {
  if (content.length > 1024) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('Messaggio ricevuto non valido.');
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    !('type' in parsed) ||
    parsed.type !== RECONNECT_RECEIPT_TYPE
  ) {
    return undefined;
  }
  if (
    !('signature' in parsed) ||
    typeof parsed.signature !== 'string' ||
    !BASE64URL_SIGNATURE.test(parsed.signature)
  ) {
    throw new Error('Ricevuta di riconnessione non valida.');
  }
  return { signature: parsed.signature };
};

const verificaRicevutaRiconnessione = (
  tacitusId: TacitusId,
  signature: string,
  sessioni: GestoreSessioniSicure,
  state: RootState,
): RicevutaRiconnessione | undefined => {
  const signatureBytes = fromBase64Url(signature);
  if (signatureBytes.length !== 64) {
    throw new Error('Ricevuta di riconnessione non valida.');
  }
  const contatto = state.relazioni?.contatti?.[tacitusId];
  const peerPublicKey = sessioni.chiavePubblicaPeer(tacitusId);
  if (!contatto || !peerPublicKey) {
    throw new Error('Ricevuta di riconnessione non valida.');
  }
  const ownId = ownIdFromState(state);
  const signer = new IdentityDocument(contatto.nickname, peerPublicKey);
  try {
    if (parseTacitusId(signer.id) !== tacitusId) {
      throw new Error('Ricevuta di riconnessione non valida.');
    }
    verifyReconnectReceipt(ownId, signer, signatureBytes);
    const publicKey = toBase64Url(peerPublicKey);
    if (
      contatto.ricevutaRiconnessione?.publicKey === publicKey &&
      contatto.ricevutaRiconnessione.nickname === signer.nickname
    ) {
      return undefined;
    }
    return {
      nickname: signer.nickname,
      publicKey,
      signature,
    };
  } finally {
    signer.free();
  }
};

const peerSupportaRicevuta = (
  state: RootState,
  tacitusId: TacitusId,
): boolean =>
  state.relazioni?.peerFeatures?.[tacitusId]?.includes(
    RECONNECT_RECEIPT_FEATURE,
  ) === true;

const inviaRicevutaRiconnessione = async (
  tacitusId: TacitusId,
  sessioni: GestoreSessioniSicure,
  relayAttivo: () => RelayCommands,
  getState: () => unknown,
  dispatch: (
    action: ReturnType<typeof statoCrittograficoAggiornato>,
  ) => unknown,
): Promise<void> => {
  const initialState = getState() as RootState;
  if (
    !initialState.relazioni?.contatti?.[tacitusId] ||
    !peerSupportaRicevuta(initialState, tacitusId)
  ) {
    return;
  }
  try {
    const identita = leggiIdentitaLocale();
    const payload = reconnectReceiptPayload(tacitusId, identita.tacitusId);
    const signature = await sign(identita, payload);
    const currentState = getState() as RootState;
    if (
      !sessioni.pronta(tacitusId) ||
      !currentState.relazioni?.contatti?.[tacitusId] ||
      !peerSupportaRicevuta(currentState, tacitusId)
    ) {
      return;
    }
    const content = JSON.stringify({
      type: RECONNECT_RECEIPT_TYPE,
      signature: toBase64Url(signature),
    });
    const body = sessioni.cifraContenuto(tacitusId, content, Date.now());
    relayAttivo().inviaMessaggio(tacitusId, body);
    dispatch(statoCrittograficoAggiornato());
  } catch {
    return;
  }
};

const sincronizzaRiconnessioniSalvate = (
  state: RootState,
  relayAttivo: () => RelayCommands,
): void => {
  const blocchi = state.relazioni?.blocchi ?? {};
  const contatti = Object.values(state.relazioni?.contatti ?? {})
    .filter(
      (
        contatto,
      ): contatto is Contatto & {
        ricevutaRiconnessione: RicevutaRiconnessione;
      } =>
        contatto.ricevutaRiconnessione !== undefined &&
        blocchi[contatto.tacitusId] === undefined,
    )
    .slice(0, MAX_RECONNECT_RECEIPTS)
    .map(contatto => ({
      tacitusId: contatto.tacitusId,
      nickname: contatto.ricevutaRiconnessione.nickname,
      publicKey: contatto.ricevutaRiconnessione.publicKey,
      signature: contatto.ricevutaRiconnessione.signature,
    }));
  if (contatti.length === 0) return;
  try {
    relayAttivo().sincronizzaRiconnessioni(contatti);
  } catch {
    return;
  }
};

const isReactionVisibleInRealtime = (
  isActiveChat: boolean,
  targetMessageId: string,
): boolean => {
  if (!isActiveChat) return false;
  if (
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
    if (node.dataset.messageId === targetMessageId) {
      target = node;
      break;
    }
  }
  if (!target) return false;
  const containerRect = container.getBoundingClientRect();
  if (containerRect.height <= 0) return true;
  const nodeRect = target.getBoundingClientRect();
  return (
    nodeRect.bottom > containerRect.top && nodeRect.top < containerRect.bottom
  );
};

const ownIdFromState = (state: RootState): TacitusId =>
  state.identitaLocale?.stato === 'pronta'
    ? state.identitaLocale.identita.tacitusId
    : leggiIdentitaLocale().tacitusId;

const requireMessagingReady = (
  state: RootState,
  tacitusId: TacitusId,
): void => {
  const contattoOnline = state.presenzeContatti[tacitusId] === 'online';
  const relazione = state.relazioni.relazioni[tacitusId];
  const offlineCapable = relazione?.offlineCapable === true;
  if (
    (state.connessioneRelay !== undefined &&
      state.connessioneRelay !== 'online') ||
    relazione?.stato !== 'attiva' ||
    state.sessioniSicure[tacitusId] !== 'pronta' ||
    (!contattoOnline && !offlineCapable)
  ) {
    throw new Error(
      !contattoOnline && !offlineCapable
        ? 'Il Contatto deve essere online.'
        : 'Sessione sicura assente.',
    );
  }
};

export const registerMessaggiListeners = (
  startListening: StartListening,
  sessioni: GestoreSessioniSicure,
  relayAttivo: () => RelayCommands = leggiRelay,
): void => {
  const pendingSent = new Map<
    string,
    {
      tacitusId: TacitusId;
      messageId: string;
      testo: string;
      rispostaA?: RiferimentoRisposta;
    }
  >();
  const pendingReactions = new Map<
    string,
    {
      tacitusId: TacitusId;
      targetMessageId: string;
      autoreId: TacitusId;
      previousEmoji: string | null;
    }
  >();
  let drainingOfflineQueue = false;

  const deletePendingForPeer = (tacitusId: TacitusId) => {
    pendingSent.forEach((item, key) => {
      if (item.tacitusId === tacitusId) pendingSent.delete(key);
    });
    pendingReactions.forEach((item, key) => {
      if (item.tacitusId === tacitusId) pendingReactions.delete(key);
    });
  };

  startListening({
    actionCreator: invioMessaggioRichiesto,
    effect: ({ payload: tacitusId }, { dispatch, getState }) => {
      try {
        const state = getState() as RootState;
        const conversazione = state.conversazioni.perContatto[tacitusId];
        if (!conversazione) return;
        const testo = conversazione.bozza.trim();
        if (!testo) return;
        if (testo.length > MAX_MESSAGE_LENGTH) {
          throw new Error('Il Messaggio supera il limite consentito.');
        }
        requireMessagingReady(state, tacitusId);
        const creatoIl = Date.now();
        const messageId = generaMessaggioId();
        const rispostaA = conversazione.rispostaInCorso;
        const localIdentity = (() => {
          try {
            return leggiIdentitaLocale();
          } catch {
            return undefined;
          }
        })();
        if (
          localIdentity?.provider === 'linked-device' &&
          !sessioni.pronta(tacitusId)
        ) {
          dispatch(
            invioRemotoDispositivoRichiesto({
              tacitusId,
              testo,
              ...(rispostaA ? { rispostaA } : {}),
            }),
          );
          return;
        }
        const body = rispostaA
          ? sessioni.cifraContenuto(
              tacitusId,
              serializeContenutoMessaggio({
                type: 'chat.reply',
                text: testo,
                replyTo: rispostaA,
              }),
              creatoIl,
              messageId,
            )
          : sessioni.cifra(tacitusId, testo, creatoIl, messageId);
        const richiesta = relayAttivo().inviaMessaggio(tacitusId, body);
        if (typeof richiesta === 'string') {
          pendingSent.set(richiesta, {
            tacitusId,
            messageId,
            testo,
            ...(rispostaA ? { rispostaA } : {}),
          });
        }
        dispatch(
          messaggioInviato({
            tacitusId,
            messaggio: {
              id: messageId,
              direzione: 'inviato',
              testo,
              creatoIl,
              ...(rispostaA ? { rispostaA } : {}),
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
    actionCreator: reazioneRichiesta,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const { emoji, tacitusId, targetMessageId } = payload;
        if (
          !isValidReplyMessageId(targetMessageId) ||
          (emoji !== null && !isValidReactionEmoji(emoji))
        ) {
          throw new Error('Reazione non valida.');
        }
        const state = getState() as RootState;
        const conversazione = state.conversazioni.perContatto[tacitusId];
        if (!conversazione) return;
        const target = conversazione.messaggi.find(
          messaggio => messaggio.id === targetMessageId,
        );
        if (!target) return;
        requireMessagingReady(state, tacitusId);
        const ownId = ownIdFromState(state);
        const identita = (() => {
          try {
            return leggiIdentitaLocale();
          } catch {
            return undefined;
          }
        })();
        if (
          identita?.provider === 'linked-device' &&
          !sessioni.pronta(tacitusId)
        ) {
          dispatch(
            reazioneRemotaDispositivoRichiesta({
              tacitusId,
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
        const body = sessioni.cifraContenuto(
          tacitusId,
          content,
          Date.now(),
          generaMessaggioId(),
        );
        const richiesta = relayAttivo().inviaMessaggio(tacitusId, body);
        if (typeof richiesta === 'string') {
          pendingReactions.set(richiesta, {
            tacitusId,
            targetMessageId,
            autoreId: ownId,
            previousEmoji,
          });
        }
        dispatch(
          reazioneApplicata({
            tacitusId,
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
    actionCreator: messaggioConfermatoRelay,
    effect: ({ payload: richiesta }) => {
      pendingSent.delete(richiesta);
      pendingReactions.delete(richiesta);
    },
  });

  startListening({
    actionCreator: erroreMessaggioRelayRicevuto,
    effect: ({ payload }, { dispatch }) => {
      const item = pendingSent.get(payload.richiesta);
      pendingSent.delete(payload.richiesta);
      if (item) {
        dispatch(messaggioNonInviato(item));
      }
      const reaction = pendingReactions.get(payload.richiesta);
      pendingReactions.delete(payload.richiesta);
      if (reaction) {
        let superseded = false;
        for (const other of pendingReactions.values()) {
          if (
            other.tacitusId === reaction.tacitusId &&
            other.targetMessageId === reaction.targetMessageId
          ) {
            other.previousEmoji = reaction.previousEmoji;
            superseded = true;
            break;
          }
        }
        if (!superseded) {
          dispatch(
            reazioneApplicata({
              tacitusId: reaction.tacitusId,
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
    actionCreator: relayDisconnesso,
    effect: () => {
      drainingOfflineQueue = false;
      pendingSent.clear();
      pendingReactions.clear();
    },
  });

  startListening({
    actionCreator: codaDrenata,
    effect: () => {
      drainingOfflineQueue = false;
    },
  });

  startListening({
    actionCreator: contattoRimosso,
    effect: ({ payload: tacitusId }) => {
      deletePendingForPeer(tacitusId);
    },
  });

  startListening({
    actionCreator: contattoBloccato,
    effect: ({ payload: tacitusId }) => {
      deletePendingForPeer(tacitusId);
    },
  });

  startListening({
    actionCreator: messaggioCifratoRicevuto,
    effect: async ({ payload }, { dispatch, getState }) => {
      try {
        const message = sessioni.decifra(payload.tacitusId, payload.body);
        if (message.content !== undefined) {
          const receipt = parseReconnectReceipt(message.content);
          if (receipt) {
            const ricevuta = verificaRicevutaRiconnessione(
              payload.tacitusId,
              receipt.signature,
              sessioni,
              getState() as RootState,
            );
            if (ricevuta) {
              dispatch(
                ricevutaRiconnessioneSalvata({
                  tacitusId: payload.tacitusId,
                  ricevuta,
                }),
              );
            } else {
              dispatch(statoCrittograficoAggiornato());
            }
            return;
          }
          const contenuto = parseContenutoMessaggio(message.content);
          if (contenuto?.type === 'chat.contact') {
            dispatch(
              messaggioRicevuto({
                tacitusId: payload.tacitusId,
                messaggio: {
                  id: message.message_id,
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
            if (!drainingOfflineQueue) {
              dispatch(notificaMessaggioRichiesta(payload.tacitusId));
            }
            return;
          }
          if (contenuto?.type === 'chat.reply') {
            dispatch(
              messaggioRicevuto({
                tacitusId: payload.tacitusId,
                messaggio: {
                  id: message.message_id,
                  direzione: 'ricevuto',
                  testo: contenuto.text,
                  creatoIl: message.created_at,
                  rispostaA: contenuto.replyTo,
                },
              }),
            );
            if (!drainingOfflineQueue) {
              dispatch(notificaMessaggioRichiesta(payload.tacitusId));
            }
            return;
          }
          if (contenuto?.type === 'chat.reaction') {
            const currentState = getState() as RootState;
            const conversazione =
              currentState.conversazioni?.perContatto?.[payload.tacitusId];
            const targetMessage = conversazione?.messaggi.find(
              item => item.id === contenuto.targetMessageId,
            );
            if (!targetMessage) {
              dispatch(statoCrittograficoAggiornato());
              return;
            }
            const vistaInTempoReale = isReactionVisibleInRealtime(
              currentState.conversazioni?.idConversazioneAttiva ===
                payload.tacitusId,
              contenuto.targetMessageId,
            );
            dispatch(
              reazioneApplicata({
                tacitusId: payload.tacitusId,
                targetMessageId: contenuto.targetMessageId,
                autoreId: payload.tacitusId,
                emoji: contenuto.emoji,
                ricevuta: true,
                vistaInTempoReale,
              }),
            );
            if (
              targetMessage.direzione === 'inviato' &&
              contenuto.emoji !== null &&
              !drainingOfflineQueue &&
              !vistaInTempoReale
            ) {
              dispatch(notificaMessaggioRichiesta(payload.tacitusId));
            }
            return;
          }
          dispatch(statoCrittograficoAggiornato());
          if (
            await riceviFrameFileContatto(payload.tacitusId, message.content)
          ) {
            return;
          }
          await riceviAlbum(payload.tacitusId, message.content);
          return;
        }
        dispatch(
          messaggioRicevuto({
            tacitusId: payload.tacitusId,
            messaggio: {
              id: message.message_id,
              direzione: 'ricevuto',
              testo: message.text,
              creatoIl: message.created_at,
            },
          }),
        );
        if (!drainingOfflineQueue) {
          dispatch(notificaMessaggioRichiesta(payload.tacitusId));
        }
      } catch {
        dispatch(erroreMostrato('Messaggio ricevuto non valido.'));
      }
    },
  });

  startListening({
    actionCreator: invioContattoCondivisoRichiesto,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const state = getState() as RootState;
        if (state.connessioneRelay !== 'online') {
          throw new Error('Connessione non disponibile.');
        }
        if (state.sessioniSicure[payload.tacitusId] !== 'pronta') {
          throw new Error('La Sessione sicura non è pronta.');
        }
        const identita = (() => {
          try {
            return leggiIdentitaLocale();
          } catch {
            return undefined;
          }
        })();
        if (
          identita?.provider === 'linked-device' &&
          !sessioni.pronta(payload.tacitusId)
        ) {
          dispatch(
            invioContattoCondivisoRemotoDispositivoRichiesto({
              tacitusId: payload.tacitusId,
              contatto: payload.contatto,
            }),
          );
          return;
        }
        const creatoIl = Date.now();
        const messageId = generaMessaggioId();
        const body = sessioni.cifraContenuto(
          payload.tacitusId,
          serializeContenutoMessaggio({
            type: 'chat.contact',
            tacitusId: payload.contatto.tacitusId,
            nickname: payload.contatto.nickname,
          }),
          creatoIl,
          messageId,
        );
        relayAttivo().inviaMessaggio(payload.tacitusId, body);
        dispatch(
          messaggioInviato({
            tacitusId: payload.tacitusId,
            messaggio: {
              id: messageId,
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
    actionCreator: sessioneSicuraStabilita,
    effect: async ({ payload: tacitusId }, { dispatch, getState }) => {
      try {
        if (leggiIdentitaLocale().provider === 'linked-device') return;
      } catch {
        return;
      }
      await inviaRicevutaRiconnessione(
        tacitusId,
        sessioni,
        relayAttivo,
        getState,
        dispatch,
      );
    },
  });

  startListening({
    actionCreator: relayConnesso,
    effect: (_action, { getState }) => {
      drainingOfflineQueue = true;
      sincronizzaRiconnessioniSalvate(getState() as RootState, relayAttivo);
    },
  });
};

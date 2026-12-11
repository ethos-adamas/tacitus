import {
  IdentityDocument,
  reconnectReceiptPayload,
  verifyReconnectReceipt,
} from '../../generated/tacitus_protocol';
import { riceviAlbum } from '../album/trasferimentiAlbum';
import { riceviFrameFileContatto } from '../files/trasferimentiFile';
import {
  codaDrenata,
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  erroreMessaggioRelayRicevuto,
  invioContattoCondivisoRichiesto,
  invioMessaggioRichiesto,
  messaggioCifratoRicevuto,
  messaggioConfermatoRelay,
  messaggioInviato,
  messaggioNonInviato,
  messaggioRicevuto,
  notificaMessaggioRichiesta,
  presenzaContattoCambiata,
  reazioneApplicata,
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
import {
  outboxAccodata,
  outboxContattoPulita,
  outboxRimossa,
} from '../store/outboxSlice';
import type { RootState } from '../store/store';
import {
  LEGACY_DEVICE_ID,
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
  fromDeviceId: string | undefined,
  signature: string,
  sessioni: GestoreSessioniSicure,
  state: RootState,
): RicevutaRiconnessione | undefined => {
  const signatureBytes = fromBase64Url(signature);
  if (signatureBytes.length !== 64) {
    throw new Error('Ricevuta di riconnessione non valida.');
  }
  const contatto = state.relazioni?.contatti?.[tacitusId];
  const peerPublicKey = sessioni.chiavePubblicaPeer(tacitusId, fromDeviceId);
  if (!contatto || !peerPublicKey) {
    throw new Error('Ricevuta di riconnessione non valida.');
  }
  const ownId = ownIdFromState(state);
  const signerNickname =
    sessioni.nicknamePeer?.(tacitusId, fromDeviceId) ??
    contatto.ricevutaRiconnessione?.nickname ??
    contatto.nickname;
  const signer = new IdentityDocument(signerNickname, peerPublicKey);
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

const inviaFrameSuDispositivi = (
  state: RootState,
  tacitusId: TacitusId,
  sessioni: GestoreSessioniSicure,
  relayAttivo: () => RelayCommands,
  cifraPerDispositivo: (deviceId?: string) => string,
): string[] => {
  const readyDevices = sessioni.dispositiviPronti?.(tacitusId) ?? [];
  if (
    readyDevices.length === 0 ||
    (readyDevices.length === 1 && readyDevices[0] === LEGACY_DEVICE_ID)
  ) {
    const body = cifraPerDispositivo();
    const requestId = relayAttivo().inviaMessaggio(tacitusId, body);
    return typeof requestId === 'string' ? [requestId] : [];
  }
  const peerOnline = state.presenzeContatti?.[tacitusId] === 'online';
  const onlineDevices =
    state.relazioni?.dispositiviOnlinePerContatto?.[tacitusId] ?? [];
  const onlineReady =
    peerOnline &&
    onlineDevices.length > 0 &&
    !(onlineDevices.length === 1 && onlineDevices[0] === LEGACY_DEVICE_ID)
      ? readyDevices.filter(dev => onlineDevices.includes(dev))
      : [];
  const offlineCapable =
    state.relazioni?.relazioni?.[tacitusId]?.offlineCapable === true;
  const targets = offlineCapable
    ? Array.from(new Set([...onlineReady, ...readyDevices]))
    : onlineReady.length > 0
      ? onlineReady
      : readyDevices;
  const requests: string[] = [];
  for (const deviceId of targets) {
    const body =
      deviceId === LEGACY_DEVICE_ID
        ? cifraPerDispositivo()
        : cifraPerDispositivo(deviceId);
    const requestId =
      deviceId === LEGACY_DEVICE_ID
        ? relayAttivo().inviaMessaggio(tacitusId, body)
        : relayAttivo().inviaMessaggio(tacitusId, body, deviceId);
    if (typeof requestId === 'string') {
      requests.push(requestId);
    }
  }
  return requests;
};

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
    const nowMs = Date.now();
    inviaFrameSuDispositivi(
      currentState,
      tacitusId,
      sessioni,
      relayAttivo,
      deviceId =>
        deviceId !== undefined
          ? sessioni.cifraContenuto(
              tacitusId,
              content,
              nowMs,
              undefined,
              deviceId,
            )
          : sessioni.cifraContenuto(tacitusId, content, nowMs),
    );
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

const canDeliver1to1Now = (
  state: RootState,
  tacitusId: TacitusId,
  sessioni: GestoreSessioniSicure,
): boolean => {
  const contattoOnline = state.presenzeContatti?.[tacitusId] === 'online';
  const relazione = state.relazioni?.relazioni?.[tacitusId];
  const offlineCapable = relazione?.offlineCapable === true;
  return (
    (state.connessioneRelay === undefined ||
      state.connessioneRelay === 'online') &&
    relazione?.stato === 'attiva' &&
    (state.sessioniSicure?.[tacitusId] === 'pronta' ||
      sessioni.pronta(tacitusId)) &&
    (contattoOnline || offlineCapable)
  );
};

export const registerMessaggiListeners = (
  startListening: StartListening,
  sessioni: GestoreSessioniSicure,
  relayAttivo: () => RelayCommands = leggiRelay,
): void => {
  type PendingMessageFanout = {
    tacitusId: TacitusId;
    messageId: string;
    testo: string;
    rispostaA?: RiferimentoRisposta;
    totalTargets: number;
    succeededTargets: number;
    failedTargets: number;
  };
  type PendingReactionFanout = {
    tacitusId: TacitusId;
    targetMessageId: string;
    autoreId: TacitusId;
    previousEmoji: string | null;
    totalTargets: number;
    succeededTargets: number;
    failedTargets: number;
  };

  const pendingFanouts = new Map<string, PendingMessageFanout>();
  const pendingSent = new Map<string, string>();
  const pendingReactionFanouts = new Map<string, PendingReactionFanout>();
  const pendingReactions = new Map<string, string>();
  let drainingOfflineQueue = false;

  const deletePendingForPeer = (tacitusId: TacitusId) => {
    for (const [messageId, fanout] of Array.from(pendingFanouts.entries())) {
      if (fanout.tacitusId === tacitusId) pendingFanouts.delete(messageId);
    }
    for (const [reqId, messageId] of Array.from(pendingSent.entries())) {
      if (!pendingFanouts.has(messageId)) pendingSent.delete(reqId);
    }
    for (const [fanoutKey, fanout] of Array.from(
      pendingReactionFanouts.entries(),
    )) {
      if (fanout.tacitusId === tacitusId) {
        pendingReactionFanouts.delete(fanoutKey);
      }
    }
    for (const [reqId, fanoutKey] of Array.from(pendingReactions.entries())) {
      if (!pendingReactionFanouts.has(fanoutKey)) {
        pendingReactions.delete(reqId);
      }
    }
  };

  const encryptAndSend1to1Message = (
    state: RootState,
    tacitusId: TacitusId,
    messageId: string,
    testo: string,
    creatoIl: number,
    rispostaA?: RiferimentoRisposta,
    contattoCondiviso?: { tacitusId: TacitusId; nickname: string },
  ) => {
    const requests = inviaFrameSuDispositivi(
      state,
      tacitusId,
      sessioni,
      relayAttivo,
      deviceId => {
        if (contattoCondiviso) {
          const content = serializeContenutoMessaggio({
            type: 'chat.contact',
            tacitusId: contattoCondiviso.tacitusId,
            nickname: contattoCondiviso.nickname,
          });
          return deviceId !== undefined
            ? sessioni.cifraContenuto(
                tacitusId,
                content,
                creatoIl,
                messageId,
                deviceId,
              )
            : sessioni.cifraContenuto(tacitusId, content, creatoIl, messageId);
        }
        if (rispostaA) {
          const content = serializeContenutoMessaggio({
            type: 'chat.reply',
            text: testo,
            replyTo: rispostaA,
          });
          return deviceId !== undefined
            ? sessioni.cifraContenuto(
                tacitusId,
                content,
                creatoIl,
                messageId,
                deviceId,
              )
            : sessioni.cifraContenuto(tacitusId, content, creatoIl, messageId);
        }
        return deviceId !== undefined
          ? sessioni.cifra(tacitusId, testo, creatoIl, messageId, deviceId)
          : sessioni.cifra(tacitusId, testo, creatoIl, messageId);
      },
    );
    if (requests.length > 0) {
      pendingFanouts.set(messageId, {
        tacitusId,
        messageId,
        testo,
        ...(rispostaA ? { rispostaA } : {}),
        totalTargets: requests.length,
        succeededTargets: 0,
        failedTargets: 0,
      });
      for (const richiesta of requests) {
        pendingSent.set(richiesta, messageId);
      }
    }
  };

  const flushContactOutbox = (
    tacitusId: TacitusId,
    getState: () => unknown,
    dispatch: (action: { type: string; payload?: unknown }) => unknown,
  ) => {
    const state = getState() as RootState;
    const outboxItems = state.outbox?.items;
    if (!outboxItems?.length) return;
    if (!canDeliver1to1Now(state, tacitusId, sessioni)) return;
    let sentAny = false;
    for (const item of outboxItems) {
      if (item.kind === 'contatto.messaggio' && item.contattoId === tacitusId) {
        try {
          encryptAndSend1to1Message(
            getState() as RootState,
            tacitusId,
            item.id,
            item.testo,
            item.creatoIl,
            item.rispostaA,
            item.contattoCondiviso,
          );
          dispatch(outboxRimossa(item.id));
          sentAny = true;
        } catch {
          break;
        }
      } else if (
        item.kind === 'contatto.reazione' &&
        item.contattoId === tacitusId
      ) {
        try {
          const latestState = getState() as RootState;
          const ownId = ownIdFromState(latestState);
          const conv = latestState.conversazioni.perContatto[tacitusId];
          const target = conv?.messaggi.find(m => m.id === item.messageId);
          if (!target) {
            dispatch(outboxRimossa(item.id));
            continue;
          }
          const content = serializeContenutoMessaggio({
            type: 'chat.reaction',
            targetMessageId: item.messageId,
            emoji: item.emoji,
          });
          const reqId = generaMessaggioId();
          const requests = inviaFrameSuDispositivi(
            latestState,
            tacitusId,
            sessioni,
            relayAttivo,
            deviceId =>
              deviceId !== undefined
                ? sessioni.cifraContenuto(
                    tacitusId,
                    content,
                    item.creatoIl,
                    reqId,
                    deviceId,
                  )
                : sessioni.cifraContenuto(
                    tacitusId,
                    content,
                    item.creatoIl,
                    reqId,
                  ),
          );
          if (requests.length > 0) {
            pendingReactionFanouts.set(reqId, {
              tacitusId,
              targetMessageId: item.messageId,
              autoreId: ownId,
              previousEmoji: target.reazioni?.[ownId] ?? null,
              totalTargets: requests.length,
              succeededTargets: 0,
              failedTargets: 0,
            });
            for (const richiesta of requests) {
              pendingReactions.set(richiesta, reqId);
            }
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
          throw new Error('Il messaggio supera il limite consentito.');
        }
        if (
          !state.relazioni?.contatti?.[tacitusId] ||
          state.relazioni?.blocchi?.[tacitusId]
        ) {
          return;
        }
        const creatoIl = Date.now();
        const messageId = generaMessaggioId();
        const rispostaA = conversazione.rispostaInCorso;
        const canSend = canDeliver1to1Now(state, tacitusId, sessioni);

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

        if (canSend) {
          try {
            encryptAndSend1to1Message(
              getState() as RootState,
              tacitusId,
              messageId,
              testo,
              creatoIl,
              rispostaA,
            );
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            if (state.outbox !== undefined) {
              dispatch(
                outboxAccodata({
                  id: messageId,
                  kind: 'contatto.messaggio',
                  contattoId: tacitusId,
                  testo,
                  creatoIl,
                  ...(rispostaA ? { rispostaA } : {}),
                }),
              );
            } else {
              dispatch(
                messaggioNonInviato({
                  tacitusId,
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
          }
        } else if (state.outbox !== undefined) {
          dispatch(
            outboxAccodata({
              id: messageId,
              kind: 'contatto.messaggio',
              contattoId: tacitusId,
              testo,
              creatoIl,
              ...(rispostaA ? { rispostaA } : {}),
            }),
          );
        } else {
          dispatch(
            messaggioNonInviato({
              tacitusId,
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
        if (
          !state.relazioni?.contatti?.[tacitusId] ||
          state.relazioni?.blocchi?.[tacitusId]
        ) {
          return;
        }
        const target = conversazione.messaggi.find(
          messaggio => messaggio.id === targetMessageId,
        );
        if (!target) return;
        const ownId = ownIdFromState(state);
        const previousEmoji = target.reazioni?.[ownId] ?? null;
        const canSend = canDeliver1to1Now(state, tacitusId, sessioni);
        const nowMs = Date.now();

        dispatch(
          reazioneApplicata({
            tacitusId,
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
            const reqMsgId = generaMessaggioId();
            const requests = inviaFrameSuDispositivi(
              getState() as RootState,
              tacitusId,
              sessioni,
              relayAttivo,
              deviceId =>
                deviceId !== undefined
                  ? sessioni.cifraContenuto(
                      tacitusId,
                      content,
                      nowMs,
                      reqMsgId,
                      deviceId,
                    )
                  : sessioni.cifraContenuto(
                      tacitusId,
                      content,
                      nowMs,
                      reqMsgId,
                    ),
            );
            if (requests.length > 0) {
              pendingReactionFanouts.set(reqMsgId, {
                tacitusId,
                targetMessageId,
                autoreId: ownId,
                previousEmoji,
                totalTargets: requests.length,
                succeededTargets: 0,
                failedTargets: 0,
              });
              for (const richiesta of requests) {
                pendingReactions.set(richiesta, reqMsgId);
              }
            }
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            if (state.outbox !== undefined) {
              dispatch(
                outboxAccodata({
                  id: `react:${tacitusId}:${targetMessageId}`,
                  kind: 'contatto.reazione',
                  contattoId: tacitusId,
                  messageId: targetMessageId,
                  emoji,
                  creatoIl: nowMs,
                }),
              );
            } else {
              dispatch(
                reazioneApplicata({
                  tacitusId,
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
              id: `react:${tacitusId}:${targetMessageId}`,
              kind: 'contatto.reazione',
              contattoId: tacitusId,
              messageId: targetMessageId,
              emoji,
              creatoIl: nowMs,
            }),
          );
        } else {
          dispatch(
            reazioneApplicata({
              tacitusId,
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

  startListening({
    actionCreator: messaggioConfermatoRelay,
    effect: ({ payload: richiesta }) => {
      const messageId = pendingSent.get(richiesta);
      if (messageId) {
        pendingSent.delete(richiesta);
        const fanout = pendingFanouts.get(messageId);
        if (fanout) {
          fanout.succeededTargets += 1;
          if (
            fanout.succeededTargets + fanout.failedTargets >=
            fanout.totalTargets
          ) {
            pendingFanouts.delete(messageId);
          }
        }
      }
      const reactionKey = pendingReactions.get(richiesta);
      if (reactionKey) {
        pendingReactions.delete(richiesta);
        const reaction = pendingReactionFanouts.get(reactionKey);
        if (reaction) {
          reaction.succeededTargets += 1;
          if (
            reaction.succeededTargets + reaction.failedTargets >=
            reaction.totalTargets
          ) {
            pendingReactionFanouts.delete(reactionKey);
          }
        }
      }
    },
  });

  startListening({
    actionCreator: erroreMessaggioRelayRicevuto,
    effect: ({ payload }, { dispatch }) => {
      const messageId = pendingSent.get(payload.richiesta);
      if (messageId) {
        pendingSent.delete(payload.richiesta);
        const fanout = pendingFanouts.get(messageId);
        if (fanout) {
          fanout.failedTargets += 1;
          if (
            fanout.failedTargets === fanout.totalTargets &&
            fanout.succeededTargets === 0
          ) {
            pendingFanouts.delete(messageId);
            dispatch(
              messaggioNonInviato({
                tacitusId: fanout.tacitusId,
                messageId: fanout.messageId,
                testo: fanout.testo,
                ...(fanout.rispostaA ? { rispostaA: fanout.rispostaA } : {}),
              }),
            );
          } else if (
            fanout.succeededTargets + fanout.failedTargets >=
            fanout.totalTargets
          ) {
            pendingFanouts.delete(messageId);
          }
        }
      }
      const reactionKey = pendingReactions.get(payload.richiesta);
      if (reactionKey) {
        pendingReactions.delete(payload.richiesta);
        const reaction = pendingReactionFanouts.get(reactionKey);
        if (reaction) {
          reaction.failedTargets += 1;
          const allFailed =
            reaction.failedTargets === reaction.totalTargets &&
            reaction.succeededTargets === 0;
          if (
            allFailed ||
            reaction.succeededTargets + reaction.failedTargets >=
              reaction.totalTargets
          ) {
            pendingReactionFanouts.delete(reactionKey);
          }
          if (allFailed) {
            let superseded = false;
            for (const other of pendingReactionFanouts.values()) {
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
        }
      }
    },
  });

  startListening({
    actionCreator: relayDisconnesso,
    effect: () => {
      drainingOfflineQueue = false;
      pendingFanouts.clear();
      pendingSent.clear();
      pendingReactionFanouts.clear();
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
    effect: ({ payload: tacitusId }, { dispatch, getState }) => {
      deletePendingForPeer(tacitusId);
      if ((getState() as RootState).outbox !== undefined) {
        dispatch(outboxContattoPulita(tacitusId));
      }
    },
  });

  startListening({
    actionCreator: contattoBloccato,
    effect: ({ payload: tacitusId }, { dispatch, getState }) => {
      deletePendingForPeer(tacitusId);
      if ((getState() as RootState).outbox !== undefined) {
        dispatch(outboxContattoPulita(tacitusId));
      }
    },
  });

  startListening({
    actionCreator: messaggioCifratoRicevuto,
    effect: async ({ payload }, { dispatch, getState }) => {
      try {
        const message = sessioni.decifra(
          payload.tacitusId,
          payload.body,
          payload.fromDeviceId,
        );
        if (message.content !== undefined) {
          const receipt = parseReconnectReceipt(message.content);
          if (receipt) {
            const ricevuta = verificaRicevutaRiconnessione(
              payload.tacitusId,
              payload.fromDeviceId,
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
          const alreadyExists =
            (getState() as RootState).conversazioni?.perContatto?.[
              payload.tacitusId
            ]?.messaggi.some(item => item.id === message.message_id) ?? false;
          const contenuto = parseContenutoMessaggio(message.content);
          if (contenuto?.type === 'chat.contact') {
            if (alreadyExists) {
              dispatch(statoCrittograficoAggiornato());
              return;
            }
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
            if (alreadyExists) {
              dispatch(statoCrittograficoAggiornato());
              return;
            }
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
        const alreadyExists =
          (getState() as RootState).conversazioni?.perContatto?.[
            payload.tacitusId
          ]?.messaggi.some(item => item.id === message.message_id) ?? false;
        if (alreadyExists) {
          dispatch(statoCrittograficoAggiornato());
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
        if (
          !state.relazioni?.contatti?.[payload.tacitusId] ||
          state.relazioni?.blocchi?.[payload.tacitusId]
        ) {
          return;
        }
        const creatoIl = Date.now();
        const messageId = generaMessaggioId();
        const canSend = canDeliver1to1Now(state, payload.tacitusId, sessioni);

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

        if (canSend) {
          try {
            encryptAndSend1to1Message(
              getState() as RootState,
              payload.tacitusId,
              messageId,
              '',
              creatoIl,
              undefined,
              payload.contatto,
            );
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            if (state.outbox !== undefined) {
              dispatch(
                outboxAccodata({
                  id: messageId,
                  kind: 'contatto.messaggio',
                  contattoId: payload.tacitusId,
                  testo: '',
                  creatoIl,
                  contattoCondiviso: payload.contatto,
                }),
              );
            } else {
              dispatch(
                messaggioNonInviato({
                  tacitusId: payload.tacitusId,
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
          }
        } else if (state.outbox !== undefined) {
          dispatch(
            outboxAccodata({
              id: messageId,
              kind: 'contatto.messaggio',
              contattoId: payload.tacitusId,
              testo: '',
              creatoIl,
              contattoCondiviso: payload.contatto,
            }),
          );
        } else {
          dispatch(
            messaggioNonInviato({
              tacitusId: payload.tacitusId,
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
    actionCreator: sessioneSicuraStabilita,
    effect: async ({ payload: tacitusId }, { dispatch, getState }) => {
      flushContactOutbox(tacitusId, getState, dispatch);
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
    actionCreator: contattoAssociato,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const relazione = state.relazioni?.relazioni?.[payload.tacitusId];
      if (
        payload.online ||
        (relazione?.stato === 'attiva' &&
          (state.sessioniSicure?.[payload.tacitusId] === 'pronta' ||
            sessioni.pronta(payload.tacitusId)))
      ) {
        flushContactOutbox(payload.tacitusId, getState, dispatch);
      }
    },
  });

  startListening({
    actionCreator: presenzaContattoCambiata,
    effect: ({ payload }, { dispatch, getState }) => {
      if (payload.online) {
        flushContactOutbox(payload.tacitusId, getState, dispatch);
      }
    },
  });

  startListening({
    actionCreator: relayConnesso,
    effect: (_action, { dispatch, getState }) => {
      drainingOfflineQueue = true;
      const state = getState() as RootState;
      sincronizzaRiconnessioniSalvate(state, relayAttivo);
      if (state.outbox?.items.length) {
        const contactIds = new Set<TacitusId>();
        for (const item of state.outbox.items) {
          if (
            item.kind === 'contatto.messaggio' ||
            item.kind === 'contatto.reazione'
          ) {
            contactIds.add(item.contattoId);
          }
        }
        contactIds.forEach(id => flushContactOutbox(id, getState, dispatch));
      }
    },
  });
};

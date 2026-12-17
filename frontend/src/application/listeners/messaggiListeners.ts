import {
  HYBRID_SIGNATURE_BYTES,
  reconnectReceiptPayload,
  verifyReconnectReceiptSignature,
} from '../../infrastructure/protocol/protocolAdapter';
import { riceviAlbum } from '../album/trasferimentiAlbum';
import { riceviFrameFileContatto } from '../files/trasferimentiFile';
import {
  requireIdentity,
  resolveApplicationPorts,
  type ApplicationPorts,
} from '../runtime/applicationPorts';
import { sendEncryptedPeerFrame } from '../transfers/sendEncryptedPeerFrame';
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
  messaggioFissatoApplicato,
  messaggioFissatoRichiesto,
  messaggioInviato,
  messaggioNonInviato,
  messaggioRicevuto,
  messaggioVocaleRichiesto,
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
  isValidPinTargetMessageId,
  isValidReactionEmoji,
  isValidReplyMessageId,
  MAX_MESSAGE_LENGTH,
  MAX_PINNED_MESSAGES_PER_CHAT,
  parseMessaggioVocale,
  type MessaggioFissato,
  type MessaggioVocale,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import {
  MAX_RECONNECT_RECEIPTS,
  RECONNECT_RECEIPT_FEATURE,
  type Contatto,
  type RicevutaRiconnessione,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import {
  fromBase64Url,
  toBase64Url,
} from '../../infrastructure/encoding/base64Url';
import { sign } from '../../infrastructure/identity/identityProvider';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../../infrastructure/messaging/contenutiMessaggio';
import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import { erroreMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import {
  outboxAccodata,
  outboxContattoPulita,
  outboxRimossa,
} from '../store/outboxSlice';
import type { RootState } from '../store/rootReducer';
import {
  generaMessaggioId,
  type GestoreSessioniSicure,
} from '../../infrastructure/secure-session/sessioniSicure';

const RECONNECT_RECEIPT_TYPE = 'reconnect.receipt';
const MAX_RECONNECT_RECEIPT_JSON_LENGTH = 6_144;
const BASE64URL_SIGNATURE_CHARS = /^[A-Za-z0-9_-]+$/;
const MAX_HYBRID_SIGNATURE_B64_LENGTH = Math.ceil(
  (HYBRID_SIGNATURE_BYTES * 4) / 3,
);

const parseReconnectReceipt = (
  content: string,
): { signature: string } | undefined => {
  if (content.length > MAX_RECONNECT_RECEIPT_JSON_LENGTH) return undefined;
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
    parsed.signature.length < 1 ||
    parsed.signature.length > MAX_HYBRID_SIGNATURE_B64_LENGTH ||
    !BASE64URL_SIGNATURE_CHARS.test(parsed.signature)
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
  ports: Pick<ApplicationPorts, 'getIdentity'>,
): RicevutaRiconnessione | undefined => {
  const signatureBytes = fromBase64Url(signature);
  if (signatureBytes.length !== HYBRID_SIGNATURE_BYTES) {
    throw new Error('Ricevuta di riconnessione non valida.');
  }
  const contatto = state.relazioni?.contatti?.[tacitusId];
  const peerPublicKey = sessioni.chiavePubblicaPeer(tacitusId, fromDeviceId);
  if (!contatto || !peerPublicKey) {
    throw new Error('Ricevuta di riconnessione non valida.');
  }
  const ownId = ownIdFromState(state, ports);
  const signerNickname =
    sessioni.nicknamePeer?.(tacitusId, fromDeviceId) ??
    contatto.ricevutaRiconnessione?.nickname ??
    contatto.nickname;
  const verified = verifyReconnectReceiptSignature({
    beneficiaryId: ownId,
    signerId: tacitusId,
    signerNickname,
    signerPublicKey: peerPublicKey,
    signature: signatureBytes,
  });
  const publicKey = toBase64Url(peerPublicKey);
  if (
    contatto.ricevutaRiconnessione?.publicKey === publicKey &&
    contatto.ricevutaRiconnessione.nickname === verified.nickname
  ) {
    return undefined;
  }
  return {
    nickname: verified.nickname,
    publicKey,
    signature,
  };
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
): string[] =>
  sendEncryptedPeerFrame({
    state,
    peer: tacitusId,
    sessioni,
    relay: relayAttivo(),
    encryptForDevice: cifraPerDispositivo,
    includeOfflineCapableDevices: true,
  });

const inviaRicevutaRiconnessione = async (
  tacitusId: TacitusId,
  sessioni: GestoreSessioniSicure,
  relayAttivo: () => RelayCommands,
  getState: () => unknown,
  dispatch: (
    action: ReturnType<typeof statoCrittograficoAggiornato>,
  ) => unknown,
  ports: Pick<ApplicationPorts, 'getIdentity' | 'clock'>,
): Promise<void> => {
  const initialState = getState() as RootState;
  if (
    !initialState.relazioni?.contatti?.[tacitusId] ||
    !peerSupportaRicevuta(initialState, tacitusId)
  ) {
    return;
  }
  try {
    const identita = requireIdentity(ports);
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
    const nowMs = ports.clock();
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

const ownIdFromState = (
  state: RootState,
  ports: Pick<ApplicationPorts, 'getIdentity'>,
): TacitusId =>
  state.identitaLocale?.stato === 'pronta'
    ? state.identitaLocale.identita.tacitusId
    : requireIdentity(ports).tacitusId;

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
  sessioni?: GestoreSessioniSicure,
  relayAttivo?: () => RelayCommands,
  ports?: Partial<ApplicationPorts>,
): void => {
  const resolvedPorts = resolveApplicationPorts(ports);
  const activeSessions = sessioni ?? resolvedPorts.secureSessions;
  const activeRelay = relayAttivo ?? resolvedPorts.getRelay;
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
  type PendingPinFanout = {
    tacitusId: TacitusId;
    targetMessageId: string;
    ownId: TacitusId;
    previousEntry: MessaggioFissato | undefined;
    evictedEntry: MessaggioFissato | undefined;
    totalTargets: number;
    succeededTargets: number;
    failedTargets: number;
  };

  const pendingFanouts = new Map<string, PendingMessageFanout>();
  const pendingSent = new Map<string, string>();
  const pendingReactionFanouts = new Map<string, PendingReactionFanout>();
  const pendingReactions = new Map<string, string>();
  const pendingPinFanouts = new Map<string, PendingPinFanout>();
  const pendingPins = new Map<string, string>();
  let drainingOfflineQueue = false;

  const rollbackContactPin = (
    dispatch: (action: { type: string; payload?: unknown }) => unknown,
    tacitusId: TacitusId,
    targetMessageId: string,
    ownId: TacitusId,
    previousEntry: MessaggioFissato | undefined,
    evictedEntry: MessaggioFissato | undefined,
  ) => {
    dispatch(
      messaggioFissatoApplicato({
        tacitusId,
        targetMessageId,
        fissato: previousEntry !== undefined,
        fissatoIl: previousEntry?.fissatoIl ?? 0,
        fissatoDa: previousEntry?.fissatoDa ?? ownId,
      }),
    );
    if (evictedEntry) {
      dispatch(
        messaggioFissatoApplicato({
          tacitusId,
          targetMessageId: evictedEntry.messageId,
          fissato: true,
          fissatoIl: evictedEntry.fissatoIl,
          fissatoDa: evictedEntry.fissatoDa,
        }),
      );
    }
  };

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
    for (const [fanoutKey, fanout] of Array.from(pendingPinFanouts.entries())) {
      if (fanout.tacitusId === tacitusId) {
        pendingPinFanouts.delete(fanoutKey);
      }
    }
    for (const [reqId, fanoutKey] of Array.from(pendingPins.entries())) {
      if (!pendingPinFanouts.has(fanoutKey)) {
        pendingPins.delete(reqId);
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
    vocale?: MessaggioVocale,
  ) => {
    const requests = inviaFrameSuDispositivi(
      state,
      tacitusId,
      activeSessions,
      activeRelay,
      deviceId => {
        if (vocale) {
          const content = serializeContenutoMessaggio({
            type: 'chat.voice',
            vocale,
          });
          return deviceId !== undefined
            ? activeSessions.cifraContenuto(
                tacitusId,
                content,
                creatoIl,
                messageId,
                deviceId,
              )
            : activeSessions.cifraContenuto(
                tacitusId,
                content,
                creatoIl,
                messageId,
              );
        }
        if (contattoCondiviso) {
          const content = serializeContenutoMessaggio({
            type: 'chat.contact',
            tacitusId: contattoCondiviso.tacitusId,
            nickname: contattoCondiviso.nickname,
          });
          return deviceId !== undefined
            ? activeSessions.cifraContenuto(
                tacitusId,
                content,
                creatoIl,
                messageId,
                deviceId,
              )
            : activeSessions.cifraContenuto(
                tacitusId,
                content,
                creatoIl,
                messageId,
              );
        }
        if (rispostaA) {
          const content = serializeContenutoMessaggio({
            type: 'chat.reply',
            text: testo,
            replyTo: rispostaA,
          });
          return deviceId !== undefined
            ? activeSessions.cifraContenuto(
                tacitusId,
                content,
                creatoIl,
                messageId,
                deviceId,
              )
            : activeSessions.cifraContenuto(
                tacitusId,
                content,
                creatoIl,
                messageId,
              );
        }
        return deviceId !== undefined
          ? activeSessions.cifra(
              tacitusId,
              testo,
              creatoIl,
              messageId,
              deviceId,
            )
          : activeSessions.cifra(tacitusId, testo, creatoIl, messageId);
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
    if (!canDeliver1to1Now(state, tacitusId, activeSessions)) return;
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
          const ownId = ownIdFromState(latestState, resolvedPorts);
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
            activeSessions,
            activeRelay,
            deviceId =>
              deviceId !== undefined
                ? activeSessions.cifraContenuto(
                    tacitusId,
                    content,
                    item.creatoIl,
                    reqId,
                    deviceId,
                  )
                : activeSessions.cifraContenuto(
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
      } else if (
        item.kind === 'contatto.pin' &&
        item.contattoId === tacitusId
      ) {
        try {
          const latestState = getState() as RootState;
          const ownId = ownIdFromState(latestState, resolvedPorts);
          const conv = latestState.conversazioni.perContatto[tacitusId];
          const target = conv?.messaggi.find(m => m.id === item.messageId);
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
          const reqId = generaMessaggioId();
          const requests = inviaFrameSuDispositivi(
            latestState,
            tacitusId,
            activeSessions,
            activeRelay,
            deviceId =>
              deviceId !== undefined
                ? activeSessions.cifraContenuto(
                    tacitusId,
                    content,
                    item.creatoIl,
                    reqId,
                    deviceId,
                  )
                : activeSessions.cifraContenuto(
                    tacitusId,
                    content,
                    item.creatoIl,
                    reqId,
                  ),
          );
          if (requests.length > 0) {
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
            pendingPinFanouts.set(reqId, {
              tacitusId,
              targetMessageId: item.messageId,
              ownId,
              previousEntry,
              evictedEntry: undefined,
              totalTargets: requests.length,
              succeededTargets: 0,
              failedTargets: 0,
            });
            for (const richiesta of requests) {
              pendingPins.set(richiesta, reqId);
            }
          }
          dispatch(outboxRimossa(item.id));
          sentAny = true;
        } catch {
          break;
        }
      } else if (
        item.kind === 'contatto.vocale' &&
        item.contattoId === tacitusId
      ) {
        try {
          encryptAndSend1to1Message(
            getState() as RootState,
            tacitusId,
            item.id,
            '',
            item.creatoIl,
            undefined,
            undefined,
            item.vocale,
          );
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
        const creatoIl = resolvedPorts.clock();
        const messageId = generaMessaggioId();
        const rispostaA = conversazione.rispostaInCorso;
        const canSend = canDeliver1to1Now(state, tacitusId, activeSessions);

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
        const ownId = ownIdFromState(state, resolvedPorts);
        const previousEmoji = target.reazioni?.[ownId] ?? null;
        const canSend = canDeliver1to1Now(state, tacitusId, activeSessions);
        const nowMs = resolvedPorts.clock();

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
              activeSessions,
              activeRelay,
              deviceId =>
                deviceId !== undefined
                  ? activeSessions.cifraContenuto(
                      tacitusId,
                      content,
                      nowMs,
                      reqMsgId,
                      deviceId,
                    )
                  : activeSessions.cifraContenuto(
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
    actionCreator: messaggioFissatoRichiesto,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const { fissato, tacitusId, targetMessageId } = payload;
        if (!isValidPinTargetMessageId(targetMessageId)) {
          throw new Error('Messaggio da fissare non valido.');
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
        const ownId = ownIdFromState(state, resolvedPorts);
        const existingPins = conversazione.messaggiFissati ?? [];
        const previousEntry = existingPins.find(
          entry => entry.messageId === targetMessageId,
        );
        const evictedEntry =
          fissato &&
          !previousEntry &&
          existingPins.length >= MAX_PINNED_MESSAGES_PER_CHAT
            ? existingPins[0]
            : undefined;
        const outboxId = `pin:${tacitusId}:${targetMessageId}`;
        const existingQueuedPin = state.outbox?.items.find(
          item => item.kind === 'contatto.pin' && item.id === outboxId,
        );
        const capturedPreviousPinned: {
          fissatoIl: number;
          fissatoDa: TacitusId;
        } | null =
          existingQueuedPin?.kind === 'contatto.pin' &&
          existingQueuedPin.previousPinned !== undefined
            ? existingQueuedPin.previousPinned
            : previousEntry
              ? {
                  fissatoIl: previousEntry.fissatoIl,
                  fissatoDa: previousEntry.fissatoDa,
                }
              : null;
        const canSend = canDeliver1to1Now(state, tacitusId, activeSessions);
        const nowMs = resolvedPorts.clock();

        dispatch(
          messaggioFissatoApplicato({
            tacitusId,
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
            const reqMsgId = generaMessaggioId();
            const requests = inviaFrameSuDispositivi(
              getState() as RootState,
              tacitusId,
              activeSessions,
              activeRelay,
              deviceId =>
                deviceId !== undefined
                  ? activeSessions.cifraContenuto(
                      tacitusId,
                      content,
                      nowMs,
                      reqMsgId,
                      deviceId,
                    )
                  : activeSessions.cifraContenuto(
                      tacitusId,
                      content,
                      nowMs,
                      reqMsgId,
                    ),
            );
            if (requests.length > 0) {
              pendingPinFanouts.set(reqMsgId, {
                tacitusId,
                targetMessageId,
                ownId,
                previousEntry,
                evictedEntry,
                totalTargets: requests.length,
                succeededTargets: 0,
                failedTargets: 0,
              });
              for (const richiesta of requests) {
                pendingPins.set(richiesta, reqMsgId);
              }
            }
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            if (state.outbox !== undefined) {
              dispatch(
                outboxAccodata({
                  id: outboxId,
                  kind: 'contatto.pin',
                  contattoId: tacitusId,
                  messageId: targetMessageId,
                  pinned: fissato,
                  pinnedAt: nowMs,
                  creatoIl: nowMs,
                  previousPinned: capturedPreviousPinned,
                }),
              );
            } else {
              rollbackContactPin(
                dispatch,
                tacitusId,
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
              id: outboxId,
              kind: 'contatto.pin',
              contattoId: tacitusId,
              messageId: targetMessageId,
              pinned: fissato,
              pinnedAt: nowMs,
              creatoIl: nowMs,
              previousPinned: capturedPreviousPinned,
            }),
          );
        } else {
          rollbackContactPin(
            dispatch,
            tacitusId,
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
      const pinKey = pendingPins.get(richiesta);
      if (pinKey) {
        pendingPins.delete(richiesta);
        const pin = pendingPinFanouts.get(pinKey);
        if (pin) {
          pin.succeededTargets += 1;
          if (pin.succeededTargets + pin.failedTargets >= pin.totalTargets) {
            pendingPinFanouts.delete(pinKey);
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
      const pinKey = pendingPins.get(payload.richiesta);
      if (pinKey) {
        pendingPins.delete(payload.richiesta);
        const pin = pendingPinFanouts.get(pinKey);
        if (pin) {
          pin.failedTargets += 1;
          const allFailed =
            pin.failedTargets === pin.totalTargets &&
            pin.succeededTargets === 0;
          if (
            allFailed ||
            pin.succeededTargets + pin.failedTargets >= pin.totalTargets
          ) {
            pendingPinFanouts.delete(pinKey);
          }
          if (allFailed) {
            let superseded = false;
            for (const other of pendingPinFanouts.values()) {
              if (
                other.tacitusId === pin.tacitusId &&
                other.targetMessageId === pin.targetMessageId
              ) {
                other.previousEntry = pin.previousEntry;
                other.evictedEntry = pin.evictedEntry;
                superseded = true;
                break;
              }
            }
            if (!superseded) {
              rollbackContactPin(
                dispatch,
                pin.tacitusId,
                pin.targetMessageId,
                pin.ownId,
                pin.previousEntry,
                pin.evictedEntry,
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
      pendingPinFanouts.clear();
      pendingPins.clear();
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
        const message = activeSessions.decifra(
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
              activeSessions,
              getState() as RootState,
              resolvedPorts,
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
            const vistaInTempoReale =
              resolvedPorts.messageVisibility.isMessageVisibleInViewport(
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
          if (contenuto?.type === 'chat.voice') {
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
                  vocale: contenuto.vocale,
                },
              }),
            );
            if (!drainingOfflineQueue) {
              dispatch(notificaMessaggioRichiesta(payload.tacitusId));
            }
            return;
          }
          if (contenuto?.type === 'chat.pin') {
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
            dispatch(
              messaggioFissatoApplicato({
                tacitusId: payload.tacitusId,
                targetMessageId: contenuto.targetMessageId,
                fissato: contenuto.pinned,
                fissatoIl: contenuto.pinnedAt,
                fissatoDa: payload.tacitusId,
              }),
            );
            dispatch(statoCrittograficoAggiornato());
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
        const creatoIl = resolvedPorts.clock();
        const messageId = generaMessaggioId();
        const canSend = canDeliver1to1Now(
          state,
          payload.tacitusId,
          activeSessions,
        );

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
    actionCreator: messaggioVocaleRichiesto,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const vocale = parseMessaggioVocale(payload.vocale);
        if (!vocale) {
          throw new Error('Messaggio vocale non valido.');
        }
        const state = getState() as RootState;
        if (
          !state.relazioni?.contatti?.[payload.tacitusId] ||
          state.relazioni?.blocchi?.[payload.tacitusId]
        ) {
          return;
        }
        const creatoIl = resolvedPorts.clock();
        const messageId = generaMessaggioId();
        const canSend = canDeliver1to1Now(
          state,
          payload.tacitusId,
          activeSessions,
        );

        dispatch(
          messaggioInviato({
            tacitusId: payload.tacitusId,
            messaggio: {
              id: messageId,
              direzione: 'inviato',
              testo: '',
              creatoIl,
              vocale,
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
              undefined,
              vocale,
            );
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            if (state.outbox !== undefined) {
              dispatch(
                outboxAccodata({
                  id: messageId,
                  kind: 'contatto.vocale',
                  contattoId: payload.tacitusId,
                  vocale,
                  creatoIl,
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
                    : 'Invio messaggio vocale non riuscito.',
                ),
              );
            }
          }
        } else if (state.outbox !== undefined) {
          dispatch(
            outboxAccodata({
              id: messageId,
              kind: 'contatto.vocale',
              contattoId: payload.tacitusId,
              vocale,
              creatoIl,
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
              : 'Invio messaggio vocale non riuscito.',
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
        activeSessions,
        activeRelay,
        getState,
        dispatch,
        resolvedPorts,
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
            activeSessions.pronta(payload.tacitusId)))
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
      sincronizzaRiconnessioniSalvate(state, activeRelay);
      if (state.outbox?.items.length) {
        const contactIds = new Set<TacitusId>();
        for (const item of state.outbox.items) {
          if (
            item.kind === 'contatto.messaggio' ||
            item.kind === 'contatto.reazione' ||
            item.kind === 'contatto.pin' ||
            item.kind === 'contatto.vocale'
          ) {
            contactIds.add(item.contattoId);
          }
        }
        contactIds.forEach(id => flushContactOutbox(id, getState, dispatch));
      }
    },
  });
};

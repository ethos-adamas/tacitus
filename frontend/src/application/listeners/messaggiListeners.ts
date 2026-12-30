import { isAnyOf } from '@reduxjs/toolkit';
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
  creaRitentiMessaggi,
  erroreConsegnaTemporaneo,
} from './ritentiMessaggi';
import { creaConsegneAggiornamenti } from './consegneAggiornamenti';
import { contattoAbilitato, registraFotoContatti } from './fotoProfiloContatti';
import {
  fotoProfiloRicevuta,
  supportoFotoProfiloRicevuto,
} from '../store/fotoProfiloSlice';
import { LEGACY_DEVICE_ID } from '../../infrastructure/secure-session/compositePeerKey';
import {
  codaDrenata,
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  erroreMessaggioRelayRicevuto,
  invioContattoCondivisoRichiesto,
  invioMessaggioRichiesto,
  inoltroTestoRichiesto,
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
  statoApplicazioneBloccato,
  ricevutaRiconnessioneSalvata,
  sessioneSicuraStabilita,
  statoCrittograficoAggiornato,
} from '../store/eventi';
import {
  isEditableMessage,
  modificaPiuRecente,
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
import { isFotoProfiloId } from '../../infrastructure/identity/fotoProfiloCodec';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../../infrastructure/messaging/contenutiMessaggio';
import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import { erroreMostrato } from '../store/feedbackSlice';
import { messaggioAggiornato, modificaRichiesta } from '../store/modifiche';
import type { StartListening } from '../store/listenerMiddleware';
import {
  outboxAccodata,
  verificaCapienzaOutbox,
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
): { signature: string; profilePhoto?: string | null } | undefined => {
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
  const known = 'profilePhoto' in parsed ? parsed.profilePhoto : undefined;
  return {
    signature: parsed.signature,
    ...(known === null || isFotoProfiloId(known)
      ? { profilePhoto: known }
      : {}),
  };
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
  soloOnline = false,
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
      !contattoAbilitato(currentState, tacitusId) ||
      currentState.identitaLocale.stato !== 'pronta' ||
      currentState.identitaLocale.identita.tacitusId !== identita.tacitusId ||
      !peerSupportaRicevuta(currentState, tacitusId)
    ) {
      return;
    }
    const content = JSON.stringify({
      type: RECONNECT_RECEIPT_TYPE,
      signature: toBase64Url(signature),
      profilePhoto:
        currentState.fotoProfilo.archivio.perIdentita[tacitusId]?.id ?? null,
    });
    const nowMs = ports.clock();
    if (soloOnline) {
      const online =
        currentState.relazioni.dispositiviOnlinePerContatto[tacitusId] ?? [];
      for (const id of sessioni.dispositiviPronti(tacitusId)) {
        if (!online.includes(id)) continue;
        const target = id === LEGACY_DEVICE_ID ? undefined : id;
        const body = sessioni.cifraContenuto(
          tacitusId,
          content,
          nowMs,
          undefined,
          target,
        );
        relayAttivo().inviaMessaggio(tacitusId, body, target);
        dispatch(statoCrittograficoAggiornato());
      }
      return;
    }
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
    retryable?: boolean;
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
  const modifiche = creaConsegneAggiornamenti();
  const ritenti = creaRitentiMessaggi<TacitusId>();
  let drainingOfflineQueue = false;
  registraFotoContatti(
    startListening,
    { ...resolvedPorts, secureSessions: activeSessions, getRelay: activeRelay },
    (peer, getState, dispatch) =>
      inviaRicevutaRiconnessione(
        peer,
        activeSessions,
        activeRelay,
        getState,
        dispatch,
        resolvedPorts,
        true,
      ),
    () => drainingOfflineQueue,
  );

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
    modifiche.azzera(tacitusId);
    ritenti.azzera(tacitusId);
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
      if (item.kind === 'contatto.modifica' && item.contattoId === tacitusId) {
        if (modifiche.inCorso(item)) continue;
        const target = state.conversazioni.perContatto[
          tacitusId
        ]?.messaggi.find(m => m.id === item.messageId);
        if (
          !target ||
          !isEditableMessage(target) ||
          target.modificatoIl !== item.creatoIl
        ) {
          dispatch(outboxRimossa(item.id));
          continue;
        }
        try {
          const content = serializeContenutoMessaggio({
            type: 'chat.edit',
            targetMessageId: item.messageId,
            text: target.testo,
          });
          const messageId = generaMessaggioId();
          const requests = inviaFrameSuDispositivi(
            state,
            tacitusId,
            activeSessions,
            activeRelay,
            deviceId =>
              deviceId === undefined
                ? activeSessions.cifraContenuto(
                    tacitusId,
                    content,
                    item.creatoIl,
                    messageId,
                  )
                : activeSessions.cifraContenuto(
                    tacitusId,
                    content,
                    item.creatoIl,
                    messageId,
                    deviceId,
                  ),
          );
          modifiche.inviata(item, requests);
          sentAny = true;
        } catch {
          break;
        }
      } else if (
        item.kind === 'contatto.messaggio' &&
        item.contattoId === tacitusId
      ) {
        if (pendingFanouts.has(item.id)) continue;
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
        if (pendingFanouts.has(item.id)) continue;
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

  const invioTesto = isAnyOf(invioMessaggioRichiesto, inoltroTestoRichiesto);
  startListening({
    matcher: invioTesto,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const tacitusId =
          typeof payload === 'string' ? payload : payload.tacitusId;
        const state = getState() as RootState;
        const conversazione = state.conversazioni.perContatto[tacitusId];
        if (!conversazione) return;
        const testo = (
          typeof payload === 'string' ? conversazione.bozza : payload.testo
        ).trim();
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
        const rispostaA =
          typeof payload === 'string'
            ? conversazione.rispostaInCorso
            : undefined;
        const canSend = canDeliver1to1Now(state, tacitusId, activeSessions);

        if (!verificaCapienzaOutbox(state.outbox, messageId, dispatch)) return;
        dispatch(
          messaggioInviato({
            tacitusId,
            ...(typeof payload !== 'string' ? { conservaBozza: true } : {}),
            messaggio: {
              id: messageId,
              direzione: 'inviato',
              testo,
              creatoIl,
              ...(rispostaA ? { rispostaA } : {}),
            },
          }),
        );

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
          if (canSend) flushContactOutbox(tacitusId, getState, dispatch);
        } else if (canSend) {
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

        if (
          !verificaCapienzaOutbox(
            state.outbox,
            `react:${tacitusId}:${targetMessageId}`,
            dispatch,
          )
        )
          return;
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

        if (!verificaCapienzaOutbox(state.outbox, outboxId, dispatch)) return;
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
    effect: ({ payload: richiesta }, { getState, dispatch }) => {
      modifiche.conclusa(richiesta, true, getState(), dispatch);
      const messageId = pendingSent.get(richiesta);
      if (messageId) {
        pendingSent.delete(richiesta);
        const fanout = pendingFanouts.get(messageId);
        if (fanout) {
          fanout.succeededTargets += 1;
          if (fanout.succeededTargets === 1 && getState().outbox)
            dispatch(outboxRimossa(messageId));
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
    effect: ({ payload }, { dispatch, getState }) => {
      const aggiornamento = modifiche.conclusa(
        payload.richiesta,
        false,
        getState(),
        dispatch,
      );
      if (
        aggiornamento &&
        'contattoId' in aggiornamento &&
        erroreConsegnaTemporaneo(payload.codice)
      ) {
        const { contattoId } = aggiornamento;
        ritenti.pianifica(contattoId, aggiornamento, getState, () =>
          flushContactOutbox(contattoId, getState, dispatch),
        );
        return;
      }
      const messageId = pendingSent.get(payload.richiesta);
      if (messageId) {
        pendingSent.delete(payload.richiesta);
        const fanout = pendingFanouts.get(messageId);
        if (fanout) {
          fanout.failedTargets += 1;
          if (erroreConsegnaTemporaneo(payload.codice)) fanout.retryable = true;
          if (
            fanout.failedTargets === fanout.totalTargets &&
            fanout.succeededTargets === 0
          ) {
            pendingFanouts.delete(messageId);
            const queued = getState().outbox?.items.find(
              entry => entry.id === messageId,
            );
            if (queued && fanout.retryable) {
              ritenti.pianifica(fanout.tacitusId, queued, getState, () =>
                flushContactOutbox(fanout.tacitusId, getState, dispatch),
              );
              return;
            }
            if (queued) dispatch(outboxRimossa(messageId));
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
    matcher: isAnyOf(relayDisconnesso, statoApplicazioneBloccato),
    effect: () => {
      ritenti.azzera();
      drainingOfflineQueue = false;
      pendingFanouts.clear();
      pendingSent.clear();
      pendingReactionFanouts.clear();
      pendingReactions.clear();
      pendingPinFanouts.clear();
      pendingPins.clear();
      modifiche.azzera();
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
    actionCreator: modificaRichiesta,
    effect: (
      { payload: { target, messageId, testo } },
      { dispatch, getState },
    ) => {
      if (target.scope === 'gruppo') return;
      const state = getState();
      const chat =
        target.scope === 'salvati'
          ? state.messaggiSalvati.dati
          : state.conversazioni.perContatto[target.tacitusId];
      if (!chat) return;
      const index = chat.messaggi.findIndex(item => item.id === messageId);
      const original = chat.messaggi[index];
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
        resolvedPorts.clock(),
        (original.modificatoIl ?? 0) + 1,
      );
      const messaggio = { ...original, testo: text, modificatoIl };
      if (target.scope === 'salvati') {
        dispatch(
          messaggioAggiornato({
            index,
            op: { kind: 'messaggio.salvato', messaggio },
          }),
        );
        return;
      }
      const contattoId = target.tacitusId;
      if (
        state.relazioni.relazioni[contattoId]?.stato !== 'attiva' ||
        state.relazioni.blocchi[contattoId]
      )
        return;
      const outboxId = `edit:${contattoId}:${messageId}`;
      if (!verificaCapienzaOutbox(state.outbox, outboxId, dispatch)) return;
      dispatch(
        messaggioAggiornato({
          index,
          op: { kind: 'messaggio.contatto', contattoId, messaggio },
        }),
      );
      dispatch(
        outboxAccodata({
          kind: 'contatto.modifica',
          id: outboxId,
          contattoId,
          messageId,
          creatoIl: modificatoIl,
        }),
      );
      flushContactOutbox(contattoId, getState, dispatch);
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
            // A valid duplicate receipt still describes this device's capabilities.
            if (contattoAbilitato(getState(), payload.tacitusId)) {
              dispatch(
                supportoFotoProfiloRicevuto({
                  peer: payload.tacitusId,
                  deviceId: payload.fromDeviceId ?? LEGACY_DEVICE_ID,
                  nota: receipt.profilePhoto,
                }),
              );
            }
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
          if (contenuto?.type === 'profile.photo') {
            if (contattoAbilitato(getState(), payload.tacitusId)) {
              dispatch(
                fotoProfiloRicevuta({
                  ownerId: payload.tacitusId,
                  foto: contenuto.foto,
                }),
              );
            }
            dispatch(statoCrittograficoAggiornato());
            return;
          }
          const alreadyExists =
            (getState() as RootState).conversazioni?.perContatto?.[
              payload.tacitusId
            ]?.messaggi.some(item => item.id === message.message_id) ?? false;
          if (contenuto?.type === 'chat.edit') {
            const contattoId = payload.tacitusId;
            const chat = getState().conversazioni.perContatto[contattoId];
            if (chat) {
              const index = chat.messaggi.findIndex(
                item => item.id === contenuto.targetMessageId,
              );
              const target = chat.messaggi[index];
              if (
                target?.direzione === 'ricevuto' &&
                modificaPiuRecente(target, contenuto.text, message.created_at)
              ) {
                dispatch(
                  messaggioAggiornato({
                    index,
                    op: {
                      kind: 'messaggio.contatto',
                      contattoId,
                      messaggio: {
                        ...target,
                        testo: contenuto.text,
                        modificatoIl: message.created_at,
                      },
                    },
                  }),
                );
              }
            }
            dispatch(statoCrittograficoAggiornato());
            return;
          }
          if (
            contenuto?.type === 'group.vote' ||
            contenuto?.type === 'group.vote.clear' ||
            contenuto?.type === 'group.poll'
          ) {
            dispatch(statoCrittograficoAggiornato());
            return;
          }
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
          if (contenuto?.type === 'chat.attachment') {
            dispatch(statoCrittograficoAggiornato());
            await resolvedPorts.attachmentInbox?.riceviAllegato({
              scope: 'contatto',
              scopeId: payload.tacitusId,
              fromId: payload.tacitusId,
              manifest: contenuto,
              creatoIl: message.created_at,
              notify: !drainingOfflineQueue,
            });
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
          const transferFrame: Parameters<typeof riceviAlbum> = [
            payload.tacitusId,
            message.content,
          ];
          if (resolvedPorts.attachmentInbox)
            transferFrame.push(resolvedPorts.attachmentInbox);
          if (await riceviFrameFileContatto(...transferFrame)) return;
          await riceviAlbum(...transferFrame);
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

        if (!verificaCapienzaOutbox(state.outbox, messageId, dispatch)) return;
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
          if (canSend)
            flushContactOutbox(payload.tacitusId, getState, dispatch);
        } else if (canSend) {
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
        const creatoIl = payload.creatoIl ?? resolvedPorts.clock();
        const messageId = payload.messageId ?? generaMessaggioId();
        const canSend = canDeliver1to1Now(
          state,
          payload.tacitusId,
          activeSessions,
        );

        if (!verificaCapienzaOutbox(state.outbox, messageId, dispatch)) return;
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
          if (canSend)
            flushContactOutbox(payload.tacitusId, getState, dispatch);
        } else if (canSend) {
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
          if ('contattoId' in item) {
            contactIds.add(item.contattoId);
          }
        }
        contactIds.forEach(id => flushContactOutbox(id, getState, dispatch));
      }
    },
  });
};

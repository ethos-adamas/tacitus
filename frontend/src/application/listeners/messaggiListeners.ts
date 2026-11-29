import {
  IdentityDocument,
  reconnectReceiptPayload,
  verifyReconnectReceipt,
} from '../../generated/tacitus_protocol';
import { riceviAlbum } from '../album/trasferimentiAlbum';
import {
  codaDrenata,
  contattoBloccato,
  contattoRimosso,
  erroreMessaggioRelayRicevuto,
  invioMessaggioRichiesto,
  messaggioCifratoRicevuto,
  messaggioConfermatoRelay,
  messaggioInviato,
  messaggioNonInviato,
  messaggioRicevuto,
  notificaMessaggioRichiesta,
  relayConnesso,
  relayDisconnesso,
  ricevutaRiconnessioneSalvata,
  sessioneSicuraStabilita,
  statoCrittograficoAggiornato,
} from '../store/eventi';
import { MAX_MESSAGE_LENGTH } from '../../domain/messaggi';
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
import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import { erroreMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { RootState } from '../store/store';
import type { GestoreSessioniSicure } from '../../infrastructure/secure-session/sessioniSicure';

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
  const ownId =
    state.identitaLocale?.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : leggiIdentitaLocale().tacitusId;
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

export const registerMessaggiListeners = (
  startListening: StartListening,
  sessioni: GestoreSessioniSicure,
  relayAttivo: () => RelayCommands = leggiRelay,
): void => {
  const pendingSent = new Map<
    string,
    { tacitusId: TacitusId; messageId: string; testo: string }
  >();
  let drainingOfflineQueue = false;

  startListening({
    actionCreator: invioMessaggioRichiesto,
    effect: ({ payload: tacitusId }, { dispatch, getState }) => {
      try {
        const state = getState() as RootState;
        const testo = state.conversazioni.perContatto[tacitusId].bozza.trim();
        if (!testo) return;
        if (testo.length > MAX_MESSAGE_LENGTH) {
          throw new Error('Il Messaggio supera il limite consentito.');
        }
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
        const creatoIl = Date.now();
        const messageId = crypto.randomUUID();
        const body = sessioni.cifra(tacitusId, testo, creatoIl);
        const richiesta = relayAttivo().inviaMessaggio(tacitusId, body);
        if (typeof richiesta === 'string') {
          pendingSent.set(richiesta, { tacitusId, messageId, testo });
        }
        dispatch(
          messaggioInviato({
            tacitusId,
            messaggio: {
              id: messageId,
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
    actionCreator: messaggioConfermatoRelay,
    effect: ({ payload: richiesta }) => {
      pendingSent.delete(richiesta);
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
    },
  });

  startListening({
    actionCreator: relayDisconnesso,
    effect: () => {
      drainingOfflineQueue = false;
      pendingSent.clear();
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
      pendingSent.forEach((item, key) => {
        if (item.tacitusId === tacitusId) pendingSent.delete(key);
      });
    },
  });

  startListening({
    actionCreator: contattoBloccato,
    effect: ({ payload: tacitusId }) => {
      pendingSent.forEach((item, key) => {
        if (item.tacitusId === tacitusId) pendingSent.delete(key);
      });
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
          dispatch(statoCrittograficoAggiornato());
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
    actionCreator: sessioneSicuraStabilita,
    effect: async ({ payload: tacitusId }, { dispatch, getState }) => {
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

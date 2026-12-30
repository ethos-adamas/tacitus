import { isAnyOf } from '@reduxjs/toolkit';
import type { Messaggio } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import type { LocalIdentity } from '../../infrastructure/identity/identityProvider';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';
import {
  consensoFotoCambiato,
  progressoAlbumCambiato,
  ricezioneFotoCambiata,
} from '../store/albumSlice';
import {
  contattoBloccato,
  contattoRimosso,
  messaggioInviato,
  messaggioRicevuto,
  notificaMessaggioRichiesta,
  presenzaContattoCambiata,
  relazioneDisattivata,
  relayDisconnesso,
  statoApplicazioneBloccato,
  statoCrittograficoAggiornato,
} from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import { identitaLocaleAssente } from '../store/identitaLocaleSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { AppStore } from '../store/rootReducer';
import { sendEncryptedPeerContentFrame } from './sendEncryptedPeerFrame';
import type { AttachmentInbox } from './allegati';

export type DirectTransferFrameBase = {
  id: string;
};

export type DirectOutgoingChunk<TFrame extends DirectTransferFrameBase> =
  Readonly<{
    frame: TFrame;
    isAck: (reply: TFrame) => boolean;
    progressText: string;
  }>;

export type DirectTransferStore = Pick<AppStore, 'dispatch' | 'getState'>;

export type DirectTransferStrategy<
  TInput,
  TPrepared extends { id: string },
  TIncomingState extends { id: string },
  TFrame extends DirectTransferFrameBase,
> = Readonly<{
  maxPendingOffers?: number;
  offerTimeoutMs?: number;
  chunkTimeoutMs?: number;
  chunkDelayMs: number;
  reportParseErrors?: boolean;
  requiresConsent?: (item: TPrepared | TIncomingState) => boolean;
  messages: Readonly<{
    notInitialized: string;
    busy: string;
    sessionNotReady: string;
    waitingConsent: string;
    interrupted: string;
    timeout: string;
    rejected: string;
    sendFallback: string;
    quotaExceeded: string;
    genericFallback: string;
    invalidReceived: string;
  }>;
  prepareOutgoing: (input: TInput) => Promise<TPrepared> | TPrepared;
  preparingProgressText: (prepared: TPrepared) => string;
  saveOutgoing: (
    identity: LocalIdentity,
    peer: TacitusId,
    prepared: TPrepared,
  ) => Promise<void>;
  buildOfferFrame: (prepared: TPrepared) => TFrame;
  buildAnswerFrame: (id: string, accepted: boolean) => TFrame;
  buildCancelFrame: (id: string) => TFrame;
  iterateOutgoingChunks: (
    prepared: TPrepared,
  ) => Iterable<DirectOutgoingChunk<TFrame>>;
  buildSentMessage: (prepared: TPrepared, creatoIl: number) => Messaggio;
  parseIncomingFrame: (content: string) => TFrame | undefined;
  classifyFrame: (
    frame: TFrame,
  ) => 'offer' | 'answer' | 'chunk' | 'ack' | 'cancel';
  isRejectionReply: (frame: TFrame) => boolean;
  isAcceptedAnswer: (frame: TFrame) => boolean;
  dispatchRejected?: (dispatch: AppStore['dispatch'], peer: TacitusId) => void;
  createIncomingState: (offerFrame: TFrame) => TIncomingState;
  dispatchOfferReceived: (
    dispatch: AppStore['dispatch'],
    peer: TacitusId,
    state: TIncomingState,
  ) => void;
  dispatchOfferClosed: (
    dispatch: AppStore['dispatch'],
    peer: TacitusId,
  ) => void;
  acceptedProgressText: (state: TIncomingState) => string;
  applyIncomingChunk: (
    state: TIncomingState,
    chunkFrame: TFrame,
    isStillActive: () => boolean,
  ) => Promise<
    | { aborted: true }
    | {
        aborted?: false;
        completed: boolean;
        ackFrame: TFrame;
        progressText: string;
      }
  >;
  saveIncoming: (
    identity: LocalIdentity,
    peer: TacitusId,
    state: TIncomingState,
  ) => Promise<void>;
  buildReceivedMessage: (state: TIncomingState, creatoIl: number) => Messaggio;
  cleanupStorage: (peer: TacitusId, transferId?: string) => Promise<void>;
}>;

export type DirectOfferTransferController<TInput> = Readonly<{
  respond: (peer: TacitusId, accepted: boolean) => void;
  rejectAndBlock: (peer: TacitusId) => void;
  send: (peer: TacitusId, input: TInput) => Promise<boolean>;
  receive: (
    peer: TacitusId,
    content: string,
    inbox?: AttachmentInbox,
  ) => Promise<boolean>;
  cancel: (peer?: TacitusId, notifyPeer?: boolean) => void;
  registerListeners: (
    startListening: StartListening,
    appStore: DirectTransferStore,
  ) => void;
}>;

const DEFAULT_MAX_PENDING_OFFERS = 5;
const DEFAULT_OFFER_TIMEOUT_MS = 120_000;
const DEFAULT_CHUNK_TIMEOUT_MS = 30_000;

export const createDirectOfferTransferController = <
  TInput,
  TPrepared extends { id: string },
  TIncomingState extends { id: string },
  TFrame extends DirectTransferFrameBase,
>(
  strategy: DirectTransferStrategy<TInput, TPrepared, TIncomingState, TFrame>,
): DirectOfferTransferController<TInput> => {
  type IncomingRecord = {
    peer: TacitusId;
    state: TIncomingState;
    accepted: boolean;
    timer?: ReturnType<typeof setTimeout>;
  };

  type OutgoingRecord = {
    peer: TacitusId;
    id: string;
    cancelledByPeer: boolean;
    next?: (frame: TFrame) => void;
    reject?: (reason: Error) => void;
  };

  const maxPendingOffers =
    strategy.maxPendingOffers ?? DEFAULT_MAX_PENDING_OFFERS;
  const offerTimeoutMs = strategy.offerTimeoutMs ?? DEFAULT_OFFER_TIMEOUT_MS;
  const chunkTimeoutMs = strategy.chunkTimeoutMs ?? DEFAULT_CHUNK_TIMEOUT_MS;
  const requiresConsent = strategy.requiresConsent ?? (() => true);

  let store: DirectTransferStore | undefined;
  const incoming = new Map<TacitusId, IncomingRecord>();
  let outgoing: OutgoingRecord | undefined;

  const sendFrame = (peer: TacitusId, frame: TFrame): void => {
    sendEncryptedPeerContentFrame({
      state: store?.getState(),
      peer,
      payload: JSON.stringify(frame),
    });
  };

  const report = (reason: unknown): void => {
    store?.dispatch(
      erroreMostrato(
        reason instanceof DOMException && reason.name === 'QuotaExceededError'
          ? strategy.messages.quotaExceeded
          : reason instanceof Error
            ? reason.message
            : strategy.messages.genericFallback,
      ),
    );
  };

  const progress = (tacitusId: TacitusId, testo?: string): void => {
    store?.dispatch(progressoAlbumCambiato({ tacitusId, testo }));
  };

  const removeIncoming = (transfer: IncomingRecord): void => {
    clearTimeout(transfer.timer);
    if (incoming.get(transfer.peer) !== transfer) return;
    incoming.delete(transfer.peer);
    if (store && requiresConsent(transfer.state)) {
      strategy.dispatchOfferClosed(store.dispatch, transfer.peer);
    }
    progress(transfer.peer);
  };

  const cancelIncomingWithFrame = (transfer: IncomingRecord): void => {
    removeIncoming(transfer);
    try {
      sendFrame(transfer.peer, strategy.buildCancelFrame(transfer.state.id));
    } catch {
      /* disconnected */
    }
  };

  const touch = (transfer: IncomingRecord, timeout = chunkTimeoutMs): void => {
    clearTimeout(transfer.timer);
    transfer.timer = setTimeout(() => {
      cancelIncomingWithFrame(transfer);
      store?.dispatch(statoCrittograficoAggiornato());
      report(new Error(strategy.messages.timeout));
    }, timeout);
  };

  const allowed = (peer: TacitusId): boolean => {
    if (!store) return false;
    const state = store.getState();
    return (
      !!state.relazioni.contatti[peer] &&
      !state.relazioni.blocchi[peer] &&
      state.album.preferenze.abilitate &&
      state.album.preferenze.contatti[peer] !== 'block'
    );
  };

  const waitForReply = (
    transfer: OutgoingRecord,
    frame: TFrame,
    match: (reply: TFrame) => boolean,
    timeout: number,
  ): Promise<void> =>
    new Promise((resolve, reject) => {
      const finish = (reason?: Error) => {
        clearTimeout(timer);
        transfer.next = undefined;
        transfer.reject = undefined;
        if (reason) reject(reason);
        else resolve();
      };
      const timer = setTimeout(
        () => finish(new Error(strategy.messages.timeout)),
        timeout,
      );
      transfer.reject = finish;
      transfer.next = reply => {
        if (strategy.isRejectionReply(reply)) {
          transfer.cancelledByPeer = true;
          const declined = strategy.classifyFrame(reply) === 'answer';
          if (declined && store)
            strategy.dispatchRejected?.(store.dispatch, transfer.peer);
          finish(
            new Error(
              declined
                ? strategy.messages.rejected
                : strategy.messages.interrupted,
            ),
          );
        } else if (match(reply)) {
          finish();
        }
      };
      try {
        sendFrame(transfer.peer, frame);
      } catch (reason) {
        finish(
          reason instanceof Error
            ? reason
            : new Error(strategy.messages.sendFallback),
        );
      }
    });

  const respond = (peer: TacitusId, accepted: boolean): void => {
    const transfer = incoming.get(peer);
    if (!transfer) return;
    let shouldAccept = accepted;
    if (shouldAccept && !allowed(peer)) shouldAccept = false;
    if (
      shouldAccept &&
      [...incoming.values()].some(item => item !== transfer && item.accepted)
    ) {
      shouldAccept = false;
    }
    if (shouldAccept) {
      transfer.accepted = true;
      // An automatic file.answer only starts the classic chunk protocol.
      // It must never authorize the next photo or video.
      if (store && requiresConsent(transfer.state)) {
        store.dispatch(
          consensoFotoCambiato({ tacitusId: peer, consenso: 'allow' }),
        );
        strategy.dispatchOfferClosed(store.dispatch, peer);
      }
      progress(peer, strategy.acceptedProgressText(transfer.state));
      touch(transfer, chunkTimeoutMs);
    } else {
      removeIncoming(transfer);
    }
    try {
      sendFrame(
        peer,
        strategy.buildAnswerFrame(transfer.state.id, shouldAccept),
      );
      if (!shouldAccept) {
        store?.dispatch(statoCrittograficoAggiornato());
      }
    } catch (reason) {
      removeIncoming(transfer);
      store?.dispatch(statoCrittograficoAggiornato());
      report(reason);
    }
  };

  const rejectAndBlock = (peer: TacitusId): void => {
    respond(peer, false);
    store?.dispatch(
      consensoFotoCambiato({ tacitusId: peer, consenso: 'block' }),
    );
  };

  const send = async (peer: TacitusId, input: TInput): Promise<boolean> => {
    if (!store) throw new Error(strategy.messages.notInitialized);
    if (outgoing) throw new Error(strategy.messages.busy);
    if (!sessioniSicureAttive.pronta(peer)) {
      throw new Error(strategy.messages.sessionNotReady);
    }
    const prepared = await strategy.prepareOutgoing(input);
    if (outgoing) throw new Error(strategy.messages.busy);
    const identity = leggiIdentitaLocale();
    const transfer: OutgoingRecord = {
      peer,
      id: prepared.id,
      cancelledByPeer: false,
    };
    outgoing = transfer;
    const creatoIl = Date.now();
    let completed = false;
    let sentAnyFrame = false;
    try {
      progress(peer, strategy.preparingProgressText(prepared));
      await strategy.saveOutgoing(identity, peer, prepared);
      if (outgoing !== transfer) {
        throw new Error(strategy.messages.interrupted);
      }
      if (requiresConsent(prepared))
        progress(peer, strategy.messages.waitingConsent);
      sentAnyFrame = true;
      await waitForReply(
        transfer,
        strategy.buildOfferFrame(prepared),
        strategy.isAcceptedAnswer,
        offerTimeoutMs,
      );
      for (const chunk of strategy.iterateOutgoingChunks(prepared)) {
        if (strategy.chunkDelayMs > 0) {
          await new Promise(resolve =>
            setTimeout(resolve, strategy.chunkDelayMs),
          );
        }
        if (outgoing !== transfer) {
          throw new Error(strategy.messages.interrupted);
        }
        progress(peer, chunk.progressText);
        await waitForReply(transfer, chunk.frame, chunk.isAck, chunkTimeoutMs);
      }
      if (outgoing !== transfer || !store.getState().relazioni.contatti[peer]) {
        throw new Error(strategy.messages.interrupted);
      }
      store.dispatch(
        messaggioInviato({
          tacitusId: peer,
          messaggio: strategy.buildSentMessage(prepared, creatoIl),
        }),
      );
      completed = true;
    } catch (reason) {
      if (sentAnyFrame && !transfer.cancelledByPeer) {
        try {
          sendFrame(peer, strategy.buildCancelFrame(prepared.id));
        } catch {
          /* disconnected */
        }
      }
      report(reason);
    } finally {
      if (sentAnyFrame) {
        store.dispatch(statoCrittograficoAggiornato());
      }
      if (outgoing === transfer) {
        outgoing = undefined;
        progress(peer);
      }
      if (!completed) {
        await strategy.cleanupStorage(peer, prepared.id).catch(() => undefined);
      }
    }
    return completed;
  };

  const receive = async (
    peer: TacitusId,
    content: string,
    inbox?: AttachmentInbox,
  ): Promise<boolean> => {
    let frame: TFrame | undefined;
    if (strategy.reportParseErrors) {
      try {
        frame = strategy.parseIncomingFrame(content);
      } catch (reason) {
        report(reason);
        return true;
      }
    } else {
      frame = strategy.parseIncomingFrame(content);
    }
    if (!frame) return false;

    const kind = strategy.classifyFrame(frame);
    if (
      (kind === 'answer' || kind === 'cancel') &&
      inbox?.controlloAllegato(
        peer,
        frame.id,
        kind === 'cancel' ? 'cancel' : strategy.isAcceptedAnswer(frame),
      )
    )
      return true;

    if (kind === 'offer') {
      const busy =
        !allowed(peer) ||
        incoming.has(peer) ||
        incoming.size >= maxPendingOffers ||
        [...incoming.values()].some(item => item.accepted);
      if (busy) {
        try {
          sendFrame(peer, strategy.buildAnswerFrame(frame.id, false));
        } catch {
          /* disconnected */
        }
        store?.dispatch(statoCrittograficoAggiornato());
        return true;
      }
      const state = strategy.createIncomingState(frame);
      const transfer: IncomingRecord = { peer, state, accepted: false };
      incoming.set(peer, transfer);
      touch(transfer, offerTimeoutMs);
      if (
        !requiresConsent(state) ||
        store?.getState().album.preferenze.contatti[peer] === 'allow'
      ) {
        respond(peer, true);
      } else if (store) {
        strategy.dispatchOfferReceived(store.dispatch, peer, state);
        store.dispatch(notificaMessaggioRichiesta(peer));
      }
      return true;
    }

    if (outgoing?.peer === peer && outgoing.id === frame.id) {
      outgoing.next?.(frame);
    }

    const transfer = incoming.get(peer);
    if (!transfer || transfer.state.id !== frame.id) return true;

    if (kind === 'cancel') {
      removeIncoming(transfer);
      store?.dispatch(statoCrittograficoAggiornato());
      return true;
    }

    if (kind !== 'chunk') return true;

    try {
      if (!allowed(peer) || !transfer.accepted) {
        throw new Error(strategy.messages.invalidReceived);
      }
      const isStillActive = () =>
        incoming.get(peer) === transfer && allowed(peer);
      const applied = await strategy.applyIncomingChunk(
        transfer.state,
        frame,
        isStillActive,
      );
      if (applied.aborted) {
        return true;
      }
      progress(peer, applied.progressText);
      if (applied.completed) {
        await strategy.saveIncoming(
          leggiIdentitaLocale(),
          peer,
          transfer.state,
        );
        if (!isStillActive()) {
          await strategy
            .cleanupStorage(peer, transfer.state.id)
            .catch(() => undefined);
          return true;
        }
        store?.dispatch(
          messaggioRicevuto({
            tacitusId: peer,
            messaggio: strategy.buildReceivedMessage(
              transfer.state,
              Date.now(),
            ),
          }),
        );
        store?.dispatch(notificaMessaggioRichiesta(peer));
        removeIncoming(transfer);
      } else {
        touch(transfer, chunkTimeoutMs);
      }
      sendFrame(peer, applied.ackFrame);
      if (applied.completed) {
        store?.dispatch(statoCrittograficoAggiornato());
      }
    } catch (reason) {
      cancelIncomingWithFrame(transfer);
      store?.dispatch(statoCrittograficoAggiornato());
      report(reason);
    }
    return true;
  };

  const cancel = (peer?: TacitusId, notifyPeer = true): void => {
    let cancelledIncoming = false;
    for (const transfer of [...incoming.values()]) {
      if (!peer || transfer.peer === peer) {
        cancelledIncoming = true;
        if (notifyPeer) {
          cancelIncomingWithFrame(transfer);
        } else {
          removeIncoming(transfer);
        }
      }
    }
    if (cancelledIncoming && notifyPeer) {
      store?.dispatch(statoCrittograficoAggiornato());
    }
    if (outgoing && (!peer || outgoing.peer === peer)) {
      const active = outgoing;
      outgoing = undefined;
      if (!notifyPeer) {
        active.cancelledByPeer = true;
      }
      active.reject?.(new Error(strategy.messages.interrupted));
      progress(active.peer);
    }
  };

  const resetWithoutSending = (): void => {
    for (const transfer of [...incoming.values()]) {
      clearTimeout(transfer.timer);
    }
    incoming.clear();
    if (outgoing) {
      const active = outgoing;
      outgoing = undefined;
      active.cancelledByPeer = true;
      active.reject?.(new Error(strategy.messages.interrupted));
    }
  };

  const registerListeners = (
    startListening: StartListening,
    appStore: DirectTransferStore,
  ): void => {
    resetWithoutSending();
    store = appStore;

    startListening({
      matcher: isAnyOf(contattoRimosso, contattoBloccato),
      effect: action => {
        if (contattoRimosso.match(action) || contattoBloccato.match(action)) {
          cancel(action.payload, false);
          void strategy.cleanupStorage(action.payload).catch(report);
        }
      },
    });

    startListening({
      matcher: isAnyOf(
        relayDisconnesso,
        identitaLocaleAssente,
        statoApplicazioneBloccato,
      ),
      effect: () => {
        cancel(undefined, false);
      },
    });

    startListening({
      actionCreator: relazioneDisattivata,
      effect: ({ payload }) => {
        cancel(payload, false);
      },
    });

    startListening({
      actionCreator: presenzaContattoCambiata,
      effect: ({ payload }) => {
        if (!payload.online) cancel(payload.tacitusId, false);
      },
    });

    startListening({
      actionCreator: consensoFotoCambiato,
      effect: ({ payload }) => {
        if (payload.consenso !== 'allow') {
          const transfer = incoming.get(payload.tacitusId);
          if (
            transfer &&
            (payload.consenso === 'block' ||
              (transfer.accepted && requiresConsent(transfer.state)))
          ) {
            cancelIncomingWithFrame(transfer);
            store?.dispatch(statoCrittograficoAggiornato());
          }
        }
      },
    });

    startListening({
      actionCreator: ricezioneFotoCambiata,
      effect: ({ payload: enabled }) => {
        if (!enabled) {
          let cancelled = false;
          for (const transfer of [...incoming.values()]) {
            cancelled = true;
            cancelIncomingWithFrame(transfer);
          }
          if (cancelled) {
            store?.dispatch(statoCrittograficoAggiornato());
          }
        }
      },
    });
  };

  return {
    respond,
    rejectAndBlock,
    send,
    receive,
    cancel,
    registerListeners,
  };
};

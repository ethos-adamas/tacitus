import { isAnyOf } from '@reduxjs/toolkit';
import type { GroupId, MessaggioGruppo } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import type { LocalIdentity } from '../../infrastructure/identity/identityProvider';
import {
  serializeContenutoMessaggio,
  type ContenutoMessaggio,
} from '../../infrastructure/messaging/contenutiMessaggio';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import type { GestoreSessioniGruppo } from '../../infrastructure/secure-session/sessioniGruppo';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { generaMessaggioId } from '../../infrastructure/secure-session/sessioniSicure';
import {
  progressoAlbumCambiato,
  ricezioneFotoCambiata,
} from '../store/albumSlice';
import {
  contattoBloccato,
  erroreMessaggioGruppoRelayRicevuto,
  gruppoSciolto,
  membroGruppoRimosso,
  messaggioGruppoConfermatoRelay,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  notificaGruppoRichiesta,
  relayDisconnesso,
  statoApplicazioneBloccato,
  statoCrittograficoAggiornato,
} from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import {
  gruppiCaricati,
  gruppoEliminatoLocalmente,
  gruppoStatoCambiato,
} from '../store/gruppiSlice';
import { identitaLocaleAssente } from '../store/identitaLocaleSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { AppStore, RootState } from '../store/rootReducer';

export type GroupTransferFrameBase = Extract<
  ContenutoMessaggio,
  { type: `group.album.${string}` | `group.file.${string}` }
>;

export type GroupOutgoingChunk<TFrame extends GroupTransferFrameBase> =
  Readonly<{
    frame: TFrame;
    progressText: string;
  }>;

export type GroupTransferStore = {
  dispatch: AppStore['dispatch'];
  getState: () => Partial<RootState> & Pick<RootState, 'album' | 'gruppi'>;
};

export type GroupSessionSender = Pick<
  GestoreSessioniGruppo,
  'cifraContenuto' | 'pronto'
>;

export type GroupTransferStrategy<
  TInput,
  TPrepared extends { id: string },
  TIncomingState extends { id: string },
  TFrame extends GroupTransferFrameBase,
> = Readonly<{
  maxIncomingTransfers: number;
  incomingTimeoutMs?: number;
  relayAckTimeoutMs?: number;
  chunkDelayMs?: number;
  messages: Readonly<{
    notRegistered: string;
    busy: string;
    offline: string;
    inactiveGroup: string;
    notReady: string;
    interrupted: string;
    timeout: string;
    sendFallback: string;
    quotaExceeded: string;
    genericFallback: string;
  }>;
  validateReady?: (
    state: Partial<RootState> & Pick<RootState, 'album' | 'gruppi'>,
    groupId: GroupId,
    sessioni: GroupSessionSender,
  ) => boolean;
  prepareOutgoing: (input: TInput) => Promise<TPrepared> | TPrepared;
  preparingProgressText: (prepared: TPrepared) => string;
  saveOutgoing: (
    identity: LocalIdentity,
    groupId: GroupId,
    prepared: TPrepared,
  ) => Promise<void>;
  buildStartFrame: (prepared: TPrepared) => TFrame;
  buildCancelFrame: (id: string) => TFrame;
  iterateOutgoingChunks: (
    prepared: TPrepared,
  ) => Iterable<GroupOutgoingChunk<TFrame>>;
  buildSentMessage: (
    prepared: TPrepared,
    identity: LocalIdentity,
    creatoIl: number,
  ) => MessaggioGruppo;
  classifyFrame: (frame: TFrame) => 'start' | 'chunk' | 'cancel';
  canAcceptStart?: (frame: TFrame) => boolean;
  createIncomingState: (startFrame: TFrame) => TIncomingState;
  startProgressText: (state: TIncomingState) => string;
  applyIncomingChunk: (
    state: TIncomingState,
    chunkFrame: TFrame,
    isStillActive: () => boolean,
  ) => Promise<
    | { aborted: true }
    | { aborted?: false; completed: boolean; progressText: string }
  >;
  saveIncoming: (
    identity: LocalIdentity,
    groupId: GroupId,
    state: TIncomingState,
    isOwnSibling?: boolean,
  ) => Promise<void>;
  buildReceivedMessage: (
    state: TIncomingState,
    fromId: TacitusId,
    nickname: string,
    creatoIl: number,
  ) => MessaggioGruppo;
  cleanupStorage: (groupId: GroupId, transferId?: string) => Promise<void>;
}>;

export type GroupBroadcastTransferController<
  TInput,
  TFrame extends GroupTransferFrameBase,
> = Readonly<{
  send: (groupId: GroupId, input: TInput) => Promise<boolean>;
  receive: (
    groupId: GroupId,
    fromId: TacitusId,
    nickname: string,
    frame: TFrame,
    suppressNotification: boolean,
    fromDeviceId?: string,
  ) => Promise<void>;
  cancel: (groupId?: GroupId, fromId?: TacitusId) => void;
  registerListeners: (
    startListening: StartListening,
    appStore: GroupTransferStore,
    customSessioni?: GroupSessionSender,
    customRelay?: () => RelayCommands,
  ) => void;
}>;

const DEFAULT_INCOMING_TIMEOUT_MS = 60_000;
const DEFAULT_RELAY_ACK_TIMEOUT_MS = 30_000;

export const createGroupBroadcastTransferController = <
  TInput,
  TPrepared extends { id: string },
  TIncomingState extends { id: string },
  TFrame extends GroupTransferFrameBase,
>(
  strategy: GroupTransferStrategy<TInput, TPrepared, TIncomingState, TFrame>,
): GroupBroadcastTransferController<TInput, TFrame> => {
  type IncomingRecord = {
    key: string;
    groupId: GroupId;
    fromId: TacitusId;
    fromDeviceId?: string;
    isOwnSibling: boolean;
    nickname: string;
    state: TIncomingState;
    timer?: ReturnType<typeof setTimeout>;
  };

  type OutgoingRecord = {
    groupId: GroupId;
    id: string;
    suppressCancelFrame?: boolean;
    abort?: (reason: Error) => void;
  };

  type PendingRelayAck = {
    confirm: () => void;
    reject: (codice: string) => void;
  };

  const incomingTimeoutMs =
    strategy.incomingTimeoutMs ?? DEFAULT_INCOMING_TIMEOUT_MS;
  const relayAckTimeoutMs =
    strategy.relayAckTimeoutMs ?? DEFAULT_RELAY_ACK_TIMEOUT_MS;
  const chunkDelayMs = strategy.chunkDelayMs ?? 0;

  let store: GroupTransferStore | undefined;
  let sessioni: GroupSessionSender = sessioniGruppoAttive;
  let relayAttivo: () => RelayCommands = leggiRelay;

  const incoming = new Map<string, IncomingRecord>();
  const pendingRelayAcks = new Map<string, PendingRelayAck>();
  let outgoing: OutgoingRecord | undefined;

  const transferKey = (
    groupId: GroupId,
    fromId: TacitusId,
    id: string,
  ): string => `${groupId}:${fromId}:${id}`;

  const relayErrorMessage = (codice: string): string => {
    switch (codice) {
      case 'offline_queue_full':
        return 'Troppi messaggi in attesa per un membro del gruppo. Riprova più tardi.';
      case 'group_dissolved':
        return 'Questo gruppo è stato eliminato dal creatore.';
      case 'group_member_revoked':
        return 'Sei stato rimosso da questo gruppo.';
      case 'payload_too_large':
        return 'Dati inviati troppo grandi.';
      default:
        return strategy.messages.sendFallback;
    }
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

  const progress = (groupId: GroupId, testo?: string): void => {
    store?.dispatch(progressoAlbumCambiato({ tacitusId: groupId, testo }));
  };

  const hasActiveTransferForGroup = (groupId: GroupId): boolean => {
    if (outgoing?.groupId === groupId) return true;
    for (const transfer of incoming.values()) {
      if (transfer.groupId === groupId) return true;
    }
    return false;
  };

  const clearProgressIfIdle = (groupId: GroupId): void => {
    if (!hasActiveTransferForGroup(groupId)) {
      progress(groupId);
    }
  };

  const removeIncoming = (transfer: IncomingRecord): void => {
    clearTimeout(transfer.timer);
    if (incoming.get(transfer.key) !== transfer) return;
    incoming.delete(transfer.key);
    clearProgressIfIdle(transfer.groupId);
  };

  const touch = (transfer: IncomingRecord): void => {
    clearTimeout(transfer.timer);
    transfer.timer = setTimeout(() => {
      removeIncoming(transfer);
      report(new Error(strategy.messages.timeout));
    }, incomingTimeoutMs);
  };

  const ownIdFromState = (state: Partial<RootState>): TacitusId =>
    state.identitaLocale?.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : leggiIdentitaLocale().tacitusId;

  const localDeviceIdFromState = (
    state: Partial<RootState>,
  ): string | undefined => {
    if (state.dispositivi?.deviceIdLocale) {
      return state.dispositivi.deviceIdLocale;
    }
    try {
      return leggiIdentitaLocale().deviceId;
    } catch {
      return undefined;
    }
  };

  const isOwnSiblingSender = (
    state: Partial<RootState>,
    fromId: TacitusId,
    fromDeviceId?: string,
  ): boolean => {
    if (fromId !== ownIdFromState(state)) return false;
    if (!fromDeviceId || fromDeviceId === 'legacy') return false;
    const localDeviceId = localDeviceIdFromState(state);
    return !localDeviceId || fromDeviceId !== localDeviceId;
  };

  const allowedIncoming = (
    state: Partial<RootState> & Pick<RootState, 'album' | 'gruppi'>,
    groupId: GroupId,
    fromId: TacitusId,
    fromDeviceId?: string,
  ): boolean => {
    const gruppo = state.gruppi?.perGruppo?.[groupId];
    if (!gruppo || gruppo.stato !== 'attivo') return false;
    const ownId = ownIdFromState(state);
    if (fromId === ownId) {
      if (!isOwnSiblingSender(state, fromId, fromDeviceId)) return false;
      const member = gruppo.membri[fromId];
      const revoked = gruppo.revoche[fromId];
      return Boolean(member && (!revoked || revoked.epoca < member.epoca));
    }
    if (!state.album?.preferenze?.abilitate) return false;
    if (state.album.preferenze.contatti[fromId] === 'block') return false;
    if (state.relazioni?.blocchi?.[fromId]) return false;
    const member = gruppo.membri[fromId];
    const revoked = gruppo.revoche[fromId];
    return Boolean(member && (!revoked || revoked.epoca < member.epoca));
  };

  const sendFrame = (groupId: GroupId, frame: TFrame): string | void => {
    if (!store) throw new Error(strategy.messages.notRegistered);
    const body = sessioni.cifraContenuto(
      groupId,
      serializeContenutoMessaggio(frame),
      Date.now(),
      generaMessaggioId(),
    );
    return relayAttivo().inviaMessaggioGruppo(groupId, body);
  };

  const sendAndConfirm = (
    transfer: OutgoingRecord,
    groupId: GroupId,
    frame: TFrame,
  ): Promise<void> =>
    new Promise((resolve, reject) => {
      let requestId: string | undefined;
      const finish = (reason?: Error) => {
        clearTimeout(timer);
        if (requestId) pendingRelayAcks.delete(requestId);
        if (transfer.abort === abort) transfer.abort = undefined;
        if (reason) reject(reason);
        else resolve();
      };
      const timer = setTimeout(
        () => finish(new Error(strategy.messages.timeout)),
        relayAckTimeoutMs,
      );
      const abort = (reason: Error) => finish(reason);
      transfer.abort = abort;
      try {
        const richiesta = sendFrame(groupId, frame);
        if (typeof richiesta !== 'string') {
          finish();
          return;
        }
        requestId = richiesta;
        pendingRelayAcks.set(richiesta, {
          confirm: () => finish(),
          reject: codice => finish(new Error(relayErrorMessage(codice))),
        });
      } catch (reason) {
        finish(
          reason instanceof Error
            ? reason
            : new Error(strategy.messages.sendFallback),
        );
      }
    });

  const cancelInternal = (
    groupId?: GroupId,
    fromId?: TacitusId,
    notifyGroup = true,
  ): void => {
    for (const transfer of [...incoming.values()]) {
      const matchesGroup = !groupId || transfer.groupId === groupId;
      const matchesSender = !fromId || transfer.fromId === fromId;
      if (matchesGroup && matchesSender) {
        removeIncoming(transfer);
      }
    }
    if (!fromId && outgoing && (!groupId || outgoing.groupId === groupId)) {
      const active = outgoing;
      outgoing = undefined;
      if (!notifyGroup) {
        active.suppressCancelFrame = true;
      }
      active.abort?.(new Error(strategy.messages.interrupted));
      clearProgressIfIdle(active.groupId);
    }
  };

  const cancel = (groupId?: GroupId, fromId?: TacitusId): void => {
    cancelInternal(groupId, fromId, true);
  };

  const send = async (groupId: GroupId, input: TInput): Promise<boolean> => {
    if (!store) throw new Error(strategy.messages.notRegistered);
    if (outgoing) throw new Error(strategy.messages.busy);

    const initialState = store.getState();
    if (
      initialState.connessioneRelay !== undefined &&
      initialState.connessioneRelay !== 'online'
    ) {
      throw new Error(strategy.messages.offline);
    }
    const gruppo = initialState.gruppi.perGruppo[groupId];
    if (!gruppo || gruppo.stato !== 'attivo') {
      throw new Error(strategy.messages.inactiveGroup);
    }
    const isReady = strategy.validateReady
      ? strategy.validateReady(initialState, groupId, sessioni)
      : sessioni.pronto(groupId);
    if (!isReady) {
      throw new Error(strategy.messages.notReady);
    }

    const prepared = await strategy.prepareOutgoing(input);
    if (outgoing) throw new Error(strategy.messages.busy);

    const identity = leggiIdentitaLocale();
    const transfer: OutgoingRecord = { groupId, id: prepared.id };
    outgoing = transfer;
    const creatoIl = Date.now();
    let completed = false;
    let sentAnyFrame = false;
    try {
      progress(groupId, strategy.preparingProgressText(prepared));
      await strategy.saveOutgoing(identity, groupId, prepared);
      if (outgoing !== transfer) {
        throw new Error(strategy.messages.interrupted);
      }
      sentAnyFrame = true;
      await sendAndConfirm(
        transfer,
        groupId,
        strategy.buildStartFrame(prepared),
      );
      for (const chunk of strategy.iterateOutgoingChunks(prepared)) {
        if (chunkDelayMs > 0) {
          await new Promise(resolve => setTimeout(resolve, chunkDelayMs));
        }
        if (outgoing !== transfer) {
          throw new Error(strategy.messages.interrupted);
        }
        progress(groupId, chunk.progressText);
        await sendAndConfirm(transfer, groupId, chunk.frame);
      }
      const latestState = store.getState();
      if (
        outgoing !== transfer ||
        latestState.gruppi.perGruppo[groupId]?.stato !== 'attivo'
      ) {
        throw new Error(strategy.messages.interrupted);
      }
      store.dispatch(
        messaggioGruppoInviato({
          groupId,
          messaggio: strategy.buildSentMessage(prepared, identity, creatoIl),
        }),
      );
      completed = true;
    } catch (reason) {
      const latestState = store.getState();
      const stillActive =
        sentAnyFrame &&
        !transfer.suppressCancelFrame &&
        latestState.gruppi.perGruppo[groupId]?.stato === 'attivo' &&
        (latestState.connessioneRelay === undefined ||
          latestState.connessioneRelay === 'online') &&
        sessioni.pronto(groupId);
      if (stillActive) {
        try {
          sendFrame(groupId, strategy.buildCancelFrame(prepared.id));
        } catch {
          /* disconnected or unready */
        }
      }
      report(reason);
    } finally {
      if (sentAnyFrame) {
        store.dispatch(statoCrittograficoAggiornato());
      }
      if (outgoing === transfer) {
        outgoing = undefined;
        clearProgressIfIdle(groupId);
      }
      if (!completed) {
        await strategy
          .cleanupStorage(groupId, prepared.id)
          .catch(() => undefined);
      }
    }
    return completed;
  };

  const receive = async (
    groupId: GroupId,
    fromId: TacitusId,
    nickname: string,
    frame: TFrame,
    suppressNotification: boolean,
    fromDeviceId?: string,
  ): Promise<void> => {
    if (!store) return;
    const state = store.getState();
    if (!allowedIncoming(state, groupId, fromId, fromDeviceId)) return;
    const key = transferKey(groupId, fromId, frame.id);
    const kind = strategy.classifyFrame(frame);

    if (kind === 'start') {
      if (strategy.canAcceptStart && !strategy.canAcceptStart(frame)) return;
      const gruppo = state.gruppi.perGruppo[groupId];
      if (gruppo?.messaggi.some(messaggio => messaggio.id === frame.id)) return;
      if (incoming.has(key) || incoming.size >= strategy.maxIncomingTransfers) {
        return;
      }
      const transferState = strategy.createIncomingState(frame);
      const transfer: IncomingRecord = {
        key,
        groupId,
        fromId,
        ...(fromDeviceId !== undefined ? { fromDeviceId } : {}),
        isOwnSibling: isOwnSiblingSender(state, fromId, fromDeviceId),
        nickname,
        state: transferState,
      };
      incoming.set(key, transfer);
      touch(transfer);
      progress(groupId, strategy.startProgressText(transferState));
      return;
    }

    const transfer = incoming.get(key);
    if (!transfer) return;

    if (kind === 'cancel') {
      removeIncoming(transfer);
      return;
    }

    try {
      const isStillActive = () =>
        incoming.get(key) === transfer &&
        Boolean(
          store &&
          allowedIncoming(
            store.getState(),
            groupId,
            fromId,
            transfer.fromDeviceId,
          ),
        );
      const applied = await strategy.applyIncomingChunk(
        transfer.state,
        frame,
        isStillActive,
      );
      if (applied.aborted) {
        return;
      }
      progress(groupId, applied.progressText);
      if (applied.completed) {
        await strategy.saveIncoming(
          leggiIdentitaLocale(),
          groupId,
          transfer.state,
          transfer.isOwnSibling,
        );
        if (!isStillActive()) {
          await strategy
            .cleanupStorage(groupId, transfer.state.id)
            .catch(() => undefined);
          return;
        }
        const receivedMessage = strategy.buildReceivedMessage(
          transfer.state,
          fromId,
          nickname,
          Date.now(),
        );
        store.dispatch(
          messaggioGruppoRicevuto({
            groupId,
            messaggio: transfer.isOwnSibling
              ? { ...receivedMessage, direzione: 'inviato' }
              : receivedMessage,
          }),
        );
        if (!suppressNotification && !transfer.isOwnSibling) {
          store.dispatch(notificaGruppoRichiesta(groupId));
        }
        removeIncoming(transfer);
      } else {
        touch(transfer);
      }
    } catch (reason) {
      removeIncoming(transfer);
      report(reason);
    }
  };

  const registerListeners = (
    startListening: StartListening,
    appStore: GroupTransferStore,
    customSessioni: GroupSessionSender = sessioniGruppoAttive,
    customRelay: () => RelayCommands = leggiRelay,
  ): void => {
    cancelInternal(undefined, undefined, false);
    pendingRelayAcks.clear();
    store = appStore;
    sessioni = customSessioni;
    relayAttivo = customRelay;

    startListening({
      actionCreator: messaggioGruppoConfermatoRelay,
      effect: ({ payload: richiesta }) => {
        const pending = pendingRelayAcks.get(richiesta);
        if (!pending) return;
        pendingRelayAcks.delete(richiesta);
        pending.confirm();
      },
    });

    startListening({
      actionCreator: erroreMessaggioGruppoRelayRicevuto,
      effect: ({ payload }) => {
        const pending = pendingRelayAcks.get(payload.richiesta);
        if (!pending) return;
        pendingRelayAcks.delete(payload.richiesta);
        pending.reject(payload.codice);
      },
    });

    startListening({
      matcher: isAnyOf(
        relayDisconnesso,
        identitaLocaleAssente,
        statoApplicazioneBloccato,
        gruppiCaricati,
      ),
      effect: () => {
        cancelInternal(undefined, undefined, false);
        pendingRelayAcks.clear();
      },
    });

    startListening({
      actionCreator: gruppoEliminatoLocalmente,
      effect: ({ payload: groupId }) => {
        cancel(groupId);
        void strategy.cleanupStorage(groupId).catch(report);
      },
    });

    startListening({
      actionCreator: gruppoSciolto,
      effect: ({ payload: groupId }) => {
        cancel(groupId);
      },
    });

    startListening({
      actionCreator: gruppoStatoCambiato,
      effect: ({ payload }) => {
        if (payload.stato !== 'attivo') {
          cancel(payload.groupId);
        }
      },
    });

    startListening({
      actionCreator: membroGruppoRimosso,
      effect: ({ payload }) => {
        cancel(payload.groupId);
      },
    });

    startListening({
      actionCreator: contattoBloccato,
      effect: ({ payload: blockedId }) => {
        cancel(undefined, blockedId);
      },
    });

    startListening({
      actionCreator: ricezioneFotoCambiata,
      effect: ({ payload: enabled }) => {
        if (!enabled) {
          for (const transfer of [...incoming.values()]) {
            if (!transfer.isOwnSibling) {
              removeIncoming(transfer);
            }
          }
        }
      },
    });
  };

  return {
    send,
    receive,
    cancel,
    registerListeners,
  };
};

import { isAnyOf, type UnknownAction } from '@reduxjs/toolkit';
import {
  IdentityDocument,
  verifyGroupDissolve,
  verifyGroupMember,
  verifyGroupRevoke,
} from '../../generated/tacitus_protocol';
import {
  estraiMenzioniGruppo,
  isUtenteMenzionato,
  type GroupId,
  type RevocaGruppo,
} from '../../domain/gruppi';
import {
  isValidReactionEmoji,
  isValidReplyMessageId,
  MAX_MESSAGE_LENGTH,
  type RiferimentoRisposta,
} from '../../domain/messaggi';
import { parseTacitusId, type TacitusId } from '../../domain/tacitusId';
import { fromBase64Url } from '../../infrastructure/encoding/base64Url';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  parseContenutoMessaggio,
  serializeContenutoMessaggio,
} from '../../infrastructure/messaging/contenutiMessaggio';
import { riceviFrameAlbumGruppo } from '../album/trasferimentiAlbumGruppo';
import { riceviFrameFileGruppo } from '../files/trasferimentiFile';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import {
  ChiaveRicezioneGruppoAssenteError,
  type GestoreSessioniGruppo,
} from '../../infrastructure/secure-session/sessioniGruppo';
import {
  LEGACY_DEVICE_ID,
  generaMessaggioId,
} from '../../infrastructure/secure-session/sessioniSicure';
import {
  codaDrenata,
  contattoBloccato,
  contattoSbloccato,
  erroreGruppoRelayRicevuto,
  erroreMessaggioGruppoRelayRicevuto,
  gruppoRecuperatoDaSync,
  gruppoSciolto,
  gruppoScioltoDaVerificare,
  invioContattoCondivisoGruppoRichiesto,
  invioMessaggioGruppoRichiesto,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoDaVerificare,
  invitoGruppoRicevuto,
  membroGruppoOnlineRicevuto,
  membroGruppoRimosso,
  membroGruppoRimossoDaVerificare,
  membroGruppoUscitoRicevuto,
  messaggioGruppoCifratoRicevuto,
  messaggioGruppoConfermatoRelay,
  messaggioGruppoInviato,
  messaggioGruppoNonInviato,
  messaggioGruppoRicevuto,
  notificaGruppoRichiesta,
  notificaMenzioneGruppoRichiesta,
  pairwiseGruppoRicevuto,
  reazioneGruppoApplicata,
  reazioneGruppoRichiesta,
  relayConnesso,
  relayDisconnesso,
  sessioniGruppoRipristinate,
  statoCrittograficoAggiornato,
  statoGruppoApplicato,
  statoGruppoRicevuto,
} from '../store/eventi';
import {
  dispositivoCollegatoAggiunto,
  statoDispositiviAggiornato,
} from '../store/dispositiviSlice';
import {
  gruppiCaricati,
  gruppoEliminatoLocalmente,
  gruppoStatoCambiato,
  membroGruppoRimossoLocalmente,
  prontezzaGruppoCambiata,
} from '../store/gruppiSlice';
import { identitaLocaleAssente } from '../store/identitaLocaleSlice';
import { erroreMostrato } from '../store/feedbackSlice';
import type { StartListening } from '../store/listenerMiddleware';
import {
  outboxAccodata,
  outboxGruppoPulita,
  outboxRimossa,
} from '../store/outboxSlice';
import type { RootState } from '../store/store';

const ownIdFromState = (state: RootState): TacitusId =>
  state.identitaLocale?.stato === 'pronta'
    ? state.identitaLocale.identita.tacitusId
    : leggiIdentitaLocale().tacitusId;

const localDeviceIdSafe = (): string | undefined => {
  try {
    return leggiIdentitaLocale().deviceId;
  } catch {
    return undefined;
  }
};

const isOwnSiblingSender = (
  state: RootState,
  peerId: TacitusId,
  fromDeviceId?: string,
): boolean => {
  if (peerId !== ownIdFromState(state)) return false;
  if (!fromDeviceId || fromDeviceId === LEGACY_DEVICE_ID) return false;
  const localDev = localDeviceIdSafe();
  return !localDev || fromDeviceId !== localDev;
};

const isMembershipChangeEvent = isAnyOf(
  membroGruppoOnlineRicevuto,
  membroGruppoUscitoRicevuto,
  invitoGruppoAccettatoRicevuto,
);

const withCreatorDocument = <T>(
  creatorId: TacitusId,
  nickname: string,
  publicKeyB64: string,
  verify: (doc: IdentityDocument) => T,
): T | undefined => {
  let doc: IdentityDocument | undefined;
  try {
    doc = new IdentityDocument(nickname, fromBase64Url(publicKeyB64));
    if (parseTacitusId(doc.id) !== creatorId) return undefined;
    return verify(doc);
  } catch {
    return undefined;
  } finally {
    doc?.free();
  }
};

export const registerGruppiListeners = (
  startListening: StartListening,
  sessioniGruppo: GestoreSessioniGruppo,
  relayAttivo: () => RelayCommands = leggiRelay,
): void => {
  type BufferedGroupFrame =
    | {
        tipo: 'pairwise';
        payload: ReturnType<typeof pairwiseGruppoRicevuto>['payload'];
      }
    | {
        tipo: 'messaggio';
        payload: ReturnType<typeof messaggioGruppoCifratoRicevuto>['payload'];
      };

  type SyncToken = { global: number; group: number };

  const pendingReconnectSync = new Set<GroupId>();
  const pendingReconnectFrames = new Map<GroupId, BufferedGroupFrame[]>();
  const pendingGroupSent = new Map<
    string,
    {
      groupId: GroupId;
      messageId: string;
      testo: string;
      rispostaA?: RiferimentoRisposta;
    }
  >();
  const pendingGroupReactions = new Map<
    string,
    {
      groupId: GroupId;
      targetMessageId: string;
      autoreId: TacitusId;
      previousEmoji: string | null;
    }
  >();
  const pairwiseQueues = new Map<string, Promise<void>>();
  const pendingPairwiseTasks = new Map<string, number>();
  const lastMissingKeyRepairAt = new Map<string, number>();
  const MISSING_KEY_REPAIR_COOLDOWN_MS = 10_000;
  const groupGenerations = new Map<GroupId, number>();
  let globalGeneration = 0;
  let drainingOfflineQueue = false;

  const captureToken = (groupId: GroupId): SyncToken => ({
    global: globalGeneration,
    group: groupGenerations.get(groupId) ?? 0,
  });

  const isTokenCurrent = (groupId: GroupId, token: SyncToken): boolean =>
    token.global === globalGeneration &&
    token.group === (groupGenerations.get(groupId) ?? 0);

  const clearGroupSyncState = (groupId: GroupId) => {
    pendingReconnectSync.delete(groupId);
    pendingReconnectFrames.delete(groupId);
    pendingGroupSent.forEach((item, key) => {
      if (item.groupId === groupId) pendingGroupSent.delete(key);
    });
    pendingGroupReactions.forEach((item, key) => {
      if (item.groupId === groupId) pendingGroupReactions.delete(key);
    });
    const repairPrefix = `${groupId}:`;
    for (const key of Array.from(lastMissingKeyRepairAt.keys())) {
      if (key.startsWith(repairPrefix)) lastMissingKeyRepairAt.delete(key);
    }
    groupGenerations.set(groupId, (groupGenerations.get(groupId) ?? 0) + 1);
  };

  const clearAllGroupSyncState = () => {
    pendingReconnectSync.clear();
    pendingReconnectFrames.clear();
    pendingGroupSent.clear();
    pendingGroupReactions.clear();
    lastMissingKeyRepairAt.clear();
    globalGeneration += 1;
  };

  const enqueuePeerTask = (
    groupId: GroupId,
    peerId: TacitusId,
    fromDeviceId: string | undefined,
    task: () => Promise<void>,
  ) => {
    const key = `${groupId}:${peerId}:${fromDeviceId ?? LEGACY_DEVICE_ID}`;
    const next = (pairwiseQueues.get(key) ?? Promise.resolve()).then(task);
    const cleaned = next
      .catch(() => undefined)
      .finally(() => {
        if (pairwiseQueues.get(key) === cleaned) {
          pairwiseQueues.delete(key);
        }
      });
    pairwiseQueues.set(key, cleaned);
    return next;
  };

  const isActiveVerifiedPeer = (
    state: RootState,
    groupId: GroupId,
    peerId: TacitusId,
    _excludeOwn = false,
    fromDeviceId?: string,
  ): { ok: true; nickname: string; isOwnSibling: boolean } | { ok: false } => {
    const gruppo = state.gruppi.perGruppo[groupId];
    if (!gruppo || gruppo.stato !== 'attivo') return { ok: false };
    const ownId = ownIdFromState(state);
    const ownSibling = isOwnSiblingSender(state, peerId, fromDeviceId);
    if (peerId === ownId) {
      if (!ownSibling || !gruppo.membri[peerId]) return { ok: false };
      return {
        ok: true,
        nickname: gruppo.membri[peerId].nickname,
        isOwnSibling: true,
      };
    }
    if (state.relazioni?.blocchi?.[peerId]) return { ok: false };
    const member = gruppo.membri[peerId];
    const revoked = gruppo.revoche[peerId];
    if (!member || (revoked && revoked.epoca >= member.epoca)) {
      return { ok: false };
    }
    return { ok: true, nickname: member.nickname, isOwnSibling: false };
  };

  const processPairwise = async (
    payload: ReturnType<typeof pairwiseGruppoRicevuto>['payload'],
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
    token: SyncToken,
  ) => {
    if (!isTokenCurrent(payload.groupId, token)) return;
    const state = getState() as RootState;
    if (
      !isActiveVerifiedPeer(
        state,
        payload.groupId,
        payload.fromId,
        true,
        payload.fromDeviceId,
      ).ok
    ) {
      return;
    }

    const repairKey = `${payload.groupId}:${payload.fromId}:${payload.fromDeviceId || LEGACY_DEVICE_ID}`;
    try {
      const result = await sessioniGruppo.riceviPairwise(
        leggiIdentitaLocale(),
        payload.groupId,
        payload.fromId,
        payload.kind,
        payload.body,
        payload.fromDeviceId,
      );
      if (!isTokenCurrent(payload.groupId, token)) return;
      if (payload.kind === 'sender_key') {
        lastMissingKeyRepairAt.delete(repairKey);
      } else {
        lastMissingKeyRepairAt.set(repairKey, Date.now());
      }
      syncProntezza(
        payload.groupId,
        getState() as RootState,
        result.pronto,
        dispatch,
      );
      if (result.pronto) {
        flushGroupOutbox(payload.groupId, getState, dispatch);
      }
      dispatch(statoCrittograficoAggiornato());
    } catch {
      if (!isTokenCurrent(payload.groupId, token)) return;
      syncProntezza(
        payload.groupId,
        getState() as RootState,
        sessioniGruppo.pronto(payload.groupId),
        dispatch,
      );
      dispatch(
        erroreMostrato('Impossibile completare la protezione del gruppo.'),
      );
    }
  };

  const processGroupMessage = async (
    payload: ReturnType<typeof messaggioGruppoCifratoRicevuto>['payload'],
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
    token: SyncToken,
    suppressNotification: boolean,
  ) => {
    if (!isTokenCurrent(payload.groupId, token)) return;
    try {
      const state = getState() as RootState;
      const peer = isActiveVerifiedPeer(
        state,
        payload.groupId,
        payload.fromId,
        false,
        payload.fromDeviceId,
      );
      if (!peer.ok) return;

      const message = sessioniGruppo.decifraMessaggio(
        payload.groupId,
        payload.fromId,
        payload.body,
        payload.fromDeviceId,
      );
      const direction = peer.isOwnSibling
        ? ('inviato' as const)
        : ('ricevuto' as const);
      const shouldNotify = !suppressNotification && !peer.isOwnSibling;
      const alreadyExists = state.gruppi.perGruppo[
        payload.groupId
      ]?.messaggi.some(item => item.id === message.message_id);

      if (message.content !== undefined) {
        const contenuto = parseContenutoMessaggio(message.content);
        if (!contenuto) {
          dispatch(statoCrittograficoAggiornato());
          return;
        }
        if (contenuto.type === 'chat.reply') {
          if (alreadyExists) {
            dispatch(statoCrittograficoAggiornato());
            return;
          }
          const ownId = ownIdFromState(state);
          const ownNickname =
            state.identitaLocale.stato === 'pronta'
              ? state.identitaLocale.identita.nickname
              : undefined;
          const messaggio = {
            id: message.message_id,
            mittenteId: payload.fromId,
            mittenteNickname: peer.nickname,
            direzione: direction,
            testo: contenuto.text,
            creatoIl: message.created_at,
            rispostaA: contenuto.replyTo,
            ...(contenuto.mentions?.length
              ? { menzioni: contenuto.mentions }
              : {}),
          };
          dispatch(
            messaggioGruppoRicevuto({
              groupId: payload.groupId,
              messaggio,
            }),
          );
          if (shouldNotify) {
            dispatch(
              isUtenteMenzionato(messaggio, ownId, ownNickname)
                ? notificaMenzioneGruppoRichiesta(payload.groupId)
                : notificaGruppoRichiesta(payload.groupId),
            );
          }
          return;
        }
        if (contenuto.type === 'chat.contact') {
          if (alreadyExists) {
            dispatch(statoCrittograficoAggiornato());
            return;
          }
          dispatch(
            messaggioGruppoRicevuto({
              groupId: payload.groupId,
              messaggio: {
                id: message.message_id,
                mittenteId: payload.fromId,
                mittenteNickname: peer.nickname,
                direzione: direction,
                testo: '',
                creatoIl: message.created_at,
                contattoCondiviso: {
                  tacitusId: contenuto.tacitusId,
                  nickname: contenuto.nickname,
                },
              },
            }),
          );
          if (shouldNotify) {
            dispatch(notificaGruppoRichiesta(payload.groupId));
          }
          return;
        }
        if (contenuto.type === 'chat.mention') {
          if (alreadyExists) {
            dispatch(statoCrittograficoAggiornato());
            return;
          }
          const ownId = ownIdFromState(state);
          const ownNickname =
            state.identitaLocale.stato === 'pronta'
              ? state.identitaLocale.identita.nickname
              : undefined;
          const messaggio = {
            id: message.message_id,
            mittenteId: payload.fromId,
            mittenteNickname: peer.nickname,
            direzione: direction,
            testo: contenuto.text,
            creatoIl: message.created_at,
            menzioni: contenuto.mentions,
          };
          dispatch(
            messaggioGruppoRicevuto({
              groupId: payload.groupId,
              messaggio,
            }),
          );
          if (shouldNotify) {
            dispatch(
              isUtenteMenzionato(messaggio, ownId, ownNickname)
                ? notificaMenzioneGruppoRichiesta(payload.groupId)
                : notificaGruppoRichiesta(payload.groupId),
            );
          }
          return;
        }
        if (contenuto.type === 'chat.reaction') {
          const latestState = getState() as RootState;
          const gruppo = latestState.gruppi.perGruppo[payload.groupId];
          const targetMessage = gruppo?.messaggi.find(
            item => item.id === contenuto.targetMessageId,
          );
          if (!targetMessage) {
            dispatch(statoCrittograficoAggiornato());
            return;
          }
          const isActiveGroup =
            latestState.gruppi.idGruppoAttivo === payload.groupId;
          const vistaInTempoReale = (() => {
            if (
              !isActiveGroup ||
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
              if (node.dataset.messageId === contenuto.targetMessageId) {
                target = node;
                break;
              }
            }
            if (!target) return false;
            const containerRect = container.getBoundingClientRect();
            if (containerRect.height <= 0) return true;
            const nodeRect = target.getBoundingClientRect();
            return (
              nodeRect.bottom > containerRect.top &&
              nodeRect.top < containerRect.bottom
            );
          })();
          dispatch(
            reazioneGruppoApplicata({
              groupId: payload.groupId,
              targetMessageId: contenuto.targetMessageId,
              autoreId: payload.fromId,
              emoji: contenuto.emoji,
              ricevuta: !peer.isOwnSibling,
              vistaInTempoReale,
            }),
          );
          if (
            targetMessage.direzione === 'inviato' &&
            contenuto.emoji !== null &&
            shouldNotify &&
            !vistaInTempoReale
          ) {
            dispatch(notificaGruppoRichiesta(payload.groupId));
          }
          return;
        }
        if (
          contenuto.type === 'group.album.start' ||
          contenuto.type === 'group.album.chunk' ||
          contenuto.type === 'group.album.cancel'
        ) {
          dispatch(statoCrittograficoAggiornato());
          await riceviFrameAlbumGruppo(
            payload.groupId,
            payload.fromId,
            peer.nickname,
            contenuto,
            !shouldNotify,
          );
          return;
        }
        if (
          contenuto.type === 'group.file.start' ||
          contenuto.type === 'group.file.chunk' ||
          contenuto.type === 'group.file.cancel'
        ) {
          dispatch(statoCrittograficoAggiornato());
          await riceviFrameFileGruppo(
            payload.groupId,
            payload.fromId,
            peer.nickname,
            contenuto,
            !shouldNotify,
          );
          return;
        }
        dispatch(statoCrittograficoAggiornato());
        return;
      }
      if (alreadyExists) {
        dispatch(statoCrittograficoAggiornato());
        return;
      }
      const ownId = ownIdFromState(state);
      const ownNickname =
        state.identitaLocale.stato === 'pronta'
          ? state.identitaLocale.identita.nickname
          : undefined;
      const messaggio = {
        id: message.message_id,
        mittenteId: payload.fromId,
        mittenteNickname: peer.nickname,
        direzione: direction,
        testo: message.text,
        creatoIl: message.created_at,
      };
      dispatch(
        messaggioGruppoRicevuto({
          groupId: payload.groupId,
          messaggio,
        }),
      );
      if (shouldNotify) {
        dispatch(
          isUtenteMenzionato(messaggio, ownId, ownNickname)
            ? notificaMenzioneGruppoRichiesta(payload.groupId)
            : notificaGruppoRichiesta(payload.groupId),
        );
      }
    } catch (reason) {
      if (reason instanceof ChiaveRicezioneGruppoAssenteError) {
        if (!isTokenCurrent(payload.groupId, token)) return;
        const deviceId = payload.fromDeviceId || LEGACY_DEVICE_ID;
        const key = `${payload.groupId}:${payload.fromId}:${deviceId}`;
        if ((pendingPairwiseTasks.get(key) ?? 0) > 0) return;
        const state = getState() as RootState;
        const verifiedPeer = isActiveVerifiedPeer(
          state,
          payload.groupId,
          payload.fromId,
          true,
          payload.fromDeviceId,
        );
        if (!verifiedPeer.ok) return;
        const isOnlineMemberDevice =
          (state.gruppi.dispositiviOnlinePerMembro?.[payload.groupId]?.[
            payload.fromId
          ]?.includes(deviceId) ??
            false) ||
          state.gruppi.presenzePerGruppo[payload.groupId]?.[payload.fromId] ===
            true;
        const isKnownSiblingDevice =
          verifiedPeer.isOwnSibling &&
          (state.dispositivi?.dispositivi ?? []).some(
            d => d.deviceId === deviceId,
          ) &&
          !(state.dispositivi?.revoche ?? []).some(
            r => r.targetDeviceId === deviceId,
          );
        const now = Date.now();
        const lastRepair = lastMissingKeyRepairAt.get(key) ?? 0;
        if (
          (isOnlineMemberDevice || isKnownSiblingDevice) &&
          now - lastRepair >= MISSING_KEY_REPAIR_COOLDOWN_MS
        ) {
          lastMissingKeyRepairAt.set(key, now);
          try {
            if (
              sessioniGruppo.riparaPairwise(
                leggiIdentitaLocale(),
                payload.groupId,
                payload.fromId,
                payload.fromDeviceId,
                true,
              )
            ) {
              dispatch(statoCrittograficoAggiornato());
            }
          } catch {
            // Skip silently if identity or relay is unavailable.
          }
        }
        return;
      }
      dispatch(erroreMostrato('Messaggio di gruppo ricevuto non valido.'));
    }
  };

  const dispatchBufferedFrame = (
    frame: BufferedGroupFrame,
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
    token: SyncToken,
    suppressNotification: boolean,
  ) => {
    const { groupId, fromId, fromDeviceId } = frame.payload;
    if (frame.tipo === 'pairwise') {
      const key = `${groupId}:${fromId}:${fromDeviceId ?? LEGACY_DEVICE_ID}`;
      pendingPairwiseTasks.set(key, (pendingPairwiseTasks.get(key) ?? 0) + 1);
      void enqueuePeerTask(groupId, fromId, fromDeviceId, async () => {
        try {
          await processPairwise(frame.payload, dispatch, getState, token);
        } finally {
          const remaining = (pendingPairwiseTasks.get(key) ?? 1) - 1;
          if (remaining > 0) {
            pendingPairwiseTasks.set(key, remaining);
          } else {
            pendingPairwiseTasks.delete(key);
          }
        }
      });
      return;
    }
    void enqueuePeerTask(groupId, fromId, fromDeviceId, () =>
      processGroupMessage(
        frame.payload,
        dispatch,
        getState,
        token,
        suppressNotification,
      ),
    );
  };

  const schedulePairwiseRepair = (
    groupId: GroupId,
    peerId: TacitusId,
    deviceId: string | undefined,
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
    token: SyncToken,
  ) => {
    const peerKey = `${groupId}:${peerId}:${deviceId ?? LEGACY_DEVICE_ID}`;
    if (pairwiseQueues.has(peerKey)) {
      void enqueuePeerTask(groupId, peerId, deviceId, async () => {
        if (!isTokenCurrent(groupId, token)) return;
        const latestState = getState() as RootState;
        const devKey = deviceId ?? LEGACY_DEVICE_ID;
        const deviceOnline =
          latestState.gruppi.dispositiviOnlinePerMembro?.[groupId]?.[
            peerId
          ]?.includes(devKey) ??
          latestState.gruppi.presenzePerGruppo[groupId]?.[peerId] === true;
        if (
          isActiveVerifiedPeer(latestState, groupId, peerId, true, deviceId)
            .ok &&
          deviceOnline &&
          sessioniGruppo.riparaPairwise(
            leggiIdentitaLocale(),
            groupId,
            peerId,
            deviceId,
          )
        ) {
          dispatch(statoCrittograficoAggiornato());
        }
      });
      return;
    }
    sessioniGruppo.riparaPairwise(
      leggiIdentitaLocale(),
      groupId,
      peerId,
      deviceId,
    );
  };

  const scheduleGroupFrame = (
    frame: BufferedGroupFrame,
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
  ) => {
    const { groupId } = frame.payload;
    if (pendingReconnectSync.has(groupId)) {
      const queue = pendingReconnectFrames.get(groupId) ?? [];
      queue.push(frame);
      pendingReconnectFrames.set(groupId, queue);
      return;
    }
    dispatchBufferedFrame(
      frame,
      dispatch,
      getState,
      captureToken(groupId),
      drainingOfflineQueue,
    );
  };

  const syncProntezza = (
    groupId: GroupId,
    state: RootState,
    pronto: boolean,
    dispatch: (action: UnknownAction) => unknown,
  ) => {
    if (Boolean(state.gruppi.prontiPerGruppo[groupId]) !== pronto) {
      dispatch(prontezzaGruppoCambiata({ groupId, pronto }));
    }
  };

  const canDeliverGroupNow = (state: RootState, groupId: GroupId): boolean => {
    if (
      state.connessioneRelay !== undefined &&
      state.connessioneRelay !== 'online'
    ) {
      return false;
    }
    if (pendingReconnectSync.has(groupId)) return false;
    const gruppo = state.gruppi.perGruppo[groupId];
    if (!gruppo || gruppo.stato !== 'attivo') return false;
    return (
      state.gruppi.prontiPerGruppo[groupId] === true ||
      sessioniGruppo.pronto(groupId)
    );
  };

  const encryptAndSendGroupMessage = (
    groupId: GroupId,
    messageId: string,
    testo: string,
    creatoIl: number,
    rispostaA?: RiferimentoRisposta,
    menzioni?: TacitusId[],
    contattoCondiviso?: { tacitusId: TacitusId; nickname: string },
  ) => {
    const body = contattoCondiviso
      ? sessioniGruppo.cifraContenuto(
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
        ? sessioniGruppo.cifraContenuto(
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
          ? sessioniGruppo.cifraContenuto(
              groupId,
              serializeContenutoMessaggio({
                type: 'chat.mention',
                text: testo,
                mentions: menzioni,
              }),
              creatoIl,
              messageId,
            )
          : sessioniGruppo.cifraMessaggio(groupId, testo, creatoIl, messageId);
    const richiesta = relayAttivo().inviaMessaggioGruppo(groupId, body);
    if (typeof richiesta === 'string') {
      pendingGroupSent.set(richiesta, {
        groupId,
        messageId,
        testo,
        ...(rispostaA ? { rispostaA } : {}),
      });
    }
  };

  const flushGroupOutbox = (
    groupId: GroupId,
    getState: () => unknown,
    dispatch: (action: UnknownAction) => unknown,
  ) => {
    const state = getState() as RootState;
    const outboxItems = state.outbox?.items;
    if (!outboxItems?.length) return;
    if (!canDeliverGroupNow(state, groupId)) return;
    let sentAny = false;
    for (const item of outboxItems) {
      if (item.kind === 'gruppo.messaggio' && item.groupId === groupId) {
        try {
          encryptAndSendGroupMessage(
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
          const ownId = ownIdFromState(latestState);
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
          const body = sessioniGruppo.cifraContenuto(
            groupId,
            content,
            item.creatoIl,
            generaMessaggioId(),
          );
          const richiesta = relayAttivo().inviaMessaggioGruppo(groupId, body);
          if (typeof richiesta === 'string') {
            pendingGroupReactions.set(richiesta, {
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

  const syncGroupSessions = (
    groupId: GroupId,
    state: RootState,
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown = () => state,
  ) => {
    const gruppo = state.gruppi.perGruppo[groupId];
    if (!gruppo || gruppo.stato !== 'attivo') {
      sessioniGruppo.eliminaGruppo(groupId);
      syncProntezza(groupId, state, false, dispatch);
      return;
    }
    const identita = leggiIdentitaLocale();
    const blocchi = state.relazioni?.blocchi ?? {};
    const eligiblePeers = (Object.keys(gruppo.membri) as TacitusId[]).filter(
      peerId => {
        if (peerId === identita.tacitusId) return false;
        if (blocchi[peerId]) return false;
        const member = gruppo.membri[peerId];
        const revoked = gruppo.revoche[peerId];
        if (member && revoked && revoked.epoca >= member.epoca) return false;
        return true;
      },
    );
    const dispositiviMembro =
      state.gruppi.dispositiviOnlinePerMembro?.[groupId];
    const presenzeMembro = state.gruppi.presenzePerGruppo[groupId];
    const deferInitialPairwisePeers = new Set<TacitusId>();
    for (const peerId of eligiblePeers) {
      if (
        dispositiviMembro?.[peerId] === undefined &&
        presenzeMembro?.[peerId] === undefined
      ) {
        deferInitialPairwisePeers.add(peerId);
      }
    }
    const onlineDevicesByMember = dispositiviMembro
      ? (() => {
          const map: Record<TacitusId, string[]> = {};
          const eligibleSet = new Set(eligiblePeers);
          for (const [rawId, devs] of Object.entries(dispositiviMembro)) {
            const memberId = rawId as TacitusId;
            if (
              (eligibleSet.has(memberId) || memberId === identita.tacitusId) &&
              devs.length > 0
            ) {
              map[memberId] = devs;
            }
          }
          return map;
        })()
      : undefined;
    const localDevice = identita.deviceId || LEGACY_DEVICE_ID;
    const revokedDevices = new Set(
      (state.dispositivi?.revoche ?? []).map(r => r.targetDeviceId),
    );
    const knownOwnSiblings = (state.dispositivi?.dispositivi ?? [])
      .map(d => d.deviceId)
      .filter(
        deviceId =>
          Boolean(deviceId) &&
          deviceId !== LEGACY_DEVICE_ID &&
          deviceId !== localDevice &&
          !revokedDevices.has(deviceId),
      );
    const pronto = sessioniGruppo.sincronizzaMembri(
      identita,
      groupId,
      eligiblePeers,
      onlineDevicesByMember,
      knownOwnSiblings,
      deferInitialPairwisePeers,
    );
    syncProntezza(groupId, state, pronto, dispatch);
    if (pronto) {
      flushGroupOutbox(groupId, getState, dispatch);
    }
  };

  const joinActiveGroupOnRelay = (
    gruppo: NonNullable<RootState['gruppi']['perGruppo'][GroupId]>,
  ): boolean => {
    pendingReconnectSync.add(gruppo.groupId);
    try {
      relayAttivo().uniscitiAlGruppo({
        groupId: gruppo.groupId,
        groupName: gruppo.nome,
        creatorId: gruppo.creatoreId,
        creatorNickname: gruppo.certificatoMembro.creatoreNickname,
        ...(gruppo.certificatoMembro.creatoreIdentityNickname
          ? {
              creatorIdentityNickname:
                gruppo.certificatoMembro.creatoreIdentityNickname,
            }
          : {}),
        creatorPublicKey: gruppo.certificatoMembro.creatorePublicKey,
        memberEpoch: gruppo.certificatoMembro.epoca,
        memberSignature: gruppo.certificatoMembro.firma,
        revocations: Object.values(gruppo.revoche).map(rev => ({
          targetId: rev.targetId,
          epoch: rev.epoca,
          revocationSignature: rev.firma,
        })),
      });
      return true;
    } catch {
      pendingReconnectSync.delete(gruppo.groupId);
      return false;
    }
  };

  startListening({
    actionCreator: relayConnesso,
    effect: (_action, { getState }) => {
      drainingOfflineQueue = true;
      clearAllGroupSyncState();
      const state = getState() as RootState;
      const activeGroups = Object.values(state.gruppi.perGruppo).filter(
        gruppo => gruppo.stato === 'attivo',
      );
      for (const gruppo of activeGroups) {
        if (!joinActiveGroupOnRelay(gruppo)) {
          return;
        }
      }
    },
  });

  startListening({
    actionCreator: prontezzaGruppoCambiata,
    effect: ({ payload }, { dispatch, getState }) => {
      if (payload.pronto) {
        flushGroupOutbox(payload.groupId, getState, dispatch);
      }
    },
  });

  startListening({
    actionCreator: sessioniGruppoRipristinate,
    effect: ({ payload: groupIds }, { dispatch, getState }) => {
      for (const groupId of groupIds) {
        flushGroupOutbox(groupId, getState, dispatch);
      }
    },
  });

  startListening({
    actionCreator: gruppoRecuperatoDaSync,
    effect: ({ payload: groupId }, { getState }) => {
      const state = getState() as RootState;
      if (state.connessioneRelay !== 'online') return;
      const gruppo = state.gruppi.perGruppo[groupId];
      if (!gruppo || gruppo.stato !== 'attivo') return;
      joinActiveGroupOnRelay(gruppo);
    },
  });

  startListening({
    matcher: isAnyOf(relayDisconnesso, identitaLocaleAssente, gruppiCaricati),
    effect: () => {
      drainingOfflineQueue = false;
      clearAllGroupSyncState();
    },
  });

  startListening({
    actionCreator: codaDrenata,
    effect: () => {
      drainingOfflineQueue = false;
    },
  });

  startListening({
    actionCreator: invitoGruppoDaVerificare,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const ownId = ownIdFromState(state);
      if (payload.creatoreId === ownId) return;
      if (state.relazioni?.blocchi?.[payload.creatoreId]) return;
      const existing = state.gruppi.perGruppo[payload.groupId];
      if (existing?.stato === 'eliminato') return;
      if (existing && existing.certificatoMembro.epoca >= payload.epoca) {
        return;
      }
      const ownRevoked = existing?.revoche[ownId];
      if (ownRevoked && ownRevoked.epoca >= payload.epoca) return;

      const valid = withCreatorDocument(
        payload.creatoreId,
        payload.creatoreIdentityNickname ?? payload.creatoreNickname,
        payload.creatorePublicKey,
        creatorDoc => {
          verifyGroupMember(
            payload.groupId,
            creatorDoc,
            ownId,
            BigInt(payload.epoca),
            payload.nome,
            fromBase64Url(payload.firma),
          );
          return true;
        },
      );
      if (valid) {
        dispatch(invitoGruppoRicevuto(payload));
      }
    },
  });

  startListening({
    actionCreator: statoGruppoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const pendingInvite = state.gruppi.invitiInAccettazione[payload.groupId];
      const existing = state.gruppi.perGruppo[payload.groupId];
      if (existing?.stato === 'eliminato') return;
      if (!pendingInvite && existing?.stato !== 'attivo') return;
      if (
        pendingInvite &&
        existing &&
        pendingInvite.epoca <= existing.certificatoMembro.epoca
      ) {
        return;
      }

      const expectedCreatorId = pendingInvite
        ? pendingInvite.creatoreId
        : existing!.creatoreId;
      const expectedNome = pendingInvite ? pendingInvite.nome : existing!.nome;
      if (
        payload.creatoreId !== expectedCreatorId ||
        payload.nome !== expectedNome
      ) {
        return;
      }

      const cert = pendingInvite
        ? {
            creatoreNickname: pendingInvite.creatoreNickname,
            creatoreIdentityNickname: pendingInvite.creatoreIdentityNickname,
            creatorePublicKey: pendingInvite.creatorePublicKey,
            epoca: pendingInvite.epoca,
          }
        : existing!.certificatoMembro;

      const verifiedRevocations = withCreatorDocument(
        expectedCreatorId,
        cert.creatoreIdentityNickname ?? cert.creatoreNickname,
        cert.creatorePublicKey,
        creatorDoc => {
          const valid: RevocaGruppo[] = [];
          for (const rev of payload.revoche) {
            try {
              verifyGroupRevoke(
                payload.groupId,
                creatorDoc,
                rev.targetId,
                BigInt(rev.epoca),
                fromBase64Url(rev.firma),
              );
              valid.push(rev);
            } catch {
              continue;
            }
          }
          return valid;
        },
      );
      if (verifiedRevocations === undefined) return;

      const ownId = ownIdFromState(state);
      const ownRevoked =
        verifiedRevocations.find(r => r.targetId === ownId) ??
        existing?.revoche[ownId];
      if (ownRevoked && ownRevoked.epoca >= cert.epoca) {
        clearGroupSyncState(payload.groupId);
        sessioniGruppo.eliminaGruppo(payload.groupId);
        if (existing) {
          dispatch(
            gruppoStatoCambiato({
              groupId: payload.groupId,
              stato: 'rimosso',
            }),
          );
        }
        return;
      }

      dispatch(
        statoGruppoApplicato({
          ...payload,
          revoche: verifiedRevocations,
        }),
      );

      const nextState = getState() as RootState;
      const gruppo = nextState.gruppi.perGruppo[payload.groupId];
      if (!gruppo || gruppo.stato !== 'attivo') return;

      const wasPendingReconnect = pendingReconnectSync.delete(payload.groupId);
      const buffered = pendingReconnectFrames.get(payload.groupId) ?? [];
      pendingReconnectFrames.delete(payload.groupId);

      if (wasPendingReconnect && gruppo.creatoreId === ownId) {
        const blocchi = nextState.relazioni?.blocchi ?? {};
        for (const invito of Object.values(gruppo.invitatiInAttesa)) {
          if (blocchi[invito.tacitusId]) continue;
          try {
            relayAttivo().inviaInvitoGruppo({
              groupId: gruppo.groupId,
              groupName: gruppo.nome,
              targetId: invito.tacitusId,
              creatorNickname: gruppo.certificatoMembro.creatoreNickname,
              ...(gruppo.certificatoMembro.creatoreIdentityNickname
                ? {
                    creatorIdentityNickname:
                      gruppo.certificatoMembro.creatoreIdentityNickname,
                  }
                : {}),
              creatorPublicKey: gruppo.certificatoMembro.creatorePublicKey,
              memberEpoch: invito.epoca,
              memberSignature: invito.firma,
            });
          } catch {
            break;
          }
        }
      }

      syncGroupSessions(payload.groupId, nextState, dispatch, getState);
      const token = captureToken(payload.groupId);
      for (const frame of buffered) {
        dispatchBufferedFrame(frame, dispatch, getState, token, true);
      }
      const dispositiviMembro =
        nextState.gruppi.dispositiviOnlinePerMembro?.[payload.groupId];
      if (dispositiviMembro) {
        Object.entries(dispositiviMembro).forEach(([rawPeerId, devs]) => {
          const peerId = rawPeerId as TacitusId;
          for (const deviceId of devs) {
            if (
              peerId === ownId &&
              !isOwnSiblingSender(nextState, peerId, deviceId)
            ) {
              continue;
            }
            schedulePairwiseRepair(
              payload.groupId,
              peerId,
              deviceId,
              dispatch,
              getState,
              token,
            );
          }
        });
      } else {
        Object.entries(
          nextState.gruppi.presenzePerGruppo[payload.groupId] ?? {},
        ).forEach(([rawPeerId, online]) => {
          const peerId = rawPeerId as TacitusId;
          if (online && peerId !== ownId) {
            schedulePairwiseRepair(
              payload.groupId,
              peerId,
              undefined,
              dispatch,
              getState,
              token,
            );
          }
        });
      }
      if (sessioniGruppo.pronto(payload.groupId)) {
        flushGroupOutbox(payload.groupId, getState, dispatch);
      }
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    matcher: isMembershipChangeEvent,
    effect: (action, { dispatch, getState }) => {
      if (!isMembershipChangeEvent(action)) return;
      const state = getState() as RootState;
      syncGroupSessions(action.payload.groupId, state, dispatch, getState);
      if (membroGruppoOnlineRicevuto.match(action)) {
        const ownId = ownIdFromState(state);
        const peerId = action.payload.membro.tacitusId;
        const eventDevices =
          action.payload.deviceIds ??
          (action.payload.deviceId ? [action.payload.deviceId] : []);
        if (eventDevices.length > 0) {
          for (const deviceId of eventDevices) {
            if (
              peerId !== ownId ||
              isOwnSiblingSender(state, peerId, deviceId)
            ) {
              schedulePairwiseRepair(
                action.payload.groupId,
                peerId,
                deviceId,
                dispatch,
                getState,
                captureToken(action.payload.groupId),
              );
            }
          }
        } else if (peerId !== ownId) {
          schedulePairwiseRepair(
            action.payload.groupId,
            peerId,
            undefined,
            dispatch,
            getState,
            captureToken(action.payload.groupId),
          );
        }
      }
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    actionCreator: membroGruppoRimossoLocalmente,
    effect: ({ payload }, { dispatch, getState }) => {
      syncGroupSessions(
        payload.groupId,
        getState() as RootState,
        dispatch,
        getState,
      );
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    actionCreator: membroGruppoRimossoDaVerificare,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const gruppo = state.gruppi.perGruppo[payload.groupId];
      if (!gruppo) return;

      const valid = withCreatorDocument(
        gruppo.creatoreId,
        gruppo.certificatoMembro.creatoreIdentityNickname ??
          gruppo.certificatoMembro.creatoreNickname,
        gruppo.certificatoMembro.creatorePublicKey,
        creatorDoc => {
          verifyGroupRevoke(
            payload.groupId,
            creatorDoc,
            payload.targetId,
            BigInt(payload.epoca),
            fromBase64Url(payload.firma),
          );
          return true;
        },
      );
      if (!valid) return;

      const ownId = ownIdFromState(state);
      dispatch(
        membroGruppoRimosso({
          ...payload,
          proprioTacitusId: ownId,
        }),
      );
      const nextState = getState() as RootState;
      if (nextState.gruppi.perGruppo[payload.groupId]?.stato !== 'attivo') {
        clearGroupSyncState(payload.groupId);
      }
      syncGroupSessions(payload.groupId, nextState, dispatch, getState);
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    actionCreator: membroGruppoRimosso,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      if (state.gruppi.perGruppo[payload.groupId]?.stato !== 'attivo') {
        clearGroupSyncState(payload.groupId);
        sessioniGruppo.eliminaGruppo(payload.groupId);
        if (state.outbox !== undefined) {
          dispatch(outboxGruppoPulita(payload.groupId));
        }
      }
    },
  });

  startListening({
    actionCreator: gruppoScioltoDaVerificare,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const gruppo = state.gruppi.perGruppo[payload.groupId];
      if (!gruppo) return;

      const valid = withCreatorDocument(
        gruppo.creatoreId,
        gruppo.certificatoMembro.creatoreIdentityNickname ??
          gruppo.certificatoMembro.creatoreNickname,
        gruppo.certificatoMembro.creatorePublicKey,
        creatorDoc => {
          verifyGroupDissolve(
            payload.groupId,
            creatorDoc,
            fromBase64Url(payload.firma),
          );
          return true;
        },
      );
      if (!valid) return;

      clearGroupSyncState(payload.groupId);
      sessioniGruppo.eliminaGruppo(payload.groupId);
      dispatch(gruppoSciolto(payload.groupId));
    },
  });

  startListening({
    actionCreator: gruppoSciolto,
    effect: ({ payload: groupId }, { dispatch, getState }) => {
      clearGroupSyncState(groupId);
      sessioniGruppo.eliminaGruppo(groupId);
      if ((getState() as RootState).outbox !== undefined) {
        dispatch(outboxGruppoPulita(groupId));
      }
    },
  });

  startListening({
    actionCreator: gruppoEliminatoLocalmente,
    effect: ({ payload: groupId }, { dispatch, getState }) => {
      clearGroupSyncState(groupId);
      sessioniGruppo.eliminaGruppo(groupId);
      if ((getState() as RootState).outbox !== undefined) {
        dispatch(outboxGruppoPulita(groupId));
      }
    },
  });

  startListening({
    actionCreator: gruppoStatoCambiato,
    effect: ({ payload }, { dispatch, getState }) => {
      if (payload.stato !== 'attivo') {
        clearGroupSyncState(payload.groupId);
        sessioniGruppo.eliminaGruppo(payload.groupId);
        if ((getState() as RootState).outbox !== undefined) {
          dispatch(outboxGruppoPulita(payload.groupId));
        }
      }
    },
  });

  startListening({
    actionCreator: erroreGruppoRelayRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      pendingReconnectSync.delete(payload.groupId);
      pendingReconnectFrames.delete(payload.groupId);
      const state = getState() as RootState;
      const gruppo = state.gruppi.perGruppo[payload.groupId];
      if (!gruppo || gruppo.stato !== 'attivo') {
        clearGroupSyncState(payload.groupId);
        sessioniGruppo.eliminaGruppo(payload.groupId);
        if (state.outbox !== undefined) {
          dispatch(outboxGruppoPulita(payload.groupId));
        }
        if (state.gruppi.prontiPerGruppo[payload.groupId]) {
          dispatch(
            prontezzaGruppoCambiata({
              groupId: payload.groupId,
              pronto: false,
            }),
          );
        }
      }
    },
  });

  startListening({
    matcher: isAnyOf(contattoBloccato, contattoSbloccato),
    effect: (_action, { dispatch, getState }) => {
      const state = getState() as RootState;
      let syncedActiveGroup = false;
      Object.values(state.gruppi.perGruppo).forEach(gruppo => {
        if (gruppo.stato === 'attivo') {
          syncGroupSessions(gruppo.groupId, state, dispatch, getState);
          syncedActiveGroup = true;
        }
      });
      if (syncedActiveGroup) {
        dispatch(statoCrittograficoAggiornato());
      }
    },
  });

  startListening({
    matcher: isAnyOf(statoDispositiviAggiornato, dispositivoCollegatoAggiunto),
    effect: (_action, { dispatch, getState }) => {
      const state = getState() as RootState;
      if (state.identitaLocale?.stato !== 'pronta') return;
      try {
        leggiIdentitaLocale();
      } catch {
        return;
      }
      let synced = false;
      Object.values(state.gruppi.perGruppo).forEach(gruppo => {
        if (gruppo.stato === 'attivo') {
          syncGroupSessions(gruppo.groupId, state, dispatch, getState);
          synced = true;
        }
      });
      if (synced) {
        dispatch(statoCrittograficoAggiornato());
      }
    },
  });

  startListening({
    actionCreator: pairwiseGruppoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      scheduleGroupFrame({ tipo: 'pairwise', payload }, dispatch, getState);
    },
  });

  const requireActiveGroup = (state: RootState, groupId: GroupId) => {
    const gruppo = state.gruppi.perGruppo[groupId];
    if (!gruppo || gruppo.stato !== 'attivo') {
      throw new Error('Il gruppo non è attivo.');
    }
    return gruppo;
  };

  startListening({
    actionCreator: invioMessaggioGruppoRichiesto,
    effect: ({ payload: groupId }, { dispatch, getState }) => {
      try {
        const state = getState() as RootState;
        const gruppo = requireActiveGroup(state, groupId);
        const testo = gruppo.bozza.trim();
        if (!testo) return;
        if (testo.length > MAX_MESSAGE_LENGTH) {
          throw new Error('Il messaggio supera il limite consentito.');
        }
        const creatoIl = Date.now();
        const messageId = generaMessaggioId();
        const rispostaA = gruppo.rispostaInCorso;
        const identita = leggiIdentitaLocale();
        const menzioni = estraiMenzioniGruppo(
          testo,
          gruppo.membri,
          identita.tacitusId,
        );
        const canSend = canDeliverGroupNow(state, groupId);

        dispatch(
          messaggioGruppoInviato({
            groupId,
            messaggio: {
              id: messageId,
              mittenteId: identita.tacitusId,
              mittenteNickname: identita.nickname,
              direzione: 'inviato',
              testo,
              creatoIl,
              ...(rispostaA ? { rispostaA } : {}),
              ...(menzioni.length > 0 ? { menzioni } : {}),
            },
          }),
        );

        if (canSend) {
          try {
            encryptAndSendGroupMessage(
              groupId,
              messageId,
              testo,
              creatoIl,
              rispostaA,
              menzioni,
            );
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            if (state.outbox !== undefined) {
              dispatch(
                outboxAccodata({
                  id: messageId,
                  kind: 'gruppo.messaggio',
                  groupId,
                  testo,
                  creatoIl,
                  ...(rispostaA ? { rispostaA } : {}),
                  ...(menzioni.length > 0 ? { menzioni } : {}),
                }),
              );
            } else {
              dispatch(
                messaggioGruppoNonInviato({
                  groupId,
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
              kind: 'gruppo.messaggio',
              groupId,
              testo,
              creatoIl,
              ...(rispostaA ? { rispostaA } : {}),
              ...(menzioni.length > 0 ? { menzioni } : {}),
            }),
          );
        } else {
          dispatch(
            messaggioGruppoNonInviato({
              groupId,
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
    actionCreator: invioContattoCondivisoGruppoRichiesto,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const state = getState() as RootState;
        requireActiveGroup(state, payload.groupId);
        const creatoIl = Date.now();
        const messageId = generaMessaggioId();
        const identita = leggiIdentitaLocale();
        const canSend = canDeliverGroupNow(state, payload.groupId);

        dispatch(
          messaggioGruppoInviato({
            groupId: payload.groupId,
            messaggio: {
              id: messageId,
              mittenteId: identita.tacitusId,
              mittenteNickname: identita.nickname,
              direzione: 'inviato',
              testo: '',
              creatoIl,
              contattoCondiviso: payload.contatto,
            },
          }),
        );

        if (canSend) {
          try {
            encryptAndSendGroupMessage(
              payload.groupId,
              messageId,
              '',
              creatoIl,
              undefined,
              undefined,
              payload.contatto,
            );
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            if (state.outbox !== undefined) {
              dispatch(
                outboxAccodata({
                  id: messageId,
                  kind: 'gruppo.messaggio',
                  groupId: payload.groupId,
                  testo: '',
                  creatoIl,
                  contattoCondiviso: payload.contatto,
                }),
              );
            } else {
              dispatch(
                messaggioGruppoNonInviato({
                  groupId: payload.groupId,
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
              kind: 'gruppo.messaggio',
              groupId: payload.groupId,
              testo: '',
              creatoIl,
              contattoCondiviso: payload.contatto,
            }),
          );
        } else {
          dispatch(
            messaggioGruppoNonInviato({
              groupId: payload.groupId,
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
    actionCreator: reazioneGruppoRichiesta,
    effect: ({ payload }, { dispatch, getState }) => {
      try {
        const { emoji, groupId, targetMessageId } = payload;
        if (
          !isValidReplyMessageId(targetMessageId) ||
          (emoji !== null && !isValidReactionEmoji(emoji))
        ) {
          throw new Error('Reazione non valida.');
        }
        const state = getState() as RootState;
        const gruppo = requireActiveGroup(state, groupId);
        const target = gruppo.messaggi.find(
          messaggio => messaggio.id === targetMessageId,
        );
        if (!target) return;
        const ownId = ownIdFromState(state);
        const previousEmoji = target.reazioni?.[ownId] ?? null;
        const canSend = canDeliverGroupNow(state, groupId);
        const nowMs = Date.now();

        dispatch(
          reazioneGruppoApplicata({
            groupId,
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
            const body = sessioniGruppo.cifraContenuto(
              groupId,
              content,
              nowMs,
              generaMessaggioId(),
            );
            const richiesta = relayAttivo().inviaMessaggioGruppo(groupId, body);
            if (typeof richiesta === 'string') {
              pendingGroupReactions.set(richiesta, {
                groupId,
                targetMessageId,
                autoreId: ownId,
                previousEmoji,
              });
            }
            dispatch(statoCrittograficoAggiornato());
          } catch (reason) {
            if (state.outbox !== undefined) {
              dispatch(
                outboxAccodata({
                  id: `react-group:${groupId}:${targetMessageId}`,
                  kind: 'gruppo.reazione',
                  groupId,
                  messageId: targetMessageId,
                  emoji,
                  creatoIl: nowMs,
                }),
              );
            } else {
              dispatch(
                reazioneGruppoApplicata({
                  groupId,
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
              id: `react-group:${groupId}:${targetMessageId}`,
              kind: 'gruppo.reazione',
              groupId,
              messageId: targetMessageId,
              emoji,
              creatoIl: nowMs,
            }),
          );
        } else {
          dispatch(
            reazioneGruppoApplicata({
              groupId,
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
    actionCreator: messaggioGruppoConfermatoRelay,
    effect: ({ payload: richiesta }) => {
      pendingGroupSent.delete(richiesta);
      pendingGroupReactions.delete(richiesta);
    },
  });

  startListening({
    actionCreator: erroreMessaggioGruppoRelayRicevuto,
    effect: ({ payload }, { dispatch }) => {
      const item = pendingGroupSent.get(payload.richiesta);
      pendingGroupSent.delete(payload.richiesta);
      if (item) {
        dispatch(messaggioGruppoNonInviato(item));
      }
      const reaction = pendingGroupReactions.get(payload.richiesta);
      pendingGroupReactions.delete(payload.richiesta);
      if (reaction) {
        let superseded = false;
        for (const other of pendingGroupReactions.values()) {
          if (
            other.groupId === reaction.groupId &&
            other.targetMessageId === reaction.targetMessageId
          ) {
            other.previousEmoji = reaction.previousEmoji;
            superseded = true;
            break;
          }
        }
        if (!superseded) {
          dispatch(
            reazioneGruppoApplicata({
              groupId: reaction.groupId,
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
    actionCreator: messaggioGruppoCifratoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      scheduleGroupFrame({ tipo: 'messaggio', payload }, dispatch, getState);
    },
  });
};

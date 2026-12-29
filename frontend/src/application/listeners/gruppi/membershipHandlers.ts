import { isAnyOf, type UnknownAction } from '@reduxjs/toolkit';
import {
  proprietarioGruppo,
  puoGestireMembri,
  puoRimuovereMembro,
  type RuoliGruppo,
} from '../../../domain/ruoliGruppo';
import { verificaCambiRuolo } from '../../../infrastructure/protocol/ruoliGruppo';
import type { GroupId, RevocaGruppo } from '../../../domain/gruppi';
import type { TacitusId } from '../../../domain/tacitusId';
import { fromBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  verifyGroupDissolveCertificate,
  verifyGroupMemberCertificate,
  verifyGroupRevocationCertificate,
  withVerifiedCreatorIdentity,
} from '../../../infrastructure/protocol/protocolAdapter';
import { LEGACY_DEVICE_ID } from '../../../infrastructure/secure-session/sessioniSicure';
import { requireIdentity } from '../../runtime/applicationPorts';
import {
  dispositivoCollegatoAggiunto,
  statoDispositiviAggiornato,
} from '../../store/dispositiviSlice';
import {
  codaDrenata,
  contattoBloccato,
  contattoSbloccato,
  erroreGruppoRelayRicevuto,
  gruppoRecuperatoDaSync,
  gruppoSciolto,
  gruppoScioltoDaVerificare,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoDaVerificare,
  invitoGruppoRicevuto,
  membroGruppoOfflineRicevuto,
  membroGruppoOnlineRicevuto,
  membroGruppoRimosso,
  membroGruppoRimossoDaVerificare,
  membroGruppoUscitoRicevuto,
  relayConnesso,
  relayDisconnesso,
  statoApplicazioneBloccato,
  ruoliGruppoApplicati,
  ruoliGruppoRicevuti,
  revocheGruppoApplicate,
  revocheGruppoSincronizzateRicevute,
  statoCrittograficoAggiornato,
  statoGruppoApplicato,
  statoGruppoRicevuto,
} from '../../store/eventi';
import {
  gruppiCaricati,
  gruppoEliminatoLocalmente,
  gruppoStatoCambiato,
  membroGruppoRimossoLocalmente,
  prontezzaGruppoCambiata,
} from '../../store/gruppiSlice';
import { identitaLocaleAssente } from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { outboxGruppoPulita } from '../../store/outboxSlice';
import type { RootState } from '../../store/rootReducer';
import { dispatchBufferedFrame } from './messageHandlers';
import { flushGroupOutbox } from './outboxCoordinator';
import type { GruppiListenerContext, SyncToken } from './shared';

const isMembershipChangeEvent = isAnyOf(
  membroGruppoOfflineRicevuto,
  membroGruppoOnlineRicevuto,
  membroGruppoUscitoRicevuto,
  invitoGruppoAccettatoRicevuto,
);

const schedulePairwiseRepair = (
  ctx: GruppiListenerContext,
  groupId: GroupId,
  peerId: TacitusId,
  deviceId: string | undefined,
  dispatch: (action: UnknownAction) => unknown,
  getState: () => unknown,
  token: SyncToken,
): void => {
  const devKey = deviceId || LEGACY_DEVICE_ID;
  const peerKey = `${groupId}:${peerId}:${devKey}`;
  if (ctx.pairwiseQueue.hasPending(peerKey)) {
    void ctx.enqueuePeerTask(groupId, peerId, deviceId, async () => {
      if (!ctx.isTokenCurrent(groupId, token)) return;
      const latestState = getState() as RootState;
      const memberDevices =
        latestState.gruppi.dispositiviOnlinePerMembro?.[groupId]?.[peerId];
      const deviceOnline =
        memberDevices !== undefined
          ? memberDevices.includes(devKey)
          : peerId !== ctx.ownIdFromState(latestState) &&
            latestState.gruppi.presenzePerGruppo[groupId]?.[peerId] === true;
      if (
        ctx.isActiveVerifiedPeer(latestState, groupId, peerId, deviceId).ok &&
        deviceOnline &&
        ctx.sessioniGruppo.riparaPairwise(
          requireIdentity(ctx.ports),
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
  ctx.sessioniGruppo.riparaPairwise(
    requireIdentity(ctx.ports),
    groupId,
    peerId,
    deviceId,
  );
};

const syncGroupSessions = (
  ctx: GruppiListenerContext,
  groupId: GroupId,
  state: RootState,
  dispatch: (action: UnknownAction) => unknown,
  getState: () => unknown = () => state,
): void => {
  const gruppo = state.gruppi.perGruppo[groupId];
  if (!gruppo || gruppo.stato !== 'attivo') {
    ctx.sessioniGruppo.eliminaGruppo(groupId);
    ctx.syncProntezza(groupId, state, false, dispatch);
    return;
  }
  const identita = requireIdentity(ctx.ports);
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
  const dispositiviMembro = state.gruppi.dispositiviOnlinePerMembro?.[groupId];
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
  const pronto = ctx.sessioniGruppo.sincronizzaMembri(
    identita,
    groupId,
    eligiblePeers,
    onlineDevicesByMember,
    knownOwnSiblings,
    deferInitialPairwisePeers,
  );
  ctx.syncProntezza(groupId, state, pronto, dispatch);
  if (pronto) {
    flushGroupOutbox(ctx, groupId, getState, dispatch);
  }
};

const verificaRevoche = (
  groupId: GroupId,
  revoche: RevocaGruppo[],
  fondatoreId: TacitusId,
  cert: {
    creatoreNickname: string;
    creatoreIdentityNickname?: string;
    creatorePublicKey: string;
  },
  ruoli?: RuoliGruppo,
): RevocaGruppo[] | undefined => {
  // A historical signature remains valid after its issuer is demoted. Live events
  // are separately checked against current permissions before they can evict a member.
  const founder = ruoli?.documenti[fondatoreId];
  try {
    return withVerifiedCreatorIdentity(
      fondatoreId,
      founder?.nickname ??
        cert.creatoreIdentityNickname ??
        cert.creatoreNickname,
      fromBase64Url(founder?.publicKey ?? cert.creatorePublicKey),
      verifier => {
        const valid: RevocaGruppo[] = [];
        for (const rev of revoche) {
          try {
            const signature = fromBase64Url(rev.firma);
            if (rev.firmatarioId) {
              const doc = ruoli?.documenti[rev.firmatarioId];
              if (
                !doc ||
                !verifyGroupRevocationCertificate({
                  groupId,
                  creatorId: doc.id,
                  creatorNickname: doc.nickname,
                  creatorPublicKey: fromBase64Url(doc.publicKey),
                  revokedMemberId: rev.targetId,
                  epoch: rev.epoca,
                  signature,
                })
              )
                return;
            } else {
              verifier.verifyRevoke(
                groupId,
                rev.targetId,
                rev.epoca,
                signature,
              );
            }
            valid.push(rev);
          } catch {
            if (ruoli) return;
          }
        }
        return valid;
      },
    );
  } catch {
    return;
  }
};

const joinActiveGroupOnRelay = (
  ctx: GruppiListenerContext,
  gruppo: NonNullable<RootState['gruppi']['perGruppo'][GroupId]>,
): boolean => {
  ctx.pendingReconnectSync.add(gruppo.groupId);
  try {
    ctx.relayAttivo().uniscitiAlGruppo({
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
      revocations:
        gruppo.ruoli || gruppo.certificatoMembro.fondatoreId
          ? []
          : Object.values(gruppo.revoche)
              .filter(rev => !rev.firmatarioId)
              .map(rev => ({
                targetId: rev.targetId,
                epoch: rev.epoca,
                revocationSignature: rev.firma,
              })),
    });
    return true;
  } catch {
    ctx.pendingReconnectSync.delete(gruppo.groupId);
    return false;
  }
};

export const registerGroupMembershipListeners = (
  startListening: StartListening,
  ctx: GruppiListenerContext,
): void => {
  const pendingRevocationSync = new Map<
    GroupId,
    { wasPendingReconnect: boolean; expectedOffset: number }
  >();

  const finalizeGroupStateSync = (
    groupId: GroupId,
    wasPendingReconnect: boolean,
    dispatch: (action: UnknownAction) => unknown,
    getState: () => unknown,
  ): void => {
    const nextState = getState() as RootState;
    const gruppo = nextState.gruppi.perGruppo[groupId];
    if (!gruppo || gruppo.stato !== 'attivo') return;

    ctx.pendingReconnectSync.delete(groupId);
    const buffered = ctx.pendingReconnectFrames.get(groupId) ?? [];
    ctx.pendingReconnectFrames.delete(groupId);

    const ownId = ctx.ownIdFromState(nextState);
    if (wasPendingReconnect && puoGestireMembri(gruppo, ownId)) {
      const emittente = gruppo.ruoli?.documenti[ownId];
      const blocchi = nextState.relazioni?.blocchi ?? {};
      for (const invito of Object.values(gruppo.invitatiInAttesa)) {
        if (blocchi[invito.tacitusId]) continue;
        try {
          ctx.relayAttivo().inviaInvitoGruppo({
            groupId: gruppo.groupId,
            groupName: gruppo.nome,
            targetId: invito.tacitusId,
            creatorNickname:
              emittente?.nickname ?? gruppo.certificatoMembro.creatoreNickname,
            creatorIdentityNickname:
              emittente?.nickname ??
              gruppo.certificatoMembro.creatoreIdentityNickname,
            creatorPublicKey:
              emittente?.publicKey ??
              gruppo.certificatoMembro.creatorePublicKey,
            memberEpoch: invito.epoca,
            memberSignature: invito.firma,
          });
        } catch {
          break;
        }
      }
    }

    syncGroupSessions(ctx, groupId, nextState, dispatch, getState);
    const token = ctx.captureToken(groupId);
    for (const frame of buffered) {
      dispatchBufferedFrame(ctx, frame, dispatch, getState, token, true);
    }
    const dispositiviMembro =
      nextState.gruppi.dispositiviOnlinePerMembro?.[groupId];
    if (dispositiviMembro) {
      Object.entries(dispositiviMembro).forEach(([rawPeerId, devs]) => {
        const peerId = rawPeerId as TacitusId;
        for (const deviceId of devs) {
          if (
            peerId === ownId &&
            !ctx.isOwnSiblingSender(nextState, peerId, deviceId)
          ) {
            continue;
          }
          if (
            !ctx.isActiveVerifiedPeer(nextState, groupId, peerId, deviceId).ok
          ) {
            continue;
          }
          schedulePairwiseRepair(
            ctx,
            groupId,
            peerId,
            deviceId,
            dispatch,
            getState,
            token,
          );
        }
      });
    } else {
      Object.entries(nextState.gruppi.presenzePerGruppo[groupId] ?? {}).forEach(
        ([rawPeerId, online]) => {
          const peerId = rawPeerId as TacitusId;
          if (
            online &&
            peerId !== ownId &&
            ctx.isActiveVerifiedPeer(nextState, groupId, peerId).ok
          ) {
            schedulePairwiseRepair(
              ctx,
              groupId,
              peerId,
              undefined,
              dispatch,
              getState,
              token,
            );
          }
        },
      );
    }
    if (ctx.sessioniGruppo.pronto(groupId)) {
      flushGroupOutbox(ctx, groupId, getState, dispatch);
    }
    dispatch(statoCrittograficoAggiornato());
  };

  startListening({
    actionCreator: relayConnesso,
    effect: (_action, { getState }) => {
      ctx.setDrainingOfflineQueue(true);
      pendingRevocationSync.clear();
      ctx.clearAllGroupSyncState();
      const state = getState() as RootState;
      const activeGroups = Object.values(state.gruppi.perGruppo).filter(
        gruppo => gruppo.stato === 'attivo',
      );
      for (const gruppo of activeGroups) {
        if (!joinActiveGroupOnRelay(ctx, gruppo)) {
          return;
        }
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
      joinActiveGroupOnRelay(ctx, gruppo);
    },
  });

  startListening({
    matcher: isAnyOf(
      relayDisconnesso,
      statoApplicazioneBloccato,
      identitaLocaleAssente,
      gruppiCaricati,
    ),
    effect: () => {
      ctx.setDrainingOfflineQueue(false);
      pendingRevocationSync.clear();
      ctx.clearAllGroupSyncState();
    },
  });

  startListening({
    actionCreator: codaDrenata,
    effect: () => {
      ctx.setDrainingOfflineQueue(false);
    },
  });

  startListening({
    actionCreator: invitoGruppoDaVerificare,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const ownId = ctx.ownIdFromState(state);
      if (payload.creatoreId === ownId) return;
      if (
        payload.fondatoreId &&
        state.relazioni?.blocchi?.[payload.fondatoreId]
      )
        return;
      if (state.relazioni?.blocchi?.[payload.creatoreId]) return;
      const existing = state.gruppi.perGruppo[payload.groupId];
      if (existing?.stato === 'eliminato') return;
      if (
        existing &&
        (existing.certificatoMembro.fondatoreId ?? existing.creatoreId) !==
          (payload.fondatoreId ?? payload.creatoreId)
      )
        return;
      if (existing && existing.certificatoMembro.epoca >= payload.epoca) {
        return;
      }
      const ownRevoked = existing?.revoche[ownId];
      if (ownRevoked && ownRevoked.epoca >= payload.epoca) return;

      let valid = false;
      try {
        valid = verifyGroupMemberCertificate({
          groupId: payload.groupId,
          creatorId: payload.creatoreId,
          creatorNickname:
            payload.creatoreIdentityNickname ?? payload.creatoreNickname,
          creatorPublicKey: fromBase64Url(payload.creatorePublicKey),
          memberId: ownId,
          epoch: payload.epoca,
          groupName: payload.nome,
          signature: fromBase64Url(payload.firma),
        });
      } catch {
        valid = false;
      }
      if (valid) {
        dispatch(invitoGruppoRicevuto(payload));
      }
    },
  });

  startListening({
    actionCreator: ruoliGruppoRicevuti,
    effect: ({ payload: { groupId, cambi } }, { dispatch, getState }) => {
      const state = (getState() as RootState).gruppi;
      const invito = state.invitiInAccettazione[groupId];
      const gruppo = state.perGruppo[groupId];
      if (!invito && gruppo?.stato !== 'attivo') return;
      const fondatoreId = invito
        ? (invito.fondatoreId ?? invito.creatoreId)
        : (gruppo.certificatoMembro.fondatoreId ?? gruppo.creatoreId);
      const precedenti = invito?.ruoli ?? gruppo?.ruoli;
      const ruoli = verificaCambiRuolo(groupId, fondatoreId, precedenti, cambi);
      if (!ruoli || ruoli === precedenti) return;
      // Anche se il ruolo viene assegnato di nuovo nella stessa pagina,
      // gli inviti emessi prima della revoca non devono essere ritrasmessi.
      const ownId = ctx.ownIdFromState(getState() as RootState);
      const annullaInviti = cambi.some(
        cambio =>
          cambio.revisione > (precedenti?.revisione ?? 0) &&
          ((cambio.azione === 'demote' && cambio.destinatario.id === ownId) ||
            (cambio.azione === 'transfer' && cambio.proprietario.id === ownId)),
      );
      dispatch(ruoliGruppoApplicati({ groupId, ruoli, annullaInviti }));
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

      const ruoli = pendingInvite?.ruoli ?? existing?.ruoli;
      if ((payload.revisioneRuoli ?? 0) !== (ruoli?.revisione ?? 0)) return;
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
            fondatoreId: pendingInvite.fondatoreId,
            creatoreNickname: pendingInvite.creatoreNickname,
            creatoreIdentityNickname: pendingInvite.creatoreIdentityNickname,
            creatorePublicKey: pendingInvite.creatorePublicKey,
            epoca: pendingInvite.epoca,
          }
        : existing!.certificatoMembro;

      const fondatoreId = cert.fondatoreId ?? expectedCreatorId;
      if (cert.fondatoreId && !ruoli?.documenti[expectedCreatorId]) return;
      const verifiedRevocations = verificaRevoche(
        payload.groupId,
        payload.revoche,
        fondatoreId,
        cert,
        ruoli,
      );
      if (verifiedRevocations === undefined) return;

      const ownId = ctx.ownIdFromState(state);
      const ownRevoked =
        verifiedRevocations.find(r => r.targetId === ownId) ??
        existing?.revoche[ownId];
      if (ownRevoked && ownRevoked.epoca >= cert.epoca) {
        pendingRevocationSync.delete(payload.groupId);
        ctx.clearGroupSyncState(payload.groupId);
        ctx.sessioniGruppo.eliminaGruppo(payload.groupId);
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

      const wasPendingReconnect =
        pendingRevocationSync.get(payload.groupId)?.wasPendingReconnect ??
        ctx.pendingReconnectSync.has(payload.groupId);

      if (
        payload.totalRevocations !== undefined &&
        payload.totalRevocations > payload.revoche.length
      ) {
        const expectedOffset = payload.revoche.length;
        ctx.pendingReconnectSync.add(payload.groupId);
        pendingRevocationSync.set(payload.groupId, {
          wasPendingReconnect,
          expectedOffset,
        });
        ctx.syncProntezza(payload.groupId, nextState, false, dispatch);
        const syncRevocations = ctx.relayAttivo().sincronizzaRevocheGruppo;
        if (syncRevocations) {
          try {
            syncRevocations({
              groupId: payload.groupId,
              offset: expectedOffset,
              revocations: [],
            });
          } catch {
            // Fail closed: keep revocation sync pending until all pages are fetched.
          }
        }
        return;
      }

      pendingRevocationSync.delete(payload.groupId);
      finalizeGroupStateSync(
        payload.groupId,
        wasPendingReconnect,
        dispatch,
        getState,
      );
    },
  });

  startListening({
    actionCreator: revocheGruppoSincronizzateRicevute,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const gruppo = state.gruppi.perGruppo[payload.groupId];
      if (!gruppo || gruppo.stato !== 'attivo') return;

      const verifiedRevocations = verificaRevoche(
        payload.groupId,
        payload.revoche,
        gruppo.certificatoMembro.fondatoreId ?? gruppo.creatoreId,
        gruppo.certificatoMembro,
        gruppo.ruoli,
      );
      if (verifiedRevocations === undefined) return;

      const ownId = ctx.ownIdFromState(state);
      const ownRevoked = verifiedRevocations.find(r => r.targetId === ownId);
      if (ownRevoked && ownRevoked.epoca >= gruppo.certificatoMembro.epoca) {
        pendingRevocationSync.delete(payload.groupId);
        ctx.clearGroupSyncState(payload.groupId);
        ctx.sessioniGruppo.eliminaGruppo(payload.groupId);
        dispatch(
          gruppoStatoCambiato({
            groupId: payload.groupId,
            stato: 'rimosso',
          }),
        );
        return;
      }

      if (verifiedRevocations.length > 0) {
        dispatch(
          revocheGruppoApplicate({
            groupId: payload.groupId,
            revoche: verifiedRevocations,
          }),
        );
      }

      const deferred = pendingRevocationSync.get(payload.groupId);
      const nextOffset = payload.offset + payload.revoche.length;
      const needsMorePages =
        payload.haAltre &&
        payload.revoche.length > 0 &&
        nextOffset < payload.totale;

      if (deferred) {
        if (payload.offset !== deferred.expectedOffset) {
          return;
        }
        if (needsMorePages) {
          pendingRevocationSync.set(payload.groupId, {
            wasPendingReconnect: deferred.wasPendingReconnect,
            expectedOffset: nextOffset,
          });
          const syncRevocations = ctx.relayAttivo().sincronizzaRevocheGruppo;
          if (syncRevocations) {
            try {
              syncRevocations({
                groupId: payload.groupId,
                offset: nextOffset,
                revocations: [],
              });
            } catch {
              // Fail closed: never finalize group sync while revocation pages remain unfetched.
            }
          }
          return;
        }
        pendingRevocationSync.delete(payload.groupId);
        finalizeGroupStateSync(
          payload.groupId,
          deferred.wasPendingReconnect,
          dispatch,
          getState,
        );
        return;
      }

      if (needsMorePages) {
        const syncRevocations = ctx.relayAttivo().sincronizzaRevocheGruppo;
        if (syncRevocations) {
          try {
            syncRevocations({
              groupId: payload.groupId,
              offset: nextOffset,
              revocations: [],
            });
          } catch {
            // Best-effort unsolicited revocation pagination.
          }
        }
      }

      if (verifiedRevocations.length > 0) {
        syncGroupSessions(
          ctx,
          payload.groupId,
          getState() as RootState,
          dispatch,
          getState,
        );
        dispatch(statoCrittograficoAggiornato());
      }
    },
  });

  startListening({
    matcher: isMembershipChangeEvent,
    effect: (action, { dispatch, getState }) => {
      if (!isMembershipChangeEvent(action)) return;
      if (pendingRevocationSync.has(action.payload.groupId)) return;
      const state = getState() as RootState;
      syncGroupSessions(ctx, action.payload.groupId, state, dispatch, getState);
      if (membroGruppoOnlineRicevuto.match(action)) {
        const ownId = ctx.ownIdFromState(state);
        const peerId = action.payload.membro.tacitusId;
        const eventDevices =
          action.payload.deviceIds ??
          (action.payload.deviceId ? [action.payload.deviceId] : []);
        if (eventDevices.length > 0) {
          for (const deviceId of eventDevices) {
            if (
              peerId !== ownId ||
              ctx.isOwnSiblingSender(state, peerId, deviceId)
            ) {
              schedulePairwiseRepair(
                ctx,
                action.payload.groupId,
                peerId,
                deviceId,
                dispatch,
                getState,
                ctx.captureToken(action.payload.groupId),
              );
            }
          }
        } else if (peerId !== ownId) {
          schedulePairwiseRepair(
            ctx,
            action.payload.groupId,
            peerId,
            undefined,
            dispatch,
            getState,
            ctx.captureToken(action.payload.groupId),
          );
        }
      }
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    actionCreator: membroGruppoRimossoLocalmente,
    effect: ({ payload }, { dispatch, getState }) => {
      if (pendingRevocationSync.has(payload.groupId)) return;
      syncGroupSessions(
        ctx,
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

      const firmatario =
        payload.firmatarioId ??
        gruppo.certificatoMembro.fondatoreId ??
        gruppo.creatoreId;
      if (!puoRimuovereMembro(gruppo, firmatario, payload.targetId)) return;
      const doc = gruppo.ruoli?.documenti[firmatario];
      let valid = false;
      try {
        valid = verifyGroupRevocationCertificate({
          groupId: payload.groupId,
          creatorId: firmatario,
          creatorNickname:
            doc?.nickname ??
            gruppo.certificatoMembro.creatoreIdentityNickname ??
            gruppo.certificatoMembro.creatoreNickname,
          creatorPublicKey: fromBase64Url(
            doc?.publicKey ?? gruppo.certificatoMembro.creatorePublicKey,
          ),
          revokedMemberId: payload.targetId,
          epoch: payload.epoca,
          signature: fromBase64Url(payload.firma),
        });
      } catch {
        valid = false;
      }
      if (!valid) return;

      const ownId = ctx.ownIdFromState(state);
      dispatch(
        membroGruppoRimosso({
          ...payload,
          proprioTacitusId: ownId,
        }),
      );
      const nextState = getState() as RootState;
      if (nextState.gruppi.perGruppo[payload.groupId]?.stato !== 'attivo') {
        pendingRevocationSync.delete(payload.groupId);
        ctx.clearGroupSyncState(payload.groupId);
      }
      if (pendingRevocationSync.has(payload.groupId)) return;
      syncGroupSessions(ctx, payload.groupId, nextState, dispatch, getState);
      dispatch(statoCrittograficoAggiornato());
    },
  });

  startListening({
    actionCreator: membroGruppoRimosso,
    effect: ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      if (state.gruppi.perGruppo[payload.groupId]?.stato !== 'attivo') {
        pendingRevocationSync.delete(payload.groupId);
        ctx.clearGroupSyncState(payload.groupId);
        ctx.sessioniGruppo.eliminaGruppo(payload.groupId);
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

      const proprietarioId = proprietarioGruppo(gruppo);
      const doc = gruppo.ruoli?.documenti[proprietarioId];
      let valid = false;
      try {
        valid = verifyGroupDissolveCertificate({
          groupId: payload.groupId,
          creatorId: proprietarioId,
          creatorNickname:
            doc?.nickname ??
            gruppo.certificatoMembro.creatoreIdentityNickname ??
            gruppo.certificatoMembro.creatoreNickname,
          creatorPublicKey: fromBase64Url(
            doc?.publicKey ?? gruppo.certificatoMembro.creatorePublicKey,
          ),
          signature: fromBase64Url(payload.firma),
        });
      } catch {
        valid = false;
      }
      if (!valid) return;

      pendingRevocationSync.delete(payload.groupId);
      ctx.clearGroupSyncState(payload.groupId);
      ctx.sessioniGruppo.eliminaGruppo(payload.groupId);
      dispatch(gruppoSciolto(payload.groupId));
    },
  });

  startListening({
    actionCreator: gruppoSciolto,
    effect: ({ payload: groupId }, { dispatch, getState }) => {
      pendingRevocationSync.delete(groupId);
      ctx.clearGroupSyncState(groupId);
      ctx.sessioniGruppo.eliminaGruppo(groupId);
      if ((getState() as RootState).outbox !== undefined) {
        dispatch(outboxGruppoPulita(groupId));
      }
    },
  });

  startListening({
    actionCreator: gruppoEliminatoLocalmente,
    effect: ({ payload: groupId }, { dispatch, getState }) => {
      pendingRevocationSync.delete(groupId);
      ctx.clearGroupSyncState(groupId);
      ctx.sessioniGruppo.eliminaGruppo(groupId);
      if ((getState() as RootState).outbox !== undefined) {
        dispatch(outboxGruppoPulita(groupId));
      }
    },
  });

  startListening({
    actionCreator: gruppoStatoCambiato,
    effect: ({ payload }, { dispatch, getState }) => {
      if (payload.stato !== 'attivo') {
        pendingRevocationSync.delete(payload.groupId);
        ctx.clearGroupSyncState(payload.groupId);
        ctx.sessioniGruppo.eliminaGruppo(payload.groupId);
        if ((getState() as RootState).outbox !== undefined) {
          dispatch(outboxGruppoPulita(payload.groupId));
        }
      }
    },
  });

  startListening({
    actionCreator: erroreGruppoRelayRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      pendingRevocationSync.delete(payload.groupId);
      ctx.pendingReconnectSync.delete(payload.groupId);
      ctx.pendingReconnectFrames.delete(payload.groupId);
      const state = getState() as RootState;
      const gruppo = state.gruppi.perGruppo[payload.groupId];
      if (!gruppo || gruppo.stato !== 'attivo') {
        ctx.clearGroupSyncState(payload.groupId);
        ctx.sessioniGruppo.eliminaGruppo(payload.groupId);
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
        if (
          gruppo.stato === 'attivo' &&
          !pendingRevocationSync.has(gruppo.groupId)
        ) {
          syncGroupSessions(ctx, gruppo.groupId, state, dispatch, getState);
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
      if (!ctx.ports.getIdentity()) return;
      let synced = false;
      Object.values(state.gruppi.perGruppo).forEach(gruppo => {
        if (
          gruppo.stato === 'attivo' &&
          !pendingRevocationSync.has(gruppo.groupId)
        ) {
          syncGroupSessions(ctx, gruppo.groupId, state, dispatch, getState);
          synced = true;
        }
      });
      if (synced) {
        dispatch(statoCrittograficoAggiornato());
      }
    },
  });
};

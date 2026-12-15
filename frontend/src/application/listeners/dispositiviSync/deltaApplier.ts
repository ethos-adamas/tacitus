import { isAnyOf, type UnknownAction } from '@reduxjs/toolkit';
import type { GroupId, StatoGruppo } from '../../../domain/gruppi';
import {
  calcolaContattiDaRichiedere,
  type ContattoMigrazione,
} from '../../../domain/mergeIdentita';
import {
  MAX_RECONNECT_RECEIPTS,
  type Contatto,
} from '../../../domain/relazioni';
import {
  applicaDeltaIdempotente,
  calcolaDeltaMancante,
  haGapLogSyncPerPeer,
  type OperazioneSync,
} from '../../../domain/sincronizzazioneDispositivi';
import type { TacitusId } from '../../../domain/tacitusId';
import { solveContactRequestPowAsync } from '../../../infrastructure/protocol/powSolver';
import type { VoceRiconnessione } from '../../../infrastructure/relay/relayConnection';
import {
  chatFissataAlternata,
  chatFissateRiordinate,
  chatFissateSincronizzateApplicate,
} from '../../store/chatFissateSlice';
import {
  conversazioneSelezionata,
  letturaConversazioneSincronizzata,
  messaggiConversazioneUniti,
  messaggioFissatoSincronizzatoApplicato,
  reazioneSincronizzataApplicata,
} from '../../store/conversazioniSlice';
import {
  deltaSyncRemotoApplicato,
  operazioneSyncLocaleAccodata,
} from '../../store/dispositiviSlice';
import {
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  contattoSbloccato,
  gruppoRecuperatoDaSync,
  gruppoSciolto,
  gruppoSelezionato,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoAnnullatoRicevuto,
  invitoGruppoRifiutatoRicevuto,
  membroGruppoRimosso,
  membroGruppoUscitoRicevuto,
  messaggioFissatoApplicato,
  messaggioGruppoFissatoApplicato,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioRicevuto,
  reazioneApplicata,
  reazioneGruppoApplicata,
  ricevutaRiconnessioneSalvata,
  statoGruppoApplicato,
} from '../../store/eventi';
import { avvisoMostrato } from '../../store/feedbackSlice';
import {
  gruppoCreato,
  gruppoEliminatoLocalmente,
  gruppoSincronizzatoUnito,
  gruppoStatoCambiato,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoInviatoLocale,
  letturaGruppoSincronizzata,
  membroGruppoRimossoLocalmente,
  messaggioGruppoFissatoSincronizzatoApplicato,
  muteGruppoAggiornato,
  muteGruppoSincronizzatoApplicato,
  reazioneGruppoSincronizzataApplicata,
} from '../../store/gruppiSlice';
import { nicknameLocaleAggiornato } from '../../store/identitaLocaleSlice';
import {
  messaggiSalvatiFissatiUniti,
  messaggiSalvatiUniti,
  messaggioSalvatoAggiunto,
  messaggioSalvatoFissatoApplicato,
  messaggioSalvatoFissatoSincronizzatoApplicato,
  reazioneSalvataApplicata,
  reazioneSalvataSincronizzataApplicata,
} from '../../store/messaggiSalvatiSlice';
import {
  contattiSincronizzatiUniti,
  relazioneSincronizzataApplicata,
} from '../../store/relazioniSlice';
import type { RootState } from '../../store/store';
import type { DeviceSyncEnvelope } from './envelopeCodec';
import {
  getOnlineSiblingDevices,
  sanitizeRecoveredMembers,
  sendChunkedItems,
  sendEncryptedEnvelope,
  verifyRecoveredGroupPayload,
  type DispositiviSyncContext,
} from './shared';
import { sendFullSnapshotToPeer } from './snapshotCoordinator';

const sameReconnectReceipt = (
  a: Contatto['ricevutaRiconnessione'],
  b: Contatto['ricevutaRiconnessione'],
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.nickname === b.nickname &&
    a.publicKey === b.publicKey &&
    a.signature === b.signature
  );
};

const extractGroupIdFromAction = (action: unknown): GroupId | undefined => {
  if (gruppoSciolto.match(action)) {
    return action.payload;
  }
  if (gruppoCreato.match(action)) {
    return action.payload.groupId;
  }
  if (
    statoGruppoApplicato.match(action) ||
    gruppoStatoCambiato.match(action) ||
    membroGruppoUscitoRicevuto.match(action) ||
    membroGruppoRimosso.match(action) ||
    membroGruppoRimossoLocalmente.match(action) ||
    invitoGruppoInviatoLocale.match(action) ||
    invitoGruppoAnnullatoLocalmente.match(action) ||
    invitoGruppoAnnullatoRicevuto.match(action) ||
    invitoGruppoAccettatoRicevuto.match(action) ||
    invitoGruppoRifiutatoRicevuto.match(action)
  ) {
    return action.payload.groupId;
  }
  return undefined;
};

export const isSyncableLocalEvent = isAnyOf(
  messaggioInviato,
  messaggioRicevuto,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioSalvatoAggiunto,
  muteGruppoAggiornato,
  reazioneApplicata,
  reazioneGruppoApplicata,
  reazioneSalvataApplicata,
  messaggioFissatoApplicato,
  messaggioGruppoFissatoApplicato,
  messaggioSalvatoFissatoApplicato,
  conversazioneSelezionata,
  gruppoSelezionato,
  contattoAssociato,
  ricevutaRiconnessioneSalvata,
  contattoRimosso,
  contattoBloccato,
  contattoSbloccato,
  gruppoCreato,
  statoGruppoApplicato,
  membroGruppoRimosso,
  membroGruppoRimossoLocalmente,
  membroGruppoUscitoRicevuto,
  gruppoSciolto,
  gruppoStatoCambiato,
  gruppoEliminatoLocalmente,
  invitoGruppoInviatoLocale,
  invitoGruppoAnnullatoLocalmente,
  invitoGruppoAnnullatoRicevuto,
  invitoGruppoAccettatoRicevuto,
  invitoGruppoRifiutatoRicevuto,
  nicknameLocaleAggiornato,
  chatFissataAlternata,
  chatFissateRiordinate,
);

const buildLocalSyncOperation = (
  ctx: DispositiviSyncContext,
  action: UnknownAction,
  state: RootState,
  originalState: RootState,
): OperazioneSync | undefined => {
  if (messaggioInviato.match(action) || messaggioRicevuto.match(action)) {
    return {
      kind: 'messaggio.contatto',
      contattoId: action.payload.tacitusId,
      messaggio: action.payload.messaggio,
    };
  }
  if (
    messaggioGruppoInviato.match(action) ||
    messaggioGruppoRicevuto.match(action)
  ) {
    return {
      kind: 'messaggio.gruppo',
      groupId: action.payload.groupId,
      messaggio: action.payload.messaggio,
    };
  }
  if (messaggioSalvatoAggiunto.match(action)) {
    return {
      kind: 'messaggio.salvato',
      messaggio: action.payload,
    };
  }
  if (muteGruppoAggiornato.match(action)) {
    return {
      kind: 'gruppo.mute',
      groupId: action.payload.groupId,
      silenziatoFinoA: action.payload.silenziatoFinoA,
      notificaMenzioniQuandoSilenziato:
        action.payload.notificaMenzioniQuandoSilenziato,
    };
  }
  if (reazioneApplicata.match(action)) {
    return {
      kind: 'reazione.imposta',
      scopeKind: 'contatto',
      scopeId: action.payload.tacitusId,
      targetMessageId: action.payload.targetMessageId,
      autoreId: action.payload.autoreId,
      emoji: action.payload.emoji,
    };
  }
  if (reazioneGruppoApplicata.match(action)) {
    return {
      kind: 'reazione.imposta',
      scopeKind: 'gruppo',
      scopeId: action.payload.groupId,
      targetMessageId: action.payload.targetMessageId,
      autoreId: action.payload.autoreId,
      emoji: action.payload.emoji,
    };
  }
  if (reazioneSalvataApplicata.match(action)) {
    return {
      kind: 'reazione.imposta',
      scopeKind: 'salvati',
      scopeId: 'salvati',
      targetMessageId: action.payload.targetMessageId,
      autoreId: action.payload.autoreId,
      emoji: action.payload.emoji,
    };
  }
  if (messaggioFissatoApplicato.match(action)) {
    return {
      kind: 'messaggio.fissa',
      scopeKind: 'contatto',
      scopeId: action.payload.tacitusId,
      targetMessageId: action.payload.targetMessageId,
      fissato: action.payload.fissato,
      fissatoIl: action.payload.fissatoIl,
      fissatoDa: action.payload.fissatoDa,
    };
  }
  if (messaggioGruppoFissatoApplicato.match(action)) {
    return {
      kind: 'messaggio.fissa',
      scopeKind: 'gruppo',
      scopeId: action.payload.groupId,
      targetMessageId: action.payload.targetMessageId,
      fissato: action.payload.fissato,
      fissatoIl: action.payload.fissatoIl,
      fissatoDa: action.payload.fissatoDa,
    };
  }
  if (messaggioSalvatoFissatoApplicato.match(action)) {
    return {
      kind: 'messaggio.fissa',
      scopeKind: 'salvati',
      scopeId: 'salvati',
      targetMessageId: action.payload.targetMessageId,
      fissato: action.payload.fissato,
      fissatoIl: action.payload.fissatoIl,
      fissatoDa: action.payload.fissatoDa,
    };
  }
  if (conversazioneSelezionata.match(action)) {
    if (!action.payload) return undefined;
    const prevConv = originalState.conversazioni.perContatto[action.payload];
    const conv = state.conversazioni.perContatto[action.payload];
    if (!conv || conv.messaggi.length === 0) return undefined;
    let maxCreatedAt = 0;
    for (let i = 0; i < conv.messaggi.length; i += 1) {
      const ts = conv.messaggi[i].creatoIl;
      if (ts > maxCreatedAt) maxCreatedAt = ts;
    }
    if (!maxCreatedAt) return undefined;
    const scopeKey = `contatto:${action.payload}`;
    const prevCursor = ctx.lastReadCursorByScope.get(scopeKey) ?? 0;
    const hadUnread = (prevConv?.nonLetti ?? 0) > 0;
    if (!hadUnread && maxCreatedAt <= prevCursor) return undefined;
    if (!hadUnread && prevCursor === 0) {
      ctx.lastReadCursorByScope.set(scopeKey, maxCreatedAt);
      return undefined;
    }
    ctx.lastReadCursorByScope.set(scopeKey, Math.max(prevCursor, maxCreatedAt));
    return {
      kind: 'lettura.avanza',
      scopeKind: 'contatto',
      scopeId: action.payload,
      lettoFinoA: maxCreatedAt,
    };
  }
  if (gruppoSelezionato.match(action)) {
    if (!action.payload) return undefined;
    const prevGruppo = originalState.gruppi.perGruppo[action.payload];
    const gruppo = state.gruppi.perGruppo[action.payload];
    if (!gruppo || gruppo.messaggi.length === 0) return undefined;
    let maxCreatedAt = 0;
    for (let i = 0; i < gruppo.messaggi.length; i += 1) {
      const ts = gruppo.messaggi[i].creatoIl;
      if (ts > maxCreatedAt) maxCreatedAt = ts;
    }
    if (!maxCreatedAt) return undefined;
    const scopeKey = `gruppo:${action.payload}`;
    const prevCursor = ctx.lastReadCursorByScope.get(scopeKey) ?? 0;
    const hadUnread = (prevGruppo?.nonLetti ?? 0) > 0;
    if (!hadUnread && maxCreatedAt <= prevCursor) return undefined;
    if (!hadUnread && prevCursor === 0) {
      ctx.lastReadCursorByScope.set(scopeKey, maxCreatedAt);
      return undefined;
    }
    ctx.lastReadCursorByScope.set(scopeKey, Math.max(prevCursor, maxCreatedAt));
    return {
      kind: 'lettura.avanza',
      scopeKind: 'gruppo',
      scopeId: action.payload,
      lettoFinoA: maxCreatedAt,
    };
  }
  if (
    contattoAssociato.match(action) ||
    ricevutaRiconnessioneSalvata.match(action)
  ) {
    const tacitusId = action.payload.tacitusId;
    const contatto = state.relazioni.contatti[tacitusId];
    const relazione = state.relazioni.relazioni[tacitusId];
    if (!contatto || !relazione) return undefined;
    const prevContatto = originalState.relazioni.contatti[tacitusId];
    const prevRelazione = originalState.relazioni.relazioni[tacitusId];
    if (
      prevContatto &&
      prevRelazione &&
      prevContatto.nickname === contatto.nickname &&
      sameReconnectReceipt(
        prevContatto.ricevutaRiconnessione,
        contatto.ricevutaRiconnessione,
      ) &&
      Boolean(prevRelazione.offlineCapable) ===
        Boolean(relazione.offlineCapable)
    ) {
      return undefined;
    }
    return { kind: 'relazione.imposta', contatto, relazione };
  }
  if (contattoRimosso.match(action)) {
    return { kind: 'contatto.rimuovi', contattoId: action.payload };
  }
  if (contattoBloccato.match(action)) {
    return {
      kind: 'contatto.blocco',
      contattoId: action.payload,
      bloccato: true,
    };
  }
  if (contattoSbloccato.match(action)) {
    return {
      kind: 'contatto.blocco',
      contattoId: action.payload,
      bloccato: false,
    };
  }
  if (gruppoEliminatoLocalmente.match(action)) {
    return {
      kind: 'gruppo.rimosso',
      groupId: action.payload,
      motivo: 'eliminato',
    };
  }
  if (nicknameLocaleAggiornato.match(action)) {
    if (
      typeof action.payload !== 'object' ||
      action.payload.aggiornatoIl === undefined
    ) {
      return undefined;
    }
    const { aggiornatoIl, nickname } = action.payload;
    const alreadyQueued = state.dispositivi.logSync.some(
      entry =>
        entry.op.kind === 'identita.nickname' &&
        entry.op.aggiornatoIl >= aggiornatoIl &&
        entry.op.nickname === nickname,
    );
    if (alreadyQueued) return undefined;
    return { kind: 'identita.nickname', nickname, aggiornatoIl };
  }
  if (
    chatFissataAlternata.match(action) ||
    chatFissateRiordinate.match(action)
  ) {
    const nextPinned = state.chatFissate;
    const prevPinned = originalState.chatFissate;
    if (
      !nextPinned ||
      nextPinned.aggiornatoIl === undefined ||
      nextPinned.aggiornatoIl === prevPinned?.aggiornatoIl
    ) {
      return undefined;
    }
    return {
      kind: 'chat.fissate',
      ordine: [...nextPinned.ordine],
      aggiornatoIl: nextPinned.aggiornatoIl,
    };
  }
  const groupId = extractGroupIdFromAction(action);
  const gruppo = groupId ? state.gruppi.perGruppo[groupId] : undefined;
  if (!groupId || !gruppo) return undefined;
  return {
    kind: 'gruppo.stato',
    groupId,
    nome: gruppo.nome,
    creatoreId: gruppo.creatoreId,
    stato: gruppo.stato,
    epocaCorrente: gruppo.epocaCorrente,
    certificatoMembro: gruppo.certificatoMembro,
    membri: gruppo.membri,
    invitatiInAttesa: gruppo.invitatiInAttesa,
    revoche: gruppo.revoche,
    ...(gruppo.silenziatoFinoA !== undefined
      ? { silenziatoFinoA: gruppo.silenziatoFinoA }
      : {}),
    ...(gruppo.notificaMenzioniQuandoSilenziato !== undefined
      ? {
          notificaMenzioniQuandoSilenziato:
            gruppo.notificaMenzioniQuandoSilenziato,
        }
      : {}),
  };
};

export const handleLocalSyncableEvent = async (
  ctx: DispositiviSyncContext,
  action: UnknownAction,
  dispatch: (action: UnknownAction) => unknown,
  getOriginalState: () => unknown,
  getState: () => unknown,
): Promise<void> => {
  if (ctx.isApplyingRemoteSync()) return;
  const state = getState() as RootState;
  if (state.identitaLocale.stato !== 'pronta') return;
  if (!state.dispositivi?.deviceIdLocale) return;

  const op = buildLocalSyncOperation(
    ctx,
    action,
    state,
    getOriginalState() as RootState,
  );
  if (!op) return;

  dispatch(operazioneSyncLocaleAccodata({ op, nowMs: ctx.ports.clock() }));
  const nextState = getState() as RootState;
  const latest = nextState.dispositivi.logSync.at(-1);
  if (!latest) return;
  for (const peer of getOnlineSiblingDevices(nextState)) {
    await ctx.enqueuePeerTask(peer.deviceId, async () => {
      await sendEncryptedEnvelope(ctx, peer.deviceId, {
        kind: 'sync.delta',
        entries: [latest],
      });
    });
  }
};

export const handleDecryptedEnvelope = async (
  ctx: DispositiviSyncContext,
  fromDeviceId: string,
  envelope: DeviceSyncEnvelope,
  dispatch: (action: UnknownAction) => unknown,
  getState: () => unknown,
): Promise<void> => {
  const state = getState() as RootState;
  const ownId =
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined;

  switch (envelope.kind) {
    case 'sync.vector': {
      if (
        haGapLogSyncPerPeer({
          logLocale: state.dispositivi.logSync,
          vettoreLocale: state.dispositivi.vettoreSync,
          vettoreRemoto: envelope.vector,
          minSeqPerOrigine: state.dispositivi.minSeqPerOrigine,
        })
      ) {
        await sendFullSnapshotToPeer(ctx, getState, fromDeviceId);
        return;
      }
      const missing = calcolaDeltaMancante(
        state.dispositivi.logSync,
        envelope.vector,
      );
      await sendChunkedItems(ctx, fromDeviceId, missing, entries => ({
        kind: 'sync.delta',
        entries,
      }));
      return;
    }
    case 'sync.snapshot_request': {
      await sendFullSnapshotToPeer(ctx, getState, fromDeviceId);
      return;
    }
    case 'sync.snapshot_identity': {
      ctx.setApplyingRemoteSync(true);
      try {
        ctx.applyRemoteNicknameUpdate(
          dispatch,
          getState,
          envelope.nickname,
          envelope.nicknameUpdatedAt,
        );
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      return;
    }
    case 'sync.snapshot_pinned': {
      ctx.setApplyingRemoteSync(true);
      try {
        dispatch(
          chatFissateSincronizzateApplicate({
            ordine: envelope.ordine,
            aggiornatoIl: envelope.aggiornatoIl,
          }),
        );
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      return;
    }
    case 'sync.snapshot_contacts':
    case 'sync.migration_contacts': {
      const preApplyState = getState() as RootState;
      const pendingReconnects = new Map<TacitusId, VoceRiconnessione>();
      ctx.setApplyingRemoteSync(true);
      try {
        const simpleContacts: ContattoMigrazione[] = [];
        for (const entry of envelope.contatti) {
          if ('ricevutaRiconnessione' in entry && entry.ricevutaRiconnessione) {
            const isBlocked = Boolean(
              preApplyState.relazioni.blocchi[entry.tacitusId],
            );
            const currentRel =
              preApplyState.relazioni.relazioni[entry.tacitusId];
            if (
              envelope.kind === 'sync.snapshot_contacts' &&
              !isBlocked &&
              currentRel?.stato !== 'attiva'
            ) {
              pendingReconnects.set(entry.tacitusId, {
                tacitusId: entry.tacitusId,
                nickname: entry.ricevutaRiconnessione.nickname,
                publicKey: entry.ricevutaRiconnessione.publicKey,
                signature: entry.ricevutaRiconnessione.signature,
              });
            }
            dispatch(
              relazioneSincronizzataApplicata({
                contatto: {
                  tacitusId: entry.tacitusId,
                  nickname: entry.nickname,
                  ricevutaRiconnessione: entry.ricevutaRiconnessione,
                },
                relazione: {
                  tacitusId: entry.tacitusId,
                  stato: 'da-riattivare',
                  ...(entry.offlineCapable ? { offlineCapable: true } : {}),
                },
              }),
            );
            dispatch(
              messaggiConversazioneUniti({
                tacitusId: entry.tacitusId,
                messaggi: [],
              }),
            );
          } else {
            simpleContacts.push({
              tacitusId: entry.tacitusId,
              nickname: entry.nickname,
            });
          }
        }
        if (simpleContacts.length > 0) {
          dispatch(contattiSincronizzatiUniti(simpleContacts));
        }
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      if (
        envelope.kind === 'sync.snapshot_contacts' &&
        pendingReconnects.size > 0 &&
        (getState() as RootState).connessioneRelay === 'online'
      ) {
        try {
          ctx.ports
            .getRelay()
            .sincronizzaRiconnessioni(
              Array.from(pendingReconnects.values()).slice(
                0,
                MAX_RECONNECT_RECEIPTS,
              ),
            );
        } catch {
          // Best effort reconnect receipt sync.
        }
      }
      return;
    }
    case 'sync.snapshot_conv':
    case 'sync.migration_conv': {
      ctx.setApplyingRemoteSync(true);
      try {
        dispatch(
          messaggiConversazioneUniti({
            tacitusId: envelope.tacitusId,
            messaggi: envelope.messaggi,
            ...(envelope.kind === 'sync.snapshot_conv' &&
            envelope.messaggiFissati !== undefined
              ? { messaggiFissati: envelope.messaggiFissati }
              : {}),
          }),
        );
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      return;
    }
    case 'sync.snapshot_group': {
      const existing = state.gruppi.perGruppo[envelope.groupId];
      const wasActive = existing?.stato === 'attivo';
      const verified =
        ownId && envelope.certificatoMembro
          ? verifyRecoveredGroupPayload({
              groupId: envelope.groupId,
              nome: envelope.nome,
              creatoreId: envelope.creatoreId,
              ownId,
              cert: envelope.certificatoMembro,
              existingRevoche: existing?.revoche ?? {},
              incomingRevoche: envelope.revoche,
            })
          : undefined;
      const archivedState =
        envelope.stato === 'eliminato' || envelope.stato === 'rimosso';
      const hasAuthoritativeMeta = Boolean(verified) || archivedState;
      const effectiveStato: StatoGruppo | undefined = verified
        ? 'attivo'
        : archivedState
          ? envelope.stato
          : undefined;

      ctx.setApplyingRemoteSync(true);
      try {
        dispatch(
          gruppoSincronizzatoUnito({
            groupId: envelope.groupId,
            nome: verified?.nome ?? envelope.nome,
            creatoreId: envelope.creatoreId,
            autorevole: hasAuthoritativeMeta,
            ...(effectiveStato !== undefined ? { stato: effectiveStato } : {}),
            ...(envelope.epocaCorrente !== undefined
              ? { epocaCorrente: envelope.epocaCorrente }
              : {}),
            ...(envelope.certificatoMembro !== undefined
              ? { certificatoMembro: envelope.certificatoMembro }
              : {}),
            ...(verified
              ? {
                  membri: sanitizeRecoveredMembers(
                    existing?.membri ?? {},
                    envelope.membri,
                  ),
                }
              : envelope.membri !== undefined
                ? { membri: envelope.membri }
                : {}),
            ...(envelope.invitatiInAttesa !== undefined
              ? { invitatiInAttesa: envelope.invitatiInAttesa }
              : {}),
            ...(verified
              ? { revoche: verified.mergedRevoche }
              : envelope.revoche !== undefined
                ? { revoche: envelope.revoche }
                : {}),
            messaggi: envelope.messaggi,
            ...(envelope.messaggiFissati !== undefined
              ? { messaggiFissati: envelope.messaggiFissati }
              : {}),
            ...(envelope.silenziatoFinoA !== undefined
              ? { silenziatoFinoA: envelope.silenziatoFinoA }
              : {}),
            ...(envelope.notificaMenzioniQuandoSilenziato !== undefined
              ? {
                  notificaMenzioniQuandoSilenziato:
                    envelope.notificaMenzioniQuandoSilenziato,
                }
              : {}),
          }),
        );
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      if (!wasActive && verified) {
        dispatch(gruppoRecuperatoDaSync(envelope.groupId));
      }
      return;
    }
    case 'sync.migration_group': {
      ctx.setApplyingRemoteSync(true);
      try {
        dispatch(
          gruppoSincronizzatoUnito({
            groupId: envelope.groupId,
            nome: envelope.nome,
            creatoreId: envelope.creatoreId,
            autorevole: false,
            messaggi: envelope.messaggi,
            ...(envelope.messaggiFissati !== undefined
              ? { messaggiFissati: envelope.messaggiFissati }
              : {}),
            ...(envelope.silenziatoFinoA !== undefined
              ? { silenziatoFinoA: envelope.silenziatoFinoA }
              : {}),
          }),
        );
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      return;
    }
    case 'sync.snapshot_saved':
    case 'sync.migration_saved': {
      ctx.setApplyingRemoteSync(true);
      try {
        if (envelope.messaggi.length > 0) {
          dispatch(messaggiSalvatiUniti(envelope.messaggi));
        }
        if (
          envelope.kind === 'sync.snapshot_saved' &&
          envelope.messaggiFissati?.length
        ) {
          dispatch(messaggiSalvatiFissatiUniti(envelope.messaggiFissati));
        }
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      return;
    }
    case 'sync.migration_done': {
      if (!ownId) return;
      const daRichiedere = calcolaContattiDaRichiedere(
        state.relazioni.contatti,
        state.relazioni.blocchi,
        ownId,
        { contatti: envelope.contatti },
        state.relazioni.relazioni,
      ).filter(targetId => !state.relazioni.intenti[targetId]);
      ctx.setApplyingRemoteSync(true);
      try {
        dispatch(contattiSincronizzatiUniti(envelope.contatti));
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      for (const targetId of daRichiedere) {
        try {
          const nonce = await solveContactRequestPowAsync(ownId, targetId);
          ctx.ports.getRelay().inviaRichiestaContatto(targetId, nonce);
        } catch {
          // Best-effort contact request for migrated-only contacts.
        }
      }
      await sendEncryptedEnvelope(ctx, fromDeviceId, {
        kind: 'sync.migration_ack',
      });
      await sendFullSnapshotToPeer(ctx, getState, fromDeviceId);
      dispatch(
        avvisoMostrato(
          daRichiedere.length > 0
            ? `Chat unite. Inviata richiesta di contatto a ${daRichiedere.length} ${daRichiedere.length === 1 ? 'nuovo contatto' : 'nuovi contatti'}.`
            : 'Chat unite e sincronizzate.',
        ),
      );
      return;
    }
    case 'sync.migration_ack': {
      ctx.migrationSendingToPeer.delete(fromDeviceId);
      await ctx.ports.persistence
        .deletePendingMigration()
        .catch(() => undefined);
      dispatch(
        avvisoMostrato(
          'Unione completata: entrambi i dispositivi ora usano lo stesso Tacitus ID.',
        ),
      );
      return;
    }
    case 'sync.delta': {
      const merged = applicaDeltaIdempotente(
        state.dispositivi.logSync,
        state.dispositivi.vettoreSync,
        envelope.entries,
        state.dispositivi.minSeqPerOrigine,
      );
      const { nuoviEventi } = merged;
      if (nuoviEventi.length === 0) return;

      dispatch(
        deltaSyncRemotoApplicato({
          delta: nuoviEventi,
          nowMs: ctx.ports.clock(),
          precomputed: merged,
        }),
      );

      const recoveredGroups: GroupId[] = [];
      const pendingReconnects = new Map<TacitusId, VoceRiconnessione>();
      ctx.setApplyingRemoteSync(true);
      try {
        for (const entry of nuoviEventi) {
          const { op } = entry;
          if (op.kind === 'messaggio.contatto') {
            dispatch(
              messaggiConversazioneUniti({
                tacitusId: op.contattoId,
                messaggi: [op.messaggio],
              }),
            );
          } else if (op.kind === 'messaggio.gruppo') {
            const latest = getState() as RootState;
            const existingGroup = latest.gruppi.perGruppo[op.groupId];
            if (existingGroup) {
              dispatch(
                gruppoSincronizzatoUnito({
                  groupId: op.groupId,
                  nome: existingGroup.nome,
                  creatoreId: existingGroup.creatoreId,
                  autorevole: false,
                  messaggi: [op.messaggio],
                  incrementaNonLetti: true,
                }),
              );
            }
          } else if (op.kind === 'messaggio.salvato') {
            dispatch(messaggiSalvatiUniti([op.messaggio]));
          } else if (op.kind === 'gruppo.mute') {
            dispatch(
              muteGruppoSincronizzatoApplicato({
                groupId: op.groupId,
                silenziatoFinoA: op.silenziatoFinoA,
                notificaMenzioniQuandoSilenziato:
                  op.notificaMenzioniQuandoSilenziato,
              }),
            );
          } else if (op.kind === 'reazione.imposta') {
            if (op.scopeKind === 'contatto') {
              dispatch(
                reazioneSincronizzataApplicata({
                  tacitusId: op.scopeId as TacitusId,
                  targetMessageId: op.targetMessageId,
                  autoreId: op.autoreId,
                  emoji: op.emoji,
                }),
              );
            } else if (op.scopeKind === 'gruppo') {
              dispatch(
                reazioneGruppoSincronizzataApplicata({
                  groupId: op.scopeId as GroupId,
                  targetMessageId: op.targetMessageId,
                  autoreId: op.autoreId,
                  emoji: op.emoji,
                }),
              );
            } else if (op.scopeKind === 'salvati') {
              dispatch(
                reazioneSalvataSincronizzataApplicata({
                  targetMessageId: op.targetMessageId,
                  autoreId: op.autoreId,
                  emoji: op.emoji,
                }),
              );
            }
          } else if (op.kind === 'messaggio.fissa') {
            if (op.scopeKind === 'contatto') {
              dispatch(
                messaggioFissatoSincronizzatoApplicato({
                  tacitusId: op.scopeId as TacitusId,
                  targetMessageId: op.targetMessageId,
                  fissato: op.fissato,
                  fissatoIl: op.fissatoIl,
                  fissatoDa: op.fissatoDa,
                }),
              );
            } else if (op.scopeKind === 'gruppo') {
              dispatch(
                messaggioGruppoFissatoSincronizzatoApplicato({
                  groupId: op.scopeId as GroupId,
                  targetMessageId: op.targetMessageId,
                  fissato: op.fissato,
                  fissatoIl: op.fissatoIl,
                  fissatoDa: op.fissatoDa,
                }),
              );
            } else if (op.scopeKind === 'salvati') {
              dispatch(
                messaggioSalvatoFissatoSincronizzatoApplicato({
                  targetMessageId: op.targetMessageId,
                  fissato: op.fissato,
                  fissatoIl: op.fissatoIl,
                  fissatoDa: op.fissatoDa,
                }),
              );
            }
          } else if (op.kind === 'lettura.avanza') {
            const scopeKey = `${op.scopeKind}:${op.scopeId}`;
            const prevCursor = ctx.lastReadCursorByScope.get(scopeKey) ?? 0;
            if (op.lettoFinoA > prevCursor) {
              ctx.lastReadCursorByScope.set(scopeKey, op.lettoFinoA);
            }
            if (op.scopeKind === 'contatto') {
              dispatch(
                letturaConversazioneSincronizzata({
                  tacitusId: op.scopeId as TacitusId,
                  lettoFinoA: op.lettoFinoA,
                }),
              );
            } else if (op.scopeKind === 'gruppo') {
              dispatch(
                letturaGruppoSincronizzata({
                  groupId: op.scopeId as GroupId,
                  lettoFinoA: op.lettoFinoA,
                }),
              );
            }
          } else if (op.kind === 'relazione.imposta') {
            const latestBeforeApply = getState() as RootState;
            const isBlocked = Boolean(
              latestBeforeApply.relazioni.blocchi[op.contatto.tacitusId],
            );
            const currentRel =
              latestBeforeApply.relazioni.relazioni[op.contatto.tacitusId];
            dispatch(
              relazioneSincronizzataApplicata({
                contatto: op.contatto,
                relazione: op.relazione,
              }),
            );
            dispatch(
              messaggiConversazioneUniti({
                tacitusId: op.contatto.tacitusId,
                messaggi: [],
              }),
            );
            if (
              !isBlocked &&
              currentRel?.stato !== 'attiva' &&
              op.contatto.ricevutaRiconnessione
            ) {
              pendingReconnects.set(op.contatto.tacitusId, {
                tacitusId: op.contatto.tacitusId,
                nickname: op.contatto.ricevutaRiconnessione.nickname,
                publicKey: op.contatto.ricevutaRiconnessione.publicKey,
                signature: op.contatto.ricevutaRiconnessione.signature,
              });
            }
          } else if (op.kind === 'contatto.rimuovi') {
            pendingReconnects.delete(op.contattoId);
            if ((getState() as RootState).relazioni.contatti[op.contattoId]) {
              dispatch(contattoRimosso(op.contattoId));
            }
          } else if (op.kind === 'contatto.blocco') {
            if (op.bloccato) {
              pendingReconnects.delete(op.contattoId);
              dispatch(contattoBloccato(op.contattoId));
            } else {
              dispatch(contattoSbloccato(op.contattoId));
            }
          } else if (op.kind === 'gruppo.stato') {
            const latest = getState() as RootState;
            const existingGroup = latest.gruppi.perGruppo[op.groupId];
            const wasActive = existingGroup?.stato === 'attivo';
            const verified = ownId
              ? verifyRecoveredGroupPayload({
                  groupId: op.groupId,
                  nome: op.nome,
                  creatoreId: op.creatoreId,
                  ownId,
                  cert: op.certificatoMembro,
                  existingRevoche: existingGroup?.revoche ?? {},
                  incomingRevoche: op.revoche,
                })
              : undefined;
            const isArchived =
              op.stato === 'eliminato' || op.stato === 'rimosso';
            const effectiveStato: StatoGruppo =
              op.stato === 'attivo' && verified
                ? 'attivo'
                : isArchived
                  ? op.stato
                  : 'rimosso';
            dispatch(
              gruppoSincronizzatoUnito({
                groupId: op.groupId,
                nome: verified?.nome ?? op.nome,
                creatoreId: op.creatoreId,
                autorevole: Boolean(verified) || isArchived,
                stato: effectiveStato,
                epocaCorrente: op.epocaCorrente,
                certificatoMembro: op.certificatoMembro,
                membri: verified
                  ? sanitizeRecoveredMembers(
                      existingGroup?.membri ?? {},
                      op.membri,
                    )
                  : op.membri,
                invitatiInAttesa: op.invitatiInAttesa,
                revoche: verified ? verified.mergedRevoche : op.revoche,
                messaggi: [],
                silenziatoFinoA: op.silenziatoFinoA ?? null,
                ...(op.notificaMenzioniQuandoSilenziato !== undefined
                  ? {
                      notificaMenzioniQuandoSilenziato:
                        op.notificaMenzioniQuandoSilenziato,
                    }
                  : {}),
              }),
            );
            if (!wasActive && effectiveStato === 'attivo' && verified) {
              recoveredGroups.push(op.groupId);
            }
          } else if (op.kind === 'gruppo.rimosso') {
            const latest = getState() as RootState;
            if (latest.gruppi.perGruppo[op.groupId]) {
              if (op.motivo === 'eliminato') {
                dispatch(gruppoEliminatoLocalmente(op.groupId));
              } else {
                dispatch(
                  gruppoStatoCambiato({
                    groupId: op.groupId,
                    stato: 'rimosso',
                  }),
                );
              }
            }
          } else if (op.kind === 'identita.nickname') {
            ctx.applyRemoteNicknameUpdate(
              dispatch,
              getState,
              op.nickname,
              op.aggiornatoIl,
            );
          } else if (op.kind === 'chat.fissate') {
            dispatch(
              chatFissateSincronizzateApplicate({
                ordine: op.ordine,
                aggiornatoIl: op.aggiornatoIl,
              }),
            );
          }
        }
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      if (
        pendingReconnects.size > 0 &&
        (getState() as RootState).connessioneRelay === 'online'
      ) {
        try {
          ctx.ports
            .getRelay()
            .sincronizzaRiconnessioni(
              Array.from(pendingReconnects.values()).slice(
                0,
                MAX_RECONNECT_RECEIPTS,
              ),
            );
        } catch {
          // Best effort reconnect receipt sync.
        }
      }
      for (const groupId of recoveredGroups) {
        dispatch(gruppoRecuperatoDaSync(groupId));
      }
      return;
    }
  }
};

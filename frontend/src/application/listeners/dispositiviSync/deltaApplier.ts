import { messaggioAggiornato } from '../../store/modifiche';
import { fotoProfiloRicevuta } from '../../store/fotoProfiloSlice';
import { profiloVisibile } from '../../identity/fotoProfilo';
import { inviaFotoAlDispositivo } from './fotoProfiloSync';
import { receiveGifLibrary } from './gifSync';
import { receiveAlbumCopy } from './albumRecovery';
import { attachmentForDelta, receiveDeltaAttachment } from './attachmentSync';
import { attachmentSize } from '../../../infrastructure/messaging/attachmentManifest';
import { MAX_SYNC_BLOB_PLAINTEXT_BYTES } from '../../../infrastructure/media/syncBlobClient';
import { isAnyOf, type UnknownAction } from '@reduxjs/toolkit';
import {
  unisciPreferenzeAlbum,
  type AggiornamentiAlbum,
} from '../../../domain/album';
import {
  parseGroupId,
  type GroupId,
  type StatoGruppo,
} from '../../../domain/gruppi';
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
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import { announceLocalSyncedAsset } from '../../../infrastructure/media/assetSyncBridge';
import { solveContactRequestPowAsync } from '../../../infrastructure/protocol/powSolver';
import type { VoceRiconnessione } from '../../../infrastructure/relay/relayConnection';
import {
  consensoFotoCambiato,
  preferenzeAlbumCaricate,
  ricezioneFotoCambiata,
} from '../../store/albumSlice';
import {
  archivioChatImpostato,
  chatArchiviataAlternata,
  chatArchiviateSincronizzateApplicate,
  chatRimossaDaArchivio,
  rimuoviArchivioSuMessaggioImpostato,
} from '../../store/chatArchiviateSlice';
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
  messaggioGruppoNonInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioNonInviato,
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
import { suonoNotificheCambiato } from '../../store/notificheSlice';
import {
  contattiSincronizzatiUniti,
  contattoNicknameLocaleImpostato,
  contattoNicknameLocaleSincronizzato,
  relazioneSincronizzataApplicata,
} from '../../store/relazioniSlice';
import type { RootState } from '../../store/rootReducer';
import { sceltaTemaCambiata } from '../../store/temaSlice';
import type { DeviceSyncEnvelope } from './envelopeCodec';
import { fonteDisponibile, inviaOriginiMancanti } from './originiSalvate';
import {
  getAllSiblingDevices,
  sanitizeRecoveredMembers,
  sendChunkedItems,
  sendEncryptedEnvelope,
  sendEncryptedOrAccountEnvelope,
  isPeerDeviceRevoked,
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
  messaggioAggiornato,
  messaggioInviato,
  messaggioRicevuto,
  messaggioNonInviato,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioGruppoNonInviato,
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
  contattoNicknameLocaleImpostato,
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
  archivioChatImpostato,
  chatArchiviataAlternata,
  chatRimossaDaArchivio,
  rimuoviArchivioSuMessaggioImpostato,
  ricezioneFotoCambiata,
  consensoFotoCambiato,
);

const buildLocalSyncOperation = (
  ctx: DispositiviSyncContext,
  action: UnknownAction,
  state: RootState,
  originalState: RootState,
): OperazioneSync | undefined => {
  if (messaggioAggiornato.match(action)) {
    // Reactions have their own sync operations. A delayed edit must never
    // resurrect a reaction removed on a sibling.
    const op = { ...action.payload.op };
    if (op.messaggio.reazioni) {
      op.messaggio = { ...op.messaggio };
      delete op.messaggio.reazioni;
    }
    return op;
  }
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
      prevContatto.nicknameLocale === contatto.nicknameLocale &&
      prevContatto.aggiuntoIl === contatto.aggiuntoIl &&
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
  if (contattoNicknameLocaleImpostato.match(action)) {
    const tacitusId = action.payload.tacitusId;
    const contatto = state.relazioni.contatti[tacitusId];
    const prevContatto = originalState.relazioni.contatti[tacitusId];
    if (!contatto) return undefined;
    if (prevContatto?.nicknameLocale === contatto.nicknameLocale) {
      return undefined;
    }
    return {
      kind: 'contatto.nickname_locale',
      contattoId: tacitusId,
      nicknameLocale: contatto.nicknameLocale ?? null,
      aggiornatoIl: ctx.ports.clock(),
    };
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
  if (
    archivioChatImpostato.match(action) ||
    chatArchiviataAlternata.match(action) ||
    chatRimossaDaArchivio.match(action) ||
    rimuoviArchivioSuMessaggioImpostato.match(action)
  ) {
    const nextArchived = state.chatArchiviate;
    const prevArchived = originalState.chatArchiviate;
    if (
      !nextArchived ||
      nextArchived.aggiornatoIl === undefined ||
      nextArchived.aggiornatoIl === prevArchived?.aggiornatoIl
    ) {
      return undefined;
    }
    return {
      kind: 'chat.archiviate',
      chiavi: [...nextArchived.chiavi],
      rimuoviAllArrivoMessaggio: nextArchived.rimuoviAllArrivoMessaggio,
      aggiornatoIl: nextArchived.aggiornatoIl,
    };
  }
  if (
    ricezioneFotoCambiata.match(action) ||
    consensoFotoCambiato.match(action)
  ) {
    const nextAlbum = state.album?.preferenze;
    const prevAlbum = originalState.album?.preferenze;
    if (!nextAlbum) return undefined;
    if (
      ricezioneFotoCambiata.match(action) &&
      prevAlbum?.abilitate === nextAlbum.abilitate
    ) {
      return undefined;
    }
    if (
      consensoFotoCambiato.match(action) &&
      prevAlbum?.contatti[action.payload.tacitusId] ===
        nextAlbum.contatti[action.payload.tacitusId]
    ) {
      return undefined;
    }
    const key = consensoFotoCambiato.match(action)
      ? action.payload.tacitusId
      : 'abilitate';
    const aggiornatoIl = Math.max(
      ctx.ports.clock(),
      ctx.getLastPreferencesUpdatedAt() + 1,
      (nextAlbum.aggiornamenti?.[key] ?? 0) + 1,
    );
    ctx.setLastPreferencesUpdatedAt(aggiornatoIl);
    return {
      kind: 'preferenze.aggiorna',
      ...(consensoFotoCambiato.match(action)
        ? {
            consensoFotoContatti: {
              [action.payload.tacitusId]: action.payload.consenso,
            },
          }
        : { albumAbilitate: nextAlbum.abilitate }),
      aggiornatoIl,
    };
  }
  if (messaggioNonInviato.match(action)) {
    return {
      kind: 'tombstone',
      scopeKind: 'contatto',
      entityId: `${action.payload.tacitusId}:${action.payload.messageId}`,
    };
  }
  if (messaggioGruppoNonInviato.match(action)) {
    return {
      kind: 'tombstone',
      scopeKind: 'gruppo',
      entityId: `${action.payload.groupId}:${action.payload.messageId}`,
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
    ...(gruppo.creatoIl !== undefined ? { creatoIl: gruppo.creatoIl } : {}),
  };
};

const announceMessageMediaIfPresent = (
  state: RootState,
  op: OperazioneSync,
): void => {
  if (state.dispositivi.dispositivi.length <= 1) return;
  let scopeId: string | undefined;
  let messaggio:
    | {
        album?: { id: string };
        file?: { id: string };
        vocale?: { blobId: string };
      }
    | undefined;
  if (op.kind === 'messaggio.contatto') {
    scopeId = op.contattoId;
    messaggio = op.messaggio;
  } else if (op.kind === 'messaggio.gruppo') {
    scopeId = op.groupId;
    messaggio = op.messaggio;
  } else if (
    op.kind === 'messaggio.salvato' &&
    state.identitaLocale.stato === 'pronta'
  ) {
    scopeId = state.identitaLocale.identita.tacitusId;
    messaggio = op.messaggio;
  }
  if (!scopeId || !messaggio) return;
  if (messaggio.album) {
    void announceLocalSyncedAsset('album', scopeId, messaggio.album.id);
  }
  if (messaggio.file) {
    void announceLocalSyncedAsset('file', scopeId, messaggio.file.id);
  }
  if (messaggio.vocale) {
    void announceLocalSyncedAsset('voice', scopeId, messaggio.vocale.blobId);
  }
};

export const handleLocalSyncableEvent = async (
  ctx: DispositiviSyncContext,
  action: UnknownAction,
  dispatch: (action: UnknownAction) => unknown,
  getOriginalState: () => unknown,
  getState: () => unknown,
): Promise<void> => {
  ctx.setStoreAccessors(getState, dispatch);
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
  const localDeviceId = nextState.dispositivi.deviceIdLocale;
  const localSeq = nextState.dispositivi.vettoreSync[localDeviceId];
  const latest =
    localSeq !== undefined
      ? nextState.dispositivi.logSync.find(
          entry =>
            entry.originDeviceId === localDeviceId && entry.seq === localSeq,
        )
      : undefined;
  if (!latest) return;
  const attachment = attachmentForDelta(ctx.ports.attachmentInbox, op);
  for (const peer of getAllSiblingDevices(nextState)) {
    await ctx.enqueuePeerTask(peer.deviceId, async () => {
      await sendEncryptedOrAccountEnvelope(
        ctx,
        getState() as RootState,
        peer.deviceId,
        {
          kind: 'sync.delta',
          entries: [latest],
          ...(attachment && { attachment }),
        },
      );
    });
  }
  // Keep the legacy blob for older clients. Large copies already have their
  // original blocks and can still be requested explicitly by legacy peers.
  if (
    !attachment ||
    attachmentSize(attachment) <= MAX_SYNC_BLOB_PLAINTEXT_BYTES
  )
    announceMessageMediaIfPresent(nextState, op);
};

const applyRemotePreferences = (
  ctx: DispositiviSyncContext,
  dispatch: (action: UnknownAction) => unknown,
  state: RootState,
  prefs: {
    albumAbilitate?: boolean;
    consensoFotoContatti?: Record<TacitusId, 'ask' | 'allow' | 'block'>;
    aggiornamentiAlbum?: AggiornamentiAlbum;
    tema?: 'system' | 'light' | 'dark' | 'retro' | 'evangelion';
    suonoNotifiche?: boolean;
    rimuoviArchivioSuMessaggio?: boolean;
    aggiornatoIl?: number;
  },
): void => {
  if (
    state.album &&
    (prefs.albumAbilitate !== undefined ||
      prefs.consensoFotoContatti !== undefined)
  ) {
    const merged = unisciPreferenzeAlbum(state.album.preferenze, prefs);
    if (merged !== state.album.preferenze)
      dispatch(preferenzeAlbumCaricate(merged));
  }
  if (
    prefs.aggiornatoIl !== undefined &&
    prefs.aggiornatoIl <= ctx.getLastPreferencesUpdatedAt()
  ) {
    return;
  }
  if (prefs.aggiornatoIl !== undefined) {
    ctx.setLastPreferencesUpdatedAt(prefs.aggiornatoIl);
  }
  if (prefs.tema !== undefined && state.tema) {
    const prefersDark =
      typeof matchMedia === 'function'
        ? matchMedia('(prefers-color-scheme: dark)').matches
        : false;
    const effettivo =
      prefs.tema === 'system' ? (prefersDark ? 'dark' : 'light') : prefs.tema;
    dispatch(sceltaTemaCambiata({ scelta: prefs.tema, effettivo }));
  }
  if (prefs.suonoNotifiche !== undefined && state.notifiche) {
    dispatch(suonoNotificheCambiato(prefs.suonoNotifiche));
  }
  if (
    prefs.rimuoviArchivioSuMessaggio !== undefined &&
    state.chatArchiviate &&
    prefs.aggiornatoIl !== undefined
  ) {
    dispatch(
      rimuoviArchivioSuMessaggioImpostato({
        valore: prefs.rimuoviArchivioSuMessaggio,
        aggiornatoIl: prefs.aggiornatoIl,
      }),
    );
  }
};

const applyRemoteTombstone = (
  dispatch: (action: UnknownAction) => unknown,
  state: RootState,
  scopeKind: 'contatto' | 'gruppo' | 'salvati',
  entityId: string,
): void => {
  const colonIdx = entityId.indexOf(':');
  if (scopeKind === 'contatto') {
    if (colonIdx > 0) {
      try {
        const tacitusId = parseTacitusId(entityId.slice(0, colonIdx));
        const messageId = entityId.slice(colonIdx + 1);
        if (
          messageId &&
          state.conversazioni.perContatto[tacitusId]?.messaggi.some(
            m => m.id === messageId,
          )
        ) {
          dispatch(messaggioNonInviato({ tacitusId, messageId, testo: '' }));
          return;
        }
      } catch {
        // Fall through to plain messageId lookup.
      }
    }
    for (const conv of Object.values(state.conversazioni.perContatto)) {
      if (conv.messaggi.some(m => m.id === entityId)) {
        dispatch(
          messaggioNonInviato({
            tacitusId: conv.tacitusId,
            messageId: entityId,
            testo: '',
          }),
        );
        return;
      }
    }
    return;
  }
  if (scopeKind === 'gruppo') {
    if (colonIdx > 0) {
      try {
        const groupId = parseGroupId(entityId.slice(0, colonIdx));
        const messageId = entityId.slice(colonIdx + 1);
        if (
          messageId &&
          state.gruppi.perGruppo[groupId]?.messaggi.some(
            m => m.id === messageId,
          )
        ) {
          dispatch(
            messaggioGruppoNonInviato({ groupId, messageId, testo: '' }),
          );
          return;
        }
      } catch {
        // Fall through to plain messageId lookup.
      }
    }
    for (const gruppo of Object.values(state.gruppi.perGruppo)) {
      if (gruppo.messaggi.some(m => m.id === entityId)) {
        dispatch(
          messaggioGruppoNonInviato({
            groupId: gruppo.groupId,
            messageId: entityId,
            testo: '',
          }),
        );
        return;
      }
    }
  }
};

export const handleDecryptedEnvelope = async (
  ctx: DispositiviSyncContext,
  fromDeviceId: string,
  envelope: DeviceSyncEnvelope,
  dispatch: (action: UnknownAction) => unknown,
  getState: () => unknown,
): Promise<void> => {
  ctx.setStoreAccessors(getState, dispatch);
  const state = getState() as RootState;
  const ownId =
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined;

  switch (envelope.kind) {
    case 'sync.album_copy':
      await receiveAlbumCopy(ctx, state, envelope);
      return;
    case 'sync.asset_blob':
    case 'sync.asset_request':
    case 'sync.asset_check':
    case 'sync.asset_status':
    case 'sync.asset_meta':
    case 'sync.asset_chunk':
    case 'sync.asset_ack': {
      await ctx.media?.handleAssetEnvelope(
        fromDeviceId,
        envelope,
        dispatch,
        getState,
      );
      return;
    }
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
      if (envelope.savedOrigins) {
        await inviaOriginiMancanti(
          ctx,
          getState() as RootState,
          fromDeviceId,
          envelope.savedOrigins,
        );
      }
      return;
    }
    case 'sync.snapshot_request': {
      await sendFullSnapshotToPeer(ctx, getState, fromDeviceId);
      return;
    }
    case 'sync.gif_library': {
      await receiveGifLibrary(ctx, fromDeviceId, envelope);
      return;
    }
    case 'sync.profile_request': {
      const mancanti: Array<{ ownerId: TacitusId }> = [];
      for (const { ownerId, id } of envelope.known) {
        if (
          id &&
          profiloVisibile(state, ownerId) &&
          id !== state.fotoProfilo.archivio.perIdentita[ownerId]?.id
        )
          mancanti.push({ ownerId });
        await inviaFotoAlDispositivo(ctx, fromDeviceId, ownerId, id);
      }
      // An explicit sync can be initiated by just one sibling. A reciprocal
      // request carries no version, so it cannot produce another request.
      if (mancanti.length > 0)
        await sendEncryptedEnvelope(ctx, fromDeviceId, {
          kind: 'sync.profile_request',
          known: mancanti,
        });
      return;
    }
    case 'sync.snapshot_profile': {
      const { ownerId, foto } = envelope;
      if (
        profiloVisibile(state, ownerId) &&
        fromDeviceId !== state.dispositivi.deviceIdLocale &&
        !isPeerDeviceRevoked(state, fromDeviceId)
      )
        dispatch(
          fotoProfiloRicevuta({ ownerId, foto, daDispositivo: fromDeviceId }),
        );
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
    case 'sync.snapshot_archived': {
      ctx.setApplyingRemoteSync(true);
      try {
        dispatch(
          chatArchiviateSincronizzateApplicate({
            chiavi: envelope.chiavi,
            rimuoviAllArrivoMessaggio: envelope.rimuoviAllArrivoMessaggio,
            aggiornatoIl: envelope.aggiornatoIl,
          }),
        );
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      return;
    }
    case 'sync.snapshot_preferences': {
      ctx.setApplyingRemoteSync(true);
      try {
        applyRemotePreferences(ctx, dispatch, getState() as RootState, {
          albumAbilitate: envelope.albumAbilitate,
          consensoFotoContatti: envelope.consensoFotoContatti,
          aggiornamentiAlbum: envelope.aggiornamentiAlbum,
          tema: envelope.tema,
          suonoNotifiche: envelope.suonoNotifiche,
          aggiornatoIl: envelope.aggiornatoIl,
        });
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      return;
    }
    case 'sync.snapshot_read': {
      ctx.setApplyingRemoteSync(true);
      try {
        for (const cursor of envelope.cursori) {
          const scopeKey = `${cursor.scopeKind}:${cursor.scopeId}`;
          const prevCursor = ctx.lastReadCursorByScope.get(scopeKey) ?? 0;
          if (cursor.lettoFinoA > prevCursor) {
            ctx.lastReadCursorByScope.set(scopeKey, cursor.lettoFinoA);
          }
          if (cursor.scopeKind === 'contatto') {
            dispatch(
              letturaConversazioneSincronizzata({
                tacitusId: cursor.scopeId as TacitusId,
                lettoFinoA: cursor.lettoFinoA,
              }),
            );
          } else {
            dispatch(
              letturaGruppoSincronizzata({
                groupId: cursor.scopeId as GroupId,
                lettoFinoA: cursor.lettoFinoA,
              }),
            );
          }
        }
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
        const simpleContacts: Array<
          ContattoMigrazione & { nicknameLocale?: string; aggiuntoIl?: number }
        > = [];
        for (const entry of envelope.contatti) {
          const entryNicknameLocale =
            'nicknameLocale' in entry ? entry.nicknameLocale : undefined;
          const entryAddedAt =
            'aggiuntoIl' in entry ? entry.aggiuntoIl : undefined;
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
                  ...(entryNicknameLocale
                    ? { nicknameLocale: entryNicknameLocale }
                    : {}),
                  ...(entryAddedAt !== undefined
                    ? { aggiuntoIl: entryAddedAt }
                    : {}),
                  ricevutaRiconnessione: entry.ricevutaRiconnessione,
                },
                relazione: {
                  tacitusId: entry.tacitusId,
                  stato: 'da-riattivare',
                  ...(entry.offlineCapable ? { offlineCapable: true } : {}),
                },
                ...(entryNicknameLocale !== undefined
                  ? { nicknameLocale: entryNicknameLocale }
                  : {}),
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
              ...(entryNicknameLocale
                ? { nicknameLocale: entryNicknameLocale }
                : {}),
              ...(entryAddedAt !== undefined
                ? { aggiuntoIl: entryAddedAt }
                : {}),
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
      ctx.media?.scheduleMissingMediaCheck(
        envelope.tacitusId,
        envelope.messaggi,
        envelope.kind === 'sync.snapshot_conv',
      );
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
            ...(envelope.creatoIl !== undefined
              ? { creatoIl: envelope.creatoIl }
              : {}),
          }),
        );
      } finally {
        ctx.setApplyingRemoteSync(false);
      }
      if (!wasActive && verified) {
        dispatch(gruppoRecuperatoDaSync(envelope.groupId));
      }
      ctx.media?.scheduleMissingMediaCheck(
        envelope.groupId,
        envelope.messaggi,
        true,
      );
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
      ctx.media?.scheduleMissingMediaCheck(
        envelope.groupId,
        envelope.messaggi,
        false,
      );
      return;
    }
    case 'sync.snapshot_saved':
    case 'sync.migration_saved': {
      if (envelope.kind === 'sync.snapshot_saved' && envelope.origini) {
        const origini = envelope.origini.filter(item =>
          fonteDisponibile(state, item.origine),
        );
        if (origini.length) dispatch(messaggiSalvatiUniti({ origini }));
        return;
      }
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
      if (ownId) {
        ctx.media?.scheduleMissingMediaCheck(
          ownId,
          envelope.messaggi,
          envelope.kind === 'sync.snapshot_saved',
        );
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
      const nowMs = ctx.ports.clock();
      const merged = applicaDeltaIdempotente(
        state.dispositivi.logSync,
        state.dispositivi.vettoreSync,
        envelope.entries,
        state.dispositivi.minSeqPerOrigine,
        nowMs,
      );
      const { nuoviEventi } = merged;
      if (nuoviEventi.length === 0)
        return receiveDeltaAttachment(
          ctx.ports.attachmentInbox,
          ownId,
          envelope,
        );

      dispatch(
        deltaSyncRemotoApplicato({
          delta: nuoviEventi,
          nowMs,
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
            const latest = getState() as RootState;
            const existingConv =
              latest.conversazioni.perContatto[op.contattoId];
            const alreadyExists =
              existingConv?.messaggi.some(m => m.id === op.messaggio.id) ??
              false;
            const readCursor =
              ctx.lastReadCursorByScope.get(`contatto:${op.contattoId}`) ?? 0;
            const shouldCountUnread =
              op.messaggio.direzione === 'ricevuto' &&
              !alreadyExists &&
              op.messaggio.creatoIl > readCursor;
            if (shouldCountUnread) {
              const lastExistingTs =
                existingConv?.messaggi.at(-1)?.creatoIl ?? 0;
              dispatch(
                messaggioRicevuto({
                  tacitusId: op.contattoId,
                  messaggio: op.messaggio,
                }),
              );
              if (
                existingConv &&
                existingConv.messaggi.length > 0 &&
                op.messaggio.creatoIl <= lastExistingTs
              ) {
                dispatch(
                  messaggiConversazioneUniti({
                    tacitusId: op.contattoId,
                    messaggi: [op.messaggio],
                  }),
                );
              }
              if (readCursor > 0) {
                dispatch(
                  letturaConversazioneSincronizzata({
                    tacitusId: op.contattoId,
                    lettoFinoA: readCursor,
                  }),
                );
              }
            } else {
              dispatch(
                messaggiConversazioneUniti({
                  tacitusId: op.contattoId,
                  messaggi: [op.messaggio],
                }),
              );
            }
            if (op.messaggio.vocale) {
              ctx.media?.scheduleMissingMediaCheck(
                op.contattoId,
                [op.messaggio],
                false,
              );
            }
          } else if (op.kind === 'messaggio.gruppo') {
            const latest = getState() as RootState;
            const existingGroup = latest.gruppi.perGruppo[op.groupId];
            if (existingGroup) {
              const readCursor =
                ctx.lastReadCursorByScope.get(`gruppo:${op.groupId}`) ?? 0;
              dispatch(
                gruppoSincronizzatoUnito({
                  groupId: op.groupId,
                  nome: existingGroup.nome,
                  creatoreId: existingGroup.creatoreId,
                  autorevole: false,
                  messaggi: [op.messaggio],
                  incrementaNonLetti: op.messaggio.creatoIl > readCursor,
                }),
              );
            }
            if (op.messaggio.vocale) {
              ctx.media?.scheduleMissingMediaCheck(
                op.groupId,
                [op.messaggio],
                false,
              );
            }
          } else if (op.kind === 'messaggio.salvato') {
            dispatch(messaggiSalvatiUniti([op.messaggio]));
            if (ownId && op.messaggio.vocale) {
              ctx.media?.scheduleMissingMediaCheck(
                ownId,
                [op.messaggio],
                false,
              );
            }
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
                ...(op.creatoIl !== undefined ? { creatoIl: op.creatoIl } : {}),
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
          } else if (op.kind === 'chat.archiviate') {
            dispatch(
              chatArchiviateSincronizzateApplicate({
                chiavi: op.chiavi,
                ...(op.rimuoviAllArrivoMessaggio !== undefined
                  ? { rimuoviAllArrivoMessaggio: op.rimuoviAllArrivoMessaggio }
                  : {}),
                aggiornatoIl: op.aggiornatoIl,
              }),
            );
          } else if (op.kind === 'contatto.nickname_locale') {
            dispatch(
              contattoNicknameLocaleSincronizzato({
                tacitusId: op.contattoId,
                nicknameLocale: op.nicknameLocale,
              }),
            );
          } else if (op.kind === 'preferenze.aggiorna') {
            applyRemotePreferences(ctx, dispatch, getState() as RootState, {
              albumAbilitate: op.albumAbilitate,
              consensoFotoContatti: op.consensoFotoContatti,
              tema: op.tema,
              suonoNotifiche: op.suonoNotifiche,
              rimuoviArchivioSuMessaggio: op.rimuoviArchivioSuMessaggio,
              aggiornatoIl: op.aggiornatoIl,
            });
          } else if (op.kind === 'tombstone') {
            applyRemoteTombstone(
              dispatch,
              getState() as RootState,
              op.scopeKind,
              op.entityId,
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
      await receiveDeltaAttachment(ctx.ports.attachmentInbox, ownId, envelope);
      if (
        nuoviEventi.some(
          ({ op }) =>
            (op.kind === 'messaggio.contatto' ||
              op.kind === 'messaggio.gruppo' ||
              op.kind === 'messaggio.salvato') &&
            (op.messaggio.album || op.messaggio.file),
        )
      )
        ctx.media?.retryMissingAlbums();
      return;
    }
  }
};

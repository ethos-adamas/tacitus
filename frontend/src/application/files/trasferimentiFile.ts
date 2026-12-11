import { isAnyOf } from '@reduxjs/toolkit';
import type { GroupId } from '../../domain/gruppi';
import {
  MAX_FILE_BYTES,
  MAX_GROUP_FILE_BYTES,
  type AllegatoFile,
} from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  fromBase64Url,
  toBase64Url,
} from '../../infrastructure/encoding/base64Url';
import {
  FILE_CHUNK_BYTES,
  parseDirectFileFrame,
  prepareLocalFile,
  type DirectFileFrame,
} from '../../infrastructure/files/fileTransfer';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  serializeContenutoMessaggio,
  type ContenutoMessaggio,
} from '../../infrastructure/messaging/contenutiMessaggio';
import {
  deleteContactAlbums,
  saveFile,
} from '../../infrastructure/persistence/localPersistence';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { generaMessaggioId } from '../../infrastructure/secure-session/sessioniSicure';
import { LEGACY_DEVICE_ID } from '../../infrastructure/secure-session/sessioniSicure';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';
import {
  consensoFotoCambiato,
  offertaFileChiusa,
  offertaFileRicevuta,
  progressoAlbumCambiato,
  ricezioneFotoCambiata,
} from '../store/albumSlice';
import {
  contattoBloccato,
  contattoRimosso,
  erroreMessaggioGruppoRelayRicevuto,
  gruppoSciolto,
  membroGruppoRimosso,
  messaggioGruppoConfermatoRelay,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioRicevuto,
  notificaGruppoRichiesta,
  notificaMessaggioRichiesta,
  presenzaContattoCambiata,
  relazioneDisattivata,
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
import type { AppStore } from '../store/store';

export type GroupFileFrame = Extract<
  ContenutoMessaggio,
  { type: `group.file.${string}` }
>;

type IncomingDirectFile = {
  peer: TacitusId;
  meta: AllegatoFile;
  accepted: boolean;
  buffer: Uint8Array;
  offset: number;
  timer?: ReturnType<typeof setTimeout>;
};

type OutgoingDirectFile = {
  peer: TacitusId;
  id: string;
  next?: (frame: DirectFileFrame) => void;
  reject?: (reason: Error) => void;
};

type IncomingGroupFile = {
  key: string;
  groupId: GroupId;
  fromId: TacitusId;
  nickname: string;
  meta: AllegatoFile;
  buffer: Uint8Array;
  offset: number;
  timer?: ReturnType<typeof setTimeout>;
};

type OutgoingGroupFile = {
  groupId: GroupId;
  id: string;
  abort?: (reason: Error) => void;
};

type PendingRelayAck = {
  confirm: () => void;
  reject: (codice: string) => void;
};

const MAX_INCOMING_GROUP_FILES = 8;
const DIRECT_TIMEOUT_MS = 30_000;
const OFFER_TIMEOUT_MS = 120_000;
const GROUP_TIMEOUT_MS = 60_000;

let store: Pick<AppStore, 'dispatch' | 'getState'> | undefined;
const incomingDirect = new Map<TacitusId, IncomingDirectFile>();
let outgoingDirect: OutgoingDirectFile | undefined;
const incomingGroup = new Map<string, IncomingGroupFile>();
let outgoingGroup: OutgoingGroupFile | undefined;
const pendingGroupAcks = new Map<string, PendingRelayAck>();

const groupKey = (groupId: GroupId, fromId: TacitusId, id: string): string =>
  `${groupId}:${fromId}:${id}`;

const sendDirectFrame = (peer: TacitusId, frame: DirectFileFrame): void => {
  const payload = JSON.stringify(frame);
  const nowMs = Date.now();
  const readyDevices = sessioniSicureAttive.dispositiviPronti?.(peer) ?? [];
  if (
    readyDevices.length === 0 ||
    (readyDevices.length === 1 && readyDevices[0] === LEGACY_DEVICE_ID)
  ) {
    const body = sessioniSicureAttive.cifraContenuto(peer, payload, nowMs);
    leggiRelay().inviaMessaggio(peer, body);
  } else {
    const state = store?.getState();
    const onlineDevices =
      state?.relazioni?.dispositiviOnlinePerContatto?.[peer] ?? [];
    const onlineReady =
      state?.presenzeContatti?.[peer] === 'online' &&
      onlineDevices.length > 0 &&
      !(onlineDevices.length === 1 && onlineDevices[0] === LEGACY_DEVICE_ID)
        ? readyDevices.filter(dev => onlineDevices.includes(dev))
        : [];
    const targets = onlineReady.length > 0 ? onlineReady : readyDevices;
    for (const deviceId of targets) {
      const body =
        deviceId === LEGACY_DEVICE_ID
          ? sessioniSicureAttive.cifraContenuto(peer, payload, nowMs)
          : sessioniSicureAttive.cifraContenuto(
              peer,
              payload,
              nowMs,
              undefined,
              deviceId,
            );
      if (deviceId === LEGACY_DEVICE_ID) {
        leggiRelay().inviaMessaggio(peer, body);
      } else {
        leggiRelay().inviaMessaggio(peer, body, deviceId);
      }
    }
  }
};

const reportError = (reason: unknown): void => {
  store?.dispatch(
    erroreMostrato(
      reason instanceof DOMException && reason.name === 'QuotaExceededError'
        ? 'Spazio locale esaurito. File non salvato.'
        : reason instanceof Error
          ? reason.message
          : 'Trasferimento file non riuscito.',
    ),
  );
};

const setProgress = (scopeId: TacitusId | GroupId, testo?: string): void => {
  store?.dispatch(progressoAlbumCambiato({ tacitusId: scopeId, testo }));
};

const allowedDirectPeer = (peer: TacitusId): boolean => {
  if (!store) return false;
  const state = store.getState();
  return (
    !!state.relazioni.contatti[peer] &&
    state.album.preferenze.abilitate &&
    state.album.preferenze.contatti[peer] !== 'block'
  );
};

const removeIncomingDirect = (transfer: IncomingDirectFile): void => {
  clearTimeout(transfer.timer);
  if (incomingDirect.get(transfer.peer) !== transfer) return;
  incomingDirect.delete(transfer.peer);
  store?.dispatch(offertaFileChiusa(transfer.peer));
  setProgress(transfer.peer);
};

const touchIncomingDirect = (
  transfer: IncomingDirectFile,
  timeout = DIRECT_TIMEOUT_MS,
): void => {
  clearTimeout(transfer.timer);
  transfer.timer = setTimeout(() => {
    removeIncomingDirect(transfer);
    try {
      sendDirectFrame(transfer.peer, {
        type: 'file.cancel',
        id: transfer.meta.id,
      });
    } catch {
      /* disconnected */
    }
    store?.dispatch(statoCrittograficoAggiornato());
    reportError(new Error('Trasferimento file scaduto. Puoi riprovare.'));
  }, timeout);
};

const waitForDirectReply = (
  transfer: OutgoingDirectFile,
  frame: DirectFileFrame,
  match: (reply: DirectFileFrame) => boolean,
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
      () => finish(new Error('Trasferimento file scaduto. Puoi riprovare.')),
      timeout,
    );
    transfer.reject = finish;
    transfer.next = reply => {
      if (
        reply.type === 'file.cancel' ||
        (reply.type === 'file.answer' && !reply.accepted)
      ) {
        finish(new Error('File rifiutato dal contatto.'));
      } else if (match(reply)) {
        finish();
      }
    };
    try {
      sendDirectFrame(transfer.peer, frame);
    } catch (reason) {
      finish(
        reason instanceof Error
          ? reason
          : new Error('Invio file non riuscito.'),
      );
    }
  });

export const rispondiFileContatto = (
  peer: TacitusId,
  accepted: boolean,
): void => {
  const transfer = incomingDirect.get(peer);
  if (!transfer) return;
  let shouldAccept = accepted;
  if (shouldAccept && !allowedDirectPeer(peer)) shouldAccept = false;
  if (
    shouldAccept &&
    [...incomingDirect.values()].some(
      item => item !== transfer && item.accepted,
    )
  ) {
    shouldAccept = false;
  }
  if (shouldAccept) {
    transfer.accepted = true;
    store?.dispatch(
      consensoFotoCambiato({ tacitusId: peer, consenso: 'allow' }),
    );
    store?.dispatch(offertaFileChiusa(peer));
    setProgress(peer, `Ricezione ${transfer.meta.name}…`);
    touchIncomingDirect(transfer);
  } else {
    removeIncomingDirect(transfer);
  }
  try {
    sendDirectFrame(peer, {
      type: 'file.answer',
      id: transfer.meta.id,
      accepted: shouldAccept,
    });
    if (!shouldAccept) {
      store?.dispatch(statoCrittograficoAggiornato());
    }
  } catch (reason) {
    removeIncomingDirect(transfer);
    store?.dispatch(statoCrittograficoAggiornato());
    reportError(reason);
  }
};

export const rifiutaFileContatto = (peer: TacitusId): void => {
  rispondiFileContatto(peer, false);
  store?.dispatch(consensoFotoCambiato({ tacitusId: peer, consenso: 'block' }));
};

export const inviaFileContatto = async (
  peer: TacitusId,
  rawFile: File,
): Promise<boolean> => {
  if (!store) throw new Error('Servizio file non inizializzato.');
  if (outgoingDirect) {
    throw new Error('Attendi la fine del file in uscita.');
  }
  if (!sessioniSicureAttive.pronta(peer)) {
    throw new Error('Connessione protetta non pronta.');
  }
  const prepared = await prepareLocalFile(rawFile, MAX_FILE_BYTES);
  const id = crypto.randomUUID();
  const meta: AllegatoFile = {
    id,
    name: prepared.name,
    mimeType: prepared.mimeType,
    size: prepared.size,
  };
  const transfer: OutgoingDirectFile = { peer, id };
  outgoingDirect = transfer;
  const identity = leggiIdentitaLocale();
  const creatoIl = Date.now();
  let completed = false;
  let sentAnyFrame = false;
  try {
    setProgress(peer, `Preparazione ${meta.name}…`);
    await saveFile(identity, peer, meta, prepared.bytes);
    if (outgoingDirect !== transfer) {
      throw new Error('Trasferimento file interrotto.');
    }
    setProgress(peer, 'In attesa del consenso…');
    sentAnyFrame = true;
    await waitForDirectReply(
      transfer,
      {
        type: 'file.offer',
        id: meta.id,
        name: meta.name,
        mimeType: meta.mimeType,
        size: meta.size,
      },
      reply => reply.type === 'file.answer' && reply.accepted,
      OFFER_TIMEOUT_MS,
    );
    for (
      let offset = 0;
      offset < prepared.bytes.length;
      offset += FILE_CHUNK_BYTES
    ) {
      await new Promise(resolve => setTimeout(resolve, 25));
      if (outgoingDirect !== transfer) {
        throw new Error('Trasferimento file interrotto.');
      }
      const chunk = prepared.bytes.subarray(offset, offset + FILE_CHUNK_BYTES);
      const percent = Math.round(
        (100 * (offset + chunk.length)) / prepared.bytes.length,
      );
      setProgress(peer, `Invio ${meta.name} · ${percent}%`);
      await waitForDirectReply(
        transfer,
        {
          type: 'file.chunk',
          id: meta.id,
          offset,
          data: toBase64Url(chunk),
        },
        reply =>
          reply.type === 'file.ack' && reply.offset === offset + chunk.length,
        DIRECT_TIMEOUT_MS,
      );
    }
    if (
      outgoingDirect !== transfer ||
      !store.getState().relazioni.contatti[peer]
    ) {
      throw new Error('Trasferimento file interrotto.');
    }
    store.dispatch(
      messaggioInviato({
        tacitusId: peer,
        messaggio: {
          id: meta.id,
          direzione: 'inviato',
          testo: '',
          creatoIl,
          file: meta,
        },
      }),
    );
    completed = true;
    return true;
  } catch (reason) {
    if (outgoingDirect === transfer) {
      try {
        sendDirectFrame(peer, { type: 'file.cancel', id: meta.id });
      } catch {
        /* disconnected */
      }
    }
    reportError(reason);
    return false;
  } finally {
    if (sentAnyFrame) {
      store.dispatch(statoCrittograficoAggiornato());
    }
    if (!completed) {
      void deleteContactAlbums(peer, meta.id).catch(() => undefined);
    }
    if (outgoingDirect === transfer) {
      outgoingDirect = undefined;
      setProgress(peer);
    }
  }
};

export const riceviFrameFileContatto = async (
  peer: TacitusId,
  content: string,
): Promise<boolean> => {
  let frame: DirectFileFrame | undefined;
  try {
    frame = parseDirectFileFrame(content);
  } catch (reason) {
    reportError(reason);
    return true;
  }
  if (!frame) return false;

  if (
    frame.type === 'file.answer' ||
    frame.type === 'file.ack' ||
    (frame.type === 'file.cancel' &&
      outgoingDirect?.peer === peer &&
      outgoingDirect.id === frame.id)
  ) {
    if (outgoingDirect?.peer === peer && outgoingDirect.id === frame.id) {
      outgoingDirect.next?.(frame);
    }
    return true;
  }

  if (frame.type === 'file.cancel') {
    const transfer = incomingDirect.get(peer);
    if (transfer?.meta.id === frame.id) {
      removeIncomingDirect(transfer);
      store?.dispatch(statoCrittograficoAggiornato());
    }
    return true;
  }

  if (frame.type === 'file.offer') {
    const busy =
      incomingDirect.has(peer) ||
      !allowedDirectPeer(peer) ||
      [...incomingDirect.values()].some(item => item.accepted);
    if (busy) {
      try {
        sendDirectFrame(peer, {
          type: 'file.answer',
          id: frame.id,
          accepted: false,
        });
      } catch {
        /* disconnected */
      }
      store?.dispatch(statoCrittograficoAggiornato());
      return true;
    }
    const transfer: IncomingDirectFile = {
      peer,
      meta: {
        id: frame.id,
        name: frame.name,
        mimeType: frame.mimeType,
        size: frame.size,
      },
      accepted: false,
      buffer: new Uint8Array(frame.size),
      offset: 0,
    };
    incomingDirect.set(peer, transfer);
    const consent = store?.getState().album.preferenze.contatti[peer] ?? 'ask';
    if (consent === 'allow') {
      rispondiFileContatto(peer, true);
    } else {
      store?.dispatch(
        offertaFileRicevuta({
          tacitusId: peer,
          id: frame.id,
          name: frame.name,
          size: frame.size,
        }),
      );
      store?.dispatch(notificaMessaggioRichiesta(peer));
      touchIncomingDirect(transfer, OFFER_TIMEOUT_MS);
    }
    return true;
  }

  const transfer = incomingDirect.get(peer);
  if (
    !transfer ||
    !transfer.accepted ||
    transfer.meta.id !== frame.id ||
    frame.offset !== transfer.offset
  ) {
    return true;
  }
  const chunk = fromBase64Url(frame.data);
  if (transfer.offset + chunk.length > transfer.meta.size) {
    removeIncomingDirect(transfer);
    try {
      sendDirectFrame(peer, { type: 'file.cancel', id: frame.id });
    } catch {
      /* disconnected */
    }
    store?.dispatch(statoCrittograficoAggiornato());
    reportError(new Error('File ricevuto non valido.'));
    return true;
  }
  transfer.buffer.set(chunk, transfer.offset);
  transfer.offset += chunk.length;
  touchIncomingDirect(transfer);

  const percent = Math.round((100 * transfer.offset) / transfer.meta.size);
  setProgress(peer, `Ricezione ${transfer.meta.name} · ${percent}%`);
  try {
    sendDirectFrame(peer, {
      type: 'file.ack',
      id: frame.id,
      offset: transfer.offset,
    });
  } catch (reason) {
    removeIncomingDirect(transfer);
    store?.dispatch(statoCrittograficoAggiornato());
    reportError(reason);
    return true;
  }

  if (transfer.offset === transfer.meta.size) {
    removeIncomingDirect(transfer);
    store?.dispatch(statoCrittograficoAggiornato());
    try {
      await saveFile(
        leggiIdentitaLocale(),
        peer,
        transfer.meta,
        transfer.buffer,
      );
      store?.dispatch(
        messaggioRicevuto({
          tacitusId: peer,
          messaggio: {
            id: transfer.meta.id,
            direzione: 'ricevuto',
            testo: '',
            creatoIl: Date.now(),
            file: transfer.meta,
          },
        }),
      );
      store?.dispatch(notificaMessaggioRichiesta(peer));
    } catch (reason) {
      reportError(reason);
    }
  }
  return true;
};

const removeIncomingGroup = (transfer: IncomingGroupFile): void => {
  clearTimeout(transfer.timer);
  if (incomingGroup.get(transfer.key) !== transfer) return;
  incomingGroup.delete(transfer.key);
  if (
    outgoingGroup?.groupId !== transfer.groupId &&
    ![...incomingGroup.values()].some(item => item.groupId === transfer.groupId)
  ) {
    setProgress(transfer.groupId);
  }
};

const sendGroupFileFrame = (
  groupId: GroupId,
  frame: GroupFileFrame,
  transfer: OutgoingGroupFile,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const content = serializeContenutoMessaggio(frame);
    const body = sessioniGruppoAttive.cifraContenuto(
      groupId,
      content,
      Date.now(),
      generaMessaggioId(),
    );
    const requestId = leggiRelay().inviaMessaggioGruppo(groupId, body);
    if (!requestId) {
      resolve();
      return;
    }
    const finish = (error?: Error) => {
      clearTimeout(timer);
      pendingGroupAcks.delete(requestId);
      if (transfer.abort === abortHandler) {
        transfer.abort = undefined;
      }
      if (error) reject(error);
      else resolve();
    };
    const abortHandler = (error: Error) => finish(error);
    const timer = setTimeout(
      () => finish(new Error('Trasferimento file nel gruppo scaduto.')),
      DIRECT_TIMEOUT_MS,
    );
    transfer.abort = abortHandler;
    pendingGroupAcks.set(requestId, {
      confirm: () => finish(),
      reject: codice =>
        finish(
          new Error(
            codice === 'offline_queue_full'
              ? 'Troppi messaggi in attesa per un membro del gruppo. Riprova più tardi.'
              : 'Invio file nel gruppo non riuscito.',
          ),
        ),
    });
  });

export const inviaFileGruppo = async (
  groupId: GroupId,
  rawFile: File,
): Promise<boolean> => {
  if (!store) throw new Error('Servizio file non inizializzato.');
  if (outgoingGroup) {
    throw new Error('Attendi la fine del file in uscita nel gruppo.');
  }
  const gruppo = store.getState().gruppi.perGruppo[groupId];
  if (!gruppo || gruppo.stato !== 'attivo') {
    throw new Error('Gruppo non attivo.');
  }
  if (!sessioniGruppoAttive.pronto(groupId)) {
    throw new Error('Connessione protetta del gruppo non pronta.');
  }
  const prepared = await prepareLocalFile(rawFile, MAX_GROUP_FILE_BYTES);
  const id = crypto.randomUUID();
  const meta: AllegatoFile = {
    id,
    name: prepared.name,
    mimeType: prepared.mimeType,
    size: prepared.size,
  };
  const transfer: OutgoingGroupFile = { groupId, id };
  outgoingGroup = transfer;
  const identity = leggiIdentitaLocale();
  const creatoIl = Date.now();
  let completed = false;
  let sentAnyFrame = false;
  try {
    setProgress(groupId, `Preparazione ${meta.name}…`);
    await saveFile(identity, groupId, meta, prepared.bytes);
    if (outgoingGroup !== transfer) {
      throw new Error('Trasferimento file interrotto.');
    }
    sentAnyFrame = true;
    await sendGroupFileFrame(
      groupId,
      {
        type: 'group.file.start',
        id: meta.id,
        name: meta.name,
        mimeType: meta.mimeType,
        size: meta.size,
      },
      transfer,
    );
    for (
      let offset = 0;
      offset < prepared.bytes.length;
      offset += FILE_CHUNK_BYTES
    ) {
      await new Promise(resolve => setTimeout(resolve, 25));
      if (outgoingGroup !== transfer) {
        throw new Error('Trasferimento file interrotto.');
      }
      const chunk = prepared.bytes.subarray(offset, offset + FILE_CHUNK_BYTES);
      const percent = Math.round(
        (100 * (offset + chunk.length)) / prepared.bytes.length,
      );
      setProgress(groupId, `Invio ${meta.name} · ${percent}%`);
      await sendGroupFileFrame(
        groupId,
        {
          type: 'group.file.chunk',
          id: meta.id,
          offset,
          data: toBase64Url(chunk),
        },
        transfer,
      );
    }
    if (
      outgoingGroup !== transfer ||
      store.getState().gruppi.perGruppo[groupId]?.stato !== 'attivo'
    ) {
      throw new Error('Trasferimento file interrotto.');
    }
    store.dispatch(
      messaggioGruppoInviato({
        groupId,
        messaggio: {
          id: meta.id,
          mittenteId: identity.tacitusId,
          mittenteNickname: identity.nickname,
          direzione: 'inviato',
          testo: '',
          creatoIl,
          file: meta,
        },
      }),
    );
    completed = true;
    return true;
  } catch (reason) {
    if (outgoingGroup === transfer) {
      try {
        const cancelContent = serializeContenutoMessaggio({
          type: 'group.file.cancel',
          id: meta.id,
        });
        const body = sessioniGruppoAttive.cifraContenuto(
          groupId,
          cancelContent,
          Date.now(),
          generaMessaggioId(),
        );
        leggiRelay().inviaMessaggioGruppo(groupId, body);
      } catch {
        /* disconnected */
      }
    }
    reportError(reason);
    return false;
  } finally {
    if (sentAnyFrame) {
      store.dispatch(statoCrittograficoAggiornato());
    }
    if (!completed) {
      void deleteContactAlbums(groupId, meta.id).catch(() => undefined);
    }
    if (outgoingGroup === transfer) {
      outgoingGroup = undefined;
      setProgress(groupId);
    }
  }
};

export const riceviFrameFileGruppo = async (
  groupId: GroupId,
  fromId: TacitusId,
  nickname: string,
  frame: GroupFileFrame,
  suppressNotification: boolean,
): Promise<void> => {
  if (!store) return;
  if (!store.getState().album.preferenze.abilitate) return;
  const key = groupKey(groupId, fromId, frame.id);

  if (frame.type === 'group.file.cancel') {
    const existing = incomingGroup.get(key);
    if (existing) removeIncomingGroup(existing);
    return;
  }

  if (frame.type === 'group.file.start') {
    if (
      incomingGroup.has(key) ||
      incomingGroup.size >= MAX_INCOMING_GROUP_FILES
    ) {
      return;
    }
    const transfer: IncomingGroupFile = {
      key,
      groupId,
      fromId,
      nickname,
      meta: {
        id: frame.id,
        name: frame.name,
        mimeType: frame.mimeType,
        size: frame.size,
      },
      buffer: new Uint8Array(frame.size),
      offset: 0,
    };
    incomingGroup.set(key, transfer);
    transfer.timer = setTimeout(() => {
      removeIncomingGroup(transfer);
    }, GROUP_TIMEOUT_MS);
    setProgress(groupId, `Ricezione ${frame.name}…`);
    return;
  }

  const transfer = incomingGroup.get(key);
  if (!transfer || frame.offset !== transfer.offset) return;
  const chunk = fromBase64Url(frame.data);
  if (transfer.offset + chunk.length > transfer.meta.size) {
    removeIncomingGroup(transfer);
    reportError(new Error('File ricevuto nel gruppo non valido.'));
    return;
  }
  transfer.buffer.set(chunk, transfer.offset);
  transfer.offset += chunk.length;
  clearTimeout(transfer.timer);
  transfer.timer = setTimeout(() => {
    removeIncomingGroup(transfer);
  }, GROUP_TIMEOUT_MS);

  const percent = Math.round((100 * transfer.offset) / transfer.meta.size);
  setProgress(groupId, `Ricezione ${transfer.meta.name} · ${percent}%`);

  if (transfer.offset === transfer.meta.size) {
    removeIncomingGroup(transfer);
    try {
      await saveFile(
        leggiIdentitaLocale(),
        groupId,
        transfer.meta,
        transfer.buffer,
      );
      store.dispatch(
        messaggioGruppoRicevuto({
          groupId,
          messaggio: {
            id: transfer.meta.id,
            mittenteId: transfer.fromId,
            mittenteNickname: transfer.nickname,
            direzione: 'ricevuto',
            testo: '',
            creatoIl: Date.now(),
            file: transfer.meta,
          },
        }),
      );
      if (!suppressNotification) {
        store.dispatch(notificaGruppoRichiesta(groupId));
      }
    } catch (reason) {
      reportError(reason);
    }
  }
};

export const salvaFileLocale = async (
  ownId: TacitusId,
  rawFile: File,
): Promise<AllegatoFile> => {
  const prepared = await prepareLocalFile(rawFile, MAX_FILE_BYTES);
  const meta: AllegatoFile = {
    id: crypto.randomUUID(),
    name: prepared.name,
    mimeType: prepared.mimeType,
    size: prepared.size,
  };
  await saveFile(leggiIdentitaLocale(), ownId, meta, prepared.bytes);
  return meta;
};

export const annullaFile = (scopeId?: TacitusId | GroupId): void => {
  if (scopeId === undefined) {
    clearAllFileTransfers();
    return;
  }
  if (outgoingDirect?.peer === scopeId) {
    const active = outgoingDirect;
    outgoingDirect = undefined;
    try {
      sendDirectFrame(active.peer, { type: 'file.cancel', id: active.id });
    } catch {
      /* disconnected */
    }
    active.reject?.(new Error('Trasferimento file interrotto.'));
    setProgress(scopeId);
  }
  const directIn = incomingDirect.get(scopeId as TacitusId);
  if (directIn) {
    removeIncomingDirect(directIn);
    try {
      sendDirectFrame(directIn.peer, {
        type: 'file.cancel',
        id: directIn.meta.id,
      });
    } catch {
      /* disconnected */
    }
    store?.dispatch(statoCrittograficoAggiornato());
  }
  if (outgoingGroup?.groupId === scopeId) {
    const active = outgoingGroup;
    outgoingGroup = undefined;
    active.abort?.(new Error('Trasferimento file interrotto.'));
    setProgress(scopeId);
  }
};

const clearAllFileTransfers = (): void => {
  if (outgoingDirect) {
    const active = outgoingDirect;
    outgoingDirect = undefined;
    active.reject?.(
      new Error('Connessione persa durante il trasferimento file.'),
    );
  }
  for (const transfer of [...incomingDirect.values()]) {
    removeIncomingDirect(transfer);
  }
  if (outgoingGroup) {
    const active = outgoingGroup;
    outgoingGroup = undefined;
    active.abort?.(
      new Error('Connessione persa durante il trasferimento file.'),
    );
  }
  for (const transfer of [...incomingGroup.values()]) {
    removeIncomingGroup(transfer);
  }
  for (const pending of pendingGroupAcks.values()) {
    pending.reject('disconnected');
  }
  pendingGroupAcks.clear();
};

export const registerFileListeners = (
  startListening: StartListening,
  appStore: Pick<AppStore, 'dispatch' | 'getState'>,
): void => {
  store = appStore;

  startListening({
    actionCreator: messaggioGruppoConfermatoRelay,
    effect: ({ payload: requestId }) => {
      pendingGroupAcks.get(requestId)?.confirm();
    },
  });

  startListening({
    actionCreator: erroreMessaggioGruppoRelayRicevuto,
    effect: ({ payload }) => {
      pendingGroupAcks.get(payload.richiesta)?.reject(payload.codice);
    },
  });

  startListening({
    matcher: isAnyOf(contattoRimosso, contattoBloccato, relazioneDisattivata),
    effect: action => {
      if (
        contattoRimosso.match(action) ||
        contattoBloccato.match(action) ||
        relazioneDisattivata.match(action)
      ) {
        annullaFile(action.payload);
      }
    },
  });

  startListening({
    actionCreator: presenzaContattoCambiata,
    effect: ({ payload }) => {
      if (!payload.online) {
        annullaFile(payload.tacitusId);
      }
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
      clearAllFileTransfers();
    },
  });

  startListening({
    actionCreator: ricezioneFotoCambiata,
    effect: ({ payload: enabled }) => {
      if (!enabled) {
        for (const transfer of [...incomingDirect.values()]) {
          removeIncomingDirect(transfer);
        }
        for (const transfer of [...incomingGroup.values()]) {
          removeIncomingGroup(transfer);
        }
      }
    },
  });

  startListening({
    matcher: isAnyOf(gruppoEliminatoLocalmente, gruppoSciolto),
    effect: action => {
      if (
        gruppoEliminatoLocalmente.match(action) ||
        gruppoSciolto.match(action)
      ) {
        const groupId = action.payload;
        annullaFile(groupId);
        for (const transfer of [...incomingGroup.values()]) {
          if (transfer.groupId === groupId) removeIncomingGroup(transfer);
        }
      }
    },
  });

  startListening({
    actionCreator: gruppoStatoCambiato,
    effect: ({ payload }) => {
      if (payload.stato !== 'attivo') {
        annullaFile(payload.groupId);
      }
    },
  });

  startListening({
    actionCreator: membroGruppoRimosso,
    effect: ({ payload }) => {
      if (payload.targetId === payload.proprioTacitusId) {
        annullaFile(payload.groupId);
      }
    },
  });
};

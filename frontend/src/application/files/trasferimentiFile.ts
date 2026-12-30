import type { GroupId } from '../../domain/gruppi';
import {
  type AttachmentInbox,
  annullaAllegato,
  inviaAllegato,
  rispondiAllegato,
  usaAllegatiAsincroni,
} from '../transfers/allegati';
import {
  MAX_FILE_BYTES,
  MAX_GROUP_FILE_BYTES,
  requiresMediaConsent,
  type AllegatoFile,
  type FileKind,
} from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  fromBase64Url,
  toBase64Url,
} from '../../infrastructure/encoding/base64Url';
import {
  FILE_CHUNK_BYTES,
  parseDirectFileFrame,
  prepareFileAttachment,
  type DirectFileFrame,
} from '../../infrastructure/files/fileTransfer';
import { validStickerContent } from '../../infrastructure/files/stickerFormat';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { announceLocalSyncedAsset } from '../../infrastructure/media/assetSyncBridge';
import type { ContenutoMessaggio } from '../../infrastructure/messaging/contenutiMessaggio';
import {
  deleteContactAlbums,
  saveFile,
} from '../../infrastructure/persistence/localPersistence';
import { offertaFileChiusa, offertaFileRicevuta } from '../store/albumSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { AppStore } from '../store/rootReducer';
import {
  createDirectOfferTransferController,
  type DirectOutgoingChunk,
} from '../transfers/directOfferTransferController';
import {
  createGroupBroadcastTransferController,
  type GroupOutgoingChunk,
} from '../transfers/groupBroadcastTransferController';

export type GroupFileFrame = Extract<
  ContenutoMessaggio,
  { type: `group.file.${string}` }
>;

type OutgoingFile = { rawFile: File; kind?: FileKind };
type PreparedFile = Awaited<ReturnType<typeof prepareFileAttachment>>;

type IncomingFileState = {
  id: string;
  meta: AllegatoFile;
  buffer?: Uint8Array;
  offset: number;
};

const MAX_INCOMING_GROUP_FILES = 8;

const iterateFileChunks = <TChunk>(
  prepared: PreparedFile,
  buildChunk: (
    offset: number,
    nextOffset: number,
    data: string,
    percent: number,
  ) => TChunk,
): Iterable<TChunk> => ({
  [Symbol.iterator]: () => {
    const { bytes } = prepared;
    let offset = 0;
    return {
      next: () => {
        if (offset >= bytes.length) {
          return { done: true, value: undefined };
        }
        const currentOffset = offset;
        const chunk = bytes.subarray(
          currentOffset,
          currentOffset + FILE_CHUNK_BYTES,
        );
        const nextOffset = currentOffset + chunk.length;
        offset = nextOffset;
        const percent = Math.round((100 * nextOffset) / bytes.length);
        return {
          done: false,
          value: buildChunk(
            currentOffset,
            nextOffset,
            toBase64Url(chunk),
            percent,
          ),
        };
      },
    };
  },
});

const iterateDirectFileChunks = (
  prepared: PreparedFile,
): Iterable<DirectOutgoingChunk<DirectFileFrame>> =>
  iterateFileChunks(prepared, (offset, nextOffset, data, percent) => ({
    frame: {
      type: 'file.chunk',
      id: prepared.meta.id,
      offset,
      data,
    },
    isAck: reply => reply.type === 'file.ack' && reply.offset === nextOffset,
    progressText: `Invio ${prepared.meta.name} · ${percent}%`,
  }));

const iterateGroupFileChunks = (
  prepared: PreparedFile,
): Iterable<GroupOutgoingChunk<GroupFileFrame>> =>
  iterateFileChunks(prepared, (offset, _nextOffset, data, percent) => ({
    frame: {
      type: 'group.file.chunk',
      id: prepared.meta.id,
      offset,
      data,
    },
    progressText: `Invio ${prepared.meta.name} · ${percent}%`,
  }));

const appendIncomingFileChunk = (
  state: IncomingFileState,
  offset: number,
  encodedData: string,
  invalidErrorMessage: string,
): { completed: boolean; progressText: string; nextOffset: number } => {
  if (offset !== state.offset) {
    throw new Error(invalidErrorMessage);
  }
  const chunk = fromBase64Url(encodedData);
  if (chunk.length < 1 || state.offset + chunk.length > state.meta.size) {
    throw new Error(invalidErrorMessage);
  }
  const buffer = (state.buffer ??= new Uint8Array(state.meta.size));
  buffer.set(chunk, state.offset);
  state.offset += chunk.length;
  const percent = Math.round((100 * state.offset) / state.meta.size);
  return {
    completed: state.offset === state.meta.size,
    progressText: `Ricezione ${state.meta.name} · ${percent}%`,
    nextOffset: state.offset,
  };
};

const directFileController = createDirectOfferTransferController<
  OutgoingFile,
  PreparedFile,
  IncomingFileState,
  DirectFileFrame
>({
  chunkDelayMs: 25,
  requiresConsent: item => requiresMediaConsent(item.meta),
  reportParseErrors: true,
  messages: {
    notInitialized: 'Servizio file non inizializzato.',
    busy: 'Attendi la fine del file in uscita.',
    sessionNotReady: 'Connessione protetta non pronta.',
    waitingConsent: 'In attesa del consenso…',
    interrupted: 'Trasferimento file interrotto.',
    timeout: 'Trasferimento file scaduto. Puoi riprovare.',
    rejected: 'File rifiutato dal contatto.',
    sendFallback: 'Invio file non riuscito.',
    quotaExceeded: 'Spazio locale esaurito. File non salvato.',
    genericFallback: 'Trasferimento file non riuscito.',
    invalidReceived: 'File ricevuto non valido.',
  },
  prepareOutgoing: ({ rawFile, kind }) =>
    prepareFileAttachment(crypto.randomUUID(), rawFile, MAX_FILE_BYTES, kind),
  preparingProgressText: prepared => `Preparazione ${prepared.meta.name}…`,
  saveOutgoing: (identity, peer, prepared) =>
    saveFile(identity, peer, prepared.meta, prepared.bytes),
  buildOfferFrame: prepared => ({
    type: 'file.offer',
    ...prepared.meta,
  }),
  buildAnswerFrame: (id, accepted) => ({
    type: 'file.answer',
    id,
    accepted,
  }),
  buildCancelFrame: id => ({ type: 'file.cancel', id }),
  iterateOutgoingChunks: iterateDirectFileChunks,
  buildSentMessage: (prepared, creatoIl) => ({
    id: prepared.meta.id,
    direzione: 'inviato',
    testo: '',
    creatoIl,
    file: prepared.meta,
  }),
  parseIncomingFrame: content => parseDirectFileFrame(content),
  classifyFrame: frame => {
    switch (frame.type) {
      case 'file.offer':
        return 'offer';
      case 'file.answer':
        return 'answer';
      case 'file.chunk':
        return 'chunk';
      case 'file.ack':
        return 'ack';
      case 'file.cancel':
        return 'cancel';
    }
  },
  isRejectionReply: frame =>
    frame.type === 'file.cancel' ||
    (frame.type === 'file.answer' && !frame.accepted),
  isAcceptedAnswer: frame => frame.type === 'file.answer' && frame.accepted,
  createIncomingState: offerFrame => {
    if (offerFrame.type !== 'file.offer') {
      throw new Error('File ricevuto non valido.');
    }
    const { type: _type, ...meta } = offerFrame;
    return { id: meta.id, meta, offset: 0 };
  },
  dispatchOfferReceived: (dispatch, peer, state) => {
    dispatch(
      offertaFileRicevuta({
        tacitusId: peer,
        id: state.meta.id,
        name: state.meta.name,
        size: state.meta.size,
      }),
    );
  },
  dispatchOfferClosed: (dispatch, peer) => {
    dispatch(offertaFileChiusa(peer));
  },
  acceptedProgressText: state => `Ricezione ${state.meta.name}…`,
  applyIncomingChunk: async (state, chunkFrame) => {
    if (chunkFrame.type !== 'file.chunk') {
      throw new Error('File ricevuto non valido.');
    }
    const result = appendIncomingFileChunk(
      state,
      chunkFrame.offset,
      chunkFrame.data,
      'File ricevuto non valido.',
    );
    return {
      completed: result.completed,
      progressText: result.progressText,
      ackFrame: {
        type: 'file.ack',
        id: state.meta.id,
        offset: result.nextOffset,
      },
    };
  },
  saveIncoming: async (identity, peer, state) => {
    if (
      !state.buffer ||
      !(await validStickerContent(state.meta, state.buffer))
    ) {
      throw new Error('File ricevuto non valido.');
    }
    await saveFile(identity, peer, state.meta, state.buffer);
    void announceLocalSyncedAsset('file', peer, state.meta.id);
  },
  buildReceivedMessage: (state, creatoIl) => ({
    id: state.meta.id,
    direzione: 'ricevuto',
    testo: '',
    creatoIl,
    file: state.meta,
  }),
  cleanupStorage: (scopeId, transferId) =>
    transferId !== undefined
      ? deleteContactAlbums(scopeId, transferId)
      : deleteContactAlbums(scopeId),
});

const groupFileController = createGroupBroadcastTransferController<
  OutgoingFile,
  PreparedFile,
  IncomingFileState,
  GroupFileFrame
>({
  maxIncomingTransfers: MAX_INCOMING_GROUP_FILES,
  chunkDelayMs: 25,
  messages: {
    notRegistered: 'Servizio file non inizializzato.',
    busy: 'Attendi la fine del file in uscita nel gruppo.',
    offline: 'Connessione non disponibile.',
    inactiveGroup: 'Gruppo non attivo.',
    notReady: 'Connessione protetta del gruppo non pronta.',
    interrupted: 'Trasferimento file interrotto.',
    timeout: 'Trasferimento file nel gruppo scaduto.',
    sendFallback: 'Invio file nel gruppo non riuscito.',
    quotaExceeded: 'Spazio locale esaurito. File non salvato.',
    genericFallback: 'Trasferimento file non riuscito.',
  },
  validateReady: (state, groupId, sessioni) =>
    state.gruppi.prontiPerGruppo[groupId] === true && sessioni.pronto(groupId),
  prepareOutgoing: ({ rawFile, kind }) =>
    prepareFileAttachment(
      crypto.randomUUID(),
      rawFile,
      MAX_GROUP_FILE_BYTES,
      kind,
    ),
  preparingProgressText: prepared => `Preparazione ${prepared.meta.name}…`,
  saveOutgoing: (identity, groupId, prepared) =>
    saveFile(identity, groupId, prepared.meta, prepared.bytes),
  buildStartFrame: prepared => ({
    type: 'group.file.start',
    ...prepared.meta,
  }),
  buildCancelFrame: id => ({ type: 'group.file.cancel', id }),
  iterateOutgoingChunks: iterateGroupFileChunks,
  buildSentMessage: (prepared, identity, creatoIl) => ({
    id: prepared.meta.id,
    mittenteId: identity.tacitusId,
    mittenteNickname: identity.nickname,
    direzione: 'inviato',
    testo: '',
    creatoIl,
    file: prepared.meta,
  }),
  classifyFrame: frame => {
    switch (frame.type) {
      case 'group.file.start':
        return 'start';
      case 'group.file.chunk':
        return 'chunk';
      case 'group.file.cancel':
        return 'cancel';
    }
  },
  createIncomingState: startFrame => {
    if (startFrame.type !== 'group.file.start') {
      throw new Error('File ricevuto nel gruppo non valido.');
    }
    const { type: _type, ...meta } = startFrame;
    return { id: meta.id, meta, offset: 0 };
  },
  startProgressText: state => `Ricezione ${state.meta.name}…`,
  applyIncomingChunk: async (state, chunkFrame) => {
    if (chunkFrame.type !== 'group.file.chunk') {
      throw new Error('File ricevuto nel gruppo non valido.');
    }
    const result = appendIncomingFileChunk(
      state,
      chunkFrame.offset,
      chunkFrame.data,
      'File ricevuto nel gruppo non valido.',
    );
    return {
      completed: result.completed,
      progressText: result.progressText,
    };
  },
  saveIncoming: async (identity, groupId, state, isOwnSibling) => {
    if (
      !state.buffer ||
      !(await validStickerContent(state.meta, state.buffer))
    ) {
      throw new Error('File ricevuto nel gruppo non valido.');
    }
    await saveFile(identity, groupId, state.meta, state.buffer);
    if (!isOwnSibling) {
      void announceLocalSyncedAsset('file', groupId, state.meta.id);
    }
  },
  buildReceivedMessage: (state, fromId, nickname, creatoIl) => ({
    id: state.meta.id,
    mittenteId: fromId,
    mittenteNickname: nickname,
    direzione: 'ricevuto',
    testo: '',
    creatoIl,
    file: state.meta,
  }),
  cleanupStorage: (scopeId, transferId) =>
    transferId !== undefined
      ? deleteContactAlbums(scopeId, transferId)
      : deleteContactAlbums(scopeId),
});

export const rispondiFileContatto = (
  peer: TacitusId,
  accepted: boolean,
): void => {
  if (!rispondiAllegato(peer, true, accepted))
    directFileController.respond(peer, accepted);
};

export const rifiutaFileContatto = (peer: TacitusId): void => {
  if (!rispondiAllegato(peer, true, false))
    directFileController.rejectAndBlock(peer);
};

export const inviaFileContatto = (
  peer: TacitusId,
  rawFile: File,
  caption?: string,
  kind?: FileKind,
): Promise<boolean> =>
  usaAllegatiAsincroni(peer, caption, rawFile.size)
    ? inviaAllegato(
        { scope: 'contatto', scopeId: peer },
        rawFile,
        caption,
        kind,
      )
    : directFileController.send(peer, { rawFile, kind });

export const riceviFrameFileContatto = (
  peer: TacitusId,
  content: string,
  inbox?: AttachmentInbox,
): Promise<boolean> => directFileController.receive(peer, content, inbox);

export const inviaFileGruppo = (
  groupId: GroupId,
  rawFile: File,
  caption?: string,
  kind?: FileKind,
): Promise<boolean> =>
  usaAllegatiAsincroni()
    ? inviaAllegato(
        { scope: 'gruppo', scopeId: groupId },
        rawFile,
        caption,
        kind,
      )
    : groupFileController.send(groupId, { rawFile, kind });

export const riceviFrameFileGruppo = (
  groupId: GroupId,
  fromId: TacitusId,
  nickname: string,
  frame: GroupFileFrame,
  suppressNotification: boolean,
  fromDeviceId?: string,
): Promise<void> =>
  groupFileController.receive(
    groupId,
    fromId,
    nickname,
    frame,
    suppressNotification,
    fromDeviceId,
  );

export const salvaFileLocale = async (
  ownId: TacitusId,
  rawFile: File,
  kind?: FileKind,
): Promise<AllegatoFile> => {
  const identity = leggiIdentitaLocale();
  const prepared = await prepareFileAttachment(
    crypto.randomUUID(),
    rawFile,
    MAX_FILE_BYTES,
    kind,
  );
  if (identity.tacitusId !== ownId || leggiIdentitaLocale().tacitusId !== ownId)
    throw new Error('Identità locale cambiata.');
  await saveFile(identity, ownId, prepared.meta, prepared.bytes);
  return prepared.meta;
};

export const annullaFile = (scopeId?: TacitusId | GroupId): void => {
  if (scopeId === undefined) {
    directFileController.cancel();
    groupFileController.cancel();
    return;
  }
  directFileController.cancel(scopeId as TacitusId);
  annullaAllegato(scopeId);
  groupFileController.cancel(scopeId as GroupId);
  groupFileController.cancel(undefined, scopeId as TacitusId);
};

export const registerFileListeners = (
  startListening: StartListening,
  appStore: Pick<AppStore, 'dispatch' | 'getState'>,
): void => {
  directFileController.registerListeners(startListening, appStore);
  groupFileController.registerListeners(startListening, appStore);
};

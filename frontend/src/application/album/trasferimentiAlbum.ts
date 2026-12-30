import type { TacitusId } from '../../domain/tacitusId';
import {
  type AttachmentInbox,
  annullaAllegato,
  inviaAllegato,
  rispondiAllegato,
  usaAllegatiAsincroni,
} from '../transfers/allegati';
import {
  CHUNK_BYTES,
  MAX_IMAGES,
  parseAlbumFrame,
  validateWebP,
  type AlbumFrame,
} from '../../infrastructure/album/album';
import {
  fromBase64Url,
  toBase64Url,
} from '../../infrastructure/encoding/base64Url';
import { announceLocalSyncedAsset } from '../../infrastructure/media/assetSyncBridge';
import {
  deleteContactAlbums,
  saveAlbum,
} from '../../infrastructure/persistence/localPersistence';
import {
  invioAlbumRifiutato,
  messaggioAlbumRifiutato,
  offertaAlbumChiusa,
  offertaAlbumRicevuta,
} from '../store/albumSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { AppStore } from '../store/rootReducer';
import {
  createDirectOfferTransferController,
  type DirectOutgoingChunk,
} from '../transfers/directOfferTransferController';

type PreparedDirectAlbum = {
  id: string;
  images: Uint8Array[];
  sizes: number[];
};

type IncomingDirectAlbumState = {
  id: string;
  sizes: number[];
  images: Uint8Array[];
  index: number;
  offset: number;
};

const iterateAlbumChunks = (
  prepared: PreparedDirectAlbum,
): Iterable<DirectOutgoingChunk<AlbumFrame>> => ({
  [Symbol.iterator]: () => {
    const { id, images } = prepared;
    let index = 0;
    let offset = 0;
    return {
      next: () => {
        while (index < images.length && offset >= images[index].length) {
          index += 1;
          offset = 0;
        }
        if (index >= images.length) {
          return { done: true, value: undefined };
        }
        const image = images[index];
        const currentIndex = index;
        const currentOffset = offset;
        const chunk = image.subarray(
          currentOffset,
          currentOffset + CHUNK_BYTES,
        );
        const nextOffset = currentOffset + chunk.length;
        offset = nextOffset;
        return {
          done: false,
          value: {
            frame: {
              type: 'album.chunk',
              id,
              index: currentIndex,
              offset: currentOffset,
              data: toBase64Url(chunk),
            },
            isAck: reply =>
              reply.type === 'album.ack' &&
              reply.index === currentIndex &&
              reply.offset === nextOffset,
            progressText: `Invio foto ${currentIndex + 1}/${images.length} · ${Math.round((100 * nextOffset) / image.length)}%`,
          },
        };
      },
    };
  },
});

const directAlbumController = createDirectOfferTransferController<
  Uint8Array[],
  PreparedDirectAlbum,
  IncomingDirectAlbumState,
  AlbumFrame
>({
  chunkDelayMs: 50,
  messages: {
    notInitialized: 'Trasferimento album non inizializzato.',
    busy: 'Attendi la fine dell’album in uscita.',
    sessionNotReady: 'Connessione protetta non pronta.',
    waitingConsent: 'In attesa del consenso…',
    interrupted: 'Trasferimento album interrotto.',
    timeout: 'Trasferimento album scaduto. Puoi riprovare.',
    rejected: messaggioAlbumRifiutato,
    sendFallback: 'Invio album non riuscito.',
    quotaExceeded: 'Spazio locale esaurito. Album non salvato.',
    genericFallback: 'Trasferimento album non riuscito.',
    invalidReceived: 'Album ricevuto non valido.',
  },
  prepareOutgoing: images => {
    if (!images.length || images.length > MAX_IMAGES) {
      throw new Error(`Scegli da 1 a ${MAX_IMAGES} foto.`);
    }
    images.forEach(image => validateWebP(image, { allowIccp: false }));
    return {
      id: crypto.randomUUID(),
      images,
      sizes: images.map(image => image.length),
    };
  },
  preparingProgressText: () => 'Preparazione album…',
  saveOutgoing: (identity, peer, prepared) =>
    saveAlbum(identity, peer, prepared.id, prepared.images),
  buildOfferFrame: prepared => ({
    type: 'album.offer',
    id: prepared.id,
    sizes: prepared.sizes,
  }),
  buildAnswerFrame: (id, accepted) => ({
    type: 'album.answer',
    id,
    accepted,
  }),
  buildCancelFrame: id => ({ type: 'album.cancel', id }),
  iterateOutgoingChunks: iterateAlbumChunks,
  buildSentMessage: (prepared, creatoIl) => ({
    id: prepared.id,
    direzione: 'inviato',
    testo: '',
    creatoIl,
    album: { id: prepared.id, count: prepared.images.length },
  }),
  parseIncomingFrame: content => parseAlbumFrame(content),
  classifyFrame: frame => {
    switch (frame.type) {
      case 'album.offer':
        return 'offer';
      case 'album.answer':
        return 'answer';
      case 'album.chunk':
        return 'chunk';
      case 'album.ack':
        return 'ack';
      case 'album.cancel':
        return 'cancel';
    }
  },
  isRejectionReply: frame =>
    frame.type === 'album.cancel' ||
    (frame.type === 'album.answer' && !frame.accepted),
  isAcceptedAnswer: frame => frame.type === 'album.answer' && frame.accepted,
  dispatchRejected: (dispatch, peer) => dispatch(invioAlbumRifiutato(peer)),
  createIncomingState: offerFrame => {
    if (offerFrame.type !== 'album.offer') {
      throw new Error('Album ricevuto non valido.');
    }
    return {
      id: offerFrame.id,
      sizes: offerFrame.sizes,
      images: [],
      index: 0,
      offset: 0,
    };
  },
  dispatchOfferReceived: (dispatch, peer, state) => {
    dispatch(
      offertaAlbumRicevuta({
        tacitusId: peer,
        id: state.id,
        count: state.sizes.length,
      }),
    );
  },
  dispatchOfferClosed: (dispatch, peer) => {
    dispatch(offertaAlbumChiusa(peer));
  },
  acceptedProgressText: () => 'Ricezione album…',
  applyIncomingChunk: async (state, chunkFrame, isStillActive) => {
    if (
      chunkFrame.type !== 'album.chunk' ||
      chunkFrame.index !== state.index ||
      chunkFrame.offset !== state.offset
    ) {
      throw new Error('Album ricevuto non valido.');
    }
    const chunk = fromBase64Url(chunkFrame.data);
    const size = state.sizes[state.index];
    if (chunk.length !== Math.min(CHUNK_BYTES, size - state.offset)) {
      throw new Error('Album ricevuto non valido.');
    }
    const bytes = (state.images[state.index] ??= new Uint8Array(size));
    bytes.set(chunk, state.offset);
    state.offset += chunk.length;
    if (state.offset === size) {
      validateWebP(bytes);
      if (typeof createImageBitmap === 'function') {
        try {
          const bitmap = await createImageBitmap(
            new Blob([new Uint8Array(bytes)], { type: 'image/webp' }),
          );
          bitmap.close();
        } catch {
          throw new Error('Album ricevuto non valido.');
        }
      }
      if (!isStillActive()) return { aborted: true };
      state.index += 1;
      state.offset = 0;
    }
    return {
      completed: state.index === state.sizes.length,
      progressText: `Ricezione foto ${Math.min(state.index + 1, state.sizes.length)}/${state.sizes.length}`,
      ackFrame: {
        type: 'album.ack',
        id: state.id,
        index: chunkFrame.index,
        offset: chunkFrame.offset + chunk.length,
      },
    };
  },
  saveIncoming: async (identity, peer, state) => {
    await saveAlbum(identity, peer, state.id, state.images);
    void announceLocalSyncedAsset('album', peer, state.id);
  },
  buildReceivedMessage: (state, creatoIl) => ({
    id: state.id,
    direzione: 'ricevuto',
    testo: '',
    creatoIl,
    album: { id: state.id, count: state.images.length },
  }),
  cleanupStorage: (peer, transferId) =>
    transferId !== undefined
      ? deleteContactAlbums(peer, transferId)
      : deleteContactAlbums(peer),
});

export const rispondiAlbum = (peer: TacitusId, accepted: boolean): void => {
  if (!rispondiAllegato(peer, false, accepted))
    directAlbumController.respond(peer, accepted);
};

export const rifiutaFoto = (peer: TacitusId): void => {
  if (!rispondiAllegato(peer, false, false))
    directAlbumController.rejectAndBlock(peer);
};

export const inviaAlbum = (
  peer: TacitusId,
  images: Uint8Array[],
  caption?: string,
): Promise<boolean> =>
  usaAllegatiAsincroni(peer, caption)
    ? inviaAllegato({ scope: 'contatto', scopeId: peer }, images, caption)
    : directAlbumController.send(peer, images);

export const riceviAlbum = async (
  peer: TacitusId,
  content: string,
  inbox?: AttachmentInbox,
): Promise<void> => {
  await directAlbumController.receive(peer, content, inbox);
};

export const annullaAlbum = (peer?: TacitusId): void => {
  if (peer && annullaAllegato(peer)) return;
  directAlbumController.cancel(peer);
};

export const registerAlbumListeners = (
  startListening: StartListening,
  appStore: Pick<AppStore, 'dispatch' | 'getState'>,
): void => {
  directAlbumController.registerListeners(startListening, appStore);
};

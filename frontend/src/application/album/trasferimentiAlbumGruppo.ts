import type { GroupId } from '../../domain/gruppi';
import {
  annullaAllegato,
  inviaAllegato,
  usaAllegatiAsincroni,
} from '../transfers/allegati';
import type { TacitusId } from '../../domain/tacitusId';
import {
  CHUNK_BYTES,
  MAX_IMAGES,
  validateWebP,
} from '../../infrastructure/album/album';
import {
  fromBase64Url,
  toBase64Url,
} from '../../infrastructure/encoding/base64Url';
import { announceLocalSyncedAsset } from '../../infrastructure/media/assetSyncBridge';
import {
  countGroupAlbumChunks,
  MAX_GROUP_ALBUM_CHUNKS,
  type ContenutoMessaggio,
} from '../../infrastructure/messaging/contenutiMessaggio';
import {
  deleteContactAlbums,
  saveAlbum,
} from '../../infrastructure/persistence/localPersistence';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import type { GestoreSessioniGruppo } from '../../infrastructure/secure-session/sessioniGruppo';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import type { StartListening } from '../store/listenerMiddleware';
import {
  createGroupBroadcastTransferController,
  type GroupOutgoingChunk,
  type GroupTransferStore,
} from '../transfers/groupBroadcastTransferController';

export type GroupAlbumFrame = Extract<
  ContenutoMessaggio,
  { type: `group.album.${string}` }
>;

type PreparedGroupAlbum = {
  id: string;
  images: Uint8Array[];
  sizes: number[];
};

type IncomingGroupAlbumState = {
  id: string;
  sizes: number[];
  images: Uint8Array[];
  index: number;
  offset: number;
};

const MAX_INCOMING_GROUP_TRANSFERS = 16;

const iterateGroupAlbumChunks = (
  prepared: PreparedGroupAlbum,
): Iterable<GroupOutgoingChunk<GroupAlbumFrame>> => ({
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
              type: 'group.album.chunk',
              id,
              index: currentIndex,
              offset: currentOffset,
              data: toBase64Url(chunk),
            },
            progressText: `Invio foto ${currentIndex + 1}/${images.length} · ${Math.round((100 * nextOffset) / image.length)}%`,
          },
        };
      },
    };
  },
});

const groupAlbumController = createGroupBroadcastTransferController<
  Uint8Array[],
  PreparedGroupAlbum,
  IncomingGroupAlbumState,
  GroupAlbumFrame
>({
  maxIncomingTransfers: MAX_INCOMING_GROUP_TRANSFERS,
  messages: {
    notRegistered: 'Trasferimento album di gruppo non registrato.',
    busy: 'Attendi la fine dell’album in uscita.',
    offline: 'Connessione non disponibile.',
    inactiveGroup: 'Il gruppo non è attivo.',
    notReady: 'Nessun altro membro pronto a ricevere nel gruppo.',
    interrupted: 'Trasferimento album interrotto.',
    timeout: 'Trasferimento album scaduto. Puoi riprovare.',
    sendFallback: 'Invio album nel gruppo non riuscito.',
    quotaExceeded: 'Spazio locale esaurito. Album non salvato.',
    genericFallback: 'Trasferimento album non riuscito.',
  },
  validateReady: (state, groupId, sessioni) =>
    state.gruppi.prontiPerGruppo[groupId] === true && sessioni.pronto(groupId),
  prepareOutgoing: images => {
    if (!images.length || images.length > MAX_IMAGES) {
      throw new Error(`Scegli da 1 a ${MAX_IMAGES} foto.`);
    }
    images.forEach(image => validateWebP(image, { allowIccp: false }));
    const sizes = images.map(image => image.length);
    if (countGroupAlbumChunks(sizes) > MAX_GROUP_ALBUM_CHUNKS) {
      throw new Error(
        `Album troppo grande per il gruppo: massimo ${MAX_GROUP_ALBUM_CHUNKS} pacchetti totali.`,
      );
    }
    return { id: crypto.randomUUID(), images, sizes };
  },
  preparingProgressText: () => 'Preparazione album…',
  saveOutgoing: (identity, groupId, prepared) =>
    saveAlbum(identity, groupId, prepared.id, prepared.images),
  buildStartFrame: prepared => ({
    type: 'group.album.start',
    id: prepared.id,
    sizes: prepared.sizes,
  }),
  buildCancelFrame: id => ({ type: 'group.album.cancel', id }),
  iterateOutgoingChunks: iterateGroupAlbumChunks,
  buildSentMessage: (prepared, identity, creatoIl) => ({
    id: prepared.id,
    mittenteId: identity.tacitusId,
    mittenteNickname: identity.nickname,
    direzione: 'inviato',
    testo: '',
    creatoIl,
    album: { id: prepared.id, count: prepared.images.length },
  }),
  classifyFrame: frame => {
    switch (frame.type) {
      case 'group.album.start':
        return 'start';
      case 'group.album.chunk':
        return 'chunk';
      case 'group.album.cancel':
        return 'cancel';
    }
  },
  canAcceptStart: frame =>
    frame.type === 'group.album.start' &&
    countGroupAlbumChunks(frame.sizes) <= MAX_GROUP_ALBUM_CHUNKS,
  createIncomingState: startFrame => {
    if (startFrame.type !== 'group.album.start') {
      throw new Error('Album ricevuto non valido.');
    }
    return {
      id: startFrame.id,
      sizes: startFrame.sizes,
      images: [],
      index: 0,
      offset: 0,
    };
  },
  startProgressText: state => `Ricezione foto 1/${state.sizes.length}`,
  applyIncomingChunk: async (state, chunkFrame, isStillActive) => {
    if (
      chunkFrame.type !== 'group.album.chunk' ||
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
    };
  },
  saveIncoming: async (identity, groupId, state, isOwnSibling) => {
    await saveAlbum(identity, groupId, state.id, state.images);
    if (!isOwnSibling) {
      void announceLocalSyncedAsset('album', groupId, state.id);
    }
  },
  buildReceivedMessage: (state, fromId, nickname, creatoIl) => ({
    id: state.id,
    mittenteId: fromId,
    mittenteNickname: nickname,
    direzione: 'ricevuto',
    testo: '',
    creatoIl,
    album: { id: state.id, count: state.images.length },
  }),
  cleanupStorage: (groupId, transferId) =>
    transferId !== undefined
      ? deleteContactAlbums(groupId, transferId)
      : deleteContactAlbums(groupId),
});

export const annullaAlbumGruppo = (
  groupId?: GroupId,
  fromId?: TacitusId,
): void => {
  if (groupId && !fromId && annullaAllegato(groupId)) return;
  groupAlbumController.cancel(groupId, fromId);
};

export const inviaAlbumGruppo = (
  groupId: GroupId,
  images: Uint8Array[],
  caption?: string,
): Promise<boolean> =>
  usaAllegatiAsincroni()
    ? inviaAllegato({ scope: 'gruppo', scopeId: groupId }, images, caption)
    : groupAlbumController.send(groupId, images);

export const riceviFrameAlbumGruppo = (
  groupId: GroupId,
  fromId: TacitusId,
  nickname: string,
  frame: GroupAlbumFrame,
  suppressNotification: boolean,
  fromDeviceId?: string,
): Promise<void> =>
  groupAlbumController.receive(
    groupId,
    fromId,
    nickname,
    frame,
    suppressNotification,
    fromDeviceId,
  );

export const registerAlbumGruppoListeners = (
  startListening: StartListening,
  appStore: GroupTransferStore,
  customSessioni: Pick<
    GestoreSessioniGruppo,
    'cifraContenuto' | 'pronto'
  > = sessioniGruppoAttive,
  customRelay: () => RelayCommands = leggiRelay,
): void => {
  groupAlbumController.registerListeners(
    startListening,
    appStore,
    customSessioni,
    customRelay,
  );
};

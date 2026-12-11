import { isAnyOf } from '@reduxjs/toolkit';
import type { GroupId } from '../../domain/gruppi';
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
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  countGroupAlbumChunks,
  MAX_GROUP_ALBUM_CHUNKS,
  serializeContenutoMessaggio,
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
import type { AppStore, RootState } from '../store/store';

export type GroupAlbumFrame = Extract<
  ContenutoMessaggio,
  { type: `group.album.${string}` }
>;

type IncomingGroupAlbum = {
  key: string;
  groupId: GroupId;
  fromId: TacitusId;
  nickname: string;
  id: string;
  sizes: number[];
  images: Uint8Array[];
  index: number;
  offset: number;
  timer?: ReturnType<typeof setTimeout>;
};

type OutgoingGroupAlbum = {
  groupId: GroupId;
  id: string;
  abort?: (reason: Error) => void;
};

type PendingRelayAck = {
  confirm: () => void;
  reject: (codice: string) => void;
};

const MAX_INCOMING_GROUP_TRANSFERS = 16;
const GROUP_ALBUM_INCOMING_TIMEOUT_MS = 60_000;
const GROUP_ALBUM_ACK_TIMEOUT_MS = 30_000;

type GroupAlbumStore = {
  dispatch: AppStore['dispatch'];
  getState: () => Partial<RootState> & Pick<RootState, 'album' | 'gruppi'>;
};

let store: GroupAlbumStore | undefined;
let sessioni: Pick<GestoreSessioniGruppo, 'cifraContenuto' | 'pronto'> =
  sessioniGruppoAttive;
let relayAttivo: () => RelayCommands = leggiRelay;

const incoming = new Map<string, IncomingGroupAlbum>();
const pendingRelayAcks = new Map<string, PendingRelayAck>();
let outgoing: OutgoingGroupAlbum | undefined;

const transferKey = (groupId: GroupId, fromId: TacitusId, id: string): string =>
  `${groupId}:${fromId}:${id}`;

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
      return 'Invio album nel gruppo non riuscito.';
  }
};

const report = (reason: unknown): void => {
  store?.dispatch(
    erroreMostrato(
      reason instanceof DOMException && reason.name === 'QuotaExceededError'
        ? 'Spazio locale esaurito. Album non salvato.'
        : reason instanceof Error
          ? reason.message
          : 'Trasferimento album non riuscito.',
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

const removeIncoming = (transfer: IncomingGroupAlbum): void => {
  clearTimeout(transfer.timer);
  if (incoming.get(transfer.key) !== transfer) return;
  incoming.delete(transfer.key);
  clearProgressIfIdle(transfer.groupId);
};

const touch = (transfer: IncomingGroupAlbum): void => {
  clearTimeout(transfer.timer);
  transfer.timer = setTimeout(() => {
    removeIncoming(transfer);
    report(new Error('Trasferimento album scaduto. Puoi riprovare.'));
  }, GROUP_ALBUM_INCOMING_TIMEOUT_MS);
};

const ownIdFromState = (state: Partial<RootState>): TacitusId =>
  state.identitaLocale?.stato === 'pronta'
    ? state.identitaLocale.identita.tacitusId
    : leggiIdentitaLocale().tacitusId;

const allowedIncoming = (
  state: Partial<RootState> & Pick<RootState, 'album' | 'gruppi'>,
  groupId: GroupId,
  fromId: TacitusId,
): boolean => {
  if (!state.album?.preferenze?.abilitate) return false;
  const gruppo = state.gruppi?.perGruppo?.[groupId];
  if (!gruppo || gruppo.stato !== 'attivo') return false;
  if (fromId === ownIdFromState(state)) return false;
  if (state.relazioni?.blocchi?.[fromId]) return false;
  const member = gruppo.membri[fromId];
  const revoked = gruppo.revoche[fromId];
  return Boolean(member && (!revoked || revoked.epoca < member.epoca));
};

const sendFrame = (groupId: GroupId, frame: GroupAlbumFrame): string | void => {
  if (!store) throw new Error('Trasferimento album di gruppo non registrato.');
  const body = sessioni.cifraContenuto(
    groupId,
    serializeContenutoMessaggio(frame),
    Date.now(),
    generaMessaggioId(),
  );
  return relayAttivo().inviaMessaggioGruppo(groupId, body);
};

const sendAndConfirm = (
  transfer: OutgoingGroupAlbum,
  groupId: GroupId,
  frame: GroupAlbumFrame,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => finish(new Error('Trasferimento album scaduto. Puoi riprovare.')),
      GROUP_ALBUM_ACK_TIMEOUT_MS,
    );
    let requestId: string | undefined;
    const finish = (reason?: Error) => {
      clearTimeout(timer);
      if (requestId) pendingRelayAcks.delete(requestId);
      if (transfer.abort === abort) transfer.abort = undefined;
      if (reason) reject(reason);
      else resolve();
    };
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
          : new Error('Invio album nel gruppo non riuscito.'),
      );
    }
  });

export const annullaAlbumGruppo = (
  groupId?: GroupId,
  fromId?: TacitusId,
): void => {
  incoming.forEach(transfer => {
    const matchesGroup = !groupId || transfer.groupId === groupId;
    const matchesSender = !fromId || transfer.fromId === fromId;
    if (matchesGroup && matchesSender) {
      removeIncoming(transfer);
    }
  });
  if (!fromId && outgoing && (!groupId || outgoing.groupId === groupId)) {
    const transfer = outgoing;
    outgoing = undefined;
    transfer.abort?.(new Error('Trasferimento album interrotto.'));
    clearProgressIfIdle(transfer.groupId);
  }
};

export const inviaAlbumGruppo = async (
  groupId: GroupId,
  images: Uint8Array[],
): Promise<boolean> => {
  if (!store) throw new Error('Trasferimento album di gruppo non registrato.');
  if (outgoing) throw new Error('Attendi la fine dell’album in uscita.');
  if (!images.length || images.length > MAX_IMAGES) {
    throw new Error(`Scegli da 1 a ${MAX_IMAGES} foto.`);
  }
  images.forEach(validateWebP);
  const sizes = images.map(image => image.length);
  if (countGroupAlbumChunks(sizes) > MAX_GROUP_ALBUM_CHUNKS) {
    throw new Error(
      `Album troppo grande per il gruppo: massimo ${MAX_GROUP_ALBUM_CHUNKS} pacchetti totali.`,
    );
  }
  const initialState = store.getState();
  if (
    initialState.connessioneRelay !== undefined &&
    initialState.connessioneRelay !== 'online'
  ) {
    throw new Error('Connessione non disponibile.');
  }
  const gruppo = initialState.gruppi.perGruppo[groupId];
  if (!gruppo || gruppo.stato !== 'attivo') {
    throw new Error('Il gruppo non è attivo.');
  }
  if (
    initialState.gruppi.prontiPerGruppo[groupId] !== true ||
    !sessioni.pronto(groupId)
  ) {
    throw new Error('Nessun altro membro pronto a ricevere nel gruppo.');
  }

  const transfer: OutgoingGroupAlbum = { groupId, id: crypto.randomUUID() };
  outgoing = transfer;
  const identity = leggiIdentitaLocale();
  const creatoIl = Date.now();
  let completed = false;
  let sentAnyFrame = false;
  try {
    progress(groupId, 'Preparazione album…');
    await saveAlbum(identity, groupId, transfer.id, images);
    if (outgoing !== transfer) {
      throw new Error('Trasferimento album interrotto.');
    }
    sentAnyFrame = true;
    await sendAndConfirm(transfer, groupId, {
      type: 'group.album.start',
      id: transfer.id,
      sizes,
    });
    for (let index = 0; index < images.length; index += 1) {
      const image = images[index];
      for (let offset = 0; offset < image.length; offset += CHUNK_BYTES) {
        if (outgoing !== transfer) {
          throw new Error('Trasferimento album interrotto.');
        }
        const chunk = image.subarray(offset, offset + CHUNK_BYTES);
        progress(
          groupId,
          `Invio foto ${index + 1}/${images.length} · ${Math.round((100 * (offset + chunk.length)) / image.length)}%`,
        );
        await sendAndConfirm(transfer, groupId, {
          type: 'group.album.chunk',
          id: transfer.id,
          index,
          offset,
          data: toBase64Url(chunk),
        });
      }
    }
    const latestState = store.getState();
    if (
      outgoing !== transfer ||
      latestState.gruppi.perGruppo[groupId]?.stato !== 'attivo'
    ) {
      throw new Error('Trasferimento album interrotto.');
    }
    store.dispatch(
      messaggioGruppoInviato({
        groupId,
        messaggio: {
          id: transfer.id,
          mittenteId: identity.tacitusId,
          mittenteNickname: identity.nickname,
          direzione: 'inviato',
          testo: '',
          creatoIl,
          album: { id: transfer.id, count: images.length },
        },
      }),
    );
    completed = true;
  } catch (reason) {
    const stillActive =
      outgoing === transfer &&
      store.getState().gruppi.perGruppo[groupId]?.stato === 'attivo' &&
      store.getState().connessioneRelay === 'online' &&
      sessioni.pronto(groupId);
    if (stillActive) {
      try {
        sendFrame(groupId, { type: 'group.album.cancel', id: transfer.id });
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
      await deleteContactAlbums(groupId, transfer.id).catch(() => undefined);
    }
  }
  return completed;
};

export const riceviFrameAlbumGruppo = async (
  groupId: GroupId,
  fromId: TacitusId,
  nickname: string,
  frame: GroupAlbumFrame,
  suppressNotification: boolean,
): Promise<void> => {
  if (!store) return;
  const state = store.getState();
  if (!allowedIncoming(state, groupId, fromId)) return;
  const key = transferKey(groupId, fromId, frame.id);

  if (frame.type === 'group.album.start') {
    if (countGroupAlbumChunks(frame.sizes) > MAX_GROUP_ALBUM_CHUNKS) return;
    const gruppo = state.gruppi.perGruppo[groupId];
    if (gruppo?.messaggi.some(messaggio => messaggio.id === frame.id)) return;
    if (incoming.has(key) || incoming.size >= MAX_INCOMING_GROUP_TRANSFERS) {
      return;
    }
    const transfer: IncomingGroupAlbum = {
      key,
      groupId,
      fromId,
      nickname,
      id: frame.id,
      sizes: frame.sizes,
      images: [],
      index: 0,
      offset: 0,
    };
    incoming.set(key, transfer);
    touch(transfer);
    progress(groupId, `Ricezione foto 1/${frame.sizes.length}`);
    return;
  }

  const transfer = incoming.get(key);
  if (!transfer) return;

  if (frame.type === 'group.album.cancel') {
    removeIncoming(transfer);
    return;
  }

  try {
    if (frame.index !== transfer.index || frame.offset !== transfer.offset) {
      throw new Error('Album ricevuto non valido.');
    }
    const chunk = fromBase64Url(frame.data);
    const size = transfer.sizes[transfer.index];
    if (chunk.length !== Math.min(CHUNK_BYTES, size - transfer.offset)) {
      throw new Error('Album ricevuto non valido.');
    }
    const bytes = (transfer.images[transfer.index] ??= new Uint8Array(size));
    bytes.set(chunk, transfer.offset);
    transfer.offset += chunk.length;

    if (transfer.offset === size) {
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
      if (
        incoming.get(key) !== transfer ||
        !allowedIncoming(store.getState(), groupId, fromId)
      ) {
        return;
      }
      transfer.index += 1;
      transfer.offset = 0;
    }

    progress(
      groupId,
      `Ricezione foto ${Math.min(transfer.index + 1, transfer.sizes.length)}/${transfer.sizes.length}`,
    );

    if (transfer.index === transfer.sizes.length) {
      await saveAlbum(
        leggiIdentitaLocale(),
        groupId,
        transfer.id,
        transfer.images,
      );
      if (
        incoming.get(key) !== transfer ||
        !allowedIncoming(store.getState(), groupId, fromId)
      ) {
        await deleteContactAlbums(groupId, transfer.id).catch(() => undefined);
        return;
      }
      store.dispatch(
        messaggioGruppoRicevuto({
          groupId,
          messaggio: {
            id: transfer.id,
            mittenteId: fromId,
            mittenteNickname: nickname,
            direzione: 'ricevuto',
            testo: '',
            creatoIl: Date.now(),
            album: { id: transfer.id, count: transfer.images.length },
          },
        }),
      );
      if (!suppressNotification) {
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

export const registerAlbumGruppoListeners = (
  startListening: StartListening,
  appStore: GroupAlbumStore,
  customSessioni: Pick<
    GestoreSessioniGruppo,
    'cifraContenuto' | 'pronto'
  > = sessioniGruppoAttive,
  customRelay: () => RelayCommands = leggiRelay,
): void => {
  annullaAlbumGruppo();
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
    matcher: isAnyOf(relayDisconnesso, identitaLocaleAssente, gruppiCaricati),
    effect: () => {
      annullaAlbumGruppo();
      pendingRelayAcks.clear();
    },
  });

  startListening({
    actionCreator: gruppoEliminatoLocalmente,
    effect: ({ payload: groupId }) => {
      annullaAlbumGruppo(groupId);
      void deleteContactAlbums(groupId).catch(report);
    },
  });

  startListening({
    actionCreator: gruppoSciolto,
    effect: ({ payload: groupId }) => {
      annullaAlbumGruppo(groupId);
    },
  });

  startListening({
    actionCreator: gruppoStatoCambiato,
    effect: ({ payload }) => {
      if (payload.stato !== 'attivo') {
        annullaAlbumGruppo(payload.groupId);
      }
    },
  });

  startListening({
    actionCreator: membroGruppoRimosso,
    effect: ({ payload }) => {
      annullaAlbumGruppo(payload.groupId);
    },
  });

  startListening({
    actionCreator: contattoBloccato,
    effect: ({ payload: blockedId }) => {
      annullaAlbumGruppo(undefined, blockedId);
    },
  });

  startListening({
    actionCreator: ricezioneFotoCambiata,
    effect: ({ payload: enabled }) => {
      if (!enabled) {
        incoming.forEach(transfer => {
          removeIncoming(transfer);
        });
      }
    },
  });
};

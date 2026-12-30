import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  isSyncedAssetInFlight,
  requestMissingSyncedAsset,
} from '../../infrastructure/media/assetSyncBridge';
import { repairWebmAudioContainer } from '../../infrastructure/media/voiceWebmRepair';
import { conversazioneSelezionata } from '../store/conversazioniSlice';
import { chiaveRevisioneAssetSync } from '../store/dispositiviSlice';
import { gruppoSelezionato, messaggiSalvatiSelezionati } from '../store/eventi';
import { navigazioneMessaggioRichiesta } from '../store/navigazioneSlice';
import type { AppStore, RootState } from '../store/rootReducer';

export type ChatAudioTrack = {
  kind: 'voice' | 'file';
  scopeId?: string;
  messageId?: string;
  group?: boolean;
  assetId: string;
  name: string;
  mimeType: string;
  durationMs: number;
  localBlobUrl?: string;
  unheard?: boolean;
  hasLinkedDevices?: boolean;
  read: () => Promise<Uint8Array>;
};

export const audioTrackKey = (track: ChatAudioTrack) =>
  JSON.stringify([
    track.kind,
    !!track.group,
    track.scopeId,
    track.messageId,
    track.assetId,
  ]);

const ownId = (state: RootState) =>
  state.identitaLocale?.stato === 'pronta'
    ? state.identitaLocale.identita.tacitusId
    : undefined;

export const showAudioMessage = (store: AppStore, track: ChatAudioTrack) => {
  const { scopeId, messageId, group } = track;
  if (!scopeId || !messageId) return;
  if (scopeId === ownId(store.getState())) {
    store.dispatch(messaggiSalvatiSelezionati(true));
  } else if (group) {
    store.dispatch(gruppoSelezionato(scopeId as GroupId));
  } else {
    store.dispatch(conversazioneSelezionata(scopeId as TacitusId));
  }
  store.dispatch(navigazioneMessaggioRichiesta({ scopeId, messageId }));
};

// The original row can leave the window at any time. Follow the actual message
// instead, reusing its index for appends and rechecking only if it moves.
export const watchAudioMessage = (
  store: AppStore,
  track: ChatAudioTrack,
  removed: () => void,
) => {
  const { scopeId, messageId, group } = track;
  const identity = ownId(store.getState());
  if (!identity || !scopeId || !messageId) return;
  let index = -1;
  const exists = () => {
    const state = store.getState();
    if (identity !== ownId(state)) return false;
    const history =
      scopeId === identity
        ? state.messaggiSalvati.dati.messaggi
        : group
          ? state.gruppi.perGruppo[scopeId as GroupId]?.messaggi
          : state.conversazioni.perContatto[scopeId as TacitusId]?.messaggi;
    if (!history?.length) return false;
    if (history[index]?.id !== messageId) {
      index = history.findLastIndex(item => item.id === messageId);
    }
    const message = history[index];
    return (
      (track.kind === 'file' ? message?.file?.id : message?.vocale?.blobId) ===
      track.assetId
    );
  };
  if (!exists()) {
    removed();
    return;
  }
  return store.subscribe(() => {
    if (!exists()) removed();
  });
};

// Allow the full transfer lifetime used by the device sync coordinator. If an
// existing download owns the request, also notice when it disappears silently.
const AUDIO_SYNC_LIMIT_MS = 5 * 60_000;
const TRANSFER_CHECK_MS = 15_000;

const syncAudio = (
  track: ChatAudioTrack,
  store: AppStore | undefined,
  signal: AbortSignal,
) =>
  new Promise<Uint8Array | undefined>(resolve => {
    if (signal.aborted) {
      resolve(undefined);
      return;
    }
    const { kind, scopeId = 'voice', assetId } = track;
    const key = chiaveRevisioneAssetSync(kind, scopeId, assetId);
    const revisions = () => store?.getState().dispositivi?.assetSyncRevision;
    const before = revisions();
    let finished = false;
    let reading = false;
    let notified = false;
    let check: ReturnType<typeof setTimeout> | undefined;
    const deadline = setTimeout(() => finish(), AUDIO_SYNC_LIMIT_MS);
    // A voice can arrive via a synced copy in another chat. Observe revisions
    // only during a missing-asset request, never once per visible message.
    const unsubscribe = store?.subscribe(() => {
      const after = revisions();
      if (finished || notified || !after || after === before) return;
      if (
        after[key] !== before?.[key] ||
        (kind === 'voice' &&
          Object.keys(after).some(
            id =>
              id.startsWith('voice:') &&
              id.endsWith(':' + assetId) &&
              after[id] !== before?.[id],
          ))
      ) {
        notified = true;
        clearTimeout(check);
        void readCopy();
      }
    });
    const cancel = () => finish();
    const finish = (bytes?: Uint8Array) => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      clearTimeout(check);
      unsubscribe?.();
      signal.removeEventListener('abort', cancel);
      resolve(bytes);
    };
    const checkTransfer = () => {
      if (finished || notified) return;
      if (!store || !isSyncedAssetInFlight(kind, scopeId, assetId)) {
        finish();
        return;
      }
      check = setTimeout(checkTransfer, TRANSFER_CHECK_MS);
    };
    const readCopy = async () => {
      if (finished || reading) return;
      reading = true;
      const afterWrite = notified;
      try {
        finish(await track.read());
      } catch {
        reading = false;
        if (finished) return;
        if (afterWrite || !store) {
          finish();
        } else if (notified) {
          // The write completed during the unsuccessful, speculative read.
          void readCopy();
        } else {
          // An acknowledged request can still be waiting for the actual bytes.
          check = setTimeout(checkTransfer, TRANSFER_CHECK_MS);
        }
      }
    };
    signal.addEventListener('abort', cancel, { once: true });
    void requestMissingSyncedAsset(kind, scopeId, assetId).then(found => {
      // The cache may have been filled before the subscription started.
      if (found) void readCopy();
      else checkTransfer();
    }, checkTransfer);
  });

export const loadChatAudio = async (
  track: ChatAudioTrack,
  store: AppStore | undefined,
  signal: AbortSignal,
  onSync: () => void,
): Promise<Blob> => {
  let bytes: Uint8Array;
  try {
    bytes = await track.read();
  } catch (reason) {
    const linked =
      track.hasLinkedDevices ??
      (store?.getState().dispositivi?.dispositivi?.length ?? 0) > 1;
    if (signal.aborted || !linked) throw reason;
    onSync();
    const copy = await syncAudio(track, store, signal);
    if (!copy || signal.aborted) throw reason;
    bytes = copy;
  }
  if (signal.aborted) throw signal.reason;
  const prepared =
    track.kind === 'voice' && track.mimeType.startsWith('audio/webm')
      ? repairWebmAudioContainer(bytes, track.durationMs)
      : bytes;
  // Blob takes its own copy. Avoid another file-sized allocation beforehand.
  const data =
    prepared.buffer instanceof ArrayBuffer
      ? new Uint8Array(
          prepared.buffer,
          prepared.byteOffset,
          prepared.byteLength,
        )
      : new Uint8Array(prepared);
  return new Blob([data], { type: track.mimeType });
};

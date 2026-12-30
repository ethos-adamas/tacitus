import { connectSystemAudio } from '../../infrastructure/media/systemAudio';
import {
  notifyVoicePlayerStarted,
  registerActiveVoicePlayer,
  unregisterActiveVoicePlayer,
} from '../../infrastructure/media/voicePlaybackCoordinator';
import {
  decodeAudioBytesToWav,
  getAudioContextConstructor,
} from '../../infrastructure/media/voiceWav';
import { vocaleAscoltato } from '../store/eventi';
import type { AppStore } from '../store/rootReducer';
import {
  audioTrackKey,
  loadChatAudio,
  watchAudioMessage,
  type ChatAudioTrack,
} from './chatAudioSource';

type Playback = {
  key: string;
  track: ChatAudioTrack;
  status: 'idle' | 'loading' | 'syncing' | 'playing' | 'paused' | 'error';
  positionMs: number;
  durationMs: number;
  rate: number;
  error?: string;
  heard: boolean;
};

const mediaErrorName = (reason: unknown) =>
  typeof reason === 'object' && reason && 'name' in reason
    ? reason.name
    : undefined;

const playbackError = (
  reason: unknown,
  track: ChatAudioTrack,
  loaded: boolean,
) => {
  if (track.kind === 'file')
    return loaded
      ? 'Audio non riproducibile. Puoi scaricare il file.'
      : 'File audio non disponibile.';
  if (mediaErrorName(reason) === 'NotSupportedError')
    return 'Formato audio non supportato su questo dispositivo.';
  if (reason instanceof Error) {
    if (!loaded && reason.message.trim()) return reason.message;
  }
  return 'Impossibile riprodurre il messaggio vocale. Tocca per riprovare.';
};

// One transport per authenticated shell. Its snapshot mirrors browser playback,
// while decrypted media and outstanding work belong only to this element.
export const createChatAudio = (playerId: string, store?: AppStore) => {
  const listeners = new Map<string | undefined, Set<() => void>>();
  let audio: HTMLAudioElement;
  let active: Playback | undefined;
  let pending: AbortController | undefined;
  let unwatch: (() => void) | undefined;
  let system: ReturnType<typeof connectSystemAudio> | undefined;
  let ownedUrl: string | undefined;
  let voiceBlob: Blob | undefined;
  let usedFallback = false;
  let pendingSeek = false;

  const subscribe = (listener: () => void, key?: string) => {
    const observers = listeners.get(key) ?? new Set<() => void>();
    observers.add(listener);
    listeners.set(key, observers);
    return () => {
      observers.delete(listener);
      if (!observers.size) listeners.delete(key);
    };
  };
  const publish = (next: Playback | undefined) => {
    const row = next?.key ?? active?.key;
    active = next;
    listeners.get(undefined)?.forEach(listener => listener());
    if (row) listeners.get(row)?.forEach(listener => listener());
  };
  const update = (change: Partial<Playback>) => {
    if (active) publish({ ...active, ...change });
  };

  const releaseSystem = () => {
    system?.disconnect();
    system = undefined;
  };
  const releaseSource = () => {
    if (audio.hasAttribute('src')) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    if (ownedUrl) URL.revokeObjectURL(ownedUrl);
    ownedUrl = undefined;
    voiceBlob = undefined;
  };
  const close = () => {
    pending?.abort();
    pending = undefined;
    unwatch?.();
    unwatch = undefined;
    unregisterActiveVoicePlayer(playerId);
    releaseSystem();
    releaseSource();
    if (active) publish(undefined);
  };

  // An embedded voice control can replay its current source until unmount.
  // The shell closes the mini-player and releases it on completion instead.
  const rewind = () => {
    pending?.abort();
    releaseSystem();
    update({ status: 'idle', positionMs: 0 });
  };

  const seek = (ms: number) => {
    if (!active || !Number.isFinite(ms) || !active.durationMs) return;
    const positionMs = Math.round(Math.max(0, Math.min(ms, active.durationMs)));
    pendingSeek = !audio.hasAttribute('src') || audio.readyState < 1;
    if (!pendingSeek) audio.currentTime = positionMs / 1000;
    update(
      active.status === 'error'
        ? { positionMs, status: 'idle', error: undefined }
        : { positionMs },
    );
    system?.position();
  };
  const changeRate = (rate: number) => {
    audio.playbackRate = rate;
    update({ rate });
    system?.position();
  };
  const metadata = () => {
    if (!active || !audio.hasAttribute('src')) return;
    audio.playbackRate = active.rate;
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      update({ durationMs: Math.round(audio.duration * 1000) });
    }
    if (pendingSeek) seek(active.positionMs);
    system?.position();
  };
  const progress = () => {
    if (
      !active ||
      active.status === 'idle' ||
      !audio.hasAttribute('src') ||
      pendingSeek
    )
      return;
    const ms = Math.round(audio.currentTime * 1000);
    if (!Number.isFinite(ms) || ms === active.positionMs) return;
    update({ positionMs: Math.max(0, Math.min(ms, active.durationMs || ms)) });
  };
  const playing = () => {
    if (!active || !audio.hasAttribute('src') || active.status === 'playing')
      return;
    const { track, heard } = active;
    update({ status: 'playing', heard: true, error: undefined });
    system?.update(true);
    if (heard || !track.unheard || !track.messageId || !track.scopeId) return;
    store?.dispatch(
      vocaleAscoltato({
        scopeId: track.scopeId,
        messageId: track.messageId,
        group: !!track.group,
        blobId: track.assetId,
      }),
    );
  };

  const paused = () => {
    if (active?.status !== 'playing' || !audio.paused) return;
    update({ status: 'paused' });
    system?.update(false);
  };
  const pause = () => {
    if (!active || active.status === 'error' || active.status === 'idle')
      return;
    pending?.abort();
    audio.pause();
    update({ status: 'paused' });
    system?.update(false);
  };
  const interrupt = () => {
    pause();
    releaseSystem();
  };

  const fail = (reason: unknown) => {
    if (!active) return;
    pending?.abort();
    releaseSystem();
    const blocked = mediaErrorName(reason) === 'NotAllowedError';
    const error = blocked
      ? active.track.kind === 'voice'
        ? 'Riproduzione bloccata dal browser. Tocca per riprovare.'
        : 'Tocca di nuovo per avviare la riproduzione.'
      : playbackError(reason, active.track, audio.hasAttribute('src'));
    // Keep an already-decrypted source ready for the next direct user gesture.
    if (!blocked) releaseSource();
    update({ status: 'error', error });
  };

  const assignBlob = (blob: Blob) => {
    ownedUrl = URL.createObjectURL(blob);
    audio.src = ownedUrl;
  };

  const play = async () => {
    if (!active || active.status === 'playing') return;
    notifyVoicePlayerStarted(playerId);
    pending?.abort();
    pending = new AbortController();
    const { signal } = pending;
    const { track } = active;
    const replay = active.status === 'idle' ? audio.getAttribute('src') : null;
    update({ status: 'loading', error: undefined });
    try {
      if (replay) {
        // Restart the WebM decoder without another read from encrypted storage.
        pendingSeek = active.positionMs > 0;
        audio.src = replay;
        audio.load();
      } else if (!audio.hasAttribute('src')) {
        pendingSeek = active.positionMs > 0;
        usedFallback = false;
        if (track.localBlobUrl) {
          audio.src = track.localBlobUrl;
        } else {
          const blob = await loadChatAudio(track, store, signal, () =>
            update({ status: 'syncing' }),
          );
          if (signal.aborted) return;
          if (track.kind === 'voice') voiceBlob = blob;
          assignBlob(blob);
        }
      }
      audio.playbackRate = active.rate;
      system ??= connectSystemAudio(audio, {
        play,
        pause,
        stop: close,
        seek: seconds => seek(seconds * 1000),
      });
      await audio.play();
      if (!signal.aborted) playing();
    } catch (reason) {
      if (!signal.aborted) fail(reason);
    }
  };

  const mediaError = async () => {
    if (!active || !audio.hasAttribute('src')) return;
    const decoder = getAudioContextConstructor();
    if (active.track.kind !== 'voice' || usedFallback || !decoder) {
      fail(audio.error);
      return;
    }

    // Some mobile codecs only decode the WebM through Web Audio. Convert once
    // and still play via the same native element so background controls work.
    usedFallback = true;
    pending?.abort();
    pending = new AbortController();
    const { signal } = pending;
    const original = voiceBlob;
    const url = audio.src;
    releaseSource();
    update({ status: 'loading' });
    try {
      const source = original ?? (await fetch(url, { signal }));
      const bytes = await source.arrayBuffer();
      if (signal.aborted) return;
      const wav = await decodeAudioBytesToWav(new Uint8Array(bytes), decoder);
      if (signal.aborted) return;
      assignBlob(wav);
      pendingSeek = active.positionMs > 0;
      void play();
    } catch (reason) {
      if (!signal.aborted) fail(reason);
    }
  };

  const start = (track: ChatAudioTrack, positionMs = 0, rate = 1) => {
    close();
    registerActiveVoicePlayer(playerId, interrupt);
    publish({
      key: audioTrackKey(track),
      track,
      status: 'loading',
      positionMs,
      durationMs: track.durationMs,
      rate,
      heard: false,
    });
    if (store) unwatch = watchAudioMessage(store, track, close);
    void play();
  };
  const toggle = () => {
    if (active?.status === 'playing') pause();
    else if (
      active?.status === 'paused' ||
      active?.status === 'error' ||
      active?.status === 'idle'
    )
      void play();
  };

  const attach = (element: HTMLAudioElement | null) => {
    if (!element) return;
    audio = element;
    const events = {
      loadedmetadata: metadata,
      durationchange: metadata,
      timeupdate: progress,
      playing,
      pause: paused,
      error: mediaError,
    };
    for (const [type, handler] of Object.entries(events))
      audio.addEventListener(type, handler);
    return () => {
      for (const [type, handler] of Object.entries(events))
        element.removeEventListener(type, handler);
      close();
    };
  };
  const snapshot = () => active;
  return {
    attach,
    start,
    toggle,
    seek,
    changeRate,
    close,
    rewind,
    subscribe,
    snapshot,
  };
};

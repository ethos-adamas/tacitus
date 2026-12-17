import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Loader2, Pause, Play, RotateCcw } from 'lucide-react';
import { ReactReduxContext } from 'react-redux';
import { chiaveRevisioneAssetSync } from '../../application/store/dispositiviSlice';
import type { MessaggioVocale } from '../../domain/messaggi';
import {
  isSyncedAssetInFlight,
  requestMissingSyncedAsset,
} from '../../infrastructure/media/assetSyncBridge';
import {
  notifyVoicePlayerStarted,
  notifyVoicePlayerStopped,
  registerActiveVoicePlayer,
  unregisterActiveVoicePlayer,
} from '../../infrastructure/media/voicePlaybackCoordinator';
import { formatVoiceDuration } from '../../infrastructure/media/voiceRecorder';
import { repairWebmAudioContainer } from '../../infrastructure/media/voiceWebmRepair';
import { Button } from '../kit/Button';

const PLAYBACK_RATES = [1, 1.5, 2] as const;
const KEYBOARD_SEEK_STEP_MS = 5_000;
const DEFAULT_VOICE_SYNC_SCOPE = 'voice';
const DEFAULT_PLAYBACK_ERROR_MESSAGE =
  'Impossibile riprodurre il messaggio vocale. Tocca per riprovare.';
const EMPTY_SUBSCRIBE = () => () => {};
const ZERO_SNAPSHOT = () => 0;
const FALSE_SNAPSHOT = () => false;

type AudioDecoderContextLike = {
  decodeAudioData: (audioData: ArrayBuffer) => Promise<AudioBuffer>;
  close: () => Promise<void> | void;
  readonly state?: string;
};

type AudioContextConstructorLike = new () => AudioDecoderContextLike;

const getAudioContextConstructor = ():
  AudioContextConstructorLike | undefined => {
  const AudioCtx =
    globalThis.AudioContext ??
    (
      globalThis as unknown as {
        webkitAudioContext?: AudioContextConstructorLike;
      }
    ).webkitAudioContext;
  return typeof AudioCtx === 'function'
    ? (AudioCtx as unknown as AudioContextConstructorLike)
    : undefined;
};

const isDomExceptionLike = (
  error: unknown,
): error is { name: string; message?: string } => {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return true;
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    typeof error.name === 'string'
  ) {
    return (
      error.name === 'NotAllowedError' ||
      error.name === 'NotSupportedError' ||
      error.name === 'AbortError' ||
      error.name === 'InvalidStateError' ||
      error.name === 'NetworkError' ||
      error.name === 'EncodingError'
    );
  }
  return false;
};

const mapVoicePlaybackError = (error: unknown): string => {
  if (isDomExceptionLike(error)) {
    switch (error.name) {
      case 'NotAllowedError':
        return 'Riproduzione bloccata dal browser. Tocca per riprovare.';
      case 'NotSupportedError':
        return 'Formato audio non supportato su questo dispositivo.';
      default:
        return DEFAULT_PLAYBACK_ERROR_MESSAGE;
    }
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return DEFAULT_PLAYBACK_ERROR_MESSAGE;
};

const resetAudioElementSource = (audio: HTMLAudioElement | null): void => {
  if (!audio) return;
  if (!audio.paused) {
    audio.pause();
  }
  const hadSrc = audio.hasAttribute('src') || audio.src !== '';
  audio.removeAttribute('src');
  if ((hadSrc || audio.error !== null) && typeof audio.load === 'function') {
    try {
      audio.load();
    } catch {
      // Ignore media reset errors on detached or stubbed elements.
    }
  }
};

const clampNumber = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const writeWavAscii = (view: DataView, offset: number, text: string): void => {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
};

const encodePcmWav = (audioBuffer: AudioBuffer): Uint8Array<ArrayBuffer> => {
  const numChannels = Math.max(1, audioBuffer.numberOfChannels);
  const sampleRate = Math.max(8_000, Math.round(audioBuffer.sampleRate));
  const frameCount = Math.max(0, audioBuffer.length);
  const bitsPerSample = 16;
  const blockAlign = numChannels * 2;
  const byteRate = sampleRate * blockAlign;
  const dataSize = frameCount * blockAlign;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeWavAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeWavAscii(view, 8, 'WAVE');
  writeWavAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeWavAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const channels = Array.from({ length: numChannels }, (_, index) =>
    audioBuffer.getChannelData(index),
  );
  let writeOffset = 44;
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      const sample = clampNumber(channels[ch][frame] ?? 0, -1, 1);
      const pcm =
        sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      view.setInt16(writeOffset, pcm, true);
      writeOffset += 2;
    }
  }

  return new Uint8Array(buffer);
};

const decodeAudioBytesToWavUrl = async (
  bytes: Uint8Array,
  AudioCtx: AudioContextConstructorLike,
): Promise<string> => {
  const context = new AudioCtx();
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const decoded = await context.decodeAudioData(copy.buffer);
    const wavBytes = encodePcmWav(decoded);
    return URL.createObjectURL(new Blob([wavBytes], { type: 'audio/wav' }));
  } finally {
    if (context.state !== 'closed') {
      try {
        const closeResult = context.close();
        if (closeResult && typeof closeResult.catch === 'function') {
          void closeResult.catch(() => undefined);
        }
      } catch {
        // Ignore close errors on temporary AudioContext.
      }
    }
  }
};

const useOptionalVoiceSync = (
  scopeId: string,
  blobId: string,
): { hasLinkedDevices: boolean; syncRevision: number } => {
  const reduxContext = useContext(ReactReduxContext);
  const store = reduxContext?.store;
  const exactKey = chiaveRevisioneAssetSync('voice', scopeId, blobId);

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      store ? store.subscribe(onStoreChange) : EMPTY_SUBSCRIBE(),
    [store],
  );
  const getRevision = useCallback((): number => {
    if (!store) return 0;
    const state = store.getState() as {
      dispositivi?: { assetSyncRevision?: Record<string, number> };
    };
    const revisions = state.dispositivi?.assetSyncRevision;
    if (!revisions) return 0;
    let total = revisions[exactKey] ?? 0;
    const suffix = `:${blobId}`;
    for (const [key, value] of Object.entries(revisions)) {
      if (
        key !== exactKey &&
        key.startsWith('voice:') &&
        key.endsWith(suffix)
      ) {
        total += value;
      }
    }
    return total;
  }, [blobId, exactKey, store]);
  const getHasLinkedDevices = useCallback((): boolean => {
    if (!store) return false;
    const state = store.getState() as {
      dispositivi?: { dispositivi?: readonly unknown[] };
    };
    return (state.dispositivi?.dispositivi?.length ?? 0) > 1;
  }, [store]);

  const syncRevision = useSyncExternalStore(
    subscribe,
    getRevision,
    ZERO_SNAPSHOT,
  );
  const hasLinkedDevices = useSyncExternalStore(
    subscribe,
    getHasLinkedDevices,
    FALSE_SNAPSHOT,
  );
  return { hasLinkedDevices, syncRevision };
};

export type VoiceMessagePlayerProps = {
  vocale: MessaggioVocale;
  direction: 'inviato' | 'ricevuto';
  scopeId?: string;
  localBlobUrl?: string;
  loadAudioBytes: (vocale: MessaggioVocale) => Promise<Uint8Array>;
};

type PlaybackStatus =
  'idle' | 'loading' | 'syncing' | 'playing' | 'paused' | 'error';

const formatPlaybackRate = (rate: (typeof PLAYBACK_RATES)[number]): string =>
  `${rate}x`;

export const VoiceMessagePlayer = ({
  direction,
  loadAudioBytes,
  localBlobUrl,
  scopeId,
  vocale,
}: VoiceMessagePlayerProps) => {
  const playerId = useId();
  const effectiveScopeId = scopeId ?? DEFAULT_VOICE_SYNC_SCOPE;
  const { hasLinkedDevices, syncRevision } = useOptionalVoiceSync(
    effectiveScopeId,
    vocale.blobId,
  );
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveformRef = useRef<HTMLDivElement | null>(null);
  const ownedObjectUrlRef = useRef<string | undefined>(undefined);
  const loadedSourceRef = useRef<string | undefined>(undefined);
  const decryptedBytesRef = useRef<Uint8Array | undefined>(undefined);
  const decodedFallbackUsedRef = useRef(false);
  const endedNeedsResetRef = useRef(false);
  const loadTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const pendingSeekMsRef = useRef<number | undefined>(undefined);
  const draggingPointerIdRef = useRef<number | undefined>(undefined);
  const playbackRateRef = useRef<(typeof PLAYBACK_RATES)[number]>(1);
  const loadAudioBytesRef = useRef(loadAudioBytes);
  const requestedBlobIdRef = useRef<string | undefined>(undefined);
  const pendingPlayAfterSyncRef = useRef(false);
  const currentBlobIdRef = useRef(vocale.blobId);
  const syncRevisionRef = useRef(syncRevision);
  const lastHandledRevisionRef = useRef(syncRevision);

  const [status, setStatus] = useState<PlaybackStatus>('idle');
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [durationMs, setDurationMs] = useState(vocale.durationMs);
  const [playbackRateIndex, setPlaybackRateIndex] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | undefined>(
    undefined,
  );
  const [prevBlobId, setPrevBlobId] = useState(vocale.blobId);
  const [prevSyncRevision, setPrevSyncRevision] = useState(syncRevision);

  if (prevBlobId !== vocale.blobId) {
    setPrevBlobId(vocale.blobId);
    setPrevSyncRevision(syncRevision);
    setStatus('idle');
    setCurrentTimeMs(0);
    setDurationMs(vocale.durationMs);
    setErrorMessage(undefined);
  } else if (prevSyncRevision !== syncRevision) {
    setPrevSyncRevision(syncRevision);
    setErrorMessage(undefined);
    if (status === 'syncing' || status === 'error') {
      setStatus('idle');
    }
  }

  const playbackRate = PLAYBACK_RATES[playbackRateIndex];

  useEffect(() => {
    currentBlobIdRef.current = vocale.blobId;
  }, [vocale.blobId]);

  useEffect(() => {
    syncRevisionRef.current = syncRevision;
  }, [syncRevision]);

  useEffect(() => {
    loadAudioBytesRef.current = loadAudioBytes;
  }, [loadAudioBytes]);

  useEffect(() => {
    playbackRateRef.current = playbackRate;
  }, [playbackRate]);

  const revokeOwnedObjectUrl = useCallback(() => {
    const owned = ownedObjectUrlRef.current;
    ownedObjectUrlRef.current = undefined;
    if (owned) {
      URL.revokeObjectURL(owned);
    }
  }, []);

  const pauseFromCoordinator = useCallback(() => {
    const audio = audioRef.current;
    if (audio && !audio.paused) {
      audio.pause();
    }
    if (mountedRef.current) {
      setStatus(current => (current === 'playing' ? 'paused' : current));
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const audio = audioRef.current;
    registerActiveVoicePlayer(playerId, pauseFromCoordinator);
    return () => {
      mountedRef.current = false;
      loadTokenRef.current += 1;
      endedNeedsResetRef.current = false;
      decryptedBytesRef.current = undefined;
      unregisterActiveVoicePlayer(playerId);
      resetAudioElementSource(audio);
      loadedSourceRef.current = undefined;
      revokeOwnedObjectUrl();
    };
  }, [pauseFromCoordinator, playerId, revokeOwnedObjectUrl]);

  useEffect(() => {
    loadTokenRef.current += 1;
    pendingSeekMsRef.current = undefined;
    endedNeedsResetRef.current = false;
    decodedFallbackUsedRef.current = false;
    decryptedBytesRef.current = undefined;
    requestedBlobIdRef.current = undefined;
    pendingPlayAfterSyncRef.current = false;
    lastHandledRevisionRef.current = syncRevisionRef.current;
    const audio = audioRef.current;
    if (audio && loadedSourceRef.current) {
      resetAudioElementSource(audio);
    }
    loadedSourceRef.current = undefined;
    revokeOwnedObjectUrl();
    notifyVoicePlayerStopped(playerId);
  }, [playerId, revokeOwnedObjectUrl, vocale.blobId]);

  const effectiveDurationMs = Math.max(1, durationMs || vocale.durationMs);

  const applySeekMs = useCallback(
    (targetMs: number) => {
      const clamped = Math.round(clampNumber(targetMs, 0, effectiveDurationMs));
      setCurrentTimeMs(clamped);
      setErrorMessage(undefined);
      setStatus(current => (current === 'error' ? 'idle' : current));
      const audio = audioRef.current;
      if (
        audio &&
        loadedSourceRef.current &&
        audio.readyState >= 1 &&
        !audio.error &&
        !endedNeedsResetRef.current
      ) {
        const targetSeconds =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? clampNumber(clamped / 1_000, 0, audio.duration)
            : clamped / 1_000;
        audio.currentTime = targetSeconds;
        pendingSeekMsRef.current = undefined;
      } else {
        pendingSeekMsRef.current = clamped;
      }
    },
    [effectiveDurationMs],
  );

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const track = waveformRef.current;
      if (!track) return;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = clampNumber((clientX - rect.left) / rect.width, 0, 1);
      applySeekMs(ratio * effectiveDurationMs);
    },
    [applySeekMs, effectiveDurationMs],
  );

  const ensureAudioSource = useCallback(
    async (token: number): Promise<string> => {
      if (loadedSourceRef.current) {
        return loadedSourceRef.current;
      }
      if (localBlobUrl) {
        loadedSourceRef.current = localBlobUrl;
        return localBlobUrl;
      }
      const bytes = await loadAudioBytesRef.current(vocale);
      if (!mountedRef.current || loadTokenRef.current !== token) {
        throw new DOMException('Riproduzione annullata.', 'AbortError');
      }
      const preparedBytes = vocale.mimeType.startsWith('audio/webm')
        ? repairWebmAudioContainer(bytes, vocale.durationMs)
        : bytes;
      const copy = new Uint8Array(preparedBytes.byteLength);
      copy.set(preparedBytes);
      decryptedBytesRef.current = copy;
      const objectUrl = URL.createObjectURL(
        new Blob([copy], { type: vocale.mimeType }),
      );
      revokeOwnedObjectUrl();
      ownedObjectUrlRef.current = objectUrl;
      loadedSourceRef.current = objectUrl;
      return objectUrl;
    },
    [localBlobUrl, revokeOwnedObjectUrl, vocale],
  );

  const startPlayback = useCallback(
    async (allowSyncRequest: boolean) => {
      const audio = audioRef.current;
      if (!audio) return;

      const token = ++loadTokenRef.current;
      setErrorMessage(undefined);

      const hasMediaError = audio.error !== null;
      const needsEndedReload = endedNeedsResetRef.current || audio.ended;
      endedNeedsResetRef.current = false;

      if (hasMediaError) {
        loadedSourceRef.current = undefined;
        revokeOwnedObjectUrl();
        resetAudioElementSource(audio);
      }

      const needsLoad = !loadedSourceRef.current;
      if (needsLoad) {
        setStatus('loading');
      }

      let sourceAcquired = false;
      try {
        const sourceUrl = await ensureAudioSource(token);
        if (!mountedRef.current || loadTokenRef.current !== token) return;
        sourceAcquired = true;

        const sourceChanged = audio.src !== sourceUrl;
        if (sourceChanged) {
          audio.src = sourceUrl;
        }
        let reloaded = sourceChanged;
        if (needsEndedReload && !hasMediaError) {
          audio.src = sourceUrl;
          if (typeof audio.load === 'function') {
            audio.load();
          }
          reloaded = true;
        }
        audio.playbackRate = playbackRateRef.current;
        if (
          pendingSeekMsRef.current !== undefined &&
          !reloaded &&
          audio.readyState >= 1
        ) {
          const targetSeconds =
            Number.isFinite(audio.duration) && audio.duration > 0
              ? clampNumber(pendingSeekMsRef.current / 1_000, 0, audio.duration)
              : pendingSeekMsRef.current / 1_000;
          audio.currentTime = targetSeconds;
          pendingSeekMsRef.current = undefined;
        }
        notifyVoicePlayerStarted(playerId);
        await audio.play();
        if (mountedRef.current && loadTokenRef.current === token) {
          setStatus('playing');
        }
      } catch (error) {
        const isAbortError =
          isDomExceptionLike(error) && error.name === 'AbortError';
        if (
          isAbortError &&
          (!mountedRef.current || loadTokenRef.current !== token)
        ) {
          return;
        }
        notifyVoicePlayerStopped(playerId);
        if (!mountedRef.current || loadTokenRef.current !== token) return;

        const isNotAllowedError =
          isDomExceptionLike(error) && error.name === 'NotAllowedError';
        if (sourceAcquired && !isNotAllowedError) {
          loadedSourceRef.current = undefined;
          endedNeedsResetRef.current = false;
          revokeOwnedObjectUrl();
          resetAudioElementSource(audio);
        }

        const message = mapVoicePlaybackError(error);
        if (
          !sourceAcquired &&
          allowSyncRequest &&
          hasLinkedDevices &&
          requestedBlobIdRef.current !== vocale.blobId
        ) {
          requestedBlobIdRef.current = vocale.blobId;
          pendingPlayAfterSyncRef.current = true;
          const revBefore = syncRevisionRef.current;
          setErrorMessage(undefined);
          setStatus('syncing');
          try {
            const requested = await requestMissingSyncedAsset(
              'voice',
              effectiveScopeId,
              vocale.blobId,
            );
            if (
              !mountedRef.current ||
              currentBlobIdRef.current !== vocale.blobId ||
              syncRevisionRef.current > revBefore
            ) {
              return;
            }
            if (
              !requested &&
              !isSyncedAssetInFlight('voice', effectiveScopeId, vocale.blobId)
            ) {
              pendingPlayAfterSyncRef.current = false;
              setErrorMessage(message);
              setStatus('error');
            }
          } catch {
            if (
              !mountedRef.current ||
              currentBlobIdRef.current !== vocale.blobId ||
              syncRevisionRef.current > revBefore
            ) {
              return;
            }
            pendingPlayAfterSyncRef.current = false;
            setErrorMessage(message);
            setStatus('error');
          }
          return;
        }
        if (
          !sourceAcquired &&
          hasLinkedDevices &&
          isSyncedAssetInFlight('voice', effectiveScopeId, vocale.blobId)
        ) {
          pendingPlayAfterSyncRef.current = true;
          setErrorMessage(undefined);
          setStatus('syncing');
          return;
        }
        setErrorMessage(message);
        setStatus('error');
      }
    },
    [
      effectiveScopeId,
      ensureAudioSource,
      hasLinkedDevices,
      playerId,
      revokeOwnedObjectUrl,
      vocale.blobId,
    ],
  );

  useEffect(() => {
    if (syncRevision <= lastHandledRevisionRef.current) return;
    lastHandledRevisionRef.current = syncRevision;
    if (pendingPlayAfterSyncRef.current) {
      pendingPlayAfterSyncRef.current = false;
      void startPlayback(false);
    }
  }, [startPlayback, syncRevision]);

  const handleTogglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || status === 'loading' || status === 'syncing') return;

    if (status === 'playing') {
      audio.pause();
      notifyVoicePlayerStopped(playerId);
      setStatus('paused');
      return;
    }

    await startPlayback(true);
  };

  const handleCyclePlaybackRate = () => {
    const nextIndex = (playbackRateIndex + 1) % PLAYBACK_RATES.length;
    const nextRate = PLAYBACK_RATES[nextIndex];
    setPlaybackRateIndex(nextIndex);
    if (audioRef.current) {
      audioRef.current.playbackRate = nextRate;
    }
  };

  const handleDurationChange = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      setDurationMs(Math.round(audio.duration * 1_000));
    }
  };

  const handleLoadedMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = playbackRateRef.current;
    const hasFiniteDuration =
      Number.isFinite(audio.duration) && audio.duration > 0;
    if (hasFiniteDuration) {
      setDurationMs(Math.round(audio.duration * 1_000));
    }
    if (
      pendingSeekMsRef.current !== undefined &&
      !audio.error &&
      !endedNeedsResetRef.current
    ) {
      const targetSeconds = hasFiniteDuration
        ? clampNumber(pendingSeekMsRef.current / 1_000, 0, audio.duration)
        : pendingSeekMsRef.current / 1_000;
      audio.currentTime = targetSeconds;
      setCurrentTimeMs(Math.round(targetSeconds * 1_000));
      pendingSeekMsRef.current = undefined;
    }
  };

  const handleTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio || endedNeedsResetRef.current) return;
    const nextMs = Math.round(
      clampNumber(audio.currentTime * 1_000, 0, effectiveDurationMs),
    );
    setCurrentTimeMs(nextMs);
  };

  const handleAudioPause = () => {
    notifyVoicePlayerStopped(playerId);
    setStatus(current => (current === 'playing' ? 'paused' : current));
  };

  const handleAudioEnded = () => {
    endedNeedsResetRef.current = true;
    notifyVoicePlayerStopped(playerId);
    setCurrentTimeMs(0);
    setStatus('idle');
  };

  const handleAudioError = () => {
    if (!loadedSourceRef.current) return;
    const audio = audioRef.current;
    const token = ++loadTokenRef.current;
    notifyVoicePlayerStopped(playerId);
    loadedSourceRef.current = undefined;
    endedNeedsResetRef.current = false;
    revokeOwnedObjectUrl();
    resetAudioElementSource(audio);

    const AudioCtx = getAudioContextConstructor();
    if (!decodedFallbackUsedRef.current && AudioCtx && audio) {
      decodedFallbackUsedRef.current = true;
      setErrorMessage(undefined);
      setStatus('loading');
      void (async () => {
        try {
          let sourceBytes = decryptedBytesRef.current;
          decryptedBytesRef.current = undefined;
          if (!sourceBytes) {
            if (localBlobUrl) {
              const response = await fetch(localBlobUrl);
              sourceBytes = new Uint8Array(await response.arrayBuffer());
            } else {
              sourceBytes = await loadAudioBytesRef.current(vocale);
            }
          }
          if (!mountedRef.current || loadTokenRef.current !== token) return;
          const wavUrl = await decodeAudioBytesToWavUrl(sourceBytes, AudioCtx);
          if (!mountedRef.current || loadTokenRef.current !== token) {
            URL.revokeObjectURL(wavUrl);
            return;
          }
          revokeOwnedObjectUrl();
          ownedObjectUrlRef.current = wavUrl;
          loadedSourceRef.current = wavUrl;
          audio.src = wavUrl;
          if (typeof audio.load === 'function') {
            audio.load();
          }
          audio.playbackRate = playbackRateRef.current;
          notifyVoicePlayerStarted(playerId);
          await audio.play();
          if (mountedRef.current && loadTokenRef.current === token) {
            setStatus('playing');
          }
        } catch (error) {
          notifyVoicePlayerStopped(playerId);
          if (!mountedRef.current || loadTokenRef.current !== token) return;
          loadedSourceRef.current = undefined;
          endedNeedsResetRef.current = false;
          revokeOwnedObjectUrl();
          resetAudioElementSource(audio);
          setErrorMessage(mapVoicePlaybackError(error));
          setStatus('error');
        }
      })();
      return;
    }

    setErrorMessage(DEFAULT_PLAYBACK_ERROR_MESSAGE);
    setStatus('error');
  };

  const handleWaveformPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    draggingPointerIdRef.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic pointer capture failures.
    }
    seekFromClientX(event.clientX);
  };

  const handleWaveformPointerMove = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (draggingPointerIdRef.current !== event.pointerId) return;
    seekFromClientX(event.clientX);
  };

  const handleWaveformPointerUp = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (draggingPointerIdRef.current !== event.pointerId) return;
    draggingPointerIdRef.current = undefined;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic release failures.
    }
  };

  const handleWaveformPointerCancel = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (draggingPointerIdRef.current !== event.pointerId) return;
    draggingPointerIdRef.current = undefined;
  };

  const handleWaveformKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      applySeekMs(currentTimeMs - KEYBOARD_SEEK_STEP_MS);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      applySeekMs(currentTimeMs + KEYBOARD_SEEK_STEP_MS);
    } else if (event.key === 'Home') {
      event.preventDefault();
      applySeekMs(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      applySeekMs(effectiveDurationMs);
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      void handleTogglePlay();
    }
  };

  const isPlaying = status === 'playing';
  const isSyncing = status === 'syncing';
  const isError = status === 'error';
  const isLoading = status === 'loading' || isSyncing;
  const playButtonLabel = isPlaying
    ? 'Metti in pausa messaggio vocale'
    : isError
      ? 'Riprova a riprodurre il messaggio vocale'
      : 'Riproduci messaggio vocale';
  const playButtonTitle = isError ? 'Riprova' : undefined;
  const bars = vocale.waveform.length > 0 ? vocale.waveform : [0];
  const progress = clampNumber(currentTimeMs / effectiveDurationMs, 0, 1);
  const playerClassName =
    direction === 'inviato' ? 'voice-player outgoing' : 'voice-player incoming';

  return (
    <div className={playerClassName} data-state={status}>
      <audio
        ref={audioRef}
        preload="none"
        onLoadedMetadata={handleLoadedMetadata}
        onDurationChange={handleDurationChange}
        onTimeUpdate={handleTimeUpdate}
        onPause={handleAudioPause}
        onEnded={handleAudioEnded}
        onError={handleAudioError}
      />
      <Button
        type="button"
        variant="primary"
        className="voice-player-play"
        disabled={isLoading}
        aria-label={playButtonLabel}
        title={playButtonTitle}
        onClick={handleTogglePlay}>
        {isLoading ? (
          <Loader2 size={18} className="voice-spinner" aria-hidden="true" />
        ) : isPlaying ? (
          <Pause size={18} aria-hidden="true" />
        ) : isError ? (
          <RotateCcw size={18} aria-hidden="true" />
        ) : (
          <Play size={18} aria-hidden="true" />
        )}
      </Button>
      <div className="voice-player-body">
        <div
          ref={waveformRef}
          className="voice-player-waveform"
          role="slider"
          tabIndex={0}
          aria-label="Posizione messaggio vocale"
          aria-valuemin={0}
          aria-valuemax={effectiveDurationMs}
          aria-valuenow={Math.round(currentTimeMs)}
          aria-valuetext={`${formatVoiceDuration(currentTimeMs)} di ${formatVoiceDuration(effectiveDurationMs)}`}
          onPointerDown={handleWaveformPointerDown}
          onPointerMove={handleWaveformPointerMove}
          onPointerUp={handleWaveformPointerUp}
          onPointerCancel={handleWaveformPointerCancel}
          onKeyDown={handleWaveformKeyDown}>
          {bars.map((peak, index) => {
            const clampedPeak = clampNumber(Math.round(peak), 0, 100);
            const heightPercent = Math.round(14 + (clampedPeak / 100) * 86);
            const barPosition = (index + 0.5) / bars.length;
            const played = progress > 0 && barPosition <= progress;
            return (
              <span
                key={index}
                className="voice-player-bar"
                data-played={played ? 'true' : 'false'}
                style={{ height: `${heightPercent}%` }}
              />
            );
          })}
        </div>
        <div className="voice-player-footer">
          <span className="voice-player-time">
            {formatVoiceDuration(currentTimeMs)} /{' '}
            {formatVoiceDuration(effectiveDurationMs)}
          </span>
          <Button
            type="button"
            variant="ghost"
            className="voice-player-speed"
            aria-label="Velocità di riproduzione"
            onClick={handleCyclePlaybackRate}>
            {formatPlaybackRate(playbackRate)}
          </Button>
        </div>
        {isSyncing && (
          <small className="voice-player-sync" role="status">
            Sincronizzazione vocale…
          </small>
        )}
        {!isSyncing && errorMessage && (
          <small className="voice-player-error" role="alert">
            {errorMessage}
          </small>
        )}
      </div>
    </div>
  );
};

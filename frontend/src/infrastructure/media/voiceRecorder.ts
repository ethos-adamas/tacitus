import {
  isValidVoiceMimeType,
  MAX_VOICE_DURATION_MS,
} from '../../domain/messaggi';
import { repairWebmAudioContainer } from './voiceWebmRepair';

export const VOICE_RECORDER_BITRATE = 32_000;
export const VOICE_LEVEL_SAMPLE_INTERVAL_MS = 40;
export const DEFAULT_WAVEFORM_BARS = 48;

export const formatVoiceDuration = (durationMs: number): string => {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

export const VOICE_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
] as const;

export type RecordedVoiceClip = {
  bytes: Uint8Array;
  mimeType: string;
  durationMs: number;
  waveform: number[];
};

export type VoiceRecordingCallbacks = {
  onLevel: (level0to100: number) => void;
  onElapsedMs: (ms: number) => void;
  onAutoStop?: (result: RecordedVoiceClip) => void;
  onError?: (message: string) => void;
};

export type VoiceRecordingSession = {
  stop: () => Promise<RecordedVoiceClip>;
  cancel: () => void;
};

export type MediaRecorderLike = {
  readonly state: string;
  readonly mimeType?: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
  start: (timeslice?: number) => void;
  stop: () => void;
};

export type AnalyserNodeLike = {
  fftSize: number;
  readonly frequencyBinCount: number;
  getByteTimeDomainData?: (array: Uint8Array<ArrayBuffer>) => void;
  getFloatTimeDomainData?: (array: Float32Array<ArrayBuffer>) => void;
};

export type AudioContextLike = {
  createMediaStreamSource: (stream: MediaStream) => {
    connect: (node: AnalyserNodeLike) => void;
    disconnect?: () => void;
  };
  createAnalyser: () => AnalyserNodeLike;
  close: () => Promise<void> | void;
  readonly state?: string;
};

export type VoiceRecorderEnvironment = {
  isSecureContext?: boolean;
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'>;
  isTypeSupported?: (mimeType: string) => boolean;
  createMediaRecorder?: (
    stream: MediaStream,
    options: MediaRecorderOptions,
  ) => MediaRecorderLike;
  createAudioContext?: () => AudioContextLike | undefined;
  now?: () => number;
  setInterval?: typeof globalThis.setInterval;
  clearInterval?: typeof globalThis.clearInterval;
  setTimeout?: typeof globalThis.setTimeout;
  clearTimeout?: typeof globalThis.clearTimeout;
  maxDurationMs?: number;
};

export const pickSupportedVoiceMimeType = (
  isTypeSupported?: (mimeType: string) => boolean,
): string => {
  const checker =
    isTypeSupported ??
    (typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.isTypeSupported === 'function'
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : undefined);

  if (checker) {
    for (const candidate of VOICE_MIME_CANDIDATES) {
      try {
        if (checker(candidate)) {
          return candidate;
        }
      } catch {
        // Continue probing remaining MIME candidates.
      }
    }
  }
  return 'audio/webm';
};

const clampLevelInt = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 100) return 100;
  const rounded = Math.round(value);
  return rounded === 0 ? 0 : rounded;
};

export const normalizeWaveformPeaks = (
  samples: readonly number[],
  targetBars = DEFAULT_WAVEFORM_BARS,
): number[] => {
  const bars = Math.max(
    1,
    Math.min(
      DEFAULT_WAVEFORM_BARS,
      Number.isFinite(targetBars)
        ? Math.floor(targetBars)
        : DEFAULT_WAVEFORM_BARS,
    ),
  );
  if (samples.length === 0) {
    return new Array<number>(bars).fill(0);
  }

  let maxSample = 0;
  const sanitized = new Array<number>(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const raw = samples[i];
    const clean = Number.isFinite(raw) && raw > 0 ? raw : 0;
    sanitized[i] = clean;
    if (clean > maxSample) maxSample = clean;
  }

  const scale = maxSample > 0 && maxSample <= 1 ? 100 : 1;
  const scaled =
    scale === 1 ? sanitized : sanitized.map(value => value * scale);

  if (scaled.length === bars) {
    return scaled.map(clampLevelInt);
  }

  if (scaled.length > bars) {
    const result = new Array<number>(bars);
    const bucketSize = scaled.length / bars;
    for (let i = 0; i < bars; i += 1) {
      const start = Math.floor(i * bucketSize);
      const end = Math.max(start + 1, Math.floor((i + 1) * bucketSize));
      let peak = 0;
      for (let j = start; j < end && j < scaled.length; j += 1) {
        if (scaled[j] > peak) peak = scaled[j];
      }
      result[i] = clampLevelInt(peak);
    }
    return result;
  }

  const result = new Array<number>(bars);
  if (scaled.length === 1) {
    result.fill(clampLevelInt(scaled[0]));
    return result;
  }
  const lastIndex = scaled.length - 1;
  for (let i = 0; i < bars; i += 1) {
    const pos = (i / (bars - 1)) * lastIndex;
    const low = Math.floor(pos);
    const high = Math.min(lastIndex, Math.ceil(pos));
    const frac = pos - low;
    const interpolated = scaled[low] * (1 - frac) + scaled[high] * frac;
    result[i] = clampLevelInt(interpolated);
  }
  return result;
};

const computePerceptualLevel = (rms0To1: number): number => {
  if (!Number.isFinite(rms0To1) || rms0To1 <= 0.002) return 0;
  const boosted = Math.min(1, rms0To1 * 3.5);
  return clampLevelInt(Math.pow(boosted, 0.72) * 100);
};

const readAnalyserRms = (
  analyser: AnalyserNodeLike,
  byteBuffer: Uint8Array<ArrayBuffer>,
  floatBuffer: Float32Array<ArrayBuffer>,
): number => {
  if (typeof analyser.getFloatTimeDomainData === 'function') {
    analyser.getFloatTimeDomainData(floatBuffer);
    let sumSquares = 0;
    for (let i = 0; i < floatBuffer.length; i += 1) {
      const sample = floatBuffer[i];
      sumSquares += sample * sample;
    }
    return Math.sqrt(sumSquares / Math.max(1, floatBuffer.length));
  }
  if (typeof analyser.getByteTimeDomainData === 'function') {
    analyser.getByteTimeDomainData(byteBuffer);
    let sumSquares = 0;
    for (let i = 0; i < byteBuffer.length; i += 1) {
      const normalized = (byteBuffer[i] - 128) / 128;
      sumSquares += normalized * normalized;
    }
    return Math.sqrt(sumSquares / Math.max(1, byteBuffer.length));
  }
  return 0;
};

export const mapMicrophoneError = (error: unknown): string => {
  const name =
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    typeof error.name === 'string'
      ? error.name
      : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'Accesso al microfono negato. Consenti il microfono nelle impostazioni del browser per inviare messaggi vocali.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Nessun microfono rilevato su questo dispositivo.';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return "Il microfono è già in uso da un'altra applicazione.";
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'Configurazione microfono non supportata su questo dispositivo.';
    default:
      return 'Impossibile avviare la registrazione audio. Verifica i permessi del microfono.';
  }
};

const readBlobBytes = async (blob: Blob): Promise<Uint8Array> => {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('Lettura audio non riuscita.'));
      }
    };
    reader.onerror = () => reject(new Error('Lettura audio non riuscita.'));
    reader.readAsArrayBuffer(blob);
  });
};

const defaultCreateAudioContext = (): AudioContextLike | undefined => {
  const AudioCtx =
    globalThis.AudioContext ??
    (
      globalThis as unknown as {
        webkitAudioContext?: new () => AudioContextLike;
      }
    ).webkitAudioContext;
  if (typeof AudioCtx !== 'function') return undefined;
  return new AudioCtx() as unknown as AudioContextLike;
};

const defaultCreateMediaRecorder = (
  stream: MediaStream,
  options: MediaRecorderOptions,
): MediaRecorderLike => {
  try {
    return new MediaRecorder(stream, options) as unknown as MediaRecorderLike;
  } catch {
    try {
      return new MediaRecorder(stream, {
        audioBitsPerSecond: options.audioBitsPerSecond,
      }) as unknown as MediaRecorderLike;
    } catch {
      return new MediaRecorder(stream) as unknown as MediaRecorderLike;
    }
  }
};

const resolveVoiceMimeType = (
  recorderMimeType: string | undefined,
  selectedMimeType: string,
): string => {
  const candidate = recorderMimeType
    ?.trim()
    .replace(/\s+/g, '')
    .replace(/"/g, '');
  if (candidate && isValidVoiceMimeType(candidate)) {
    return candidate;
  }
  if (isValidVoiceMimeType(selectedMimeType)) {
    return selectedMimeType;
  }
  return 'audio/webm';
};

export const createVoiceRecordingSession = async (
  callbacks: VoiceRecordingCallbacks,
  env?: VoiceRecorderEnvironment,
): Promise<VoiceRecordingSession> => {
  const usingDefaultMediaDevices = env?.mediaDevices === undefined;
  const insecureBrowserContext =
    env?.isSecureContext === false ||
    (usingDefaultMediaDevices &&
      typeof window !== 'undefined' &&
      window.isSecureContext === false);
  const mediaDevices =
    env?.mediaDevices ??
    (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined);
  const hasRecorderSupport =
    typeof env?.createMediaRecorder === 'function' ||
    typeof MediaRecorder !== 'undefined';

  if (
    insecureBrowserContext ||
    !mediaDevices ||
    typeof mediaDevices.getUserMedia !== 'function' ||
    !hasRecorderSupport
  ) {
    throw new Error('Registrazione vocale non supportata in questo browser.');
  }

  let stream: MediaStream;
  try {
    stream = await mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (error) {
    throw new Error(mapMicrophoneError(error));
  }

  const now = env?.now ?? (() => Date.now());
  const setIntervalFn =
    env?.setInterval ?? globalThis.setInterval.bind(globalThis);
  const clearIntervalFn =
    env?.clearInterval ?? globalThis.clearInterval.bind(globalThis);
  const setTimeoutFn =
    env?.setTimeout ?? globalThis.setTimeout.bind(globalThis);
  const clearTimeoutFn =
    env?.clearTimeout ?? globalThis.clearTimeout.bind(globalThis);
  const maxDurationMs = Math.max(
    1_000,
    Math.min(
      MAX_VOICE_DURATION_MS,
      env?.maxDurationMs ?? MAX_VOICE_DURATION_MS,
    ),
  );

  const selectedMimeType = pickSupportedVoiceMimeType(env?.isTypeSupported);
  const createRecorder = env?.createMediaRecorder ?? defaultCreateMediaRecorder;

  let recorder: MediaRecorderLike;
  try {
    recorder = createRecorder(stream, {
      mimeType: selectedMimeType,
      audioBitsPerSecond: VOICE_RECORDER_BITRATE,
    });
  } catch {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    throw new Error('Registrazione vocale non supportata in questo browser.');
  }

  let audioContext: AudioContextLike | undefined;
  let audioSource: { disconnect?: () => void } | undefined;
  let analyser: AnalyserNodeLike | undefined;
  let byteBuffer = new Uint8Array(new ArrayBuffer(256));
  let floatBuffer = new Float32Array(new ArrayBuffer(256 * 4));

  try {
    const createCtx = env?.createAudioContext ?? defaultCreateAudioContext;
    audioContext = createCtx();
    if (audioContext) {
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      const sampleCount = Math.max(1, analyser.fftSize);
      byteBuffer = new Uint8Array(new ArrayBuffer(sampleCount));
      floatBuffer = new Float32Array(new ArrayBuffer(sampleCount * 4));
      const source = audioContext.createMediaStreamSource(stream);
      source.connect(analyser);
      audioSource = source;
    }
  } catch {
    // Recording continues cleanly even if Web Audio metering cannot attach.
    if (audioContext && audioContext.state !== 'closed') {
      try {
        const closeResult = audioContext.close();
        if (closeResult && typeof closeResult.catch === 'function') {
          void closeResult.catch(() => undefined);
        }
      } catch {
        // Ignore close errors on partially initialized AudioContext.
      }
    }
    audioContext = undefined;
    audioSource = undefined;
    analyser = undefined;
  }

  const startedAt = now();
  const chunks: Blob[] = [];
  const recordedLevels: number[] = [];
  let cleanedUp = false;
  let cancelled = false;
  let finished = false;
  let intervalId: ReturnType<typeof setInterval> | undefined;
  let autoStopTimerId: ReturnType<typeof setTimeout> | undefined;
  let stopPromise: Promise<RecordedVoiceClip> | undefined;
  let resolveStopWaiter: (() => void) | undefined;
  let rejectStopWaiter: ((error: Error) => void) | undefined;

  const stopTimers = () => {
    if (intervalId !== undefined) {
      clearIntervalFn(intervalId);
      intervalId = undefined;
    }
    if (autoStopTimerId !== undefined) {
      clearTimeoutFn(autoStopTimerId);
      autoStopTimerId = undefined;
    }
  };

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    stopTimers();
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore individual track stop failures.
      }
    }
    try {
      audioSource?.disconnect?.();
    } catch {
      // Ignore disconnect errors.
    }
    if (audioContext && audioContext.state !== 'closed') {
      try {
        const result = audioContext.close();
        if (result && typeof result.catch === 'function') {
          void result.catch(() => undefined);
        }
      } catch {
        // Ignore close errors.
      }
    }
  };

  recorder.ondataavailable = event => {
    if (event.data && event.data.size > 0) {
      chunks.push(event.data);
    }
  };

  recorder.onstop = () => {
    finished = true;
    resolveStopWaiter?.();
    resolveStopWaiter = undefined;
    rejectStopWaiter = undefined;
  };

  recorder.onerror = () => {
    finished = true;
    cleanup();
    const err = new Error('Errore durante la registrazione audio.');
    rejectStopWaiter?.(err);
    resolveStopWaiter = undefined;
    rejectStopWaiter = undefined;
    if (!cancelled) {
      callbacks.onError?.(err.message);
    }
  };

  const sampleTick = () => {
    if (cancelled || finished) return;
    const elapsedMs = Math.max(0, Math.min(maxDurationMs, now() - startedAt));
    callbacks.onElapsedMs(elapsedMs);
    const rms = analyser
      ? readAnalyserRms(analyser, byteBuffer, floatBuffer)
      : 0;
    const level = computePerceptualLevel(rms);
    recordedLevels.push(level);
    callbacks.onLevel(level);
  };

  const stop = (): Promise<RecordedVoiceClip> => {
    if (stopPromise) return stopPromise;
    if (cancelled) {
      return Promise.reject(new Error('Registrazione annullata.'));
    }

    stopPromise = (async () => {
      stopTimers();
      const stoppedAt = now();
      if (!finished && recorder.state !== 'inactive') {
        await new Promise<void>((resolve, reject) => {
          resolveStopWaiter = resolve;
          rejectStopWaiter = reject;
          try {
            recorder.stop();
          } catch {
            finished = true;
            resolveStopWaiter = undefined;
            rejectStopWaiter = undefined;
            resolve();
          }
        });
      }
      cleanup();
      if (cancelled) {
        throw new Error('Registrazione annullata.');
      }
      const mimeType = resolveVoiceMimeType(
        recorder.mimeType,
        selectedMimeType,
      );
      const combined = new Blob(chunks, { type: mimeType });
      const rawBytes = await readBlobBytes(combined);
      if (rawBytes.byteLength === 0) {
        throw new Error('Nessun audio registrato.');
      }
      const durationMs = Math.max(
        1,
        Math.min(maxDurationMs, Math.round(stoppedAt - startedAt)),
      );
      const bytes = mimeType.startsWith('audio/webm')
        ? repairWebmAudioContainer(rawBytes, durationMs)
        : rawBytes;
      return {
        bytes,
        mimeType,
        durationMs,
        waveform: normalizeWaveformPeaks(recordedLevels, DEFAULT_WAVEFORM_BARS),
      };
    })();

    return stopPromise;
  };

  const cancel = (): void => {
    if (cancelled) return;
    cancelled = true;
    stopTimers();
    if (!finished && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore stop error on cancellation.
      }
    }
    cleanup();
    const cancelError = new Error('Registrazione annullata.');
    rejectStopWaiter?.(cancelError);
    resolveStopWaiter = undefined;
    rejectStopWaiter = undefined;
  };

  try {
    recorder.start(250);
  } catch {
    cleanup();
    throw new Error('Impossibile avviare la registrazione audio.');
  }

  callbacks.onElapsedMs(0);
  intervalId = setIntervalFn(sampleTick, VOICE_LEVEL_SAMPLE_INTERVAL_MS);
  autoStopTimerId = setTimeoutFn(() => {
    if (cancelled || stopPromise) return;
    callbacks.onElapsedMs(maxDurationMs);
    void stop().then(
      clip => {
        if (!cancelled) {
          callbacks.onAutoStop?.(clip);
        }
      },
      error => {
        if (!cancelled) {
          const message =
            error instanceof Error && error.message
              ? error.message
              : 'Errore durante il salvataggio della registrazione audio.';
          callbacks.onError?.(message);
        }
      },
    );
  }, maxDurationMs);

  return { stop, cancel };
};

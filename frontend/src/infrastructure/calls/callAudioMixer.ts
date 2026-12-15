export const MIN_PARTICIPANT_VOLUME_PERCENT = 0;
export const DEFAULT_PARTICIPANT_VOLUME_PERCENT = 100;
export const MAX_PARTICIPANT_VOLUME_PERCENT = 200;

const SPEAKING_POLL_MS = 150;
const SPEAKING_RMS_THRESHOLD = 0.025;
const SPEAKING_SILENCE_TICKS = 2;
const GAIN_RAMP_TIME_CONSTANT_S = 0.015;
const UNLOCK_GESTURE_EVENTS = ['pointerdown', 'keydown', 'touchend'] as const;

export type ParticipantGainHandle = {
  setVolume: (percent: number) => void;
  setConnected: (connected: boolean) => void;
  dispose: () => void;
};

type AudioContextCtor = new () => AudioContext;

let sharedContext: AudioContext | undefined;
let sharedContextCtor: AudioContextCtor | undefined;
let sharedStateChangeListener: (() => void) | undefined;
let activeAttachments = 0;
let lastNotifiedRunning: boolean | undefined;
const runningListeners = new Set<(running: boolean) => void>();

const getAudioContextCtor = (): AudioContextCtor | undefined => {
  const g = globalThis as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return g.AudioContext ?? g.webkitAudioContext;
};

const notifyRunningListeners = (running: boolean): void => {
  if (lastNotifiedRunning === running) return;
  lastNotifiedRunning = running;
  for (const listener of Array.from(runningListeners)) {
    try {
      listener(running);
    } catch {
      // Isolate listener failures across independent subscribers.
    }
  }
};

const safeCloseAudioContext = (ctx: AudioContext): void => {
  if (typeof ctx.close !== 'function') return;
  try {
    const result = ctx.close();
    if (result && typeof result.catch === 'function') {
      void result.catch(() => {});
    }
  } catch {
    // Ignore close errors on already-closed or partially initialized AudioContext.
  }
};

const detachStateChangeListener = (ctx: AudioContext): void => {
  if (
    sharedStateChangeListener &&
    typeof ctx.removeEventListener === 'function'
  ) {
    try {
      ctx.removeEventListener('statechange', sharedStateChangeListener);
    } catch {
      // Ignore listener removal errors on synthetic contexts.
    }
  }
  sharedStateChangeListener = undefined;
};

export const clampParticipantVolumePercent = (percent: number): number => {
  if (!Number.isFinite(percent)) {
    return DEFAULT_PARTICIPANT_VOLUME_PERCENT;
  }
  return Math.round(
    Math.max(
      MIN_PARTICIPANT_VOLUME_PERCENT,
      Math.min(MAX_PARTICIPANT_VOLUME_PERCENT, percent),
    ),
  );
};

const isContextRunning = (ctx: AudioContext): boolean =>
  ctx.state === 'running';

export const isSharedAudioContextRunning = (): boolean =>
  sharedContext !== undefined && isContextRunning(sharedContext);

export const getSharedAudioContext = (): AudioContext | undefined => {
  const AudioCtx = getAudioContextCtor();
  if (!AudioCtx) return undefined;

  if (
    sharedContext &&
    sharedContext.state !== 'closed' &&
    sharedContextCtor === AudioCtx
  ) {
    return sharedContext;
  }

  if (sharedContext) {
    detachStateChangeListener(sharedContext);
    sharedContext = undefined;
    sharedContextCtor = undefined;
  }

  let created: AudioContext;
  try {
    created = new AudioCtx();
  } catch {
    return undefined;
  }

  sharedContext = created;
  sharedContextCtor = AudioCtx;

  if (typeof created.addEventListener === 'function') {
    const onStateChange = () => {
      if (sharedContext !== created) return;
      notifyRunningListeners(created.state === 'running');
    };
    sharedStateChangeListener = onStateChange;
    created.addEventListener('statechange', onStateChange);
  }

  return created;
};

export const resumeSharedAudioContext = async (): Promise<boolean> => {
  const ctx = getSharedAudioContext();
  if (!ctx) {
    notifyRunningListeners(false);
    return false;
  }

  if (isContextRunning(ctx)) {
    notifyRunningListeners(true);
    return true;
  }

  if (typeof ctx.resume === 'function') {
    try {
      await ctx.resume();
    } catch {
      // Autoplay policies may reject resume outside a user gesture.
    }
  }

  const running = isContextRunning(ctx);
  notifyRunningListeners(running);
  return running;
};

export const subscribeAudioContextRunning = (
  listener: (running: boolean) => void,
): (() => void) => {
  runningListeners.add(listener);
  return () => {
    runningListeners.delete(listener);
  };
};

export const disposeSharedCallAudioMixer = (): void => {
  const ctx = sharedContext;
  sharedContext = undefined;
  sharedContextCtor = undefined;
  activeAttachments = 0;

  if (ctx) {
    detachStateChangeListener(ctx);
    safeCloseAudioContext(ctx);
  }

  if (lastNotifiedRunning === true) {
    notifyRunningListeners(false);
  }
  lastNotifiedRunning = undefined;
};

export const createSharedSpeakingMonitor = (
  stream: MediaStream,
  onSpeakingChange: (speaking: boolean) => void,
): (() => void) => {
  if (stream.getAudioTracks().length === 0) {
    return () => {};
  }

  const currentCtor = getAudioContextCtor();
  const hadSharedContext =
    sharedContext !== undefined &&
    sharedContext.state !== 'closed' &&
    sharedContextCtor === currentCtor;

  const ctx = getSharedAudioContext();
  if (!ctx) {
    return () => {};
  }

  let source: MediaStreamAudioSourceNode | undefined;
  let analyser: AnalyserNode;
  try {
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
  } catch {
    if (source) {
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors during rollback.
      }
    }
    if (!hadSharedContext && activeAttachments === 0) {
      disposeSharedCallAudioMixer();
    }
    return () => {};
  }

  activeAttachments += 1;
  const samples = new Uint8Array(analyser.fftSize);
  let speaking = false;
  let silentTicks = 0;
  let stopped = false;

  const timer = setInterval(() => {
    const hasEnabledAudio = stream
      .getAudioTracks()
      .some(track => track.enabled && track.readyState !== 'ended');
    if (!hasEnabledAudio) {
      if (speaking) {
        speaking = false;
        silentTicks = 0;
        onSpeakingChange(false);
      }
      return;
    }

    analyser.getByteTimeDomainData(samples);
    let sumSquares = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const normalized = (samples[i] - 128) / 128;
      sumSquares += normalized * normalized;
    }
    const rms = Math.sqrt(sumSquares / samples.length);

    if (rms >= SPEAKING_RMS_THRESHOLD) {
      silentTicks = 0;
      if (!speaking) {
        speaking = true;
        onSpeakingChange(true);
      }
    } else if (speaking) {
      silentTicks += 1;
      if (silentTicks >= SPEAKING_SILENCE_TICKS) {
        speaking = false;
        silentTicks = 0;
        onSpeakingChange(false);
      }
    }
  }, SPEAKING_POLL_MS);

  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    if (speaking) {
      speaking = false;
      onSpeakingChange(false);
    }
    try {
      source?.disconnect();
    } catch {
      // Ignore disconnect errors on shutdown.
    }
    try {
      analyser.disconnect();
    } catch {
      // Ignore disconnect errors on shutdown.
    }
    activeAttachments = Math.max(0, activeAttachments - 1);
  };
};

export const attachParticipantGainNode = (
  stream: MediaStream,
  initialVolumePercent: number,
): ParticipantGainHandle | undefined => {
  if (stream.getAudioTracks().length === 0) {
    return undefined;
  }

  const currentCtor = getAudioContextCtor();
  const hadSharedContext =
    sharedContext !== undefined &&
    sharedContext.state !== 'closed' &&
    sharedContextCtor === currentCtor;

  const ctx = getSharedAudioContext();
  if (!ctx) {
    return undefined;
  }

  let source: MediaStreamAudioSourceNode | undefined;
  let gainNode: GainNode | undefined;
  try {
    source = ctx.createMediaStreamSource(stream);
    gainNode = ctx.createGain();
    const initialGain =
      clampParticipantVolumePercent(initialVolumePercent) / 100;
    gainNode.gain.value = initialGain;
    source.connect(gainNode);
  } catch {
    if (source) {
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors during rollback.
      }
    }
    if (gainNode) {
      try {
        gainNode.disconnect();
      } catch {
        // Ignore disconnect errors during rollback.
      }
    }
    if (!hadSharedContext && activeAttachments === 0) {
      disposeSharedCallAudioMixer();
    }
    return undefined;
  }

  activeAttachments += 1;
  let connected = false;
  let disposed = false;

  const setVolume = (percent: number): void => {
    if (disposed || !gainNode) return;
    const nextGain = clampParticipantVolumePercent(percent) / 100;
    if (
      typeof gainNode.gain.setTargetAtTime === 'function' &&
      typeof ctx.currentTime === 'number'
    ) {
      gainNode.gain.setTargetAtTime(
        nextGain,
        ctx.currentTime,
        GAIN_RAMP_TIME_CONSTANT_S,
      );
    } else {
      gainNode.gain.value = nextGain;
    }
  };

  const setConnected = (nextConnected: boolean): void => {
    if (disposed || !gainNode || nextConnected === connected) return;
    if (nextConnected) {
      gainNode.connect(ctx.destination);
      connected = true;
      return;
    }
    try {
      gainNode.disconnect(ctx.destination);
    } catch {
      try {
        gainNode.disconnect();
      } catch {
        // Ignore disconnect errors when destination was already detached.
      }
    }
    connected = false;
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (connected && gainNode) {
      try {
        gainNode.disconnect(ctx.destination);
      } catch {
        try {
          gainNode.disconnect();
        } catch {
          // Ignore disconnect errors on dispose.
        }
      }
      connected = false;
    }
    try {
      source?.disconnect();
    } catch {
      // Ignore disconnect errors on dispose.
    }
    try {
      gainNode?.disconnect();
    } catch {
      // Ignore disconnect errors on dispose.
    }
    activeAttachments = Math.max(0, activeAttachments - 1);
  };

  return {
    setVolume,
    setConnected,
    dispose,
  };
};

export const installGlobalAudioUnlockHandler = (
  onUnlock: () => void,
): (() => void) => {
  if (typeof window === 'undefined') {
    return () => {};
  }

  let removed = false;
  const handleUserGesture = (): void => {
    void resumeSharedAudioContext();
    try {
      onUnlock();
    } catch {
      // Isolate unlock callback errors across global gesture handlers.
    }
  };

  for (const eventName of UNLOCK_GESTURE_EVENTS) {
    window.addEventListener(eventName, handleUserGesture, { passive: true });
  }

  return () => {
    if (removed) return;
    removed = true;
    for (const eventName of UNLOCK_GESTURE_EVENTS) {
      window.removeEventListener(eventName, handleUserGesture);
    }
  };
};

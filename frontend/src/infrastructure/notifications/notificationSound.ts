import { registerPreferenceKey } from '../persistence/browserPreferences';

export const NOTIFICATION_SOUND_KEY = 'tacitus.v3.notifications.sound';

registerPreferenceKey(NOTIFICATION_SOUND_KEY);

type AudioContextWindow = {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
};

const ATTACK_SECONDS = 0.008;
const DECAY_SECONDS = 0.38;
const STOP_PADDING_SECONDS = 0.015;
const MIN_EXPONENTIAL_GAIN = 0.0001;

let activeContext: AudioContext | undefined;
let activeConstructor: typeof AudioContext | undefined;

const resolveAudioContextConstructor = (): typeof AudioContext | undefined => {
  const scope = globalThis as unknown as AudioContextWindow;
  return scope.AudioContext ?? scope.webkitAudioContext;
};

const getAudioContext = (): AudioContext | undefined => {
  const Constructor = resolveAudioContextConstructor();
  if (!Constructor) return undefined;
  if (
    !activeContext ||
    activeContext.state === 'closed' ||
    activeConstructor !== Constructor
  ) {
    activeContext = new Constructor();
    activeConstructor = Constructor;
  }
  return activeContext;
};

const scheduleTone = (
  context: AudioContext,
  type: OscillatorType,
  frequency: number,
  startTime: number,
  peakGain: number,
): void => {
  const oscillator = context.createOscillator();
  const gainNode = context.createGain();
  const decayEnd = startTime + ATTACK_SECONDS + DECAY_SECONDS;

  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, startTime);

  gainNode.gain.setValueAtTime(MIN_EXPONENTIAL_GAIN, startTime);
  gainNode.gain.linearRampToValueAtTime(peakGain, startTime + ATTACK_SECONDS);
  gainNode.gain.exponentialRampToValueAtTime(MIN_EXPONENTIAL_GAIN, decayEnd);

  oscillator.connect(gainNode);
  gainNode.connect(context.destination);

  oscillator.start(startTime);
  oscillator.stop(decayEnd + STOP_PADDING_SECONDS);
};

export const notificationSoundEnabled = (): boolean => {
  try {
    return localStorage.getItem(NOTIFICATION_SOUND_KEY) === 'true';
  } catch {
    return false;
  }
};

export const saveNotificationSoundEnabled = (enabled: boolean): void => {
  try {
    localStorage.setItem(NOTIFICATION_SOUND_KEY, String(enabled));
  } catch {
    // Storage non disponibile: la preferenza resta valida solo per la sessione.
  }
};

const playChime = (context: AudioContext): void => {
  const now = context.currentTime;
  // Two bell-like harmonics (C6 + G6 shimmer) for a subtle desktop chime.
  scheduleTone(context, 'sine', 1046.5, now, 0.18);
  scheduleTone(context, 'triangle', 1567.98, now + 0.045, 0.1);
};

export const playNotificationSound = (): void => {
  try {
    const context = getAudioContext();
    if (!context) return;
    if (context.state === 'suspended') {
      void Promise.resolve(context.resume())
        .then(() => {
          if (context.state === 'running') playChime(context);
        })
        .catch(() => undefined);
      return;
    }
    if (context.state !== 'running') return;
    playChime(context);
  } catch {
    // Errori Web Audio o autoplay bloccato vengono ignorati senza toast.
  }
};

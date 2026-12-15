export type CallRingtoneController = {
  startIncoming: () => void;
  startOutgoing: () => void;
  stop: () => void;
};

const INCOMING_INTERVAL_MS = 3_200;
const OUTGOING_INTERVAL_MS = 4_800;

const resolveAudioContextCtor = (): (new () => AudioContext) | undefined => {
  const g = globalThis as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return g.AudioContext ?? g.webkitAudioContext;
};

export const createCallRingtone = (): CallRingtoneController => {
  let context: AudioContext | undefined;
  let cadenceTimer: ReturnType<typeof setInterval> | undefined;
  let activeOscillators: OscillatorNode[] = [];
  let activeMode: 'none' | 'incoming' | 'outgoing' = 'none';

  const stopActiveOscillators = () => {
    for (const osc of activeOscillators) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Oscillator may already have stopped.
      }
    }
    activeOscillators = [];
  };

  const stop = () => {
    activeMode = 'none';
    if (cadenceTimer !== undefined) {
      clearInterval(cadenceTimer);
      cadenceTimer = undefined;
    }
    stopActiveOscillators();
    if (context) {
      const closing = context;
      context = undefined;
      void closing.close().catch(() => {});
    }
  };

  const ensureContext = (): AudioContext | undefined => {
    const AudioCtx = resolveAudioContextCtor();
    if (!AudioCtx) return undefined;
    if (!context) {
      try {
        context = new AudioCtx();
      } catch {
        return undefined;
      }
    }
    if (context.state === 'suspended') {
      void context.resume().catch(() => {});
    }
    return context;
  };

  const scheduleTone = (
    ctx: AudioContext,
    frequencies: readonly number[],
    startOffsetSec: number,
    durationSec: number,
    peakGain: number,
  ) => {
    const now = ctx.currentTime + startOffsetSec;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + 0.025);
    gain.gain.setValueAtTime(
      peakGain,
      Math.max(now + 0.03, now + durationSec - 0.04),
    );
    gain.gain.linearRampToValueAtTime(0.0001, now + durationSec);
    gain.connect(ctx.destination);

    for (const freq of frequencies) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(gain);
      osc.start(now);
      osc.stop(now + durationSec + 0.01);
      activeOscillators.push(osc);
      osc.onended = () => {
        activeOscillators = activeOscillators.filter(item => item !== osc);
        try {
          osc.disconnect();
        } catch {
          // Ignore cleanup errors.
        }
      };
    }
  };

  const playIncomingBurst = () => {
    const ctx = ensureContext();
    if (!ctx) return;
    // Soft two-tone double chime (A4 + C#5)
    scheduleTone(ctx, [440, 554.37], 0, 0.36, 0.06);
    scheduleTone(ctx, [440, 554.37], 0.52, 0.36, 0.06);
  };

  const playOutgoingBurst = () => {
    const ctx = ensureContext();
    if (!ctx) return;
    // Standard subtle European 425Hz ringback tone
    scheduleTone(ctx, [425], 0, 0.95, 0.04);
  };

  const startIncoming = () => {
    if (activeMode === 'incoming') return;
    stop();
    activeMode = 'incoming';
    playIncomingBurst();
    cadenceTimer = setInterval(playIncomingBurst, INCOMING_INTERVAL_MS);
  };

  const startOutgoing = () => {
    if (activeMode === 'outgoing') return;
    stop();
    activeMode = 'outgoing';
    playOutgoingBurst();
    cadenceTimer = setInterval(playOutgoingBurst, OUTGOING_INTERVAL_MS);
  };

  return {
    startIncoming,
    startOutgoing,
    stop,
  };
};

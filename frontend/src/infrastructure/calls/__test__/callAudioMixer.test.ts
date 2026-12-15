import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachParticipantGainNode,
  clampParticipantVolumePercent,
  createSharedSpeakingMonitor,
  disposeSharedCallAudioMixer,
  getSharedAudioContext,
  installGlobalAudioUnlockHandler,
  isSharedAudioContextRunning,
  resumeSharedAudioContext,
  subscribeAudioContextRunning,
} from '../callAudioMixer';

type FakeAudioTrack = MediaStreamTrack & {
  enabled: boolean;
  readyState: MediaStreamTrackState;
};

const createFakeAudioStream = (
  withAudio = true,
): {
  stream: MediaStream;
  track?: FakeAudioTrack;
} => {
  const track = withAudio
    ? ({
        id: `audio-${Math.random().toString(36).slice(2, 8)}`,
        kind: 'audio',
        enabled: true,
        readyState: 'live',
      } as unknown as FakeAudioTrack)
    : undefined;
  const tracks = track ? [track] : [];
  const stream = {
    getAudioTracks: () => [...tracks],
    getTracks: () => [...tracks],
  } as unknown as MediaStream;
  return { stream, track };
};

type FakeNodeRecord = {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
};

type FakeGainNodeRecord = FakeNodeRecord & {
  gain: {
    value: number;
    setTargetAtTime: ReturnType<typeof vi.fn>;
  };
};

type FakeAnalyserNodeRecord = FakeNodeRecord & {
  fftSize: number;
  getByteTimeDomainData: ReturnType<typeof vi.fn>;
  setLevel: (byteValue: number) => void;
};

type FakeAudioContextHarness = {
  instances: FakeAudioContextInstance[];
  ctor: new () => AudioContext;
};

type FakeAudioContextInstance = {
  state: AudioContextState;
  currentTime: number;
  destination: object;
  sources: FakeNodeRecord[];
  analysers: FakeAnalyserNodeRecord[];
  gains: FakeGainNodeRecord[];
  resume: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  emitStateChange: (nextState: AudioContextState) => void;
};

const createFakeAudioContextHarness = (
  initialState: AudioContextState = 'suspended',
): FakeAudioContextHarness => {
  const instances: FakeAudioContextInstance[] = [];

  class FakeAudioContext {
    state: AudioContextState = initialState;
    currentTime = 1.25;
    destination = { kind: 'destination' };
    sources: FakeNodeRecord[] = [];
    analysers: FakeAnalyserNodeRecord[] = [];
    gains: FakeGainNodeRecord[] = [];
    private listeners = new Map<string, Set<() => void>>();

    constructor() {
      instances.push(this as unknown as FakeAudioContextInstance);
    }

    createMediaStreamSource = vi.fn(() => {
      const node: FakeNodeRecord = {
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      this.sources.push(node);
      return node;
    });

    createAnalyser = vi.fn(() => {
      let currentByte = 128;
      const node: FakeAnalyserNodeRecord = {
        fftSize: 512,
        connect: vi.fn(),
        disconnect: vi.fn(),
        setLevel: (byteValue: number) => {
          currentByte = byteValue;
        },
        getByteTimeDomainData: vi.fn((out: Uint8Array) => {
          out.fill(currentByte);
        }),
      };
      this.analysers.push(node);
      return node;
    });

    createGain = vi.fn(() => {
      const gainParam = {
        value: 1,
        setTargetAtTime: vi.fn((target: number) => {
          gainParam.value = target;
        }),
      };
      const node: FakeGainNodeRecord = {
        gain: gainParam,
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      this.gains.push(node);
      return node;
    });

    resume = vi.fn(async () => {
      this.state = 'running';
      this.emitStateChange('running');
    });

    close = vi.fn(async () => {
      this.state = 'closed';
    });

    addEventListener = vi.fn((type: string, cb: () => void) => {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(cb);
    });

    removeEventListener = vi.fn((type: string, cb: () => void) => {
      this.listeners.get(type)?.delete(cb);
    });

    emitStateChange = (nextState: AudioContextState) => {
      this.state = nextState;
      for (const cb of this.listeners.get('statechange') ?? []) {
        cb();
      }
    };
  }

  return {
    instances,
    ctor: FakeAudioContext as unknown as new () => AudioContext,
  };
};

describe('callAudioMixer — singolo AudioContext condiviso, speaking monitor, gain 0..200% e unlock gesture (RC-10)', () => {
  beforeEach(() => {
    disposeSharedCallAudioMixer();
  });

  afterEach(() => {
    disposeSharedCallAudioMixer();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('riusa un singolo AudioContext condiviso per N speaking monitor e N gain node senza chiuderlo allo stop dei singoli nodi', () => {
    // Given: un AudioContext finto installato globalmente e 4 stream di partecipanti
    const harness = createFakeAudioContextHarness('running');
    vi.stubGlobal('AudioContext', harness.ctor);

    const monitors: Array<() => void> = [];
    const gains = [];

    // When: creiamo 4 speaking monitor e 4 gain node su stream distinti
    for (let i = 0; i < 4; i += 1) {
      const { stream } = createFakeAudioStream(true);
      monitors.push(createSharedSpeakingMonitor(stream, vi.fn()));
      const handle = attachParticipantGainNode(stream, 100);
      expect(handle).toBeDefined();
      gains.push(handle!);
    }

    // Then: e stato istanziato esattamente 1 solo AudioContext
    expect(harness.instances).toHaveLength(1);
    const ctx = harness.instances[0];
    expect(ctx.sources).toHaveLength(8);
    expect(ctx.analysers).toHaveLength(4);
    expect(ctx.gains).toHaveLength(4);

    // When: fermiamo tutti i monitor e tutti i gain node
    for (const stop of monitors) stop();
    for (const gain of gains) gain.dispose();

    // Then: tutti i nodi sono disconnessi ma il singolo AudioContext condiviso NON viene chiuso
    expect(ctx.close).not.toHaveBeenCalled();
    for (const source of ctx.sources) {
      expect(source.disconnect).toHaveBeenCalled();
    }
    for (const analyser of ctx.analysers) {
      expect(analyser.disconnect).toHaveBeenCalled();
    }
    for (const gain of ctx.gains) {
      expect(gain.disconnect).toHaveBeenCalled();
    }

    // When: invochiamo disposeSharedCallAudioMixer()
    disposeSharedCallAudioMixer();

    // Then: ora il singolo AudioContext condiviso viene chiuso esattamente 1 volta
    expect(ctx.close).toHaveBeenCalledTimes(1);
  });

  it('notifica gli iscritti a subscribeAudioContextRunning su resume, statechange e dispose', async () => {
    // Given: un AudioContext inizialmente suspended con un subscriber registrato
    const harness = createFakeAudioContextHarness('suspended');
    vi.stubGlobal('AudioContext', harness.ctor);
    const transitions: boolean[] = [];
    const unsubscribe = subscribeAudioContextRunning(running => {
      transitions.push(running);
    });

    expect(getSharedAudioContext()).toBeDefined();
    expect(isSharedAudioContextRunning()).toBe(false);

    // When: chiamiamo resumeSharedAudioContext() due volte consecutive
    expect(await resumeSharedAudioContext()).toBe(true);
    expect(await resumeSharedAudioContext()).toBe(true);
    expect(isSharedAudioContextRunning()).toBe(true);

    // When: il browser sospende il contesto e poi lo riattiva
    harness.instances[0].emitStateChange('suspended');
    harness.instances[0].emitStateChange('running');

    // When: chiamiamo disposeSharedCallAudioMixer()
    disposeSharedCallAudioMixer();

    // Then: tutte le transizioni effettive sono notificate senza duplicati
    expect(transitions).toEqual([true, false, true, false]);

    // And: dopo unsubscribe non arrivano piu notifiche
    unsubscribe();
    await resumeSharedAudioContext();
    expect(transitions).toEqual([true, false, true, false]);
  });

  it('rileva parlato con isteresi di 2 tick sul monitor condiviso e azzera lo stato se la traccia audio viene mutata', () => {
    // Given: timer finti e uno stream audio attivo collegato al monitor condiviso
    vi.useFakeTimers();
    const harness = createFakeAudioContextHarness('running');
    vi.stubGlobal('AudioContext', harness.ctor);
    const { stream, track } = createFakeAudioStream(true);
    const changes: boolean[] = [];

    const stop = createSharedSpeakingMonitor(stream, speaking => {
      changes.push(speaking);
    });
    const analyser = harness.instances[0].analysers[0];

    // When: il livello supera la soglia RMS (byte 160 -> |32/128| = 0.25 >= 0.025)
    analyser.setLevel(160);
    vi.advanceTimersByTime(150);
    expect(changes).toEqual([true]);

    // When: torna silenzio (byte 128 -> RMS = 0) per 1 tick -> isteresi mantiene speaking=true
    analyser.setLevel(128);
    vi.advanceTimersByTime(150);
    expect(changes).toEqual([true]);

    // When: secondo tick consecutivo di silenzio -> speaking diventa false
    vi.advanceTimersByTime(150);
    expect(changes).toEqual([true, false]);

    // When: riprende a parlare e la traccia viene disabilitata -> speaking torna subito false
    analyser.setLevel(160);
    vi.advanceTimersByTime(150);
    expect(changes).toEqual([true, false, true]);

    track!.enabled = false;
    vi.advanceTimersByTime(150);
    expect(changes).toEqual([true, false, true, false]);

    stop();
  });

  it('chiude il contesto appena creato se createMediaStreamSource lancia con 0 utenti attivi', () => {
    // Given: un AudioContext in cui createMediaStreamSource lancia un errore
    const closeSpy = vi.fn().mockResolvedValue(undefined);
    class BrokenAudioContext {
      createMediaStreamSource = () => {
        throw new Error('broken audio source');
      };
      createAnalyser = vi.fn();
      close = closeSpy;
    }
    vi.stubGlobal('AudioContext', BrokenAudioContext);
    const { stream } = createFakeAudioStream(true);

    // When: creiamo il speaking monitor condiviso
    const stop = createSharedSpeakingMonitor(stream, vi.fn());

    // Then: il contesto rotto viene chiuso subito senza leak
    expect(closeSpy).toHaveBeenCalledTimes(1);
    stop();
  });

  it('collega GainNode 0..200% con ramp setTargetAtTime, connessione esplicita a destination e clamp sicuro', () => {
    // Given: uno stream audio e un AudioContext condiviso
    const harness = createFakeAudioContextHarness('running');
    vi.stubGlobal('AudioContext', harness.ctor);
    const { stream } = createFakeAudioStream(true);

    expect(clampParticipantVolumePercent(-50)).toBe(0);
    expect(clampParticipantVolumePercent(280)).toBe(200);
    expect(clampParticipantVolumePercent(Number.NaN)).toBe(100);

    // When: agganciamo il GainNode con volume iniziale 150%
    const handle = attachParticipantGainNode(stream, 150);
    expect(handle).toBeDefined();
    const ctx = harness.instances[0];
    const gainNode = ctx.gains[0];

    // Then: il gain iniziale e 1.5 e NON e ancora connesso a destination
    expect(gainNode.gain.value).toBeCloseTo(1.5, 5);
    expect(gainNode.connect).not.toHaveBeenCalled();

    // When: abilitiamo la connessione (idempotente) e alziamo a 200% poi 0%
    handle!.setConnected(true);
    handle!.setConnected(true);
    handle!.setVolume(250);
    handle!.setVolume(-10);

    // Then: connesso una sola volta a destination e rampa morbida via setTargetAtTime con valori clampati
    expect(gainNode.connect).toHaveBeenCalledTimes(1);
    expect(gainNode.connect).toHaveBeenCalledWith(ctx.destination);
    expect(gainNode.gain.setTargetAtTime).toHaveBeenNthCalledWith(
      1,
      2,
      1.25,
      0.015,
    );
    expect(gainNode.gain.setTargetAtTime).toHaveBeenNthCalledWith(
      2,
      0,
      1.25,
      0.015,
    );

    // When: disconnettiamo da destination e facciamo dispose
    handle!.setConnected(false);
    handle!.setConnected(false);
    handle!.dispose();
    handle!.dispose();

    // Then: disconnesso pulitamente da destination e sorgente senza chiudere il contesto condiviso
    expect(gainNode.disconnect).toHaveBeenCalledWith(ctx.destination);
    expect(ctx.sources[0].disconnect).toHaveBeenCalledTimes(1);
    expect(ctx.close).not.toHaveBeenCalled();
  });

  it('installa listener passivi globali su pointerdown/keydown/touchend per sbloccare AudioContext e riprovare <audio>', async () => {
    // Given: window con addEventListener/removeEventListener spia e AudioContext suspended
    const harness = createFakeAudioContextHarness('suspended');
    vi.stubGlobal('AudioContext', harness.ctor);
    const registered = new Map<
      string,
      { handler: () => void; options?: AddEventListenerOptions }
    >();
    const addSpy = vi.fn(
      (
        type: string,
        handler: () => void,
        options?: AddEventListenerOptions,
      ) => {
        registered.set(type, { handler, options });
      },
    );
    const removeSpy = vi.fn((type: string) => {
      registered.delete(type);
    });
    vi.stubGlobal('window', {
      addEventListener: addSpy,
      removeEventListener: removeSpy,
    });

    const onUnlock = vi.fn();

    // When: installiamo il gestore globale di sblocco audio
    const uninstall = installGlobalAudioUnlockHandler(onUnlock);

    // Then: sono registrati tutti e 3 gli eventi con { passive: true }
    expect(Array.from(registered.keys()).sort()).toEqual([
      'keydown',
      'pointerdown',
      'touchend',
    ]);
    for (const entry of registered.values()) {
      expect(entry.options).toEqual({ passive: true });
    }

    // When: l'utente tocca lo schermo (touchend)
    registered.get('touchend')?.handler();
    await Promise.resolve();

    // Then: onUnlock e invocato subito nel turno della gesture e AudioContext viene ripreso
    expect(onUnlock).toHaveBeenCalledTimes(1);
    expect(harness.instances).toHaveLength(1);
    expect(harness.instances[0].resume).toHaveBeenCalledTimes(1);

    // When: rimuoviamo i listener
    uninstall();
    uninstall();

    // Then: tutti e 3 i listener vengono rimossi una sola volta
    expect(removeSpy).toHaveBeenCalledTimes(3);
    expect(registered.size).toBe(0);
  });
});

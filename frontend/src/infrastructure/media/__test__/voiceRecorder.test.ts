import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createVoiceRecordingSession,
  normalizeWaveformPeaks,
  pickSupportedVoiceMimeType,
  VOICE_LEVEL_SAMPLE_INTERVAL_MS,
  VOICE_RECORDER_BITRATE,
  type AudioContextLike,
  type MediaRecorderLike,
  type RecordedVoiceClip,
} from '../voiceRecorder';

const createFakeStream = () => {
  const track = { stop: vi.fn() };
  const stream = {
    getTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, track };
};

const createFakeRecorder = (chunkBytes: Uint8Array, mimeType: string) => {
  let state: 'inactive' | 'recording' = 'inactive';
  const recorder: MediaRecorderLike & {
    emitChunk: (bytes: Uint8Array) => void;
    emitError: () => void;
  } = {
    get state() {
      return state;
    },
    mimeType,
    ondataavailable: null,
    onstop: null,
    onerror: null,
    start: vi.fn(() => {
      state = 'recording';
    }),
    stop: vi.fn(() => {
      if (state === 'inactive') return;
      state = 'inactive';
      recorder.ondataavailable?.({
        data: new Blob([new Uint8Array(chunkBytes)], { type: mimeType }),
      });
      recorder.onstop?.();
    }),
    emitChunk: bytes => {
      recorder.ondataavailable?.({
        data: new Blob([new Uint8Array(bytes)], { type: mimeType }),
      });
    },
    emitError: () => {
      state = 'inactive';
      recorder.onerror?.(new Event('error'));
    },
  };
  return recorder;
};

const createFakeAudioContext = (amplitudeSequence: readonly number[]) => {
  let cursor = 0;
  const close = vi.fn().mockResolvedValue(undefined);
  const disconnect = vi.fn();
  const context: AudioContextLike = {
    state: 'running',
    createAnalyser: () => ({
      fftSize: 256,
      frequencyBinCount: 128,
      getByteTimeDomainData: array => {
        const amp =
          amplitudeSequence[Math.min(cursor, amplitudeSequence.length - 1)] ??
          0;
        cursor += 1;
        const delta = Math.round(amp * 127);
        for (let i = 0; i < array.length; i += 1) {
          array[i] = i % 2 === 0 ? 128 + delta : 128 - delta;
        }
      },
    }),
    createMediaStreamSource: () => ({
      connect: vi.fn(),
      disconnect,
    }),
    close,
  };
  return { context, close, disconnect };
};

describe('voiceRecorder', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('seleziona il primo MIME audio supportato in ordine di priorità e ripiega su audio/webm', () => {
    // Given / When / Then
    expect(
      pickSupportedVoiceMimeType(mime => mime === 'audio/ogg;codecs=opus'),
    ).toBe('audio/ogg;codecs=opus');
    expect(
      pickSupportedVoiceMimeType(
        mime => mime === 'audio/mp4;codecs=mp4a.40.2' || mime === 'audio/mp4',
      ),
    ).toBe('audio/mp4;codecs=mp4a.40.2');
    expect(pickSupportedVoiceMimeType(() => false)).toBe('audio/webm');
  });

  it('normalizza i campioni waveform in 1..=48 interi compresi tra 0 e 100', () => {
    // Given
    const empty = normalizeWaveformPeaks([]);
    const downsampled = normalizeWaveformPeaks(
      Array.from({ length: 120 }, (_, i) => (i % 10) * 11),
      48,
    );
    const upsampled = normalizeWaveformPeaks([0.1, 0.5, 0.9], 24);
    const clamped = normalizeWaveformPeaks([-10, Number.NaN, 150, 42.6], 4);

    // Then
    expect(empty).toHaveLength(48);
    expect(empty.every(bar => bar === 0)).toBe(true);

    expect(downsampled).toHaveLength(48);
    expect(
      downsampled.every(bar => Number.isInteger(bar) && bar >= 0 && bar <= 100),
    ).toBe(true);

    expect(upsampled).toHaveLength(24);
    expect(upsampled[0]).toBe(10);
    expect(upsampled[upsampled.length - 1]).toBe(90);

    expect(clamped).toEqual([0, 0, 100, 43]);
  });

  it('campiona il livello microfono a 25Hz, registra audio e rilascia tracce e AudioContext allo stop', async () => {
    // Given
    vi.useFakeTimers();
    let currentNow = 10_000;
    const { stream, track } = createFakeStream();
    const audioBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 7, 8, 9]);
    const recorder = createFakeRecorder(audioBytes, 'audio/webm;codecs=opus');
    const createMediaRecorder = vi.fn(() => recorder);
    const { close, context, disconnect } = createFakeAudioContext([
      0, 0.15, 0.4,
    ]);
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    const levels: number[] = [];
    const elapsed: number[] = [];

    // When
    const session = await createVoiceRecordingSession(
      {
        onLevel: level => levels.push(level),
        onElapsedMs: ms => elapsed.push(ms),
      },
      {
        mediaDevices: { getUserMedia },
        isTypeSupported: mime => mime === 'audio/webm;codecs=opus',
        createMediaRecorder,
        createAudioContext: () => context,
        now: () => currentNow,
      },
    );

    currentNow += VOICE_LEVEL_SAMPLE_INTERVAL_MS;
    vi.advanceTimersByTime(VOICE_LEVEL_SAMPLE_INTERVAL_MS);
    currentNow += VOICE_LEVEL_SAMPLE_INTERVAL_MS;
    vi.advanceTimersByTime(VOICE_LEVEL_SAMPLE_INTERVAL_MS);
    currentNow += 920;
    const clip = await session.stop();

    // Then
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    expect(createMediaRecorder).toHaveBeenCalledWith(stream, {
      mimeType: 'audio/webm;codecs=opus',
      audioBitsPerSecond: VOICE_RECORDER_BITRATE,
    });
    expect(levels.length).toBeGreaterThanOrEqual(2);
    expect(levels[0]).toBe(0);
    expect(levels[1]).toBeGreaterThan(20);
    expect(elapsed[0]).toBe(0);
    expect(clip.bytes).toEqual(audioBytes);
    expect(clip.mimeType).toBe('audio/webm;codecs=opus');
    expect(clip.durationMs).toBe(1_000);
    expect(clip.waveform).toHaveLength(48);
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('rilascia immediatamente microfono e AudioContext quando la registrazione viene annullata', async () => {
    // Given
    vi.useFakeTimers();
    const { stream, track } = createFakeStream();
    const recorder = createFakeRecorder(
      new Uint8Array([1, 2, 3]),
      'audio/webm',
    );
    const { close, context } = createFakeAudioContext([0.2]);

    const session = await createVoiceRecordingSession(
      { onLevel: vi.fn(), onElapsedMs: vi.fn() },
      {
        mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) },
        createMediaRecorder: () => recorder,
        createAudioContext: () => context,
      },
    );

    // When
    session.cancel();

    // Then
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    await expect(session.stop()).rejects.toThrow(/annullata/i);
  });

  it('arresta automaticamente al raggiungimento della durata massima e invoca onAutoStop', async () => {
    // Given
    vi.useFakeTimers();
    let currentNow = 500;
    const { stream, track } = createFakeStream();
    const recorder = createFakeRecorder(
      new Uint8Array([5, 6, 7, 8]),
      'audio/webm',
    );
    const { close, context } = createFakeAudioContext([0.25]);
    const onAutoStop = vi.fn<(clip: RecordedVoiceClip) => void>();

    // When
    await createVoiceRecordingSession(
      {
        onLevel: vi.fn(),
        onElapsedMs: vi.fn(),
        onAutoStop,
      },
      {
        mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) },
        createMediaRecorder: () => recorder,
        createAudioContext: () => context,
        now: () => currentNow,
        maxDurationMs: 2_000,
      },
    );

    currentNow += 2_000;
    await vi.advanceTimersByTimeAsync(2_000);

    // Then
    expect(onAutoStop).toHaveBeenCalledTimes(1);
    expect(onAutoStop.mock.calls[0][0].durationMs).toBe(2_000);
    expect(onAutoStop.mock.calls[0][0].bytes).toEqual(
      new Uint8Array([5, 6, 7, 8]),
    );
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('mappa i rifiuti di permesso e gli errori hardware microfono in italiano', async () => {
    // Given
    const errorCases: Array<[string, string]> = [
      [
        'NotAllowedError',
        'Accesso al microfono negato. Consenti il microfono nelle impostazioni del browser per inviare messaggi vocali.',
      ],
      [
        'PermissionDeniedError',
        'Accesso al microfono negato. Consenti il microfono nelle impostazioni del browser per inviare messaggi vocali.',
      ],
      ['NotFoundError', 'Nessun microfono rilevato su questo dispositivo.'],
      [
        'NotReadableError',
        "Il microfono è già in uso da un'altra applicazione.",
      ],
    ];

    // When / Then
    for (const [errorName, expectedMessage] of errorCases) {
      const domError = new DOMException('blocked', errorName);
      await expect(
        createVoiceRecordingSession(
          { onLevel: vi.fn(), onElapsedMs: vi.fn() },
          {
            mediaDevices: {
              getUserMedia: vi.fn().mockRejectedValue(domError),
            },
            createMediaRecorder: () =>
              createFakeRecorder(new Uint8Array([1]), 'audio/webm'),
          },
        ),
      ).rejects.toThrow(expectedMessage);
    }

    await expect(
      createVoiceRecordingSession(
        { onLevel: vi.fn(), onElapsedMs: vi.fn() },
        {
          isSecureContext: false,
          mediaDevices: { getUserMedia: vi.fn() },
          createMediaRecorder: () =>
            createFakeRecorder(new Uint8Array([1]), 'audio/webm'),
        },
      ),
    ).rejects.toThrow('Registrazione vocale non supportata in questo browser.');
  });

  it('chiude AudioContext nel catch se createMediaStreamSource lancia senza interrompere la registrazione (L1)', async () => {
    // Given: AudioContext creato correttamente ma createMediaStreamSource fallisce
    vi.useFakeTimers();
    const { stream } = createFakeStream();
    const recorder = createFakeRecorder(
      new Uint8Array([9, 8, 7]),
      'audio/webm',
    );
    const close = vi.fn().mockResolvedValue(undefined);
    const brokenAudioContext: AudioContextLike = {
      state: 'running',
      createAnalyser: () => ({
        fftSize: 256,
        frequencyBinCount: 128,
      }),
      createMediaStreamSource: () => {
        throw new Error('media stream source error');
      },
      close,
    };

    // When: avviamo la registrazione vocale
    const session = await createVoiceRecordingSession(
      { onLevel: vi.fn(), onElapsedMs: vi.fn() },
      {
        mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) },
        createMediaRecorder: () => recorder,
        createAudioContext: () => brokenAudioContext,
      },
    );

    // Then: AudioContext parzialmente inizializzato viene chiuso nel catch e la registrazione continua regolarmente
    expect(close).toHaveBeenCalledTimes(1);
    const clip = await session.stop();
    expect(clip.bytes).toEqual(new Uint8Array([9, 8, 7]));
  });

  it('normalizza spazi/virgolette nel MIME del MediaRecorder e ripara il container WebM Firefox allo stop', async () => {
    // Given: un WebM minimale stile Firefox con Duration 0.0 (float32) e SimpleBlock audio con flags = 0x00
    vi.useFakeTimers();
    let currentNow = 20_000;
    const { stream } = createFakeStream();
    const firefoxWebm = new Uint8Array([
      // EBML header (len 6): DocType "webm"
      0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d,
      // Segment (unknown size)
      0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      // Info (len 7): Duration float32 = 0.0
      0x15, 0x49, 0xa9, 0x66, 0x87, 0x44, 0x89, 0x84, 0x00, 0x00, 0x00, 0x00,
      // Tracks (len 8) -> TrackEntry (len 6): TrackNumber=1, TrackType=2 (audio)
      0x16,
      0x54, 0xae, 0x6b, 0x88, 0xae, 0x86, 0xd7, 0x81, 0x01, 0x83, 0x81, 0x02,
      // Cluster (unknown size) -> SimpleBlock (len 6): track 1, tc=0, flags=0x00, payload=[0xfc, 0x01]
      0x1f,
      0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xa3,
      0x86, 0x81, 0x00, 0x00, 0x00, 0xfc, 0x01,
    ]);
    const durationOffset = 12 + 12 + 5 + 3;
    const flagsOffset = firefoxWebm.length - 3;
    const recorder = createFakeRecorder(
      firefoxWebm,
      ' audio/webm; codecs="opus" ',
    );

    // When: avvia, avanza di 2.5s e ferma la registrazione
    const session = await createVoiceRecordingSession(
      { onLevel: vi.fn(), onElapsedMs: vi.fn() },
      {
        mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) },
        isTypeSupported: () => true,
        createMediaRecorder: () => recorder,
        createAudioContext: () => undefined,
        now: () => currentNow,
      },
    );
    currentNow += 2_500;
    const clip = await session.stop();

    // Then: MIME normalizzato senza spazi/virgolette, Duration valorizzata e keyframe flag impostato
    expect(clip.mimeType).toBe('audio/webm;codecs=opus');
    expect(clip.durationMs).toBe(2_500);
    expect(clip.bytes[flagsOffset]).toBe(0x80);
    const view = new DataView(
      clip.bytes.buffer,
      clip.bytes.byteOffset,
      clip.bytes.byteLength,
    );
    expect(view.getFloat32(durationOffset, false)).toBeCloseTo(2_500, 3);
  });
});

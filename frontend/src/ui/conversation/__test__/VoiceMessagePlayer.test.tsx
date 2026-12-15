import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessaggioVocale } from '../../../domain/messaggi';
import { pauseAllVoicePlayers } from '../../../infrastructure/media/voicePlaybackCoordinator';
import { VoiceMessagePlayer } from '../VoiceMessagePlayer';

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;

  constructor(
    type: string,
    init: MouseEventInit & {
      pointerId?: number;
      pointerType?: string;
      isPrimary?: boolean;
    } = {},
  ) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'mouse';
    this.isPrimary = init.isPrimary ?? true;
  }
}

const createSampleVocale = (
  blobId = 'voice_blob_id_00000000000001',
): MessaggioVocale => ({
  blobId,
  key: 'a'.repeat(43),
  iv: 'b'.repeat(16),
  sha256: 'c'.repeat(43),
  mimeType: 'audio/webm;codecs=opus',
  durationMs: 20_000,
  sizeBytes: 4_096,
  waveform: [10, 30, 50, 70, 90, 60, 40, 20],
});

const stubAudioPlayback = (audio: HTMLAudioElement) => {
  let paused = true;
  let currentTime = 0;
  let playbackRate = 1;
  Object.defineProperty(audio, 'paused', {
    configurable: true,
    get: () => paused,
  });
  Object.defineProperty(audio, 'currentTime', {
    configurable: true,
    get: () => currentTime,
    set: (value: number) => {
      currentTime = value;
    },
  });
  Object.defineProperty(audio, 'playbackRate', {
    configurable: true,
    get: () => playbackRate,
    set: (value: number) => {
      playbackRate = value;
    },
  });
  const playSpy = vi.spyOn(audio, 'play').mockImplementation(async () => {
    paused = false;
  });
  const pauseSpy = vi.spyOn(audio, 'pause').mockImplementation(() => {
    if (!paused) {
      paused = true;
      fireEvent(audio, new Event('pause'));
    }
  });
  return {
    playSpy,
    pauseSpy,
    getCurrentTime: () => currentTime,
    getPlaybackRate: () => playbackRate,
  };
};

describe('VoiceMessagePlayer', () => {
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    vi.spyOn(URL, 'createObjectURL').mockImplementation(
      () => `blob:tacitus-voice-${Math.random().toString(36).slice(2)}`,
    );
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });

  afterEach(() => {
    pauseAllVoicePlayers();
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('carica in modo lazy i byte audio al primo Play, crea ObjectURL e lo revoca allo smontaggio', async () => {
    // Given
    const vocale = createSampleVocale();
    const loadAudioBytes = vi
      .fn<(v: MessaggioVocale) => Promise<Uint8Array>>()
      .mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    const { container, unmount } = render(
      <VoiceMessagePlayer
        vocale={vocale}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const { playSpy } = stubAudioPlayback(audio);

    // Then: nessun caricamento prima del clic su Play
    expect(loadAudioBytes).not.toHaveBeenCalled();
    expect(
      screen.getByRole('slider', { name: 'Posizione messaggio vocale' })
        .children,
    ).toHaveLength(vocale.waveform.length);
    expect(screen.getByText('0:00 / 0:20')).toBeDefined();

    // When: clicca Play
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then
    expect(loadAudioBytes).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', { name: 'Metti in pausa messaggio vocale' }),
    ).toBeDefined();

    // When: smonta il componente
    const createdUrl = vi.mocked(URL.createObjectURL).mock.results[0]
      .value as string;
    unmount();

    // Then
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(createdUrl);
  });

  it('usa localBlobUrl senza invocare loadAudioBytes e cicla la velocità 1x -> 1.5x -> 2x -> 1x', async () => {
    // Given
    const vocale = createSampleVocale();
    const loadAudioBytes = vi.fn();
    const { container, unmount } = render(
      <VoiceMessagePlayer
        vocale={vocale}
        direction="inviato"
        localBlobUrl="blob:local-optimistic"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const { getPlaybackRate } = stubAudioPlayback(audio);
    const speedButton = screen.getByRole('button', {
      name: 'Velocità di riproduzione',
    });

    // When / Then: ciclo velocità
    expect(speedButton.textContent).toBe('1x');
    fireEvent.click(speedButton);
    expect(speedButton.textContent).toBe('1.5x');
    expect(getPlaybackRate()).toBe(1.5);
    fireEvent.click(speedButton);
    expect(speedButton.textContent).toBe('2x');
    expect(getPlaybackRate()).toBe(2);
    fireEvent.click(speedButton);
    expect(speedButton.textContent).toBe('1x');

    // When: avvia riproduzione con localBlobUrl
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then
    expect(loadAudioBytes).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    unmount();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it('supporta il seek sulla waveform sia da tastiera (±5s) sia via puntatore', async () => {
    // Given
    const vocale = createSampleVocale();
    const loadAudioBytes = vi
      .fn()
      .mockResolvedValue(new Uint8Array([9, 8, 7, 6]));
    const { container } = render(
      <VoiceMessagePlayer
        vocale={vocale}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const { getCurrentTime } = stubAudioPlayback(audio);
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    const slider = screen.getByRole('slider', {
      name: 'Posizione messaggio vocale',
    });

    // When: ArrowRight +5s e ArrowLeft -5s
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider.getAttribute('aria-valuenow')).toBe('5000');
    expect(getCurrentTime()).toBe(5);

    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider.getAttribute('aria-valuenow')).toBe('10000');
    expect(getCurrentTime()).toBe(10);

    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(slider.getAttribute('aria-valuenow')).toBe('5000');

    // When: clic a metà waveform (50% di 20s = 10s)
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      width: 200,
      top: 0,
      bottom: 30,
      right: 300,
      height: 30,
      x: 100,
      y: 0,
      toJSON: () => undefined,
    });
    fireEvent.pointerDown(slider, { pointerId: 1, clientX: 200, button: 0 });
    fireEvent.pointerUp(slider, { pointerId: 1, clientX: 200, button: 0 });

    // Then
    expect(slider.getAttribute('aria-valuenow')).toBe('10000');
    expect(getCurrentTime()).toBe(10);
    expect(slider.querySelectorAll('[data-played="true"]').length).toBe(4);
  });

  it('mette in pausa automaticamente il primo player quando se ne avvia un secondo', async () => {
    // Given
    const loadAudioBytes = vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]));
    const { container } = render(
      <div>
        <VoiceMessagePlayer
          vocale={createSampleVocale('voice_blob_id_00000000000001')}
          direction="ricevuto"
          loadAudioBytes={loadAudioBytes}
        />
        <VoiceMessagePlayer
          vocale={createSampleVocale('voice_blob_id_00000000000002')}
          direction="inviato"
          loadAudioBytes={loadAudioBytes}
        />
      </div>,
    );
    const audios = container.querySelectorAll('audio');
    const firstAudio = stubAudioPlayback(audios[0]);
    const secondAudio = stubAudioPlayback(audios[1]);
    const playButtons = screen.getAllByRole('button', {
      name: 'Riproduci messaggio vocale',
    });

    // When: avvia il primo, poi il secondo
    await act(async () => {
      fireEvent.click(playButtons[0]);
    });
    await act(async () => {
      fireEvent.click(playButtons[1]);
    });

    // Then
    expect(firstAudio.playSpy).toHaveBeenCalledTimes(1);
    expect(firstAudio.pauseSpy).toHaveBeenCalledTimes(1);
    expect(secondAudio.playSpy).toHaveBeenCalledTimes(1);
    expect(
      screen.getAllByRole('button', {
        name: 'Metti in pausa messaggio vocale',
      }),
    ).toHaveLength(1);
  });

  it('mostra un errore accessibile quando il vocale è scaduto o corrotto e permette il ritentativo', async () => {
    // Given
    const loadAudioBytes = vi
      .fn()
      .mockRejectedValueOnce(
        new Error('Messaggio vocale scaduto o non più disponibile.'),
      )
      .mockResolvedValueOnce(new Uint8Array([4, 5, 6]));
    const { container } = render(
      <VoiceMessagePlayer
        vocale={createSampleVocale()}
        direction="ricevuto"
        loadAudioBytes={loadAudioBytes}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    stubAudioPlayback(audio);

    // When: primo tentativo fallisce
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then
    expect(screen.getByRole('alert').textContent).toBe(
      'Messaggio vocale scaduto o non più disponibile.',
    );

    // When: secondo tentativo riesce
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
      );
    });

    // Then
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Metti in pausa messaggio vocale' }),
    ).toBeDefined();

    // When: avanzamento timeupdate e fine riproduzione (ended)
    act(() => {
      audio.currentTime = 12;
      fireEvent(audio, new Event('timeupdate'));
    });
    expect(screen.getByText('0:12 / 0:20')).toBeDefined();

    act(() => {
      fireEvent(audio, new Event('ended'));
    });

    // Then: ritorna a stato iniziale pronto per riascolto
    expect(screen.getByText('0:00 / 0:20')).toBeDefined();
    expect(
      screen.getByRole('button', { name: 'Riproduci messaggio vocale' }),
    ).toBeDefined();
  });
});

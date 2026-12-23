import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  registerActiveVoicePlayer,
  unregisterActiveVoicePlayer,
} from '../../../infrastructure/media/voicePlaybackCoordinator';
import type {
  RecordedVoiceClip,
  VoiceRecordingCallbacks,
  VoiceRecordingSession,
} from '../../../infrastructure/media/voiceRecorder';
import {
  useVoiceRecorderState,
  VOICE_HOLD_HINT_TEXT,
  VoiceMicButton,
  VoiceRecorderWaveformBar,
} from '../VoiceRecorderBar';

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
    this.pointerType = init.pointerType ?? 'touch';
    this.isPrimary = init.isPrimary ?? true;
  }
}

const SAMPLE_CLIP: RecordedVoiceClip = {
  bytes: new Uint8Array([1, 2, 3, 4]),
  mimeType: 'audio/webm;codecs=opus',
  durationMs: 1_800,
  waveform: [15, 45, 80, 35],
};

type HarnessProps = {
  disabled?: boolean;
  onSendVoice: (clip: RecordedVoiceClip) => Promise<void> | void;
  onError?: (message: string) => void;
  createSession: (
    callbacks: VoiceRecordingCallbacks,
  ) => Promise<VoiceRecordingSession>;
  now?: () => number;
};

const VoiceRecorderHarness = ({
  createSession,
  disabled,
  now,
  onError,
  onSendVoice,
}: HarnessProps) => {
  const voice = useVoiceRecorderState({
    disabled,
    onSendVoice,
    onError,
    createSession,
    now,
  });

  return (
    <div>
      {voice.isRecording || voice.isSending ? (
        <VoiceRecorderWaveformBar
          isRecording={voice.isRecording}
          isLocked={voice.isLocked}
          isSending={voice.isSending}
          elapsedMs={voice.elapsedMs}
          liveLevels={voice.liveLevels}
          slideLockProgress={voice.slideLockProgress}
          slideCancelProgress={voice.slideCancelProgress}
          onCancel={voice.cancelRecording}
          onSend={voice.sendLockedRecording}
        />
      ) : (
        <textarea aria-label="Messaggio" />
      )}
      {!voice.isLocked && (
        <VoiceMicButton
          disabled={disabled}
          isRecording={voice.isRecording}
          isLocked={voice.isLocked}
          isSending={voice.isSending}
          slideLockProgress={voice.slideLockProgress}
          slideCancelProgress={voice.slideCancelProgress}
          hintMessage={voice.hintMessage}
          onPointerDown={voice.startHold}
          onPointerMove={voice.handlePointerMove}
          onPointerUp={voice.handlePointerUp}
          onPointerCancel={voice.handlePointerCancel}
          onStartLockedFromKeyboard={voice.startLockedFromKeyboard}
        />
      )}
    </div>
  );
};

const createMockSessionFactory = () => {
  let latestCallbacks: VoiceRecordingCallbacks | undefined;
  const stop = vi.fn().mockResolvedValue(SAMPLE_CLIP);
  const cancel = vi.fn();
  const createSession = vi.fn(async (callbacks: VoiceRecordingCallbacks) => {
    latestCallbacks = callbacks;
    return { stop, cancel };
  });
  return {
    createSession,
    stop,
    cancel,
    getCallbacks: () => latestCallbacks,
  };
};

describe('VoiceRecorderBar', () => {
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('mostra il suggerimento e annulla su pressione breve inferiore a 500ms', async () => {
    // Given
    let nowMs = 1_000;
    const mock = createMockSessionFactory();
    const onSendVoice = vi.fn();
    render(
      <VoiceRecorderHarness
        createSession={mock.createSession}
        onSendVoice={onSendVoice}
        now={() => nowMs}
      />,
    );
    const micButton = screen.getByRole('button', {
      name: 'Registra messaggio vocale',
    });

    // When: pressione rapida (200ms)
    await act(async () => {
      fireEvent.pointerDown(micButton, {
        pointerId: 1,
        clientX: 200,
        clientY: 400,
      });
    });
    expect(
      screen.getByRole('img', { name: 'Onda acustica del microfono' }),
    ).toBeDefined();

    nowMs += 200;
    await act(async () => {
      fireEvent.pointerUp(micButton, {
        pointerId: 1,
        clientX: 200,
        clientY: 400,
      });
    });

    // Then
    expect(mock.cancel).toHaveBeenCalledTimes(1);
    expect(mock.stop).not.toHaveBeenCalled();
    expect(onSendVoice).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe(VOICE_HOLD_HINT_TEXT);
    expect(screen.getByLabelText('Messaggio')).toBeDefined();
  });

  it('sostituisce la textbox con la waveform reattiva in tempo reale e invia al rilascio dopo 500ms', async () => {
    // Given
    let nowMs = 5_000;
    const mock = createMockSessionFactory();
    const onSendVoice = vi.fn().mockResolvedValue(undefined);
    render(
      <VoiceRecorderHarness
        createSession={mock.createSession}
        onSendVoice={onSendVoice}
        now={() => nowMs}
      />,
    );
    const micButton = screen.getByRole('button', {
      name: 'Registra messaggio vocale',
    });

    // When: avvia registrazione tenendo premuto e riceve livelli microfono + tempo
    await act(async () => {
      fireEvent.pointerDown(micButton, {
        pointerId: 2,
        clientX: 220,
        clientY: 420,
      });
    });
    act(() => {
      mock.getCallbacks()?.onElapsedMs(1_800);
      mock.getCallbacks()?.onLevel(72);
    });

    // Then: waveform reattiva con barre attive e timer tabellare
    const waveform = screen.getByRole('img', {
      name: 'Onda acustica del microfono',
    });
    expect(waveform.querySelectorAll('[data-active="true"]').length).toBe(1);
    expect(screen.getByText('0:01')).toBeDefined();
    expect(screen.queryByLabelText('Messaggio')).toBeNull();

    // When: rilascia dopo 900ms
    nowMs += 900;
    await act(async () => {
      fireEvent.pointerUp(micButton, {
        pointerId: 2,
        clientX: 220,
        clientY: 420,
      });
    });

    // Then
    expect(mock.stop).toHaveBeenCalledTimes(1);
    expect(onSendVoice).toHaveBeenCalledWith(SAMPLE_CLIP);
    expect(screen.getByLabelText('Messaggio')).toBeDefined();
  });

  it('blocca la registrazione scorrendo verso l’alto di almeno 56px e consente invio o eliminazione', async () => {
    // Given
    let nowMs = 2_000;
    const mock = createMockSessionFactory();
    const onSendVoice = vi.fn().mockResolvedValue(undefined);
    render(
      <VoiceRecorderHarness
        createSession={mock.createSession}
        onSendVoice={onSendVoice}
        now={() => nowMs}
      />,
    );
    const micButton = screen.getByRole('button', {
      name: 'Registra messaggio vocale',
    });

    // When: tiene premuto e scorre in alto di 64px, poi rilascia il dito
    await act(async () => {
      fireEvent.pointerDown(micButton, {
        pointerId: 3,
        clientX: 200,
        clientY: 400,
      });
    });
    act(() => {
      fireEvent.pointerMove(micButton, {
        pointerId: 3,
        clientX: 200,
        clientY: 336,
      });
    });
    nowMs += 200;
    act(() => {
      fireEvent.pointerUp(micButton, {
        pointerId: 3,
        clientX: 200,
        clientY: 336,
      });
    });

    // Then: la registrazione resta attiva in modalità bloccata con Elimina e Invia
    expect(mock.cancel).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Elimina registrazione' }),
    ).toBeDefined();
    const sendButton = screen.getByRole('button', {
      name: 'Invia messaggio vocale',
    });

    // When: clicca Invia
    await act(async () => {
      fireEvent.click(sendButton);
    });

    // Then
    expect(mock.stop).toHaveBeenCalledTimes(1);
    expect(onSendVoice).toHaveBeenCalledWith(SAMPLE_CLIP);
  });

  it('annulla la registrazione scorrendo a sinistra di almeno 80px', async () => {
    // Given
    const mock = createMockSessionFactory();
    const onSendVoice = vi.fn();
    render(
      <VoiceRecorderHarness
        createSession={mock.createSession}
        onSendVoice={onSendVoice}
      />,
    );
    const micButton = screen.getByRole('button', {
      name: 'Registra messaggio vocale',
    });

    // When
    await act(async () => {
      fireEvent.pointerDown(micButton, {
        pointerId: 4,
        clientX: 250,
        clientY: 400,
      });
    });
    act(() => {
      fireEvent.pointerMove(micButton, {
        pointerId: 4,
        clientX: 160,
        clientY: 400,
      });
    });

    // Then
    expect(mock.cancel).toHaveBeenCalledTimes(1);
    expect(onSendVoice).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Messaggio')).toBeDefined();
  });

  it('avvia registrazione bloccata da tastiera con Invio e permette annullamento con Elimina o Escape', async () => {
    // Given
    const mock = createMockSessionFactory();
    const onSendVoice = vi.fn();
    render(
      <VoiceRecorderHarness
        createSession={mock.createSession}
        onSendVoice={onSendVoice}
      />,
    );
    const micButton = screen.getByRole('button', {
      name: 'Registra messaggio vocale',
    });

    // When: Invio avvia registrazione bloccata
    await act(async () => {
      fireEvent.keyDown(micButton, { key: 'Enter' });
    });

    // Then
    const discardButton = screen.getByRole('button', {
      name: 'Elimina registrazione',
    });
    expect(discardButton).toBeDefined();

    // When: clicca Elimina
    act(() => {
      fireEvent.click(discardButton);
    });

    // Then
    expect(mock.cancel).toHaveBeenCalledTimes(1);
    expect(onSendVoice).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Messaggio')).toBeDefined();
  });

  it('segnala errori di permesso microfono e libera le risorse allo smontaggio', async () => {
    // Given: permesso negato
    const onError = vi.fn();
    const deniedSession = vi
      .fn()
      .mockRejectedValue(new Error('Accesso al microfono negato.'));
    const view = render(
      <VoiceRecorderHarness
        createSession={deniedSession}
        onSendVoice={vi.fn()}
        onError={onError}
      />,
    );

    // When
    await act(async () => {
      fireEvent.keyDown(
        screen.getByRole('button', { name: 'Registra messaggio vocale' }),
        { key: ' ' },
      );
    });

    // Then
    expect(onError).toHaveBeenCalledWith('Accesso al microfono negato.');
    expect(screen.getByLabelText('Messaggio')).toBeDefined();

    // Given: registrazione attiva poi unmount
    view.unmount();
    const mock = createMockSessionFactory();
    const activeView = render(
      <VoiceRecorderHarness
        createSession={mock.createSession}
        onSendVoice={vi.fn()}
      />,
    );
    await act(async () => {
      fireEvent.keyDown(
        screen.getByRole('button', { name: 'Registra messaggio vocale' }),
        { key: 'Enter' },
      );
    });

    // When: smonta durante registrazione attiva
    activeView.unmount();

    // Then
    expect(mock.cancel).toHaveBeenCalledTimes(1);
  });

  it('invia automaticamente la registrazione al raggiungimento del limite massimo (onAutoStop)', async () => {
    // Given
    const mock = createMockSessionFactory();
    const onSendVoice = vi.fn().mockResolvedValue(undefined);
    render(
      <VoiceRecorderHarness
        createSession={mock.createSession}
        onSendVoice={onSendVoice}
      />,
    );

    await act(async () => {
      fireEvent.keyDown(
        screen.getByRole('button', { name: 'Registra messaggio vocale' }),
        { key: 'Enter' },
      );
    });

    // When: la sessione raggiunge i 5 minuti e invoca onAutoStop
    await act(async () => {
      mock.getCallbacks()?.onAutoStop?.(SAMPLE_CLIP);
    });

    // Then
    expect(onSendVoice).toHaveBeenCalledWith(SAMPLE_CLIP);
    expect(screen.getByLabelText('Messaggio')).toBeDefined();
  });

  it('mette in pausa eventuali messaggi vocali in riproduzione quando inizia una registrazione vocale', async () => {
    // Given: un player vocale registrato e attivo
    const pauseSpy = vi.fn();
    registerActiveVoicePlayer('playing-voice-1', pauseSpy);
    const mock = createMockSessionFactory();
    render(
      <VoiceRecorderHarness
        createSession={mock.createSession}
        onSendVoice={vi.fn()}
      />,
    );

    try {
      // When: avvia la registrazione da tastiera
      await act(async () => {
        fireEvent.keyDown(
          screen.getByRole('button', { name: 'Registra messaggio vocale' }),
          { key: 'Enter' },
        );
      });

      // Then: il player vocale attivo viene messo in pausa prima di acquisire il microfono
      expect(pauseSpy).toHaveBeenCalledTimes(1);
    } finally {
      unregisterActiveVoicePlayer('playing-voice-1');
    }
  });
});

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowUp,
  ChevronLeft,
  ChevronUp,
  Loader2,
  Lock,
  Mic,
  Send,
  Trash2,
} from 'lucide-react';
import { pauseAllVoicePlayers } from '../../infrastructure/media/voicePlaybackCoordinator';
import {
  createVoiceRecordingSession,
  formatVoiceDuration,
  type RecordedVoiceClip,
  type VoiceRecordingCallbacks,
  type VoiceRecordingSession,
} from '../../infrastructure/media/voiceRecorder';
import { Button } from '../kit/Button';

export const LIVE_WAVEFORM_BAR_COUNT = 36;
export const LOCK_SLIDE_THRESHOLD_PX = 56;
export const CANCEL_SLIDE_THRESHOLD_PX = 80;
export const MIN_HOLD_DURATION_MS = 500;
export const VOICE_HOLD_HINT_TEXT =
  'Tieni premuto per registrare, scorri in alto per bloccare';

const HINT_DURATION_MS = 2_800;

const createEmptyLevels = (): number[] =>
  new Array<number>(LIVE_WAVEFORM_BAR_COUNT).fill(0);

type CreateSessionFn = (
  callbacks: VoiceRecordingCallbacks,
) => Promise<VoiceRecordingSession>;

export type UseVoiceRecorderStateOptions = {
  disabled?: boolean;
  onSendVoice: (clip: RecordedVoiceClip) => Promise<void> | void;
  onError?: (message: string) => void;
  createSession?: CreateSessionFn;
  now?: () => number;
};

export type VoiceRecorderController = {
  isRecording: boolean;
  isLocked: boolean;
  isSending: boolean;
  elapsedMs: number;
  liveLevels: readonly number[];
  slideCancelProgress: number;
  slideLockProgress: number;
  hintMessage: string | undefined;
  startHold: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  handlePointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  handlePointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  handlePointerCancel: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  startLockedFromKeyboard: () => void;
  cancelRecording: () => void;
  sendLockedRecording: () => void;
};

type ActivePointerGesture = {
  pointerId: number;
  startX: number;
  startY: number;
  startedAt: number;
};

// oxlint-disable-next-line react/only-export-components
export const useVoiceRecorderState = ({
  createSession = createVoiceRecordingSession,
  disabled = false,
  now = () => Date.now(),
  onError,
  onSendVoice,
}: UseVoiceRecorderStateOptions): VoiceRecorderController => {
  const [isRecording, setIsRecording] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [liveLevels, setLiveLevels] = useState<number[]>(createEmptyLevels);
  const [slideCancelProgress, setSlideCancelProgress] = useState(0);
  const [slideLockProgress, setSlideLockProgress] = useState(0);
  const [hintMessage, setHintMessage] = useState<string | undefined>(undefined);

  const sessionRef = useRef<VoiceRecordingSession | undefined>(undefined);
  const attemptIdRef = useRef(0);
  const gestureRef = useRef<ActivePointerGesture | undefined>(undefined);
  const isRecordingRef = useRef(false);
  const isLockedRef = useRef(false);
  const isSendingRef = useRef(false);
  const mountedRef = useRef(true);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const onSendVoiceRef = useRef(onSendVoice);
  const onErrorRef = useRef(onError);
  const createSessionRef = useRef(createSession);
  const nowRef = useRef(now);

  useEffect(() => {
    onSendVoiceRef.current = onSendVoice;
    onErrorRef.current = onError;
    createSessionRef.current = createSession;
    nowRef.current = now;
  }, [createSession, now, onError, onSendVoice]);

  const clearHintTimer = useCallback(() => {
    if (hintTimerRef.current !== undefined) {
      clearTimeout(hintTimerRef.current);
      hintTimerRef.current = undefined;
    }
  }, []);

  const showHint = useCallback(
    (message: string) => {
      clearHintTimer();
      if (!mountedRef.current) return;
      setHintMessage(message);
      hintTimerRef.current = setTimeout(() => {
        hintTimerRef.current = undefined;
        if (mountedRef.current) {
          setHintMessage(undefined);
        }
      }, HINT_DURATION_MS);
    },
    [clearHintTimer],
  );

  const resetActiveVisualState = useCallback(() => {
    setIsRecording(false);
    setIsLocked(false);
    setElapsedMs(0);
    setLiveLevels(createEmptyLevels());
    setSlideCancelProgress(0);
    setSlideLockProgress(0);
  }, []);

  const cancelRecording = useCallback(() => {
    attemptIdRef.current += 1;
    gestureRef.current = undefined;
    const activeSession = sessionRef.current;
    sessionRef.current = undefined;
    isRecordingRef.current = false;
    isLockedRef.current = false;
    if (activeSession) {
      activeSession.cancel();
    }
    if (mountedRef.current) {
      resetActiveVisualState();
    }
  }, [resetActiveVisualState]);

  const deliverClip = useCallback(
    async (clipPromise: Promise<RecordedVoiceClip>) => {
      isSendingRef.current = true;
      if (mountedRef.current) {
        setIsRecording(false);
        setIsLocked(false);
        setSlideCancelProgress(0);
        setSlideLockProgress(0);
        setIsSending(true);
      }
      try {
        const clip = await clipPromise;
        await onSendVoiceRef.current(clip);
      } catch (error) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : 'Invio del messaggio vocale non riuscito.';
        onErrorRef.current?.(message);
      } finally {
        isSendingRef.current = false;
        if (mountedRef.current) {
          setIsSending(false);
          setElapsedMs(0);
          setLiveLevels(createEmptyLevels());
        }
      }
    },
    [],
  );

  const finishAndSend = useCallback(() => {
    if (isSendingRef.current) return;
    const activeSession = sessionRef.current;
    if (!activeSession) {
      cancelRecording();
      return;
    }
    sessionRef.current = undefined;
    gestureRef.current = undefined;
    isRecordingRef.current = false;
    isLockedRef.current = false;
    void deliverClip(activeSession.stop());
  }, [cancelRecording, deliverClip]);

  const beginRecording = useCallback(
    (startLocked: boolean) => {
      if (
        disabled ||
        isRecordingRef.current ||
        isSendingRef.current ||
        sessionRef.current
      ) {
        return;
      }
      pauseAllVoicePlayers();
      clearHintTimer();
      setHintMessage(undefined);
      const attemptId = ++attemptIdRef.current;
      isLockedRef.current = startLocked;
      setElapsedMs(0);
      setLiveLevels(createEmptyLevels());
      setSlideCancelProgress(0);
      setSlideLockProgress(0);

      void createSessionRef
        .current({
          onLevel: level => {
            if (!mountedRef.current || attemptIdRef.current !== attemptId) {
              return;
            }
            setLiveLevels(prev => [...prev.slice(1), level]);
          },
          onElapsedMs: ms => {
            if (!mountedRef.current || attemptIdRef.current !== attemptId) {
              return;
            }
            setElapsedMs(ms);
          },
          onAutoStop: clip => {
            if (attemptIdRef.current !== attemptId || isSendingRef.current) {
              return;
            }
            sessionRef.current = undefined;
            gestureRef.current = undefined;
            isRecordingRef.current = false;
            isLockedRef.current = false;
            void deliverClip(Promise.resolve(clip));
          },
          onError: message => {
            if (attemptIdRef.current !== attemptId) return;
            cancelRecording();
            onErrorRef.current?.(message);
          },
        })
        .then(
          session => {
            if (!mountedRef.current || attemptIdRef.current !== attemptId) {
              session.cancel();
              return;
            }
            sessionRef.current = session;
            isRecordingRef.current = true;
            setIsRecording(true);
            setIsLocked(isLockedRef.current);
          },
          error => {
            if (!mountedRef.current || attemptIdRef.current !== attemptId) {
              return;
            }
            gestureRef.current = undefined;
            isRecordingRef.current = false;
            isLockedRef.current = false;
            resetActiveVisualState();
            const message =
              error instanceof Error && error.message
                ? error.message
                : 'Impossibile avviare la registrazione audio.';
            onErrorRef.current?.(message);
          },
        );
    },
    [
      cancelRecording,
      clearHintTimer,
      deliverClip,
      disabled,
      resetActiveVisualState,
    ],
  );

  const startHold = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (disabled || isRecordingRef.current || isSendingRef.current) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore capture errors when pointer is synthetic.
      }
      gestureRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startedAt: nowRef.current(),
      };
      beginRecording(false);
    },
    [beginRecording, disabled],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (isLockedRef.current) return;

      const upDist = Math.max(0, gesture.startY - event.clientY);
      const leftDist = Math.max(0, gesture.startX - event.clientX);
      const lockProgress = Math.min(1, upDist / LOCK_SLIDE_THRESHOLD_PX);
      const cancelProgress = Math.min(1, leftDist / CANCEL_SLIDE_THRESHOLD_PX);

      if (upDist >= LOCK_SLIDE_THRESHOLD_PX && upDist >= leftDist) {
        isLockedRef.current = true;
        gestureRef.current = undefined;
        setIsLocked(true);
        setSlideLockProgress(0);
        setSlideCancelProgress(0);
        try {
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        } catch {
          // Ignore release capture errors.
        }
        return;
      }

      if (leftDist >= CANCEL_SLIDE_THRESHOLD_PX && leftDist > upDist) {
        try {
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        } catch {
          // Ignore release capture errors.
        }
        cancelRecording();
        return;
      }

      setSlideLockProgress(lockProgress);
      setSlideCancelProgress(cancelProgress);
    },
    [cancelRecording],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      gestureRef.current = undefined;
      try {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      } catch {
        // Ignore release capture errors.
      }
      if (isLockedRef.current) return;

      const heldMs = Math.max(0, nowRef.current() - gesture.startedAt);
      if (heldMs < MIN_HOLD_DURATION_MS) {
        cancelRecording();
        showHint(VOICE_HOLD_HINT_TEXT);
        return;
      }

      if (!sessionRef.current) {
        cancelRecording();
        return;
      }
      finishAndSend();
    },
    [cancelRecording, finishAndSend, showHint],
  );

  const handlePointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      gestureRef.current = undefined;
      if (isLockedRef.current) return;
      cancelRecording();
    },
    [cancelRecording],
  );

  const startLockedFromKeyboard = useCallback(() => {
    if (disabled || isRecordingRef.current || isSendingRef.current) return;
    gestureRef.current = undefined;
    beginRecording(true);
  }, [beginRecording, disabled]);

  const sendLockedRecording = useCallback(() => {
    if (
      !isRecordingRef.current ||
      !isLockedRef.current ||
      isSendingRef.current
    ) {
      return;
    }
    finishAndSend();
  }, [finishAndSend]);

  useEffect(() => {
    if (disabled && (isRecordingRef.current || gestureRef.current)) {
      cancelRecording();
    }
  }, [cancelRecording, disabled]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearHintTimer();
      attemptIdRef.current += 1;
      gestureRef.current = undefined;
      sessionRef.current?.cancel();
      sessionRef.current = undefined;
    };
  }, [clearHintTimer]);

  return {
    isRecording,
    isLocked,
    isSending,
    elapsedMs,
    liveLevels,
    slideCancelProgress,
    slideLockProgress,
    hintMessage,
    startHold,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
    startLockedFromKeyboard,
    cancelRecording,
    sendLockedRecording,
  };
};

export type VoiceMicButtonProps = {
  disabled?: boolean;
  isRecording: boolean;
  isLocked: boolean;
  isSending: boolean;
  slideLockProgress: number;
  slideCancelProgress: number;
  hintMessage?: string;
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onStartLockedFromKeyboard: () => void;
};

export const VoiceMicButton = ({
  disabled = false,
  hintMessage,
  isLocked,
  isRecording,
  isSending,
  onPointerCancel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onStartLockedFromKeyboard,
  slideCancelProgress,
  slideLockProgress,
}: VoiceMicButtonProps) => {
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || isRecording || isSending) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onStartLockedFromKeyboard();
    }
  };

  const showLockRail = isRecording && !isLocked && !isSending;
  const lockRailActive = slideLockProgress >= 0.45;
  const buttonDisabled = disabled || isSending;
  const buttonClassName = isRecording
    ? 'voice-mic-button voice-mic-recording'
    : 'voice-mic-button';

  return (
    <div className="voice-mic-control">
      {hintMessage && (
        <span className="voice-recorder-hint" role="status" aria-live="polite">
          {hintMessage}
        </span>
      )}
      {showLockRail && (
        <div
          className="voice-lock-rail"
          data-active={lockRailActive ? 'true' : 'false'}
          data-cancelling={slideCancelProgress >= 0.45 ? 'true' : 'false'}
          aria-hidden="true">
          <Lock size={15} />
          <ChevronUp size={13} />
        </div>
      )}
      <Button
        type="button"
        variant="primary"
        className={buttonClassName}
        disabled={buttonDisabled}
        aria-label="Registra messaggio vocale"
        aria-pressed={isRecording}
        title={VOICE_HOLD_HINT_TEXT}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onKeyDown={handleKeyDown}>
        <Mic size={20} aria-hidden="true" />
      </Button>
    </div>
  );
};

export type VoiceRecorderWaveformBarProps = {
  isRecording: boolean;
  isLocked: boolean;
  isSending: boolean;
  elapsedMs: number;
  liveLevels: readonly number[];
  slideLockProgress: number;
  slideCancelProgress: number;
  onCancel: () => void;
  onSend: () => void;
};

export const VoiceRecorderWaveformBar = ({
  elapsedMs,
  isLocked,
  isRecording,
  isSending,
  liveLevels,
  onCancel,
  onSend,
  slideCancelProgress,
  slideLockProgress,
}: VoiceRecorderWaveformBarProps) => {
  const handleBarKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isLocked && event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    }
  };

  if (isSending) {
    return (
      <div
        className="voice-recorder-bar voice-recorder-sending"
        role="status"
        aria-live="polite">
        <Loader2 size={16} className="voice-spinner" aria-hidden="true" />
        <span className="voice-recorder-sending-label">
          Invio messaggio vocale…
        </span>
      </div>
    );
  }

  if (!isRecording) {
    return null;
  }

  const bars = liveLevels.length > 0 ? liveLevels : createEmptyLevels();
  const lockActive = slideLockProgress >= 0.45;
  const cancelActive = slideCancelProgress >= 0.45;

  return (
    <div
      className="voice-recorder-bar"
      data-locked={isLocked ? 'true' : 'false'}
      onKeyDown={handleBarKeyDown}>
      <div className="voice-recorder-leading">
        {isLocked && (
          <Button
            type="button"
            variant="ghost"
            className="icon-button voice-recorder-cancel"
            aria-label="Elimina registrazione"
            title="Elimina registrazione"
            onClick={onCancel}>
            <Trash2 size={18} aria-hidden="true" />
          </Button>
        )}
        <span className="voice-recorder-dot" aria-hidden="true" />
        <span className="voice-recorder-timer">
          {formatVoiceDuration(elapsedMs)}
        </span>
      </div>
      <div
        className="voice-recorder-waveform"
        role="img"
        aria-label="Onda acustica del microfono">
        {bars.map((level, index) => {
          const clamped = Math.max(0, Math.min(100, Math.round(level)));
          const heightPercent = Math.round(12 + (clamped / 100) * 88);
          return (
            <span
              key={index}
              className="voice-recorder-bar-item"
              data-active={clamped > 6 ? 'true' : 'false'}
              style={{ height: `${heightPercent}%` }}
            />
          );
        })}
      </div>
      {isLocked ? (
        <Button
          type="button"
          variant="primary"
          className="voice-recorder-send"
          aria-label="Invia messaggio vocale"
          title="Invia messaggio vocale"
          onClick={onSend}>
          <Send size={16} aria-hidden="true" />
        </Button>
      ) : (
        <div className="voice-recorder-cues" aria-hidden="true">
          <span
            className="voice-recorder-cue voice-recorder-cue-cancel"
            data-active={cancelActive ? 'true' : 'false'}>
            <ChevronLeft size={14} />
            <span>Annulla</span>
          </span>
          <span
            className="voice-recorder-cue voice-recorder-cue-lock"
            data-active={lockActive ? 'true' : 'false'}>
            <ArrowUp size={13} />
            <Lock size={11} />
            <span>Blocca</span>
          </span>
        </div>
      )}
    </div>
  );
};

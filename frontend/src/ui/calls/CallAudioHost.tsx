import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Volume2 } from 'lucide-react';
import { useSelector as useReduxSelector } from 'react-redux';
import { useChiamate } from '../../application/hooks/useChiamate';
import type { ChiamateState } from '../../application/store/chiamateSlice';
import type { IdentitaLocaleState } from '../../application/store/identitaLocaleSlice';
import {
  clampVolumePartecipante,
  DEFAULT_VOLUME_PARTECIPANTE,
} from '../../domain/chiamate';
import {
  attachParticipantGainNode,
  installGlobalAudioUnlockHandler,
  isSharedAudioContextRunning,
  resumeSharedAudioContext,
  subscribeAudioContextRunning,
  type ParticipantGainHandle,
} from '../../infrastructure/calls/callAudioMixer';
import { Button } from '../kit/Button';

type StateWithChiamate = {
  chiamate?: ChiamateState;
  identitaLocale?: IdentitaLocaleState;
};

type ChiamateWithVolumes = ReturnType<typeof useChiamate> & {
  volumiPartecipanti?: Readonly<Record<string, number>>;
};

type BlockedAudioState = {
  callId: string | undefined;
  keys: Record<string, boolean>;
};

const EMPTY_VOLUMES: Readonly<Record<string, number>> = {};
const EMPTY_BLOCKED_KEYS: Readonly<Record<string, boolean>> = {};

const isNotAllowedError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'name' in error &&
  (error as { name: unknown }).name === 'NotAllowedError';

const pickLiveAudioTrack = (
  stream?: MediaStream,
): MediaStreamTrack | undefined => {
  if (!stream || typeof stream.getAudioTracks !== 'function') {
    return undefined;
  }
  const liveTracks = stream
    .getAudioTracks()
    .filter(track => track.readyState !== 'ended');
  if (liveTracks.length === 0) return undefined;
  for (let i = liveTracks.length - 1; i >= 0; i -= 1) {
    if (!liveTracks[i].muted && liveTracks[i].enabled !== false) {
      return liveTracks[i];
    }
  }
  return liveTracks[liveTracks.length - 1];
};

const createAudioOnlyStream = (
  track: MediaStreamTrack,
  fallbackStream: MediaStream,
): MediaStream => {
  if (typeof MediaStream === 'function') {
    try {
      return new MediaStream([track]);
    } catch {
      return fallbackStream;
    }
  }
  return fallbackStream;
};

const applyAudioRouting = (
  element: HTMLAudioElement,
  gainHandle: ParticipantGainHandle | null,
  audioContextRunning: boolean,
  volumePercent: number,
): void => {
  const clamped = clampVolumePartecipante(volumePercent);
  if (audioContextRunning && gainHandle) {
    // Chromium crbug.com/933677: keep <audio> playing muted to pump WebRTC audio,
    // while outputting audible sound + 0..200% boost exclusively through Web Audio GainNode.
    element.muted = true;
    element.volume = 1;
    gainHandle.setVolume(clamped);
    gainHandle.setConnected(true);
    return;
  }
  gainHandle?.setConnected(false);
  element.muted = clamped === 0;
  element.volume = Math.min(1, clamped / 100);
};

const attemptPlayAudio = (
  element: HTMLAudioElement,
  onBlockedChange: (blocked: boolean) => void,
): void => {
  if (typeof element.play !== 'function') return;
  try {
    const result: unknown = element.play();
    if (
      typeof result === 'object' &&
      result !== null &&
      'then' in result &&
      typeof (result as Promise<unknown>).then === 'function'
    ) {
      void (result as Promise<unknown>).then(
        () => {
          onBlockedChange(false);
        },
        (error: unknown) => {
          if (isNotAllowedError(error)) {
            onBlockedChange(true);
          }
        },
      );
    } else {
      onBlockedChange(false);
    }
  } catch (error: unknown) {
    if (isNotAllowedError(error)) {
      onBlockedChange(true);
    }
  }
};

type RemoteAudioElementProps = {
  chiave: string;
  stream?: MediaStream;
  streamsVersion: number;
  volume: number;
  audioContextRunning: boolean;
  unlockNonce: number;
  onAutoplayBlockedChange: (chiave: string, blocked: boolean) => void;
};

const RemoteAudioElement = ({
  audioContextRunning,
  chiave,
  onAutoplayBlockedChange,
  stream,
  streamsVersion,
  unlockNonce,
  volume,
}: RemoteAudioElementProps) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const gainHandleRef = useRef<ParticipantGainHandle | null>(null);
  const volumeRef = useRef<number>(volume);
  const audioContextRunningRef = useRef<boolean>(audioContextRunning);
  const [trackRevision, setTrackRevision] = useState(0);

  useEffect(() => {
    volumeRef.current = volume;
    audioContextRunningRef.current = audioContextRunning;
  }, [audioContextRunning, volume]);

  useEffect(() => {
    if (!stream || typeof stream.addEventListener !== 'function') return;
    const handleTracksChanged = () => {
      setTrackRevision(rev => rev + 1);
    };
    stream.addEventListener('addtrack', handleTracksChanged);
    stream.addEventListener('removetrack', handleTracksChanged);
    return () => {
      stream.removeEventListener('addtrack', handleTracksChanged);
      stream.removeEventListener('removetrack', handleTracksChanged);
    };
  }, [stream]);

  const liveAudioTrack = useMemo(
    () => pickLiveAudioTrack(stream),
    // Re-evaluate live audio track when stream tracks mutate or streamsVersion bumps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stream, streamsVersion, trackRevision],
  );
  const liveAudioTrackId = liveAudioTrack?.id ?? '';

  const reportBlocked = useCallback(
    (blocked: boolean) => {
      onAutoplayBlockedChange(chiave, blocked);
    },
    [chiave, onAutoplayBlockedChange],
  );

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;

    if (!stream || !liveAudioTrack) {
      gainHandleRef.current?.dispose();
      gainHandleRef.current = null;
      el.srcObject = null;
      reportBlocked(false);
      return;
    }

    const audioOnlyStream = createAudioOnlyStream(liveAudioTrack, stream);
    const gainHandle =
      attachParticipantGainNode(audioOnlyStream, volumeRef.current) ?? null;
    gainHandleRef.current = gainHandle;

    el.srcObject = audioOnlyStream;
    const ctxRunning =
      audioContextRunningRef.current || isSharedAudioContextRunning();
    applyAudioRouting(el, gainHandle, ctxRunning, volumeRef.current);
    attemptPlayAudio(el, reportBlocked);

    const handleTrackEnded = () => {
      setTrackRevision(rev => rev + 1);
    };
    const handleTrackUnmute = () => {
      if (el.paused) {
        attemptPlayAudio(el, reportBlocked);
      }
    };
    const canListenTrack =
      typeof liveAudioTrack.addEventListener === 'function';
    if (canListenTrack) {
      liveAudioTrack.addEventListener('ended', handleTrackEnded);
      liveAudioTrack.addEventListener('unmute', handleTrackUnmute);
    }

    return () => {
      if (canListenTrack) {
        liveAudioTrack.removeEventListener('ended', handleTrackEnded);
        liveAudioTrack.removeEventListener('unmute', handleTrackUnmute);
      }
      gainHandleRef.current?.dispose();
      gainHandleRef.current = null;
      el.srcObject = null;
      reportBlocked(false);
    };
  }, [liveAudioTrack, liveAudioTrackId, reportBlocked, stream]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !stream || !liveAudioTrack) return;
    const ctxRunning = audioContextRunning || isSharedAudioContextRunning();
    applyAudioRouting(el, gainHandleRef.current, ctxRunning, volume);
  }, [audioContextRunning, liveAudioTrack, stream, volume]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !stream || !liveAudioTrack) return;
    if (el.paused || unlockNonce > 0) {
      attemptPlayAudio(el, reportBlocked);
    }
  }, [liveAudioTrack, reportBlocked, stream, streamsVersion, unlockNonce]);

  return (
    <audio
      ref={audioRef}
      autoPlay
      playsInline
      className="call-remote-audio"
      aria-hidden="true"
    />
  );
};

const CallAudioHost = () => {
  const chiamate = useChiamate() as ChiamateWithVolumes;
  const { chiamataAttiva, getRemoteStream, streamsVersion } = chiamate;
  const storeVolumes = useReduxSelector(
    (state: StateWithChiamate) => state.chiamate?.volumiPartecipanti,
  );
  const localTacitusId = useReduxSelector((state: StateWithChiamate) =>
    state.identitaLocale && 'identita' in state.identitaLocale
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );
  const volumiPartecipanti =
    chiamate.volumiPartecipanti ?? storeVolumes ?? EMPTY_VOLUMES;

  const [audioContextRunning, setAudioContextRunning] = useState<boolean>(
    isSharedAudioContextRunning,
  );
  const [unlockNonce, setUnlockNonce] = useState(0);
  const [blockedState, setBlockedState] = useState<BlockedAudioState>({
    callId: undefined,
    keys: {},
  });
  const activeCallId = chiamataAttiva?.callId;
  const hasActiveCall = activeCallId !== undefined;

  useEffect(() => {
    if (!hasActiveCall) return;

    let active = true;
    const unsubscribe = subscribeAudioContextRunning(running => {
      if (active) {
        setAudioContextRunning(running);
      }
    });
    void resumeSharedAudioContext().then(running => {
      if (active) {
        setAudioContextRunning(running);
      }
    });

    const uninstallUnlock = installGlobalAudioUnlockHandler(() => {
      if (!active) return;
      setAudioContextRunning(isSharedAudioContextRunning());
      setUnlockNonce(current => current + 1);
    });

    return () => {
      active = false;
      unsubscribe();
      uninstallUnlock();
    };
  }, [hasActiveCall]);

  const handleAutoplayBlockedChange = useCallback(
    (chiave: string, blocked: boolean) => {
      setBlockedState(current => {
        const baseKeys = current.callId === activeCallId ? current.keys : {};
        const alreadyBlocked = Boolean(baseKeys[chiave]);
        if (current.callId === activeCallId && alreadyBlocked === blocked) {
          return current;
        }
        const nextKeys = { ...baseKeys };
        if (blocked) {
          nextKeys[chiave] = true;
        } else {
          delete nextKeys[chiave];
        }
        return { callId: activeCallId, keys: nextKeys };
      });
    },
    [activeCallId],
  );

  const handleManualUnlock = useCallback(() => {
    void resumeSharedAudioContext().then(running => {
      setAudioContextRunning(running);
    });
    setUnlockNonce(current => current + 1);
  }, []);

  if (!chiamataAttiva) return null;

  const remoteParticipants = Object.values(chiamataAttiva.partecipanti).filter(
    participant =>
      localTacitusId === undefined || participant.tacitusId !== localTacitusId,
  );
  if (remoteParticipants.length === 0) return null;

  const blockedByKey =
    blockedState.callId === activeCallId
      ? blockedState.keys
      : EMPTY_BLOCKED_KEYS;
  const hasBlockedAudio = remoteParticipants.some(
    participant => blockedByKey[participant.chiave],
  );

  return (
    <>
      {remoteParticipants.map(participant => (
        <RemoteAudioElement
          key={participant.chiave}
          chiave={participant.chiave}
          stream={getRemoteStream(participant.chiave)}
          streamsVersion={streamsVersion}
          volume={clampVolumePartecipante(
            volumiPartecipanti[participant.tacitusId] ??
              volumiPartecipanti[participant.chiave] ??
              DEFAULT_VOLUME_PARTECIPANTE,
          )}
          audioContextRunning={audioContextRunning}
          unlockNonce={unlockNonce}
          onAutoplayBlockedChange={handleAutoplayBlockedChange}
        />
      ))}
      {hasBlockedAudio && (
        <div
          className="call-audio-unlock-banner"
          role="region"
          aria-label="Audio chiamata bloccato">
          <Button
            type="button"
            variant="primary"
            className="call-audio-unlock-button"
            onClick={handleManualUnlock}>
            <Volume2 size={16} aria-hidden="true" />
            <span>Attiva audio chiamata</span>
          </Button>
        </div>
      )}
    </>
  );
};

export default CallAudioHost;

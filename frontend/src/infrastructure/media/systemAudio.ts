type AudioSession = { type: string };
type MediaControls = {
  play: () => void;
  pause: () => void;
  stop: () => void;
  seek: (seconds: number) => void;
};

// Some mobile browsers expose Media Session with only a subset of its actions.
// A missing platform control must never interrupt the local audio.
const tryControl = (apply: () => void) => {
  try {
    apply();
  } catch {
    // Unsupported on this platform.
  }
};

export const connectSystemAudio = (
  audio: HTMLAudioElement,
  controls: MediaControls,
) => {
  const media = navigator.mediaSession;
  const session = (navigator as Navigator & { audioSession?: AudioSession })
    .audioSession;
  let claimed = false;
  const focus = (playing: boolean) => {
    if (!session) return;
    tryControl(() => {
      if (playing && session.type === 'auto') {
        session.type = 'playback';
        claimed = true;
      } else if (!playing && claimed) {
        if (session.type === 'playback') session.type = 'auto';
        claimed = false;
      }
    });
  };

  const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
    ['play', controls.play],
    ['pause', controls.pause],
    ['stop', controls.stop],
    [
      'seekto',
      ({ seekTime }) => {
        if (seekTime !== undefined) controls.seek(seekTime);
      },
    ],
    [
      'seekbackward',
      ({ seekOffset }) => controls.seek(audio.currentTime - (seekOffset ?? 10)),
    ],
    [
      'seekforward',
      ({ seekOffset }) => controls.seek(audio.currentTime + (seekOffset ?? 10)),
    ],
  ];

  if (media) {
    // Lock screens and remote devices must not learn the chat or attachment name.
    tryControl(() => {
      media.metadata = new MediaMetadata({ title: 'Tacitus' });
    });
    for (const [action, handler] of handlers) {
      tryControl(() => media.setActionHandler(action, handler));
    }
  }

  const position = () => {
    if (!media || !Number.isFinite(audio.duration) || audio.duration <= 0)
      return;
    tryControl(() =>
      media.setPositionState?.({
        duration: audio.duration,
        position: Math.min(audio.duration, Math.max(0, audio.currentTime)),
        playbackRate: audio.playbackRate,
      }),
    );
  };

  const update = (playing: boolean) => {
    focus(playing);
    if (!media) return;
    tryControl(() => {
      media.playbackState = playing ? 'playing' : 'paused';
    });
    position();
  };

  const disconnect = () => {
    focus(false);
    if (!media) return;
    for (const [action] of handlers) {
      tryControl(() => media.setActionHandler(action, null));
    }
    tryControl(() => media.setPositionState?.());
    tryControl(() => {
      media.playbackState = 'none';
    });
    tryControl(() => {
      media.metadata = null;
    });
  };
  return { update, position, disconnect };
};

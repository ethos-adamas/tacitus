const activePlayers = new Map<string, () => void>();
let currentPlayingId: string | undefined;

export const registerActiveVoicePlayer = (
  id: string,
  pause: () => void,
): void => {
  activePlayers.set(id, pause);
};

export const notifyVoicePlayerStarted = (id: string): void => {
  currentPlayingId = id;
  for (const [playerId, pause] of activePlayers.entries()) {
    if (playerId !== id) {
      pause();
    }
  }
};

export const notifyVoicePlayerStopped = (id: string): void => {
  if (currentPlayingId === id) {
    currentPlayingId = undefined;
  }
};

export const unregisterActiveVoicePlayer = (id: string): void => {
  activePlayers.delete(id);
  if (currentPlayingId === id) {
    currentPlayingId = undefined;
  }
};

export const pauseAllVoicePlayers = (): void => {
  currentPlayingId = undefined;
  for (const pause of activePlayers.values()) {
    pause();
  }
};

export const getActiveVoicePlayerId = (): string | undefined =>
  currentPlayingId;

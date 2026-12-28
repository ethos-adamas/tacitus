const activePlayers = new Map<string, () => void>();

export const registerActiveVoicePlayer = (
  id: string,
  pause: () => void,
): void => {
  activePlayers.set(id, pause);
};

export const notifyVoicePlayerStarted = (id: string): void => {
  for (const [playerId, pause] of activePlayers.entries()) {
    if (playerId !== id) {
      pause();
    }
  }
};

export const unregisterActiveVoicePlayer = (id: string): void => {
  activePlayers.delete(id);
};

export const pauseAllVoicePlayers = (): void => {
  for (const pause of activePlayers.values()) {
    pause();
  }
};

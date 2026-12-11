const DEFAULT_PREFERENCE_KEYS: readonly string[] = [
  'tacitus.v3.notifications.sound',
  'tacitus.v3.sidebar.width',
  'tacitus.reaction-emoji-frequency',
  'tacitus.chat-scroll-positions',
];

const preferenceRegistry = new Map<string, Set<() => void>>(
  DEFAULT_PREFERENCE_KEYS.map(key => [key, new Set<() => void>()]),
);

export const registerPreferenceKey = (
  key: string,
  onClear?: () => void,
): void => {
  let callbacks = preferenceRegistry.get(key);
  if (!callbacks) {
    callbacks = new Set<() => void>();
    preferenceRegistry.set(key, callbacks);
  }
  if (onClear) {
    callbacks.add(onClear);
  }
};

export const clearAllBrowserPreferences = (): void => {
  preferenceRegistry.forEach((callbacks, key) => {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(key);
      } catch {
        // Ignore storage restrictions while continuing preference cleanup.
      }
    }
    callbacks.forEach(onClear => {
      try {
        onClear();
      } catch {
        // Isolate cleanup errors across independent preference modules.
      }
    });
  });
};

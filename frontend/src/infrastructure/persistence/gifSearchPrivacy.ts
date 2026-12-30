import { registerPreferenceKey } from './browserPreferences';

// An immediate reload can interrupt the encrypted snapshot write. Only the
// refusal needs a synchronous record, with no identity or search history.
const key = 'tacitus.gif-search-disabled';
let revoked = false;

registerPreferenceKey(key, () => {
  revoked = false;
  sessionStorage.removeItem(key);
});

export const canSearchGifsOnline = (): boolean => {
  if (revoked) return false;
  try {
    return (
      localStorage.getItem(key) === null && sessionStorage.getItem(key) === null
    );
  } catch {
    // If a refusal cannot be read, keep searches on the device.
    return false;
  }
};

export const setGifSearchPermission = (enabled: boolean): boolean => {
  if (!enabled) {
    revoked = true;
    try {
      localStorage.setItem(key, '1');
    } catch {
      try {
        sessionStorage.setItem(key, '1');
      } catch {
        // The in-memory refusal still applies until the app is closed.
      }
    }
    return false;
  }
  // Only an explicit user action can lift a refusal, never an old snapshot.
  try {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
    revoked = false;
    return canSearchGifsOnline();
  } catch {
    return false;
  }
};

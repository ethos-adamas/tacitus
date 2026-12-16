import { registerPreferenceKey } from '../persistence/browserPreferences';

export const ARCHIVE_ROW_COLLAPSED_KEY = 'tacitus.v3.archive.collapsed';

registerPreferenceKey(ARCHIVE_ROW_COLLAPSED_KEY);

export const readArchiveRowCollapsed = (): boolean => {
  try {
    if (typeof localStorage === 'undefined') {
      return false;
    }
    return localStorage.getItem(ARCHIVE_ROW_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
};

export const writeArchiveRowCollapsed = (collapsed: boolean): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      ARCHIVE_ROW_COLLAPSED_KEY,
      collapsed ? 'true' : 'false',
    );
  } catch {
    // Storage non disponibile: lo stato compresso resta valido solo per la sessione.
  }
};

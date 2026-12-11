import { registerPreferenceKey } from '../persistence/browserPreferences';

export const SIDEBAR_WIDTH_KEY = 'tacitus.v3.sidebar.width';

registerPreferenceKey(SIDEBAR_WIDTH_KEY);
export const MIN_SIDEBAR_WIDTH = 240;
export const MAX_SIDEBAR_WIDTH = 520;
export const DEFAULT_SIDEBAR_WIDTH = 340;

export const maxSidebarWidth = (viewportWidth: number): number => {
  if (!Number.isFinite(viewportWidth) || viewportWidth < 0) {
    return DEFAULT_SIDEBAR_WIDTH;
  }
  return Math.max(
    MIN_SIDEBAR_WIDTH,
    Math.min(MAX_SIDEBAR_WIDTH, Math.floor(viewportWidth * 0.45)),
  );
};

export const clampSidebarWidth = (
  width: number,
  viewportWidth: number,
): number => {
  const max = maxSidebarWidth(viewportWidth);
  const safeWidth = Number.isFinite(width) ? width : DEFAULT_SIDEBAR_WIDTH;
  return Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(max, safeWidth)));
};

const readStoredSidebarWidth = (): number => {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (raw === null) {
      return DEFAULT_SIDEBAR_WIDTH;
    }
    const trimmed = raw.trim();
    if (trimmed === '') {
      return DEFAULT_SIDEBAR_WIDTH;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return DEFAULT_SIDEBAR_WIDTH;
    }
    return Math.round(
      Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, parsed)),
    );
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
};

export const loadPreferredSidebarWidth = (): number => readStoredSidebarWidth();

export const loadSidebarWidth = (viewportWidth: number): number =>
  clampSidebarWidth(readStoredSidebarWidth(), viewportWidth);

export const saveSidebarWidth = (width: number): void => {
  if (!Number.isFinite(width) || width <= 0) return;
  try {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(width)));
  } catch {
    // Storage non disponibile: la larghezza resta valida solo per la sessione.
  }
};

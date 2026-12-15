import { registerPreferenceKey } from '../persistence/browserPreferences';

export const CALL_STAGE_HEIGHT_KEY = 'tacitus.v3.call-stage.height';

registerPreferenceKey(CALL_STAGE_HEIGHT_KEY);

export const MIN_CALL_STAGE_HEIGHT = 140;
export const DEFAULT_CALL_STAGE_HEIGHT = 260;
export const DEFAULT_MOBILE_CALL_STAGE_HEIGHT = 220;
export const MAX_CALL_STAGE_HEIGHT = 620;

export const clampCallStageHeight = (
  value: number,
  maxAvailableHeight?: number,
): number => {
  const effectiveMax =
    maxAvailableHeight !== undefined &&
    Number.isFinite(maxAvailableHeight) &&
    maxAvailableHeight > 0
      ? Math.max(
          MIN_CALL_STAGE_HEIGHT,
          Math.min(MAX_CALL_STAGE_HEIGHT, Math.floor(maxAvailableHeight)),
        )
      : MAX_CALL_STAGE_HEIGHT;
  const safeValue = Number.isFinite(value) ? value : DEFAULT_CALL_STAGE_HEIGHT;
  return Math.round(
    Math.max(MIN_CALL_STAGE_HEIGHT, Math.min(effectiveMax, safeValue)),
  );
};

export const readCallStageHeight = (
  defaultHeight = DEFAULT_CALL_STAGE_HEIGHT,
): number => {
  const fallback = clampCallStageHeight(defaultHeight);
  try {
    if (typeof localStorage === 'undefined') {
      return fallback;
    }
    const raw = localStorage.getItem(CALL_STAGE_HEIGHT_KEY);
    if (raw === null) {
      return fallback;
    }
    const trimmed = raw.trim();
    if (trimmed === '') {
      return fallback;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return fallback;
    }
    return clampCallStageHeight(parsed);
  } catch {
    return fallback;
  }
};

export const writeCallStageHeight = (height: number): void => {
  if (!Number.isFinite(height) || height <= 0) return;
  const clamped = clampCallStageHeight(height);
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(CALL_STAGE_HEIGHT_KEY, String(clamped));
  } catch {
    // Storage non disponibile: l'altezza resta valida solo per la sessione.
  }
};

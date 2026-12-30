export const RELOAD_TARGET_BUILD_KEY = 'tacitus.reload-target-build';

const VERSION_MANIFEST_URL = '/version.json';
const DEFAULT_CHECK_INTERVAL_MS = 5 * 60 * 1000;

type VersionManifest = {
  version: string;
  buildId: string;
};

export type AppVersionCheckOptions = {
  currentBuildId: string;
  onFallbackRequired: () => void;
  beforeReload?: () => Promise<boolean>;
  reload?: () => void;
  fetchImpl?: typeof fetch;
  intervalMs?: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseVersionManifest = (raw: unknown): VersionManifest | undefined => {
  if (!isRecord(raw)) return undefined;
  const { buildId, version } = raw;
  if (typeof version !== 'string' || !version.trim()) return undefined;
  if (typeof buildId !== 'string' || !buildId.trim()) return undefined;
  return { version: version.trim(), buildId: buildId.trim() };
};

const readReloadTargetBuild = (): string | null => {
  try {
    return sessionStorage.getItem(RELOAD_TARGET_BUILD_KEY);
  } catch {
    return null;
  }
};

const writeReloadTargetBuild = (buildId: string): boolean => {
  try {
    sessionStorage.setItem(RELOAD_TARGET_BUILD_KEY, buildId);
    return true;
  } catch {
    return false;
  }
};

const clearReloadTargetBuild = (): void => {
  try {
    sessionStorage.removeItem(RELOAD_TARGET_BUILD_KEY);
  } catch {
    // Ignora errori di accesso allo storage in ambienti restrittivi.
  }
};

const defaultReload = (): void => {
  window.location.reload();
};

export const forceCacheBustingReload = (): void => {
  const url = new URL(window.location.href);
  url.searchParams.set('v', String(Date.now()));
  window.location.replace(url.toString());
};

export const startAppVersionCheck = ({
  beforeReload,
  currentBuildId,
  fetchImpl = fetch,
  intervalMs = DEFAULT_CHECK_INTERVAL_MS,
  onFallbackRequired,
  reload = defaultReload,
}: AppVersionCheckOptions): (() => void) => {
  const normalizedCurrentBuildId = currentBuildId.trim();
  if (!normalizedCurrentBuildId) return () => undefined;

  let stopped = false;
  let checking = false;
  let fallbackTriggered = false;

  const check = async (): Promise<void> => {
    if (stopped || checking || fallbackTriggered) return;
    checking = true;
    try {
      const response = await fetchImpl(VERSION_MANIFEST_URL, {
        cache: 'no-store',
      });
      if (stopped || !response.ok) return;
      const raw: unknown = await response.json();
      if (stopped) return;
      const manifest = parseVersionManifest(raw);
      if (!manifest) return;
      if (manifest.buildId === normalizedCurrentBuildId) {
        if (readReloadTargetBuild() !== null) {
          clearReloadTargetBuild();
        }
        return;
      }
      if (beforeReload && !(await beforeReload())) return;
      if (stopped) return;
      if (readReloadTargetBuild() === manifest.buildId) {
        fallbackTriggered = true;
        onFallbackRequired();
        return;
      }
      if (!writeReloadTargetBuild(manifest.buildId)) {
        fallbackTriggered = true;
        onFallbackRequired();
        return;
      }
      reload();
    } catch {
      // Errori di rete, HTTP non validi o JSON malformato vengono ignorati silenziosamente.
    } finally {
      checking = false;
    }
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      void check();
    }
  };

  const handleOnline = () => {
    void check();
  };

  const timerId = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void check();
    }
  }, intervalMs);

  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('online', handleOnline);
  void check();

  return () => {
    stopped = true;
    window.clearInterval(timerId);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('online', handleOnline);
  };
};

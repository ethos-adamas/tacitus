import { normalizzaVersioneChangelog } from '../../domain/changelog';

export const CHANGELOG_LAST_READ_VERSION_KEY =
  'tacitus.v3.changelog.lastReadVersion';

export const loadLastReadChangelogVersion = (): string | undefined => {
  try {
    const saved = localStorage.getItem(CHANGELOG_LAST_READ_VERSION_KEY);
    if (saved === null) return undefined;
    return normalizzaVersioneChangelog(saved);
  } catch {
    return undefined;
  }
};

export const saveLastReadChangelogVersion = (versione: string): void => {
  const normalized = normalizzaVersioneChangelog(versione);
  if (!normalized) return;
  try {
    localStorage.setItem(CHANGELOG_LAST_READ_VERSION_KEY, normalized);
  } catch {
    // Ignora errori di accesso allo storage in ambienti restrittivi.
  }
};

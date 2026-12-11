import { useCallback, useEffect, useState } from 'react';
import { version } from '../../../package.json';
import {
  haNovitaNonLette,
  isVersioneNuova,
  normalizzaVersioneChangelog,
  parseChangelog,
  type VersioneChangelog,
} from '../../domain/changelog';
import { saveLastReadChangelogVersion } from '../../infrastructure/version/changelogStorage';
import { changelogSegnatoComeLetto } from '../store/changelogSlice';
import { useDispatch, useSelector } from '../store/hooks';

const VERSIONE_CORRENTE =
  normalizzaVersioneChangelog(version) ?? version.trim();

const DEFAULT_VERSIONI_PLACEHOLDER: readonly VersioneChangelog[] = [
  { versione: VERSIONE_CORRENTE, voci: [] },
];

let cachedChangelogVersions: readonly VersioneChangelog[] | undefined;
let inflightChangelogVersions:
  Promise<readonly VersioneChangelog[]> | undefined;

const loadChangelogVersions = (): Promise<readonly VersioneChangelog[]> => {
  if (cachedChangelogVersions !== undefined) {
    return Promise.resolve(cachedChangelogVersions);
  }
  inflightChangelogVersions ??= import('@changelog?raw')
    .then(module => {
      const parsed = parseChangelog(module.default);
      cachedChangelogVersions = parsed;
      return parsed;
    })
    .catch(() => {
      inflightChangelogVersions = undefined;
      return DEFAULT_VERSIONI_PLACEHOLDER;
    });
  return inflightChangelogVersions;
};

type UseChangelogOptions = {
  readonly caricaVersioni?: boolean;
};

export const useChangelog = (options?: UseChangelogOptions) => {
  const caricaVersioni = options?.caricaVersioni === true;
  const dispatch = useDispatch();
  const ultimaVersioneLetta = useSelector(
    state => state.changelog.ultimaVersioneLetta,
  );
  const [loadedVersions, setLoadedVersions] = useState<
    readonly VersioneChangelog[] | undefined
  >(() => cachedChangelogVersions);
  const nonLetto = haNovitaNonLette(VERSIONE_CORRENTE, ultimaVersioneLetta);

  useEffect(() => {
    if (!caricaVersioni || loadedVersions !== undefined) return undefined;
    let active = true;
    void loadChangelogVersions().then(parsed => {
      if (active) {
        setLoadedVersions(parsed);
      }
    });
    return () => {
      active = false;
    };
  }, [caricaVersioni, loadedVersions]);

  const isNuova = useCallback(
    (versioneVoce: string): boolean =>
      isVersioneNuova(versioneVoce, VERSIONE_CORRENTE, ultimaVersioneLetta),
    [ultimaVersioneLetta],
  );

  const segnaComeLetto = useCallback((): void => {
    saveLastReadChangelogVersion(VERSIONE_CORRENTE);
    dispatch(changelogSegnatoComeLetto(VERSIONE_CORRENTE));
  }, [dispatch]);

  const versioni = loadedVersions ?? DEFAULT_VERSIONI_PLACEHOLDER;
  const caricamentoVersioni = caricaVersioni && loadedVersions === undefined;

  return {
    versioni,
    caricamentoVersioni,
    versioneCorrente: VERSIONE_CORRENTE,
    ultimaVersioneLetta,
    nonLetto,
    isNuova,
    segnaComeLetto,
  };
};

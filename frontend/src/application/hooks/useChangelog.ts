import { useCallback } from 'react';
import changelogMarkdown from '@changelog?raw';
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

const VERSIONI_CHANGELOG: readonly VersioneChangelog[] =
  parseChangelog(changelogMarkdown);
const VERSIONE_CORRENTE =
  normalizzaVersioneChangelog(version) ?? version.trim();

export const useChangelog = () => {
  const dispatch = useDispatch();
  const ultimaVersioneLetta = useSelector(
    state => state.changelog.ultimaVersioneLetta,
  );
  const nonLetto = haNovitaNonLette(VERSIONE_CORRENTE, ultimaVersioneLetta);

  const isNuova = useCallback(
    (versioneVoce: string): boolean =>
      isVersioneNuova(versioneVoce, VERSIONE_CORRENTE, ultimaVersioneLetta),
    [ultimaVersioneLetta],
  );

  const segnaComeLetto = useCallback((): void => {
    saveLastReadChangelogVersion(VERSIONE_CORRENTE);
    dispatch(changelogSegnatoComeLetto(VERSIONE_CORRENTE));
  }, [dispatch]);

  return {
    versioni: VERSIONI_CHANGELOG,
    versioneCorrente: VERSIONE_CORRENTE,
    ultimaVersioneLetta,
    nonLetto,
    isNuova,
    segnaComeLetto,
  };
};

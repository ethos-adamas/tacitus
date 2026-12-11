export type VoceChangelog = {
  readonly titolo?: string;
  readonly testo: string;
};

export type VersioneChangelog = {
  readonly versione: string;
  readonly data?: string;
  readonly riepilogo?: string;
  readonly voci: readonly VoceChangelog[];
};

const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;
const INTESTAZIONE_SEPARATA_PATTERN = /^(\S+?)(?:\s*(?:—|–)\s*|\s+-\s+)(.+)$/;
const VOCE_CON_TITOLO_PATTERN = /^\*\*((?:(?!\*\*).)+)\*\*\s*:\s*(.+)$/;
const VOCE_CON_TITOLO_INTERNO_PATTERN = /^\*\*((?:(?!\*\*).)+?):\*\*\s+(.+)$/;

export const normalizzaVersioneChangelog = (
  raw: string,
): string | undefined => {
  const trimmed = raw.trim().replace(/^v/i, '');
  if (!SEMVER_PATTERN.test(trimmed)) return undefined;
  return trimmed;
};

const parsePartiVersione = (raw: string): readonly [number, number, number] => {
  const normalized = normalizzaVersioneChangelog(raw);
  if (!normalized) {
    throw new Error(`Versione changelog non valida: ${raw}`);
  }
  const [major, minor, patch] = normalized.split('.').map(Number);
  return [major, minor, patch];
};

export const confrontaVersioni = (a: string, b: string): number => {
  const partiA = parsePartiVersione(a);
  const partiB = parsePartiVersione(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = partiA[i] - partiB[i];
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
};

export const haNovitaNonLette = (
  versioneCorrente: string,
  ultimaVersioneLetta?: string,
): boolean => {
  const corrente = normalizzaVersioneChangelog(versioneCorrente);
  if (!corrente) return false;
  const letta =
    ultimaVersioneLetta !== undefined
      ? normalizzaVersioneChangelog(ultimaVersioneLetta)
      : undefined;
  if (!letta) return true;
  return confrontaVersioni(corrente, letta) > 0;
};

export const isVersioneNuova = (
  versioneVoce: string,
  versioneCorrente: string,
  ultimaVersioneLetta?: string,
): boolean => {
  const voce = normalizzaVersioneChangelog(versioneVoce);
  const corrente = normalizzaVersioneChangelog(versioneCorrente);
  if (!voce || !corrente) return false;
  if (confrontaVersioni(voce, corrente) > 0) return false;
  const letta =
    ultimaVersioneLetta !== undefined
      ? normalizzaVersioneChangelog(ultimaVersioneLetta)
      : undefined;
  if (!letta) {
    return confrontaVersioni(voce, corrente) === 0;
  }
  return confrontaVersioni(voce, letta) > 0;
};

const parseIntestazioneVersione = (
  headingText: string,
): { versione: string; data?: string } | undefined => {
  const trimmed = headingText.trim();
  const separated = trimmed.match(INTESTAZIONE_SEPARATA_PATTERN);
  if (separated) {
    const versione = normalizzaVersioneChangelog(separated[1]);
    if (!versione) return undefined;
    const data = separated[2].trim();
    return data ? { versione, data } : { versione };
  }
  const versione = normalizzaVersioneChangelog(trimmed);
  return versione ? { versione } : undefined;
};

const parseVoceLista = (rawItem: string): VoceChangelog => {
  const trimmed = rawItem.trim();
  const match =
    trimmed.match(VOCE_CON_TITOLO_PATTERN) ??
    trimmed.match(VOCE_CON_TITOLO_INTERNO_PATTERN);
  if (match) {
    const titolo = match[1].trim();
    const testo = match[2].trim();
    if (titolo && testo) {
      return { titolo, testo };
    }
  }
  return { testo: trimmed };
};

type SezioneInCostruzione = {
  versione: string;
  data?: string;
  paragrafiRiepilogo: string[];
  paragrafoCorrente: string[];
  voci: Array<{ titolo?: string; testo: string }>;
  inVoceLista: boolean;
};

const chiudiParagrafo = (sezione: SezioneInCostruzione): void => {
  if (sezione.paragrafoCorrente.length === 0) return;
  sezione.paragrafiRiepilogo.push(sezione.paragrafoCorrente.join(' '));
  sezione.paragrafoCorrente = [];
};

const finalizzaSezione = (sezione: SezioneInCostruzione): VersioneChangelog => {
  chiudiParagrafo(sezione);
  const riepilogo =
    sezione.paragrafiRiepilogo.length > 0
      ? sezione.paragrafiRiepilogo.join('\n\n')
      : undefined;
  return {
    versione: sezione.versione,
    ...(sezione.data !== undefined ? { data: sezione.data } : {}),
    ...(riepilogo !== undefined ? { riepilogo } : {}),
    voci: sezione.voci.map(voce =>
      voce.titolo !== undefined
        ? { titolo: voce.titolo, testo: voce.testo }
        : { testo: voce.testo },
    ),
  };
};

export const parseChangelog = (
  markdown: string,
): readonly VersioneChangelog[] => {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const versioni: VersioneChangelog[] = [];
  let corrente: SezioneInCostruzione | undefined;

  const flushCorrente = (): void => {
    if (!corrente) return;
    versioni.push(finalizzaSezione(corrente));
    corrente = undefined;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (/^#\s+/.test(trimmed)) {
      flushCorrente();
      continue;
    }

    const headingMatch = trimmed.match(/^##\s+(.+)$/);
    if (headingMatch) {
      flushCorrente();
      const parsedHeading = parseIntestazioneVersione(headingMatch[1]);
      if (parsedHeading) {
        corrente = {
          versione: parsedHeading.versione,
          data: parsedHeading.data,
          paragrafiRiepilogo: [],
          paragrafoCorrente: [],
          voci: [],
          inVoceLista: false,
        };
      }
      continue;
    }

    if (!corrente) continue;

    if (!trimmed) {
      chiudiParagrafo(corrente);
      corrente.inVoceLista = false;
      continue;
    }

    if (/^#{3,6}\s+/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) {
      chiudiParagrafo(corrente);
      corrente.inVoceLista = false;
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*]\s+(.+)$/);
    if (bulletMatch) {
      chiudiParagrafo(corrente);
      const voce = parseVoceLista(bulletMatch[1]);
      corrente.voci.push({
        ...(voce.titolo !== undefined ? { titolo: voce.titolo } : {}),
        testo: voce.testo,
      });
      corrente.inVoceLista = true;
      continue;
    }

    if (corrente.inVoceLista && corrente.voci.length > 0) {
      const ultima = corrente.voci[corrente.voci.length - 1];
      ultima.testo = `${ultima.testo} ${trimmed}`;
      continue;
    }

    if (corrente.voci.length === 0) {
      corrente.paragrafoCorrente.push(trimmed);
    }
  }

  flushCorrente();
  return versioni;
};

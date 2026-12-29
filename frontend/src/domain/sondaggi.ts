import { parseTacitusId, type TacitusId } from './tacitusId';

export const MAX_POLL_QUESTION = 240;
export const MAX_POLL_OPTIONS = 10;
export const MAX_POLL_OPTION = 100;

export type Voto = { scelta: number; votatoIl: number };
export type Sondaggio = {
  opzioni: string[];
  voti: Record<TacitusId, Voto>;
};

const etichetta = (value: unknown, maxLength: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text && text.length <= maxLength && !/\p{Cc}/u.test(text)
    ? text
    : undefined;
};

export const parseSondaggio = (
  question: unknown,
  options: unknown,
): { question: string; options: string[] } | undefined => {
  const domanda = etichetta(question, MAX_POLL_QUESTION);
  if (
    !domanda ||
    !Array.isArray(options) ||
    options.length < 2 ||
    options.length > MAX_POLL_OPTIONS
  )
    return undefined;
  const unique = new Set<string>();
  const opzioni: string[] = [];
  for (const raw of options) {
    const option = etichetta(raw, MAX_POLL_OPTION);
    if (!option) return undefined;
    const key = option.normalize().toLowerCase();
    if (unique.has(key)) return undefined;
    unique.add(key);
    opzioni.push(option);
  }
  return { question: domanda, options: opzioni };
};

export const votoValido = (sondaggio: Sondaggio, voto: Voto): boolean =>
  Number.isInteger(voto.scelta) &&
  voto.scelta >= 0 &&
  voto.scelta < sondaggio.opzioni.length &&
  Number.isSafeInteger(voto.votatoIl) &&
  voto.votatoIl > 0;

export const votoPiuRecente = (
  attuale: Voto | undefined,
  nuovo: Voto,
): boolean =>
  !attuale ||
  nuovo.votatoIl > attuale.votatoIl ||
  (nuovo.votatoIl === attuale.votatoIl && nuovo.scelta > attuale.scelta);

export const unisciVoti = (locale: Sondaggio, remoto: Sondaggio): Sondaggio => {
  if (
    locale.opzioni.length !== remoto.opzioni.length ||
    locale.opzioni.some((option, i) => remoto.opzioni[i] !== option)
  )
    return locale;
  const voti = { ...locale.voti };
  for (const id of Object.keys(remoto.voti) as TacitusId[]) {
    const voto = remoto.voti[id];
    if (votoPiuRecente(voti[id], voto)) voti[id] = voto;
  }
  return { ...locale, voti };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const parseSondaggioSalvato = (
  question: unknown,
  value: unknown,
): Sondaggio | undefined => {
  if (!isRecord(value) || !isRecord(value.voti)) return undefined;
  const poll = parseSondaggio(question, value.opzioni);
  if (!poll) return undefined;
  const result: Sondaggio = { opzioni: poll.options, voti: {} };
  for (const [rawId, raw] of Object.entries(value.voti)) {
    if (
      !isRecord(raw) ||
      typeof raw.scelta !== 'number' ||
      typeof raw.votatoIl !== 'number'
    )
      return undefined;
    const voto = { scelta: raw.scelta, votatoIl: raw.votatoIl };
    if (!votoValido(result, voto)) return undefined;
    try {
      const id = parseTacitusId(rawId);
      if (result.voti[id]) return undefined;
      result.voti[id] = voto;
    } catch {
      return undefined;
    }
  }
  return result;
};

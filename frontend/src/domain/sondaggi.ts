import { parseTacitusId, type TacitusId } from './tacitusId';

export const MAX_POLL_QUESTION = 240;
export const MAX_POLL_OPTIONS = 10;
export const MAX_POLL_OPTION = 100;

// In ordine crescente. I dispositivi 5.4 leggono solo la prima scelta.
export type Voto = { scelta: number; altreScelte?: number[]; votatoIl: number };
export type AggiornamentoVoto = Voto | { scelta: null; votatoIl: number };
export type Sondaggio = {
  opzioni: string[];
  multipla?: boolean;
  voti: Record<TacitusId, Voto>;
  ritiri?: Record<TacitusId, number>;
};

export type NuovoSondaggio = {
  question: string;
  options: string[];
  multiple?: boolean;
};

export const creaSondaggio = ({
  options,
  multiple,
}: NuovoSondaggio): Sondaggio => ({
  opzioni: options,
  ...(multiple ? { multipla: true } : {}),
  voti: {},
});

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
  multiple?: unknown,
): NuovoSondaggio | undefined => {
  const domanda = etichetta(question, MAX_POLL_QUESTION);
  if (
    !domanda ||
    (multiple !== undefined && typeof multiple !== 'boolean') ||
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
  return {
    question: domanda,
    options: opzioni,
    ...(multiple ? { multiple: true } : {}),
  };
};

export const altreScelteValide = (
  scelta: number,
  altre: unknown,
  limite: number,
): altre is number[] => {
  if (!Array.isArray(altre) || !altre.length || altre.length >= limite)
    return false;
  let precedente = scelta;
  for (const indice of altre) {
    if (!Number.isInteger(indice) || indice <= precedente || indice >= limite)
      return false;
    precedente = indice;
  }
  return true;
};

export const votoValido = (
  sondaggio: Sondaggio,
  voto: AggiornamentoVoto,
): boolean => {
  if (!Number.isSafeInteger(voto.votatoIl) || voto.votatoIl <= 0) return false;
  if (voto.scelta === null) return sondaggio.multipla === true;
  const limite = sondaggio.opzioni.length;
  if (
    !Number.isInteger(voto.scelta) ||
    voto.scelta < 0 ||
    voto.scelta >= limite
  )
    return false;
  return (
    voto.altreScelte === undefined ||
    (sondaggio.multipla === true &&
      altreScelteValide(voto.scelta, voto.altreScelte, limite))
  );
};

export const scelteDelVoto = (voto: Voto): number[] => [
  voto.scelta,
  ...(voto.altreScelte ?? []),
];

export const scegliOpzione = (
  sondaggio: Sondaggio,
  autoreId: TacitusId,
  scelta: number,
  ora: number,
): AggiornamentoVoto | undefined => {
  const precedente = sondaggio.voti[autoreId];
  const ultimo = precedente?.votatoIl ?? sondaggio.ritiri?.[autoreId] ?? 0;
  const votatoIl = Math.max(ora, ultimo + 1);
  if (!sondaggio.multipla || !precedente) {
    return precedente?.scelta === scelta ? undefined : { scelta, votatoIl };
  }
  const scelte = new Set(scelteDelVoto(precedente));
  if (!scelte.delete(scelta)) scelte.add(scelta);
  if (!scelte.size) return { scelta: null, votatoIl };
  const [prima, ...altreScelte] = [...scelte].sort((a, b) => a - b);
  return {
    scelta: prima,
    ...(altreScelte.length ? { altreScelte } : {}),
    votatoIl,
  };
};

// A parità di data prevale il ritiro. Per le scelte singole resta l'ordine
// della 5.4 e un sottoinsieme non può sovrascrivere il voto completo.
const ordineVoto = (voto: AggiornamentoVoto): number =>
  voto.scelta === null
    ? 2 ** MAX_POLL_OPTIONS
    : scelteDelVoto(voto).reduce((somma, scelta) => somma + 2 ** scelta, 0);

export const votoPiuRecente = (
  attuale: AggiornamentoVoto | undefined,
  nuovo: AggiornamentoVoto,
): boolean =>
  !attuale ||
  nuovo.votatoIl > attuale.votatoIl ||
  (nuovo.votatoIl === attuale.votatoIl &&
    ordineVoto(nuovo) > ordineVoto(attuale));

const copiaSondaggio = (sondaggio: Sondaggio): Sondaggio => ({
  ...sondaggio,
  voti: { ...sondaggio.voti },
  ...(sondaggio.ritiri ? { ritiri: { ...sondaggio.ritiri } } : {}),
});

const applicaVoto = (
  copia: Sondaggio,
  id: TacitusId,
  voto: AggiornamentoVoto,
): boolean => {
  if (
    (copia.ritiri?.[id] ?? 0) >= voto.votatoIl ||
    !votoPiuRecente(copia.voti[id], voto)
  )
    return false;
  if (voto.scelta === null) {
    delete copia.voti[id];
    copia.ritiri ??= {};
    copia.ritiri[id] = voto.votatoIl;
  } else {
    if (copia.ritiri?.[id]) {
      delete copia.ritiri[id];
      if (!Object.keys(copia.ritiri).length) delete copia.ritiri;
    }
    copia.voti[id] = voto;
  }
  return true;
};

export const aggiornaVoto = (
  sondaggio: Sondaggio,
  id: TacitusId,
  voto: AggiornamentoVoto,
): Sondaggio | undefined => {
  if (!votoValido(sondaggio, voto)) return undefined;
  const copia = copiaSondaggio(sondaggio);
  return applicaVoto(copia, id, voto) ? copia : undefined;
};

export const unisciVoti = (locale: Sondaggio, remoto: Sondaggio): Sondaggio => {
  if (
    locale.opzioni.length !== remoto.opzioni.length ||
    locale.opzioni.some((option, i) => remoto.opzioni[i] !== option)
  )
    return locale;
  const copia = copiaSondaggio(locale);
  // Un Dispositivo collegato 5.4 può aver perso il campo facoltativo.
  if (remoto.multipla) copia.multipla = true;
  for (const id of Object.keys(remoto.voti) as TacitusId[]) {
    applicaVoto(copia, id, remoto.voti[id]);
  }
  if (remoto.ritiri) {
    for (const id of Object.keys(remoto.ritiri) as TacitusId[]) {
      applicaVoto(copia, id, { scelta: null, votatoIl: remoto.ritiri[id] });
    }
  }
  return copia;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const parseSondaggioSalvato = (
  question: unknown,
  value: unknown,
): Sondaggio | undefined => {
  if (!isRecord(value) || !isRecord(value.voti)) return undefined;
  const poll = parseSondaggio(question, value.opzioni, value.multipla);
  if (!poll) return undefined;
  const result = creaSondaggio(poll);
  for (const [rawId, raw] of Object.entries(value.voti)) {
    if (
      !isRecord(raw) ||
      typeof raw.scelta !== 'number' ||
      typeof raw.votatoIl !== 'number'
    )
      return undefined;
    const voto: Voto = { scelta: raw.scelta, votatoIl: raw.votatoIl };
    if (raw.altreScelte !== undefined) {
      if (
        !Array.isArray(raw.altreScelte) ||
        raw.altreScelte.length >= result.opzioni.length
      )
        return undefined;
      voto.altreScelte = [...raw.altreScelte];
    }
    if (!votoValido(result, voto)) return undefined;
    try {
      const id = parseTacitusId(rawId);
      if (result.voti[id]) return undefined;
      result.voti[id] = voto;
    } catch {
      return undefined;
    }
  }
  if (value.ritiri !== undefined) {
    if (!result.multipla || !isRecord(value.ritiri)) return undefined;
    result.ritiri = {};
    for (const [rawId, votatoIl] of Object.entries(value.ritiri)) {
      if (
        typeof votatoIl !== 'number' ||
        !votoValido(result, { scelta: null, votatoIl })
      )
        return undefined;
      try {
        const id = parseTacitusId(rawId);
        if (result.voti[id] || result.ritiri[id]) return undefined;
        result.ritiri[id] = votatoIl;
      } catch {
        return undefined;
      }
    }
  }
  return result;
};

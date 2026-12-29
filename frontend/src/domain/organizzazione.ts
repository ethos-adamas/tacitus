export type VoceLista = { testo: string; fatto: boolean };
export type Organizzazione = {
  etichette: string[];
  lista: VoceLista[];
  promemoria?: number;
  aggiornatoIl: number;
};
const validTime = (time: unknown): time is number =>
  typeof time === 'number' &&
  Number.isSafeInteger(time) &&
  time > 0 &&
  time <= 8_640_000_000_000_000;
const validText = (item: unknown, length: number): item is string =>
  typeof item === 'string' &&
  item.trim().length > 0 &&
  item.length <= length &&
  !/\p{Cc}/u.test(item);

export const parseOrganizzazione = (
  value: unknown,
): Organizzazione | undefined => {
  if (!value || typeof value !== 'object') return;
  const { etichette, lista, promemoria, aggiornatoIl } = value as Record<
    string,
    unknown
  >;
  if (
    !validTime(aggiornatoIl) ||
    (promemoria !== undefined && !validTime(promemoria)) ||
    !Array.isArray(etichette) ||
    etichette.length > 12 ||
    !etichette.every(tag => validText(tag, 32)) ||
    !Array.isArray(lista) ||
    lista.length > 50
  )
    return;
  const items: VoceLista[] = [];
  for (const item of lista) {
    if (
      !item ||
      typeof item !== 'object' ||
      !validText(item.testo, 200) ||
      typeof item.fatto !== 'boolean'
    )
      return;
    items.push({ testo: item.testo, fatto: item.fatto });
  }
  return {
    etichette: [...new Set(etichette)],
    lista: items,
    ...(promemoria !== undefined ? { promemoria } : {}),
    aggiornatoIl,
  };
};

// Sibling devices can independently edit a message and its private metadata.
export const piuRecente = (a: Organizzazione, b?: Organizzazione) =>
  !b ||
  a.aggiornatoIl > b.aggiornatoIl ||
  (a.aggiornatoIl === b.aggiornatoIl && JSON.stringify(a) > JSON.stringify(b));

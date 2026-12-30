import { parseTacitusId, type TacitusId } from './tacitusId';

export type ConsensoFoto = 'ask' | 'allow' | 'block';
export type AggiornamentiAlbum = Partial<
  Record<TacitusId | 'abilitate', number>
>;

export type PreferenzeAlbum = {
  abilitate: boolean;
  contatti: Record<TacitusId, ConsensoFoto>;
  aggiornamenti?: AggiornamentiAlbum;
};

export const parseAggiornamentiAlbum = (
  value: unknown,
): AggiornamentiAlbum | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const updates: AggiornamentiAlbum = {};
  for (const [key, time] of Object.entries(value)) {
    if (typeof time !== 'number' || !Number.isSafeInteger(time) || time <= 0)
      return;
    try {
      updates[key === 'abilitate' ? key : parseTacitusId(key)] = time;
    } catch {
      return;
    }
  }
  return updates;
};

const priority = { allow: 1, ask: 2, block: 3 };

// A setting for one contact cannot determine the age of another consent.
// Equal revisions converge on the more restrictive value. An old snapshot
// without a revision can fill a gap, but never undo an explicit refusal.
export const unisciPreferenzeAlbum = (
  local: PreferenzeAlbum,
  remote: {
    albumAbilitate?: boolean;
    consensoFotoContatti?: Record<TacitusId, ConsensoFoto>;
    aggiornamentiAlbum?: AggiornamentiAlbum;
    aggiornatoIl?: number;
  },
): PreferenzeAlbum => {
  const updates = { ...local.aggiornamenti };
  const incomingTime = (key: TacitusId | 'abilitate') =>
    remote.aggiornamentiAlbum
      ? (remote.aggiornamentiAlbum[key] ?? 0)
      : (remote.aggiornatoIl ?? 0);
  const contacts = { ...local.contatti };
  let enabled = local.abilitate;
  let changed = false;
  if (remote.albumAbilitate !== undefined) {
    const time = incomingTime('abilitate');
    const previous = updates.abilitate ?? 0;
    if (
      time > previous ||
      (time === previous && enabled && !remote.albumAbilitate)
    ) {
      enabled = remote.albumAbilitate;
      if (time) updates.abilitate = time;
      changed = true;
    }
  }
  const incoming = remote.consensoFotoContatti ?? {};
  for (const key of Object.keys(incoming) as TacitusId[]) {
    const consent = incoming[key];
    const time = incomingTime(key);
    const previous = updates[key] ?? 0;
    if (
      time < previous ||
      (time === previous &&
        contacts[key] &&
        priority[contacts[key]] >= priority[consent])
    )
      continue;
    contacts[key] = consent;
    if (time) updates[key] = time;
    changed = true;
  }
  if (!changed) return local;
  return {
    abilitate: enabled,
    contatti: contacts,
    ...(Object.keys(updates).length && { aggiornamenti: updates }),
  };
};

import { parseGroupId, type GroupId } from './gruppi';
import { parseTacitusId, type TacitusId } from './tacitusId';

export type ChiaveChat = `contatto:${TacitusId}` | `gruppo:${GroupId}`;

export const MAX_CHAT_FISSATE = 64;
export const MAX_CHAT_ARCHIVIATE = 512;

const CONTATTO_PREFIX = 'contatto:';
const GRUPPO_PREFIX = 'gruppo:';

export const chiaveChatContatto = (tacitusId: TacitusId): ChiaveChat =>
  `${CONTATTO_PREFIX}${tacitusId}`;

export const chiaveChatGruppo = (groupId: GroupId): ChiaveChat =>
  `${GRUPPO_PREFIX}${groupId}`;

export const parseChiaveChat = (
  raw: string,
):
  | { tipo: 'contatto'; id: TacitusId }
  | { tipo: 'gruppo'; id: GroupId }
  | undefined => {
  if (raw.startsWith(CONTATTO_PREFIX)) {
    try {
      return {
        tipo: 'contatto',
        id: parseTacitusId(raw.slice(CONTATTO_PREFIX.length)),
      };
    } catch {
      return undefined;
    }
  }
  if (raw.startsWith(GRUPPO_PREFIX)) {
    try {
      return {
        tipo: 'gruppo',
        id: parseGroupId(raw.slice(GRUPPO_PREFIX.length)),
      };
    } catch {
      return undefined;
    }
  }
  return undefined;
};

const normalizzaChiaviChat = (
  chiavi: readonly string[],
  max: number,
): ChiaveChat[] => {
  const unique = new Set<ChiaveChat>();
  for (const raw of chiavi) {
    if (unique.size >= max) break;
    const parsed = parseChiaveChat(raw);
    if (!parsed) continue;
    unique.add(
      parsed.tipo === 'contatto'
        ? chiaveChatContatto(parsed.id)
        : chiaveChatGruppo(parsed.id),
    );
  }
  return [...unique];
};

export const normalizzaChatFissate = (
  chiavi: readonly string[],
): ChiaveChat[] => normalizzaChiaviChat(chiavi, MAX_CHAT_FISSATE);

export const normalizzaChatArchiviate = (
  chiavi: readonly string[],
): ChiaveChat[] => normalizzaChiaviChat(chiavi, MAX_CHAT_ARCHIVIATE);

export const ultimoTimestampChat = (
  messaggi: readonly { creatoIl: number }[],
): number => {
  let maxTimestamp = 0;
  for (let i = 0; i < messaggi.length; i += 1) {
    const ts = messaggi[i].creatoIl;
    if (Number.isFinite(ts) && ts > maxTimestamp) {
      maxTimestamp = ts;
    }
  }
  return maxTimestamp;
};

export const alternaChatFissata = (
  correnti: readonly ChiaveChat[],
  chiave: ChiaveChat,
): ChiaveChat[] => {
  if (correnti.includes(chiave)) {
    return correnti.filter(item => item !== chiave);
  }
  return [chiave, ...correnti].slice(0, MAX_CHAT_FISSATE);
};

export const alternaChatArchiviata = (
  correnti: readonly ChiaveChat[],
  chiave: ChiaveChat,
): ChiaveChat[] => {
  if (correnti.includes(chiave)) {
    return correnti.filter(item => item !== chiave);
  }
  return [chiave, ...correnti].slice(0, MAX_CHAT_ARCHIVIATE);
};

export const pulisciChatFissate = (
  correnti: readonly ChiaveChat[],
  chiaviValide: ReadonlySet<ChiaveChat>,
): ChiaveChat[] => correnti.filter(chiave => chiaviValide.has(chiave));

export const riordinaChatFissate = (
  correnti: readonly ChiaveChat[],
  chiave: ChiaveChat,
  nuovoIndice: number,
  chiaviVisibili?: readonly ChiaveChat[],
): ChiaveChat[] => {
  if (!Number.isFinite(nuovoIndice)) {
    return [...correnti];
  }
  if (chiaviVisibili !== undefined) {
    const visibleInOrder = pulisciChatFissate(
      correnti,
      new Set<ChiaveChat>(chiaviVisibili),
    );
    const currentVisibleIndex = visibleInOrder.indexOf(chiave);
    if (currentVisibleIndex === -1) {
      return [...correnti];
    }
    const targetVisibleIndex = Math.max(
      0,
      Math.min(visibleInOrder.length - 1, Math.trunc(nuovoIndice)),
    );
    if (targetVisibleIndex === currentVisibleIndex) {
      return [...correnti];
    }
    const remaining = correnti.filter(item => item !== chiave);
    const remainingVisible = visibleInOrder.filter(item => item !== chiave);
    const insertIndex =
      targetVisibleIndex < remainingVisible.length
        ? remaining.indexOf(remainingVisible[targetVisibleIndex])
        : remaining.indexOf(remainingVisible[remainingVisible.length - 1]) + 1;
    remaining.splice(insertIndex, 0, chiave);
    return remaining;
  }
  const currentIndex = correnti.indexOf(chiave);
  if (currentIndex === -1) {
    return [...correnti];
  }
  const targetIndex = Math.max(
    0,
    Math.min(correnti.length - 1, Math.trunc(nuovoIndice)),
  );
  if (targetIndex === currentIndex) {
    return [...correnti];
  }
  const next = [...correnti];
  next.splice(currentIndex, 1);
  next.splice(targetIndex, 0, chiave);
  return next;
};

export const ordinaVociChat = <
  T extends { chiave: ChiaveChat; ultimoMessaggioIl: number },
>(
  voci: readonly T[],
  chatFissate: readonly ChiaveChat[],
  chatArchiviate: readonly ChiaveChat[] = [],
): { fissate: T[]; recenti: T[]; archiviate: T[] } => {
  const byChiave = new Map<ChiaveChat, T>();
  for (const voce of voci) {
    byChiave.set(voce.chiave, voce);
  }

  const archivedKeys = new Set<ChiaveChat>(chatArchiviate);

  const fissate: T[] = [];
  const pinnedKeys = new Set<ChiaveChat>();
  for (const chiave of chatFissate) {
    if (pinnedKeys.has(chiave) || archivedKeys.has(chiave)) continue;
    const match = byChiave.get(chiave);
    if (!match) continue;
    pinnedKeys.add(chiave);
    fissate.push(match);
  }

  const recenti: T[] = [];
  const archiviate: T[] = [];
  for (const voce of voci) {
    if (archivedKeys.has(voce.chiave)) {
      archiviate.push(voce);
    } else if (!pinnedKeys.has(voce.chiave)) {
      recenti.push(voce);
    }
  }
  recenti.sort(
    (a, b) => (b.ultimoMessaggioIl || 0) - (a.ultimoMessaggioIl || 0),
  );
  archiviate.sort(
    (a, b) => (b.ultimoMessaggioIl || 0) - (a.ultimoMessaggioIl || 0),
  );

  return { fissate, recenti, archiviate };
};

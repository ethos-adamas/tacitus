import {
  MAX_PINNED_MESSAGES_PER_CHAT,
  type Messaggio,
  type MessaggioFissato,
  type RiferimentoRisposta,
} from './messaggi';
import type { TacitusId } from './tacitusId';

export type Conversazione = {
  tacitusId: TacitusId;
  bozza: string;
  messaggi: Messaggio[];
  nonLetti: number;
  reazioniNelContatore?: number;
  rispostaInCorso?: RiferimentoRisposta;
  reazioniNonLette?: string[];
  messaggiFissati?: MessaggioFissato[];
};

const comparePinnedMessages = (
  a: MessaggioFissato,
  b: MessaggioFissato,
): number => {
  if (a.fissatoIl !== b.fissatoIl) return a.fissatoIl - b.fissatoIl;
  return a.messageId.localeCompare(b.messageId);
};

export const applicaMessaggioFissato = (
  lista: readonly MessaggioFissato[],
  targetMessageId: string,
  fissato: boolean,
  fissatoIl: number,
  fissatoDa: TacitusId,
): MessaggioFissato[] => {
  const withoutTarget = lista.filter(
    item => item.messageId !== targetMessageId,
  );
  if (!fissato) {
    return withoutTarget;
  }
  const next = [
    ...withoutTarget,
    { messageId: targetMessageId, fissatoIl, fissatoDa },
  ].sort(comparePinnedMessages);
  return next.length > MAX_PINNED_MESSAGES_PER_CHAT
    ? next.slice(next.length - MAX_PINNED_MESSAGES_PER_CHAT)
    : next;
};

export const unisciMessaggiFissati = (
  esistenti: readonly MessaggioFissato[],
  inArrivo: readonly MessaggioFissato[],
): MessaggioFissato[] => {
  const byId = new Map<string, MessaggioFissato>();
  for (const item of esistenti) {
    byId.set(item.messageId, item);
  }
  for (const item of inArrivo) {
    const existing = byId.get(item.messageId);
    if (
      !existing ||
      item.fissatoIl > existing.fissatoIl ||
      (item.fissatoIl === existing.fissatoIl &&
        item.fissatoDa.localeCompare(existing.fissatoDa) > 0)
    ) {
      byId.set(item.messageId, item);
    }
  }
  const sorted = [...byId.values()].sort(comparePinnedMessages);
  return sorted.length > MAX_PINNED_MESSAGES_PER_CHAT
    ? sorted.slice(sorted.length - MAX_PINNED_MESSAGES_PER_CHAT)
    : sorted;
};

export const creaConversazione = (tacitusId: TacitusId): Conversazione => ({
  tacitusId,
  bozza: '',
  messaggi: [],
  nonLetti: 0,
  messaggiFissati: [],
});

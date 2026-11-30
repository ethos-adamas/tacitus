import type { Messaggio, RiferimentoRisposta } from './messaggi';
import type { TacitusId } from './tacitusId';

export type Conversazione = {
  tacitusId: TacitusId;
  bozza: string;
  messaggi: Messaggio[];
  nonLetti: number;
  rispostaInCorso?: RiferimentoRisposta;
  reazioniNonLette?: string[];
};

export const creaConversazione = (tacitusId: TacitusId): Conversazione => ({
  tacitusId,
  bozza: '',
  messaggi: [],
  nonLetti: 0,
});

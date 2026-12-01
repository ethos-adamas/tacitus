import type { Messaggio, RiferimentoRisposta } from './messaggi';

export type MessaggiSalvati = {
  bozza: string;
  messaggi: Messaggio[];
  rispostaInCorso?: RiferimentoRisposta;
};

export const creaMessaggiSalvati = (): MessaggiSalvati => ({
  bozza: '',
  messaggi: [],
});

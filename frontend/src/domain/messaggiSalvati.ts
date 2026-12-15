import type {
  Messaggio,
  MessaggioFissato,
  RiferimentoRisposta,
} from './messaggi';

export type MessaggiSalvati = {
  bozza: string;
  messaggi: Messaggio[];
  rispostaInCorso?: RiferimentoRisposta;
  messaggiFissati?: MessaggioFissato[];
};

export const creaMessaggiSalvati = (): MessaggiSalvati => ({
  bozza: '',
  messaggi: [],
  messaggiFissati: [],
});

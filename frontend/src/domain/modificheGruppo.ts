import {
  estraiMenzioniGruppo,
  type Gruppo,
  type MessaggioGruppo,
} from './gruppi';
import { modificaPiuRecente } from './messaggi';
import { aggiornaVoto, type AggiornamentoVoto } from './sondaggi';
import type { TacitusId } from './tacitusId';

export const modificaTestoGruppo = (
  gruppo: Gruppo,
  messaggio: MessaggioGruppo,
  autoreId: TacitusId,
  testo: string,
  modificatoIl: number,
): MessaggioGruppo | undefined => {
  if (
    messaggio.mittenteId !== autoreId ||
    !modificaPiuRecente(messaggio, testo, modificatoIl)
  )
    return undefined;
  const menzioni = estraiMenzioniGruppo(testo, gruppo.membri, autoreId);
  const updated = { ...messaggio, testo, modificatoIl };
  if (menzioni.length) updated.menzioni = menzioni;
  else delete updated.menzioni;
  return updated;
};

export const registraVoto = (
  messaggio: MessaggioGruppo,
  autoreId: TacitusId,
  voto: AggiornamentoVoto,
): MessaggioGruppo | undefined => {
  if (!messaggio.sondaggio) return undefined;
  const sondaggio = aggiornaVoto(messaggio.sondaggio, autoreId, voto);
  return sondaggio ? { ...messaggio, sondaggio } : undefined;
};

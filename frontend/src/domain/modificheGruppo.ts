import {
  estraiMenzioniGruppo,
  type Gruppo,
  type MessaggioGruppo,
} from './gruppi';
import { modificaPiuRecente } from './messaggi';
import { votoPiuRecente, votoValido, type Voto } from './sondaggi';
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
  voto: Voto,
): MessaggioGruppo | undefined => {
  const { sondaggio } = messaggio;
  if (
    !sondaggio ||
    !votoValido(sondaggio, voto) ||
    !votoPiuRecente(sondaggio.voti[autoreId], voto)
  )
    return undefined;
  return {
    ...messaggio,
    sondaggio: {
      ...sondaggio,
      voti: { ...sondaggio.voti, [autoreId]: voto },
    },
  };
};

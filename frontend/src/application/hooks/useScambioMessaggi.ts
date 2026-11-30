import type { RiferimentoRisposta } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  bozzaAggiornata,
  reazioneNonLettaVisitata,
  rispostaImpostata,
} from '../store/conversazioniSlice';
import { invioMessaggioRichiesto, reazioneRichiesta } from '../store/eventi';
import { useDispatch } from '../store/hooks';

export const useScambioMessaggi = (tacitusId: TacitusId) => {
  const dispatch = useDispatch();

  const aggiornaBozza = (bozza: string) => {
    dispatch(bozzaAggiornata({ tacitusId, bozza }));
  };

  const invia = () => dispatch(invioMessaggioRichiesto(tacitusId));

  const impostaRisposta = (rispostaA?: RiferimentoRisposta) => {
    dispatch(rispostaImpostata({ tacitusId, rispostaA }));
  };

  const reagisci = (targetMessageId: string, emoji: string | null) => {
    dispatch(reazioneRichiesta({ tacitusId, targetMessageId, emoji }));
  };

  const visitaReazione = (messageId: string) => {
    dispatch(reazioneNonLettaVisitata({ tacitusId, messageId }));
  };

  return { aggiornaBozza, impostaRisposta, invia, reagisci, visitaReazione };
};

import { useCallback } from 'react';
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

  const aggiornaBozza = useCallback(
    (bozza: string) => {
      dispatch(bozzaAggiornata({ tacitusId, bozza }));
    },
    [dispatch, tacitusId],
  );

  const invia = useCallback(
    () => dispatch(invioMessaggioRichiesto(tacitusId)),
    [dispatch, tacitusId],
  );

  const impostaRisposta = useCallback(
    (rispostaA?: RiferimentoRisposta) => {
      dispatch(rispostaImpostata({ tacitusId, rispostaA }));
    },
    [dispatch, tacitusId],
  );

  const reagisci = useCallback(
    (targetMessageId: string, emoji: string | null) => {
      dispatch(reazioneRichiesta({ tacitusId, targetMessageId, emoji }));
    },
    [dispatch, tacitusId],
  );

  const visitaReazione = useCallback(
    (messageId: string) => {
      dispatch(reazioneNonLettaVisitata({ tacitusId, messageId }));
    },
    [dispatch, tacitusId],
  );

  return { aggiornaBozza, impostaRisposta, invia, reagisci, visitaReazione };
};

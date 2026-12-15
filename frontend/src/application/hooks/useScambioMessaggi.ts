import { useCallback } from 'react';
import type { RiferimentoRisposta } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import type { RecordedVoiceClip } from '../../infrastructure/media/voiceRecorder';
import { prepareAndUploadVoiceMessage } from '../media/voiceMessaging';
import {
  bozzaAggiornata,
  reazioneNonLettaVisitata,
  rispostaImpostata,
} from '../store/conversazioniSlice';
import {
  invioMessaggioRichiesto,
  messaggioFissatoRichiesto,
  messaggioVocaleRichiesto,
  reazioneRichiesta,
} from '../store/eventi';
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

  const fissaMessaggio = useCallback(
    (targetMessageId: string, fissato: boolean) => {
      dispatch(
        messaggioFissatoRichiesto({ tacitusId, targetMessageId, fissato }),
      );
    },
    [dispatch, tacitusId],
  );

  const inviaMessaggioVocale = useCallback(
    async (clip: RecordedVoiceClip): Promise<void> => {
      const identita = leggiIdentitaLocale();
      const vocale = await prepareAndUploadVoiceMessage(identita, clip);
      dispatch(messaggioVocaleRichiesto({ tacitusId, vocale }));
    },
    [dispatch, tacitusId],
  );

  return {
    aggiornaBozza,
    fissaMessaggio,
    impostaRisposta,
    invia,
    inviaMessaggioVocale,
    reagisci,
    visitaReazione,
  };
};

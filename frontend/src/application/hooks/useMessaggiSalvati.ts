import { useCallback } from 'react';
import type { FileKind, RiferimentoRisposta } from '../../domain/messaggi';
import { registraEmojiReazione } from '../../infrastructure/emoji/reactionFrequency';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { announceLocalSyncedAsset } from '../../infrastructure/media/assetSyncBridge';
import type { RecordedVoiceClip } from '../../infrastructure/media/voiceRecorder';
import { saveAlbum } from '../../infrastructure/persistence/localPersistence';
import { salvaFileLocale } from '../files/trasferimentiFile';
import { prepareSavedVoiceMessage } from '../media/voiceMessaging';
import { messaggiSalvatiSelezionati } from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import { useDispatch, useSelector, useStore } from '../store/hooks';
import {
  bozzaSalvatiAggiornata,
  messaggioSalvatoAggiunto,
  messaggioSalvatoFissatoApplicato,
  reazioneSalvataApplicata,
  rispostaSalvatiImpostata,
} from '../store/messaggiSalvatiSlice';

export const useBozzaMessaggiSalvati = () =>
  useSelector(state => state.messaggiSalvati.dati.bozza);

export const useMessaggiSalvati = () => {
  const dispatch = useDispatch();
  const store = useStore();
  const ownId = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );
  const messaggi = useSelector(state => state.messaggiSalvati.dati.messaggi);
  const messaggiFissati = useSelector(
    state => state.messaggiSalvati.dati.messaggiFissati,
  );
  const rispostaInCorso = useSelector(
    state => state.messaggiSalvati.dati.rispostaInCorso,
  );

  const chiudi = useCallback(
    () => dispatch(messaggiSalvatiSelezionati(false)),
    [dispatch],
  );

  const aggiornaBozza = useCallback(
    (bozza: string) => dispatch(bozzaSalvatiAggiornata(bozza)),
    [dispatch],
  );

  const segnalaErroreAllegato = useCallback(
    (reason: unknown) => {
      dispatch(
        erroreMostrato(
          reason instanceof Error && reason.message
            ? reason.message
            : 'Salvataggio allegato non riuscito.',
        ),
      );
    },
    [dispatch],
  );

  const inviaTesto = useCallback(() => {
    if (!ownId) return;
    const { bozza, rispostaInCorso: currentReply } =
      store.getState().messaggiSalvati.dati;
    const trimmed = bozza.trim();
    if (!trimmed) return;
    dispatch(
      messaggioSalvatoAggiunto({
        id: crypto.randomUUID(),
        direzione: 'inviato',
        testo: trimmed,
        creatoIl: Date.now(),
        ...(currentReply ? { rispostaA: currentReply } : {}),
      }),
    );
  }, [dispatch, ownId, store]);

  const salvaFoto = useCallback(
    async (images: Uint8Array[], caption = '') => {
      if (!ownId) return false;
      try {
        const id = crypto.randomUUID();
        await saveAlbum(leggiIdentitaLocale(), ownId, id, images);
        const current = store.getState().identitaLocale;
        if (current.stato !== 'pronta' || current.identita.tacitusId !== ownId)
          return false;
        dispatch(
          messaggioSalvatoAggiunto({
            id,
            direzione: 'inviato',
            testo: caption,
            creatoIl: Date.now(),
            album: { id, count: images.length },
          }),
        );
        void announceLocalSyncedAsset('album', ownId, id);
        return true;
      } catch (reason) {
        segnalaErroreAllegato(reason);
        return false;
      }
    },
    [dispatch, ownId, segnalaErroreAllegato, store],
  );

  const salvaFile = useCallback(
    async (file: File, caption = '', kind?: FileKind) => {
      if (!ownId) return false;
      try {
        const meta = await salvaFileLocale(ownId, file, kind);
        const current = store.getState().identitaLocale;
        if (current.stato !== 'pronta' || current.identita.tacitusId !== ownId)
          return false;
        dispatch(
          messaggioSalvatoAggiunto({
            id: meta.id,
            direzione: 'inviato',
            testo: caption,
            creatoIl: Date.now(),
            file: meta,
          }),
        );
        void announceLocalSyncedAsset('file', ownId, meta.id);
        return true;
      } catch (reason) {
        segnalaErroreAllegato(reason);
        return false;
      }
    },
    [dispatch, ownId, segnalaErroreAllegato, store],
  );

  const aggiungiMessaggioVocale = useCallback(
    async (clip: RecordedVoiceClip): Promise<void> => {
      if (!ownId) return;
      const identita = leggiIdentitaLocale();
      const vocale = await prepareSavedVoiceMessage(identita, clip);
      dispatch(
        messaggioSalvatoAggiunto({
          id: crypto.randomUUID(),
          direzione: 'inviato',
          testo: '',
          creatoIl: Date.now(),
          vocale,
        }),
      );
      void announceLocalSyncedAsset('voice', ownId, vocale.blobId);
    },
    [dispatch, ownId],
  );

  const impostaRisposta = useCallback(
    (rispostaA?: RiferimentoRisposta) => {
      dispatch(rispostaSalvatiImpostata(rispostaA));
    },
    [dispatch],
  );

  const reagisci = useCallback(
    (targetMessageId: string, emoji: string | null) => {
      if (!ownId) return;
      if (emoji) registraEmojiReazione(emoji);
      dispatch(
        reazioneSalvataApplicata({
          targetMessageId,
          autoreId: ownId,
          emoji,
        }),
      );
    },
    [dispatch, ownId],
  );

  const fissaMessaggio = useCallback(
    (targetMessageId: string, fissato: boolean) => {
      if (!ownId) return;
      dispatch(
        messaggioSalvatoFissatoApplicato({
          targetMessageId,
          fissato,
          fissatoIl: Date.now(),
          fissatoDa: ownId,
        }),
      );
    },
    [dispatch, ownId],
  );

  return {
    aggiornaBozza,
    aggiungiMessaggioVocale,
    chiudi,
    fissaMessaggio,
    impostaRisposta,
    inviaTesto,
    messaggi,
    messaggiFissati,
    ownId,
    reagisci,
    rispostaInCorso,
    salvaFile,
    salvaFoto,
  };
};

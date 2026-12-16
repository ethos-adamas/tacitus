import { useCallback } from 'react';
import type { ChiaveChat } from '../../domain/elencoChat';
import {
  chatArchiviataAlternata,
  chatRimossaDaArchivio,
  rimuoviArchivioSuMessaggioImpostato,
} from '../store/chatArchiviateSlice';
import { useDispatch, useSelector } from '../store/hooks';
import { vistaArchivioImpostata } from '../store/navigazioneSlice';
import {
  selectArchivioAperto,
  selectChatArchiviate,
  selectElencoChatOrdinato,
  selectIsChatArchiviata,
  selectRiepilogoArchivio,
  selectRimuoviArchivioSuMessaggio,
} from '../store/selectors';

export const useAzioniChatArchiviate = () => {
  const dispatch = useDispatch();

  const alternaArchiviaChat = useCallback(
    (chiave: ChiaveChat) => {
      dispatch(chatArchiviataAlternata({ chiave, aggiornatoIl: Date.now() }));
    },
    [dispatch],
  );

  const rimuoviDaArchivio = useCallback(
    (chiave: ChiaveChat) => {
      dispatch(chatRimossaDaArchivio({ chiave, aggiornatoIl: Date.now() }));
    },
    [dispatch],
  );

  const impostaRimuoviSuMessaggio = useCallback(
    (valore: boolean) => {
      dispatch(
        rimuoviArchivioSuMessaggioImpostato({
          valore,
          aggiornatoIl: Date.now(),
        }),
      );
    },
    [dispatch],
  );

  const impostaVistaArchivio = useCallback(
    (aperta: boolean) => {
      dispatch(vistaArchivioImpostata(aperta));
    },
    [dispatch],
  );

  return {
    alternaArchiviaChat,
    rimuoviDaArchivio,
    impostaRimuoviSuMessaggio,
    impostaVistaArchivio,
  };
};

export const useStatoChatArchiviata = (chiave: ChiaveChat) => {
  const archiviata = useSelector(state =>
    selectIsChatArchiviata(state, chiave),
  );
  const { alternaArchiviaChat } = useAzioniChatArchiviate();

  const alterna = useCallback(() => {
    alternaArchiviaChat(chiave);
  }, [alternaArchiviaChat, chiave]);

  return { archiviata, alternaArchiviaChat: alterna };
};

export const useChatArchiviate = () => {
  const chatArchiviate = useSelector(selectChatArchiviate);
  const rimuoviAllArrivoMessaggio = useSelector(
    selectRimuoviArchivioSuMessaggio,
  );
  const archivioAperto = useSelector(selectArchivioAperto);
  const { archiviate } = useSelector(selectElencoChatOrdinato);
  const riepilogo = useSelector(selectRiepilogoArchivio);
  const {
    alternaArchiviaChat,
    rimuoviDaArchivio,
    impostaRimuoviSuMessaggio,
    impostaVistaArchivio,
  } = useAzioniChatArchiviate();

  const isChatArchiviata = useCallback(
    (chiave: ChiaveChat) => chatArchiviate.includes(chiave),
    [chatArchiviate],
  );

  return {
    chatArchiviate,
    archiviate,
    riepilogo,
    rimuoviAllArrivoMessaggio,
    archivioAperto,
    isChatArchiviata,
    alternaArchiviaChat,
    rimuoviDaArchivio,
    impostaRimuoviSuMessaggio,
    impostaVistaArchivio,
  };
};

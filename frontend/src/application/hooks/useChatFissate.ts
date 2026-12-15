import { useCallback } from 'react';
import type { ChiaveChat } from '../../domain/elencoChat';
import {
  chatFissataAlternata,
  chatFissateRiordinate,
} from '../store/chatFissateSlice';
import { useDispatch, useSelector, useStore } from '../store/hooks';
import {
  selectChatFissate,
  selectElencoChatOrdinato,
  selectIsChatFissata,
} from '../store/selectors';

export const useAzioniChatFissate = () => {
  const dispatch = useDispatch();
  const store = useStore();

  const alternaFissaChat = useCallback(
    (chiave: ChiaveChat) => {
      dispatch(chatFissataAlternata({ chiave, aggiornatoIl: Date.now() }));
    },
    [dispatch],
  );

  const riordinaChatFissate = useCallback(
    (chiave: ChiaveChat, nuovoIndice: number) => {
      const chiaviVisibili = selectElencoChatOrdinato(
        store.getState(),
      ).fissate.map(voce => voce.chiave);
      dispatch(
        chatFissateRiordinate({
          chiave,
          nuovoIndice,
          chiaviVisibili,
          aggiornatoIl: Date.now(),
        }),
      );
    },
    [dispatch, store],
  );

  return { alternaFissaChat, riordinaChatFissate };
};

export const useStatoChatFissata = (chiave: ChiaveChat) => {
  const fissata = useSelector(state => selectIsChatFissata(state, chiave));
  const { alternaFissaChat } = useAzioniChatFissate();

  const alterna = useCallback(() => {
    alternaFissaChat(chiave);
  }, [alternaFissaChat, chiave]);

  return { fissata, alternaFissaChat: alterna };
};

export const useChatFissate = () => {
  const chatFissate = useSelector(selectChatFissate);
  const { fissate, recenti } = useSelector(selectElencoChatOrdinato);
  const { alternaFissaChat, riordinaChatFissate } = useAzioniChatFissate();

  const isChatFissata = useCallback(
    (chiave: ChiaveChat) => chatFissate.includes(chiave),
    [chatFissate],
  );

  return {
    chatFissate,
    fissate,
    recenti,
    isChatFissata,
    alternaFissaChat,
    riordinaChatFissate,
  };
};

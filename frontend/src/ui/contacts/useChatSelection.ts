import type { KeyboardEvent } from 'react';
import { useDispatch, useSelector } from '../../application/store/hooks';
import {
  selezioneChatAlternata,
  selezioneChatAvviata,
} from '../../application/store/navigazioneSlice';
import type { ChiaveChat } from '../../domain/elencoChat';

export const useChatSelection = (key: ChiaveChat) => {
  const dispatch = useDispatch();
  const checked = useSelector(state => {
    const selection = state.navigazione.selezioneChat;
    return selection ? Boolean(selection[key]) : undefined;
  });
  const toggle = () => dispatch(selezioneChatAlternata(key));
  const handleSelectionKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== ' ' || !event.ctrlKey) return;
    event.preventDefault();
    if (event.repeat) return;
    if (checked === undefined) dispatch(selezioneChatAvviata(key));
    else toggle();
  };
  return { checked, handleSelectionKey, toggle };
};

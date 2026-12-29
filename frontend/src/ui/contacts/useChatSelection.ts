import { useDispatch, useSelector } from '../../application/store/hooks';
import { selezioneChatAlternata } from '../../application/store/navigazioneSlice';
import type { ChiaveChat } from '../../domain/elencoChat';

export const useChatSelection = (key: ChiaveChat) => {
  const dispatch = useDispatch();
  const checked = useSelector(state => {
    const selection = state.navigazione.selezioneChat;
    return selection ? Boolean(selection[key]) : undefined;
  });
  const toggle = () => dispatch(selezioneChatAlternata(key));
  return { checked, toggle };
};

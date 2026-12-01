import { useCallback } from 'react';
import type { TacitusId } from '../../domain/tacitusId';
import { conversazioneSelezionata } from '../store/conversazioniSlice';
import { useDispatch, useSelector } from '../store/hooks';
import { selectElencoConversazioni } from '../store/selectors';

export const useElencoConversazioni = () => {
  const dispatch = useDispatch();
  const voci = useSelector(selectElencoConversazioni);
  const seleziona = useCallback(
    (tacitusId: TacitusId) => {
      dispatch(conversazioneSelezionata(tacitusId));
    },
    [dispatch],
  );
  return { seleziona, voci };
};

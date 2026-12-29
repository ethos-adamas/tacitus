import type { Organizzazione } from '../../domain/organizzazione';
import { messaggioAggiornato } from '../store/modifiche';
import type { AppDispatch, RootState } from '../store/rootReducer';

export const organizzaNota =
  (id: string, data: Omit<Organizzazione, 'aggiornatoIl'>) =>
  (dispatch: AppDispatch, getState: () => RootState) => {
    const notes = getState().messaggiSalvati.dati.messaggi;
    const index = notes.findIndex(m => m.id === id);
    if (index < 0) return;
    const note = notes[index];
    const aggiornatoIl = Math.max(
      Date.now(),
      (note.organizzazione?.aggiornatoIl ?? 0) + 1,
    );
    dispatch(
      messaggioAggiornato({
        index,
        op: {
          kind: 'messaggio.salvato',
          messaggio: { ...note, organizzazione: { ...data, aggiornatoIl } },
        },
      }),
    );
  };

import { cronologieLocaliEliminate } from '../store/eventi';
import type { AppDispatch, RootState } from '../store/rootReducer';

export const eliminaCronologie =
  (targets: ReturnType<typeof cronologieLocaliEliminate>['payload']) =>
  (dispatch: AppDispatch, getState: () => RootState) => {
    const { album, outbox } = getState();
    const contacts = new Set(targets.contatti);
    const groups = new Set(targets.gruppi);
    const queued = outbox.items.some(item =>
      'contattoId' in item
        ? contacts.has(item.contattoId)
        : groups.has(item.groupId),
    );
    const transferring = [...contacts, ...groups].some(
      id => album.progresso[id] || album.anteprime[id],
    );
    if (queued || transferring) {
      throw new Error(
        'Ci sono invii in attesa o allegati in preparazione. Completa o annulla gli invii e riprova.',
      );
    }
    dispatch(cronologieLocaliEliminate(targets));
  };

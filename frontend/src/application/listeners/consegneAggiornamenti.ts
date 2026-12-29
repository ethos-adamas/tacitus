import type { UnknownAction } from '@reduxjs/toolkit';
import type { AggiornamentoInAttesa } from '../../domain/persistenza';
import { outboxRimossa } from '../store/outboxSlice';
import type { RootState } from '../store/rootReducer';

type Dispatch = (action: UnknownAction) => unknown;

// Keep a durable reference to the latest revision until the relay accepts it.
// Retries are idempotent, including after a crash between send and confirmation.
export const creaConsegneAggiornamenti = () => {
  const richieste = new Map<string, AggiornamentoInAttesa>();
  const inCorso = (item: AggiornamentoInAttesa) => {
    for (const pending of richieste.values()) if (pending === item) return true;
    return false;
  };
  const inviata = (item: AggiornamentoInAttesa, ids: string[]) => {
    for (const id of ids) richieste.set(id, item);
  };
  const conclusa = (
    id: string,
    success: boolean,
    state: RootState,
    dispatch: Dispatch,
  ) => {
    const item = richieste.get(id);
    richieste.delete(id);
    // A previous acknowledgement must not dequeue a more recent edit or vote.
    if (!item || !state.outbox?.items.includes(item)) return;
    if (success) dispatch(outboxRimossa(item.id));
    else if (!inCorso(item)) return item;
  };
  const azzera = (scopeId?: string) => {
    if (!scopeId) return richieste.clear();
    for (const [id, item] of richieste) {
      if (('groupId' in item ? item.groupId : item.contattoId) === scopeId)
        richieste.delete(id);
    }
  };
  return { inCorso, inviata, conclusa, azzera };
};

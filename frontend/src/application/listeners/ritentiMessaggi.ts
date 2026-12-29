import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import type { OutboxItem } from '../../domain/persistenza';
import type { RootState } from '../store/rootReducer';

export const erroreConsegnaTemporaneo = (codice: string): boolean =>
  codice === 'offline_queue_full' ||
  codice === 'rate_limited' ||
  codice === 'server_busy' ||
  codice === 'server_unavailable';

// One wake-up per conversation. A reconnect or a presence change can still
// trigger delivery earlier, and a completed or deleted item cannot be replayed.
export const creaRitentiMessaggi = <Id extends TacitusId | GroupId>() => {
  const timers = new Map<Id, ReturnType<typeof setTimeout>>();
  const ritardi = new WeakMap<OutboxItem, number>();
  const pianifica = (
    id: Id,
    item: OutboxItem,
    getState: () => RootState,
    flush: () => void,
  ) => {
    if (timers.has(id)) return;
    const ritardo = ritardi.get(item) ?? 30_000;
    ritardi.set(item, Math.min(ritardo * 2, 3_600_000));
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        const state = getState();
        if (
          state.outbox?.items.some(entry =>
            'contattoId' in entry
              ? entry.contattoId === id
              : entry.groupId === id,
          )
        )
          flush();
      }, ritardo),
    );
  };
  const azzera = (id?: Id) => {
    if (id !== undefined) {
      clearTimeout(timers.get(id));
      timers.delete(id);
    } else {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    }
  };
  return { pianifica, azzera };
};

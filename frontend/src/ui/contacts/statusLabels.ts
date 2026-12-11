import type { ConnessioneRelay } from '../../application/store/connessioneRelaySlice';
import type { Gruppo } from '../../domain/gruppi';
import type { StatoContatto } from '../../domain/relazioni';

export const CONTACT_STATUS_LABELS: Readonly<Record<StatoContatto, string>> = {
  'in-attesa': 'In attesa del contatto',
  offline: 'Offline',
  negoziazione: 'Connessione…',
  'riattivazione-necessaria': 'Riattivazione necessaria',
  'sessione-sicura': 'Online',
};

export const contactStatusLabel = (stato: StatoContatto): string =>
  CONTACT_STATUS_LABELS[stato];

export type GroupStatusVariant = 'list' | 'header';

export type GroupStatusPresentation = Readonly<{
  label: string;
  stateClass: string;
}>;

export const groupStatusPresentation = (
  stato: Gruppo['stato'],
  onlineCount: number,
  connection: ConnessioneRelay,
  variant: GroupStatusVariant = 'list',
): GroupStatusPresentation => {
  if (stato === 'rimosso') {
    return {
      label: variant === 'header' ? 'Sei stato rimosso dal gruppo' : 'Rimosso',
      stateClass: 'offline',
    };
  }
  if (stato === 'eliminato') {
    return {
      label: variant === 'header' ? 'Gruppo eliminato' : 'Eliminato',
      stateClass: 'offline',
    };
  }
  if (onlineCount === 0 && connection === 'offline') {
    return { label: 'Offline', stateClass: 'offline' };
  }
  if (onlineCount === 0) {
    return { label: 'Connessione…', stateClass: 'negoziazione' };
  }
  if (onlineCount === 1) {
    return { label: 'Solo tu online', stateClass: 'solo' };
  }
  return { label: `${onlineCount} online`, stateClass: 'sessione-sicura' };
};

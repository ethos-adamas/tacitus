import { describe, expect, it } from 'vitest';
import { contactStatusLabel, groupStatusPresentation } from '../statusLabels';

describe('statusLabels', () => {
  it('mappa ogni StatoContatto alla propria etichetta utente', () => {
    // Given / When / Then
    expect(contactStatusLabel('sessione-sicura')).toBe('Online');
    expect(contactStatusLabel('offline')).toBe('Offline');
    expect(contactStatusLabel('negoziazione')).toBe('Connessione…');
    expect(contactStatusLabel('in-attesa')).toBe('In attesa del contatto');
    expect(contactStatusLabel('riattivazione-necessaria')).toBe(
      'Riattivazione necessaria',
    );
  });

  it('calcola etichetta e classe CSS per lo stato del gruppo nelle varianti lista e intestazione', () => {
    // Given / When / Then: stati terminali differenziano copia lista vs header
    expect(groupStatusPresentation('rimosso', 0, 'online', 'list')).toEqual({
      label: 'Rimosso',
      stateClass: 'offline',
    });
    expect(groupStatusPresentation('rimosso', 0, 'online', 'header')).toEqual({
      label: 'Sei stato rimosso dal gruppo',
      stateClass: 'offline',
    });
    expect(groupStatusPresentation('eliminato', 2, 'online', 'list')).toEqual({
      label: 'Eliminato',
      stateClass: 'offline',
    });
    expect(groupStatusPresentation('eliminato', 2, 'online', 'header')).toEqual(
      {
        label: 'Gruppo eliminato',
        stateClass: 'offline',
      },
    );

    // Given / When / Then: gruppo attivo in base a presenza e stato relay
    expect(groupStatusPresentation('attivo', 0, 'offline')).toEqual({
      label: 'Offline',
      stateClass: 'offline',
    });
    expect(groupStatusPresentation('attivo', 0, 'connecting')).toEqual({
      label: 'Connessione…',
      stateClass: 'negoziazione',
    });
    expect(groupStatusPresentation('attivo', 1, 'online')).toEqual({
      label: 'Solo tu online',
      stateClass: 'solo',
    });
    expect(groupStatusPresentation('attivo', 3, 'online')).toEqual({
      label: '3 online',
      stateClass: 'sessione-sicura',
    });
  });
});

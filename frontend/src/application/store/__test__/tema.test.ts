import { describe, expect, it } from 'vitest';
import {
  sceltaTemaCambiata,
  temaDiSistemaCambiato,
  temaReducer,
} from '../temaSlice';

describe('stato del tema', () => {
  it('aggiorna il sistema solo per la scelta system', () => {
    // Given
    const initial = { scelta: 'system' as const, effettivo: 'light' as const };

    // When
    const followingSystem = temaReducer(initial, temaDiSistemaCambiato('dark'));
    const explicit = temaReducer(
      temaReducer(
        initial,
        sceltaTemaCambiata({ scelta: 'retro', effettivo: 'retro' }),
      ),
      temaDiSistemaCambiato('light'),
    );

    // Then
    expect(followingSystem.effettivo).toBe('dark');
    expect(explicit).toEqual({ scelta: 'retro', effettivo: 'retro' });
  });

  it('non sovrascrive la scelta esplicita evangelion al cambio di tema di sistema', () => {
    // Given
    const initial = { scelta: 'system' as const, effettivo: 'light' as const };
    const evangelionSelected = temaReducer(
      initial,
      sceltaTemaCambiata({ scelta: 'evangelion', effettivo: 'evangelion' }),
    );

    // When
    const afterSystemLight = temaReducer(
      evangelionSelected,
      temaDiSistemaCambiato('light'),
    );
    const afterSystemDark = temaReducer(
      evangelionSelected,
      temaDiSistemaCambiato('dark'),
    );

    // Then
    expect(afterSystemLight).toEqual({
      scelta: 'evangelion',
      effettivo: 'evangelion',
    });
    expect(afterSystemDark).toEqual({
      scelta: 'evangelion',
      effettivo: 'evangelion',
    });
  });
});

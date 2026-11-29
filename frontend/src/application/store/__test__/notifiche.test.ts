import { describe, expect, it } from 'vitest';
import { relayConnesso, relayDisconnesso } from '../eventi';
import {
  notificheConfigurate,
  notificheDisabilitate,
  notificheReducer,
  pushSincronizzazioneAvviata,
  pushSincronizzazioneCompletata,
  pushSincronizzazioneFallita,
} from '../notificheSlice';

describe('notificheSlice', () => {
  it('ignora azioni push tardive quando le notifiche sono disabilitate', () => {
    // Given
    let state = notificheReducer(
      undefined,
      notificheConfigurate({ abilitate: false, permesso: 'granted' }),
    );

    // When
    state = notificheReducer(state, pushSincronizzazioneAvviata());
    state = notificheReducer(state, pushSincronizzazioneCompletata());
    state = notificheReducer(state, pushSincronizzazioneFallita('errore'));

    // Then
    expect(state.abilitate).toBe(false);
    expect(state.pushStato).toBe('inattiva');
    expect(state.pushErrore).toBeNull();
  });

  it('resetta lo stato push obsoleto su notificheConfigurate al cambio di abilitazione', () => {
    // Given: notifiche attive con stato push in errore
    let state = notificheReducer(
      undefined,
      relayConnesso({ vapidPublicKey: 'Btest' }),
    );
    state = notificheReducer(
      state,
      notificheConfigurate({ abilitate: true, permesso: 'granted' }),
    );
    state = notificheReducer(state, pushSincronizzazioneFallita('errore'));
    expect(state.pushStato).toBe('errore');

    // When: disabilitazione e successiva riabilitazione
    state = notificheReducer(state, notificheDisabilitate());
    state = notificheReducer(
      state,
      notificheConfigurate({ abilitate: true, permesso: 'granted' }),
    );

    // Then: lo stato push torna pulito a inattiva
    expect(state.pushStato).toBe('inattiva');
    expect(state.pushErrore).toBeNull();

    // Given: push in errore mentre abilitate rimane true
    state = notificheReducer(
      state,
      pushSincronizzazioneFallita('errore temporaneo'),
    );

    // When: disabilitazione tramite notificheConfigurate
    state = notificheReducer(
      state,
      notificheConfigurate({ abilitate: false, permesso: 'granted' }),
    );

    // Then: pushStato e pushErrore vengono azzerati
    expect(state.pushStato).toBe('inattiva');
    expect(state.pushErrore).toBeNull();

    // When: disconnessione dal relay
    state = notificheReducer(state, relayDisconnesso());

    // Then
    expect(state.vapidPublicKey).toBeNull();
    expect(state.pushStato).toBe('inattiva');
  });
});

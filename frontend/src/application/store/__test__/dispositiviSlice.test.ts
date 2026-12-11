import { describe, expect, it } from 'vitest';
import {
  confrontaHlc,
  type EventoLogSync,
} from '../../../domain/sincronizzazioneDispositivi';
import {
  deltaSyncRemotoApplicato,
  dispositivoLocaleImpostato,
  dispositiviReducer,
  operazioneSyncLocaleAccodata,
} from '../dispositiviSlice';

describe('dispositiviSlice', () => {
  it('avanza causalmente state.hlc su deltaSyncRemotoApplicato con clock remoto nel futuro', () => {
    // Given: dispositivo locale con clock indietro rispetto a un dispositivo gemello
    let state = dispositiviReducer(
      undefined,
      dispositivoLocaleImpostato('dev-local'),
    );
    const remoteEvent: EventoLogSync = {
      originDeviceId: 'dev-remote',
      seq: 1,
      hlc: { wallMs: 2_000_000_000_000, counter: 4, deviceId: 'dev-remote' },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'm-remote-1',
          direzione: 'inviato',
          testo: 'Dal dispositivo con clock avanti',
          creatoIl: 2_000_000_000_000,
        },
      },
    };

    // When: applica il delta remoto con wall clock locale più vecchio, poi accoda un'operazione locale
    state = dispositiviReducer(
      state,
      deltaSyncRemotoApplicato({
        delta: [remoteEvent],
        nowMs: 1_700_000_000_000,
      }),
    );

    // Then: state.hlc è avanzato oltre l'HLC remoto
    expect(state.hlc).toBeDefined();
    expect(confrontaHlc(state.hlc!, remoteEvent.hlc)).toBe(1);

    // When: il dispositivo locale genera una nuova operazione subito dopo
    state = dispositiviReducer(
      state,
      operazioneSyncLocaleAccodata({
        nowMs: 1_700_000_000_100,
        op: {
          kind: 'messaggio.salvato',
          messaggio: {
            id: 'm-local-1',
            direzione: 'inviato',
            testo: 'Operazione locale causale successiva',
            creatoIl: 1_700_000_000_100,
          },
        },
      }),
    );

    // Then: l'operazione locale è strettamente maggiore dell'evento remoto
    const localEvent = state.logSync.find(
      entry => entry.originDeviceId === 'dev-local',
    );
    expect(localEvent).toBeDefined();
    expect(confrontaHlc(localEvent!.hlc, remoteEvent.hlc)).toBe(1);
    expect(state.hlc).toEqual(localEvent!.hlc);
  });

  it('mantiene idempotenza di state.hlc quando lo stesso delta remoto viene riapplicato', () => {
    // Given
    let state = dispositiviReducer(
      undefined,
      dispositivoLocaleImpostato('dev-local'),
    );
    const remoteEvent: EventoLogSync = {
      originDeviceId: 'dev-remote',
      seq: 1,
      hlc: { wallMs: 2_000_000_000_000, counter: 2, deviceId: 'dev-remote' },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'm-dup',
          direzione: 'inviato',
          testo: 'Duplicato',
          creatoIl: 2_000_000_000_000,
        },
      },
    };

    // When: applica due volte lo stesso delta remoto
    state = dispositiviReducer(
      state,
      deltaSyncRemotoApplicato({
        delta: [remoteEvent],
        nowMs: 1_700_000_000_000,
      }),
    );
    const hlcAfterFirst = state.hlc;
    expect(hlcAfterFirst).toBeDefined();
    state = dispositiviReducer(
      state,
      deltaSyncRemotoApplicato({
        delta: [remoteEvent],
        nowMs: 1_700_000_000_500,
      }),
    );

    // Then: la riapplicazione idempotente non incrementa ulteriormente il contatore HLC
    expect(state.hlc).toEqual(hlcAfterFirst);
  });
});

import { describe, expect, it } from 'vitest';
import {
  confrontaHlc,
  MAX_HLC_DRIFT_MS,
  MAX_SYNC_LOG_ENTRIES,
  type EventoLogSync,
} from '../../../domain/sincronizzazioneDispositivi';
import {
  chiaveRevisioneAssetSync,
  deltaSyncRemotoApplicato,
  dispositivoLocaleImpostato,
  dispositiviReducer,
  operazioneSyncLocaleAccodata,
  statoDispositiviResettato,
} from '../dispositiviSlice';
import { assetSincronizzato } from '../eventi';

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
      hlc: { wallMs: 1_700_000_060_000, counter: 4, deviceId: 'dev-remote' },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'm-remote-1',
          direzione: 'inviato',
          testo: 'Dal dispositivo con clock avanti',
          creatoIl: 1_700_000_060_000,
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

    // Then: la riapplicazione idempotente non incrementa ulteriormente il contatore HLC e limita il drift estremo
    expect(hlcAfterFirst?.wallMs).toBe(1_700_000_000_000 + MAX_HLC_DRIFT_MS);
    expect(state.hlc).toEqual(hlcAfterFirst);
  });

  it('incrementa assetSyncRevision in modo indipendente per asset e lo azzera su statoDispositiviResettato', () => {
    // Given
    let state = dispositiviReducer(
      undefined,
      dispositivoLocaleImpostato('dev-local'),
    );
    const albumKey = chiaveRevisioneAssetSync('album', 'scope-1', 'asset-a');
    const fileKey = chiaveRevisioneAssetSync('file', 'scope-1', 'asset-b');

    // When
    state = dispositiviReducer(
      state,
      assetSincronizzato({
        assetKind: 'album',
        scopeId: 'scope-1',
        assetId: 'asset-a',
      }),
    );
    state = dispositiviReducer(
      state,
      assetSincronizzato({
        assetKind: 'album',
        scopeId: 'scope-1',
        assetId: 'asset-a',
      }),
    );
    state = dispositiviReducer(
      state,
      assetSincronizzato({
        assetKind: 'file',
        scopeId: 'scope-1',
        assetId: 'asset-b',
      }),
    );

    // Then
    expect(state.assetSyncRevision[albumKey]).toBe(2);
    expect(state.assetSyncRevision[fileKey]).toBe(1);

    // When: reset dispositivi
    state = dispositiviReducer(state, statoDispositiviResettato('dev-new'));

    // Then
    expect(state.assetSyncRevision).toEqual({});
  });

  it('non scrive un HLC con deviceId vuoto se deltaSyncRemotoApplicato arriva prima di dispositivoLocaleImpostato (I4)', () => {
    // Given: stato iniziale con deviceIdLocale === '' e hlc === undefined
    const remoteEvent: EventoLogSync = {
      originDeviceId: 'dev-remote',
      seq: 1,
      hlc: { wallMs: 1_700_000_001_000, counter: 0, deviceId: 'dev-remote' },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'm-early',
          direzione: 'inviato',
          testo: 'Delta precoce',
          creatoIl: 1_700_000_001_000,
        },
      },
    };

    // When: applica delta remoto senza deviceIdLocale configurato
    const state = dispositiviReducer(
      undefined,
      deltaSyncRemotoApplicato({
        delta: [remoteEvent],
        nowMs: 1_700_000_000_000,
      }),
    );

    // Then: il delta è registrato ma state.hlc rimane undefined anziché contenere deviceId ''
    expect(state.logSync).toHaveLength(1);
    expect(state.hlc).toBeUndefined();
  });

  it('clampa wallMs di un evento remoto nel 2099 così non resta pinnato in coda né evicta operazioni locali più recenti (B2)', () => {
    // Given: dispositivo locale pronto e un evento remoto avvelenato nell anno 2099
    const nowMs = 1_700_000_000_000;
    let state = dispositiviReducer(
      undefined,
      dispositivoLocaleImpostato('dev-local'),
    );
    const poisonedRemote: EventoLogSync = {
      originDeviceId: 'dev-skewed',
      seq: 1,
      hlc: {
        wallMs: Date.UTC(2099, 0, 1),
        counter: 77,
        deviceId: 'dev-skewed',
      },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'm-2099',
          direzione: 'inviato',
          testo: 'futuro 2099',
          creatoIl: nowMs,
        },
      },
    };

    // When: applica il delta 2099 e poi accoda MAX_SYNC_LOG_ENTRIES operazioni locali
    state = dispositiviReducer(
      state,
      deltaSyncRemotoApplicato({
        delta: [poisonedRemote],
        nowMs,
      }),
    );
    expect(state.logSync[0].hlc.wallMs).toBe(nowMs + MAX_HLC_DRIFT_MS);
    expect(confrontaHlc(state.logSync[0].hlc, state.hlc!)).toBe(-1);

    for (let i = 1; i <= MAX_SYNC_LOG_ENTRIES; i += 1) {
      state = dispositiviReducer(
        state,
        operazioneSyncLocaleAccodata({
          nowMs: nowMs + i,
          op: {
            kind: 'messaggio.salvato',
            messaggio: {
              id: `local-${i}`,
              direzione: 'inviato',
              testo: `msg ${i}`,
              creatoIl: nowMs + i,
            },
          },
        }),
      );
    }

    // Then: l'evento remoto 2099 è stato evictato e tutte le 500 operazioni locali recenti sono preservate
    expect(state.logSync).toHaveLength(MAX_SYNC_LOG_ENTRIES);
    expect(state.logSync.some(e => e.originDeviceId === 'dev-skewed')).toBe(
      false,
    );
    expect(state.logSync.at(-1)?.originDeviceId).toBe('dev-local');
    expect(state.logSync.at(-1)?.seq).toBe(MAX_SYNC_LOG_ENTRIES);
  });
});

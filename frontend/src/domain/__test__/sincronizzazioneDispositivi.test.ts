import { describe, expect, it, vi } from 'vitest';
import { parseGroupId } from '../gruppi';
import { parseTacitusId } from '../tacitusId';
import {
  applicaDeltaIdempotente,
  avanzaHlc,
  calcolaDeltaMancante,
  confrontaHlc,
  fondiHlc,
  MAX_HLC_DRIFT_MS,
  MAX_SYNC_LOG_ENTRIES,
  type EventoLogSync,
} from '../sincronizzazioneDispositivi';
import {
  creaCodiceAccoppiamento,
  parseCodiceAccoppiamento,
} from '../../infrastructure/devices/pairingUri';
import { extractRawP256FromSpki } from '../../infrastructure/identity/passkeyProvider';

describe('Eventual Consistency & Multi-Device Sync (CRDT / HLC)', () => {
  it('mantiene ordinamento totale deterministico via Hybrid Logical Clock anche con clock disallineati', () => {
    // Given
    const hlcPhone = avanzaHlc(undefined, 1_700_000_005_000, 'dev-phone');
    const hlcLaptopBehind = fondiHlc(
      undefined,
      hlcPhone,
      1_700_000_000_000,
      'dev-laptop',
    );

    // When / Then
    expect(hlcLaptopBehind.wallMs).toBe(1_700_000_005_000);
    expect(hlcLaptopBehind.counter).toBe(1);
    expect(confrontaHlc(hlcPhone, hlcLaptopBehind)).toBe(-1);
  });

  it('calcola il delta mancante via anti-entropy state vector e converge in modo idempotente e commutativo', () => {
    // Given
    const e1: EventoLogSync = {
      originDeviceId: 'dev-a',
      seq: 1,
      hlc: { wallMs: 1_000, counter: 0, deviceId: 'dev-a' },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'm-1',
          direzione: 'inviato',
          testo: 'Nota dal telefono',
          creatoIl: 1_000,
        },
      },
    };
    const e2: EventoLogSync = {
      originDeviceId: 'dev-b',
      seq: 1,
      hlc: { wallMs: 1_000, counter: 0, deviceId: 'dev-b' },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'm-2',
          direzione: 'inviato',
          testo: 'Nota dal PC',
          creatoIl: 1_000,
        },
      },
    };

    // When: devA and devB exchange missing deltas in opposite orders and replay duplicates
    const deltaForB = calcolaDeltaMancante([e1], { 'dev-b': 1 });
    const deltaForA = calcolaDeltaMancante([e2], { 'dev-a': 1 });

    const stateA = applicaDeltaIdempotente([e1], { 'dev-a': 1 }, [
      ...deltaForA,
      e1,
    ]);
    const stateB = applicaDeltaIdempotente([e2], { 'dev-b': 1 }, [
      ...deltaForB,
      e2,
    ]);

    // Then: both devices converge to the exact same ordered log and state vector
    expect(stateA.log).toEqual(stateB.log);
    expect(stateA.vettore).toEqual({ 'dev-a': 1, 'dev-b': 1 });
    expect(stateB.vettore).toEqual({ 'dev-a': 1, 'dev-b': 1 });
    expect(stateA.nuoviEventi).toHaveLength(1);
    expect(stateB.nuoviEventi).toHaveLength(1);
  });

  it('codifica e valida il codice di accoppiamento dispositivo tacitus-pair://v3', () => {
    // Given
    const tacitusId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const commitment =
      '831d24a08fa6a9f5c8cc93f3225f74f3030c63a3bdcec03db31ecee85489541b';
    const rawCode = creaCodiceAccoppiamento({
      v: 3,
      tacitusId,
      deviceId: '0AAAA-AAAAA-AAAAA-AAAAA-AAAAAA',
      label: 'MacBook Pro',
      commitment,
    });

    // When
    const parsed = parseCodiceAccoppiamento(rawCode);

    // Then
    expect(parsed.v).toBe(3);
    expect(parsed.tacitusId).toBe(tacitusId);
    expect(parsed.deviceId).toBe('0AAAA-AAAAA-AAAAA-AAAAA-AAAAAA');
    expect(parsed.label).toBe('MacBook Pro');
    expect(parsed.commitment).toBe(commitment);
    expect(() => parseCodiceAccoppiamento('invalid://code')).toThrow();
  });

  it('estrae correttamente una chiave pubblica P-256 non compressa da SPKI WebAuthn', () => {
    // Given
    const spkiPrefix = new Uint8Array([
      0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02,
      0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03,
      0x42, 0x00,
    ]);
    const rawPoint = new Uint8Array(65);
    rawPoint[0] = 0x04;
    rawPoint.fill(0xab, 1);
    const spki = new Uint8Array(spkiPrefix.length + rawPoint.length);
    spki.set(spkiPrefix, 0);
    spki.set(rawPoint, spkiPrefix.length);

    // When
    const extracted = extractRawP256FromSpki(spki.buffer);

    // Then
    expect(extracted.length).toBe(65);
    expect(extracted[0]).toBe(0x04);
    expect(extracted[64]).toBe(0xab);
  });

  it('codifica e decodifica tacitus-pair://v3 con etichetta UTF-8 e rifiuta commitment non validi', () => {
    // Given
    const tacitusId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const commitment =
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const rawCode = creaCodiceAccoppiamento({
      v: 3,
      tacitusId,
      deviceId: '01234-56789-ABCDE-FGHJK-MNPQR0',
      label: 'Telefono di Nicolò',
      commitment,
    });

    // When
    const parsed = parseCodiceAccoppiamento(rawCode);

    // Then
    expect(rawCode.startsWith('tacitus-pair://v3/')).toBe(true);
    expect(parsed).toEqual({
      v: 3,
      tacitusId,
      deviceId: '01234-56789-ABCDE-FGHJK-MNPQR0',
      label: 'Telefono di Nicolò',
      commitment,
    });

    expect(() =>
      parseCodiceAccoppiamento('tacitus-pair://v3/eyJ2IjozfQ'),
    ).toThrow();
  });

  it('converge in modo idempotente sui nuovi delta di relazione, blocco, lettura e gruppo', () => {
    // Given
    const bobId = parseTacitusId('12345-6789A-BCDEF-GHJKM-NPQRS1');
    const groupId = parseGroupId('23456-789AB-CDEFG-HJKMN-PQRST2');
    const deltaRemoto: EventoLogSync[] = [
      {
        originDeviceId: 'dev_beta02',
        seq: 1,
        hlc: avanzaHlc(undefined, 10_000, 'dev_beta02'),
        op: {
          kind: 'relazione.imposta',
          contatto: {
            tacitusId: bobId,
            nickname: 'bob',
          },
          relazione: {
            tacitusId: bobId,
            stato: 'attiva',
            offlineCapable: true,
          },
        },
      },
      {
        originDeviceId: 'dev_beta02',
        seq: 2,
        hlc: avanzaHlc(undefined, 10_100, 'dev_beta02'),
        op: {
          kind: 'contatto.blocco',
          contattoId: bobId,
          bloccato: true,
        },
      },
      {
        originDeviceId: 'dev_beta02',
        seq: 3,
        hlc: avanzaHlc(undefined, 10_200, 'dev_beta02'),
        op: {
          kind: 'gruppo.rimosso',
          groupId,
          motivo: 'eliminato',
        },
      },
    ];

    // When
    const first = applicaDeltaIdempotente([], {}, deltaRemoto);
    const second = applicaDeltaIdempotente(
      first.log,
      first.vettore,
      deltaRemoto,
    );

    // Then
    expect(first.nuoviEventi).toHaveLength(3);
    expect(first.vettore).toEqual({ dev_beta02: 3 });
    expect(second.nuoviEventi).toHaveLength(0);
    expect(calcolaDeltaMancante(first.log, { dev_beta02: 2 })).toEqual([
      deltaRemoto[2],
    ]);
  });

  it('usa il fast-path O(1) tail-append in applicaDeltaIdempotente senza sort per un singolo evento strettamente successivo', () => {
    // Given: un log pieno a MAX_SYNC_LOG_ENTRIES voci ordinate per HLC
    const log: EventoLogSync[] = [];
    for (let i = 1; i <= MAX_SYNC_LOG_ENTRIES; i += 1) {
      log.push({
        originDeviceId: 'dev_a',
        seq: i,
        hlc: { wallMs: 1_000 + i, counter: 0, deviceId: 'dev_a' },
        op: {
          kind: 'messaggio.salvato',
          messaggio: {
            id: `m-${i}`,
            direzione: 'inviato',
            testo: `msg ${i}`,
            creatoIl: 1_000 + i,
          },
        },
      });
    }
    const vettore = { dev_a: MAX_SYNC_LOG_ENTRIES };
    const minSeq = { dev_a: 1 };
    const nextEntry: EventoLogSync = {
      originDeviceId: 'dev_a',
      seq: MAX_SYNC_LOG_ENTRIES + 1,
      hlc: {
        wallMs: 1_000 + MAX_SYNC_LOG_ENTRIES + 1,
        counter: 0,
        deviceId: 'dev_a',
      },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'm-next',
          direzione: 'inviato',
          testo: 'nuovo',
          creatoIl: 1_000 + MAX_SYNC_LOG_ENTRIES + 1,
        },
      },
    };
    const sortSpy = vi.spyOn(Array.prototype, 'sort');

    try {
      // When
      const result = applicaDeltaIdempotente(log, vettore, [nextEntry], minSeq);

      // Then: nessun sort, finestra troncata a MAX_SYNC_LOG_ENTRIES, minSeq aggiornato a 2
      expect(sortSpy).not.toHaveBeenCalled();
      expect(result.log).toHaveLength(MAX_SYNC_LOG_ENTRIES);
      expect(result.log[0].seq).toBe(2);
      expect(result.log[result.log.length - 1]).toBe(nextEntry);
      expect(result.nuoviEventi).toEqual([nextEntry]);
      expect(result.vettore).toEqual({ dev_a: MAX_SYNC_LOG_ENTRIES + 1 });
      expect(result.minSeqPerOrigine).toEqual({ dev_a: 2 });
    } finally {
      sortSpy.mockRestore();
    }
  });

  it('limita il drift futuro di fondiHlc a nowMs + MAX_HLC_DRIFT_MS mantenendo la monotonicità locale', () => {
    // Given: un dispositivo gemello con orologio sballato nell'anno 2099
    const nowMs = 1_700_000_000_000;
    const poisonedRemote = {
      wallMs: Date.UTC(2099, 0, 1),
      counter: 42,
      deviceId: 'dev-skewed',
    };
    const localCurrent = {
      wallMs: nowMs,
      counter: 2,
      deviceId: 'dev-local',
    };

    // When: fonde il timestamp remoto futuro
    const merged = fondiHlc(localCurrent, poisonedRemote, nowMs, 'dev-local');

    // Then: wallMs non viene avvelenato al 2099 ma clamped a nowMs + MAX_HLC_DRIFT_MS
    expect(merged.wallMs).toBe(nowMs + MAX_HLC_DRIFT_MS);
    expect(merged.deviceId).toBe('dev-local');
    expect(confrontaHlc(localCurrent, merged)).toBe(-1);

    // When: un secondo merge allo stesso nowMs o con local già oltre il clamp mantiene monotonicità locale
    const mergedAgain = fondiHlc(merged, poisonedRemote, nowMs, 'dev-local');
    expect(mergedAgain.wallMs).toBe(nowMs + MAX_HLC_DRIFT_MS);
    expect(mergedAgain.counter).toBe(merged.counter + 1);
    expect(confrontaHlc(merged, mergedAgain)).toBe(-1);

    const aheadLocal = {
      wallMs: nowMs + MAX_HLC_DRIFT_MS + 60_000,
      counter: 5,
      deviceId: 'dev-local',
    };
    const preservedMonotonic = fondiHlc(
      aheadLocal,
      poisonedRemote,
      nowMs,
      'dev-local',
    );
    expect(preservedMonotonic.wallMs).toBe(aheadLocal.wallMs);
    expect(preservedMonotonic.counter).toBe(6);
  });

  it('ignora in applicaDeltaIdempotente eventi già applicati (seq <= vettoreLocale) anche se evicti dal log da 500 voci', () => {
    // Given: un log da MAX_SYNC_LOG_ENTRIES contenente seq 6..505 (seq 1..5 sono stati evicti)
    const evictedCount = 5;
    const log: EventoLogSync[] = [];
    for (
      let seq = evictedCount + 1;
      seq <= MAX_SYNC_LOG_ENTRIES + evictedCount;
      seq += 1
    ) {
      log.push({
        originDeviceId: 'dev_origin',
        seq,
        hlc: { wallMs: 10_000 + seq, counter: 0, deviceId: 'dev_origin' },
        op: {
          kind: 'messaggio.salvato',
          messaggio: {
            id: `msg-${seq}`,
            direzione: 'inviato',
            testo: `nota ${seq}`,
            creatoIl: 10_000 + seq,
          },
        },
      });
    }
    const vettoreLocale = {
      dev_origin: MAX_SYNC_LOG_ENTRIES + evictedCount,
    };
    const redeliveredEvicted: EventoLogSync = {
      originDeviceId: 'dev_origin',
      seq: 3,
      hlc: { wallMs: 10_003, counter: 0, deviceId: 'dev_origin' },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'msg-3',
          direzione: 'inviato',
          testo: 'nota vecchia già evicta',
          creatoIl: 10_003,
        },
      },
    };
    const brandNew: EventoLogSync = {
      originDeviceId: 'dev_origin',
      seq: MAX_SYNC_LOG_ENTRIES + evictedCount + 1,
      hlc: {
        wallMs: 10_000 + MAX_SYNC_LOG_ENTRIES + evictedCount + 1,
        counter: 0,
        deviceId: 'dev_origin',
      },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'msg-new',
          direzione: 'inviato',
          testo: 'nota nuova',
          creatoIl: 10_000 + MAX_SYNC_LOG_ENTRIES + evictedCount + 1,
        },
      },
    };

    // When: viene riconsegnato solo un evento evicto
    const replayOnly = applicaDeltaIdempotente(log, vettoreLocale, [
      redeliveredEvicted,
    ]);

    // Then: nessun evento applicato e log invariato
    expect(replayOnly.nuoviEventi).toEqual([]);
    expect(replayOnly.log).toEqual(log);
    expect(replayOnly.vettore).toEqual(vettoreLocale);

    // When: un batch misto contiene sia l'evento evicto sia uno realmente nuovo
    const mixed = applicaDeltaIdempotente(log, vettoreLocale, [
      redeliveredEvicted,
      brandNew,
    ]);

    // Then: solo l'evento nuovo viene applicato
    expect(mixed.nuoviEventi).toEqual([brandNew]);
    expect(mixed.vettore.dev_origin).toBe(brandNew.seq);
    expect(mixed.log.some(e => e.seq === 3)).toBe(false);
  });

  it('applica il backfill fuori ordine [A:2, A:3] arrivato dopo [A:4] e scarta solo seq < minRetained o origini completamente evictate a log pieno (B3)', () => {
    // Given: il dispositivo riceve live A:4 prima che arrivino A:2 e A:3
    const makeEntry = (
      origin: string,
      seq: number,
      wallMs: number,
    ): EventoLogSync => ({
      originDeviceId: origin,
      seq,
      hlc: { wallMs, counter: 0, deviceId: origin },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: `${origin}-${seq}`,
          direzione: 'inviato',
          testo: `msg ${origin}:${seq}`,
          creatoIl: wallMs,
        },
      },
    });
    const a2 = makeEntry('dev_a', 2, 10_200);
    const a3 = makeEntry('dev_a', 3, 10_300);
    const a4 = makeEntry('dev_a', 4, 10_400);

    // When: arriva prima A:4 e poi il backfill fuori ordine [A:2, A:3]
    const afterA4 = applicaDeltaIdempotente([], {}, [a4]);
    const afterBackfill = applicaDeltaIdempotente(
      afterA4.log,
      afterA4.vettore,
      [a2, a3, a4],
      afterA4.minSeqPerOrigine,
    );

    // Then: A:2 e A:3 vengono applicati, A:4 duplicato è ignorato e il vettore resta al massimo (4)
    expect(afterBackfill.nuoviEventi).toEqual([a2, a3]);
    expect(afterBackfill.log.map(e => e.seq)).toEqual([2, 3, 4]);
    expect(afterBackfill.vettore).toEqual({ dev_a: 4 });

    // Given: log pieno a MAX_SYNC_LOG_ENTRIES di soli eventi dev_b, con dev_a completamente evictato (vettore dev_a: 5)
    const fullLogOfB: EventoLogSync[] = [];
    for (let i = 1; i <= MAX_SYNC_LOG_ENTRIES; i += 1) {
      fullLogOfB.push(makeEntry('dev_b', i, 20_000 + i));
    }
    const vettoreEvictedA = { dev_a: 5, dev_b: MAX_SYNC_LOG_ENTRIES };

    // When: arriva un replay di A:3 (<= 5, già evictato) insieme ad A:6 (nuovo)
    const a6 = makeEntry('dev_a', 6, 30_000);
    const afterEvictedOrigin = applicaDeltaIdempotente(
      fullLogOfB,
      vettoreEvictedA,
      [a3, a6],
    );

    // Then: A:3 evictato viene rifiutato mentre A:6 viene applicato
    expect(afterEvictedOrigin.nuoviEventi).toEqual([a6]);
    expect(afterEvictedOrigin.vettore.dev_a).toBe(6);
  });

  it('azzera il contatore HLC solo oltre il limite di deriva e ordina il delta corretto prima di quello al limite', () => {
    // Given
    const nowMs = 1_700_000_000_000;
    const limit = nowMs + MAX_HLC_DRIFT_MS;
    const atLimit: EventoLogSync = {
      originDeviceId: 'dev_a',
      seq: 1,
      hlc: { wallMs: limit, counter: 7, deviceId: 'dev_a' },
      op: { kind: 'chat.fissate', ordine: [], aggiornatoIl: nowMs },
    };
    const beyondLimit: EventoLogSync = {
      ...atLimit,
      originDeviceId: 'dev_b',
      hlc: { wallMs: limit + 1, counter: 8, deviceId: 'dev_b' },
    };

    // When
    const result = applicaDeltaIdempotente(
      [],
      {},
      [atLimit, beyondLimit],
      {},
      nowMs,
    );

    // Then
    const expected = [
      { ...beyondLimit, hlc: { wallMs: limit, counter: 0, deviceId: 'dev_b' } },
      atLimit,
    ];
    expect(result.log).toEqual(expected);
    expect(result.nuoviEventi).toEqual(expected);
  });

  it('limita wallMs degli eventi remoti in applicaDeltaIdempotente a nowMs + MAX_HLC_DRIFT_MS evitando pinning in coda o evizione di op locali (B2)', () => {
    // Given: un evento remoto con timestamp nell anno 2099
    const nowMs = 1_700_000_000_000;
    const skewedRemote: EventoLogSync = {
      originDeviceId: 'dev_remote',
      seq: 1,
      hlc: {
        wallMs: Date.UTC(2099, 0, 1),
        counter: 99,
        deviceId: 'dev_remote',
      },
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'remote-2099',
          direzione: 'inviato',
          testo: 'clock 2099',
          creatoIl: nowMs,
        },
      },
    };

    // When: viene applicato con nowMs e poi segue un evento locale con HLC avanzato
    const afterRemote = applicaDeltaIdempotente(
      [],
      {},
      [skewedRemote],
      {},
      nowMs,
    );
    const localHlc = fondiHlc(
      undefined,
      afterRemote.nuoviEventi[0].hlc,
      nowMs,
      'dev_local',
    );
    const localEntry: EventoLogSync = {
      originDeviceId: 'dev_local',
      seq: 1,
      hlc: localHlc,
      op: {
        kind: 'messaggio.salvato',
        messaggio: {
          id: 'local-after',
          direzione: 'inviato',
          testo: 'locale dopo remoto',
          creatoIl: nowMs + 10,
        },
      },
    };
    const afterLocal = applicaDeltaIdempotente(
      afterRemote.log,
      afterRemote.vettore,
      [localEntry],
      afterRemote.minSeqPerOrigine,
    );

    // Then: il remoto è clamped a nowMs + MAX_HLC_DRIFT_MS (counter 0) e l'evento locale si ordina dopo di esso
    expect(afterRemote.log[0].hlc).toEqual({
      wallMs: nowMs + MAX_HLC_DRIFT_MS,
      counter: 0,
      deviceId: 'dev_remote',
    });
    expect(afterLocal.log.at(-1)).toEqual(localEntry);
    expect(confrontaHlc(afterRemote.log[0].hlc, localEntry.hlc)).toBe(-1);
  });
});

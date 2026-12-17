import { describe, expect, it, vi } from 'vitest';
import { parseGroupId } from '../gruppi';
import { parseTacitusId } from '../tacitusId';
import {
  applicaDeltaIdempotente,
  avanzaHlc,
  calcolaDeltaMancante,
  confrontaHlc,
  fondiHlc,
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
});

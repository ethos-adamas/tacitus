import { describe, expect, it } from 'vitest';
import {
  chiavePartecipanteChiamata,
  clampVolumePartecipante,
  contaPartecipantiChiamata,
  creaCallId,
  DEFAULT_VOLUME_PARTECIPANTE,
  DISPOSITIVO_CHIAMATA_LEGACY,
  formatDurataChiamata,
  isMotivoFineChiamata,
  MAX_VOLUME_PARTECIPANTE,
  MIN_VOLUME_PARTECIPANTE,
  motivoFineChiamataLabel,
  shouldInitiateCallOffer,
} from '../chiamate';
import { parseTacitusId } from '../tacitusId';

const ALICE_ID = parseTacitusId('01234-56789-ABCDE-FGHJK-MNPQR0');
const BOB_ID = parseTacitusId('11234-56789-ABCDE-FGHJK-MNPQR1');

describe('domain/chiamate', () => {
  it('costruisce chiavi partecipante univoche con fallback legacy quando deviceId manca o è vuoto', () => {
    // Given: un TacitusId con o senza deviceId valorizzato
    // When: si generano le chiavi partecipante
    const withDevice = chiavePartecipanteChiamata(ALICE_ID, 'dev-mac');
    const withSpaces = chiavePartecipanteChiamata(ALICE_ID, '  dev-mac  ');
    const withoutDevice = chiavePartecipanteChiamata(ALICE_ID);
    const blankDevice = chiavePartecipanteChiamata(ALICE_ID, '   ');

    // Then: le chiavi normalizzano gli spazi e usano il suffisso legacy in assenza di deviceId
    expect(withDevice).toBe(`${ALICE_ID}::dev-mac`);
    expect(withSpaces).toBe(withDevice);
    expect(withoutDevice).toBe(`${ALICE_ID}::${DISPOSITIVO_CHIAMATA_LEGACY}`);
    expect(blankDevice).toBe(withoutDevice);
  });

  it('risolve in modo deterministico e asimmetrico il glare di offerta WebRTC', () => {
    // Given: due chiavi partecipante distinte (anche multi-dispositivo dello stesso utente)
    const aliceA = chiavePartecipanteChiamata(ALICE_ID, 'dev-a');
    const aliceB = chiavePartecipanteChiamata(ALICE_ID, 'dev-b');
    const bob = chiavePartecipanteChiamata(BOB_ID, 'dev-1');

    // When / Then: esattamente uno dei due estremi avvia l'offerta
    expect(shouldInitiateCallOffer(aliceA, bob)).toBe(true);
    expect(shouldInitiateCallOffer(bob, aliceA)).toBe(false);
    expect(shouldInitiateCallOffer(aliceA, aliceB)).toBe(true);
    expect(shouldInitiateCallOffer(aliceB, aliceA)).toBe(false);

    // Then: identità identiche o vuote non avviano mai offerte
    expect(shouldInitiateCallOffer(aliceA, aliceA)).toBe(false);
    expect(shouldInitiateCallOffer('', bob)).toBe(false);
    expect(shouldInitiateCallOffer(aliceA, '')).toBe(false);
  });

  it('formatta la durata della chiamata in MM:SS sotto un ora e HH:MM:SS da un ora in poi', () => {
    // Given / When / Then: durate negative, zero, secondi, minuti e ore
    expect(formatDurataChiamata(-5_000)).toBe('00:00');
    expect(formatDurataChiamata(Number.NaN)).toBe('00:00');
    expect(formatDurataChiamata(0)).toBe('00:00');
    expect(formatDurataChiamata(999)).toBe('00:00');
    expect(formatDurataChiamata(84_500)).toBe('01:24');
    expect(formatDurataChiamata(3_599_000)).toBe('59:59');
    expect(formatDurataChiamata(3_600_000)).toBe('01:00:00');
    expect(formatDurataChiamata(3_725_000)).toBe('01:02:05');
  });

  it('genera e valida gli identificativi chiamata', () => {
    // Given: un generatore valido e generatori non validi
    // When: si crea un callId di default e uno iniettato
    const generated = creaCallId();
    const injected = creaCallId(() => 'call-custom-123');

    // Then: gli ID validi sono accettati e gli ID con spazi o vuoti vengono rifiutati
    expect(generated.length).toBeGreaterThan(0);
    expect(injected).toBe('call-custom-123');
    expect(() => creaCallId(() => '')).toThrow(
      'Identificativo chiamata non valido.',
    );
    expect(() => creaCallId(() => 'call with spaces')).toThrow(
      'Identificativo chiamata non valido.',
    );
  });

  it('riconosce e traduce tutti i motivi di chiusura chiamata e conta i partecipanti', () => {
    // Given: i motivi validi e uno sconosciuto
    // When / Then: type guard ed etichette italiane coerenti
    expect(isMotivoFineChiamata('hangup')).toBe(true);
    expect(isMotivoFineChiamata('answered_elsewhere')).toBe(true);
    expect(isMotivoFineChiamata('unknown')).toBe(false);
    expect(motivoFineChiamataLabel('busy')).toContain('occupato');
    expect(motivoFineChiamataLabel('timeout')).toContain('Nessuna risposta');
    expect(motivoFineChiamataLabel('answered_elsewhere')).toContain(
      'altro dispositivo',
    );

    const key = chiavePartecipanteChiamata(BOB_ID, 'dev-1');
    expect(
      contaPartecipantiChiamata({
        partecipanti: {
          [key]: {
            chiave: key,
            tacitusId: BOB_ID,
            deviceId: 'dev-1',
            video: false,
            audioMuto: false,
            parlando: false,
            connesso: true,
          },
        },
      }),
    ).toBe(2);
  });

  it('clampa il volume partecipante nell intervallo intero 0..200 con fallback 100 per valori non finiti', () => {
    // Given: limiti di dominio del volume partecipante (0..200, default 100)
    expect(MIN_VOLUME_PARTECIPANTE).toBe(0);
    expect(DEFAULT_VOLUME_PARTECIPANTE).toBe(100);
    expect(MAX_VOLUME_PARTECIPANTE).toBe(200);

    // When / Then: valori validi, decimali, fuori soglia e non finiti vengono normalizzati
    expect(clampVolumePartecipante(-10)).toBe(0);
    expect(clampVolumePartecipante(0)).toBe(0);
    expect(clampVolumePartecipante(100)).toBe(100);
    expect(clampVolumePartecipante(155.4)).toBe(155);
    expect(clampVolumePartecipante(155.6)).toBe(156);
    expect(clampVolumePartecipante(250)).toBe(200);
    expect(clampVolumePartecipante(Number.NaN)).toBe(100);
    expect(clampVolumePartecipante(Number.POSITIVE_INFINITY)).toBe(100);
    expect(clampVolumePartecipante(Number.NEGATIVE_INFINITY)).toBe(100);
  });
});

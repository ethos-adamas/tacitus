import { describe, expect, it } from 'vitest';
import bundledChangelog from '@changelog?raw';
import { version as currentAppVersion } from '../../../package.json';
import {
  confrontaVersioni,
  haNovitaNonLette,
  isVersioneNuova,
  normalizzaVersioneChangelog,
  parseChangelog,
} from '../changelog';

describe('changelog — normalizzazione e confronto versioni', () => {
  it('normalizza versioni semver valide con o senza prefisso v e spazi', () => {
    // Given
    const inputs = ['3.4.0', ' v3.4.0 ', 'V10.2.15'];

    // When
    const results = inputs.map(normalizzaVersioneChangelog);

    // Then
    expect(results).toEqual(['3.4.0', '3.4.0', '10.2.15']);
  });

  it('rifiuta stringhe di versione non valide', () => {
    // Given
    const invalidInputs = [
      '',
      '   ',
      '3.4',
      '3.4.0.1',
      '3.4.0-rc.1',
      'vv3.4.0',
      'abc',
    ];

    // When
    const results = invalidInputs.map(normalizzaVersioneChangelog);

    // Then
    expect(results.every(value => value === undefined)).toBe(true);
  });

  it('confronta numericamente major, minor e patch', () => {
    // Given / When / Then
    expect(confrontaVersioni('3.4.0', '3.10.0')).toBeLessThan(0);
    expect(confrontaVersioni('2.9.9', '3.0.0')).toBeLessThan(0);
    expect(confrontaVersioni('3.2.1', '3.2.0')).toBeGreaterThan(0);
    expect(confrontaVersioni('v3.4.0', '3.4.0')).toBe(0);
    expect(() => confrontaVersioni('3.4', '3.4.0')).toThrow();
  });
});

describe('changelog — stato novità non lette e versioni nuove', () => {
  it('segnala novità non lette quando manca una versione letta o quella corrente è più recente', () => {
    // Given / When / Then
    expect(haNovitaNonLette('3.4.0', undefined)).toBe(true);
    expect(haNovitaNonLette('3.4.0', '')).toBe(true);
    expect(haNovitaNonLette('3.4.0', 'non-valida')).toBe(true);
    expect(haNovitaNonLette('3.4.0', '3.3.0')).toBe(true);
    expect(haNovitaNonLette('3.10.0', '3.4.0')).toBe(true);
  });

  it('non segnala novità quando ultimaVersioneLetta è uguale o superiore alla corrente', () => {
    // Given / When / Then
    expect(haNovitaNonLette('3.4.0', '3.4.0')).toBe(false);
    expect(haNovitaNonLette('3.4.0', '3.5.0')).toBe(false);
  });

  it('evidenzia solo la versione corrente come nuova se non è mai stata letta alcuna versione', () => {
    // Given
    const versioneCorrente = '3.4.0';

    // When / Then
    expect(isVersioneNuova('3.4.0', versioneCorrente, undefined)).toBe(true);
    expect(isVersioneNuova('3.3.0', versioneCorrente, undefined)).toBe(false);
    expect(isVersioneNuova('3.5.0', versioneCorrente, undefined)).toBe(false);
  });

  it('evidenzia tutte le versioni comprese tra ultimaVersioneLetta e versioneCorrente', () => {
    // Given
    const versioneCorrente = '3.4.0';
    const ultimaVersioneLetta = '3.2.0';

    // When / Then
    expect(
      isVersioneNuova('3.4.0', versioneCorrente, ultimaVersioneLetta),
    ).toBe(true);
    expect(
      isVersioneNuova('3.3.0', versioneCorrente, ultimaVersioneLetta),
    ).toBe(true);
    expect(
      isVersioneNuova('3.2.1', versioneCorrente, ultimaVersioneLetta),
    ).toBe(true);
    expect(
      isVersioneNuova('3.2.0', versioneCorrente, ultimaVersioneLetta),
    ).toBe(false);
    expect(
      isVersioneNuova('3.1.0', versioneCorrente, ultimaVersioneLetta),
    ).toBe(false);
    expect(
      isVersioneNuova('3.5.0', versioneCorrente, ultimaVersioneLetta),
    ).toBe(false);
  });

  it('non evidenzia alcuna versione come nuova dopo aver letto la versione corrente', () => {
    // Given / When / Then
    expect(isVersioneNuova('3.4.0', '3.4.0', '3.4.0')).toBe(false);
    expect(isVersioneNuova('3.3.0', '3.4.0', '3.4.0')).toBe(false);
  });
});

describe('changelog — parser markdown', () => {
  it('estrae versioni, date opzionali, riepiloghi e voci con o senza titolo', () => {
    // Given
    const markdown = [
      '# Cronologia delle versioni',
      '',
      'Testo introduttivo da ignorare.',
      '',
      '## 3.4.0',
      '',
      'Riepilogo della 3.4.0 su una riga.',
      '',
      '- **Titolo con *corsivo* interno**: descrizione completa della novità.',
      '- Voce semplice senza titolo in grassetto.',
      '',
      '## Sezione non semver da ignorare',
      '',
      '- Non deve comparire.',
      '',
      '## 1.4.0 — 22 ottobre 2026',
      '',
      '- **Nuovo stile**: grafica aggiornata.',
    ].join('\r\n');

    // When
    const parsed = parseChangelog(markdown);

    // Then
    expect(parsed).toEqual([
      {
        versione: '3.4.0',
        riepilogo: 'Riepilogo della 3.4.0 su una riga.',
        voci: [
          {
            titolo: 'Titolo con *corsivo* interno',
            testo: 'descrizione completa della novità.',
          },
          {
            testo: 'Voce semplice senza titolo in grassetto.',
          },
        ],
      },
      {
        versione: '1.4.0',
        data: '22 ottobre 2026',
        voci: [
          {
            titolo: 'Nuovo stile',
            testo: 'grafica aggiornata.',
          },
        ],
      },
    ]);
  });

  it('parsa correttamente il CHANGELOG.md reale con la versione corrente in testa e senza gergo software o architetturale', () => {
    // Given
    const forbiddenTerms: readonly RegExp[] = [
      /\bIndexedDB\b/i,
      /\bRedux\b/i,
      /\bPlaywright\b/i,
      /\bWebAuthn\b/i,
      /\bPBKDF2\b/i,
      /\bCRDT\b/i,
      /\bECDH\b/i,
      /\bHKDF\b/i,
      /\bAES-GCM\b/i,
      /\bAES-256-GCM\b/i,
      /\bRust\b/i,
      /device\.sync/i,
      /\bdevice_id\b/i,
      /\bsnapshot\b/i,
      /\bWOFF2\b/i,
      /variabili CSS/i,
      /self-hosted/i,
      /Barlow Condensed/i,
      /Share Tech Mono/i,
      /Shippori Mincho/i,
      /eventual[- ]consisten/i,
      /Hybrid Logical Clock/i,
      /anti-entropy/i,
      /delta-sync/i,
      /test di regressione/i,
      /focus nelle modali/i,
      /ri-renderizzare/i,
      /svuotare la cache/i,
      /prova computazionale/i,
      /intento volatile/i,
      /\bE2EE\b/i,
    ];

    // When
    const versions = parseChangelog(bundledChangelog);

    // Then
    expect(versions.length).toBeGreaterThanOrEqual(20);
    expect(versions[0]?.versione).toBe(currentAppVersion);
    expect(versions[0]?.riepilogo).toBeTruthy();
    expect(versions[0]?.voci.length).toBeGreaterThanOrEqual(3);
    expect(versions[versions.length - 1]?.versione).toBe('0.1.0');
    expect(versions[versions.length - 1]?.data).toBe('19 agosto 2026');
    for (const entry of versions) {
      expect(entry.voci.length).toBeGreaterThan(0);
    }
    for (const pattern of forbiddenTerms) {
      expect(bundledChangelog).not.toMatch(pattern);
    }
  });
});

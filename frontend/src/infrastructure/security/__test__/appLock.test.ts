import { afterEach, describe, expect, it } from 'vitest';
import {
  changeAppLockPasscode,
  clearActiveLockKey,
  createAppLock,
  getActiveLockKey,
  isLockWrappedSnapshot,
  openWithLockKey,
  parseAppLockRecord,
  parseAutoLockMinutes,
  sealWithLockKey,
  setActiveLockKey,
  unlockAppLock,
  validatePasscode,
} from '../appLock';

describe('appLock (cifratura locale con passcode)', () => {
  afterEach(() => {
    clearActiveLockKey();
  });

  it('valida la lunghezza minima e massima del passcode', () => {
    // Given / When / Then
    expect(validatePasscode('123')).toContain('almeno 4');
    expect(validatePasscode('1234')).toBeUndefined();
    expect(validatePasscode('a'.repeat(65))).toContain('massimo 64');
  });

  it('crea il blocco locale, sblocca con passcode corretto e rifiuta passcode errato', async () => {
    // Given
    const { lockKey, record } = await createAppLock('segreto-2026', 5);
    const parsed = parseAppLockRecord(record);

    // When
    const unlockedKey = await unlockAppLock(parsed, 'segreto-2026');

    // Then
    expect(unlockedKey).toBeDefined();
    expect(lockKey).toBeDefined();
    expect(parsed.autoLockMinutes).toBe(5);
    await expect(unlockAppLock(parsed, 'sbagliato')).rejects.toThrow(
      'Passcode non valido.',
    );
  });

  it('cambia il passcode preservando la stessa chiave DEK per aprire dati già cifrati', async () => {
    // Given
    const { lockKey, record } = await createAppLock('vecchio-pin', 15);
    const inner = {
      nonce: new Uint8Array(12).fill(7),
      ciphertext: new Uint8Array([1, 2, 3, 4, 5, 6]),
    };
    const wrapped = await sealWithLockKey(lockKey, inner);

    // When
    const updated = await changeAppLockPasscode(
      record,
      'vecchio-pin',
      'nuovo-pin-sicuro',
    );
    const unlockedAfterChange = await unlockAppLock(
      updated,
      'nuovo-pin-sicuro',
    );
    const opened = await openWithLockKey(unlockedAfterChange, wrapped);

    // Then
    expect(isLockWrappedSnapshot(wrapped)).toBe(true);
    expect('nonce' in opened).toBe(true);
    if ('nonce' in opened) {
      expect(Array.from(opened.nonce)).toEqual(Array.from(inner.nonce));
      expect(Array.from(opened.ciphertext)).toEqual(
        Array.from(inner.ciphertext),
      );
    }
    await expect(unlockAppLock(updated, 'vecchio-pin')).rejects.toThrow(
      'Passcode non valido.',
    );
  });

  it('gestisce in memoria la chiave attiva e la cancella al blocco', async () => {
    // Given
    const { lockKey } = await createAppLock('pass-mem', 1);

    // When
    setActiveLockKey(lockKey);
    expect(getActiveLockKey()).toBe(lockKey);
    clearActiveLockKey();

    // Then
    expect(getActiveLockKey()).toBeUndefined();
  });

  it('valida AutoLockMinutes tramite allowlist esplicita rifiutando stringhe vuote e valori fuori elenco', () => {
    // Given / When / Then
    expect(parseAutoLockMinutes('0')).toBe(0);
    expect(parseAutoLockMinutes('1')).toBe(1);
    expect(parseAutoLockMinutes('5')).toBe(5);
    expect(parseAutoLockMinutes('15')).toBe(15);
    expect(parseAutoLockMinutes('30')).toBe(30);
    expect(parseAutoLockMinutes(15)).toBe(15);
    expect(parseAutoLockMinutes('')).toBeUndefined();
    expect(parseAutoLockMinutes('   ')).toBeUndefined();
    expect(parseAutoLockMinutes('999')).toBeUndefined();
    expect(parseAutoLockMinutes('abc')).toBeUndefined();
    expect(parseAutoLockMinutes(NaN)).toBeUndefined();
    expect(parseAutoLockMinutes(null)).toBeUndefined();
  });
});

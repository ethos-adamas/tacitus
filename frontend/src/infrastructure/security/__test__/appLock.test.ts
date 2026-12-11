import { afterEach, describe, expect, it, vi } from 'vitest';
import { toBase64Url } from '../../encoding/base64Url';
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

  it('usa busta binaria compatta v2 per sealWithLockKey senza JSON né base64 e rifiuta manomissioni', async () => {
    // Given
    const { lockKey } = await createAppLock('pass-v2', 5);
    const inner = {
      nonce: new Uint8Array(12).map((_, index) => index + 1),
      ciphertext: new Uint8Array(1024).map((_, index) => (index * 13) & 0xff),
    };
    const btoaSpy = vi.spyOn(globalThis, 'btoa');
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    try {
      // When
      const wrapped = await sealWithLockKey(lockKey, inner);

      // Then: formato binario compatto [0x54, 0x02, ...12-byte iv, ...ciphertext]
      expect(wrapped).toBeInstanceOf(Uint8Array);
      expect(isLockWrappedSnapshot(wrapped)).toBe(true);
      const bytes = wrapped as Uint8Array;
      expect(bytes[0]).toBe(0x54);
      expect(bytes[1]).toBe(0x02);
      expect(bytes.length).toBe(2 + 12 + 1 + 12 + inner.ciphertext.length + 16);
      expect(btoaSpy).not.toHaveBeenCalled();
      expect(stringifySpy).not.toHaveBeenCalled();

      // When: decifra
      const opened = await openWithLockKey(lockKey, wrapped);
      expect(opened.nonce).toEqual(inner.nonce);
      expect(opened.ciphertext).toEqual(inner.ciphertext);

      // When: manomissione rifiutata
      const tampered = new Uint8Array(bytes);
      tampered[tampered.length - 1] ^= 0xff;
      await expect(openWithLockKey(lockKey, tampered)).rejects.toThrow();
      expect(isLockWrappedSnapshot(new Uint8Array([0x54, 0x01]))).toBe(false);
    } finally {
      btoaSpy.mockRestore();
      stringifySpy.mockRestore();
    }
  });

  it('legge senza interruzioni anche le buste legacy v1 JSON + base64 in openWithLockKey', async () => {
    // Given: una busta legacy lockV1 cifrata con il formato JSON+base64 v1
    const { lockKey } = await createAppLock('pass-legacy', 5);
    const inner = {
      nonce: new Uint8Array(12).fill(9),
      ciphertext: new Uint8Array([10, 20, 30, 40, 50]),
    };
    const outerIv = crypto.getRandomValues(new Uint8Array(12));
    const legacyPlaintext = new TextEncoder().encode(
      JSON.stringify({
        kind: 'aes',
        nonce: toBase64Url(inner.nonce),
        ciphertext: toBase64Url(inner.ciphertext),
      }),
    );
    const legacyCiphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: outerIv,
          additionalData: new TextEncoder().encode(
            'tacitus/app-lock-envelope/v1',
          ),
        },
        lockKey,
        legacyPlaintext,
      ),
    );
    const legacyEnvelope = {
      lockV1: { nonce: outerIv, ciphertext: legacyCiphertext },
    };

    // When
    const detected = isLockWrappedSnapshot(legacyEnvelope);
    const opened = await openWithLockKey(lockKey, legacyEnvelope);

    // Then
    expect(detected).toBe(true);
    expect(opened.nonce).toEqual(inner.nonce);
    expect(opened.ciphertext).toEqual(inner.ciphertext);
  });
});

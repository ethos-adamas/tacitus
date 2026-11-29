import { afterEach, describe, expect, it, vi } from 'vitest';

const { isTauriMock } = vi.hoisted(() => ({
  isTauriMock: vi.fn(() => false),
}));

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: isTauriMock,
}));

import { notificationSoundSupported, shouldNotify } from '../notifications';

describe('notifiche', () => {
  afterEach(() => {
    isTauriMock.mockReset();
    isTauriMock.mockReturnValue(false);
  });

  it('notifica soltanto quando abilitate e Tacitus non è in primo piano', () => {
    // Given
    const enabled = true;

    // When
    const hidden = shouldNotify(enabled, 'hidden', false);
    const visible = shouldNotify(enabled, 'visible', true);

    // Then
    expect(hidden).toBe(true);
    expect(visible).toBe(false);
    expect(shouldNotify(false, 'hidden', false)).toBe(false);
  });

  it('abilita il suono desktop soltanto fuori da Tauri mobile', () => {
    // Given
    isTauriMock.mockReturnValue(false);

    // When / Then
    expect(notificationSoundSupported()).toBe(true);

    // Given
    isTauriMock.mockReturnValue(true);

    // When / Then
    expect(notificationSoundSupported()).toBe(false);
  });
});

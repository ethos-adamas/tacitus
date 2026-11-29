import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NOTIFICATION_SOUND_KEY,
  notificationSoundEnabled,
  playNotificationSound,
  saveNotificationSoundEnabled,
} from '../notificationSound';

describe('suono delle notifiche desktop', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('è disabilitato per default e valida la preferenza salvata in localStorage', () => {
    // Given
    expect(notificationSoundEnabled()).toBe(false);
    localStorage.setItem(NOTIFICATION_SOUND_KEY, 'unexpected');

    // When / Then
    expect(notificationSoundEnabled()).toBe(false);

    // When
    saveNotificationSoundEnabled(true);

    // Then
    expect(localStorage.getItem(NOTIFICATION_SOUND_KEY)).toBe('true');
    expect(notificationSoundEnabled()).toBe(true);

    // When
    saveNotificationSoundEnabled(false);

    // Then
    expect(notificationSoundEnabled()).toBe(false);
  });

  it('non fallisce se localStorage non è disponibile', () => {
    // Given
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => {
        throw new Error('storage blocked');
      },
    });

    // When / Then
    expect(notificationSoundEnabled()).toBe(false);
    expect(() => saveNotificationSoundEnabled(true)).not.toThrow();
  });

  it('sintetizza un chime a due armoniche tramite Web Audio API e sblocca un AudioContext sospeso', async () => {
    // Given
    const oscillators: Array<{
      type: OscillatorType;
      frequency: { setValueAtTime: ReturnType<typeof vi.fn> };
      connect: ReturnType<typeof vi.fn>;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
    }> = [];
    const gains: Array<{
      gain: {
        setValueAtTime: ReturnType<typeof vi.fn>;
        linearRampToValueAtTime: ReturnType<typeof vi.fn>;
        exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
      };
      connect: ReturnType<typeof vi.fn>;
    }> = [];
    const destination = {};
    let resumeSpy: ReturnType<typeof vi.fn> | undefined;

    class MockAudioContext {
      currentTime = 1;
      state: AudioContextState = 'suspended';
      destination = destination;
      resume = vi.fn(async () => {
        this.state = 'running';
      });
      constructor() {
        resumeSpy = this.resume;
      }
      createOscillator = vi.fn(() => {
        const osc = {
          type: 'sine' as OscillatorType,
          frequency: { setValueAtTime: vi.fn() },
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        };
        oscillators.push(osc);
        return osc;
      });
      createGain = vi.fn(() => {
        const gain = {
          gain: {
            setValueAtTime: vi.fn(),
            linearRampToValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
        };
        gains.push(gain);
        return gain;
      });
    }

    vi.stubGlobal('AudioContext', MockAudioContext);

    // When
    playNotificationSound();
    await Promise.resolve();

    // Then
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(oscillators).toHaveLength(2);
    expect(gains).toHaveLength(2);
    expect(oscillators.map(osc => osc.type)).toEqual(['sine', 'triangle']);
    expect(oscillators[0].connect).toHaveBeenCalledWith(gains[0]);
    expect(gains[0].connect).toHaveBeenCalledWith(destination);
    expect(gains[0].gain.linearRampToValueAtTime).toHaveBeenCalledWith(
      0.18,
      expect.closeTo(1.008, 4),
    );
    expect(gains[0].gain.exponentialRampToValueAtTime).toHaveBeenCalledWith(
      expect.any(Number),
      expect.closeTo(1.388, 4),
    );
    expect(oscillators[0].start).toHaveBeenCalledWith(1);
    expect(oscillators[1].start).toHaveBeenCalled();
    expect(oscillators[0].stop).toHaveBeenCalled();
    expect(oscillators[1].stop).toHaveBeenCalled();
  });

  it('non accoda oscillatori se AudioContext resta sospeso dopo resume()', async () => {
    // Given
    const createOscillator = vi.fn();

    class PermanentlySuspendedAudioContext {
      currentTime = 0;
      state: AudioContextState = 'suspended';
      destination = {};
      resume = vi.fn().mockResolvedValue(undefined);
      createOscillator = createOscillator;
      createGain = vi.fn();
    }

    vi.stubGlobal('AudioContext', PermanentlySuspendedAudioContext);

    // When
    playNotificationSound();
    await Promise.resolve();

    // Then
    expect(createOscillator).not.toHaveBeenCalled();
  });

  it('ignora silenziosamente AudioContext assente, errore di costruzione o autoplay bloccato', async () => {
    // Given: AudioContext assente
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);

    // When / Then
    expect(() => playNotificationSound()).not.toThrow();

    // Given: costruttore che lancia errore
    class ThrowingAudioContext {
      constructor() {
        throw new Error('Web Audio disabled');
      }
    }
    vi.stubGlobal('AudioContext', ThrowingAudioContext);

    // When / Then
    expect(() => playNotificationSound()).not.toThrow();

    // Given: resume() rifiutata per autoplay bloccato
    class BlockedAudioContext {
      currentTime = 0;
      state: AudioContextState = 'suspended';
      destination = {};
      resume = vi.fn().mockRejectedValue(new Error('Autoplay blocked'));
      createOscillator = vi.fn(() => {
        throw new Error('blocked');
      });
      createGain = vi.fn();
    }
    vi.stubGlobal('AudioContext', BlockedAudioContext);

    // When / Then
    expect(() => playNotificationSound()).not.toThrow();
    await Promise.resolve();
  });
});

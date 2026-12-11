import { describe, expect, it } from 'vitest';
import {
  computeReconnectDelayMs,
  createReconnectBackoffPolicy,
} from '../reconnectPolicy';

describe('ReconnectBackoffPolicy', () => {
  it('calcola ritardi esponenziali con jitter deterministico e rispetto del tetto massimo', () => {
    // Given
    const midpoint = () => 0.5;
    const minJitter = () => 0;
    const maxJitter = () => 1;

    // When / Then
    expect(computeReconnectDelayMs(0, midpoint)).toBe(1_000);
    expect(computeReconnectDelayMs(1, midpoint)).toBe(2_000);
    expect(computeReconnectDelayMs(2, midpoint)).toBe(4_000);
    expect(computeReconnectDelayMs(5, midpoint)).toBe(30_000);
    expect(computeReconnectDelayMs(0, minJitter)).toBe(750);
    expect(computeReconnectDelayMs(0, maxJitter)).toBe(1_250);
    expect(computeReconnectDelayMs(10, maxJitter)).toBe(30_000);
  });

  it('incrementa i tentativi, segnala errore una sola volta dopo la soglia di fallimenti consecutivi e si azzera su reset', () => {
    // Given
    const policy = createReconnectBackoffPolicy({ random: () => 0.5 });

    // When / Then: primi due fallimenti silenziosi, terzo segnala errore, quarto non duplica
    expect(policy.recordFailure(true)).toBe(false);
    expect(policy.recordFailure(true)).toBe(false);
    expect(policy.recordFailure(true)).toBe(true);
    expect(policy.recordFailure(true)).toBe(false);
    expect(policy.getConsecutiveFailures()).toBe(4);

    // When: nextDelayMs avanza il backoff esponenziale
    expect(policy.nextDelayMs()).toBe(1_000);
    expect(policy.nextDelayMs()).toBe(2_000);
    expect(policy.getAttempt()).toBe(2);

    // When: resetAttempts azzera solo il contatore tentativi (es. evento online)
    policy.resetAttempts();
    expect(policy.getAttempt()).toBe(0);
    expect(policy.nextDelayMs()).toBe(1_000);
    expect(policy.getConsecutiveFailures()).toBe(4);

    // When: reset completo (connessione riuscita o nuova connect)
    policy.reset();
    expect(policy.getAttempt()).toBe(0);
    expect(policy.getConsecutiveFailures()).toBe(0);
    expect(policy.recordFailure(false)).toBe(false);
    expect(policy.recordFailure(false)).toBe(false);
    // Anche superata la soglia, se canReportError è false non segnala finché non torna true
    expect(policy.recordFailure(false)).toBe(false);
    expect(policy.recordFailure(true)).toBe(true);
  });
});

import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SegmentedTabs, type SegmentedTabOption } from '../SegmentedTabs';

afterEach(cleanup);

type TabId = 'first' | 'second' | 'third';

const OPTIONS: readonly SegmentedTabOption<TabId>[] = [
  { value: 'first', label: 'Primo', tabId: 't-1', panelId: 'p-1' },
  { value: 'second', label: 'Secondo', tabId: 't-2', panelId: 'p-2' },
  { value: 'third', label: 'Terzo', tabId: 't-3', panelId: 'p-3' },
];

const TabsHarness = () => {
  const [value, setValue] = useState<TabId>('first');
  return (
    <SegmentedTabs
      ariaLabel="Sezioni di prova"
      options={OPTIONS}
      value={value}
      onChange={setValue}
    />
  );
};

describe('SegmentedTabs', () => {
  it('gestisce navigazione da tastiera ArrowRight, ArrowLeft, Home ed End con focus DOM e roving tabIndex', () => {
    // Given
    render(<TabsHarness />);
    const first = screen.getByRole('tab', { name: 'Primo' });
    const second = screen.getByRole('tab', { name: 'Secondo' });
    const third = screen.getByRole('tab', { name: 'Terzo' });
    expect(
      screen.getByRole('tablist', { name: 'Sezioni di prova' }),
    ).toBeDefined();
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(first.getAttribute('tabindex')).toBe('0');
    expect(second.getAttribute('tabindex')).toBe('-1');
    expect(first.getAttribute('aria-controls')).toBe('p-1');

    // When: ArrowRight passa al secondo tab
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });

    // Then
    expect(second.getAttribute('aria-selected')).toBe('true');
    expect(second.getAttribute('tabindex')).toBe('0');
    expect(document.activeElement).toBe(second);

    // When: End salta all'ultimo tab
    fireEvent.keyDown(second, { key: 'End' });

    // Then
    expect(third.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(third);

    // When: ArrowRight dall'ultimo tab ritorna al primo (wrap)
    fireEvent.keyDown(third, { key: 'ArrowRight' });

    // Then
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(first);

    // When: ArrowLeft dal primo tab ritorna all'ultimo (wrap)
    fireEvent.keyDown(first, { key: 'ArrowLeft' });

    // Then
    expect(third.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(third);

    // When: Home torna al primo tab
    fireEvent.keyDown(third, { key: 'Home' });

    // Then
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(first);
  });
});

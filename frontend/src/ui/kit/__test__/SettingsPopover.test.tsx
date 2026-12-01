import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Button } from '../Button';
import { SettingsPopover } from '../SettingsPopover';

afterEach(cleanup);

it('apre il pannello impostazioni con vincoli di altezza e scroll verticale', () => {
  // Given
  render(
    <SettingsPopover trigger={<Button>Impostazioni</Button>}>
      <div>Contenuto impostazioni</div>
    </SettingsPopover>,
  );

  // When
  fireEvent.click(screen.getByRole('button', { name: 'Impostazioni' }));

  // Then
  const panel = screen.getByRole('dialog');
  expect(panel.classList.contains('settings-panel')).toBe(true);
  expect(panel.className).toContain('overflow-y-auto');
  expect(panel.className).toContain('overscroll-contain');
  expect(panel.className).toContain('--radix-popover-content-available-height');
  expect(screen.getByText('Contenuto impostazioni')).toBeDefined();
});

it('supporta apertura e chiusura controllata per evitare doppie sovrapposizioni con le modali', () => {
  // Given
  const onOpenChange = vi.fn();
  const { rerender } = render(
    <SettingsPopover
      open
      onOpenChange={onOpenChange}
      trigger={<Button>Impostazioni</Button>}>
      <div>Contenuto controllato</div>
    </SettingsPopover>,
  );

  // When
  expect(screen.getByText('Contenuto controllato')).toBeDefined();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

  // Then
  expect(onOpenChange).toHaveBeenCalledWith(false);

  // When
  rerender(
    <SettingsPopover
      open={false}
      onOpenChange={onOpenChange}
      trigger={<Button>Impostazioni</Button>}>
      <div>Contenuto controllato</div>
    </SettingsPopover>,
  );

  // Then
  expect(screen.queryByText('Contenuto controllato')).toBeNull();
});

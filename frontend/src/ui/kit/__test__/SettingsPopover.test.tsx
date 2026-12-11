import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Button } from '../Button';
import { SettingsPopover } from '../SettingsPopover';

afterEach(cleanup);

it('apre il pannello impostazioni con le classi semantiche di popover', () => {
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
  expect(panel.classList.contains('ui-popover-content')).toBe(true);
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

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Button } from '../Button';
import { SettingsPopover } from '../SettingsPopover';

afterEach(cleanup);

it('apre il pannello impostazioni con le classi semantiche di popover e nome accessibile', () => {
  // Given
  render(
    <SettingsPopover trigger={<Button>Impostazioni</Button>}>
      <div>Contenuto impostazioni</div>
    </SettingsPopover>,
  );

  // When
  fireEvent.click(screen.getByRole('button', { name: 'Impostazioni' }));

  // Then
  const panel = screen.getByRole('dialog', { name: 'Impostazioni Tacitus' });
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
  fireEvent.keyDown(
    screen.getByRole('dialog', { name: 'Impostazioni Tacitus' }),
    { key: 'Escape' },
  );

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

it('non sposta il focus automatico su un campo select all apertura (previene apertura nativa dropdown su iOS Safari)', () => {
  // Given: un SettingsPopover dove il primo controllo focalizzabile è una select (come Tema in IdentitySetup)
  render(
    <SettingsPopover trigger={<Button>Impostazioni Tacitus</Button>}>
      <label htmlFor="tema-select">Tema</label>
      <select id="tema-select" defaultValue="system">
        <option value="system">Sistema</option>
        <option value="dark">Scuro</option>
      </select>
    </SettingsPopover>,
  );

  // When: l'utente apre il pannello impostazioni
  fireEvent.click(screen.getByRole('button', { name: 'Impostazioni Tacitus' }));

  // Then: il pannello si apre, il focus NON cade sulla select e resta sul contenitore del popover per Escape/Tab
  const panel = screen.getByRole('dialog', { name: 'Impostazioni Tacitus' });
  const select = screen.getByLabelText('Tema');
  expect(document.activeElement).not.toBe(select);
  expect(document.activeElement).toBe(panel);
});

it('permette di chiudere il pannello con Escape ripristinando il focus sul trigger e interagire esplicitamente con la select Tema', async () => {
  // Given: un SettingsPopover con la select Tema come primo controllo focalizzabile
  const onThemeChange = vi.fn();
  render(
    <SettingsPopover trigger={<Button>Impostazioni Tacitus</Button>}>
      <label htmlFor="tema-select-interactive">Tema</label>
      <select
        id="tema-select-interactive"
        defaultValue="system"
        onChange={onThemeChange}>
        <option value="system">Sistema</option>
        <option value="dark">Scuro</option>
      </select>
    </SettingsPopover>,
  );
  const trigger = screen.getByRole('button', { name: 'Impostazioni Tacitus' });

  // When: apre il pannello e preme Escape mentre il focus è sul contenitore del popover
  fireEvent.click(trigger);
  const firstPanel = screen.getByRole('dialog', {
    name: 'Impostazioni Tacitus',
  });
  expect(document.activeElement).toBe(firstPanel);
  fireEvent.keyDown(firstPanel, { key: 'Escape' });

  // Then: il popover si chiude e il focus torna al pulsante trigger
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(trigger));

  // When: riapre il pannello, interagisce esplicitamente con la select Tema e poi chiude con Escape dalla select
  fireEvent.click(trigger);
  const panel = screen.getByRole('dialog', { name: 'Impostazioni Tacitus' });
  const select = screen.getByLabelText('Tema') as HTMLSelectElement;
  expect(document.activeElement).toBe(panel);
  expect(document.activeElement).not.toBe(select);

  select.focus();
  fireEvent.change(select, { target: { value: 'dark' } });

  // Then: la select risponde normalmente all'interazione esplicita
  expect(document.activeElement).toBe(select);
  expect(select.value).toBe('dark');
  expect(onThemeChange).toHaveBeenCalledTimes(1);

  // When: preme Escape mentre la select ha il focus
  fireEvent.keyDown(select, { key: 'Escape' });

  // Then: il popover si chiude in modo pulito e il focus torna al trigger
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

it('sposta il focus sull ultimo controllo tabbabile visibile con Shift+Tab dal contenitore senza chiudere il popover', () => {
  // Given: un SettingsPopover con controlli visibili seguiti da controlli disabilitati o nascosti
  render(
    <SettingsPopover trigger={<Button>Impostazioni Tacitus</Button>}>
      <label htmlFor="tema-select-wrap">Tema</label>
      <select id="tema-select-wrap" defaultValue="system">
        <option value="system">Sistema</option>
      </select>
      <Button>Azione intermedia</Button>
      <a href="https://example.com/changelog">Novità</a>
      <Button disabled>Azione disabilitata</Button>
      <Button hidden>Azione nascosta</Button>
    </SettingsPopover>,
  );

  // When: apre il pannello e preme Shift+Tab mentre il focus è sul contenitore .settings-panel
  fireEvent.click(screen.getByRole('button', { name: 'Impostazioni Tacitus' }));
  const panel = screen.getByRole('dialog', { name: 'Impostazioni Tacitus' });
  expect(document.activeElement).toBe(panel);
  fireEvent.keyDown(panel, { key: 'Tab', shiftKey: true });

  // Then: il pannello resta aperto e il focus passa all'ultimo controllo visibile e abilitato
  expect(
    screen.getByRole('dialog', { name: 'Impostazioni Tacitus' }),
  ).toBeDefined();
  expect(document.activeElement).toBe(
    screen.getByRole('link', { name: 'Novità' }),
  );
});

it('chiude il pannello al clic sul backdrop senza attivare o focalizzare elementi sottostanti', () => {
  // Given: un SettingsPopover accanto a un input e a un pulsante sottostanti
  const onUnderlyingFocus = vi.fn();
  const onUnderlyingClick = vi.fn();
  render(
    <div>
      <SettingsPopover trigger={<Button>Impostazioni Tacitus</Button>}>
        <label htmlFor="tema-select-backdrop">Tema</label>
        <select id="tema-select-backdrop" defaultValue="system">
          <option value="system">Sistema</option>
        </select>
      </SettingsPopover>
      <label htmlFor="underlying-nickname">Nickname</label>
      <input id="underlying-nickname" type="text" onFocus={onUnderlyingFocus} />
      <Button onClick={onUnderlyingClick}>Azione sottostante</Button>
    </div>,
  );

  // When: apre il popover e interagisce sul backdrop trasparente (.settings-popover-backdrop)
  fireEvent.click(screen.getByRole('button', { name: 'Impostazioni Tacitus' }));
  const panel = screen.getByRole('dialog', { name: 'Impostazioni Tacitus' });
  const backdrop = document.querySelector('.settings-popover-backdrop');
  expect(panel).toBeDefined();
  expect(backdrop).not.toBeNull();
  expect(backdrop?.getAttribute('aria-hidden')).toBe('true');

  const pointerDownNotCancelled = fireEvent.pointerDown(backdrop!);
  const mouseDownNotCancelled = fireEvent.mouseDown(backdrop!);

  // Then: pointerDown e mouseDown vengono intercettati mantenendo montato il backdrop fino al click
  expect(pointerDownNotCancelled).toBe(false);
  expect(mouseDownNotCancelled).toBe(false);
  expect(
    screen.getByRole('dialog', { name: 'Impostazioni Tacitus' }),
  ).toBeDefined();

  // When: arriva il click sintetico sul backdrop
  const clickNotCancelled = fireEvent.click(backdrop!);

  // Then: il popover e il backdrop si chiudono in modo pulito e nessun controllo sottostante viene attivato o focalizzato
  expect(clickNotCancelled).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.querySelector('.settings-popover-backdrop')).toBeNull();
  expect(onUnderlyingFocus).not.toHaveBeenCalled();
  expect(onUnderlyingClick).not.toHaveBeenCalled();
  expect(document.activeElement).not.toBe(screen.getByLabelText('Nickname'));
});

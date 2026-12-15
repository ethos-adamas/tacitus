import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { version } from '../../../../package.json';
import { changelogSegnatoComeLetto } from '../../../application/store/changelogSlice';
import { createTestStore } from '../../../application/store/store';
import ChangelogDialog from '../ChangelogDialog';

const stubMemoryLocalStorage = () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  });
  return storage;
};

describe('ChangelogDialog', () => {
  beforeEach(() => {
    stubMemoryLocalStorage();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('espande solo l’ultima versione all’apertura, comprime le precedenti e formatta il markdown quando vengono aperte', async () => {
    // Given
    const store = createTestStore();
    store.dispatch(changelogSegnatoComeLetto(version));

    // When
    render(
      <Provider store={store}>
        <ChangelogDialog open onClose={vi.fn()} hadUnreadOnOpen={false} />
      </Provider>,
    );

    // Then: nessuna descrizione ridondante; ultima versione espansa, versioni precedenti chiuse
    expect(
      screen.getByRole('heading', { name: 'Novità e versioni' }),
    ).toBeDefined();
    expect(
      screen.queryByText('Cosa è cambiato in Tacitus versione dopo versione.'),
    ).toBeNull();

    const latestHeading = await screen.findByRole('heading', {
      name: new RegExp(`^v${version.replaceAll('.', '\\.')}\\b`),
    });
    expect(latestHeading.tagName).toBe('H3');
    const latestToggle = latestHeading.querySelector(
      'button.changelog-release-toggle',
    ) as HTMLButtonElement | null;
    expect(latestToggle).not.toBeNull();
    expect(latestToggle?.querySelector('h3')).toBeNull();
    expect(latestToggle?.getAttribute('aria-expanded')).toBe('true');
    const latestPanelId = latestToggle?.getAttribute('aria-controls');
    expect(latestPanelId).toBeTruthy();
    expect(document.getElementById(latestPanelId!)).not.toBeNull();

    const v340Heading = screen.getByRole('heading', { name: /^v3\.4\.0\b/ });
    const v340Toggle = v340Heading.querySelector(
      'button.changelog-release-toggle',
    ) as HTMLButtonElement | null;
    expect(v340Toggle).not.toBeNull();
    expect(v340Toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(v340Toggle?.getAttribute('aria-controls')).toBeNull();
    expect(screen.getByRole('heading', { name: /^v3\.3\.0\b/ })).toBeDefined();
    expect(screen.getByRole('heading', { name: /^v0\.1\.0\b/ })).toBeDefined();
    expect(screen.getByText('19 agosto 2026')).toBeDefined();

    // When: chiude l’ultima versione ed espande v3.4.0, v3.0.0 e v2.4.0
    fireEvent.click(latestToggle!);
    expect(latestToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(latestToggle?.getAttribute('aria-controls')).toBeNull();
    expect(document.getElementById(latestPanelId!)).toBeNull();

    fireEvent.click(v340Toggle!);
    expect(v340Toggle?.getAttribute('aria-expanded')).toBe('true');
    const v340PanelId = v340Toggle?.getAttribute('aria-controls');
    expect(v340PanelId).toBeTruthy();
    expect(document.getElementById(v340PanelId!)).not.toBeNull();

    const v300Toggle = screen
      .getByRole('heading', { name: /^v3\.0\.0\b/ })
      .querySelector('button.changelog-release-toggle') as HTMLButtonElement;
    const v240Toggle = screen
      .getByRole('heading', { name: /^v2\.4\.0\b/ })
      .querySelector('button.changelog-release-toggle') as HTMLButtonElement;
    fireEvent.click(v300Toggle);
    fireEvent.click(v240Toggle);

    // Then: markdown formattato correttamente senza marcatori grezzi
    const list = document.querySelector('.changelog-list');
    expect(list).not.toBeNull();
    const listText = list?.textContent ?? '';
    expect(listText).not.toContain('**');
    expect(listText).not.toContain('`');
    expect(listText).not.toMatch(/\*[^*\n]+\*/);

    const strongElements = Array.from(list?.querySelectorAll('strong') ?? []);
    const emElements = Array.from(list?.querySelectorAll('em') ?? []);
    const codeElements = Array.from(list?.querySelectorAll('code') ?? []);
    expect(
      strongElements.some(el =>
        el.textContent?.includes('Vetro satinato sui temi Chiaro e Scuro'),
      ),
    ).toBe(true);
    expect(emElements.some(el => el.textContent === 'Chiaro')).toBe(true);
    expect(emElements.some(el => el.textContent === 'Scuro')).toBe(true);
    expect(codeElements.some(el => el.textContent === '@nickname')).toBe(true);
    expect(codeElements.some(el => el.textContent === 'Ctrl+K')).toBe(true);
  });

  it('mostra il badge Nuova e "novità lette ora" quando aperto con novità non lette, e "già letta" / "Letto" altrimenti', async () => {
    // Given: aperto da stato non letto con ultima versione letta precedente
    const unreadStore = createTestStore();
    unreadStore.dispatch(changelogSegnatoComeLetto(version));

    // When
    render(
      <Provider store={unreadStore}>
        <ChangelogDialog
          open
          onClose={vi.fn()}
          hadUnreadOnOpen={true}
          lastReadBeforeOpen="3.2.0"
        />
      </Provider>,
    );

    // Then
    const statusBox = document.querySelector('.changelog-dialog-status');
    expect(statusBox?.textContent).toContain(
      `Versione ${version} — novità lette ora`,
    );
    const statusBadge = statusBox?.querySelector('.changelog-status-badge');
    expect(statusBadge?.textContent).toBe('Nuova');
    expect(statusBadge?.getAttribute('data-status')).toBe('unread');

    const currentHeading = await screen.findByRole('heading', {
      name: new RegExp(`^v${version.replaceAll('.', '\\.')}\\b`),
    });
    const currentArticle = currentHeading.closest('article.changelog-release');
    expect(
      currentArticle?.querySelector('.changelog-release-new')?.textContent,
    ).toBe('Nuova');

    const oldHeading = screen.getByRole('heading', { name: /^v3\.2\.0\b/ });
    const oldArticle = oldHeading.closest('article.changelog-release');
    expect(oldArticle?.querySelector('.changelog-release-new')).toBeNull();

    // Given: riaperto quando la versione corrente è già stata letta
    cleanup();
    const readStore = createTestStore();
    readStore.dispatch(changelogSegnatoComeLetto(version));

    // When
    render(
      <Provider store={readStore}>
        <ChangelogDialog
          open
          onClose={vi.fn()}
          hadUnreadOnOpen={false}
          lastReadBeforeOpen={version}
        />
      </Provider>,
    );

    // Then
    const readStatusBox = document.querySelector('.changelog-dialog-status');
    expect(readStatusBox?.textContent).toContain(
      `Versione ${version} — già letta`,
    );
    const readBadge = readStatusBox?.querySelector(
      '.changelog-status-badge.read',
    );
    expect(readBadge?.textContent).toBe('Letto');
    expect(readBadge?.getAttribute('data-status')).toBe('read');
    expect(document.querySelector('.changelog-release-new')).toBeNull();
  });

  it('mostra lo stato "da leggere" e il badge "Non letto" se aperto con nonLetto attivo e hadUnreadOnOpen falso', () => {
    // Given
    const store = createTestStore();

    // When
    render(
      <Provider store={store}>
        <ChangelogDialog open onClose={vi.fn()} hadUnreadOnOpen={false} />
      </Provider>,
    );

    // Then
    const statusBox = document.querySelector('.changelog-dialog-status');
    expect(statusBox?.textContent).toContain(
      `Versione ${version} — da leggere`,
    );
    const badge = statusBox?.querySelector('.changelog-status-badge');
    expect(badge?.textContent).toBe('Non letto');
    expect(badge?.getAttribute('data-status')).toBe('unread');
  });

  it('renderizza nel footer soltanto il pulsante Chiudi senza link GitHub e invoca onClose al click', () => {
    // Given
    const store = createTestStore();
    store.dispatch(changelogSegnatoComeLetto(version));
    const onClose = vi.fn();

    // When
    render(
      <Provider store={store}>
        <ChangelogDialog open onClose={onClose} hadUnreadOnOpen={false} />
      </Provider>,
    );

    // Then
    const footer = document.querySelector('.changelog-footer');
    expect(footer).not.toBeNull();
    expect(
      screen.queryByRole('link', { name: 'Apri Tacitus su GitHub' }),
    ).toBeNull();
    expect(footer?.querySelector('a')).toBeNull();

    // When
    const closeButton = footer?.querySelector('button');
    expect(closeButton?.textContent).toBe('Chiudi');
    fireEvent.click(closeButton!);

    // Then
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('quando è chiuso (open=false) non monta il contenuto né il dialog nel DOM', () => {
    // Given
    const store = createTestStore();

    // When
    render(
      <Provider store={store}>
        <ChangelogDialog
          open={false}
          onClose={vi.fn()}
          hadUnreadOnOpen={false}
        />
      </Provider>,
    );

    // Then
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.changelog-list')).toBeNull();
  });
});

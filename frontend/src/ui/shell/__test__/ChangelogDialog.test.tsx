import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { version } from '../../../../package.json';
import { changelogSegnatoComeLetto } from '../../../application/store/changelogSlice';
import { createTestStore } from '../../../application/store/store';
import ChangelogDialog from '../ChangelogDialog';
import { GITHUB_REPO_URL } from '../GitHubLink';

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

  it('mostra le versioni reali dal CHANGELOG.md inclusa v3.4.0 formattando grassetto, corsivo e codice senza marcatori grezzi', async () => {
    // Given
    const store = createTestStore();
    store.dispatch(changelogSegnatoComeLetto(version));

    // When
    render(
      <Provider store={store}>
        <ChangelogDialog open onClose={vi.fn()} hadUnreadOnOpen={false} />
      </Provider>,
    );

    // Then
    expect(
      screen.getByRole('heading', { name: 'Novità e versioni' }),
    ).toBeDefined();
    expect(
      screen.getByText('Cosa è cambiato in Tacitus versione dopo versione.'),
    ).toBeDefined();
    expect(
      await screen.findByRole('heading', { name: 'v3.4.0' }),
    ).toBeDefined();
    expect(screen.getByRole('heading', { name: 'v3.3.0' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'v0.1.0' })).toBeDefined();
    expect(screen.getByText('19 agosto 2026')).toBeDefined();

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
      name: `v${version}`,
    });
    const currentArticle = currentHeading.closest('article.changelog-release');
    expect(
      currentArticle?.querySelector('.changelog-release-new')?.textContent,
    ).toBe('Nuova');

    const oldHeading = screen.getByRole('heading', { name: 'v3.2.0' });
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

  it('renderizza nel footer il link cliccabile a GitHub e invoca onClose dal pulsante Chiudi', () => {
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
    const githubLink = screen.getByRole('link', {
      name: 'Apri Tacitus su GitHub',
    }) as HTMLAnchorElement;
    expect(footer?.contains(githubLink)).toBe(true);
    expect(githubLink.getAttribute('href')).toBe(GITHUB_REPO_URL);
    expect(githubLink.getAttribute('href')).toBe(
      'https://github.com/ethos-adamas/tacitus',
    );
    expect(githubLink.getAttribute('target')).toBe('_blank');
    expect(githubLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(githubLink.textContent).toContain('GitHub');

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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyTheme,
  loadThemeChoice,
  resolveTheme,
  saveThemeChoice,
} from '../theme';

describe('tema', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    });
    document.documentElement.className = '';
    document.documentElement.style.colorScheme = '';
  });

  afterEach(() => vi.unstubAllGlobals());

  it('valida le scelte salvate e segue il sistema quando richiesto', () => {
    // Given
    localStorage.setItem('tacitus.v3.theme', 'retro');

    // When / Then
    expect(loadThemeChoice()).toBe('retro');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('retro', true)).toBe('retro');
  });

  it('valida la scelta salvata evangelion e la risolve indipendentemente dal sistema', () => {
    // Given
    localStorage.setItem('tacitus.v3.theme', 'evangelion');

    // When
    const loaded = loadThemeChoice();
    const resolvedWithLightSystem = resolveTheme('evangelion', false);
    const resolvedWithDarkSystem = resolveTheme('evangelion', true);

    // Then
    expect(loaded).toBe('evangelion');
    expect(resolvedWithLightSystem).toBe('evangelion');
    expect(resolvedWithDarkSystem).toBe('evangelion');
  });

  it('usa system per valori assenti o sconosciuti', () => {
    // Given / When / Then
    expect(loadThemeChoice()).toBe('system');
    localStorage.setItem('tacitus.v3.theme', 'unknown');
    expect(loadThemeChoice()).toBe('system');
  });

  it('rimuove la scelta persistita quando si torna al sistema', () => {
    // Given
    saveThemeChoice('dark');

    // When
    saveThemeChoice('system');

    // Then
    expect(localStorage.getItem('tacitus.v3.theme')).toBeNull();
  });

  it('non interrompe il caricamento se lo storage non è disponibile', () => {
    // Given
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage');
      },
    });

    // When / Then
    expect(loadThemeChoice()).toBe('system');
  });

  it('applica tema, color-scheme, background, preserva black-translucent e sostituisce theme-color anche al frame successivo', () => {
    // Given: meta iniziali come in index.html e scheduler rAF controllato
    const scheduledFrames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextFrameId++;
      scheduledFrames.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      scheduledFrames.delete(id);
    });
    document
      .querySelectorAll(
        'meta[name="theme-color"], meta[name="color-scheme"], meta[name="apple-mobile-web-app-status-bar-style"]',
      )
      .forEach(node => node.remove());
    const colorSchemeMeta = document.createElement('meta');
    colorSchemeMeta.name = 'color-scheme';
    colorSchemeMeta.content = 'light dark';
    document.head.appendChild(colorSchemeMeta);
    const lightMediaMeta = document.createElement('meta');
    lightMediaMeta.name = 'theme-color';
    lightMediaMeta.media = '(prefers-color-scheme: light)';
    lightMediaMeta.content = '#dfe5e2';
    document.head.appendChild(lightMediaMeta);
    const darkMediaMeta = document.createElement('meta');
    darkMediaMeta.name = 'theme-color';
    darkMediaMeta.media = '(prefers-color-scheme: dark)';
    darkMediaMeta.content = '#1a1e1d';
    document.head.appendChild(darkMediaMeta);
    const appleStatusBar = document.createElement('meta');
    appleStatusBar.name = 'apple-mobile-web-app-status-bar-style';
    appleStatusBar.content = 'black-translucent';
    document.head.appendChild(appleStatusBar);

    // When: si passa al tema rétro
    applyTheme('retro');

    // Then: sostituisce i meta esistenti con un singolo meta theme-color nuovo senza media query
    const retroMetas = document.querySelectorAll('meta[name="theme-color"]');
    expect(retroMetas).toHaveLength(1);
    const retroMeta = retroMetas[0];
    expect(retroMeta).not.toBe(lightMediaMeta);
    expect(retroMeta).not.toBe(darkMediaMeta);
    expect(retroMeta.getAttribute('media')).toBeNull();
    expect(retroMeta.getAttribute('content')).toBe('#0b130d');
    expect(document.documentElement.dataset.theme).toBe('retro');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(
      document
        .querySelector('meta[name="color-scheme"]')
        ?.getAttribute('content'),
    ).toBe('dark');
    expect(
      document
        .querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
        ?.getAttribute('content'),
    ).toBe('black-translucent');
    expect(document.documentElement.style.backgroundColor).toBe(
      'rgb(11, 19, 13)',
    );
    expect(document.body.style.backgroundColor).toBe('rgb(11, 19, 13)');

    // When: si passa al tema chiaro
    applyTheme('light');

    // Then: aggiorna subito theme-color, color-scheme, background e preserva black-translucent per la PWA iOS
    const lightMetas = document.querySelectorAll('meta[name="theme-color"]');
    expect(lightMetas).toHaveLength(1);
    const lightMetaBeforeRaf = lightMetas[0];
    expect(lightMetaBeforeRaf).not.toBe(retroMeta);
    expect(lightMetaBeforeRaf.getAttribute('content')).toBe('#dfe5e2');
    expect(
      document
        .querySelector('meta[name="color-scheme"]')
        ?.getAttribute('content'),
    ).toBe('light');
    expect(
      document
        .querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
        ?.getAttribute('content'),
    ).toBe('black-translucent');
    expect(document.documentElement.style.backgroundColor).toBe(
      'rgb(223, 229, 226)',
    );
    expect(document.body.style.backgroundColor).toBe('rgb(223, 229, 226)');
    expect(scheduledFrames.size).toBe(1);

    // When: scatta il frame successivo di repaint WebKit
    const [lightFrameId, lightFrameCb] = [...scheduledFrames.entries()][0];
    scheduledFrames.delete(lightFrameId);
    lightFrameCb(16);

    // Then: reinserisce un nuovo nodo meta theme-color dopo il paint del nuovo tema
    const lightMetasAfterRaf = document.querySelectorAll(
      'meta[name="theme-color"]',
    );
    expect(lightMetasAfterRaf).toHaveLength(1);
    expect(lightMetasAfterRaf[0]).not.toBe(lightMetaBeforeRaf);
    expect(lightMetasAfterRaf[0].getAttribute('content')).toBe('#dfe5e2');

    // When: si passa rapidamente a scuro e poi di nuovo a chiaro prima del frame
    applyTheme('dark');
    expect(scheduledFrames.size).toBe(1);
    const [darkFrameId] = [...scheduledFrames.keys()];
    applyTheme('light');

    // Then: il frame precedente viene annullato e resta solo quello del tema finale
    expect(scheduledFrames.has(darkFrameId)).toBe(false);
    expect(scheduledFrames.size).toBe(1);
    const [finalFrameId, finalFrameCb] = [...scheduledFrames.entries()][0];
    scheduledFrames.delete(finalFrameId);
    finalFrameCb(32);
    expect(
      document
        .querySelector('meta[name="theme-color"]')
        ?.getAttribute('content'),
    ).toBe('#dfe5e2');

    document
      .querySelectorAll(
        'meta[name="theme-color"], meta[name="color-scheme"], meta[name="apple-mobile-web-app-status-bar-style"]',
      )
      .forEach(node => node.remove());
  });

  it('applica il tema evangelion con classe dark, color-scheme dark, theme-color e background dedicati', () => {
    // Given
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    document
      .querySelectorAll('meta[name="theme-color"], meta[name="color-scheme"]')
      .forEach(node => node.remove());

    // When
    applyTheme('evangelion');

    // Then
    expect(document.documentElement.dataset.theme).toBe('evangelion');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(
      document
        .querySelector('meta[name="color-scheme"]')
        ?.getAttribute('content'),
    ).toBe('dark');
    expect(
      document
        .querySelector('meta[name="theme-color"]')
        ?.getAttribute('content'),
    ).toBe('#0b0607');
    expect(document.documentElement.style.backgroundColor).toBe(
      'rgb(11, 6, 7)',
    );
    expect(document.body.style.backgroundColor).toBe('rgb(11, 6, 7)');

    document
      .querySelectorAll('meta[name="theme-color"], meta[name="color-scheme"]')
      .forEach(node => node.remove());
  });
});

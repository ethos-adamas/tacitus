import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyTheme,
  loadThemeChoice,
  resolveTheme,
  saveThemeChoice,
} from '../theme';

const { ensureThemeFontsSpy } = vi.hoisted(() => ({
  ensureThemeFontsSpy: vi.fn(),
}));

vi.mock('../themeFonts', async () => {
  const actual =
    await vi.importActual<typeof import('../themeFonts')>('../themeFonts');
  return {
    ...actual,
    ensureThemeFonts: (
      theme: Parameters<typeof actual.ensureThemeFonts>[0],
    ) => {
      ensureThemeFontsSpy(theme);
      return actual.ensureThemeFonts(theme);
    },
  };
});

const readProjectFile = async (relativePath: string): Promise<string> => {
  const fsSpecifier = 'node:fs';
  const pathSpecifier = 'node:path';
  const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
    existsSync: (filePath: string) => boolean;
    readFileSync: (filePath: string, encoding: 'utf8') => string;
  };
  const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
    resolve: (...segments: string[]) => string;
  };
  const cwd = (
    globalThis as unknown as { process: { cwd: () => string } }
  ).process.cwd();
  const candidates = [
    path.resolve(cwd, relativePath),
    path.resolve(cwd, 'frontend', relativePath),
  ];
  const filePath = candidates.find(candidate => fs.existsSync(candidate));
  if (!filePath) {
    throw new Error(`Could not locate ${relativePath} from ${cwd}`);
  }
  return fs.readFileSync(filePath, 'utf8');
};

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

  afterEach(() => {
    vi.unstubAllGlobals();
    ensureThemeFontsSpy.mockClear();
  });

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
    expect(document.documentElement.dataset.surface).toBe('flat');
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
    expect(document.documentElement.dataset.surface).toBe('flat');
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

  it('carica i font lazy solo per retro ed evangelion senza importare font dei temi speciali o .woff obsoleti in main.tsx', async () => {
    // Given
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    ensureThemeFontsSpy.mockClear();

    // When: si applicano light e dark
    applyTheme('light');
    applyTheme('dark');

    // Then: ensureThemeFonts non avvia loader per retro/evangelion su light/dark
    expect(ensureThemeFontsSpy).not.toHaveBeenCalledWith('retro');
    expect(ensureThemeFontsSpy).not.toHaveBeenCalledWith('evangelion');

    // When: si applicano retro ed evangelion
    applyTheme('retro');
    applyTheme('evangelion');

    // Then: attiva il caricamento lazy dei font per retro ed evangelion
    expect(ensureThemeFontsSpy).toHaveBeenCalledWith('retro');
    expect(ensureThemeFontsSpy).toHaveBeenCalledWith('evangelion');

    // And: main.tsx importa solo i font base (nessun font retro/evangelion statico) e i CSS dei font usano solo .woff2
    const mainSource = await readProjectFile('src/main.tsx');
    expect(mainSource).not.toContain('@fontsource/vt323');
    expect(mainSource).not.toContain('@fontsource-variable/jetbrains-mono');
    expect(mainSource).not.toContain('@fontsource/barlow-condensed');
    expect(mainSource).not.toContain('@fontsource/share-tech-mono');
    expect(mainSource).not.toContain('evangelionKanjiFont.css');

    const baseFontsCss = await readProjectFile(
      'src/infrastructure/theme/baseFonts.css',
    );
    const retroFontsCss = await readProjectFile(
      'src/infrastructure/theme/retroFonts.css',
    );
    const evangelionFontsCss = await readProjectFile(
      'src/infrastructure/theme/evangelionFonts.css',
    );
    for (const css of [baseFontsCss, retroFontsCss, evangelionFontsCss]) {
      expect(css).toContain('.woff2');
      expect(css).not.toMatch(/\.woff(?:['")\s]|$)/);
    }
  });

  it('imposta data-surface glass per light/dark e flat per retro/evangelion', () => {
    // Given
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});

    // When / Then: light -> glass
    applyTheme('light');
    expect(document.documentElement.dataset.surface).toBe('glass');

    // When / Then: dark -> glass
    applyTheme('dark');
    expect(document.documentElement.dataset.surface).toBe('glass');

    // When / Then: retro -> flat
    applyTheme('retro');
    expect(document.documentElement.dataset.surface).toBe('flat');

    // When / Then: evangelion -> flat
    applyTheme('evangelion');
    expect(document.documentElement.dataset.surface).toBe('flat');
  });

  it('carica dinamicamente evangelion.css solo per il tema evangelion escludendolo dal manifest iniziale index.css', async () => {
    // Given: eventuali import dinamici dei test precedenti conclusi e modulo isolato con spy su evangelion.css
    await new Promise(resolve => setTimeout(resolve, 0));
    const evangelionCssLoaded = vi.fn();
    vi.resetModules();
    vi.doMock('../../../styles/themes/evangelion.css', () => {
      evangelionCssLoaded();
      return {};
    });
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});

    try {
      const { applyTheme: isolatedApplyTheme } = await import('../theme');

      // When: si applicano light, dark e retro
      isolatedApplyTheme('light');
      isolatedApplyTheme('dark');
      isolatedApplyTheme('retro');
      await Promise.resolve();

      // Then: evangelion.css non viene caricato per i temi non-evangelion
      expect(evangelionCssLoaded).not.toHaveBeenCalled();

      // When: si applica evangelion
      isolatedApplyTheme('evangelion');
      await vi.waitFor(() => {
        expect(evangelionCssLoaded).toHaveBeenCalledTimes(1);
      });

      // Then: index.css non importa staticamente evangelion.css
      const indexCss = await readProjectFile('src/index.css');
      expect(indexCss).not.toContain('evangelion.css');
    } finally {
      vi.doUnmock('../../../styles/themes/evangelion.css');
      vi.resetModules();
    }
  });
});

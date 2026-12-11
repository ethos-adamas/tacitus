import type { SceltaTema, Tema } from '../../domain/preferenze';
import { ensureThemeFonts } from './themeFonts';

const THEME_KEY = 'tacitus.v3.theme';

export const loadThemeChoice = (): SceltaTema => {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'light' ||
      saved === 'dark' ||
      saved === 'retro' ||
      saved === 'evangelion'
      ? saved
      : 'system';
  } catch {
    return 'system';
  }
};

export const saveThemeChoice = (choice: SceltaTema): void => {
  try {
    if (choice === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    throw new Error('La scelta del tema vale solo per questa sessione.');
  }
};

export const resolveTheme = (choice: SceltaTema, systemDark: boolean): Tema =>
  choice === 'system' ? (systemDark ? 'dark' : 'light') : choice;

const THEME_COLOR_BY_THEME: Record<Tema, string> = {
  light: '#dfe5e2',
  dark: '#1a1e1d',
  retro: '#0b130d',
  evangelion: '#0b0607',
};

let lastAppliedTheme: Tema | undefined;
let pendingThemeColorRepaintFrame: number | undefined;
let evangelionStylesPromise: Promise<void> | undefined;

const ensureEvangelionStyles = (): void => {
  evangelionStylesPromise ??= import('../../styles/themes/evangelion.css')
    .then(() => undefined)
    .catch(() => {
      evangelionStylesPromise = undefined;
    });
  void evangelionStylesPromise;
};

const replaceHeadMeta = (name: string, content: string): void => {
  // WebKit (iOS Safari & installed iOS PWAs) frequently ignores in-place attribute mutations
  // on <meta name="theme-color">; replacing the element forces an immediate chrome repaint.
  document
    .querySelectorAll(`meta[name="${name}"]`)
    .forEach(node => node.remove());
  const nextMeta = document.createElement('meta');
  nextMeta.name = name;
  nextMeta.content = content;
  document.head.appendChild(nextMeta);
};

export const applyTheme = (theme: Tema): void => {
  if (theme === 'retro' || theme === 'evangelion') {
    ensureThemeFonts(theme);
  }
  if (theme === 'evangelion') {
    ensureEvangelionStyles();
  }
  const root = document.documentElement;
  const color = THEME_COLOR_BY_THEME[theme];
  const colorScheme = theme === 'light' ? 'light' : 'dark';
  const surface = theme === 'light' || theme === 'dark' ? 'glass' : 'flat';
  const themeChanged =
    lastAppliedTheme !== undefined && lastAppliedTheme !== theme;
  lastAppliedTheme = theme;

  root.dataset.theme = theme;
  root.dataset.surface = surface;
  root.classList.toggle('dark', theme !== 'light');
  root.style.colorScheme = colorScheme;
  root.style.backgroundColor = color;
  if (document.body) {
    document.body.style.backgroundColor = color;
  }
  replaceHeadMeta('color-scheme', colorScheme);
  replaceHeadMeta('theme-color', color);

  if (
    pendingThemeColorRepaintFrame !== undefined &&
    typeof cancelAnimationFrame === 'function'
  ) {
    cancelAnimationFrame(pendingThemeColorRepaintFrame);
    pendingThemeColorRepaintFrame = undefined;
  }
  if (themeChanged && typeof requestAnimationFrame === 'function') {
    // Re-insert <meta name="theme-color"> after the new CSS theme paints so iOS Safari/WebKit
    // re-samples the browser chrome even if synchronous mutations were coalesced.
    pendingThemeColorRepaintFrame = requestAnimationFrame(() => {
      pendingThemeColorRepaintFrame = undefined;
      if (lastAppliedTheme === theme) {
        replaceHeadMeta('theme-color', color);
      }
    });
  }
};

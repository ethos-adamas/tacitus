import type { SceltaTema, Tema } from '../../domain/preferenze';

const THEME_KEY = 'tacitus.v3.theme';

export const loadThemeChoice = (): SceltaTema => {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'light' || saved === 'dark' || saved === 'retro'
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
};

export const applyTheme = (theme: Tema): void => {
  const root = document.documentElement;
  const color = THEME_COLOR_BY_THEME[theme];
  root.dataset.theme = theme;
  root.classList.toggle('dark', theme !== 'light');
  root.style.colorScheme = theme === 'light' ? 'light' : 'dark';
  root.style.backgroundColor = color;
  if (document.body) {
    document.body.style.backgroundColor = color;
  }
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  if (themeColorMeta) {
    themeColorMeta.setAttribute('content', color);
  }
  const appleStatusBarMeta = document.querySelector(
    'meta[name="apple-mobile-web-app-status-bar-style"]',
  );
  if (appleStatusBarMeta) {
    appleStatusBarMeta.setAttribute(
      'content',
      theme === 'light' ? 'default' : 'black-translucent',
    );
  }
};

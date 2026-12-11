import type { Tema } from '../../domain/preferenze';

let retroFontsPromise: Promise<void> | undefined;
let evangelionFontsPromise: Promise<void> | undefined;

export const loadThemeFonts = (theme: Tema): Promise<void> => {
  if (theme === 'retro') {
    retroFontsPromise ??= import('./retroFonts.css')
      .then(() => undefined)
      .catch(() => {
        retroFontsPromise = undefined;
      });
    return retroFontsPromise;
  }
  if (theme === 'evangelion') {
    evangelionFontsPromise ??= Promise.all([
      import('./evangelionFonts.css'),
      import('./evangelionKanjiFont.css'),
    ])
      .then(() => undefined)
      .catch(() => {
        evangelionFontsPromise = undefined;
      });
    return evangelionFontsPromise;
  }
  return Promise.resolve();
};

export const ensureThemeFonts = (theme: Tema): void => {
  if (theme === 'retro' || theme === 'evangelion') {
    void loadThemeFonts(theme);
  }
};

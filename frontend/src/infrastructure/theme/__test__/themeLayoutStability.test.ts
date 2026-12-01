import { describe, expect, it } from 'vitest';

const loadIndexCss = async (): Promise<string> => {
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
    path.resolve(cwd, 'src/index.css'),
    path.resolve(cwd, 'frontend/src/index.css'),
  ];
  const filePath = candidates.find(candidate => fs.existsSync(candidate));
  if (!filePath) {
    throw new Error(`Could not locate index.css from ${cwd}`);
  }
  return fs.readFileSync(filePath, 'utf8');
};

const extractRuleBody = (css: string, selectorPattern: RegExp): string => {
  const match = css.match(selectorPattern);
  expect(match, `Expected CSS rule matching ${selectorPattern}`).not.toBeNull();
  return match?.[1] ?? '';
};

describe('Theme and media layout stability invariants (index.css)', () => {
  it('mantiene invariate le metriche strutturali tra tema scuro e tema rétro per evitare movimenti dell interfaccia', async () => {
    // Given: le definizioni dei temi e del layout principale in index.css
    const css = await loadIndexCss();
    const retroBlock = extractRuleBody(
      css,
      /:root\[data-theme='retro'\]\s*\{([^}]+)\}/,
    );
    const appShellBlock = extractRuleBody(css, /\.app-shell\s*\{([^}]+)\}/);
    const conversationTitleBlock = extractRuleBody(
      css,
      /\.conversation-title\s*\{([^}]+)\}/,
    );
    const localIdentityBlock = extractRuleBody(
      css,
      /\n\.local-identity\s*\{([^}]+)\}/,
    );
    const panelTitleBlock = extractRuleBody(css, /\.panel-title\s*\{([^}]+)\}/);
    const selectRule = extractRuleBody(css, /\n\s*select\s*\{([^}]+)\}/);

    // Then: rétro calibra --ui <= 1.2 e --reading-size per pareggiare la larghezza di Archivo
    const uiScaleMatch = retroBlock.match(/--ui:\s*([0-9.]+)\s*;/);
    expect(uiScaleMatch).not.toBeNull();
    expect(Number(uiScaleMatch?.[1])).toBeLessThanOrEqual(1.2);
    expect(retroBlock).toMatch(/--reading-size:\s*14px\s*;/);
    expect(retroBlock).toMatch(/--reading-size-mobile:\s*13\.5px\s*;/);

    // Then: le righe strutturali della shell hanno altezze fisse in px (mai auto/non vincolate)
    expect(appShellBlock).toMatch(
      /grid-template-rows:\s*60px\s+minmax\(0,\s*1fr\)\s+60px\s*;/,
    );
    expect(conversationTitleBlock).toMatch(/height:\s*64px\s*;/);
    expect(localIdentityBlock).toMatch(/height:\s*60px\s*;/);
    expect(panelTitleBlock).toMatch(/height:\s*48px\s*;/);

    // Then: <select> mantiene dimensione fissa di 16px e non si espande con var(--ui)
    expect(selectRule).toMatch(/font-size:\s*16px\s*;/);
    expect(selectRule).not.toContain('var(--ui)');
  });

  it('isola lo scroll della galleria Media dalla CSS Grid per impedire la compressione e sovrapposizione delle foto', async () => {
    // Given: le regole CSS della sezione Media
    const css = await loadIndexCss();
    const scrollBlock = extractRuleBody(
      css,
      /\.chat-media-scroll\s*\{([^}]+)\}/,
    );
    const gridBlock = extractRuleBody(css, /\.chat-media-grid\s*\{([^}]+)\}/);
    const tileBlock = extractRuleBody(css, /\.chat-media-tile\s*\{([^}]+)\}/);
    const thumbBlock = extractRuleBody(css, /\.chat-media-thumb\s*\{([^}]+)\}/);

    // Then: il wrapper .chat-media-scroll possiede max-height e overflow-y
    expect(scrollBlock).toMatch(/max-height:/);
    expect(scrollBlock).toMatch(/overflow-y:\s*auto\s*;/);

    // Then: la griglia .chat-media-grid NON ha max-height né overflow-y diretti
    expect(gridBlock).not.toMatch(/max-height:/);
    expect(gridBlock).not.toMatch(/overflow-y:/);
    expect(gridBlock).toMatch(/align-content:\s*start\s*;/);
    expect(gridBlock).toMatch(/grid-auto-rows:\s*max-content\s*;/);

    // Then: ogni singola foto occupa una cella 1:1 con miniatura ancorata a inset: 0
    expect(tileBlock).toMatch(/aspect-ratio:\s*1\s*\/\s*1\s*;/);
    expect(thumbBlock).toMatch(/position:\s*absolute\s*;/);
    expect(thumbBlock).toMatch(/inset:\s*0\s*;/);
  });

  it('evita sovrapposizioni nella sidebar ridotta (.sidebar-collapsed) per i pulsanti verticali e il footer identità', async () => {
    // Given: le regole CSS per .sidebar-collapsed
    const css = await loadIndexCss();
    const collapsedShell = extractRuleBody(
      css,
      /\.sidebar-collapsed\s*\{([^}]+)\}/,
    );
    const collapsedPanelTitle = extractRuleBody(
      css,
      /\.sidebar-collapsed\s+\.panel-title\s*\{([^}]+)\}/,
    );
    const collapsedLocalIdentity = extractRuleBody(
      css,
      /\.sidebar-collapsed\s+\.local-identity\s*\{([^}]+)\}/,
    );

    // Then: in modalità collassata .panel-title e il footer crescono verticalmente senza sovrapporsi ai contatti o uscire dal bordo
    expect(collapsedShell).toMatch(
      /grid-template-rows:\s*60px\s+minmax\(0,\s*1fr\)\s+auto\s*;/,
    );
    expect(collapsedPanelTitle).toMatch(/height:\s*auto\s*;/);
    expect(collapsedLocalIdentity).toMatch(/overflow:\s*hidden\s*;/);
  });

  it('rende scrollabili su mobile sia il pannello Impostazioni (.settings-panel) sia le modali (.app-modal-dialog)', async () => {
    // Given: le regole CSS di pannello impostazioni e modali in index.css
    const css = await loadIndexCss();
    const settingsPanelBlock = extractRuleBody(
      css,
      /\.settings-panel\s*\{([^}]+)\}/,
    );
    const modalDialogBlock = extractRuleBody(
      css,
      /\n\.app-modal-dialog\s*\{([^}]+)\}/,
    );

    // Then: .settings-panel limita l'altezza al viewport/popover disponibile e abilita lo scroll touch verticale
    expect(settingsPanelBlock).toMatch(/max-height:/);
    expect(settingsPanelBlock).toContain(
      '--radix-popover-content-available-height',
    );
    expect(settingsPanelBlock).toContain('--viewport-height');
    expect(settingsPanelBlock).toMatch(/overflow-y:\s*auto\s*;/);
    expect(settingsPanelBlock).toMatch(/overscroll-behavior:\s*contain\s*;/);
    expect(settingsPanelBlock).toMatch(
      /-webkit-overflow-scrolling:\s*touch\s*;/,
    );
    expect(settingsPanelBlock).toMatch(/touch-action:\s*pan-y\s*;/);

    // Then: .app-modal-dialog mantiene lo scroll touch verticale isolato e senza clipping
    expect(modalDialogBlock).toMatch(/overflow-y:\s*auto\s*;/);
    expect(modalDialogBlock).toMatch(/overscroll-behavior:\s*contain\s*;/);
    expect(modalDialogBlock).toMatch(/-webkit-overflow-scrolling:\s*touch\s*;/);
    expect(modalDialogBlock).toMatch(/touch-action:\s*pan-y\s*;/);
    expect(modalDialogBlock).toMatch(/align-content:\s*start\s*;/);
  });
});

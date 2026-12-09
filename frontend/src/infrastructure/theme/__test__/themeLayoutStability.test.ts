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
    expect(panelTitleBlock).toMatch(/min-height:\s*48px\s*;/);
    expect(panelTitleBlock).toMatch(/padding:\s*4px\s+4px\s+4px\s+12px\s*;/);

    const panelTitleIconButtonBlock = extractRuleBody(
      css,
      /\.panel-title\s*>\s*\.icon-button\s*\{([^}]+)\}/,
    );
    expect(panelTitleIconButtonBlock).toMatch(/width:\s*36px\s*;/);
    expect(panelTitleIconButtonBlock).toMatch(/min-width:\s*36px\s*;/);
    expect(panelTitleIconButtonBlock).toMatch(/height:\s*36px\s*;/);
    expect(panelTitleIconButtonBlock).toMatch(/min-height:\s*36px\s*;/);

    // Then: <select> mantiene dimensione fissa di 16px e non si espande con var(--ui)
    expect(selectRule).toMatch(/font-size:\s*16px\s*;/);
    expect(selectRule).not.toContain('var(--ui)');
  });

  it('impone line-height espliciti in px su tutte le regole scalate con --ui e nessun font: inherit sui controlli UI', async () => {
    // Given: tutte le regole CSS che contengono var(--ui) in index.css
    const css = await loadIndexCss();
    const ruleBlocks = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].map(
      match => ({
        selector: match[1].trim(),
        body: match[2].trim(),
      }),
    );
    const uiScaledRules = ruleBlocks.filter(
      rule =>
        rule.body.includes('var(--ui)') && !rule.selector.startsWith(':root'),
    );

    // Then: nessuna regola --ui usa font: inherit o line-height frazionaria/senza px (es. /1.2)
    expect(uiScaledRules.length).toBeGreaterThan(0);
    for (const rule of uiScaledRules) {
      expect(
        rule.body,
        `${rule.selector} non deve usare font: inherit`,
      ).not.toMatch(/\bfont:\s*inherit\b/);
      expect(
        rule.body,
        `${rule.selector} non deve usare line-height unitless decimale`,
      ).not.toMatch(/(?:\/|\bline-height:\s*)\d+\.\d+\b/);
      const hasFixedHeight = /(?:^|;)\s*height:\s*\d+px\s*;/.test(rule.body);
      if (!hasFixedHeight) {
        expect(
          rule.body,
          `${rule.selector} usa font shorthand senza line-height in px`,
        ).not.toMatch(/\bfont:[^;]*var\(--ui\)[^;]*\/\s*(?!\d+px\b)[^\s;]+/);
        if (/\bline-height:/.test(rule.body)) {
          expect(
            rule.body,
            `${rule.selector} deve dichiarare line-height in px`,
          ).toMatch(/\bline-height:\s*\d+px\s*;/);
        }
      }
    }

    // Then: i controlli scalati verificati esplicitamente usano px e scaling --ui
    expect(
      extractRuleBody(css, /\.reaction-details-toggle\s*\{([^}]+)\}/),
    ).toContain('calc(13px * var(--ui))/18px');
    expect(
      extractRuleBody(css, /\.message-context-action\s*\{([^}]+)\}/),
    ).toContain('calc(15px * var(--ui))/20px');
    expect(
      extractRuleBody(css, /\.mention-suggestion-item\s*\{([^}]+)\}/),
    ).toContain('font: 400 calc(14px * var(--ui))/20px var(--font-ui);');
    expect(extractRuleBody(css, /\.drop-zone-option\s*\{([^}]+)\}/)).toContain(
      'calc(13px * var(--ui))/16px',
    );
    expect(
      extractRuleBody(css, /\.shared-contact-header\s+\.avatar\s*\{([^}]+)\}/),
    ).toContain('font-size: calc(15px * var(--ui));');
    expect(
      extractRuleBody(css, /\.shared-contact-meta\s+strong\s*\{([^}]+)\}/),
    ).toMatch(
      /font-size:\s*calc\(14px \* var\(--ui\)\);\s*line-height:\s*18px;/,
    );
  });

  it('mantiene contrasto pieno su .unread.muted, metriche sicure su .local-identity-trigger e rimuove selettori morti', async () => {
    // Given: le regole CSS di footer, badge muto e intestazione conversazione
    const css = await loadIndexCss();
    const localIdentityTriggerBlock = extractRuleBody(
      css,
      /\n\.local-identity-trigger\s*\{([^}]+)\}/,
    );
    const mutedUnreadBlock = extractRuleBody(
      css,
      /\.unread\.muted\s*\{([^}]+)\}/,
    );

    // Then: .local-identity-trigger entra nei 47px del footer con anello focus non tagliato
    expect(localIdentityTriggerBlock).toMatch(/height:\s*44px\s*;/);
    expect(localIdentityTriggerBlock).toMatch(/min-height:\s*44px\s*;/);
    expect(localIdentityTriggerBlock).toMatch(/padding:\s*2px\s+8px\s*;/);
    expect(localIdentityTriggerBlock).toMatch(/outline-offset:\s*1px\s*;/);

    // Then: in sidebar collassata mostra il pallino di stato solo per offline/connecting
    expect(css).toMatch(
      /\.sidebar-collapsed\s+\.local-identity\[data-connection='offline'\]\s+\.local-identity-trigger::after/,
    );
    expect(css).toMatch(
      /\.sidebar-collapsed\s+\.local-identity\[data-connection='connecting'\]\s+\.local-identity-trigger::after/,
    );

    // Then: .unread.muted usa bordo e contrasto pieno senza opacity
    expect(mutedUnreadBlock).not.toContain('opacity');
    expect(mutedUnreadBlock).toMatch(/border:\s*1px solid var\(--line\)\s*;/);
    expect(mutedUnreadBlock).toMatch(/background:\s*var\(--surface\)\s*;/);
    expect(mutedUnreadBlock).toMatch(/color:\s*var\(--muted\)\s*;/);

    // Then: i selettori morti di conversation-title sono rimossi
    expect(css).not.toContain('.conversation-title-heading');
    expect(css).not.toContain('.conversation-title-trigger');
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

  it('evita altezze fisse su .contact per impedire sovrapposizioni in IntentRow, BlockedRow e sidebar stretta/collassata', async () => {
    // Given: le regole CSS della sidebar in index.css
    const css = await loadIndexCss();
    const contactBlock = extractRuleBody(css, /\n\.contact\s*\{([^}]+)\}/);
    const codeTruncationBlock = extractRuleBody(
      css,
      /\.contact-intent\s+code,\s*\.blocked-contact\s+code,\s*\.contact-request-code\s*\{([^}]+)\}/,
    );
    const groupRowNameBlock = extractRuleBody(
      css,
      /\.group-row-name\s*\{([^}]+)\}/,
    );
    const groupRowTitleBlock = extractRuleBody(
      css,
      /\.group-row-title\s*\{([^}]+)\}/,
    );
    const connectionBlocks = [
      ...css.matchAll(/\.connection\s*\{([^}]+)\}/g),
    ].map(match => match[1]);

    // Then: .contact usa min-height e height: auto (nessun height: 60px / 64px forzato su .contact:not(...))
    expect(contactBlock).toMatch(/min-height:\s*60px\s*;/);
    expect(contactBlock).toMatch(/height:\s*auto\s*;/);
    expect(css).not.toMatch(
      /\.contact:not\(\.group-invite\):not\(\.contact-request\)/,
    );

    // Then: i codici Tacitus ID in sidebar troncano su una singola riga
    expect(codeTruncationBlock).toMatch(/font-size:\s*11px\s*;/);
    expect(codeTruncationBlock).toMatch(/line-height:\s*15px\s*;/);
    expect(codeTruncationBlock).toMatch(/overflow:\s*hidden\s*;/);
    expect(codeTruncationBlock).toMatch(/text-overflow:\s*ellipsis\s*;/);
    expect(codeTruncationBlock).toMatch(/white-space:\s*nowrap\s*;/);

    // Then: i nomi gruppo si troncano dentro .group-row-title senza tagliare l'icona muto
    expect(groupRowNameBlock).toMatch(/display:\s*flex\s*;/);
    expect(groupRowNameBlock).toMatch(/min-width:\s*0\s*;/);
    expect(groupRowTitleBlock).toMatch(/min-width:\s*0\s*;/);
    expect(groupRowTitleBlock).toMatch(/overflow:\s*hidden\s*;/);
    expect(groupRowTitleBlock).toMatch(/text-overflow:\s*ellipsis\s*;/);
    expect(groupRowTitleBlock).toMatch(/white-space:\s*nowrap\s*;/);

    // Then: .connection usa --font-reading senza monospace telemetry e tronca su una riga
    const lastConnectionBlock = connectionBlocks.at(-1) ?? '';
    expect(lastConnectionBlock).toContain('var(--font-reading)');
    expect(lastConnectionBlock).not.toContain('var(--font-mono)');
    expect(lastConnectionBlock).toMatch(/overflow:\s*hidden\s*;/);
    expect(lastConnectionBlock).toMatch(/text-overflow:\s*ellipsis\s*;/);
    expect(lastConnectionBlock).toMatch(/white-space:\s*nowrap\s*;/);
  });

  it('non contiene custom property CSS non definite in index.css e mantiene titoli di sezione calmi senza slittamento tra i temi', async () => {
    // Given: tutte le custom property definite e usate in index.css
    const css = await loadIndexCss();
    const definedVars = new Set(
      [...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map(match => match[1]),
    );
    const usedVars = new Set(
      [...css.matchAll(/var\((--[a-z0-9-]+)/gi)].map(match => match[1]),
    );
    const runtimeDynamicVars = new Set([
      '--viewport-top',
      '--viewport-height',
      '--radix-popover-content-available-height',
      '--swipe-offset-x',
    ]);
    const undefinedVars = [...usedVars].filter(
      name => !definedVars.has(name) && !runtimeDynamicVars.has(name),
    );

    // Then: nessuna variabile rotta o inesistente
    expect(undefinedVars).toEqual([]);
    for (const legacyVar of [
      '--accent',
      '--bg',
      '--ink',
      '--panel',
      '--border',
      '--shadow',
    ]) {
      expect(css).not.toContain(`var(${legacyVar})`);
    }

    // Then: i titoli interni usano stile sentence-case con line-height fisso in px (zero shift su rétro)
    const headingPatterns = [
      /\.panel-title\s+h1\s*\{([^}]+)\}/,
      /\.blocked-identities\s+h2\s*\{([^}]+)\}/,
      /\.reaction-details-heading\s*\{([^}]+)\}/,
      /\.contact-management\s+h3\s*\{([^}]+)\}/,
      /\.group-section-first\s+h3,\s*\.group-section\s+h3\s*\{([^}]+)\}/,
      /\.global-search-heading\s*\{([^}]+)\}/,
      /\.chat-media-heading\s*\{([^}]+)\}/,
    ];
    for (const pattern of headingPatterns) {
      const body = extractRuleBody(css, pattern);
      expect(body).not.toContain('text-transform: uppercase');
      expect(body).not.toContain('letter-spacing:');
      expect(body).toMatch(/18px/);
    }

    // Then: il brand mantiene il tracking esplicito e .conversation-subtitle non ha pallini telemetry ::before
    expect(extractRuleBody(css, /\.brand\s+strong\s*\{([^}]+)\}/)).toContain(
      'var(--brand-tracking)',
    );
    expect(css).toMatch(/\.conversation-subtitle\s*\{/);
    expect(css).not.toMatch(/\.conversation-subtitle::before/);
  });
});

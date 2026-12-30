import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import MessageBubbleRow from '../../../ui/conversation/MessageBubbleRow';
import type { MessageBubbleHandlers } from '../../../ui/conversation/useConversationTimeline';
import { applyTheme } from '../theme';

afterEach(() => {
  cleanup();
});

const CORE_STYLESHEETS = [
  'src/styles/tokens.css',
  'src/styles/base.css',
  'src/styles/shell.css',
  'src/styles/conversation.css',
  'src/styles/sticker-picker.css',
  'src/styles/polls.css',
  'src/styles/overlays.css',
  'src/styles/voice.css',
  'src/styles/calls.css',
  'src/styles/glass.css',
  'src/styles/timeline.css',
  'src/styles/video.css',
  'src/styles/chat-list.css',
  'src/styles/profile-photo.css',
  'src/styles/ultra-privacy.css',
] as const;

const EVANGELION_STYLESHEET = 'src/styles/themes/evangelion.css';

const readStylesheetFile = async (relativePath: string): Promise<string> => {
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

const loadIndexCss = async (): Promise<string> => {
  const manifest = await readStylesheetFile('src/index.css');
  const importedFiles = [
    ...manifest.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g),
  ].map(match => `src/${match[1].replace(/^\.\//, '')}`);
  const paths = [...importedFiles, EVANGELION_STYLESHEET];
  const contents = await Promise.all(paths.map(readStylesheetFile));
  return `\n${contents.join('\n\n')}`;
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
      /\n\n\.local-identity\s*\{([^}]+)\}/,
    );
    const panelTitleBlock = extractRuleBody(css, /\.panel-title\s*\{([^}]+)\}/);
    const selectRule = extractRuleBody(css, /\n\nselect\s*\{([^}]+)\}/);

    // Then: rétro calibra --ui <= 1.2 e --reading-size per pareggiare la larghezza di Archivo
    const uiScaleMatch = retroBlock.match(/--ui:\s*([0-9.]+)\s*;/);
    expect(uiScaleMatch).not.toBeNull();
    expect(Number(uiScaleMatch?.[1])).toBeLessThanOrEqual(1.2);
    expect(retroBlock).toMatch(/--reading-size:\s*14px\s*;/);
    expect(retroBlock).toMatch(/--reading-size-mobile:\s*13\.5px\s*;/);

    // Then: le righe strutturali della shell hanno altezze fisse in px (mai auto/non vincolate)
    expect(appShellBlock).toMatch(
      /grid-template-rows:\s*60px\s+minmax\(0,\s*1fr\)\s+60px\s+16px\s*;/,
    );
    expect(conversationTitleBlock).toMatch(/height:\s*64px\s*;/);
    expect(localIdentityBlock).toMatch(/height:\s*76px\s*;/);
    expect(localIdentityBlock).toMatch(/grid-row:\s*3\s*\/\s*-1\s*;/);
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

  it('calibra il tema Evangelion con geometria 0px e metriche fisse senza slittamento del layout tra i temi', async () => {
    // Given: le definizioni del tema Evangelion e i relativi override strutturali in index.css
    const css = await loadIndexCss();

    // When: si estraggono i token e gli override principali di :root[data-theme='evangelion']
    const evaBlock = extractRuleBody(
      css,
      /:root\[data-theme='evangelion'\]\s*\{([^}]+)\}/,
    );
    const evaConversationTitle = extractRuleBody(
      css,
      /:root\[data-theme='evangelion'\]\s+\.conversation-title\s*\{([^}]+)\}/,
    );
    const evaContact = extractRuleBody(
      css,
      /:root\[data-theme='evangelion'\]\s+\.contact\s*\{([^}]+)\}/,
    );
    const evaPanelTitleHeading = extractRuleBody(
      css,
      /:root\[data-theme='evangelion'\]\s+\.panel-title\s+h1\s*\{([^}]+)\}/,
    );
    const evaQrCard = extractRuleBody(
      css,
      /:root\[data-theme='evangelion'\]\s+\.share-qr-card\s*\{([^}]+)\}/,
    );

    // Then: --ui <= 1.2, dimensioni lettura calibrate e geometria rettilinea a 0px
    const uiScaleMatch = evaBlock.match(/--ui:\s*([0-9.]+)\s*;/);
    expect(uiScaleMatch).not.toBeNull();
    expect(Number(uiScaleMatch?.[1])).toBeLessThanOrEqual(1.2);
    expect(evaBlock).toMatch(/--reading-size:\s*14\.5px\s*;/);
    expect(evaBlock).toMatch(/--reading-size-mobile:\s*14px\s*;/);
    expect(evaBlock).toMatch(/--radius-panel:\s*0px\s*;/);
    expect(evaBlock).toMatch(/--radius-bubble:\s*0px\s*;/);
    expect(evaBlock).toMatch(/--radius-control:\s*0px\s*;/);
    expect(evaBlock).toMatch(/--font-eva-jp:/);
    expect(evaBlock).toMatch(/--eva-alert:/);
    expect(evaBlock).toMatch(/--surface-2:/);
    expect(evaBlock).toMatch(/--line-strong:/);
    for (let fieldIndex = 0; fieldIndex < 6; fieldIndex += 1) {
      expect(evaBlock).toMatch(new RegExp(`--field-${fieldIndex}:`));
      expect(evaBlock).toMatch(new RegExp(`--field-ink-${fieldIndex}:`));
    }

    // Then: gli override strutturali non alterano le altezze fisse della shell né il QR scansionabile
    expect(evaConversationTitle).not.toMatch(/(?:^|;)\s*(?:min-)?height:/);
    expect(evaConversationTitle).not.toMatch(/(?:^|;)\s*padding/);
    expect(evaContact).not.toMatch(/(?:^|;)\s*border:/);
    expect(evaPanelTitleHeading).toMatch(/line-height:\s*18px\s*;/);
    expect(evaQrCard).toMatch(/background:\s*#ffffff\s*;/i);
  });

  it('definisce transizioni fluide di ingresso e uscita per .toast e .toast.toast-exiting con fallback prefers-reduced-motion', async () => {
    // Given: le regole CSS dei toast e della media query prefers-reduced-motion in index.css
    const css = await loadIndexCss();

    // When: si estraggono le regole di .toast, .toast.toast-exiting e prefers-reduced-motion: reduce
    const toastBlock = extractRuleBody(css, /\n\.toast\s*\{([^}]+)\}/);
    const toastExitingBlock = extractRuleBody(
      css,
      /\.toast\.toast-exiting\s*\{([^}]+)\}/,
    );
    const reducedMotionMatch = css.match(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/,
    );
    expect(reducedMotionMatch).not.toBeNull();
    const reducedMotionBlock = reducedMotionMatch?.[1] ?? '';

    // Then: .toast resta centrato su desktop e iOS Safari con left/right 0 + margin: 0 auto (mai left: 50% / translate: -50%) e anima ingresso e uscita
    expect(css).toMatch(/@keyframes\s+toast-enter\s*\{/);
    expect(toastBlock).toMatch(/left:\s*0\s*;/);
    expect(toastBlock).toMatch(/right:\s*0\s*;/);
    expect(toastBlock).toMatch(/width:\s*fit-content\s*;/);
    expect(toastBlock).toMatch(
      /max-width:\s*min\(520px,\s*calc\(100vw - 32px\)\)\s*;/,
    );
    expect(toastBlock).toMatch(/margin:\s*0 auto\s*;/);
    expect(toastBlock).toMatch(/box-sizing:\s*border-box\s*;/);
    expect(toastBlock).toMatch(/overflow-wrap:\s*anywhere\s*;/);
    expect(toastBlock).not.toMatch(/left:\s*50%/);
    expect(toastBlock).not.toMatch(/translate:\s*-50%/);
    expect(toastBlock).toMatch(/animation:\s*toast-enter\b/);
    expect(toastBlock).toMatch(/transition:[^;]*opacity[^;]*transform/);

    // Then: .toast.toast-exiting sfuma e trasla verso l'alto disabilitando i click
    expect(toastExitingBlock).toMatch(/opacity:\s*0\s*;/);
    expect(toastExitingBlock).toMatch(/transform:\s*translateY\(-8px\)\s*;/);
    expect(toastExitingBlock).toMatch(/pointer-events:\s*none\s*;/);

    // Then: prefers-reduced-motion rimuove animazione e spostamento senza salti
    expect(reducedMotionBlock).toMatch(
      /\.toast\s*\{[^}]*animation:\s*none\s*;/,
    );
    expect(reducedMotionBlock).toMatch(
      /\.toast\.toast-exiting\s*\{[^}]*transform:\s*none\s*;/,
    );
  });

  it('garantisce troncamento stabile, parità Evangelion e zero layout shift per il nickname locale del contatto', async () => {
    // Given: le regole CSS del nickname locale del contatto e gli override dei temi in index.css
    const css = await loadIndexCss();

    // When: si estraggono le regole di sidebar, intestazione conversazione, gruppo, impostazioni, Evangelion e forced-colors
    const contactBlock = extractRuleBody(css, /\n\.contact\s*\{([^}]+)\}/);
    const contactNameRowBlock = extractRuleBody(
      css,
      /\.contact-name-row\s*\{([^}]+)\}/,
    );
    const contactNameTitleBlock = extractRuleBody(
      css,
      /\.contact-name-title\s*\{([^}]+)\}/,
    );
    const contactRenamedIconBlock = extractRuleBody(
      css,
      /\n\.contact-renamed-icon\s*\{([^}]+)\}/,
    );
    const conversationTitleBlock = extractRuleBody(
      css,
      /\.conversation-title\s*\{([^}]+)\}/,
    );
    const groupTitleTriggerBlock = extractRuleBody(
      css,
      /\.group-title-trigger\s*\{([^}]+)\}/,
    );
    const conversationTitleNameBlock = extractRuleBody(
      css,
      /\.conversation-title-name\s*\{([^}]+)\}/,
    );
    const conversationTitleRenamedIconBlock = extractRuleBody(
      css,
      /\n\.conversation-title\s+\.contact-renamed-icon\s*\{([^}]+)\}/,
    );
    const groupMessageSenderBlock = extractRuleBody(
      css,
      /\.group-message-sender\s*\{([^}]+)\}/,
    );
    const groupMessageSenderNameBlock = extractRuleBody(
      css,
      /\.group-message-sender-name\s*\{([^}]+)\}/,
    );
    const contactOriginalNicknameBlock = extractRuleBody(
      css,
      /\n\.contact-original-nickname\s*\{([^}]+)\}/,
    );
    const groupMemberOriginalBlock = extractRuleBody(
      css,
      /\.group-member-original\s*\{([^}]+)\}/,
    );
    const sharedContactOriginalBlock = extractRuleBody(
      css,
      /\.shared-contact-original\s*\{([^}]+)\}/,
    );
    const evaRenamedIconBlock = extractRuleBody(
      css,
      /:root\[data-theme='evangelion'\]\s+\.contact-renamed-icon\s*\{([^}]+)\}/,
    );
    const evaTitleRenamedIconBlock = extractRuleBody(
      css,
      /:root\[data-theme='evangelion'\]\s+\.conversation-title\s+\.contact-renamed-icon\s*\{([^}]+)\}/,
    );
    const evaOriginalHintBlock = extractRuleBody(
      css,
      /:root\[data-theme='evangelion'\]\s+\.contact-original-hint\s*\{([^}]+)\}/,
    );
    const evaOriginalNicknameSpanBlock = extractRuleBody(
      css,
      /:root\[data-theme='evangelion'\]\s+\.contact-original-nickname\s+span\s*\{([^}]+)\}/,
    );
    const evaLocalNicknameFormBlock = extractRuleBody(
      css,
      /:root\[data-theme='evangelion'\]\s+\.contact-local-nickname-form\s*\{([^}]+)\}/,
    );
    const forcedColorsMatch = css.match(
      /@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/,
    );
    expect(forcedColorsMatch).not.toBeNull();
    const forcedColorsBlock = forcedColorsMatch?.[1] ?? '';

    // Then: sidebar tronca su una riga in .contact-name-title senza tagliare .contact-renamed-icon
    expect(contactNameRowBlock).toMatch(/display:\s*flex\s*;/);
    expect(contactNameRowBlock).toMatch(/align-items:\s*center\s*;/);
    expect(contactNameRowBlock).toMatch(/min-width:\s*0\s*;/);
    expect(contactNameTitleBlock).toMatch(/min-width:\s*0\s*;/);
    expect(contactNameTitleBlock).toMatch(/overflow:\s*hidden\s*;/);
    expect(contactNameTitleBlock).toMatch(/text-overflow:\s*ellipsis\s*;/);
    expect(contactNameTitleBlock).toMatch(/white-space:\s*nowrap\s*;/);
    expect(contactRenamedIconBlock).toMatch(/flex-shrink:\s*0\s*;/);
    expect(contactRenamedIconBlock).toMatch(/color:\s*var\(--muted\)\s*;/);

    // Then: l'intestazione conversazione mantiene 64px fissi e tronca .conversation-title-name dentro .group-title-trigger
    expect(conversationTitleBlock).toMatch(/height:\s*64px\s*;/);
    expect(conversationTitleBlock).toMatch(/min-height:\s*64px\s*;/);
    expect(contactBlock).toMatch(/min-height:\s*60px\s*;/);
    expect(contactBlock).toMatch(/height:\s*auto\s*;/);
    expect(groupTitleTriggerBlock).toMatch(/display:\s*inline-flex\s*;/);
    expect(groupTitleTriggerBlock).toMatch(/align-items:\s*center\s*;/);
    expect(groupTitleTriggerBlock).toMatch(
      /max-width:\s*(?:100%|calc\(100% \+ 6px\))\s*;/,
    );
    expect(groupTitleTriggerBlock).toMatch(/min-width:\s*0\s*;/);
    expect(conversationTitleNameBlock).toMatch(/min-width:\s*0\s*;/);
    expect(conversationTitleNameBlock).toMatch(/overflow:\s*hidden\s*;/);
    expect(conversationTitleNameBlock).toMatch(/text-overflow:\s*ellipsis\s*;/);
    expect(conversationTitleNameBlock).toMatch(/white-space:\s*nowrap\s*;/);
    expect(conversationTitleRenamedIconBlock).toMatch(/color:\s*inherit\s*;/);
    expect(conversationTitleRenamedIconBlock).toMatch(/opacity:\s*1\s*;/);
    expect(contactRenamedIconBlock).toMatch(/opacity:\s*1\s*;/);

    // Then: mittente gruppo e sottotitoli del nickname originale mantengono metriche fisse e troncamento sicuro
    expect(groupMessageSenderBlock).toMatch(/display:\s*inline-flex\s*;/);
    expect(groupMessageSenderBlock).toMatch(/max-width:\s*100%\s*;/);
    expect(groupMessageSenderBlock).toContain('calc(12px * var(--ui))/16px');
    expect(groupMessageSenderNameBlock).toMatch(/min-width:\s*0\s*;/);
    expect(groupMessageSenderNameBlock).toMatch(
      /text-overflow:\s*ellipsis\s*;/,
    );
    expect(contactOriginalNicknameBlock).toContain('13px/18px');
    expect(groupMemberOriginalBlock).toContain('12px/16px');
    expect(groupMemberOriginalBlock).toMatch(/text-overflow:\s*ellipsis\s*;/);
    expect(sharedContactOriginalBlock).toContain('12px/16px');
    expect(sharedContactOriginalBlock).toMatch(/text-overflow:\s*ellipsis\s*;/);

    // Then: il tema Evangelion copre icona, hint e form locale senza alterare altezze o introdurre variabili non definite
    expect(evaRenamedIconBlock).toMatch(/color:\s*var\(--action\)\s*;/);
    expect(evaTitleRenamedIconBlock).toMatch(
      /color:\s*var\(--field,\s*var\(--action\)\)\s*;/,
    );
    expect(evaOriginalHintBlock).toMatch(/color:\s*var\(--muted\)\s*;/);
    expect(evaOriginalHintBlock).toMatch(/opacity:\s*1\s*;/);
    expect(evaOriginalNicknameSpanBlock).toMatch(
      /color:\s*var\(--action\)\s*;/,
    );
    expect(evaLocalNicknameFormBlock).toMatch(
      /border-top-color:\s*var\(--line-strong\)\s*;/,
    );

    // Then: forced-colors mantiene visibile .contact-renamed-icon
    expect(forcedColorsBlock).toMatch(
      /\.contact-renamed-icon[^{]*\{[^}]*color:\s*currentColor\s*;[^}]*opacity:\s*1\s*;/,
    );
  });

  it('isola il Liquid Glass Vetro Satinato ai soli temi light e dark tramite data-surface="glass" con scorrimento trasparente, fallback accessibili e zero impatto su retro/evangelion', async () => {
    // Given: i fogli di stile modulari (incluso tokens.css e glass.css)
    const css = await loadIndexCss();
    const tokensCss = await readStylesheetFile('src/styles/tokens.css');
    const glassCss = await readStylesheetFile('src/styles/glass.css');

    // When: si estraggono le regole Liquid Glass basate su :root[data-surface='glass'], i token light/dark e i fallback reduced-transparency
    const rootBlock = extractRuleBody(tokensCss, /:root\s*\{([^}]+)\}/);
    const darkBlock = extractRuleBody(
      tokensCss,
      /:root\[data-theme='dark'\]\s*\{([^}]+)\}/,
    );
    const glassHeaderBlock = extractRuleBody(
      glassCss,
      /:root\[data-surface='glass'\]\s+\.conversation-title\s*\{([^}]+)\}/,
    );
    const glassMessagesAreaBlock = extractRuleBody(
      glassCss,
      /:root\[data-surface='glass'\]\s+\.messages-area\s*\{([^}]+)\}/,
    );
    const glassComposerWrapBlock = extractRuleBody(
      glassCss,
      /:root\[data-surface='glass'\]\s+\.conversation-composer\s*\{([^}]+)\}/,
    );
    const glassComposerBeforeBlock = extractRuleBody(
      glassCss,
      /:root\[data-surface='glass'\]\s+\.composer::before\s*\{([^}]+)\}/,
    );
    const composer = extractRuleBody(css, /\n\.composer\s*\{([^}]+)\}/);
    // La formattazione e i suggerimenti flottanti devono restare fuori dalla griglia.
    expect(glassCss).not.toMatch(
      /:root\[data-surface='glass'\]\s+\.composer\s*>\s*:not\(\.emoji-picker-panel\):not\(\.emoji-suggestions\)\s*\{([^}]+)\}/,
    );
    const glassSettingsPanelBlock = extractRuleBody(
      glassCss,
      /:root\[data-surface='glass'\]\s+\.settings-panel\s*\{([^}]+)\}/,
    );
    const glassStickyPanelTitleBlock = extractRuleBody(
      glassCss,
      /:root\[data-surface='glass'\]\s+\.app-shell:not\(\.sidebar-collapsed\)\s+\.panel-title\s*\{([^}]+)\}/,
    );
    const reducedTransparencyMatch = glassCss.match(
      /@media\s*\(prefers-reduced-transparency:\s*reduce\)\s*\{([\s\S]*?)\n\}/,
    );
    expect(reducedTransparencyMatch).not.toBeNull();
    const reducedTransparencyBlock = reducedTransparencyMatch?.[1] ?? '';

    const allRuleBlocks = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].map(
      match => ({
        selector: match[1].trim(),
        body: match[2].trim(),
      }),
    );
    const retroAndEvaRules = allRuleBlocks.filter(
      rule =>
        rule.selector.includes("data-theme='retro'") ||
        rule.selector.includes("data-theme='evangelion'"),
    );

    // Then: glass.css non duplica mai coppie di selettori :root[data-theme='light'] / :root[data-theme='dark']
    expect(glassCss).not.toMatch(/:root\[data-theme='(?:light|dark)'\]/);

    // Then: light e dark applicano Vetro Satinato con token differenziati e scorrimento reale dietro header e composer
    expect(rootBlock).toMatch(/--glass-header-tint:\s*74%\s*;/);
    expect(rootBlock).toMatch(
      /--glass-header-filter:\s*blur\(20px\)\s+saturate\(195%\)\s*;/,
    );
    expect(darkBlock).toMatch(/--glass-header-tint:\s*72%\s*;/);
    expect(darkBlock).toMatch(
      /--glass-header-filter:\s*blur\(20px\)\s+saturate\(190%\)\s*;/,
    );
    expect(glassHeaderBlock).toMatch(/grid-row:\s*1\s*;/);
    expect(glassHeaderBlock).toMatch(/z-index:\s*4\s*;/);
    expect(glassHeaderBlock).toMatch(
      /background:\s*color-mix\(\s*in srgb,\s*var\(--field\)\s+var\(--glass-header-tint\),\s*transparent\s*\)\s*;/,
    );
    expect(glassHeaderBlock).toMatch(
      /backdrop-filter:\s*var\(--glass-header-filter\)\s*;/,
    );
    expect(glassMessagesAreaBlock).toMatch(/grid-row:\s*1\s*\/\s*4\s*;/);
    expect(glassMessagesAreaBlock).toMatch(/z-index:\s*1\s*;/);
    expect(glassComposerWrapBlock).toMatch(/grid-row:\s*3\s*;/);
    expect(glassComposerWrapBlock).toMatch(/pointer-events:\s*none\s*;/);
    expect(glassComposerBeforeBlock).toMatch(/z-index:\s*-1\s*;/);
    expect(glassComposerBeforeBlock).toMatch(/backdrop-filter:\s*blur\(/);
    expect(composer).toMatch(/position:\s*relative\s*;/);
    expect(glassSettingsPanelBlock).toMatch(
      /backdrop-filter:\s*blur\(24px\)\s+saturate\(200%\)\s*;/,
    );
    expect(glassStickyPanelTitleBlock).toMatch(/position:\s*sticky\s*;/);
    expect(glassStickyPanelTitleBlock).toMatch(/backdrop-filter:\s*blur\(/);
    expect(glassStickyPanelTitleBlock).not.toMatch(
      /(?:^|;)\s*(?:min-)?height:/,
    );
    expect(glassStickyPanelTitleBlock).not.toMatch(/(?:^|;)\s*padding/);

    // Then: .conversation-list resta sempre in grid-row: 2 (mai estesa dietro .local-identity)
    expect(css).not.toMatch(
      /\.conversation-list[^{]*\{[^}]*grid-row:\s*(?:1\s*\/\s*4|2\s*\/\s*4)/,
    );

    // Then: prefers-reduced-transparency disabilita backdrop-filter e ripristina sfondi opachi
    expect(reducedTransparencyBlock).toMatch(/backdrop-filter:\s*none\s*;/);
    expect(reducedTransparencyBlock).toMatch(
      /-webkit-backdrop-filter:\s*none\s*;/,
    );
    expect(reducedTransparencyBlock).toMatch(
      /background:\s*var\(--field\)\s*;/,
    );
    expect(reducedTransparencyBlock).toMatch(
      /background:\s*var\(--surface\)\s*;/,
    );
    expect(reducedTransparencyBlock).toMatch(
      /background:\s*var\(--input\)\s*;/,
    );
    expect(reducedTransparencyBlock).toMatch(/background:\s*var\(--rail\)\s*;/);

    // Then: né retro né evangelion introducono backdrop-filter o grid-row spanning su .messages-area
    expect(retroAndEvaRules.length).toBeGreaterThan(0);
    for (const rule of retroAndEvaRules) {
      expect(
        rule.body,
        `${rule.selector} non deve introdurre backdrop-filter`,
      ).not.toMatch(/backdrop-filter/);
      if (rule.selector.includes('.messages-area')) {
        expect(
          rule.body,
          `${rule.selector} non deve estendere grid-row su retro/evangelion`,
        ).not.toMatch(/grid-row:/);
      }
    }

    // Then: gli stili Changelog e GitHub coprono tutti i temi senza introdurre slittamenti
    expect(
      extractRuleBody(css, /\.changelog-release-version\s*\{([^}]+)\}/),
    ).toContain('calc(16px * var(--ui))/22px');
    expect(
      extractRuleBody(css, /\.changelog-status-badge\s*\{([^}]+)\}/),
    ).toContain('calc(11px * var(--ui))/16px');
    expect(
      extractRuleBody(css, /\.changelog-release-new\s*\{([^}]+)\}/),
    ).toContain('calc(11px * var(--ui))/16px');
    expect(css).toMatch(
      /\.sidebar-collapsed\s+\.app-header-actions\s+\.project-github-link,\s*\.sidebar-collapsed\s+\.app-header-actions\s+\.changelog-trigger\s*\{\s*display:\s*none\s*;\s*\}/,
    );
  });

  it('dichiara sempre -webkit-backdrop-filter prima di backdrop-filter per il build LightningCSS e non tronca TACITUS a 240px in Evangelion', async () => {
    // Given: tutte le regole CSS di index.css
    const css = await loadIndexCss();
    const ruleBlocks = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].map(
      match => ({
        selector: match[1].trim(),
        body: match[2].trim(),
      }),
    );

    // When: si ispezionano tutte le regole con -webkit-backdrop-filter
    const prefixedRules = ruleBlocks.filter(rule =>
      rule.body.includes('-webkit-backdrop-filter:'),
    );

    // Then: ogni regola con prefisso -webkit- dichiara il prefisso prima della proprietà standard backdrop-filter
    expect(prefixedRules.length).toBeGreaterThan(0);
    for (const rule of prefixedRules) {
      const webkitIndex = rule.body.indexOf('-webkit-backdrop-filter:');
      const standardMatch = /(?:^|[;\s])backdrop-filter:/.exec(rule.body);
      expect(
        standardMatch,
        `${rule.selector} deve dichiarare anche backdrop-filter standard`,
      ).not.toBeNull();
      expect(
        webkitIndex,
        `${rule.selector} deve dichiarare -webkit-backdrop-filter prima di backdrop-filter`,
      ).toBeLessThan(standardMatch?.index ?? -1);
    }

    // Then: in Evangelion .app-header nasconde il suffisso 通信 sotto 268px così TACITUS resta integro a 240px
    expect(css).toMatch(
      /:root\[data-theme='evangelion'\]\s+\.app-header\s*\{[^}]*container-type:\s*inline-size\s*;[^}]*\}/,
    );
    expect(css).toMatch(
      /@container\s*\(max-width:\s*268px\)\s*\{\s*:root\[data-theme='evangelion'\]\s+\.app-header\s+\.brand::after\s*\{\s*display:\s*none\s*;\s*\}\s*\}/,
    );
  });

  it('evita backdrop-filter sprecati su .app-header/.local-identity statici e limita will-change mobile a [data-swiping="true"]', async () => {
    // Given: i fogli di stile modulari (inclusi glass.css e conversation.css)
    const css = await loadIndexCss();
    const glassCss = await readStylesheetFile('src/styles/glass.css');

    // When: si estraggono le regole statiche di .app-header, .local-identity e la sezione mobile @media (max-width: 720px)
    const glassAppHeader = extractRuleBody(
      glassCss,
      /:root\[data-surface='glass'\]\s+\.app-header\s*\{([^}]+)\}/,
    );
    const glassLocalIdentity = extractRuleBody(
      glassCss,
      /:root\[data-surface='glass'\]\s+\.local-identity\s*\{([^}]+)\}/,
    );
    const mobileConversation = extractRuleBody(
      css,
      /@media\s*\(max-width:\s*720px\)\s*\{[\s\S]*?\n\s*\.conversation\s*\{([^}]+)\}/,
    );

    // Then: .app-header e .local-identity non applicano GPU backdrop-filter (nulla scorre dietro di loro)
    expect(glassAppHeader).not.toMatch(/backdrop-filter/);
    expect(glassLocalIdentity).not.toMatch(/backdrop-filter/);

    // Then: .conversation su mobile non promuove un layer GPU permanente con will-change; lo abilita solo con data-swiping='true'
    expect(mobileConversation).not.toMatch(/will-change:\s*transform/);
    expect(css).toMatch(
      /\[data-swiping='true'\]\s+\.conversation\s*\{[^}]*will-change:\s*transform\s*;/,
    );
  });

  it('modularizza index.css in manifest snello, usa token di raggio senza blocco override 0px e preserva altezza identica per .group-tabs su tutti e 4 i temi', async () => {
    // Given: il manifest index.css e i fogli di stile modulari
    const manifest = await readStylesheetFile('src/index.css');
    const tokensCss = await readStylesheetFile('src/styles/tokens.css');
    const overlaysCss = await readStylesheetFile('src/styles/overlays.css');
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    // When: si ispezionano gli @import del manifest, i token di raggio e le regole di .group-tabs
    const importedPaths = [
      ...manifest.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g),
    ].map(match => `src/${match[1].replace(/^\.\//, '')}`);
    const rootBlock = extractRuleBody(tokensCss, /:root\s*\{([^}]+)\}/);
    const evaTokenBlock = extractRuleBody(
      tokensCss,
      /:root\[data-theme='evangelion'\]\s*\{([^}]+)\}/,
    );
    const baseGroupTabs = extractRuleBody(
      overlaysCss,
      /\.group-tabs\s*\{([^}]+)\}/,
    );
    const baseGroupTab = extractRuleBody(
      overlaysCss,
      /\.group-tab\s*\{([^}]+)\}/,
    );
    const evaGroupTabs = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.group-tabs\s*\{([^}]+)\}/,
    );

    // Then: index.css importa esattamente i moduli core e non include evangelion.css
    expect(importedPaths).toEqual([...CORE_STYLESHEETS]);
    expect(manifest).not.toContain('evangelion.css');

    // Then: tokens.css espone tutti i 7 token --radius-* e li azzera a 0px su Evangelion eliminando il blocco override in evangelion.css
    expect(rootBlock).toMatch(/--radius-panel:\s*20px\s*;/);
    expect(rootBlock).toMatch(/--radius-bubble:\s*16px\s*;/);
    expect(rootBlock).toMatch(/--radius-row:\s*14px\s*;/);
    expect(rootBlock).toMatch(/--radius-control:\s*12px\s*;/);
    expect(rootBlock).toMatch(/--radius-pill:\s*999px\s*;/);
    expect(rootBlock).toMatch(/--radius-circle:\s*50%\s*;/);
    expect(rootBlock).toMatch(/--radius-checkbox:\s*6px\s*;/);
    for (const token of [
      '--radius-panel',
      '--radius-bubble',
      '--radius-row',
      '--radius-control',
      '--radius-pill',
      '--radius-circle',
      '--radius-checkbox',
    ]) {
      expect(evaTokenBlock).toMatch(new RegExp(`${token}:\\s*0px\\s*;`));
    }
    expect(evaCss).not.toMatch(/border-radius:\s*0\b/);

    // Then: .group-tabs mantiene padding: 4px e bordo 1px anche in Evangelion (0px di slittamento verticale)
    expect(baseGroupTabs).toMatch(/padding:\s*4px\s*;/);
    expect(baseGroupTabs).toMatch(/border:\s*1px solid var\(--line\)\s*;/);
    expect(baseGroupTab).toMatch(/height:\s*40px\s*;/);
    expect(baseGroupTab).toMatch(/min-height:\s*40px\s*;/);
    expect(evaGroupTabs).toMatch(/padding:\s*4px\s*;/);
    expect(evaGroupTabs).toMatch(
      /border(?:-width)?:\s*1px(?:\s+solid\s+var\(--line-strong\))?\s*;/,
    );

    // Then: applyTheme imposta data-surface="glass" solo su light/dark e "flat" su retro/evangelion
    applyTheme('light');
    expect(document.documentElement.dataset.surface).toBe('glass');
    applyTheme('dark');
    expect(document.documentElement.dataset.surface).toBe('glass');
    applyTheme('retro');
    expect(document.documentElement.dataset.surface).toBe('flat');
    applyTheme('evangelion');
    expect(document.documentElement.dataset.surface).toBe('flat');
  });

  it('stila chat fissate, maniglia drag e menu contestuale su tutti e 4 i temi con zero layout shift e prefers-reduced-motion', async () => {
    // Given: i fogli di stile modulari e il tema Evangelion
    const css = await loadIndexCss();
    const glassCss = await readStylesheetFile('src/styles/glass.css');
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    // When: si estraggono le regole di chat fissate, drag, menu contestuale e reduced-motion
    const pinnedListHasRecent = extractRuleBody(
      css,
      /\.pinned-chat-list\.has-recent\s*\{([^}]+)\}/,
    );
    const pinnedItem = extractRuleBody(
      css,
      /\n\.pinned-chat-item\s*\{([^}]+)\}/,
    );
    const pinnedItemDragging = extractRuleBody(
      css,
      /\n\.pinned-chat-item\[data-dragging='true'\]\s*\{([^}]+)\}/,
    );
    const dragHandle = extractRuleBody(
      css,
      /\n\.pinned-drag-handle\s*\{([^}]+)\}/,
    );
    const pinIcon = extractRuleBody(css, /\n\.chat-pin-icon\s*\{([^}]+)\}/);
    const contextMenu = extractRuleBody(
      css,
      /\n\.chat-context-menu\s*\{([^}]+)\}/,
    );
    const contextMenuItem = extractRuleBody(
      css,
      /\n\.chat-context-menu-item\s*\{([^}]+)\}/,
    );
    const reducedMotionBlock =
      css.match(
        /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/,
      )?.[1] ?? '';

    // Then: separatore fissate/recenti, drag surface senza will-change permanente e handle touch-action: none
    expect(pinnedListHasRecent).toMatch(
      /border-bottom:\s*1px solid var\(--line\)\s*;/,
    );
    expect(pinnedItem).not.toMatch(/will-change:\s*transform/);
    expect(pinnedItemDragging).toMatch(/z-index:\s*5\s*;/);
    expect(pinnedItemDragging).toMatch(/cursor:\s*grabbing\s*;/);
    expect(pinnedItemDragging).toMatch(/will-change:\s*transform\s*;/);
    expect(dragHandle).toMatch(/touch-action:\s*none\s*;/);
    expect(css).toMatch(
      /\.sidebar-collapsed\s+\.pinned-drag-handle\s*\{[^}]*display:\s*none\s*;/,
    );
    expect(pinIcon).toMatch(/flex-shrink:\s*0\s*;/);
    expect(pinIcon).toMatch(/color:\s*var\(--muted\)\s*;/);

    // Then: menu contestuale con raggio tokenizzato, line-height in px, supporto glass e stile Evangelion
    expect(contextMenu).toMatch(/border-radius:\s*var\(--radius-control\)\s*;/);
    expect(contextMenuItem).toContain('calc(14px * var(--ui))/20px');
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.chat-context-menu\b/,
    );
    expect(evaCss).toMatch(
      /:root\[data-theme='evangelion'\]\s+\.chat-context-menu\s*\{[^}]*var\(--line-strong\)/,
    );
    expect(evaCss).toMatch(
      /:root\[data-theme='evangelion'\]\s+\.pinned-chat-item\[data-dragging='true'\]\s*\{[^}]*var\(--line-strong\)/,
    );
    expect(reducedMotionBlock).toMatch(
      /\.pinned-chat-item\s*\{[^}]*transition:\s*none\s*;/,
    );
  });

  it('stila il menu allegati verticale (.attachment-menu-popover) con ponte hover, vetro satinato, Evangelion, forced-colors e prefers-reduced-motion', async () => {
    // Given: i fogli di stile modulari e il tema Evangelion
    const css = await loadIndexCss();
    const glassCss = await readStylesheetFile('src/styles/glass.css');
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    // When: si estraggono le regole di .attachment-menu, popover, ponte ::after, voci, reduced-motion e forced-colors
    const composerAttachmentBlock = extractRuleBody(
      css,
      /\.composer\s*>\s*\.composer-attachment\s*\{([^}]+)\}/,
    );
    const attachmentMenuBlock = extractRuleBody(
      css,
      /\n\.attachment-menu\s*\{([^}]+)\}/,
    );
    const popoverBlock = extractRuleBody(
      css,
      /\n\.attachment-menu-popover\s*\{([^}]+)\}/,
    );
    const hoverBridgeBlock = extractRuleBody(
      css,
      /\n\.attachment-menu-popover::after\s*\{([^}]+)\}/,
    );
    const menuItemBlock = extractRuleBody(
      css,
      /\n\.attachment-menu-item\s*\{([^}]+)\}/,
    );
    const reducedMotionBlock =
      css.match(
        /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/,
      )?.[1] ?? '';
    const forcedColorsBlock =
      css.match(
        /@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/,
      )?.[1] ?? '';

    // Then: posizionamento, stretch su compositore multilinea, raggio tokenizzato, ponte hover ::after e line-height esplicito in px
    expect(composerAttachmentBlock).toMatch(/align-self:\s*stretch\s*;/);
    expect(attachmentMenuBlock).toMatch(/position:\s*relative\s*;/);
    expect(attachmentMenuBlock).toMatch(/height:\s*100%\s*;/);
    expect(attachmentMenuBlock).toMatch(/display:\s*flex\s*;/);
    expect(attachmentMenuBlock).toMatch(/align-items:\s*center\s*;/);

    expect(css).toMatch(/@keyframes\s+attachment-menu-enter\s*\{/);
    expect(popoverBlock).toMatch(/position:\s*absolute\s*;/);
    expect(popoverBlock).toMatch(/bottom:\s*calc\(100%\s*\+\s*8px\)\s*;/);
    expect(popoverBlock).toMatch(/left:\s*0\s*;/);
    expect(popoverBlock).toMatch(/z-index:\s*25\s*;/);
    expect(popoverBlock).toMatch(/flex-direction:\s*column\s*;/);
    expect(popoverBlock).toMatch(/border-radius:\s*var\(--radius-panel\)\s*;/);
    expect(popoverBlock).toMatch(/background:\s*var\(--surface\)\s*;/);
    expect(popoverBlock).toMatch(/box-shadow:\s*var\(--overlay-shadow\)\s*;/);
    expect(popoverBlock).toMatch(/animation:\s*attachment-menu-enter\b/);

    expect(hoverBridgeBlock).toMatch(/content:\s*''\s*;/);
    expect(hoverBridgeBlock).toMatch(/position:\s*absolute\s*;/);
    expect(hoverBridgeBlock).toMatch(/top:\s*100%\s*;/);
    expect(hoverBridgeBlock).toMatch(/height:\s*12px\s*;/);

    expect(menuItemBlock).toMatch(/min-height:\s*40px\s*;/);
    expect(menuItemBlock).toContain('calc(14px * var(--ui))/20px');

    // Then: supporto Vetro Satinato (light/dark), Evangelion (--line-strong + --surface-2), reduced-motion e forced-colors
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.attachment-menu-popover\b/,
    );
    expect(evaCss).toMatch(
      /:root\[data-theme='evangelion'\]\s+\.attachment-menu-popover\s*\{[^}]*var\(--line-strong\)[^}]*var\(--surface-2\)/,
    );
    expect(reducedMotionBlock).toMatch(
      /\.attachment-menu-popover\s*\{[^}]*animation:\s*none\s*;/,
    );
    expect(forcedColorsBlock).toMatch(/\.attachment-menu-popover\b/);
  });

  it('mantiene specificità zero sul reset dei controlli in base.css così i pulsanti primary/danger e .send conservano il contrasto WCAG in tutti i temi', async () => {
    // Given: i fogli di stile base.css e conversation.css
    const baseCss = await readStylesheetFile('src/styles/base.css');
    const conversationCss = await readStylesheetFile(
      'src/styles/conversation.css',
    );

    // When: si estraggono il reset dei controlli e le regole delle varianti ui-button e .send
    const resetBlock = extractRuleBody(
      baseCss,
      /:where\(\s*button,\s*input,\s*textarea,\s*select\s*\)\s*\{([^}]+)\}/,
    );
    const primaryBlock = extractRuleBody(
      baseCss,
      /:where\(\.ui-button\[data-variant='primary'\]\)\s*\{([^}]+)\}/,
    );
    const dangerBlock = extractRuleBody(
      baseCss,
      /:where\(\.ui-button\[data-variant='danger'\]\)\s*\{([^}]+)\}/,
    );
    const sendDisabledBlock = extractRuleBody(
      conversationCss,
      /\n\.send:disabled\s*\{([^}]+)\}/,
    );

    // Then: nessun selettore bare `button, input, textarea, select { color: inherit; }` sovrascrive :where(.ui-button[...])
    expect(baseCss).not.toMatch(
      /(?:^|\n)button,\s*input,\s*textarea,\s*select\s*\{/,
    );
    expect(resetBlock).toMatch(/color:\s*inherit\s*;/);
    expect(resetBlock).toMatch(/font:\s*inherit\s*;/);
    expect(primaryBlock).toMatch(/color:\s*var\(--on-action\)\s*;/);
    expect(primaryBlock).toMatch(/background:\s*var\(--action\)\s*;/);
    expect(dangerBlock).toMatch(/color:\s*var\(--danger\)\s*;/);
    expect(sendDisabledBlock).toMatch(/color:\s*var\(--muted\)\s*;/);
  });

  it('posiziona le reazioni subito sotto la bolla del messaggio e prima del timestamp <time> con margine compatto', async () => {
    // Given: un messaggio testuale con reazione e timestamp visibile, oltre alle regole CSS di conversation.css
    const peerId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const ownId = parseTacitusId('4G4DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const noop = () => undefined;
    const handlers: MessageBubbleHandlers = {
      onAlbumLoaded: noop,
      onOpenPhoto: noop,
      onJumpToMessage: noop,
      onToggleReaction: noop,
      onContextMenu: noop,
      onPointerDown: noop,
      onPointerMove: noop,
      onPointerUp: noop,
      onPointerCancel: noop,
    };
    const conversationCss = await readStylesheetFile(
      'src/styles/conversation.css',
    );
    const reactionsBlock = extractRuleBody(
      conversationCss,
      /\n\.message-reactions\s*\{([^}]+)\}/,
    );

    // When: si renderizza MessageBubbleRow con showTimestamp attivo e una reazione
    const { container } = render(
      createElement(MessageBubbleRow, {
        message: {
          id: 'msg-1',
          direzione: 'ricevuto',
          testo: 'Ciao!',
          creatoIl: Date.parse('2026-12-15T12:00:00.000Z'),
          reazioni: { [ownId]: '👍' },
        },
        scopeId: peerId,
        ownId,
        defaultReplyAuthor: 'Contatto',
        showTimestamp: true,
        highlighted: false,
        reactionsDisabled: false,
        handlers,
      }),
    );

    // Then: nel DOM l'ordine è contenuto (<p>) -> .message-reactions -> <time> e il margine superiore è 2px
    const bubble = container.querySelector('article.message p');
    const reactions = container.querySelector(
      'article.message .message-reactions',
    );
    const timestamp = container.querySelector('article.message time');
    expect(bubble).not.toBeNull();
    expect(reactions).not.toBeNull();
    expect(timestamp).not.toBeNull();
    if (!bubble || !reactions || !timestamp) {
      throw new Error('Expected bubble, reactions, and timestamp elements');
    }
    expect(
      bubble.compareDocumentPosition(reactions) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      reactions.compareDocumentPosition(timestamp) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(reactionsBlock).toMatch(/margin-top:\s*2px\s*;/);
  });

  it('unifica .pinned-chat-item e .pinned-drag-handle a piena altezza riga su tutti e 4 i temi senza riquadri staccati', async () => {
    // Given: i fogli di stile shell.css, glass.css e evangelion.css
    const shellCss = await readStylesheetFile('src/styles/shell.css');
    const glassCss = await readStylesheetFile('src/styles/glass.css');
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    // When: si estraggono le regole di .pinned-chat-item, .pinned-drag-handle, pointer: coarse, glass e Evangelion
    const pinnedItem = extractRuleBody(
      shellCss,
      /\n\.pinned-chat-item\s*\{([^}]+)\}/,
    );
    const pinnedItemHover = extractRuleBody(
      shellCss,
      /\n\.pinned-chat-item:hover:not\(\[data-dragging='true'\]\)\s*\{([^}]+)\}/,
    );
    const pinnedItemSelected = extractRuleBody(
      shellCss,
      /\n\.pinned-chat-item:has\(\.contact\.selected\):not\(\[data-dragging='true'\]\)\s*\{([^}]+)\}/,
    );
    const dragHandle = extractRuleBody(
      shellCss,
      /\n\.pinned-drag-handle\s*\{([^}]+)\}/,
    );
    const coarseMatch = shellCss.match(
      /@media\s*\(pointer:\s*coarse\)\s*\{([\s\S]*?)\n\}/,
    );
    expect(coarseMatch).not.toBeNull();
    const coarseHandle = extractRuleBody(
      coarseMatch?.[1] ?? '',
      /\.pinned-drag-handle\s*\{([^}]+)\}/,
    );

    // Then: .pinned-chat-item è il contenitore unico a riga intera e .pinned-drag-handle si estende a piena altezza senza bordo o raggio staccato
    expect(pinnedItem).toMatch(/display:\s*flex\s*;/);
    expect(pinnedItem).toMatch(/align-items:\s*stretch\s*;/);
    expect(pinnedItem).toMatch(/gap:\s*0\s*;/);
    expect(pinnedItem).toMatch(/overflow:\s*hidden\s*;/);
    expect(pinnedItemHover).toMatch(/background:\s*var\(--hover\)\s*;/);
    expect(pinnedItemSelected).toMatch(/background:\s*var\(--sel\)\s*;/);

    expect(dragHandle).toMatch(/align-self:\s*stretch\s*;/);
    expect(dragHandle).toMatch(/height:\s*auto\s*;/);
    expect(dragHandle).toMatch(/min-height:\s*100%\s*;/);
    expect(dragHandle).toMatch(/border:\s*0\s*;/);
    expect(dragHandle).toMatch(/border-radius:\s*0\s*;/);
    expect(dragHandle).toMatch(/background:\s*transparent\s*;/);
    expect(dragHandle).toMatch(/padding:\s*0\s*;/);

    // Then: su touch (pointer: coarse) la fascia grip resta larga 36px a piena altezza riga
    expect(coarseHandle).toMatch(/width:\s*36px\s*;/);
    expect(coarseHandle).toMatch(/height:\s*auto\s*;/);
    expect(coarseHandle).toMatch(/min-height:\s*100%\s*;/);
    expect(coarseHandle).toMatch(/opacity:\s*0\.72\s*;/);

    // Then: Vetro Satinato e Evangelion evidenziano l'intera riga .pinned-chat-item e azzerano il box interno di .contact / .pinned-drag-handle
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.pinned-chat-item:has\(\.contact\.selected\)/,
    );
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.pinned-chat-item\s+\.contact\.selected\s*\{[^}]*background:\s*transparent\s*;[^}]*box-shadow:\s*none\s*;/,
    );
    expect(evaCss).toMatch(
      /:root\[data-theme='evangelion'\]\s+\.pinned-chat-item:has\(\.contact\.selected\):not\(\[data-dragging='true'\]\)\s*\{[^}]*inset 3px 0 0 var\(--action\)/,
    );
    expect(evaCss).toMatch(
      /:root\[data-theme='evangelion'\]\s+\.pinned-chat-item\s+\.pinned-drag-handle:hover:not\(:disabled\)\s*\{[^}]*background:\s*transparent\s*;[^}]*box-shadow:\s*none\s*;/,
    );
  });

  it('evidenzia il focus solo sulla pillola del compositore (mai attorno a .send), stila le menzioni attive e copre il changelog accordion in Evangelion', async () => {
    // Given: conversation.css e evangelion.css
    const conversationCss = await readStylesheetFile(
      'src/styles/conversation.css',
    );
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    // When: si estraggono le regole focus di .composer, .send, .mention-suggestion-item e .changelog-release-toggle
    const composerFocusWithin = extractRuleBody(
      conversationCss,
      /\n\.composer:focus-within\s*\{([^}]+)\}/,
    );
    const composerPillFocus = extractRuleBody(
      conversationCss,
      /\n\.composer:has\([^)]+\)::before\s*\{([^}]+)\}/,
    );
    const composerSendFocus = extractRuleBody(
      conversationCss,
      /\n\.composer\s*>\s*\.send:focus-visible\s*\{([^}]+)\}/,
    );
    const mentionSelected = extractRuleBody(
      conversationCss,
      /\.mention-suggestion-item\.selected,\s*\.mention-suggestion-item\[aria-selected='true'\]\s*\{([^}]+)\}/,
    );
    const evaComposerPillFocus = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.composer:has\([^)]+\)::before\s*\{([^}]+)\}/,
    );
    const evaMentionSelected = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.mention-suggestion-item\.selected,\s*:root\[data-theme='evangelion'\]\s+\.mention-suggestion-item\[aria-selected='true'\]\s*\{([^}]+)\}/,
    );
    const evaChangelogToggle = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.changelog-release-toggle\s*\{([^}]+)\}/,
    );

    // Then: .composer:focus-within rimuove l'outline esterno e l'anello focus evidenzia solo ::before (pillola) o .send separatamente
    expect(composerFocusWithin).toMatch(/outline:\s*none\s*;/);
    expect(composerPillFocus).toMatch(
      /outline:\s*2px solid var\(--focus\)\s*;/,
    );
    expect(composerPillFocus).toMatch(/outline-offset:\s*1px\s*;/);
    expect(composerSendFocus).toMatch(
      /outline:\s*2px solid var\(--focus\)\s*;/,
    );
    expect(evaComposerPillFocus).toMatch(/outline:\s*none\s*;/);
    expect(evaComposerPillFocus).toMatch(
      /border:\s*2px solid var\(--action\)\s*;/,
    );
    expect(evaComposerPillFocus).toMatch(/box-shadow:\s*var\(--eva-glow\)\s*;/);

    // Then: la voce menzione selezionata da tastiera ha evidenziazione chiara su tutti e 4 i temi
    expect(mentionSelected).toMatch(/background:/);
    expect(mentionSelected).toMatch(/inset 3px 0 0 var\(--action\)/);
    expect(evaMentionSelected).toMatch(/background:\s*var\(--sel\)\s*;/);
    expect(evaMentionSelected).toMatch(/color:\s*var\(--action\)\s*;/);

    // Then: l'accordion changelog in Evangelion è borderless a piena larghezza senza alterare metriche e colora l'icona in --muted/--action
    expect(evaChangelogToggle).toMatch(/border:\s*0\s*;/);
    expect(evaChangelogToggle).toMatch(/background:\s*transparent\s*;/);
    expect(evaChangelogToggle).not.toMatch(/(?:^|;)\s*(?:min-)?height:/);
    expect(evaChangelogToggle).not.toMatch(/(?:^|;)\s*padding/);
    expect(evaCss).toMatch(
      /:root\[data-theme='evangelion'\]\s+\.changelog-release-toggle-icon\s*\{[^}]*color:\s*var\(--muted\)\s*;/,
    );
    expect(evaCss).toMatch(
      /:root\[data-theme='evangelion'\]\s+\.changelog-release-toggle\[aria-expanded='true'\]\s+\.changelog-release-toggle-icon\s*\{[^}]*color:\s*var\(--action\)\s*;/,
    );
  });

  it('garantisce contrasto WCAG AA (>= 4.5:1) su pulsanti primary/hover e @ menzioni in tutti i temi e rimuove .changelog-github-link morto', async () => {
    // Given: tokens.css, base.css, conversation.css e evangelion.css
    const tokensCss = await readStylesheetFile('src/styles/tokens.css');
    const baseCss = await readStylesheetFile('src/styles/base.css');
    const conversationCss = await readStylesheetFile(
      'src/styles/conversation.css',
    );
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    const parseHex = (hex: string): readonly [number, number, number] => {
      const clean = hex.trim().replace(/^#/, '');
      return [
        parseInt(clean.slice(0, 2), 16),
        parseInt(clean.slice(2, 4), 16),
        parseInt(clean.slice(4, 6), 16),
      ];
    };
    const mixRgb = (
      a: readonly [number, number, number],
      b: readonly [number, number, number],
      weightA: number,
    ): readonly [number, number, number] => [
      Math.round(a[0] * weightA + b[0] * (1 - weightA)),
      Math.round(a[1] * weightA + b[1] * (1 - weightA)),
      Math.round(a[2] * weightA + b[2] * (1 - weightA)),
    ];
    const luminance = ([r, g, b]: readonly [
      number,
      number,
      number,
    ]): number => {
      const channel = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const contrastRatio = (
      fg: readonly [number, number, number],
      bg: readonly [number, number, number],
    ): number => {
      const l1 = luminance(fg);
      const l2 = luminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const readToken = (block: string, token: string): string => {
      const match = block.match(
        new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})\\s*;`),
      );
      expect(match, `Token ${token} mancante`).not.toBeNull();
      return match?.[1] ?? '#000000';
    };

    // When: si estraggono i token colore dei 4 temi e le regole primary:hover e .mention-suggestion-at
    const themeBlocks = [
      {
        name: 'light',
        block: extractRuleBody(tokensCss, /:root\s*\{([^}]+)\}/),
      },
      {
        name: 'dark',
        block: extractRuleBody(
          tokensCss,
          /:root\[data-theme='dark'\]\s*\{([^}]+)\}/,
        ),
      },
      {
        name: 'retro',
        block: extractRuleBody(
          tokensCss,
          /:root\[data-theme='retro'\]\s*\{([^}]+)\}/,
        ),
      },
      {
        name: 'evangelion',
        block: extractRuleBody(
          tokensCss,
          /:root\[data-theme='evangelion'\]\s*\{([^}]+)\}/,
        ),
      },
    ] as const;

    const primaryHoverBlock = extractRuleBody(
      baseCss,
      /:where\(\.ui-button\[data-variant='primary'\]:hover\)\s*\{([^}]+)\}/,
    );
    const mentionAtBlock = extractRuleBody(
      conversationCss,
      /\n\.mention-suggestion-at\s*\{([^}]+)\}/,
    );
    const evaMentionAtBlock = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.mention-suggestion-at\s*\{([^}]+)\}/,
    );

    // Then: tutti e 4 i temi soddisfano WCAG AA (>= 4.5:1) su --action, --action-hover e @ menzioni (default e selezionate)
    for (const { block, name } of themeBlocks) {
      const action = parseHex(readToken(block, '--action'));
      const actionHover = parseHex(readToken(block, '--action-hover'));
      const onAction = parseHex(readToken(block, '--on-action'));
      const surface = parseHex(readToken(block, '--surface'));
      const sel = parseHex(readToken(block, '--sel'));
      const danger = parseHex(readToken(block, '--danger'));

      expect(
        contrastRatio(onAction, action),
        `${name} primary rest contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(onAction, actionHover),
        `${name} primary hover contrast`,
      ).toBeGreaterThanOrEqual(4.5);

      const mentionAt = name === 'evangelion' ? action : danger;
      const selectedBg =
        name === 'evangelion' ? sel : mixRgb(action, sel, 0.12);
      expect(
        contrastRatio(mentionAt, surface),
        `${name} .mention-suggestion-at default contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(mentionAt, selectedBg),
        `${name} .mention-suggestion-at selected contrast`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // Then: :hover del pulsante primary usa --action-hover senza degradare il contrasto con opacity: 0.9
    expect(primaryHoverBlock).not.toMatch(/opacity:/);
    expect(primaryHoverBlock).toMatch(
      /background:\s*var\(--action-hover,\s*var\(--action\)\)\s*;/,
    );
    expect(primaryHoverBlock).toMatch(
      /border-color:\s*var\(--action-hover,\s*var\(--action\)\)\s*;/,
    );

    // Then: .mention-suggestion-at usa --danger su light/dark/retro e preserva --action in Evangelion
    expect(mentionAtBlock).toMatch(/color:\s*var\(--danger\)\s*;/);
    expect(evaMentionAtBlock).toMatch(/color:\s*var\(--action\)\s*;/);

    // Then: il selettore morto .changelog-github-link è rimosso da base.css e evangelion.css
    expect(baseCss).not.toContain('.changelog-github-link');
    expect(evaCss).not.toContain('.changelog-github-link');
  });

  it('mantiene altezza fissa 48px sul banner dei messaggi fissati (.pinned-message-banner) su tutti e 4 i temi con offset Vetro Satinato', async () => {
    // Given: conversation.css, glass.css ed evangelion.css
    const conversationCss = await readStylesheetFile(
      'src/styles/conversation.css',
    );
    const glassCss = await readStylesheetFile('src/styles/glass.css');
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    // When: si estraggono le regole di .pinned-message-banner e gli override glass/evangelion
    const bannerBlock = extractRuleBody(
      conversationCss,
      /\n\.pinned-message-banner\s*\{([^}]+)\}/,
    );
    const labelBlock = extractRuleBody(
      conversationCss,
      /\n\.pinned-banner-label\s*\{([^}]+)\}/,
    );
    const evaBannerBlock = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.pinned-message-banner\s*\{([^}]+)\}/,
    );

    // Then: altezza esplicita 48px, box-sizing border-box, line-height esplicito in px sul label scalato --ui
    expect(bannerBlock).toMatch(/height:\s*48px\s*;/);
    expect(bannerBlock).toMatch(/min-height:\s*48px\s*;/);
    expect(bannerBlock).toMatch(/box-sizing:\s*border-box\s*;/);
    expect(labelBlock).toContain('calc(12px * var(--ui))/16px');

    // Then: Evangelion non altera altezza o padding del banner fissato
    expect(evaBannerBlock).not.toMatch(/(?:^|;)\s*(?:min-)?height:/);
    expect(evaBannerBlock).not.toMatch(/(?:^|;)\s*padding/);
    expect(evaBannerBlock).toMatch(
      /box-shadow:\s*inset 3px 0 0 var\(--action\)/,
    );

    // Then: Vetro Satinato posiziona .pinned-message-banner sotto l'intestazione 64px e azzera il margine su .chat-search-bar adiacente
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.pinned-message-banner,\s*:root\[data-surface='glass'\]\s+\.chat-search-bar/,
    );
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.pinned-message-banner\s*\+\s*\.chat-search-bar\s*\{\s*margin-top:\s*0\s*;\s*\}/,
    );
  });

  it('mantiene zero layout shift su tutti e 4 i temi per Chat archiviate (.archived-chats-strip, .archived-pull-slot, .archived-settings-bar) e SiblingCallBanner', async () => {
    // Given: tokens.css, shell.css, calls.css ed evangelion.css
    const tokensCss = await readStylesheetFile('src/styles/tokens.css');
    const shellCss = await readStylesheetFile('src/styles/shell.css');
    const callsCss = await readStylesheetFile('src/styles/calls.css');
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    // When: si estraggono i token e le regole dei nuovi componenti archivio e chiamata multi-dispositivo
    const rootTokens = extractRuleBody(tokensCss, /:root\s*\{([^}]+)\}/);
    const archiveStrip = extractRuleBody(
      shellCss,
      /\n\.archived-chats-strip\s*\{([^}]+)\}/,
    );
    const archivePullSlot = extractRuleBody(
      shellCss,
      /\n\.archived-pull-slot\s*\{([^}]+)\}/,
    );
    const siblingBanner = extractRuleBody(
      callsCss,
      /\n\.sibling-call-banner\s*\{([^}]+)\}/,
    );
    const siblingText = extractRuleBody(
      callsCss,
      /\n\.sibling-call-text\s*\{([^}]+)\}/,
    );
    const evaArchiveStrip = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.archived-chats-strip\s*\{([^}]+)\}/,
    );
    const evaArchiveAvatar = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.contact\s+\.avatar\.archive-avatar\s*\{([^}]+)\}/,
    );
    const evaArchiveSettings = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.archived-settings-bar\s*\{([^}]+)\}/,
    );

    // Then: --archive-pull-height è definita in tokens.css; la strip ha altezza fissa 36px e line-height esplicito in px
    expect(rootTokens).toMatch(/--archive-pull-height:\s*0px\s*;/);
    expect(archiveStrip).toMatch(/height:\s*36px\s*;/);
    expect(archiveStrip).toMatch(/min-height:\s*36px\s*;/);
    expect(archiveStrip).toContain('calc(13px * var(--ui))/18px');

    // Then: .archived-pull-slot usa la custom property definita, line-height esplicito in px e anima solo con prefers-reduced-motion: no-preference
    expect(archivePullSlot).toMatch(
      /height:\s*var\(--archive-pull-height,\s*0px\)\s*;/,
    );
    expect(archivePullSlot).toContain('calc(13px * var(--ui))/18px');
    expect(archivePullSlot).not.toMatch(/transition:/);
    expect(shellCss).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{[\s\S]*\.archived-pull-slot:not\(\[data-pulling='true'\]\)\s*\{\s*transition:\s*height 180ms ease-out\s*;/,
    );

    // Then: SiblingCallBanner mantiene min-height 48px, line-height px e stile Evangelion senza slittamenti
    expect(siblingBanner).toMatch(/min-height:\s*48px\s*;/);
    expect(siblingText).toContain('calc(13px * var(--ui))/18px');
    expect(callsCss).toMatch(
      /:root\[data-theme='evangelion'\]\s+\.sibling-call-banner\b/,
    );

    // Then: Evangelion copre archivio senza alterare altezze, padding, border-radius o backdrop-filter
    for (const block of [
      evaArchiveStrip,
      evaArchiveAvatar,
      evaArchiveSettings,
    ]) {
      expect(block).not.toMatch(/(?:^|;)\s*(?:min-)?height:/);
      expect(block).not.toMatch(/(?:^|;)\s*padding/);
      expect(block).not.toMatch(/border-radius/);
      expect(block).not.toMatch(/backdrop-filter/);
    }
  });

  it('stila l indicatore compatto di trasferimento (.transfer-status-popover) con ponte hover, line-height px, vetro satinato (+ .call-tile-context-menu), Evangelion e accessibilità (#32, #34)', async () => {
    // Given: i fogli di stile modulari e il tema Evangelion
    const css = await loadIndexCss();
    const glassCss = await readStylesheetFile('src/styles/glass.css');
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    // When: si estraggono le regole di .transfer-status-indicator, popover, ponte ::after, testo, annulla, reduced-motion e forced-colors
    const indicatorBlock = extractRuleBody(
      css,
      /\n\.transfer-status-indicator\s*\{([^}]+)\}/,
    );
    const popoverBlock = extractRuleBody(
      css,
      /\n\.transfer-status-popover\s*\{([^}]+)\}/,
    );
    const hoverBridgeBlock = extractRuleBody(
      css,
      /\n\.transfer-status-popover::after\s*\{([^}]+)\}/,
    );
    const textBlock = extractRuleBody(
      css,
      /\n\.transfer-status-text\s*\{([^}]+)\}/,
    );
    const cancelBlock = extractRuleBody(
      css,
      /\n\.transfer-status-cancel\s*\{([^}]+)\}/,
    );
    const evaPopoverBlock = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.transfer-status-popover\s*\{([^}]+)\}/,
    );
    const reducedMotionBlock =
      css.match(
        /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/,
      )?.[1] ?? '';
    const forcedColorsBlock =
      css.match(
        /@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/,
      )?.[1] ?? '';

    // Then: ancoraggio sopra il compositore senza coprire la chat, ponte hover ::after e line-height espliciti in px
    expect(indicatorBlock).toMatch(/position:\s*relative\s*;/);
    expect(indicatorBlock).toMatch(/height:\s*100%\s*;/);
    expect(indicatorBlock).toMatch(/display:\s*flex\s*;/);
    expect(indicatorBlock).toMatch(/align-items:\s*center\s*;/);

    expect(popoverBlock).toMatch(/position:\s*absolute\s*;/);
    expect(popoverBlock).toMatch(/bottom:\s*calc\(100%\s*\+\s*8px\)\s*;/);
    expect(popoverBlock).toMatch(/z-index:\s*25\s*;/);
    expect(popoverBlock).toMatch(/border-radius:\s*var\(--radius-panel\)\s*;/);
    expect(popoverBlock).toMatch(/background:\s*var\(--surface\)\s*;/);
    expect(popoverBlock).toMatch(/box-shadow:\s*var\(--overlay-shadow\)\s*;/);
    expect(popoverBlock).toMatch(/animation:\s*attachment-menu-enter\b/);

    expect(hoverBridgeBlock).toMatch(/content:\s*''\s*;/);
    expect(hoverBridgeBlock).toMatch(/position:\s*absolute\s*;/);
    expect(hoverBridgeBlock).toMatch(/top:\s*100%\s*;/);
    expect(hoverBridgeBlock).toMatch(/height:\s*12px\s*;/);

    expect(textBlock).toContain('calc(13px * var(--ui))/18px');
    expect(cancelBlock).toMatch(/height:\s*32px\s*;/);
    expect(cancelBlock).toMatch(/min-height:\s*32px\s*;/);
    expect(cancelBlock).toContain('calc(12px * var(--ui))/16px');

    // Then: Vetro Satinato copre .transfer-status-popover e .call-tile-context-menu, Evangelion non altera metriche né border-radius
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.transfer-status-popover\b/,
    );
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.call-tile-context-menu\b/,
    );
    expect(evaPopoverBlock).toMatch(/var\(--line-strong\)/);
    expect(evaPopoverBlock).toMatch(/var\(--surface-2\)/);
    expect(evaPopoverBlock).not.toMatch(/(?:^|;)\s*(?:min-)?height:/);
    expect(evaPopoverBlock).not.toMatch(/(?:^|;)\s*padding/);
    expect(evaPopoverBlock).not.toMatch(/border-radius/);
    expect(evaPopoverBlock).not.toMatch(/backdrop-filter/);

    // Then: prefers-reduced-motion disattiva l'animazione e forced-colors preserva bordi e contrasto anello
    expect(reducedMotionBlock).toMatch(
      /\.transfer-status-popover\s*\{[^}]*animation:\s*none\s*;/,
    );
    expect(forcedColorsBlock).toMatch(/\.transfer-status-popover\b/);
    expect(forcedColorsBlock).toMatch(/\.transfer-status-ring-arc\b/);
  });

  it('ancora .call-tile-context-menu dentro .call-stage, ordina fit-contain/fit-cover dopo screen-share e copre Evangelion, Glass e forced-colors (#34)', async () => {
    // Given: i fogli di stile calls.css e glass.css
    const callsCss = await readStylesheetFile('src/styles/calls.css');
    const glassCss = await readStylesheetFile('src/styles/glass.css');

    // When: si estraggono le regole di .call-stage, .call-tile-context-menu, .call-tile-context-menu-item, fit video e override dei temi
    const callStageBlock = extractRuleBody(
      callsCss,
      /\n\.call-stage\s*\{([^}]+)\}/,
    );
    const contextMenuBlock = extractRuleBody(
      callsCss,
      /\n\.call-tile-context-menu\s*\{([^}]+)\}/,
    );
    const contextMenuItemBlock = extractRuleBody(
      callsCss,
      /\n\.call-tile-context-menu-item\s*\{([^}]+)\}/,
    );
    const screenShareMatch = /\.call-video\.screen-share\s*\{([^}]+)\}/.exec(
      callsCss,
    );
    const fitContainMatch = /\.call-video\.fit-contain\s*\{([^}]+)\}/.exec(
      callsCss,
    );
    const fitCoverMatch = /\.call-video\.fit-cover\s*\{([^}]+)\}/.exec(
      callsCss,
    );
    expect(screenShareMatch).not.toBeNull();
    expect(fitContainMatch).not.toBeNull();
    expect(fitCoverMatch).not.toBeNull();

    const evaContextMenuBlock = extractRuleBody(
      callsCss,
      /:root\[data-theme='evangelion'\]\s+\.call-device-popover,\s*:root\[data-theme='evangelion'\]\s+\.call-volume-popover,\s*:root\[data-theme='evangelion'\]\s+\.call-tile-context-menu\s*\{([^}]+)\}/,
    );
    const callsForcedColorsBlock =
      callsCss.match(
        /@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/,
      )?.[1] ?? '';
    const glassReducedTransparencyBlock =
      glassCss.match(
        /@media\s*\(prefers-reduced-transparency:\s*reduce\)\s*\{([\s\S]*?)\n\}/,
      )?.[1] ?? '';
    const glassForcedColorsBlock =
      glassCss.match(
        /@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/,
      )?.[1] ?? '';

    // Then: .call-stage crea il contesto di posizionamento, .call-tile-context-menu è absolute con raggio tokenizzato e item con line-height px + --ui
    expect(callStageBlock).toMatch(/position:\s*relative\s*;/);
    expect(contextMenuBlock).toMatch(/position:\s*absolute\s*;/);
    expect(contextMenuBlock).toMatch(
      /border-radius:\s*var\(--radius-control\)\s*;/,
    );
    expect(contextMenuItemBlock).toMatch(/min-height:\s*40px\s*;/);
    expect(contextMenuItemBlock).toContain('calc(14px * var(--ui))/20px');

    // Then: .call-video.fit-contain e .call-video.fit-cover dichiarano l'object-fit esatto e compaiono DOPO .call-video.screen-share
    expect(fitContainMatch?.[1] ?? '').toMatch(/object-fit:\s*contain\s*;/);
    expect(fitContainMatch?.[1] ?? '').toMatch(/background:\s*#000000\s*;/i);
    expect(fitCoverMatch?.[1] ?? '').toMatch(/object-fit:\s*cover\s*;/);
    expect(screenShareMatch?.index ?? -1).toBeLessThan(
      fitContainMatch?.index ?? -1,
    );
    expect(screenShareMatch?.index ?? -1).toBeLessThan(
      fitCoverMatch?.index ?? -1,
    );

    // Then: Evangelion, Liquid Glass (+ reduced-transparency) e forced-colors coprono .call-tile-context-menu senza slittamenti
    expect(evaContextMenuBlock).toMatch(
      /border-color:\s*var\(--line-strong\)\s*;/,
    );
    expect(evaContextMenuBlock).toMatch(/background:\s*var\(--surface-2\)\s*;/);
    expect(evaContextMenuBlock).not.toMatch(/(?:^|;)\s*(?:min-)?height:/);
    expect(evaContextMenuBlock).not.toMatch(/(?:^|;)\s*padding/);
    expect(evaContextMenuBlock).not.toMatch(/border-radius/);
    expect(evaContextMenuBlock).not.toMatch(/backdrop-filter/);

    expect(callsForcedColorsBlock).toMatch(
      /\.call-tile-context-menu\s*\{[^}]*background:\s*Canvas\s*;[^}]*color:\s*CanvasText\s*;[^}]*border:\s*1px solid CanvasText\s*;/,
    );
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.call-tile-context-menu\b/,
    );
    expect(glassReducedTransparencyBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.call-tile-context-menu\b[\s\S]*backdrop-filter:\s*none\s*;/,
    );
    expect(glassReducedTransparencyBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.call-tile-context-menu\b[\s\S]*background:\s*var\(--surface\)\s*;/,
    );
    expect(glassForcedColorsBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.call-tile-context-menu\b[\s\S]*border:\s*1px solid ButtonText\s*;/,
    );
  });

  it('aggiorna solo border-color su .voice-player[data-state="error"] senza layout shift e con override alert Evangelion (#31)', async () => {
    // Given: il foglio di stile voice.css
    const voiceCss = await readStylesheetFile('src/styles/voice.css');

    // When: si estraggono la regola base .voice-player e gli stati errore (base, retro, Evangelion)
    const basePlayerBlock = extractRuleBody(
      voiceCss,
      /\n\.voice-player\s*\{([^}]+)\}/,
    );
    const errorPlayerBlock = extractRuleBody(
      voiceCss,
      /\n\.voice-player\[data-state='error'\]\s*\{([^}]+)\}/,
    );
    const retroErrorBlock = extractRuleBody(
      voiceCss,
      /:root\[data-theme='retro'\]\s+\.voice-player\[data-state='error'\]\s*\{([^}]+)\}/,
    );
    const evaErrorBlock = extractRuleBody(
      voiceCss,
      /:root\[data-theme='evangelion'\]\s+\.voice-player\[data-state='error'\][^{]*\{([^}]+)\}/,
    );
    const errorMessageBlock = extractRuleBody(
      voiceCss,
      /\n\.voice-player-error\s*\{([^}]+)\}/,
    );

    // Then: .voice-player riserva il bordo da 1px così lo stato error aggiorna solo border-color senza alterare border-width/padding/height
    expect(basePlayerBlock).toMatch(/border:\s*1px solid transparent\s*;/);
    expect(errorPlayerBlock).toMatch(/border-color:\s*[^;]*var\(--danger\)/);
    expect(retroErrorBlock).toMatch(/border-color:\s*var\(--danger\)\s*;/);
    expect(evaErrorBlock).toMatch(/border-color:\s*var\(--eva-alert\)\s*;/);
    expect(errorMessageBlock).toMatch(
      /font:\s*400 12px\/16px var\(--font-reading\)\s*;/,
    );

    for (const block of [errorPlayerBlock, retroErrorBlock, evaErrorBlock]) {
      expect(block).not.toMatch(/(?:^|;)\s*border(?:-width)?:/);
      expect(block).not.toMatch(/(?:^|;)\s*padding/);
      expect(block).not.toMatch(/(?:^|;)\s*(?:min-)?height:/);
    }
  });

  it('centra in sicurezza su iOS Safari tutti i banner fissi, impedisce sovrapposizioni in .incoming-call-banner e garantisce stato attivo inequivocabile sui controlli chiamata su tutti e 4 i temi', async () => {
    // Given: i fogli di stile overlays.css, shell.css, calls.css ed evangelion.css
    const overlaysCss = await readStylesheetFile('src/styles/overlays.css');
    const shellCss = await readStylesheetFile('src/styles/shell.css');
    const callsCss = await readStylesheetFile('src/styles/calls.css');
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    // When: si estraggono le regole dei banner fissi, modali, .incoming-call-banner, controlli chiamata e override Evangelion
    const toastBlock = extractRuleBody(overlaysCss, /\n\.toast\s*\{([^}]+)\}/);
    const modalDialogBlock = extractRuleBody(
      overlaysCss,
      /\n\.app-modal-dialog\s*\{([^}]+)\}/,
    );
    const photoFeedbackSlotBlock = extractRuleBody(
      overlaysCss,
      /\n\.photo-viewer-feedback-slot\s*\{([^}]+)\}/,
    );
    const mobileOverlaysBlock =
      overlaysCss.match(
        /@media\s*\(max-width:\s*720px\)\s*\{([\s\S]*?)\n\}/,
      )?.[1] ?? '';
    const mobileToastBlock = extractRuleBody(
      mobileOverlaysBlock,
      /\.toast\s*\{([^}]+)\}/,
    );
    const globalCallBannersBlock = extractRuleBody(
      shellCss,
      /\.app-shell\s*>\s*\.mini-call-bar,\s*\.app-shell\s*>\s*\.sibling-call-banner\.is-global\s*\{([^}]+)\}/,
    );
    const incomingBannerBlock = extractRuleBody(
      callsCss,
      /\n\.incoming-call-banner\s*\{([^}]+)\}/,
    );
    const incomingInfoBlock = extractRuleBody(
      callsCss,
      /\n\.incoming-call-info\s*\{([^}]+)\}/,
    );
    const incomingMetaBlock = extractRuleBody(
      callsCss,
      /\n\.incoming-call-meta\s*\{([^}]+)\}/,
    );
    const incomingSubtitleBlock = extractRuleBody(
      callsCss,
      /\n\.incoming-call-subtitle\s*\{([^}]+)\}/,
    );
    const incomingActionsBlock = extractRuleBody(
      callsCss,
      /\n\.incoming-call-actions\s*\{([^}]+)\}/,
    );
    const audioUnlockBlock = extractRuleBody(
      callsCss,
      /\n\.call-audio-unlock-banner\s*\{([^}]+)\}/,
    );
    const callControlActiveBlock = extractRuleBody(
      callsCss,
      /\n\.call-control-button\.is-active\s*\{([^}]+)\}/,
    );
    const darkCallActiveBlock = extractRuleBody(
      callsCss,
      /:root\[data-theme='dark'\]\s+\.call-control-button\.is-active,[^{]*\{([^}]+)\}/,
    );
    const retroCallActiveBlock = extractRuleBody(
      callsCss,
      /:root\[data-theme='retro'\]\s+\.call-control-button\.is-active,[^{]*\{([^}]+)\}/,
    );

    // Then: Bug 1 — toast, modali, feedback foto, incoming-call-banner, mini-call-bar, sibling-call-banner globale e audio-unlock centrano con left/right 0 + margin: 0 auto
    for (const block of [
      toastBlock,
      modalDialogBlock,
      photoFeedbackSlotBlock,
      globalCallBannersBlock,
      incomingBannerBlock,
      audioUnlockBlock,
    ]) {
      expect(block).toMatch(/left:\s*0\s*;/);
      expect(block).toMatch(/right:\s*0\s*;/);
      expect(block).toMatch(/margin:\s*0 auto\s*;/);
      expect(block).not.toMatch(/left:\s*50%/);
      expect(block).not.toMatch(/translateX\(-50%\)/);
      expect(block).not.toMatch(/translate:\s*-50%/);
    }
    expect(toastBlock).toMatch(/width:\s*fit-content\s*;/);
    expect(toastBlock).toMatch(/min-width:\s*0\s*;/);
    expect(toastBlock).toMatch(/overflow-wrap:\s*anywhere\s*;/);
    expect(mobileToastBlock).toMatch(/max-width:\s*calc\(100vw - 24px\)\s*;/);
    expect(mobileToastBlock).toMatch(/padding:\s*10px 14px\s*;/);

    // Then: Bug 3 — .incoming-call-banner evita la compressione del testo chiamante e garantisce wrap pulito e leggibilità
    expect(incomingBannerBlock).toMatch(
      /width:\s*min\(560px,\s*calc\(100vw - 24px\)\)\s*;/,
    );
    expect(incomingBannerBlock).toMatch(/box-sizing:\s*border-box\s*;/);
    expect(incomingInfoBlock).toMatch(/flex:\s*1 1 200px\s*;/);
    expect(incomingInfoBlock).toMatch(/min-width:\s*0\s*;/);
    expect(incomingInfoBlock).toMatch(/overflow:\s*hidden\s*;/);
    expect(incomingMetaBlock).toMatch(/flex:\s*1\s*;/);
    expect(incomingMetaBlock).toMatch(/min-width:\s*0\s*;/);
    expect(incomingSubtitleBlock).toMatch(/color:\s*var\(--text\)\s*;/);
    expect(incomingSubtitleBlock).toMatch(/opacity:\s*0\.85\s*;/);
    expect(incomingActionsBlock).toMatch(/flex-wrap:\s*wrap\s*;/);

    // Then: Bug 5b — i controlli chiamata attivi usano riempimenti pieni ad alto contrasto in light, dark e retro
    expect(callControlActiveBlock).toMatch(/background:\s*#1f736c\s*;/i);
    expect(callControlActiveBlock).toMatch(/color:\s*#ffffff\s*;/i);
    expect(darkCallActiveBlock).toMatch(/background:\s*#4fb0a7\s*;/i);
    expect(darkCallActiveBlock).toMatch(/color:\s*#0e1d1c\s*;/i);
    expect(retroCallActiveBlock).toMatch(/background:\s*var\(--secure\)\s*;/);
    expect(retroCallActiveBlock).toMatch(/color:\s*var\(--field-ink-2\)\s*;/);

    // Then: Bug 3 & 5b in Evangelion — override alta specificità DOPO .ui-button[data-variant='secondary'] e [role='alertdialog'] isolato
    const evaSecondaryIdx = evaCss.indexOf(
      ":root[data-theme='evangelion'] .ui-button[data-variant='secondary']",
    );
    const evaPrimaryIdx = evaCss.indexOf(
      ":root[data-theme='evangelion'] .ui-button[data-variant='primary']:not(.send)",
    );
    const evaCallActiveIdx = evaCss.indexOf(
      ":root[data-theme='evangelion'] .ui-button.call-control-button.is-active",
    );
    const evaCallOffIdx = evaCss.indexOf(
      ":root[data-theme='evangelion'] .ui-button.call-control-button.is-off",
    );
    const evaIncomingAcceptIdx = evaCss.indexOf('.incoming-call-accept');
    expect(evaSecondaryIdx).toBeGreaterThan(-1);
    expect(evaPrimaryIdx).toBeGreaterThan(-1);
    expect(evaCallActiveIdx).toBeGreaterThan(evaSecondaryIdx);
    expect(evaCallOffIdx).toBeGreaterThan(evaSecondaryIdx);
    expect(evaIncomingAcceptIdx).toBeGreaterThan(evaPrimaryIdx);

    const evaCallActiveBlock = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.ui-button\.call-control-button\.is-active\s*\{([^}]+)\}/,
    );
    const evaCallOffBlock = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.ui-button\.call-control-button\.is-off\s*\{([^}]+)\}/,
    );
    expect(evaCallActiveBlock).toMatch(/background:\s*var\(--secure\)\s*;/);
    expect(evaCallActiveBlock).toMatch(/color:\s*var\(--on-action\)\s*;/);
    expect(evaCallOffBlock).toMatch(/border-color:\s*var\(--eva-alert\)\s*;/);
    expect(evaCallOffBlock).toMatch(/color:\s*var\(--danger\)\s*;/);

    expect(evaCss).toMatch(
      /:root\[data-theme='evangelion'\]\s+\[role='alertdialog'\]:not\(\.incoming-call-banner\)\s*\{/,
    );
    expect(evaCss).not.toMatch(
      /:root\[data-theme='evangelion'\]\s+\[role='alertdialog'\]\s*\{/,
    );
    const evaIncomingBannerBlock = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.incoming-call-banner\s*\{([^}]+)\}/,
    );
    expect(evaIncomingBannerBlock).not.toMatch(/padding-top:/);
    expect(evaIncomingBannerBlock).not.toMatch(/repeating-linear-gradient/);
  });

  it('ancora la dock foto flottante (.album-preview / .album-dock) con z-index sotto i popover del compositore, metriche fisse px, fisarmonica CSS Grid, Vetro Satinato, Evangelion e accessibilità', async () => {
    // Given: i fogli di stile conversation.css, glass.css, overlays.css ed evangelion.css
    const conversationCss = await readStylesheetFile(
      'src/styles/conversation.css',
    );
    const glassCss = await readStylesheetFile('src/styles/glass.css');
    const overlaysCss = await readStylesheetFile('src/styles/overlays.css');
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    const extractBalancedBlock = (
      css: string,
      headerPattern: RegExp,
    ): string => {
      const match = headerPattern.exec(css);
      expect(
        match,
        `Expected CSS block matching ${headerPattern}`,
      ).not.toBeNull();
      const openIndex = (match?.index ?? 0) + (match?.[0].length ?? 0) - 1;
      let depth = 0;
      for (let index = openIndex; index < css.length; index += 1) {
        const ch = css[index];
        if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            return css.slice(openIndex + 1, index);
          }
        }
      }
      throw new Error(`Unclosed CSS block for ${headerPattern}`);
    };

    // When: si estraggono le regole della dock foto flottante, dello z-index del compositore e delle varianti di tema/accessibilità
    const conversationComposerBlock = extractRuleBody(
      conversationCss,
      /\n\.conversation-composer\s*\{([^}]+)\}/,
    );
    const albumPreviewBlock = extractRuleBody(
      conversationCss,
      /\n\.album-preview\s*\{([^}]+)\}/,
    );
    const photoDropzoneBlock = extractRuleBody(
      conversationCss,
      /\n\.photo-dropzone\s*\{([^}]+)\}/,
    );
    const albumDockBlock = extractRuleBody(
      conversationCss,
      /\n\.album-dock\s*\{([^}]+)\}/,
    );
    const albumDockCollapsedBlock = extractRuleBody(
      conversationCss,
      /\n\.album-preview\[data-collapsed='true'\]\s+\.album-dock\s*\{([^}]+)\}/,
    );
    const albumDockHeaderBlock = extractRuleBody(
      conversationCss,
      /\n\.album-dock-header\s*\{([^}]+)\}/,
    );
    const albumDockHeaderCollapsedBlock = extractRuleBody(
      conversationCss,
      /\n\.album-preview\[data-collapsed='true'\]\s+\.album-dock-header\s*\{([^}]+)\}/,
    );
    const albumDockCountBlock = extractRuleBody(
      conversationCss,
      /\n\.album-dock-count\s*\{([^}]+)\}/,
    );
    const albumDockStatusBlock = extractRuleBody(
      conversationCss,
      /\n\.album-dock-status-text\s*\{([^}]+)\}/,
    );
    const albumDockActionBlock = extractRuleBody(
      conversationCss,
      /\n\.album-dock-action\s*\{([^}]+)\}/,
    );
    const collapsedProgressTrackBlock = extractRuleBody(
      conversationCss,
      /\n\.album-preview\[data-collapsed='true'\]\s+\.album-dock-progress-track\s*\{([^}]+)\}/,
    );
    const progressSweepBlock = extractBalancedBlock(
      conversationCss,
      /@keyframes\s+album-dock-progress-sweep\s*\{/,
    );
    const bodyWrapBlock = extractRuleBody(
      conversationCss,
      /\n\.album-dock-body-wrap\s*\{([^}]+)\}/,
    );
    const bodyWrapCollapsedBlock = extractRuleBody(
      conversationCss,
      /\n\.album-preview\[data-collapsed='true'\]\s+\.album-dock-body-wrap\s*\{([^}]+)\}/,
    );
    const albumContainerCompactBlock = extractBalancedBlock(
      conversationCss,
      /@container\s*\(max-width:\s*520px\)\s*\{/,
    );
    const conversationIntermediateBlock = extractBalancedBlock(
      conversationCss,
      /@media\s*\(min-width:\s*721px\)\s+and\s*\(max-width:\s*1120px\)\s*\{/,
    );
    const conversationMobileBlock = extractBalancedBlock(
      conversationCss,
      /@media\s*\(max-width:\s*720px\)\s*\{/,
    );
    const conversationCoarseBlock = extractBalancedBlock(
      conversationCss,
      /@media\s*\(pointer:\s*coarse\)\s*\{/,
    );
    const noPreferenceMotionBlock = extractBalancedBlock(
      conversationCss,
      /@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{/,
    );

    const glassAlbumDockBlock = extractRuleBody(
      glassCss,
      /:root\[data-surface='glass'\]\s+\.album-dock\s*\{([^}]+)\}/,
    );
    const glassIntermediateBlock = extractBalancedBlock(
      glassCss,
      /@media\s*\(min-width:\s*721px\)\s+and\s*\(max-width:\s*1120px\)\s*\{/,
    );
    const glassMobileBlock = extractBalancedBlock(
      glassCss,
      /@media\s*\(max-width:\s*720px\)\s*\{/,
    );
    const glassReducedTransparencyBlock = extractBalancedBlock(
      glassCss,
      /@media\s*\(prefers-reduced-transparency:\s*reduce\)\s*\{/,
    );
    const glassForcedColorsBlock = extractBalancedBlock(
      glassCss,
      /@media\s*\(forced-colors:\s*active\)\s*\{/,
    );

    const evaAlbumDockBlock = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.album-dock\s*\{([^}]+)\}/,
    );
    const evaAlbumRules = [...evaCss.matchAll(/([^{}]+)\{([^{}]+)\}/g)]
      .map(match => ({
        selector: match[1].trim(),
        body: match[2],
      }))
      .filter(rule =>
        /\.album-(?:dock|preview|thumb|add-more)\b/.test(rule.selector),
      );

    const overlaysReducedMotionBlock = extractBalancedBlock(
      overlaysCss,
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{/,
    );
    const overlaysForcedColorsBlock = extractBalancedBlock(
      overlaysCss,
      /@media\s*\(forced-colors:\s*active\)\s*\{/,
    );

    // Then: .conversation-composer ha z-index: 6, .album-preview fluttua sopra il compositore senza rubare eventi e .photo-dropzone resta sopra (z-index: 2)
    expect(conversationComposerBlock).toMatch(/z-index:\s*6\s*;/);
    expect(albumPreviewBlock).toMatch(/position:\s*absolute\s*;/);
    expect(albumPreviewBlock).toMatch(/bottom:\s*calc\(100%\s*\+\s*8px\)\s*;/);
    expect(albumPreviewBlock).toMatch(/z-index:\s*1\s*;/);
    expect(albumPreviewBlock).toMatch(/pointer-events:\s*none\s*;/);
    expect(albumPreviewBlock).toMatch(/container-type:\s*inline-size\s*;/);

    expect(photoDropzoneBlock).toMatch(/position:\s*relative\s*;/);
    expect(photoDropzoneBlock).toMatch(/z-index:\s*2\s*;/);

    // Then: .album-dock e .album-dock-header usano metriche fisse in px, border-radius interno, :has() hover/focus-visible e voce UI calc(14px * var(--ui))/18px
    expect(albumDockBlock).toMatch(/pointer-events:\s*auto\s*;/);
    expect(albumDockBlock).toMatch(
      /border-radius:\s*var\(--radius-panel\)\s*;/,
    );
    expect(albumDockCollapsedBlock).toMatch(
      /max-width:\s*min\(280px,\s*calc\(100%\s*-\s*60px\)\)\s*;/,
    );
    expect(albumDockHeaderBlock).toMatch(/height:\s*36px\s*;/);
    expect(albumDockHeaderBlock).toMatch(/min-height:\s*36px\s*;/);
    expect(albumDockHeaderBlock).toMatch(
      /border-radius:\s*max\(0px,\s*calc\(var\(--radius-panel\)\s*-\s*1px\)\)/,
    );
    expect(albumDockHeaderCollapsedBlock).toMatch(
      /border-radius:\s*max\(0px,\s*calc\(min\(19px,\s*var\(--radius-panel\)\)\s*-\s*1px\)\)\s*;/,
    );
    expect(conversationCss).toMatch(
      /\.album-dock-header:has\(\.album-dock-toggle:hover\)[^{}]*\{[^}]*background:\s*var\(--hover\)\s*;/,
    );
    expect(conversationCss).toMatch(
      /\.album-dock-header:has\(\.album-dock-toggle:focus-visible\)[^{}]*\{[^}]*outline:\s*2px solid var\(--focus\)\s*;/,
    );
    expect(albumDockCountBlock).toContain('calc(14px * var(--ui))/18px');
    expect(albumDockStatusBlock).toContain('calc(14px * var(--ui))/18px');
    expect(albumDockActionBlock).toMatch(/height:\s*36px\s*;/);
    expect(albumDockActionBlock).toMatch(/min-height:\s*36px\s*;/);
    expect(albumDockActionBlock).toContain('calc(14px * var(--ui))/18px');

    // Then: la barra di progresso collassata rispetta gli inset arrotondati e lo sweep resta entro [-35%, 100%]
    expect(collapsedProgressTrackBlock).toMatch(
      /left:\s*max\(10px,\s*min\(18px,\s*var\(--radius-panel\)\)\)\s*;/,
    );
    expect(collapsedProgressTrackBlock).toMatch(
      /right:\s*max\(10px,\s*min\(18px,\s*var\(--radius-panel\)\)\)\s*;/,
    );
    const sweepTranslateValues = [
      ...progressSweepBlock.matchAll(/translateX\((-?\d+(?:\.\d+)?)%\)/g),
    ].map(match => Number(match[1]));
    expect(sweepTranslateValues).toEqual([-35, 35, 100]);
    for (const value of sweepTranslateValues) {
      expect(value).toBeGreaterThanOrEqual(-35);
      expect(value).toBeLessThanOrEqual(100);
    }

    // Then: fisarmonica CSS Grid con overflow: hidden, raggi inferiori interni e transizioni protette da no-preference
    expect(bodyWrapBlock).toMatch(/display:\s*grid\s*;/);
    expect(bodyWrapBlock).toMatch(/grid-template-rows:\s*1fr\s*;/);
    expect(bodyWrapBlock).toMatch(/overflow:\s*hidden\s*;/);
    expect(bodyWrapBlock).toMatch(
      /border-radius:\s*0 0 max\(0px,\s*calc\(var\(--radius-panel\)\s*-\s*1px\)\)/,
    );
    expect(conversationCss).toMatch(
      /\.album-dock-action-label[^{}]*\{[^}]*display:\s*block\s*;[^}]*min-width:\s*0\s*;[^}]*overflow:\s*hidden\s*;[^}]*text-overflow:\s*ellipsis\s*;/,
    );
    expect(conversationCss).toMatch(
      /\.album-add-more:focus-visible[^{}]*\{[^}]*outline-offset:\s*-2px\s*;/,
    );
    expect(conversationCss).toMatch(
      /\.album-preview-list:focus-visible[^{}]*\{[^}]*outline-offset:\s*-2px\s*;/,
    );
    expect(conversationCss).toMatch(
      /\.album-thumb-remove:focus-visible\s+\.album-thumb-remove-badge[^{}]*\{[^}]*outline:\s*2px solid var\(--focus\)\s*;/,
    );
    expect(bodyWrapCollapsedBlock).toMatch(/grid-template-rows:\s*0fr\s*;/);
    expect(noPreferenceMotionBlock).toMatch(
      /\.album-dock-body-wrap[^{}]*\{[^}]*transition:\s*grid-template-rows\b/,
    );
    expect(noPreferenceMotionBlock).toMatch(
      /\.album-dock(?![-\w])[^{}]*\{[^}]*transition:[^}]*max-width\b/,
    );
    expect(noPreferenceMotionBlock).toMatch(
      /\.album-dock-header(?![-\w])[^{}]*\{[^}]*transition:[^}]*border-radius\b/,
    );
    expect(noPreferenceMotionBlock).toMatch(
      /(?:^|[\s,}])\.messages(?![-\w])[^{}]*\{[^}]*transition:[^}]*padding-bottom\b/,
    );

    // Then: clearance dinamico su .messages in conversation.css e glass.css (desktop e mobile) per entrambi gli stati collassato/espanso
    expect(conversationCss).toMatch(
      /\.conversation:has\(\.album-preview\[data-collapsed='true'\]\)\s*>\s*\.messages-area\s*>\s*\.messages[^{}]*\{[^}]*padding-bottom:\s*52px\s*;/,
    );
    expect(conversationCss).toMatch(
      /\.conversation:has\(\.album-preview\[data-collapsed='false'\]\)\s*>\s*\.messages-area\s*>\s*\.messages[^{}]*\{[^}]*padding-bottom:\s*140px\s*;/,
    );
    expect(conversationIntermediateBlock).toMatch(
      /\.conversation:has\(\.album-preview\[data-collapsed='false'\]\)\s*>\s*\.messages-area\s*>\s*\.messages[^{}]*\{[^}]*padding-bottom:\s*176px\s*;/,
    );
    expect(conversationMobileBlock).toMatch(
      /\.conversation:has\(\.album-preview\[data-collapsed='true'\]\)\s*>\s*\.messages-area\s*>\s*\.messages[^{}]*\{[^}]*padding-bottom:\s*52px\s*;/,
    );
    expect(conversationMobileBlock).toMatch(
      /\.conversation:has\(\.album-preview\[data-collapsed='false'\]\)\s*>\s*\.messages-area\s*>\s*\.messages[^{}]*\{[^}]*padding-bottom:\s*180px\s*;/,
    );
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.conversation:has\(\.album-preview\[data-collapsed='true'\]\)\s*>\s*\.messages-area\s*>\s*\.messages[^{}]*\{[^}]*padding-bottom:\s*144px\s*;/,
    );
    expect(glassCss).toMatch(
      /:root\[data-surface='glass'\]\s+\.conversation:has\(\.album-preview\[data-collapsed='false'\]\)\s*>\s*\.messages-area\s*>\s*\.messages[^{}]*\{[^}]*padding-bottom:\s*228px\s*;/,
    );
    expect(glassIntermediateBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.conversation:has\(\.album-preview\[data-collapsed='false'\]\)\s*>\s*\.messages-area\s*>\s*\.messages[^{}]*\{[^}]*padding-bottom:\s*264px\s*;/,
    );
    expect(glassMobileBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.conversation:has\(\.album-preview\[data-collapsed='true'\]\)\s*>\s*\.messages-area\s*>\s*\.messages[^{}]*\{[^}]*padding-bottom:\s*calc\(env\(safe-area-inset-bottom,\s*0px\)\s*\+\s*124px\)\s*;/,
    );
    expect(glassMobileBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.conversation:has\(\.album-preview\[data-collapsed='false'\]\)\s*>\s*\.messages-area\s*>\s*\.messages[^{}]*\{[^}]*padding-bottom:\s*calc\(env\(safe-area-inset-bottom,\s*0px\)\s*\+\s*244px\)\s*;/,
    );

    // Then: layout compatto @container (max-width: 520px) e target touch 44px in @media (pointer: coarse)
    expect(albumContainerCompactBlock).toMatch(
      /\.album-dock-content[^{}]*\{[^}]*flex-direction:\s*column\s*;/,
    );
    expect(albumContainerCompactBlock).toMatch(
      /\.album-preview\s+figure[^{}]*\{[^}]*width:\s*56px\s*;[^}]*height:\s*56px\s*;/,
    );
    expect(albumContainerCompactBlock).toMatch(
      /\.album-add-more[^{}]*\{[^}]*width:\s*56px\s*;[^}]*height:\s*56px\s*;/,
    );
    expect(albumContainerCompactBlock).toMatch(
      /\.album-dock-action[^{}]*\{[^}]*flex:\s*1 1 0\s*;/,
    );
    expect(conversationMobileBlock).toMatch(
      /\.album-thumb-remove(?![-\w])[^{}]*\{[^}]*width:\s*44px\s*;[^}]*min-width:\s*44px\s*;[^}]*height:\s*44px\s*;[^}]*min-height:\s*44px\s*;/,
    );
    expect(conversationMobileBlock).toMatch(
      /\.album-dock-action(?![-\w])[^{}]*\{[^}]*height:\s*44px\s*;[^}]*min-height:\s*44px\s*;/,
    );
    expect(conversationCoarseBlock).toMatch(
      /\.album-thumb-remove(?![-\w])[^{}]*\{[^}]*width:\s*44px\s*;[^}]*min-width:\s*44px\s*;[^}]*height:\s*44px\s*;[^}]*min-height:\s*44px\s*;/,
    );
    expect(conversationCoarseBlock).toMatch(
      /\.album-dock-action(?![-\w])[^{}]*\{[^}]*height:\s*44px\s*;[^}]*min-height:\s*44px\s*;/,
    );

    // Then: glass.css stila .album-dock (non .album-preview) con -webkit-backdrop-filter prima di backdrop-filter e fallback reduced-transparency + forced-colors
    expect(glassCss).not.toMatch(
      /:root\[data-surface='glass'\]\s+\.album-preview\b/,
    );
    const webkitBlurIdx = glassAlbumDockBlock.indexOf(
      '-webkit-backdrop-filter:',
    );
    const standardBlurIdx = glassAlbumDockBlock.search(
      /(?:^|[\s;])backdrop-filter:/,
    );
    expect(webkitBlurIdx).toBeGreaterThan(-1);
    expect(standardBlurIdx).toBeGreaterThan(webkitBlurIdx);

    expect(glassReducedTransparencyBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.album-dock(?![-\w])[^{}]*\{[^}]*backdrop-filter:\s*none\s*;/,
    );
    expect(glassReducedTransparencyBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.album-dock(?![-\w])[^{}]*\{[^}]*background:\s*var\(--surface\)\s*;/,
    );
    expect(glassReducedTransparencyBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.album-dock(?![-\w])[^{}]*\{[^}]*border-color:\s*var\(--line\)\s*;/,
    );
    expect(glassReducedTransparencyBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.album-dock-content(?![-\w])[^{}]*\{[^}]*border-top-color:\s*var\(--line\)\s*;/,
    );
    expect(glassForcedColorsBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.album-dock(?![-\w])[^{}]*\{[^}]*backdrop-filter:\s*none\s*;/,
    );
    expect(glassForcedColorsBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.album-dock(?![-\w])[^{}]*\{[^}]*border:\s*1px solid ButtonText\s*;/,
    );
    expect(glassForcedColorsBlock).toMatch(
      /:root\[data-surface='glass'\]\s+\.album-dock-content(?![-\w])[^{}]*\{[^}]*border-top-color:\s*ButtonText\s*;/,
    );

    // Then: Evangelion stila .album-dock con --line-strong e --surface-2 e NESSUNA regola .album-* altera height, min-height, padding, border-width, border-radius o backdrop-filter
    expect(evaAlbumDockBlock).toMatch(
      /border-color:\s*var\(--line-strong\)\s*;/,
    );
    expect(evaAlbumDockBlock).toMatch(/background:\s*var\(--surface-2\)\s*;/);
    expect(evaAlbumRules.length).toBeGreaterThan(0);
    for (const { body, selector } of evaAlbumRules) {
      expect(body, `Unexpected height override in ${selector}`).not.toMatch(
        /(?:^|[;\s])(?:min-)?height\s*:/,
      );
      expect(body, `Unexpected padding override in ${selector}`).not.toMatch(
        /(?:^|[;\s])padding(?:-[a-z]+)?\s*:/,
      );
      expect(
        body,
        `Unexpected border-width/shorthand override in ${selector}`,
      ).not.toMatch(
        /(?:^|[;\s])border(?:-(?:top|right|bottom|left))?(?:-width)?\s*:/,
      );
      expect(
        body,
        `Unexpected border-radius override in ${selector}`,
      ).not.toMatch(/border-radius\s*:/);
      expect(
        body,
        `Unexpected backdrop-filter override in ${selector}`,
      ).not.toMatch(/backdrop-filter\s*:/);
    }

    // Then: overlays.css disattiva transizioni/animazioni (inclusi .album-dock-header e .messages) con reduced-motion e preserva bordo, barra, focus/border-0 e active outline-offset in forced-colors
    expect(overlaysReducedMotionBlock).toMatch(
      /\.album-dock(?![-\w])[^{}]*\{[^}]*animation:\s*none\s*;[^}]*transition:\s*none\s*;/,
    );
    expect(overlaysReducedMotionBlock).toMatch(
      /\.album-dock-header(?![-\w])[^{}]*\{[^}]*transition:\s*none\s*;/,
    );
    expect(overlaysReducedMotionBlock).toMatch(
      /\.album-dock-body-wrap(?![-\w])[^{}]*\{[^}]*transition:\s*none\s*;/,
    );
    expect(overlaysReducedMotionBlock).toMatch(
      /(?:^|[\s,}])\.messages(?![-\w])[^{}]*\{[^}]*transition:\s*none\s*;/,
    );
    expect(overlaysForcedColorsBlock).toMatch(
      /\.album-dock(?![-\w])[^{}]*\{[^}]*border:\s*1px solid ButtonText\s*;/,
    );
    expect(overlaysForcedColorsBlock).toMatch(
      /\.album-dock-progress-fill(?![-\w])[^{}]*\{[^}]*background:\s*Highlight\s*;/,
    );
    expect(overlaysForcedColorsBlock).toMatch(
      /\.album-thumb-remove(?![-\w])[^{}]*\{[^}]*border:\s*0\s*;/,
    );
    expect(overlaysForcedColorsBlock).toMatch(
      /\.album-dock-toggle(?![-\w])[^{}]*\{[^}]*border:\s*0\s*;/,
    );
    expect(overlaysForcedColorsBlock).toMatch(
      /\.album-preview\s+figure\[data-sending-state='active'\]\s+img[^{}]*\{[^}]*outline:\s*2px solid Highlight\s*;/,
    );
    expect(overlaysForcedColorsBlock).toMatch(
      /\.album-preview\s+figure\[data-sending-state='active'\]\s+img[^{}]*\{[^}]*outline-offset:\s*-2px\s*;/,
    );
  });

  it('protegge .back-requests-badge e gli stati vuoti 5.2.0 (.conversation-list-empty, .conversation-welcome) da slittamenti tra i temi, duplicazione CTA e perdita di contrasto', async () => {
    // Given: i fogli di stile shell.css, conversation.css, overlays.css ed evangelion.css
    const shellCss = await readStylesheetFile('src/styles/shell.css');
    const conversationCss = await readStylesheetFile(
      'src/styles/conversation.css',
    );
    const overlaysCss = await readStylesheetFile('src/styles/overlays.css');
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    const extractBalancedBlock = (
      css: string,
      headerPattern: RegExp,
    ): string => {
      const match = headerPattern.exec(css);
      expect(
        match,
        `Expected CSS block matching ${headerPattern}`,
      ).not.toBeNull();
      const openIndex = (match?.index ?? 0) + (match?.[0].length ?? 0) - 1;
      let depth = 0;
      for (let index = openIndex; index < css.length; index += 1) {
        const ch = css[index];
        if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            return css.slice(openIndex + 1, index);
          }
        }
      }
      throw new Error(`Unclosed CSS block for ${headerPattern}`);
    };

    // When: si estraggono le regole di .back-requests-badge, .conversation-list-empty, desktop media query, .conversation-welcome, Evangelion e forced-colors
    const backBadgeBlock = extractRuleBody(
      conversationCss,
      /\n\.back-requests-badge\s*\{([^}]+)\}/,
    );
    const evaBackBadgeBlock = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.back-requests-badge\s*\{([^}]+)\}/,
    );
    const overlaysForcedColorsBlock = extractBalancedBlock(
      overlaysCss,
      /@media\s*\(forced-colors:\s*active\)\s*\{/,
    );
    const listEmptyMatch =
      /\n\.conversation-list\s+\.conversation-list-empty\s*\{([^}]+)\}/.exec(
        shellCss,
      );
    expect(listEmptyMatch).not.toBeNull();
    const listEmptyBlock = listEmptyMatch?.[1] ?? '';
    const desktopShellBlock = extractBalancedBlock(
      shellCss,
      /@media\s*\(min-width:\s*721px\)\s*\{/,
    );
    const collapsedEmptyMatch =
      /\.sidebar-collapsed\s+\.conversation-list\s+\.conversation-list-empty\s*\{([^}]+)\}/.exec(
        shellCss,
      );
    expect(collapsedEmptyMatch).not.toBeNull();
    const welcomeBlock = extractRuleBody(
      conversationCss,
      /\n\.conversation-welcome\s*\{([^}]+)\}/,
    );
    const welcomeTitleBlock = extractRuleBody(
      conversationCss,
      /\n\.conversation-welcome-title\s*\{([^}]+)\}/,
    );

    // Then: .back-requests-badge ha metriche fisse, anello di separazione var(--field-ink), glow Evangelion senza override metrici e fallback forced-colors
    expect(backBadgeBlock).toMatch(/top:\s*1px\s*;/);
    expect(backBadgeBlock).toMatch(/right:\s*1px\s*;/);
    expect(backBadgeBlock).toMatch(/height:\s*18px\s*;/);
    expect(backBadgeBlock).toContain('calc(11px * var(--ui))/16px');
    expect(backBadgeBlock).toMatch(
      /box-shadow:\s*0 0 0 2px var\(--field-ink\)\s*;/,
    );

    expect(evaBackBadgeBlock).toMatch(
      /box-shadow:\s*0 0 0 2px var\(--surface-2\),\s*var\(--eva-glow\)\s*;/,
    );
    expect(evaBackBadgeBlock).not.toMatch(/(?:^|[;\s])(?:min-)?height\s*:/);
    expect(evaBackBadgeBlock).not.toMatch(/(?:^|[;\s])padding/);
    expect(evaBackBadgeBlock).not.toMatch(
      /(?:^|[;\s])border(?:-(?:top|right|bottom|left))?(?:-width)?\s*:/,
    );
    expect(evaBackBadgeBlock).not.toMatch(/border-radius\s*:/);
    expect(evaBackBadgeBlock).not.toMatch(/backdrop-filter\s*:/);

    expect(overlaysForcedColorsBlock).toMatch(
      /\.back-requests-badge\s*\{[^}]*border:\s*1px solid ButtonText\s*;[^}]*background:\s*Highlight\s*;[^}]*color:\s*HighlightText\s*;[^}]*box-shadow:\s*none\s*;/,
    );

    // Then: .conversation-list .conversation-list-empty batte .empty, nessun padding override in Evangelion, CTA sidebar nascoste su desktop e collassata sempre nascosta
    expect(shellCss).not.toMatch(/\n\.conversation-list-empty\s*\{/);
    expect(listEmptyBlock).toMatch(/padding:\s*24px 12px\s*;/);
    expect(listEmptyBlock).toMatch(/max-width:\s*min\(360px,\s*100%\)\s*;/);
    expect(evaCss).not.toMatch(/\.conversation-list\s+\.empty\b/);

    expect(desktopShellBlock).toMatch(
      /\.conversation-list\s+\.conversation-list-empty\s+\.empty-quick-actions\s*\{\s*display:\s*none\s*;\s*\}/,
    );
    expect(collapsedEmptyMatch?.[1] ?? '').toMatch(/display:\s*none\s*;/);
    expect(collapsedEmptyMatch?.index ?? -1).toBeGreaterThan(
      listEmptyMatch?.index ?? -1,
    );

    // Then: .conversation-welcome usa larghezza in px indipendente dal font e titolo scalato con line-height fisso in px
    expect(welcomeBlock).toMatch(/max-width:\s*min\(360px,\s*100%\)\s*;/);
    expect(welcomeBlock).not.toContain('42ch');
    expect(welcomeTitleBlock).toContain('calc(16px * var(--ui))/22px');
  });

  it('mantiene le regole onboarding e AddContactDialog in overlays.css senza sovrascrivere .identity-link-hint/.error e con layout full-width dell input', async () => {
    // Given: i fogli di stile shell.css, overlays.css ed evangelion.css
    const shellCss = await readStylesheetFile('src/styles/shell.css');
    const overlaysCss = await readStylesheetFile('src/styles/overlays.css');
    const evaCss = await readStylesheetFile(EVANGELION_STYLESHEET);

    const extractBalancedBlock = (
      css: string,
      headerPattern: RegExp,
    ): string => {
      const match = headerPattern.exec(css);
      expect(
        match,
        `Expected CSS block matching ${headerPattern}`,
      ).not.toBeNull();
      const openIndex = (match?.index ?? 0) + (match?.[0].length ?? 0) - 1;
      let depth = 0;
      for (let index = openIndex; index < css.length; index += 1) {
        const ch = css[index];
        if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            return css.slice(openIndex + 1, index);
          }
        }
      }
      throw new Error(`Unclosed CSS block for ${headerPattern}`);
    };

    // When: si estraggono le regole di .identity-card, .identity-link-hint, .add-contact-*, Evangelion e forced-colors
    const identityCardParagraphMatch =
      /\.identity-card\s*>\s*p:where\(:not\(\.identity-link-hint\):not\(\.error\)\)\s*\{([^}]+)\}/.exec(
        overlaysCss,
      );
    expect(identityCardParagraphMatch).not.toBeNull();
    const subtitleMatch =
      /\.identity-card\s*>\s*p\.identity-subtitle\s*\{([^}]+)\}/.exec(
        overlaysCss,
      );
    const privacyNoteMatch =
      /\.identity-card\s*>\s*p\.identity-privacy-note\s*\{([^}]+)\}/.exec(
        overlaysCss,
      );
    expect(subtitleMatch).not.toBeNull();
    expect(privacyNoteMatch).not.toBeNull();

    const linkHintBlock = extractRuleBody(
      overlaysCss,
      /\n\.identity-link-hint\s*\{([^}]+)\}/,
    );
    const appLockLinkHintBlock = extractRuleBody(
      overlaysCss,
      /\.app-lock-card\s*>\s*\.identity-link-hint\s*\{([^}]+)\}/,
    );
    const evaLinkHintBlock = extractRuleBody(
      evaCss,
      /:root\[data-theme='evangelion'\]\s+\.identity-link-hint\s*\{([^}]+)\}/,
    );
    const overlaysForcedColorsBlock = extractBalancedBlock(
      overlaysCss,
      /@media\s*\(forced-colors:\s*active\)\s*\{/,
    );
    const addContactFieldBlock = extractRuleBody(
      overlaysCss,
      /\n\.add-contact-field\s*\{([^}]+)\}/,
    );
    const addContactLabelRowBlock = extractRuleBody(
      overlaysCss,
      /\n\.add-contact-label-row\s*\{([^}]+)\}/,
    );
    const addContactInputBlock = extractRuleBody(
      overlaysCss,
      /\n\.add-contact-field\s*>\s*input\s*\{([^}]+)\}/,
    );
    const addContactPasteBlock = extractRuleBody(
      overlaysCss,
      /\n\.add-contact-paste\s*\{([^}]+)\}/,
    );

    // Then: shell.css non contiene più regole onboarding/dialog e .identity-card > p non sovrascrive .identity-link-hint né .error
    expect(shellCss).not.toContain('.identity-card');
    expect(shellCss).not.toContain('.app-lock-card');
    expect(shellCss).not.toContain('.add-contact-');
    expect(overlaysCss).not.toMatch(/\.identity-card\s*>\s*p\s*\{/);
    expect(subtitleMatch?.index ?? -1).toBeGreaterThan(
      identityCardParagraphMatch?.index ?? -1,
    );
    expect(privacyNoteMatch?.index ?? -1).toBeGreaterThan(
      identityCardParagraphMatch?.index ?? -1,
    );
    expect(subtitleMatch?.[1] ?? '').toMatch(/margin-bottom:\s*8px\s*;/);
    expect(privacyNoteMatch?.[1] ?? '').toMatch(/margin-bottom:\s*20px\s*;/);
    expect(privacyNoteMatch?.[1] ?? '').toContain('13px/20px');

    // Then: .identity-link-hint mantiene testo leggibile, line-height esplicito in px, forced-colors e solo border-color in Evangelion
    expect(linkHintBlock).toMatch(/color:\s*var\(--text\)\s*;/);
    expect(linkHintBlock).toMatch(
      /font:\s*400 14px\/22px var\(--font-reading\)\s*;/,
    );
    expect(appLockLinkHintBlock).toMatch(/margin:\s*0\s*;/);
    expect(overlaysForcedColorsBlock).toMatch(
      /\.identity-link-hint[^{]*\{[^}]*border:\s*1px solid ButtonText\s*;/,
    );
    expect(evaCss).not.toContain('.add-contact-invite-hint');
    expect(evaLinkHintBlock).toMatch(
      /border-color:\s*var\(--line-strong\)\s*;/,
    );
    expect(evaLinkHintBlock).not.toMatch(
      /(?:^|[;\s])border(?:-(?:top|right|bottom|left))?(?:-width)?\s*:/,
    );
    expect(evaLinkHintBlock).not.toMatch(/(?:^|[;\s])(?:min-)?height\s*:/);
    expect(evaLinkHintBlock).not.toMatch(/(?:^|[;\s])padding/);
    expect(evaLinkHintBlock).not.toMatch(/border-radius\s*:/);
    expect(evaLinkHintBlock).not.toMatch(/backdrop-filter\s*:/);

    // Then: AddContactDialog usa layout full-width (.add-contact-field, .add-contact-label-row, input 100%, .add-contact-paste 44px) senza selettori obsoleti
    expect(overlaysCss).not.toContain('.add-contact-input-row');
    expect(overlaysCss).not.toContain('.add-contact-invite-hint');
    expect(addContactFieldBlock).toMatch(/display:\s*grid\s*;/);
    expect(addContactFieldBlock).toMatch(/gap:\s*6px\s*;/);
    expect(addContactLabelRowBlock).toMatch(/display:\s*flex\s*;/);
    expect(addContactLabelRowBlock).toMatch(/align-items:\s*center\s*;/);
    expect(addContactLabelRowBlock).toMatch(
      /justify-content:\s*space-between\s*;/,
    );
    expect(addContactLabelRowBlock).toMatch(/gap:\s*8px\s*;/);
    expect(addContactInputBlock).toMatch(/width:\s*100%\s*;/);
    expect(addContactInputBlock).toMatch(/min-width:\s*0\s*;/);
    expect(addContactPasteBlock).toMatch(/flex:\s*none\s*;/);
    expect(addContactPasteBlock).toMatch(/white-space:\s*nowrap\s*;/);
    expect(addContactPasteBlock).toMatch(/min-height:\s*44px\s*;/);
    expect(addContactPasteBlock).toMatch(/padding:\s*0 12px\s*;/);
  });

  it('definisce gli stili di focus, backdrop anti tap-through, trigger elevato e forced-colors su .settings-panel senza introdurre slittamenti di layout o metriche tra i temi', async () => {
    // Given: le regole CSS del pannello impostazioni in overlays.css e nell'insieme dei fogli di stile
    const overlaysCss = await readStylesheetFile('src/styles/overlays.css');
    const css = await loadIndexCss();

    const extractBalancedBlock = (
      source: string,
      headerPattern: RegExp,
    ): string => {
      const match = headerPattern.exec(source);
      expect(
        match,
        `Expected CSS block matching ${headerPattern}`,
      ).not.toBeNull();
      const openIndex = (match?.index ?? 0) + (match?.[0].length ?? 0) - 1;
      let depth = 0;
      for (let index = openIndex; index < source.length; index += 1) {
        const ch = source[index];
        if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            return source.slice(openIndex + 1, index);
          }
        }
      }
      throw new Error(`Unclosed CSS block for ${headerPattern}`);
    };

    // When: si estraggono backdrop, z-index AlertDialog, focus e forced-colors
    const backdropBlock = extractRuleBody(
      overlaysCss,
      /\.settings-popover-backdrop\s*\{([^}]+)\}/,
    );
    const alertOverlayBlock = extractRuleBody(
      overlaysCss,
      /\.app-alert-overlay\s*\{([^}]+)\}/,
    );
    const alertDialogBlock = extractRuleBody(
      overlaysCss,
      /\.app-alert-dialog\s*\{([^}]+)\}/,
    );
    const settingsFocusBlock = extractRuleBody(
      overlaysCss,
      /\.settings-panel:focus\s*\{([^}]+)\}/,
    );
    const settingsFocusVisibleBlock = extractRuleBody(
      overlaysCss,
      /\.settings-panel:focus-visible\s*\{([^}]+)\}/,
    );
    const overlaysForcedColorsBlock = extractBalancedBlock(
      overlaysCss,
      /@media\s*\(forced-colors:\s*active\)\s*\{/,
    );
    const allSettingsFocusRules = [
      ...css.matchAll(
        /([^{}]*\.settings-panel:focus(?:-visible)?[^{}]*)\{([^{}]+)\}/g,
      ),
    ].map(match => ({
      selector: match[1].trim(),
      body: match[2].trim(),
    }));

    // Then: il backdrop trasparente copre il viewport a z-index: 49 senza tap highlight su iOS, sotto AlertDialog (z-index: 60)
    expect(backdropBlock).toMatch(/position:\s*fixed\s*;/);
    expect(backdropBlock).toMatch(/inset:\s*0\s*;/);
    expect(backdropBlock).toMatch(/z-index:\s*49\s*;/);
    expect(backdropBlock).toMatch(/background:\s*transparent\s*;/);
    expect(backdropBlock).toMatch(
      /-webkit-tap-highlight-color:\s*transparent\s*;/,
    );
    expect(alertOverlayBlock).toMatch(/z-index:\s*60\s*;/);
    expect(alertDialogBlock).toMatch(/z-index:\s*60\s*;/);

    // Then: :focus rimuove il riquadro al tap/click mentre :focus-visible usa il token --focus da tastiera
    expect(settingsFocusBlock).toMatch(/outline:\s*none\s*;/);
    expect(settingsFocusVisibleBlock).toMatch(
      /outline:\s*2px solid var\(--focus\)\s*;/,
    );
    expect(settingsFocusVisibleBlock).toMatch(/outline-offset:\s*2px\s*;/);

    // Then: @media (forced-colors: active) garantisce bordo ButtonText e focus ring Highlight su .settings-panel (incluso tema rétro)
    expect(overlaysForcedColorsBlock).toMatch(
      /\.settings-panel(?![-\w:])[^{}]*\{[^}]*border:\s*1px solid ButtonText\s*;/,
    );
    expect(overlaysForcedColorsBlock).toMatch(
      /\.settings-panel:focus-visible\s*\{[^}]*outline:\s*2px solid Highlight\s*;/,
    );

    // Then: nessuna regola .settings-panel:focus* altera dimensioni, padding, margini o bordi in alcun tema
    expect(allSettingsFocusRules.length).toBeGreaterThanOrEqual(3);
    for (const rule of allSettingsFocusRules) {
      expect(
        rule.body,
        `${rule.selector} non deve alterare width/height`,
      ).not.toMatch(/(?:^|[;\s])(?:min-|max-)?(?:height|width)\s*:/);
      expect(
        rule.body,
        `${rule.selector} non deve alterare padding o margin`,
      ).not.toMatch(/(?:^|[;\s])(?:padding|margin)\b/);
      expect(
        rule.body,
        `${rule.selector} non deve alterare border o metriche tipografiche`,
      ).not.toMatch(
        /(?:^|[;\s])(?:border(?:-(?:top|right|bottom|left))?(?:-width)?|font-size|line-height)\s*:/,
      );
    }
  });
});

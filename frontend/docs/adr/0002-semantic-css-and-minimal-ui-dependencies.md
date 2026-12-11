# ADR-0002: CSS semantico modulare e dipendenze UI minimali

## Status

Accepted (2026-12-11) — Supersedes in part [ADR-0001](0001-adapter-ui-shadcn-kibo.md)

## Context

Con [ADR-0001](0001-adapter-ui-shadcn-kibo.md) (legata alla [issue #18](https://github.com/ethos-adamas/tacitus/issues/18)), Tacitus aveva stabilito di confinare tutte le librerie UI esterne dietro adapter locali in `frontend/src/ui/kit/` e `frontend/src/ui/kit/vendor/`, inizialmente appoggiandosi a shadcn/UI, Kibo, Tailwind CSS v4 (`tailwindcss`, `@tailwindcss/vite`), `class-variance-authority`, `clsx`, `tailwind-merge` e `react-dropzone`.

Nell'evoluzione successiva verso 4 temi distinti (`light`, `dark`, `retro`, `evangelion`), superfici Liquid Glass (`data-surface="glass"` isolate ai soli temi `light` e `dark`) e l'invariante rigoroso di **zero layout shift** al cambio tema (altezze fisse in `px` per `.app-shell`, `.conversation-title`, `.panel-title`, `.local-identity`, controlli form e `line-height` espliciti), il design system reale di Tacitus si è interamente espresso tramite **CSS semantico con custom properties**. Lo stack Tailwind/CVA/Kibo/`react-dropzone` era diventato un secondo sistema parallelo con alto costo di dipendenze e zero beneficio netto.

Allo stesso tempo emergono tre ulteriori attriti strutturali:

1. `frontend/src/index.css` era cresciuto in un unico file monolitico che caricava al primo avvio anche oltre 1.000 righe dedicate al tema opzionale `evangelion` e i relativi font.
2. Lo scheletro conversazionale era duplicato tra `Conversation.tsx`, `GroupConversation.tsx` e `SavedMessagesConversation.tsx`.
3. Alcuni moduli importavano direttamente il bundle generato WASM (`src/generated/tacitus_protocol`) invece di passare dal solo adapter controllato.

Le alternative valutate sono state:

1. **Riscrivere tutti e 4 i temi (inclusi Liquid Glass e le metriche fisse zero-layout-shift) in classi utility Tailwind + componenti Kibo**: aumenta il rumore nei template JSX, complica la verifica statica delle metriche CSS per tema e mantiene dipendenze di compilazione/runtime superflue.
2. **Eliminare anche `radix-ui`**, reimplementando manualmente focus-trap, gestione tastiera, ARIA dialog/alert-dialog e posizionamento popover: alto rischio di regressioni di accessibilità.
3. **Mantenere il confine adapter di ADR-0001, rimuovere Tailwind/Kibo/`react-dropzone`, adottare CSS semantico modulare con caricamento lazy del tema `evangelion` e dei font secondari, e chiudere strettamente i confini adapter UI e WASM**.

## Decision

Superiamo parzialmente [ADR-0001](0001-adapter-ui-shadcn-kibo.md) confermandone il principio del confine adapter ma sostituendone lo stack tecnologico:

1. **Rimozione delle dipendenze UI/CSS superflue**: rimuoviamo da `frontend/package.json` `tailwindcss`, `@tailwindcss/vite`, `class-variance-authority`, `clsx`, `tailwind-merge` e `react-dropzone`. Conserviamo soltanto dipendenze mirate e ad alto valore: primitive headless `radix-ui` (confinate nei 5 file in `frontend/src/ui/kit/vendor/`: `alert-dialog.tsx`, `button.tsx`, `dialog.tsx`, `input.tsx`, `popover.tsx`), `lucide-react`, `emoji-picker-element`, `react-zoom-pan-pinch` e `uqr`.
2. **CSS semantico modulare con caricamento lazy**: trasformiamo `frontend/src/index.css` in un manifest snello di 6 fogli core (`frontend/src/styles/tokens.css`, `base.css`, `shell.css`, `conversation.css`, `overlays.css`, `glass.css`), estraiamo `frontend/src/styles/themes/evangelion.css` in un chunk caricato lazy on-demand da `applyTheme('evangelion')` (`frontend/src/infrastructure/theme/theme.ts`), e carichiamo lazy anche i font dei temi secondari (`retroFonts.css`, `evangelionFonts.css`, `evangelionKanjiFont.css`) tramite `frontend/src/infrastructure/theme/themeFonts.ts`.
3. **Adapter locali snelli e shell unificata**: sostituiamo `clsx`/`tailwind-merge`/`class-variance-authority` con il solo helper `cn` (3 righe in `frontend/src/ui/kit/classNames.ts`) e classi semantiche (`ui-button-*`), implementiamo `frontend/src/ui/kit/PhotoDropzone.tsx` (+ `photoDropHelpers.ts`) sugli eventi HTML5 Drag-and-Drop nativi con doppia zona foto/file, unifichiamo lo scheletro delle conversazioni in `frontend/src/ui/conversation/ConversationShell.tsx`, e chiudiamo l'accesso al modulo WASM generato `generated/tacitus_protocol` dentro `frontend/src/infrastructure/protocol/protocolAdapter.ts` (con helper RAII `deriveIdentitySummary` e `withVerifiedCreatorIdentity` che garantiscono `.free()` in `finally`).

### Perché (Seconda Legge dell'Architettura Software e trade-off ponderati)

Proprio l'esistenza del confine adapter definito da `ADR-0001` ha reso possibile sostituire lo stack di styling e drag-and-drop con impatto nullo sulle schermate di dominio. La decisione è ponderata sulle **Top 3 caratteristiche architetturali** di Tacitus:

1. **Sicurezza e Privacy E2E (peso massimo)**:
   - Eliminare 6 pacchetti npm di build e runtime restringe la superficie supply-chain di una PWA crittografica end-to-end.
   - Chiudere l'import WASM esclusivamente dentro `protocolAdapter.ts` garantisce una gestione uniforme della memoria lineare WASM (`.free()` sistematico) e impedisce che i componenti UI o i layer applicativi invochino primitive crittografiche grezze bypassando la validazione.
2. **Reattività e Performance Percepita**:
   - L'estrazione lazy di `evangelion.css` (~28 KB) e dei font `retro`/`evangelion` elimina download e parsing CSS/font non necessari al boot nei temi predefiniti `light`/`dark`, mentre il code-splitting esplicito in `frontend/vite.config.ts` (`vendor-react`, `vendor-radix`, `vendor-icons`, `vendor-zoom`, `vendor-qr`) massimizza il riutilizzo della cache HTTP.
   - I design token CSS semantici con altezze strutturali e `line-height` espliciti in `px` consentono di dimostrare e mantenere **zero layout shift** tra tutti e 4 i temi e l'isolamento `.chat-media-scroll` senza interferenze di utility classes.
3. **Manutenibilità e Testabilità**:
   - Un unico linguaggio di styling (CSS semantico partizionato per responsabilità in `frontend/src/styles/`) elimina la dualità tra classi utility e fogli semantici e rende i fogli direttamente verificabili da fitness function automatizzate in Vitest.
   - Mantenere `radix-ui` dietro `ui/kit/vendor/` preserva focus management, chiusura via `Escape` e semantica ARIA standard senza duplicarne la complessità.
   - `ConversationShell.tsx` concentra in un solo componente layout, header, area messaggi e compositore condivisi tra Conversazioni 1-a-1, Gruppi e Messaggi salvati.

## Consequences

### Positivi

- Sei dipendenze npm eliminate (`tailwindcss`, `@tailwindcss/vite`, `class-variance-authority`, `clsx`, `tailwind-merge`, `react-dropzone`) e pipeline Vite più rapida e lineare.
- Riduzione del CSS e dei font caricati sul percorso critico di avvio grazie al lazy loading di `evangelion.css` e `themeFonts.ts`.
- Invarianti di stabilità visiva (zero layout shift tra `light`/`dark`/`retro`/`evangelion`, prefissi `-webkit-backdrop-filter` per LightningCSS, griglie Album senza sovrapposizione in `.chat-media-scroll`) espressi e verificati direttamente sui fogli CSS modulari.
- Confini adapter rigorosi sia verso le primitive UI (`ui/kit/vendor/`) sia verso il modulo WASM (`protocolAdapter.ts`).
- Drag-and-drop nativo in `PhotoDropzone.tsx` con pieno controllo sulle zone dual-mode (`photo` vs `file`) senza adattamenti a librerie esterne.

### Negativi (trade-off accettati)

- **Disciplina manuale sulla nomenclatura e specificità CSS**: senza utility generate, chi modifica `frontend/src/styles/*.css` deve rispettare convenzioni semantiche e ordine dei token; il rischio di regressioni è mitigato dalle 15 fitness function CSS in `themeLayoutStability.test.ts` (incluso il controllo su custom property non definite e selettori morti).
- **Manutenzione diretta del drag-and-drop HTML5**: le particolarità cross-browser di `dragenter`/`dragleave` nidificati ricadono su `PhotoDropzone.tsx` e `photoDropHelpers.ts` (mitigate da contatore `dragDepthRef` e test dedicati in `PhotoDropzone.test.tsx`).
- **Caricamento asincrono al primo switch su `evangelion`**: il foglio `evangelion.css` e i font vengono caricati al primo passaggio al tema; l'impatto visivo è contenuto perché le metriche strutturali della shell sono identiche su tutti i temi.

## Compliance

- `frontend/src/infrastructure/theme/__test__/themeLayoutStability.test.ts`: suite automatizzata che verifica la modularizzazione di `frontend/src/index.css` e dei 6 fogli core + `evangelion.css`, l'assenza di custom property CSS non definite, le altezze fisse in `px` e i `line-height` espliciti su tutti e 4 i temi (zero layout shift), l'isolamento `.chat-media-scroll` per gli Album, i prefissi `-webkit-backdrop-filter` e l'isolamento Liquid Glass su `data-surface="glass"`.
- `frontend/src/__test__/architectureFitness.test.ts`:
  - `Fitness 3`: confina gli import di `generated/tacitus_protocol` esclusivamente a `frontend/src/infrastructure/protocol/`.
  - `Fitness 4`: impone il divieto dei pacchetti banditi (`@tauri-apps`, `react-dropzone`, `class-variance-authority`, `clsx`, `tailwind-merge`, `tailwindcss`) in `frontend/package.json` e `frontend/src/`, confina `radix-ui` e `ui/kit/vendor/` dentro `frontend/src/ui/kit/`, e confina `uqr` al solo adapter `frontend/src/ui/kit/QrCode.tsx`.
  - `Fitness 5`: verifica le invarianti strutturali di `AGENTS.md` (nessuna directory o modulo generico `utils`/`common`/`constants`/`helpers`, sole arrow functions, nessun `messages.find()`/`messaggi.find()` lineare nei componenti di conversazione e uso esclusivo di font `.woff2`).
- `frontend/src/ui/kit/__test__/PhotoDropzone.test.tsx`, `frontend/src/ui/conversation/__test__/ConversationShell.test.tsx` e `frontend/src/infrastructure/theme/__test__/theme.test.ts`: verifica comportamentale di drag-and-drop nativo, shell conversazionale condivisa e caricamento lazy dei temi/font.

## Notes

- **Data**: `2026-12-11`
- **ADR e file correlati**:
  - Supera parzialmente `frontend/docs/adr/0001-adapter-ui-shadcn-kibo.md`
  - `frontend/src/index.css`, `frontend/src/styles/` e `frontend/src/styles/themes/evangelion.css`
  - `frontend/src/ui/kit/vendor/README.md`, `frontend/src/ui/kit/classNames.ts`, `frontend/src/ui/kit/PhotoDropzone.tsx`
  - `frontend/src/infrastructure/theme/theme.ts` e `frontend/src/infrastructure/theme/themeFonts.ts`
  - `frontend/src/infrastructure/protocol/protocolAdapter.ts`

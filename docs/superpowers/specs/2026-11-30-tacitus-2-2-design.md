# Tacitus 2.2.0 — UX Polish (Sidebar, Scroll Intelligente, Chi Ha Reagito nei Gruppi, Stabilità Mobile iOS) e Ottimizzazione Pipeline CI

## 1. Intento e Obiettivi

Rifinire l'esperienza quotidiana su desktop e mobile PWA e velocizzare sensibilmente la pipeline di rilascio GitHub Actions:

1. **Animazione tendina laterale**: transizione fluida dell'apertura/chiusura della sidebar desktop (`grid-template-columns`, disattivata durante il drag del resizer e con `prefers-reduced-motion: reduce`) e animazione del pulsante `.sidebar-toggle`.
2. **Inviti di gruppo visibili a sidebar ridotta**: in modalità `.sidebar-collapsed`, ogni invito ricevuto mostra un badge visibile sull'avatar (es. `!` con stile `.unread`) ed è cliccabile per espandere immediatamente la sidebar e mostrare *Accetta / Rifiuta*.
3. **Intestazione 1-a-1 coerente con i gruppi**: cliccare sul nome del contatto nella barra in alto di una chat 1-a-1 apre `ContactSettingsDialog` (esattamente come cliccare sul nome del gruppo apre `GroupSettingsDialog`), mantenendo anche il pulsante `...`.
4. **Scroll intelligente + pulsante «Nuovi messaggi» (stile Telegram)**:
   - Auto-scroll in fondo solo all'apertura della conversazione, quando invii tu un messaggio, o quando sei già vicino al fondo (`<= 80px`).
   - Se sei scrollato in alto a leggere vecchi messaggi e arrivano nuovi messaggi in entrata, la posizione di lettura resta ferma e in basso a destra (impilato pulito col pulsante reazioni non lette) compare un pulsante circolare `↓` con badge numerico dei nuovi messaggi.
   - Cliccare il pulsante scorre fluidamente in fondo e azzera il contatore; anche scorrere manualmente fino al fondo azzera il contatore.
5. **Chi ha messo la reaction nei gruppi (Opzione A)**:
   - Nei gruppi, cliccare una pillola reazione (es. `❤️ 2`) apre un popover Radix compatto con l'elenco dei partecipanti per ciascuna emoji (`Marco`, `Sara`, `Tu`) e un pulsante rapido dentro per aggiungere/togliere la propria reazione su quella emoji (se la chat non è in sola lettura).
   - Nelle chat 1-a-1, il click sulla pillola reazione resta toggle immediato (non serve elenco).
6. **Stabilità viewport e modali su mobile iOS**:
   - Bloccare `body` (`position: fixed; inset: 0`) su mobile (`@media (max-width: 720px)`) e resettare `window.scrollTo(0, 0)` su resize/blur per eliminare lo scorrimento/rubber-banding del documento sotto la PWA.
   - Aggiungere `data-keyboard-open="true"` su `document.documentElement` quando la tastiera virtuale è aperta così `.conversation-composer` elimina il padding `env(safe-area-inset-bottom)` ridondante (`34px`) sopra la tastiera.
   - Ancorare `DialogContent` e `AlertDialogContent` dentro la visual viewport attiva (`--viewport-top`, `--viewport-height`, `env(safe-area-inset-top)`) così modali con input come *Aggiungi Contatto* e *Crea Gruppo* non finiscono mai tagliati sotto la barra di stato iOS.
   - Impostare `enterKeyHint="send"` sulla textarea del composer.
   - *(Nota trasparente: la barra grigia di sistema `^ v ✓` sopra la tastiera è la Form Accessory Bar di iOS WebKit, non nascondibile da PWA web.)*
7. **Ottimizzazione pipeline CI (`.github/workflows/frontend.yml` e `backend.yml`)**:
   - Caching Cargo/Rust (`Swatinem/rust-cache@v2`), cache binario `wasm-pack` (`actions/cache@v4`), cache `npm` e cache Playwright Chromium (`~/.cache/ms-playwright`).
   - Eliminazione delle ricompilazioni ridondanti di `wasm-pack` in CI (`protocol:build` una sola volta per job).
   - Parallelizzazione del workflow `Frontend` in job indipendenti (`rust-checks`, `web-test-build`, `e2e` sharded su matrix `[chromium-desktop, chromium-mobile]`) che convergono su `deploy`.
8. **Rilascio `2.2.0`**: aggiornamento versioni del workspace a `2.2.0`, aggiornamento `CHANGELOG.md`, deploy su K3s e GitHub Release `2.2.0`.

## 2. Vincoli

- Zero modifiche a `backend/src/` e `protocol/src/` (rilascio puramente frontend + CI + bump versioni).
- Rispetto rigoroso di `AGENTS.md` (`const name = () => {}`, handler JSX nominati senza inline arrow functions, HTML solo in `frontend/src/ui/`, test Given/When/Then in `__test__/`, nessun modulo generico `utils`/`common`/`constants`, stato serializzabile in Redux).
- Commit e tag `2.2.0` con autore `Daniele <daniele+dev@ferroli.ovh>`, zero trailer `Co-authored-by:`.

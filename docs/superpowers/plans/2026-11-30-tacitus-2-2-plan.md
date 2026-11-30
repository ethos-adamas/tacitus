# Tacitus 2.2.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver Tacitus 2.2.0 with smooth sidebar collapse animation, visible/clickable group invites in collapsed sidebar, clickable 1-to-1 contact header, Telegram-style smart scroll + «Nuovi messaggi» jump button, group reaction breakdown popover (Option A), native-feeling iOS mobile viewport/modal lock, and a parallel cached CI pipeline.

**Architecture:** Pure frontend + GitHub Actions release (zero changes to `backend/src/` or `protocol/src/`). Reuse existing Radix Popover/Dialog primitives, extend `useScrollToBottomOnKeyboard` (or companion smart-scroll state) for scroll-position-aware incoming messages, isolate group reaction breakdown inside `MessageReactions.tsx` using Radix Popover only when `reactorsByEmoji` / group mode is provided, anchor modals to `--viewport-top`/`--viewport-height`/`env(safe-area-inset-top)`, and split `.github/workflows/frontend.yml` into cached parallel jobs (`rust-checks`, `web-test-build`, matrix `e2e`) feeding `deploy`.

**Tech Stack:** React 19, TypeScript, Redux Toolkit, Radix UI (`Popover`, `Dialog`, `AlertDialog`), Lucide icons, Tailwind CSS v4, Vitest + Testing Library, Playwright, GitHub Actions.

**Spec:** [docs/superpowers/specs/2026-11-30-tacitus-2-2-design.md](../../docs/superpowers/specs/2026-11-30-tacitus-2-2-design.md)

## Global Constraints

- Zero changes to `backend/src/` and `protocol/src/` (only `Cargo.toml` / `Cargo.lock` version bump to `2.2.0`).
- Frontend `AGENTS.md` rules: declare ALL application functions and React components as `const name = () => {}`; reference named handlers in JSX (NO inline arrow functions in JSX event props); keep HTML in `frontend/src/ui/`; place tests in owning `__test__/` using Given/When/Then; never create generic `utils`/`common`/`constants` modules; keep DOM listeners/timers outside Redux.
- Preserve `PhotoViewer` pinch-to-zoom on mobile while locking body/modal scroll.
- Keep `backend.yml` and `frontend.yml` gating `deploy` on ALL checks (fmt, clippy, cargo test, lint, unit tests, typecheck, full desktop+mobile E2E).
- Git commits and tag `2.2.0` authored strictly as `Daniele <daniele+dev@ferroli.ovh>` with zero `Co-authored-by:` trailers.

## Review Focus

1. **Sidebar transition must NOT lag manual dragging**: Transitioning `grid-template-columns` on `.app-shell` must be disabled while `.resizing-sidebar` is active (and under `prefers-reduced-motion: reduce`) so dragging the sidebar resizer stays 60fps instant (pinned in Task 1).
2. **Collapsed group invite accessibility & expansion**: In collapsed mode, clicking a pending group invite must expand the sidebar (`pannelloContattiAlternato()`) without breaking expanded-mode `Accetta` / `Rifiuta` buttons (pinned in Task 1 tests).
3. **Smart scroll on own send vs incoming while scrolled up**: Sending your own message while scrolled up MUST scroll to bottom and clear `unseenBelowCount`, whereas receiving an incoming message while scrolled up (`> 80px` from bottom) MUST keep current `scrollTop` and increment `unseenBelowCount`; scrolling back to the bottom manually MUST reset `unseenBelowCount` to `0` (pinned in Task 2 tests).
4. **Group reaction popover in read-only groups**: Clicking a reaction pill in a `rimosso` / `eliminato` (or unready) group MUST still open the "who reacted" popover for inspection while disabling the own-reaction toggle button inside the popover (pinned in Task 2 tests).
5. **iOS modal positioning with keyboard closed vs open**: Anchoring `DialogContent` / `AlertDialogContent` to `--viewport-top` / `--viewport-height` + `env(safe-area-inset-top)` must stay centered cleanly on desktop AND never clip under the status bar on mobile when `data-keyboard-open="true"` (pinned in Task 3 tests).

---

### Task 1: Animazione Sidebar, Invito Gruppo in Sidebar Ridotta & Nome Cliccabile in Chat 1-a-1

**Files:**
- Modify: `frontend/src/index.css` (smooth `grid-template-columns` transition on `.app-shell:not(.resizing-sidebar)` under `@media (min-width: 721px)` + `prefers-reduced-motion: no-preference`; `.sidebar-toggle svg` rotation/scale transition; `.sidebar-collapsed .contact.group-invite` badge & clickable button styling; shared `.conversation-title-trigger` class for 1-to-1 and group headers)
- Modify: `frontend/src/ui/contacts/ConversationList.tsx` (in `GroupInviteRow`, accept `collapsed: boolean` & `onExpand: () => void`, show visible `.unread.invite-badge` (`!`) in collapsed mode and render a clickable trigger that calls `onExpand` when collapsed while keeping `Accetta`/`Rifiuta` intact when expanded; render single animated icon or smooth transition on `.sidebar-toggle`)
- Modify: `frontend/src/ui/contacts/ContactSettingsDialog.tsx` (support optional controlled `open?: boolean` and `onOpenChange?: (open: boolean) => void`, mirroring `GroupSettingsDialog`)
- Modify: `frontend/src/ui/conversation/Conversation.tsx` (control `ContactSettingsDialog` open state and make contact `nickname` in `.conversation-title` a clickable `<button type="button" className="group-title-trigger">` that opens `ContactSettingsDialog`, matching `GroupConversation.tsx`)
- Test: `frontend/src/ui/contacts/__test__/ConversationList.test.tsx`, `frontend/src/ui/conversation/__test__/Conversation.test.tsx`

**Interfaces:**
- Consumes: `pannelloContattiAlternato` from `navigazioneSlice.ts`, `ContactSettingsDialog`, `GroupConversation.tsx` header pattern.
- Produces:
  - `ContactSettingsDialog({ tacitusId, nickname, open?, onOpenChange? })`
  - Collapsed `GroupInviteRow` button with `aria-label="Invito al Gruppo <nome> da <creatore>, espandi per rispondere"` and visible `.invite-badge`
  - Animated `.app-shell` sidebar collapse/expand (`prefers-reduced-motion: no-preference`, disabled during `.resizing-sidebar`)

- [ ] **Step 1: Write failing tests in `ConversationList.test.tsx` and `Conversation.test.tsx`**
  - In `ConversationList.test.tsx`: Given a pending group invite and `contattiRidotti: true`, Then a visible invite badge and accessible invite button are rendered; When clicked, `contattiRidotti` becomes `false` revealing `Accetta` and `Rifiuta`.
  - In `Conversation.test.tsx`: Given an active 1-to-1 conversation, When clicking the contact's name button in the header, Then `Impostazioni del Contatto` dialog opens (and still opens from the `...` button too).

- [ ] **Step 2: Run targeted tests to verify failure**
  - Run: `npm --prefix frontend test -- src/ui/contacts/__test__/ConversationList.test.tsx src/ui/conversation/__test__/Conversation.test.tsx`
  - Expected: FAIL.

- [ ] **Step 3: Implement CSS transitions, collapsed invite indicator/expansion, and clickable 1-to-1 contact header**
  - Follow `AGENTS.md` strictly (`const name = () => {}`, named JSX handlers).
  - Ensure `.app-shell:not(.resizing-sidebar)` animates `grid-template-columns 220ms cubic-bezier(0.2, 0, 0, 1)` inside `@media (min-width: 721px)` + `@media (prefers-reduced-motion: no-preference)`, and `.sidebar-toggle svg` animates smoothly (`transition: transform 220ms cubic-bezier(0.2, 0, 0, 1)`).

- [ ] **Step 4: Run tests, lint, format:check, typecheck, and commit**
  - Run: `npm --prefix frontend test -- src/ui/contacts/ src/ui/conversation/ && npm --prefix frontend run lint && npm --prefix frontend run format:check && npm --prefix frontend run typecheck`
  - Expected: PASS.
  - Commit: `feat(ui): animate sidebar toggle, surface collapsed group invites, and make 1-to-1 header clickable`

---

### Task 2: Scroll Intelligente + Pulsante «Nuovi messaggi» & Popover «Chi ha reagito» nei Gruppi

**Files:**
- Create: `frontend/src/ui/conversation/NewMessagesButton.tsx` (floating circular `ChevronDown` button with badge count `count`, `aria-label="Vai ai nuovi messaggi"`, visible when `count > 0`)
- Create: `frontend/src/ui/conversation/useSmartConversationScroll.ts` (tracks whether user is near bottom `<= 80px` on `scroll`, scrolls automatically on initial mount, when last appended message has `direzione === 'inviato'`, or when already near bottom; otherwise keeps scroll position and increments `newMessagesCount`; resets `newMessagesCount` to `0` on `jumpToBottom()` or when user manually scrolls back to bottom `<= 80px`)
- Modify: `frontend/src/ui/conversation/MessageReactions.tsx` (when optional `resolveAuthorName?: (id: TacitusId) => string` is passed — i.e., in group chats — clicking a reaction pill opens a Radix `Popover` listing all emoji groups and reactor names (`Marco`, `Sara`, `Tu`) with a toggle button inside to add/remove own reaction when `!disabled`; works even when `disabled === true` so users can inspect reactions in read-only groups! When `resolveAuthorName` is omitted — 1-to-1 chats — pill click remains direct toggle.)
- Modify: `frontend/src/ui/conversation/Conversation.tsx` (replace blind `useEffect(() => scrollToBottom(), [messaggi.length])` with `useSmartConversationScroll`; stack `UnreadReactionButton` and `NewMessagesButton` inside `.chat-jump-stack`)
- Modify: `frontend/src/ui/groups/GroupConversation.tsx` (same `useSmartConversationScroll` + `.chat-jump-stack` + pass `resolveAuthorName` to `MessageReactions` resolving `ownId -> 'Tu'`, `group.membri[id]?.nickname`, fallback from `group.messaggi` sender nickname, fallback `'Membro'`)
- Modify: `frontend/src/index.css` (`.chat-jump-stack` stacking `UnreadReactionButton` & `NewMessagesButton` cleanly bottom-right above composer; `.new-messages-jump` styles; `.reaction-details-popover` styles across all 3 themes)
- Test: `frontend/src/ui/conversation/__test__/useSmartConversationScroll.test.tsx`, `frontend/src/ui/conversation/__test__/MessageReactions.test.tsx`, `frontend/src/ui/conversation/__test__/Conversation.test.tsx`, `frontend/src/ui/groups/__test__/GroupConversation.test.tsx`

**Interfaces:**
- Consumes: `useScrollToBottomOnKeyboard` (`scrollToBottom`, `handleComposerFocus`), Radix `Popover` (`radix-ui`), `UnreadReactionButton`.
- Produces:
  - `useSmartConversationScroll({ messagesRef, messages, scopeKey, scrollToBottom }): { newMessagesCount: number; jumpToBottom: () => void }`
  - `NewMessagesButton({ count: number; onClick: () => void })`
  - `MessageReactions({ messageId, reactions, ownId, disabled, onToggle, resolveAuthorName? })`

- [ ] **Step 1: Write failing tests for `useSmartConversationScroll` and `MessageReactions` (group popover vs 1-to-1 toggle)**
  - `useSmartConversationScroll.test.tsx`:
    - Initial mount scrolls to bottom (`newMessagesCount === 0`).
    - Incoming message while near bottom (`<= 80px`) auto-scrolls to bottom (`newMessagesCount === 0`).
    - Incoming message while scrolled up (`> 80px`) does NOT change `scrollTop` and increments `newMessagesCount` (`1`, then `2`).
    - Sending own message (`direzione: 'inviato'`) while scrolled up scrolls to bottom and resets `newMessagesCount` to `0`.
    - Calling `jumpToBottom()` scrolls smoothly to bottom and resets `newMessagesCount` to `0`.
    - Manually scrolling back within `<= 80px` of bottom resets `newMessagesCount` to `0`.
  - `MessageReactions.test.tsx`:
    - 1-to-1 mode (no `resolveAuthorName`): clicking a pill directly calls `onToggle(messageId, emoji)`.
    - Group mode (`resolveAuthorName` provided): clicking a pill opens popover showing each emoji and reactor names (`Marco`, `Tu`) without calling `onToggle`; clicking the toggle action inside the popover calls `onToggle(messageId, emoji)`.
    - Read-only group (`disabled: true` + `resolveAuthorName`): clicking a pill still opens the popover to inspect who reacted, while the toggle button inside is disabled (Review Focus #4).

- [ ] **Step 2: Run tests to confirm failure**
  - Run: `npm --prefix frontend test -- src/ui/conversation/__test__/useSmartConversationScroll.test.tsx src/ui/conversation/__test__/MessageReactions.test.tsx`
  - Expected: FAIL.

- [ ] **Step 3: Implement `useSmartConversationScroll.ts`, `NewMessagesButton.tsx`, `MessageReactions.tsx` group popover, and wire into `Conversation.tsx`, `GroupConversation.tsx`, `index.css`**
  - Follow `AGENTS.md` strictly (named JSX handlers, `const name = () => {}`, no inline handlers).

- [ ] **Step 4: Run tests, lint, format:check, typecheck, and commit**
  - Run: `npm --prefix frontend test -- src/ui/conversation/ src/ui/groups/ && npm --prefix frontend run lint && npm --prefix frontend run format:check && npm --prefix frontend run typecheck`
  - Expected: PASS.
  - Commit: `feat(ui): add smart scroll new-messages button and group reaction details popover`

---

### Task 3: Stabilità Viewport Mobile iOS, Rimozione Gap Tastiera & Ancoraggio Modali

**Files:**
- Modify: `frontend/src/ui/shell/AuthenticatedApplication.tsx` (set/remove `data-keyboard-open="true"` on `document.documentElement` when `keyboardOpen` toggles; reset `window.scrollTo(0, 0)` on `visualViewport` resize/scroll & `focusout` on mobile so iOS document never drifts)
- Modify: `frontend/src/index.css` (on `@media (max-width: 720px)`: lock `html, body` with `position: fixed; inset: 0; width: 100%; height: 100%; overflow: hidden;`, remove `env(safe-area-inset-bottom)` padding from `.conversation-composer` when `:root[data-keyboard-open='true']`, and anchor `[role='dialog']:not(.photo-viewer)` and `[role='alertdialog']` cleanly within `--viewport-top` / `--viewport-height` + `env(safe-area-inset-top)` so *Aggiungi Contatto* / *Crea Gruppo* never clip under the status bar!)
- Modify: `frontend/src/ui/kit/vendor/dialog.tsx` & `frontend/src/ui/kit/vendor/alert-dialog.tsx` (add class `app-modal-dialog` and use CSS-variable-aware positioning / max-height `calc(var(--viewport-height, 100dvh) - env(safe-area-inset-top, 0px) - 2rem)` so desktop stays centered and mobile stays safely below status bar & above keyboard)
- Modify: `frontend/src/ui/emoji/EmojiComposer.tsx` (add `enterKeyHint="send"` on composer `TextArea`)
- Test: `frontend/src/ui/shell/__test__/AuthenticatedApplication.test.tsx`, `frontend/src/ui/conversation/__test__/MessageComposer.test.tsx`

**Interfaces:**
- Consumes: `AuthenticatedApplication.tsx` `visualViewport` effect, `DialogContent`, `AlertDialogContent`.
- Produces:
  - `document.documentElement.dataset.keyboardOpen === 'true'` when virtual keyboard is open (removed when closed / unmounted)
  - Viewport-safe `DialogContent` / `AlertDialogContent` positioning on desktop and mobile
  - `enterKeyHint="send"` on composer textarea

- [ ] **Step 1: Write failing tests in `AuthenticatedApplication.test.tsx` and `MessageComposer.test.tsx`**
  - Given `visualViewport` shrinks > 100px at scale 1, Then `document.documentElement.dataset.keyboardOpen === 'true'` and `window.scrollTo(0, 0)` is called; when keyboard closes (or unmounts), `data-keyboard-open` is removed.
  - Given `MessageComposer` renders, Then composer textarea has `enterKeyHint="send"`.

- [ ] **Step 2: Run tests to verify failure**
  - Run: `npm --prefix frontend test -- src/ui/shell/__test__/AuthenticatedApplication.test.tsx src/ui/conversation/__test__/MessageComposer.test.tsx`
  - Expected: FAIL.

- [ ] **Step 3: Implement mobile viewport lock, `data-keyboard-open`, modal safe anchoring, and `enterKeyHint="send"`**
  - Double-check `PhotoViewer` (`role="dialog"` with class `photo-viewer`) is NOT affected by modal anchoring (`:not(.photo-viewer)`).
  - Double-check desktop modals (`min-width: 721px`) remain perfectly centered.

- [ ] **Step 4: Run tests, lint, format:check, typecheck, and commit**
  - Run: `npm --prefix frontend test && npm --prefix frontend run lint && npm --prefix frontend run format:check && npm --prefix frontend run typecheck`
  - Expected: PASS.
  - Commit: `fix(mobile): lock iOS viewport, remove keyboard safe-area gap, and keep modals below status bar`

---

### Task 4: Ottimizzazione Pipeline CI, Test E2E, Version Bump `2.2.0` & `CHANGELOG.md`

**Files:**
- Modify: `.github/workflows/frontend.yml` (split into parallel `rust-checks`, `web-test-build`, and matrix `e2e` [`chromium-desktop`, `chromium-mobile`] feeding `deploy`; add `Swatinem/rust-cache@v2`, `actions/cache@v4` for `wasm-pack` 0.15.0 binary, `~/.npm`, and `~/.cache/ms-playwright`; run `protocol:build` once per job instead of 4 times)
- Modify: `.github/workflows/backend.yml` (add `Swatinem/rust-cache@v2` for Cargo crates & release target caching)
- Modify: `frontend/e2e/risposte-reazioni.spec.ts` (add E2E coverage for: 1-to-1 clickable contact header opening settings, collapsed sidebar group invite badge + click-to-expand, smart scroll + «Nuovi messaggi» floating button while scrolled up, group reaction popover showing who reacted, and mobile `Aggiungi Contatto` modal staying below top edge with fixed body)
- Modify: `frontend/package.json`, `protocol/Cargo.toml`, `backend/Cargo.toml`, `frontend/src-tauri/Cargo.toml`, `frontend/src-tauri/plugins/identity/Cargo.toml`, `Cargo.lock`, `frontend/src-tauri/Cargo.lock` (bump all to `2.2.0`)
- Modify: `CHANGELOG.md` (add `## 2.2.0` section in clear user-facing Italian)

**Interfaces:**
- Consumes: All Tasks 1–3 + existing E2E helpers.
- Produces: Faster parallel CI workflows + verified release-ready Tacitus `2.2.0`.

- [ ] **Step 1: Optimize `.github/workflows/frontend.yml` and `.github/workflows/backend.yml`**
  - Verify YAML syntax cleanly (e.g. `python3 -c 'import yaml; ...'` or `node` check).
  - Double-check `frontend.yml` `web-test-build` runs `npm run format:check`, `npm run lint`, `npx vitest run`, `npx tsc -b --pretty false`, `npx vite build` after a single `npm run protocol:build`, and pushes `ghcr.io/ethos-adamas/tacitus-fe:${{ github.sha }}` on `push`.
  - Double-check `e2e` matrix runs `--project=${{ matrix.project }}` for `chromium-desktop` and `chromium-mobile`, caching `~/.cache/ms-playwright` + running `npx playwright install-deps chromium` and `npx playwright install chromium` (fast no-op on cache hit).
  - Double-check `deploy` requires `needs: [rust-checks, web-test-build, e2e]`.

- [ ] **Step 2: Add Playwright E2E coverage for the 2.2.0 features in `frontend/e2e/risposte-reazioni.spec.ts`**
  - Cover clickable 1-to-1 header, collapsed sidebar group invite visibility & expansion, smart scroll + «Nuovi messaggi» jump button, group reaction popover showing reactor names, and mobile modal visibility under keyboard resize.

- [ ] **Step 3: Bump workspace versions to `2.2.0` & update `CHANGELOG.md`**
  - Keep `backend/src/` and `protocol/src/` 100% untouched.

- [ ] **Step 4: Run complete local verification suite and commit**
  - Run: `cargo test --workspace --locked`
  - Run: `npm --prefix frontend run format:check && npm --prefix frontend run lint && npm --prefix frontend test && npm --prefix frontend run typecheck && npm --prefix frontend run build`
  - Run: `npm --prefix frontend run test:e2e -- e2e/risposte-reazioni.spec.ts`
  - Expected: ALL pass with zero errors and `frontend/dist/version.json` reports `"version": "2.2.0"`.
  - Commit: `chore(release): optimize CI workflows and prepare Tacitus 2.2.0`

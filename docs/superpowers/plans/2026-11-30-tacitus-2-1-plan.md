# Tacitus 2.1.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver Tacitus 2.1.0 with E2EE message replies and adaptive emoji reactions (with notifications, unread count, and jump-to-reaction button), group photo albums over Sender Keys, mobile UX fixes (keyboard scroll-to-bottom, anti-zoom/iOS input auto-zoom lock, visible `::selection` on own bubbles), automatic PWA version refresh, and release `2.1.0` with updated `CHANGELOG.md`.

**Architecture:** Extend `protocol/` (Rust/WASM) so `PeerSession` and `GroupSenderKey` accept an explicit 16-byte base64url `message_id` and allow `CONTENT_VERSION = 2` in groups, keeping the backend relay 100% blind and untouched. Validate structured E2EE payloads (`chat.reply`, `chat.reaction`, `group.album.*`) once at the messaging boundary, persist replies/reactions/unread-reaction queues inside the existing encrypted `tacitus-v3` snapshot, and build a shared Telegram-style context menu (desktop right-click popover + mobile 420ms blurred long-press overlay with selectable isolated bubble) plus Vite `version.json` auto-refresh.

**Tech Stack:** Rust (`tacitus-protocol`, `wasm-pack`), React 19, TypeScript, Redux Toolkit, Radix UI, `emoji-picker-element`, Lucide icons, Tailwind CSS v4, Vitest + Testing Library, Playwright, Nginx.

**Spec:** [docs/superpowers/specs/2026-11-30-tacitus-2-1-design.md](../../docs/superpowers/specs/2026-11-30-tacitus-2-1-design.md)

## Global Constraints

- Zero changes to `backend/src/` (relay remains completely blind to replies, reactions, and group photos; only `backend/Cargo.toml` version bumps to `2.1.0`).
- Frontend `AGENTS.md` rules: declare application functions and React components as `const name = () => {}`; reference named handlers in JSX (no inline bodies); keep HTML in `frontend/src/ui/`; place tests in owning `__test__/` using Given/When/Then; never create generic `utils`, `common`, or `constants` modules; validate untrusted input once at adapter seams; keep only serializable state in Redux (timers, DOM listeners, keys outside Redux).
- Preserve `PhotoViewer` pinch-to-zoom (`react-zoom-pan-pinch`) while locking zoom everywhere else on mobile.
- Clear reaction emoji frequency storage inside `clearLocalData()`.
- Context menu contains ONLY the adaptive 6-emoji bar (+ `⌄` full picker) and the single **Rispondi** action (no Copy/Pin/Forward/Delete/Select).
- Workspace version bumped to `2.1.0` across `frontend/package.json`, `protocol/Cargo.toml`, `backend/Cargo.toml`, `frontend/src-tauri/Cargo.toml`.
- Git commits and tag `2.1.0` authored strictly as `Daniele <daniele+dev@ferroli.ovh>` with zero `Co-authored-by:` trailers.

## Review Focus

1. **Mobile scroll interrupted by long-press**: A touch finger moving > 10px vertically to scroll a chat must cancel the 420ms long-press timer so the Telegram overlay never opens accidentally mid-scroll (pinned in Task 5 tests).
2. **Pre-2.1.0 or missing target message on incoming reaction**: Receiving `chat.reaction` whose `targetMessageId` does not exist locally must be ignored without error, must NOT increment `nonLetti` or `reazioniNonLette` or emit a notification, and MUST still dispatch `statoCrittograficoAggiornato()` so the ratchet persists (pinned in Task 3 tests).
3. **Group album chunk cap & disabled photo preference**: Receiving a `group.album.start` exceeding 160 total chunks (or exceeding `MAX_IMAGES`/`MAX_IMAGE_BYTES`) must be rejected at the parser seam; receiving a valid group album when `album.preferenze.abilitate === false` must ignore the frames cleanly without throwing or breaking Sender Key decryption (pinned in Task 2 & Task 3 tests).
4. **Auto-refresh infinite reload loop protection**: If `version.json` returns a newer `buildId` that was already attempted in `sessionStorage`, the client must NOT call `window.location.reload()` a second time and must instead trigger the blocking "Nuova versione disponibile" fallback state (pinned in Task 4 tests).
5. **Desktop right-click with active text selection**: Right-clicking a message bubble while text is selected inside the window must NOT `preventDefault()` or open the Tacitus context menu, preserving native browser Copy (pinned in Task 5 tests).

---

### Task 1: Protocollo Rust/WASM (`message_id` allineato & `CONTENT_VERSION` nei gruppi) + Wrapper Sessioni

**Files:**
- Modify: `protocol/src/lib.rs` (helper `padded_plaintext_with_id`, `PeerSession::encrypt_with_id`, `PeerSession::encrypt_content_with_id`, WASM exports)
- Modify: `protocol/src/groups.rs` (`GroupSenderKey::encrypt_with_id`, `GroupSenderKey::encrypt_content`, `GroupSenderKey::encrypt_content_with_id`, remove `message.content.is_some()` rejection in `decrypt_group_payload`)
- Modify: `frontend/src/infrastructure/secure-session/sessioniSicure.ts`
- Modify: `frontend/src/infrastructure/secure-session/sessioniGruppo.ts`
- Test: `protocol/src/lib.rs`, `protocol/src/groups.rs`, `frontend/src/infrastructure/secure-session/__test__/sessioniSicure.test.ts`, `frontend/src/infrastructure/secure-session/__test__/sessioniGruppo.test.ts`

**Interfaces:**
- Consumes: Existing `padded_plaintext`, `decode_padded_plaintext`, `encode`/`decode_fixed::<16>` in `protocol/src/lib.rs` (`message_id` is 16 raw bytes encoded as 22-char base64url without padding).
- Produces:
  - Rust/WASM `PeerSession`:
    - `encrypt_with_id(text: &str, created_at: u64, message_id: &str) -> Result<String, ProtocolError>` (JS: `encryptWithId(text, createdAt, messageId)`)
    - `encrypt_content_with_id(content: &str, created_at: u64, message_id: &str) -> Result<String, ProtocolError>` (JS: `encryptContentWithId(content, createdAt, messageId)`)
  - Rust/WASM `GroupSenderKey`:
    - `encrypt_with_id(text: &str, created_at: u64, message_id: &str) -> Result<String, ProtocolError>` (JS: `encryptWithId(text, createdAt, messageId)`)
    - `encrypt_content(content: &str, created_at: u64) -> Result<String, ProtocolError>` (JS: `encryptContent(content, createdAt)`)
    - `encrypt_content_with_id(content: &str, created_at: u64, message_id: &str) -> Result<String, ProtocolError>` (JS: `encryptContentWithId(content, createdAt, messageId)`)
  - Frontend `sessioniSicure.ts`:
    - `generaMessaggioId(): string` (16 random bytes encoded via `toBase64Url` → 22 chars)
    - `GestoreSessioniSicure.cifra(tacitusId, testo, creatoIl, messageId?: string): string`
    - `GestoreSessioniSicure.cifraContenuto(tacitusId, contenuto, creatoIl, messageId?: string): string`
  - Frontend `sessioniGruppo.ts`:
    - `GestoreSessioniGruppo.cifraMessaggio(groupId, testo, creatoIl, messageId?: string): string`
    - `GestoreSessioniGruppo.cifraContenuto(groupId, contenuto, creatoIl, messageId?: string): string`

- [ ] **Step 1: Write failing Rust tests in `protocol/src/lib.rs` and `protocol/src/groups.rs`**
  - In `protocol/src/lib.rs`: test `encrypt_with_id` and `encrypt_content_with_id` preserve exact 16-byte base64url `message_id` on `decrypt`, and reject invalid (non-16-byte) `message_id`.
  - In `protocol/src/groups.rs`: test `GroupSenderKey::encrypt_with_id` preserves `message_id`, `GroupSenderKey::encrypt_content_with_id` round-trips `DecryptedMessage.content` with exact `message_id`, and `GroupReceiverKey::decrypt` accepts `CONTENT_VERSION` (update/replace any old test asserting `CONTENT_VERSION` rejection in groups).

- [ ] **Step 2: Run `cargo test -p tacitus-protocol` and confirm failure**
  - Run: `cargo test -p tacitus-protocol`
  - Expected: compile error (`no method named encrypt_with_id` / `encrypt_content_with_id`).

- [ ] **Step 3: Implement protocol extensions in `protocol/src/lib.rs` and `protocol/src/groups.rs`**
  - Extract `pub(crate) fn padded_plaintext_with_id(text: &str, created_at: u64, version: u8, message_id: [u8; 16]) -> Result<Vec<u8>, ProtocolError>` and have `padded_plaintext` delegate to it with `random_array::<16>()?`.
  - Validate `message_id: &str` with `decode_fixed::<16>(message_id, "invalid message id")?`.
  - Expose `encrypt_with_id` and `encrypt_content_with_id` on `PeerSession` (including `#[wasm_bindgen(js_name = ...)]` bindings).
  - Expose `encrypt_with_id`, `encrypt_content`, and `encrypt_content_with_id` on `GroupSenderKey` (sharing an internal `encrypt_group_plaintext` helper with `encrypt`), and remove lines `957-959` (`if message.content.is_some()`) from `decrypt_group_payload`.

- [ ] **Step 4: Run `cargo test -p tacitus-protocol` and rebuild WASM bindings**
  - Run: `cargo test -p tacitus-protocol && npm --prefix frontend run protocol:build`
  - Expected: all Rust protocol tests pass and `frontend/src/generated/` updates cleanly.

- [ ] **Step 5: Write failing Vitest tests in `sessioniSicure.test.ts` and `sessioniGruppo.test.ts`**
  - Given an established 1-to-1 session (and group Sender Key session), When encrypting text and structured content with `generaMessaggioId()`, Then `decifra` / `decifraMessaggio` returns the exact same `message_id` and `content`.

- [ ] **Step 6: Implement wrapper updates in `sessioniSicure.ts` and `sessioniGruppo.ts`**
  - Export `generaMessaggioId = (): string => toBase64Url(crypto.getRandomValues(new Uint8Array(16)))`.
  - Support optional `messageId` in `cifra`, `cifraContenuto`, `cifraMessaggio` and add `cifraContenuto` to `GestoreSessioniGruppo`.

- [ ] **Step 7: Run session tests and commit**
  - Run: `npm --prefix frontend test -- src/infrastructure/secure-session/`
  - Expected: PASS.
  - Commit: `feat(protocol): align message_id across peers and enable group content payloads`

---

### Task 2: Dominio, Parser Contenuti E2EE, Redux Slices, Persistenza & Frequenza Emoji

**Files:**
- Modify: `frontend/src/domain/messaggi.ts` (`RiferimentoRisposta`, `Messaggio.rispostaA`, `Messaggio.reazioni`, `MAX_REPLY_EXCERPT_LENGTH = 160`, `MAX_REACTION_EMOJI_LENGTH = 32`, `estrattoRisposta`)
- Modify: `frontend/src/domain/conversazioni.ts` (`Conversazione.rispostaInCorso`, `Conversazione.reazioniNonLette`)
- Modify: `frontend/src/domain/gruppi.ts` (`MessaggioGruppo.album`, `MessaggioGruppo.rispostaA`, `MessaggioGruppo.reazioni`, `Gruppo.rispostaInCorso`, `Gruppo.reazioniNonLette`)
- Create: `frontend/src/infrastructure/messaging/contenutiMessaggio.ts` (boundary parser/serializer for `chat.reply`, `chat.reaction`, `group.album.start`, `group.album.chunk`, `group.album.cancel`, `MAX_GROUP_ALBUM_CHUNKS = 160`)
- Create: `frontend/src/infrastructure/emoji/reactionFrequency.ts` (`REACTION_FREQUENCY_KEY`, `DEFAULT_QUICK_REACTIONS`, `leggiEmojiRapide`, `registraEmojiReazione`)
- Modify: `frontend/src/application/store/eventi.ts` (new actions for replies, reactions, unread reaction visit, group album send/receive)
- Modify: `frontend/src/application/store/conversazioniSlice.ts` (`rispostaImpostata`, `reazioneApplicata`, `reazioneNonLettaVisitata`, update `messaggioInviato`/`messaggioNonInviato`)
- Modify: `frontend/src/application/store/gruppiSlice.ts` (`rispostaGruppoImpostata`, `reazioneGruppoApplicata`, `reazioneGruppoNonLettaVisitata`, update `messaggioGruppoInviato`/`messaggioGruppoNonInviato`)
- Modify: `frontend/src/infrastructure/persistence/localPersistence.ts` (backward-compatible parsing of `rispostaA`, `reazioni`, `reazioniNonLette`, `MessaggioGruppo.album`, generalize album scope to `TacitusId | GroupId`, clear `REACTION_FREQUENCY_KEY` in `clearLocalData`)
- Test: `frontend/src/infrastructure/messaging/__test__/contenutiMessaggio.test.ts`, `frontend/src/infrastructure/emoji/__test__/reactionFrequency.test.ts`, `frontend/src/application/store/__test__/messaggistica.test.ts`, `frontend/src/application/store/__test__/gruppi.test.ts`, `frontend/src/infrastructure/persistence/__test__/localPersistence.test.ts`

**Interfaces:**
- Consumes: `parseTacitusId`, `TacitusId`, `GroupId`, `validAlbumId`, `CHUNK_BYTES`, `MAX_IMAGES`, `MAX_IMAGE_BYTES`, `MAX_MESSAGE_LENGTH`.
- Produces:
  - `RiferimentoRisposta = { messageId: string; senderId?: TacitusId; excerpt: string }`
  - `estrattoRisposta(messaggio: { testo: string; album?: { count: number } }): string` (returns `"Foto"` for 1-photo album, `"Album (N foto)"` for >1, or normalized single-line text truncated to 120 chars)
  - `parseContenutoMessaggio(content: string): ContenutoMessaggio | undefined` returning discriminated union:
    - `{ type: 'chat.reply'; text: string; replyTo: RiferimentoRisposta }`
    - `{ type: 'chat.reaction'; targetMessageId: string; emoji: string | null }`
    - `{ type: 'group.album.start'; id: string; sizes: number[] }`
    - `{ type: 'group.album.chunk'; id: string; index: number; offset: number; data: string }`
    - `{ type: 'group.album.cancel'; id: string }`
    - `undefined` for non-matching `type` (e.g., `album.*` or `reconnect.receipt`), throwing on malformed payloads of any matching type (including `group.album.start` exceeding `MAX_GROUP_ALBUM_CHUNKS = 160`).
  - `leggiEmojiRapide(): readonly string[]` (always returns 6 unique emojis) & `registraEmojiReazione(emoji: string): readonly string[]`
  - Redux actions:
    - `conversazioniSlice`: `rispostaImpostata({ tacitusId, rispostaA })`, `reazioneNonLettaVisitata({ tacitusId, messageId })`
    - `gruppiSlice`: `rispostaGruppoImpostata({ groupId, rispostaA })`, `reazioneGruppoNonLettaVisitata({ groupId, messageId })`
    - `eventi.ts`: `reazioneRichiesta({ tacitusId, targetMessageId, emoji })`, `reazioneApplicata({ tacitusId, targetMessageId, autoreId, emoji, ricevuta: boolean })`, `reazioneGruppoRichiesta({ groupId, targetMessageId, emoji })`, `reazioneGruppoApplicata({ groupId, targetMessageId, autoreId, emoji, ricevuta: boolean })`
  - `localPersistence.ts`: `saveAlbum(identity, scopeId: TacitusId | GroupId, id, images)`, `loadAlbum(identity, scopeId: TacitusId | GroupId, id)`, `deleteContactAlbums(scopeId: TacitusId | GroupId, id?)`.

- [ ] **Step 1: Write failing tests for `contenutiMessaggio.ts` and `reactionFrequency.ts`**
  - Given valid/invalid `chat.reply`, `chat.reaction`, `group.album.start` (including >160 chunks rejected), `group.album.chunk`, `group.album.cancel`, verify strict parsing and unknown-type passthrough.
  - Given empty/corrupted localStorage, `leggiEmojiRapide()` returns `['👍', '❤️', '😂', '😮', '😢', '🙏']`; after recording custom emojis (`🔥` × 3, `🎉` × 2), `leggiEmojiRapide()` promotes `🔥` first, `🎉` second, followed by 4 remaining defaults.

- [ ] **Step 2: Run failing tests**
  - Run: `npm --prefix frontend test -- src/infrastructure/messaging/ src/infrastructure/emoji/`
  - Expected: FAIL (modules do not exist).

- [ ] **Step 3: Implement domain types, `contenutiMessaggio.ts`, and `reactionFrequency.ts`**
  - Update `messaggi.ts`, `conversazioni.ts`, `gruppi.ts`; create `contenutiMessaggio.ts` and `reactionFrequency.ts`.

- [ ] **Step 4: Write failing tests for Redux slices & `localPersistence.ts`**
  - Test `reazioneApplicata` / `reazioneGruppoApplicata`: adds/replaces/removes single reaction per `autoreId`; when `ricevuta === true && emoji !== null` and target message exists, increments `nonLetti` (if chat inactive) and enqueues `targetMessageId` into `reazioniNonLette` (deduplicated); when `emoji === null` or target missing, does not increment `nonLetti` or enqueue.
  - Test `reazioneNonLettaVisitata` removes the visited `messageId`.
  - Test `localPersistence` loads legacy `2.0.0` snapshots (no `rispostaA`/`reazioni`/`reazioniNonLette`/`album` on groups), round-trips `2.1.0` snapshots, rejects malformed `reazioni`/`rispostaA`, saves/loads/deletes group albums, and clears `REACTION_FREQUENCY_KEY` on `clearLocalData`.

- [ ] **Step 5: Implement Redux slices (`eventi.ts`, `conversazioniSlice.ts`, `gruppiSlice.ts`) and `localPersistence.ts`**
  - Persist `reazioniNonLette` (omitted when empty), `rispostaA`, `reazioni`, and `MessaggioGruppo.album`. Keep `rispostaInCorso` volatile (not persisted).

- [ ] **Step 6: Run tests and commit**
  - Run: `npm --prefix frontend test -- src/domain/ src/infrastructure/messaging/ src/infrastructure/emoji/ src/infrastructure/persistence/ src/application/store/`
  - Expected: PASS.
  - Commit: `feat(frontend): add reply, reaction, and group album domain state and persistence`

---

### Task 3: Listener Applicativi (Risposte & Reazioni 1-a-1 e Gruppi + Album Foto nei Gruppi)

**Files:**
- Modify: `frontend/src/application/listeners/messaggiListeners.ts`
- Modify: `frontend/src/application/listeners/gruppiListeners.ts`
- Create: `frontend/src/application/album/trasferimentiAlbumGruppo.ts`
- Modify: `frontend/src/application/album/anteprimeAlbum.ts`
- Modify: `frontend/src/application/store/albumSlice.ts`
- Modify: `frontend/src/application/hooks/useAnteprimaAlbum.ts`
- Modify: `frontend/src/application/hooks/useScambioMessaggi.ts`
- Modify: `frontend/src/application/hooks/useGruppi.ts`
- Modify: `frontend/src/application/store/store.ts` (register group album transfer listener + cleanup on `gruppoEliminatoLocalmente`)
- Test: `frontend/src/application/listeners/__test__/messaggiListeners.test.ts`, `frontend/src/application/listeners/__test__/gruppiListeners.test.ts`, `frontend/src/application/album/__test__/trasferimentiAlbumGruppo.test.ts`, `frontend/src/application/album/__test__/anteprimeAlbum.test.ts`

**Interfaces:**
- Consumes: Task 1 (`generaMessaggioId`, `cifra(..., messageId)`, `cifraContenuto(..., messageId)` on 1-to-1 and groups) and Task 2 (`parseContenutoMessaggio`, `serialize*`, slice actions, `saveAlbum`, `deleteContactAlbums`).
- Produces:
  - `useScambioMessaggi(tacitusId)` returns `{ aggiornaBozza, invia, impostaRisposta, reagisci, visitaReazione }`
  - `useGruppi()` additionally exposes `impostaRispostaGruppo(groupId, rispostaA)`, `reagisciGruppo(groupId, targetMessageId, emoji)`, `visitaReazioneGruppo(groupId, messageId)`
  - `trasferimentiAlbumGruppo.ts`: `inviaAlbumGruppo(groupId, images): Promise<boolean>`, `riceviFrameAlbumGruppo(groupId, fromId, nickname, frame, suppressNotification): Promise<void>`, `registerAlbumGruppoListeners(startListening, getStore)`
  - `useAnteprimaAlbum(scopeId: TacitusId | GroupId, disabled: boolean, scope?: 'contatto' | 'gruppo')` supports both 1-to-1 and group album previews/sends.

- [ ] **Step 1: Write failing tests in `messaggiListeners.test.ts` and `gruppiListeners.test.ts`**
  - Test sending text uses `generaMessaggioId()` so sender's stored `message.id` equals receiver's decrypted `message.id`.
  - Test sending & receiving `chat.reply` (both 1-to-1 and group): clears `rispostaInCorso`, preserves `rispostaA`, triggers notification (unless draining), and rolls back message + restores `bozza` & `rispostaInCorso` on relay error.
  - Test sending & receiving `chat.reaction` (both 1-to-1 and group):
    - Receiving `emoji !== null` for existing message updates `messaggio.reazioni`, increments `nonLetti` when inactive, appends to `reazioniNonLette`, and dispatches `notificaMessaggioRichiesta`/`notificaGruppoRichiesta` (unless `drainingOfflineQueue`).
    - Receiving `emoji === null` removes reaction without notification or unread increment.
    - Receiving reaction for unknown `targetMessageId` ignores silently, does NOT notify/increment unread, and DOES dispatch `statoCrittograficoAggiornato()` (Review Focus #2).
    - Relay error on sent reaction rolls back sender's previous reaction state.

- [ ] **Step 2: Run listener tests to confirm failure**
  - Run: `npm --prefix frontend test -- src/application/listeners/__test__/messaggiListeners.test.ts src/application/listeners/__test__/gruppiListeners.test.ts`
  - Expected: FAIL.

- [ ] **Step 3: Implement reply & reaction handling in `messaggiListeners.ts`, `gruppiListeners.ts`, `useScambioMessaggi.ts`, `useGruppi.ts`**
  - In `messaggiListeners.ts`: use `generaMessaggioId()` on send; when `conversazione.rispostaInCorso` is set, send `chat.reply` via `cifraContenuto(..., messageId)`. On receive with `message.content !== undefined`, check `parseReconnectReceipt` → `parseContenutoMessaggio` (`chat.reply` / `chat.reaction`) → `riceviAlbum`. Handle `reazioneRichiesta` with optimistic dispatch + `pendingReaction` rollback map.
  - In `gruppiListeners.ts`: mirror exact logic for `invioMessaggioGruppoRichiesto`, `reazioneGruppoRichiesta`, and `processGroupMessage` (`chat.reply` / `chat.reaction` / `group.album.*`). Delete scoped group albums on `gruppoEliminatoLocalmente`.

- [ ] **Step 4: Write failing tests in `trasferimentiAlbumGruppo.test.ts`**
  - Given active ready group, When `inviaAlbumGruppo` sends 2 WebP images, Then it emits `group.album.start` + sequential `group.album.chunk` waiting for `messaggioGruppoConfermatoRelay` per chunk, saves to IndexedDB, and dispatches `messaggioGruppoInviato` with `album: { id, count: 2 }`.
  - Given receiver receives all chunks, Then WebP is validated, saved to IndexedDB, `messaggioGruppoRicevuto` dispatched with `album`, and notification emitted (suppressed if `suppressNotification`).
  - Given `album.preferenze.abilitate === false`, incoming `group.album.*` frames are ignored without error (Review Focus #3).
  - Given total chunks > 160, `inviaAlbumGruppo` rejects with clear Italian error message before sending any frame.

- [ ] **Step 5: Implement `trasferimentiAlbumGruppo.ts` and extend `albumSlice.ts`, `anteprimeAlbum.ts`, `useAnteprimaAlbum.ts`, `store.ts`**
  - Generalize `anteprime` and `progresso` keys in `albumSlice.ts` to accept `TacitusId | GroupId`.
  - Wire `inviaAnteprima(scopeId, scope)` to call `inviaAlbum` for `'contatto'` and `inviaAlbumGruppo` for `'gruppo'`.
  - Clean up in-flight group album transfers on `relayDisconnesso`, `gruppoEliminatoLocalmente`, `gruppoSciolto`, `membroGruppoRimosso`.

- [ ] **Step 6: Run all listener and album tests and commit**
  - Run: `npm --prefix frontend test -- src/application/listeners/ src/application/album/ src/application/hooks/`
  - Expected: PASS.
  - Commit: `feat(frontend): wire E2EE replies, reactions, and group photo album transfers`

---

### Task 4: Fix Mobile UX (Scroll Tastiera, Anti-Zoom/Auto-Zoom iOS, `::selection`) & Auto-Refresh Versione

**Files:**
- Modify: `frontend/index.html` (`maximum-scale=1.0, user-scalable=no`)
- Modify: `frontend/src/index.css` (`--selection-bg`/`--selection-ink` for light/dark/retro, `input/textarea/select` min `16px`, `emoji-picker` `--input-font-size: 16px`, mobile `touch-action: manipulation` keeping `.photo-viewer-zoom-area`, `@media (pointer: coarse)` bubble `user-select: none`)
- Modify: `frontend/src/ui/shell/AuthenticatedApplication.tsx` (`viewport.scale` guard + `gesturestart`/`gesturechange` prevention outside `.photo-viewer`)
- Create: `frontend/src/ui/conversation/useScrollToBottomOnKeyboard.ts`
- Modify: `frontend/vite.config.ts` (emit `dist/version.json` & define `__APP_BUILD_ID__`)
- Modify: `frontend/nginx.conf` (`no-store, no-cache, must-revalidate` for `/version.json` and `/index.html`)
- Create: `frontend/src/infrastructure/version/appVersionCheck.ts`
- Create: `frontend/src/ui/shell/UpdateRequiredDialog.tsx`
- Modify: `frontend/src/App.tsx` (mount version check listener + fallback `UpdateRequiredDialog`)
- Modify: `frontend/src/vite-env.d.ts` (declare `__APP_BUILD_ID__: string`)
- Test: `frontend/src/infrastructure/version/__test__/appVersionCheck.test.ts`, `frontend/src/ui/conversation/__test__/useScrollToBottomOnKeyboard.test.tsx`, `frontend/src/ui/shell/__test__/AuthenticatedApplication.test.tsx`

**Interfaces:**
- Consumes: `isTauri()` from `@tauri-apps/api/core`, `Dialog` / `Button` from `frontend/src/ui/kit/`.
- Produces:
  - `useScrollToBottomOnKeyboard(messagesRef: RefObject<HTMLDivElement | null>): { scrollToBottom: () => void; handleComposerFocus: () => void }`
  - `startAppVersionCheck(options: { currentBuildId: string; onFallbackRequired: () => void; reload?: () => void; fetchImpl?: typeof fetch; intervalMs?: number }): () => void`
  - `UpdateRequiredDialog({ open: boolean; onReload: () => void })`

- [ ] **Step 1: Write failing tests for `appVersionCheck.ts` and `useScrollToBottomOnKeyboard.ts`**
  - `appVersionCheck.test.ts`:
    - When `/version.json` returns matching `buildId`: does nothing.
    - When `/version.json` returns newer `buildId`: writes `sessionStorage['tacitus.reload-target-build']` and calls `reload()` automatically; checks again on `visibilitychange` (`visible`) and `online`.
    - When `sessionStorage['tacitus.reload-target-build']` already equals `remote.buildId`: does NOT call `reload()` again and invokes `onFallbackRequired()` instead (Review Focus #4).
    - When fetch fails or returns invalid JSON: ignores silently.
  - `useScrollToBottomOnKeyboard.test.tsx`:
    - When `handleComposerFocus()` is called, sets `messagesRef.current.scrollTop = scrollHeight` immediately and on next animation frame.
    - When `ResizeObserver` reports `.messages` height decreased while focused in composer or near bottom (<= 80px), scrolls to bottom.
  - `AuthenticatedApplication.test.tsx`:
    - When `visualViewport.scale` is `1.25` (pinch-zoomed) and `height` shrinks by > 100px, does NOT set `--viewport-height`.
    - `gesturestart` on `.messages` calls `preventDefault()`, while `gesturestart` inside `.photo-viewer` does NOT.

- [ ] **Step 2: Run tests to verify failure**
  - Run: `npm --prefix frontend test -- src/infrastructure/version/ src/ui/conversation/__test__/useScrollToBottomOnKeyboard.test.tsx`
  - Expected: FAIL.

- [ ] **Step 3: Implement mobile viewport/zoom/selection fixes, scroll hook, and version auto-refresh**
  - Update `frontend/index.html`, `frontend/src/index.css`, `frontend/src/ui/shell/AuthenticatedApplication.tsx`.
  - Create `useScrollToBottomOnKeyboard.ts`, `appVersionCheck.ts`, `UpdateRequiredDialog.tsx`, wire into `App.tsx`, `vite.config.ts`, `nginx.conf`, `vite-env.d.ts`.

- [ ] **Step 4: Run tests and build check, then commit**
  - Run: `npm --prefix frontend test -- src/infrastructure/version/ src/ui/conversation/__test__/useScrollToBottomOnKeyboard.test.tsx src/ui/shell/`
  - Expected: PASS.
  - Commit: `fix(mobile): lock zoom, scroll on keyboard open, fix selection contrast, and add auto-refresh`

---

### Task 5: UI Menu Contestuale Telegram-Style, Risposte Citate, Reazioni, Pulsante Salto & Foto nei Gruppi

**Files:**
- Create: `frontend/src/ui/conversation/MessageContextMenu.tsx` (desktop anchored popover + mobile fullscreen blurred overlay with isolated selectable bubble, top-6 adaptive emoji bar + `⌄` `EmojiPicker` + single *Rispondi* button)
- Create: `frontend/src/ui/conversation/ReplyQuote.tsx` (clickable quoted preview inside message bubble)
- Create: `frontend/src/ui/conversation/ReplyBanner.tsx` (preview bar above composer with `×` cancel)
- Create: `frontend/src/ui/conversation/MessageReactions.tsx` (grouped reaction pills beneath bubble with quick toggle)
- Create: `frontend/src/ui/conversation/UnreadReactionButton.tsx` (floating circular button above composer bottom-right with badge count to jump to unread reactions)
- Create: `frontend/src/ui/conversation/useMessageContextTrigger.ts` (handles desktop `contextmenu` respecting active text selection + mobile 420ms touch long-press with 10px movement cancel & haptic)
- Modify: `frontend/src/ui/emoji/EmojiComposer.tsx` (expose `inputRef` / `onFocus` / `onEscapeWhenIdle` so selecting Reply focuses textarea, focus scrolls chat to bottom, and Escape cancels active reply)
- Modify: `frontend/src/ui/conversation/MessageComposer.tsx` (accept `scope?: 'contatto' | 'gruppo'`, `replyTo`, `replyAuthor`, `onCancelReply`, `onFocusInput`, `focusSignal`)
- Modify: `frontend/src/ui/conversation/Conversation.tsx` (integrate `useScrollToBottomOnKeyboard`, `MessageContextMenu`, `ReplyQuote`, `MessageReactions`, `UnreadReactionButton`, jump-and-highlight animation)
- Modify: `frontend/src/ui/groups/GroupConversation.tsx` (integrate same reply/reaction/context-menu/jump/scroll UX PLUS enable photo albums: `MessageComposer` with `scope="gruppo"`, `AlbumGallery` in `GroupMessage`, and `PhotoViewer`)
- Modify: `frontend/src/index.css` (styles for `.message-context-backdrop`, `.message-context-sheet`, `.message-context-popover`, `.reaction-bar`, `.reply-quote`, `.reply-banner`, `.message-reactions`, `.unread-reaction-jump`, `.message-highlighted` pulse animation across all 3 themes & mobile/desktop)
- Test: `frontend/src/ui/conversation/__test__/MessageContextMenu.test.tsx`, `frontend/src/ui/conversation/__test__/Conversation.test.tsx`, `frontend/src/ui/conversation/__test__/MessageComposer.test.tsx`, `frontend/src/ui/groups/__test__/GroupConversation.test.tsx`

**Interfaces:**
- Consumes: Task 2 (`RiferimentoRisposta`, `estrattoRisposta`, `leggiEmojiRapide`, `registraEmojiReazione`), Task 3 (`useScambioMessaggi`, `useGruppi`, `useAnteprimaAlbum`), Task 4 (`useScrollToBottomOnKeyboard`).
- Produces: Complete end-user UI for 1-to-1 and group chats.

- [ ] **Step 1: Write failing component tests for `MessageContextMenu`, `Conversation`, and `GroupConversation`**
  - `MessageContextMenu.test.tsx`:
    - Desktop right-click without text selection opens popover with 6 quick emojis, `⌄` expand button, and ONLY **Rispondi** action; clicking an emoji records frequency & triggers `onReact`, clicking **Rispondi** triggers `onReply`.
    - Desktop right-click WITH active `window.getSelection()` does NOT open the menu (Review Focus #5).
    - Mobile touch `pointerdown` held ≥ 420ms opens fullscreen blurred overlay with isolated bubble (`data-selectable="true"`), 6 quick emojis + `⌄`, and ONLY **Rispondi**.
    - Mobile touch `pointerdown` followed by `pointermove` > 10px cancels timer and does NOT open overlay (Review Focus #1).
  - `Conversation.test.tsx` & `GroupConversation.test.tsx`:
    - Clicking **Rispondi** displays `ReplyBanner`, focuses composer textarea, and sending dispatches reply; clicking `ReplyQuote` highlights target bubble.
    - Receiving reactions renders reaction pills (toggleable on click) and `UnreadReactionButton` with count; clicking `UnreadReactionButton` jumps to target message and decrements/clears queue.
    - `GroupConversation` renders photo picker button, album preview, `AlbumGallery` for group album messages, and opens `PhotoViewer`.

- [ ] **Step 2: Run component tests to confirm failure**
  - Run: `npm --prefix frontend test -- src/ui/conversation/ src/ui/groups/`
  - Expected: FAIL.

- [ ] **Step 3: Implement UI components, hooks, and CSS**
  - Follow all `AGENTS.md` rules strictly (`const name = () => {}`, named JSX handlers, no inline handler bodies, no HTML outside `frontend/src/ui/`).
  - Clamp desktop popover coordinates inside viewport bounds; close overlay/popover on backdrop click, `Escape`, or conversation switch.
  - In `MessageContextMenu` mobile overlay, render the focused message preview with `user-select: text` while chat bubbles use `@media (pointer: coarse) { user-select: none }`.

- [ ] **Step 4: Run all frontend unit/component tests, lint, format, and typecheck**
  - Run: `npm --prefix frontend run format && npm --prefix frontend run lint && npm --prefix frontend test && npm --prefix frontend run typecheck`
  - Expected: 0 lint errors, all tests PASS, clean typecheck.

- [ ] **Step 5: Commit**
  - Commit: `feat(ui): add Telegram-style reply/reaction menu, unread reaction jump, and group photos`

---

### Task 6: Playwright E2E, Version Bump `2.1.0`, `CHANGELOG.md` & Verifica Completa

**Files:**
- Create or modify: `frontend/e2e/risposte-reazioni.spec.ts` (Playwright E2E for 1-to-1 & group replies, reactions, adaptive top-6, jump button, group photo album, mobile long-press overlay, mobile keyboard scroll & selection CSS)
- Modify: `frontend/package.json` (`"version": "2.1.0"`)
- Modify: `frontend/package-lock.json` (root package version `"2.1.0"`)
- Modify: `protocol/Cargo.toml` (`version = "2.1.0"`)
- Modify: `backend/Cargo.toml` (`version = "2.1.0"`)
- Modify: `frontend/src-tauri/Cargo.toml` (`version = "2.1.0"`)
- Modify: `Cargo.lock` & `frontend/src-tauri/Cargo.lock` (updated via cargo check/test)
- Modify: `CHANGELOG.md` (add `## 2.1.0` section in plain Italian)

**Interfaces:**
- Consumes: All Tasks 1–5 + existing Playwright helpers in `frontend/e2e/`.
- Produces: Verified, release-ready Tacitus `2.1.0` on `main`.

- [ ] **Step 1: Write Playwright E2E suite `frontend/e2e/risposte-reazioni.spec.ts`**
  - Two-peer E2E (desktop): Alice sends message → Bob right-clicks to reply and react → Alice sees quoted reply, reaction pill, unread badge + jump button → clicking jump button highlights original message; Alice reacts from full picker and confirms top-6 updates.
  - Group E2E: Alice & Bob in group → send photo album in group → Bob sees gallery, opens PhotoViewer, replies to album, and reacts.
  - Mobile viewport E2E: verify `maximum-scale=1.0`, `input`/`select` computed `font-size >= 16px`, `::selection` contrast differs from `--outgoing`, long-press opens blurred Telegram overlay with selectable bubble and ONLY *Rispondi*, and focusing composer keeps last message in view.

- [ ] **Step 2: Bump version to `2.1.0` across manifests & update `CHANGELOG.md`**
  - Update `frontend/package.json`, `protocol/Cargo.toml`, `backend/Cargo.toml`, `frontend/src-tauri/Cargo.toml`, lockfiles, and add `## 2.1.0` in `CHANGELOG.md`.

- [ ] **Step 3: Run complete local verification suite**
  - Run: `cargo test --workspace`
  - Run: `npm --prefix frontend run format:check && npm --prefix frontend run lint && npm --prefix frontend test && npm --prefix frontend run typecheck && npm --prefix frontend run build`
  - Run: `npm --prefix frontend run test:e2e`
  - Expected: ALL pass with zero errors.

- [ ] **Step 4: Commit `2.1.0` E2E, version bump, and changelog**
  - Commit: `chore(release): prepare Tacitus 2.1.0 with E2E coverage and changelog`
  - (After final review & merge to `main`: push `main`, wait for Backend + Frontend CI deploy to K3s, verify production, tag `2.1.0`, and publish GitHub Release `2.1.0`.)

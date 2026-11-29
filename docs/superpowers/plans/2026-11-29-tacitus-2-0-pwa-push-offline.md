# Tacitus 2.0.0 Addendum — PWA, Web Push & Offline Delivery (P2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add installable PWA support (iOS & Android), VAPID Web Push notifications (RFC 8291), encrypted P2 asynchronous offline delivery for 1-to-1 and Group chats backed by SQLite on a K3s PVC, and a user-friendly Italian `CHANGELOG.md` for Tacitus `2.0.0`.

**Architecture:** `protocol/` adds bounded `skipped_keys` to `PeerSession` and JSON state export/import for `PeerSession`, `GroupSenderKey`, and `GroupReceiverKey` so the frontend can persist ratchet & sender-key states atomically inside its existing AES-256-GCM local snapshot. `backend/` adds a bundled SQLite store (`DATABASE_PATH` / `:memory:` in tests) for verified relationships, blocks, group metadata, bounded TTL offline queues, and Web Push subscriptions, plus a dedicated async anti-SSRF Web Push worker (`rustls` + `webpki-roots`). `frontend/` adds PWA manifest/icons/Service Worker, Web Push subscription management, offline-capable composers (text-only while offline; Albums remain online-only), and `queue.drained`-ordered ratchet recovery.

**Tech Stack:** Rust 1.96 (`rusqlite` `bundled`, `reqwest` `rustls-tls-webpki-roots`, `aes-gcm`, existing `p256`/`hkdf`/`aes-gcm-siv`/`axum`/`tokio`), React 19 + Redux Toolkit + TypeScript + Vitest + Playwright, Nginx, K3s PVC (`local-path` `1Gi`).

**Spec:** `docs/superpowers/specs/2026-11-29-tacitus-2-0-pwa-push-offline-design.md`

## Global Constraints

- Follow `AGENTS.md` frontend rules strictly: `const name = () => {}`, named JSX event handlers only, HTML in `frontend/src/ui/`, Given/When/Then tests in owning `__test__/`, no generic `utils`/`common`/`constants`, validate untrusted input once at adapter seams, keep `PeerSession`/`GroupSenderKey`/`GroupReceiverKey`/ServiceWorker/PushSubscription outside Redux.
- Preserve `1.4.0` online-only 1-to-1 compatibility via the `"offline_delivery"` capability in `auth.respond.features`: `offline_capable = 1` ONLY when both peers advertise `"offline_delivery"`. `1.4.0` peers keep 30s relationship expiry and never receive `queue.drained` or offline queueing.
- Zero plaintext on server, zero permanent message history (deleted immediately upon delivery or after 7-day TTL), zero PII in Web Push payloads (`{"v":1,"event":"new_message"}` → generic `"Tacitus"` / `"Hai ricevuto un nuovo messaggio"`), zero PII in `/metrics`.
- Queue limits pinned by spec: TTL `7 days` (`604_800s`), max `200` text messages per recipient (`offline_queue_full`; in groups 1 full recipient never blocks others), separate reserve of `64` control frames per recipient (revocations, dissolutions, invites/responses, pairwise handshakes/sender keys), max `48 KiB` payload, max `5` PushSubscriptions per `tacitus_id`, Web Push coalescing max 1 push per 5s per recipient, anti-SSRF (HTTPS only, zero redirects, reject loopback/private/link-local/metadata IPs, 5s timeout).
- Albums remain online-only (disabled in composer when 1-to-1 contact is offline).
- `CHANGELOG.md` written in plain, non-technical Italian prose for everyday users covering `0.1.0` through `2.0.0`.
- Full verification gate: `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked -- -D warnings`, `cargo test --locked`, `npm --prefix frontend run lint`, `npm --prefix frontend test`, `npm --prefix frontend run typecheck`, `npm --prefix frontend run build`, and `npm --prefix frontend run test:e2e`.

## Review Focus

1. **Ratchet survival across 7-day TTL expiry or `offline_queue_full`:** `PeerSession` bounded `skipped_keys` (`MAX_SKIP = 64`) allows decrypting message `N+1` when message `N` expired or was rejected, without bricking the session. → Pinned in Task 1 and Task 5 tests.
2. **Offline queue drained before SIGMA-I replacement:** Backend emits `queue.drained` strictly after flushing all queued frames; client decrypts queued frames on its persisted `PeerSession` before accepting/initiating any replacement `offer`. → Pinned in Task 2 and Task 5 tests.
3. **Blocked user cannot enqueue offline messages or trigger Web Push across restarts:** SQLite `blocks` persists blocks across pod restarts and rejects offline queueing and Web Push for blocked pairs in both 1-to-1 and Groups. → Pinned in Task 2 and Task 3 tests.
4. **Anti-SSRF & non-blocking Web Push worker:** Malicious `push.subscribe` endpoints (`http://`, `localhost`, `127.0.0.1`, `169.254.169.254`, `10.x`, `[::1]`) are rejected at validation AND before outbound connect; slow/failing push endpoints never block `RelayActor`, and HTTP `404`/`410` deletes stale subscriptions. → Pinned in Task 3 tests.
5. **Group Sender Keys stability across offline/online vs membership change:** Going offline does NOT rotate `SenderKey`; removing/leaving/adding a member DOES rotate `SenderKey` and queues encrypted rotations to offline paired members; messages from an un-paired new member before key exchange are skipped cleanly without error toast. → Pinned in Task 5 and Task 6 tests.

---

### Task 1: Protocollo (`protocol/`) — `skipped_keys` su `PeerSession` & Export/Import Stato Crittografico

**Files:**
- Modify: `protocol/src/lib.rs`
- Modify: `protocol/src/groups.rs`
- Test: `protocol/tests/protocol.rs`

**Interfaces:**
- Consumes: existing `PeerSession`, `Ratchet`, `GroupSenderKey`, `GroupReceiverKey`.
- Produces (Rust + WASM exports):
  - `PeerSession::export_state_json(&self) -> Result<String, ProtocolError>` (WASM `exportStateJson(): string`)
  - `PeerSession::import_state_json(own: IdentityDocument, expected_peer: &[u8], json: &str) -> Result<PeerSession, ProtocolError>` (WASM `PeerSession.importStateJson(own: IdentityDocument, expectedPeerId: string, json: string): PeerSession`)
  - `GroupSenderKey::export_state_json(&self) -> Result<String, ProtocolError>` & `GroupSenderKey::import_state_json(group_id: &[u8], sender_id: &[u8], json: &str) -> Result<GroupSenderKey, ProtocolError>` (+ WASM `exportStateJson` / `importStateJson`)
  - `GroupReceiverKey::export_state_json(&self) -> Result<String, ProtocolError>` & `GroupReceiverKey::import_state_json(group_id: &[u8], sender_id: &[u8], json: &str) -> Result<GroupReceiverKey, ProtocolError>` (+ WASM `exportStateJson` / `importStateJson`)
  - Bounded `skipped_keys` (`MAX_SKIP = 64`, keyed by `(ratchet_key: [u8; 32], message_number: u32)`, zeroized on consume/evict/`Drop`) inside `Ratchet` & `PeerSession::decrypt`.

- [ ] **Step 1: Write failing protocol tests in `protocol/tests/protocol.rs`**
  - `peer_session_handles_skipped_messages_across_dh_ratchets_and_rejects_replay_and_excessive_skip`
  - `peer_session_exports_and_imports_ready_state_and_rejects_identity_mismatch`
  - `group_sender_and_receiver_keys_export_and_import_state_preserving_skipped_keys`
- [ ] **Step 2: Run `cargo test -p tacitus-protocol --locked` to verify RED**
- [ ] **Step 3: Implement `skipped_keys` + `export_state_json`/`import_state_json` in `protocol/src/lib.rs` and `protocol/src/groups.rs` (including WASM bindings and zeroization on `Drop`/eviction)**
- [ ] **Step 4: Run `cargo fmt --all --check`, `cargo test -p tacitus-protocol --locked`, `cargo clippy -p tacitus-protocol --all-targets --locked -- -D warnings`, and `npm --prefix frontend run protocol:build`**
- [ ] **Step 5: Commit (`feat(protocol): add PeerSession skipped keys and encrypted-snapshot state export/import`)**

---

### Task 2: Backend — Store SQLite, Coda Offline (1-a-1 & Gruppi), `queue.drained` & `offline_delivery`

**Files:**
- Modify: `backend/Cargo.toml`, `Cargo.lock` (add `rusqlite = { version = "0.37", features = ["bundled"] }` — or latest compatible stable in crates.io)
- Create: `backend/src/infrastructure/storage/mod.rs`
- Create: `backend/src/infrastructure/storage/sqlite_store.rs`
- Modify: `backend/src/infrastructure/mod.rs`
- Modify: `backend/src/infrastructure/configurazione.rs` (`DATABASE_PATH: Option<PathBuf>`)
- Modify: `backend/src/infrastructure/osservabilita.rs` (add 4 new Prometheus metrics: `tacitus_offline_queue_depth`, `tacitus_offline_queue_total`, `tacitus_web_push_subscriptions`, `tacitus_web_push_total`, plus `offline_queue_full` error code)
- Modify: `backend/src/application/relay/{comandi.rs, eventi.rs, mod.rs, stato.rs, stato/registrazione.rs, stato/relazioni.rs, stato/sessioni.rs, stato/gruppi.rs}`
- Modify: `backend/src/infrastructure/protocol_v3/{frame.rs, frame/server.rs}`
- Modify: `backend/src/infrastructure/actors/tokio_relay_actor.rs`
- Modify: `backend/src/infrastructure/websocket/{connessione.rs, autenticazione.rs}`
- Modify: `backend/src/main.rs`
- Test: `backend/tests/offline_queue.rs`

**Interfaces:**
- Consumes: `tacitus_protocol` from Task 1.
- Produces:
  - `SqliteStore` (`open(path: Option<&Path>)`, tables `identities_meta`, `blocks`, `verified_relationships`, `group_rooms`, `group_members`, `group_invites`, `group_revocations`, `group_dissolutions`, `offline_queue`, `push_subscriptions`, 7-day TTL expiry sweeper).
  - Wire changes:
    - `auth.respond.features` recognizes `"offline_delivery"`.
    - `group.state.members[]` includes `online: bool`.
    - `queue.drained { v: 3 }` emitted after FIFO drain for `"offline_delivery"` sessions.
    - `message.sent` / `group.message.sent` add optional `queued?: bool` / `queued_count?: u32`.
    - `error` adds `offline_queue_full`.
    - Internal hook/callback or channel event when an offline item is enqueued for `recipient_id` so Task 3's Web Push worker sends a push notification.

- [ ] **Step 1: Write failing integration tests in `backend/tests/offline_queue.rs`**
  - 1-to-1 offline message delivery across >30s expiry AND full backend/Relay restart using on-disk SQLite temp file, FIFO drain before `queue.drained`, immediate delete on delivery.
  - `1.4.0` peer (without `"offline_delivery"`) retains 30s relationship teardown, receives no `queue.drained`, and rejects offline sends cleanly.
  - Blocked peer (persisted in SQLite across restart) cannot enqueue offline 1-to-1 or group messages.
  - Group offline delivery: messages, invites, accept/decline, `group.member.left`, `group.member.removed`, `group.dissolved`, and `group.pairwise.send` (`handshake` & `sender_key`) queued for offline verified members; `group.state` reports all verified members with `online: bool`; 1 full member does not block other members.
  - Queue caps & TTL: 200 text-message cap returns `offline_queue_full` while control frames use separate 64-slot reserve; expired rows (>7 days) purged cleanly and reflected in metrics.
- [ ] **Step 2: Run `cargo test -p tacitus-backend --test offline_queue` to verify RED**
- [ ] **Step 3: Implement `SqliteStore`, Relay SQLite integration, offline queue enqueue/drain/expiry, `queue.drained`, and new Prometheus metrics**
- [ ] **Step 4: Run `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked -- -D warnings`, `cargo test --locked`**
- [ ] **Step 5: Commit (`feat(backend): add SQLite store and P2 offline queue for 1-to-1 and group messaging`)**

---

### Task 3: Backend — Web Push VAPID (RFC 8291), Anti-SSRF Async Worker, `deploy/backend.yaml` PVC & Grafana Panels

**Files:**
- Modify: `backend/Cargo.toml`, `Cargo.lock` (add `aes-gcm` + `reqwest = { version = "0.12", default-features = false, features = ["rustls-tls-webpki-roots"] }` — or compatible versions with zero OpenSSL)
- Create: `backend/src/infrastructure/push/mod.rs`
- Create: `backend/src/infrastructure/push/vapid.rs` (ES256 JWT signing with `p256` + `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT`)
- Create: `backend/src/infrastructure/push/rfc8291.rs` (RFC 8291 `aes128gcm` payload encryption for generic `{"v":1,"event":"new_message"}`)
- Create: `backend/src/infrastructure/push/worker.rs` (bounded async `mpsc` worker, 5s per-recipient coalescing, 5s timeout, zero redirects, DNS/IP anti-SSRF check, auto-delete on `404`/`410`, Prometheus counters)
- Modify: `backend/src/infrastructure/configurazione.rs` (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`)
- Modify: `backend/src/infrastructure/protocol_v3/{frame.rs, frame/server.rs}` (`auth.ready.vapid_public_key`, `push.subscribe`, `push.subscribed`, `push.unsubscribe`, `push.unsubscribed`)
- Modify: `backend/src/application/relay/{comandi.rs, eventi.rs, stato.rs, stato/registrazione.rs}`
- Modify: `backend/src/infrastructure/actors/tokio_relay_actor.rs`
- Modify: `backend/src/infrastructure/websocket/connessione.rs`
- Modify: `backend/src/main.rs`
- Modify: `deploy/backend.yaml` (add `PersistentVolumeClaim` `tacitus-backend-data` `1Gi` `local-path`, mount `/var/lib/tacitus`, `fsGroup: 65532`, `DATABASE_PATH`, optional `tacitus-vapid` Secret envFrom/env)
- Modify: `deploy/monitoring/dashboards/tacitus-platform.json` (add panels for offline queue depth/rate and Web Push sent/gone/failed/coalesced)
- Test: `backend/tests/web_push.rs`

**Interfaces:**
- Consumes: `SqliteStore` push_subscriptions table & offline enqueue events from Task 2.
- Produces:
  - Wire frames: `auth.ready { vapid_public_key? }`, `push.subscribe`, `push.subscribed`, `push.unsubscribe`, `push.unsubscribed`.
  - Non-blocking Web Push worker delivering RFC 8291 `aes128gcm` generic notifications with VAPID `Authorization: vapid t=..., k=...`.

- [ ] **Step 1: Write failing tests in `backend/tests/web_push.rs`**
  - RFC 8291 encryption round-trip verification (decrypt with subscriber P-256 key + auth secret -> exact `{"v":1,"event":"new_message"}`).
  - VAPID ES256 JWT header/claims/signature verification.
  - Anti-SSRF validation rejects `http://`, `localhost`, `127.0.0.1`, `10.0.0.1`, `169.254.169.254`, `[::1]`, oversized endpoints, invalid `p256dh`/`auth`, and enforces max `5` subscriptions per identity.
  - WebSocket `push.subscribe` / `push.unsubscribe` persistence + `auth.ready.vapid_public_key` exposure; mock HTTP push server (via test-only custom push transport / allow-loopback test hook) verifies coalescing (5s window), `410 Gone` auto-deletion, and Prometheus `tacitus_web_push_total` / `tacitus_web_push_subscriptions` updates.
- [ ] **Step 2: Run `cargo test -p tacitus-backend --test web_push` to verify RED**
- [ ] **Step 3: Implement `push/` modules, wire frames, worker integration, `deploy/backend.yaml` PVC/VAPID config, and Grafana platform dashboard panels**
- [ ] **Step 4: Run `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked -- -D warnings`, `cargo test --locked`, and validate `deploy/backend.yaml` + `tacitus-platform.json`**
- [ ] **Step 5: Commit (`feat(backend): add VAPID RFC 8291 Web Push worker and K3s SQLite PVC config`)**

---

### Task 4: Frontend — PWA (`manifest.webmanifest`, Icone, `/sw.js`, `nginx.conf`) & Web Push UI

**Files:**
- Create: `frontend/public/manifest.webmanifest`
- Create: `frontend/public/sw.js`
- Create: `frontend/public/icons/icon-192.png`
- Create: `frontend/public/icons/icon-512.png`
- Create: `frontend/public/icons/icon-maskable-512.png`
- Create: `frontend/public/icons/apple-touch-icon.png`
- Modify: `frontend/index.html`
- Modify: `frontend/nginx.conf`
- Create: `frontend/src/infrastructure/notifications/webPush.ts`
- Create: `frontend/src/infrastructure/notifications/__test__/webPush.test.ts`
- Modify: `frontend/src/infrastructure/relay/{relayFrame.ts, relayConnection.ts}` (`auth.ready.vapid_public_key`, `iscriviPush`, `disiscriviPush`, `push.subscribed`, `push.unsubscribed`)
- Modify: `frontend/src/application/store/{eventi.ts, notificheSlice.ts}`
- Modify: `frontend/src/application/hooks/{useRelayConnection.ts, useNotifications.ts}`
- Modify: `frontend/src/ui/shell/AppHeader.tsx`
- Modify: `frontend/src/ui/shell/__test__/AppHeader.test.tsx`

**Interfaces:**
- Consumes: `auth.ready.vapid_public_key`, `push.subscribe`, `push.unsubscribe` from Task 3.
- Produces:
  - Installable PWA (`manifest.webmanifest`, icons, `/sw.js` showing generic `"Tacitus"` / `"Hai ricevuto un nuovo messaggio"` push notifications and focusing/opening `/` on click).
  - `webPush.ts`: `webPushSupported()`, `isIosBrowserNotInstalled()`, `syncWebPushSubscription(vapidPublicKey, sendSubscribe)`, `unsubscribeWebPush(sendUnsubscribe)` — wired to `Notifiche` toggle, `relayConnesso`, and `Cancella dati`.

- [ ] **Step 1: Write failing unit tests in `webPush.test.ts` and `AppHeader.test.tsx` (Given, When, Then)**
  - `webPush.test.ts`: registers `/sw.js`, converts Base64URL VAPID key to `Uint8Array`, subscribes via `PushManager`, sends `push.subscribe` with Base64URL `p256dh`/`auth`, unsubscribes and sends `push.unsubscribe`, detects iOS Safari non-standalone vs standalone cleanly.
  - `AppHeader.test.tsx`: shows iOS Add-to-Home-Screen guidance when on iOS Safari non-standalone; subscribes/unsubscribes Web Push when toggling `Notifiche` with `vapidPublicKey` available.
- [ ] **Step 2: Run focused Vitest to verify RED**
- [ ] **Step 3: Generate crisp Tacitus PNG app icons (192, 512, maskable-512, 180 apple-touch-icon), create `manifest.webmanifest` & `sw.js`, update `index.html` & `nginx.conf`, and implement `webPush.ts` + Redux/hooks/UI wiring**
- [ ] **Step 4: Run `npm --prefix frontend test`, `npm --prefix frontend run lint`, `npm --prefix frontend run typecheck`, `npm --prefix frontend run build`, and Prettier check on touched files**
- [ ] **Step 5: Commit (`feat(frontend): add installable PWA manifest, Service Worker, and Web Push UI`)**

---

### Task 5: Frontend — Persistenza Cifrata Ratchet & Sender Keys, Consegna Offline 1-a-1 & Gruppi, `queue.drained`

**Files:**
- Modify: `frontend/src/infrastructure/secure-session/{sessioniSicure.ts, sessioniGruppo.ts}`
- Modify: `frontend/src/infrastructure/secure-session/__test__/{sessioniSicure.test.ts, sessioniGruppo.test.ts}`
- Modify: `frontend/src/infrastructure/persistence/localPersistence.ts`
- Modify: `frontend/src/infrastructure/persistence/__test__/localPersistence.test.ts`
- Modify: `frontend/src/infrastructure/relay/{relayFrame.ts, relayConnection.ts}`
- Modify: `frontend/src/application/store/{eventi.ts, relazioniSlice.ts, sessioniSicureSlice.ts, gruppiSlice.ts, selectors.ts}`
- Modify: `frontend/src/application/store/__test__/{messaggistica.test.ts, gruppi.test.ts}`
- Modify: `frontend/src/application/listeners/{sessioniSicureListeners.ts, messaggiListeners.ts, gruppiListeners.ts, persistenzaListeners.ts}`
- Modify: `frontend/src/application/listeners/__test__/{messaggiListeners.test.ts, gruppiListeners.test.ts, persistenzaListeners.test.ts}`
- Modify: `frontend/src/application/hooks/{useIdentitaLocale.ts, useRelayConnection.ts}`
- Modify: `frontend/src/ui/conversation/{Conversation.tsx, MessageComposer.tsx}`
- Modify: `frontend/src/ui/groups/GroupConversation.tsx`
- Modify: `frontend/src/ui/contacts/ConversationList.tsx`
- Modify: `frontend/src/ui/groups/__test__/GroupConversation.test.tsx`

**Interfaces:**
- Consumes: Task 1 WASM `exportStateJson` / `importStateJson` (`PeerSession`, `GroupSenderKey`, `GroupReceiverKey`), Task 2 wire frames (`offline_delivery`, `queue.drained`, `group.state.members[].online`, `offline_queue_full`, `queued`).
- Produces:
  - Atomic encrypted persistence of 1-to-1 `PeerSession`s and Group pairwise/SenderKey/ReceiverKey states in `localPersistence.ts` (never in Redux!).
  - Restored sessions ready on startup before WS connects; 1-to-1 text composer enabled when relay is `online` and `sessioneSicura === 'pronta'` even if contact is `offline` (photo attachment disabled while contact is offline); Group composer enabled when relay is `online` and SenderKey is distributed to >=1 member (online or offline).
  - `queue.drained` gating before initiating/accepting replacement SIGMA-I handshakes; symmetric recovery when one peer lacks a persisted session (`ownId < peerId` tie-breaker).
  - Group `SenderKey` rotates ONLY on membership change (remove/leave/new member), NOT on offline disconnect; unknown `(senderId, keyId)` from never-paired peer gracefully skipped without error toast.

- [ ] **Step 1: Write failing tests (Given, When, Then)**
  - `localPersistence.test.ts`: round-trips encrypted `sessioniSicure` + `sessioniGruppo` snapshots alongside messages and remains backwards-compatible with snapshots lacking them.
  - `sessioniSicure.test.ts` & `messaggiListeners.test.ts`: persists and restores `PeerSession`, allows encrypting/sending 1-to-1 text while contact is `offline`, decrypts queued messages arriving before `queue.drained`, defers replacement `offer` until `queue.drained`, and keeps `1.4.0` peers online-only.
  - `sessioniGruppo.test.ts` & `gruppiListeners.test.ts`: persists/restores `GroupSenderKey` + `GroupReceiverKey` + pairwise `PeerSession`s, does NOT rotate `SenderKey` on `group.member.offline`, DOES rotate on `group.member.removed` / `group.member.left` / new member, queues pairwise `sender_key` to offline paired members, silently skips unknown `(senderId, keyId)` messages from un-paired peers.
  - `GroupConversation.test.tsx` & `Conversation.tsx` / `MessageComposer.tsx`: offline 1-to-1 enables text composer with offline placeholder and disables photo attachment; offline group with distributed SenderKey enables text composer.
- [ ] **Step 2: Run focused Vitest to verify RED**
- [ ] **Step 3: Implement session export/import persistence, `queue.drained` flow, offline sending/receiving for 1-to-1 and Groups, and UI offline states**
- [ ] **Step 4: Run `npm --prefix frontend test`, `npm --prefix frontend run lint`, `npm --prefix frontend run typecheck`, `npm --prefix frontend run build`, and Prettier check on touched files**
- [ ] **Step 5: Commit (`feat(frontend): persist E2EE ratchets and enable P2 offline 1-to-1 and group messaging`)**

---

### Task 6: `CHANGELOG.md` (Prosa Utente in Italiano), Documentazione, E2E Offline/PWA & Verifica Completa

**Files:**
- Create: `CHANGELOG.md`
- Modify: `README.md`
- Modify: `PRODUCT.md`
- Modify: `frontend/CONTEXT.md`
- Modify: `backend/CONTEXT.md`
- Modify: `frontend/e2e/tacitus-2-0.spec.ts`

**Interfaces:**
- Consumes: All features from Tasks 1–5 (plus earlier 2.0.0 work).
- Produces: Complete user-facing Italian `CHANGELOG.md` (`0.1.0` → `2.0.0`), updated docs & glossaries (documenting PWA, Web Push VAPID Secret setup, SQLite PVC, P2 offline queue TTL/limits, honest online-only Albums), live Playwright E2E coverage for PWA manifest/SW + offline 1-to-1 delivery + offline Group delivery + Web Push subscription.

- [ ] **Step 1: Write `CHANGELOG.md` in plain, accessible Italian prose covering `2.0.0`, `1.4.0`, `1.3.1`, `1.3.0`, `1.2.0`, `1.1.0`, `1.0.0`, and `0.1.0` (zero technical jargon)**
- [ ] **Step 2: Update `README.md`, `PRODUCT.md`, `frontend/CONTEXT.md`, and `backend/CONTEXT.md`**
- [ ] **Step 3: Add Playwright E2E tests in `frontend/e2e/tacitus-2-0.spec.ts` covering:**
  - PWA `/manifest.webmanifest` and `/sw.js` served cleanly with valid manifest fields.
  - 1-to-1 offline delivery: Alice and Bob match online → Bob closes browser completely → Alice sends message while Bob is offline → Bob reopens browser and receives/decrypts Alice's message automatically without re-handshake!
  - Group offline delivery: Alice creates group with Bob & Carol → Carol closes browser → Alice sends group message while Carol is offline → Bob sees it live AND Carol receives/decrypts it automatically upon reopening!
- [ ] **Step 4: Run the complete verification suite:**
  - `cargo fmt --all --check`
  - `cargo clippy --workspace --all-targets --locked -- -D warnings`
  - `cargo test --locked`
  - `npm --prefix frontend run lint`
  - `npm --prefix frontend test`
  - `npm --prefix frontend run typecheck`
  - `npm --prefix frontend run build`
  - `npm --prefix frontend run test:e2e`
- [ ] **Step 5: Commit (`docs: add user-friendly CHANGELOG.md and verify Tacitus 2.0.0 PWA/offline E2E`) — do NOT create tag `2.0.0` yet (controller runs final whole-branch review first)**

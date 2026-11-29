# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Tacitus uses one React web interface as an installable Progressive Web App (PWA) in browsers (supporting Web Push on Android and iOS Safari 16.4+ when added to the Home Screen) and in Tauri apps for Android and iOS. Mobile apps provide native identity storage and notifications; the interface shares its design language across platforms.

## Users

People who know each other and want private conversations. They exchange their
Tacitus IDs through an existing channel, arrange to be online together for
initial contact consent, and can then exchange asynchronous text messages even
when offline. The primary audience and the current product constraints were
confirmed by the maintainer during init.

## Product Purpose

Enable people who know each other to establish consensual 1-to-1 Contatti (asynchronous encrypted text and online-only photo Albums) and private E2EE Gruppi (asynchronous encrypted text via Sender Keys) without creating accounts or entrusting plaintext message contents to the server. Success means participants understand consent, online-only media vs. asynchronous text delivery, establish end-to-end encrypted sessions, and communicate reliably across online and offline periods.

## Positioning

Device-bound Identità, reciprocal contact consent (persisted for `2.0.0` pairs alongside signed Ricevute di riconnessione), Creator-signed Group certificates, encrypted local session persistence, and an opaque zero-plaintext relay with temporary encrypted offline queueing replace accounts, public directories, and permanent server chat storage. Conversazioni, Group histories, and cryptographic states persist locally in encrypted device storage.

## Operating Context

- Create an Identità locale with an immutable nickname and a Tacitus ID.
- Share the Tacitus ID and enter the other person's ID. Both people must be online and express an Intento di contatto before a Relazione forms. Once matched between `2.0.0` clients (`offline_delivery`), the relationship and encrypted Double Ratchet state persist across disconnects and server restarts so both peers can exchange text messages even when the recipient is offline (held encrypted on the relay for up to 7 days and deleted immediately upon delivery). Legacy `1.4.0` peers keep 30-second online-only semantics with `Ricevuta di riconnessione` or `Riattiva`.
- Open a Conversazione to send text (online or queued when the `2.0.0` Contatto is offline) or prepare an Anteprima Album. Photo Albums remain strictly online-only: the photo picker, dropzone, and image paste are disabled while the Contatto is offline, and photo bytes are sent only after the recipient's consent permits transmission.
- Create a Gruppo from saved Contatti (3–32 printable characters). The Creatore manages invites (`Aggiunti` / `In attesa` tabs once members accept, or pending-only before any acceptance), removes members (with epoch revocation and optional re-invite), or dissolves the Gruppo globally (`Elimina Gruppo`). Verified Membri del Gruppo exchange text messages using persisted Sender Keys both live and asynchronously when some members are offline (queued encrypted up to 7 days; Sender Keys rotate only on membership changes, not temporary disconnects). Removed members and members of dissolved Gruppi keep read-only encrypted local history until they run `Elimina cronologia locale`.
- Manage photo consent, removal, and blocking per Contatto. Global settings govern photo reception, theme, notifications (including Web Push on Web/PWA with iOS Home Screen guidance), desktop notification sound (`Suono notifiche`), and Cancella dati (which also clears Web Push subscriptions). On desktop (`> 720px`), drag or keyboard-adjust the sidebar resize handle (`240px–min(520px, 45vw)`, default `340px`); mobile (`<= 720px`) keeps single-view navigation.

Use the domain vocabulary in `frontend/CONTEXT.md` and `backend/CONTEXT.md`.

## Capabilities and Constraints

- No accounts, contact directory, permanent server chat history, backup, identity recovery, synchronization, or multi-device support.
- Private identity keys stay on the device and are non-exportable. For `offline_delivery` contacts and Gruppi, Double Ratchet and Sender Key states are saved encrypted inside the device's local AES-256-GCM snapshot (never in Redux, never plaintext on the relay). The relay stores only minimal SQLite metadata (`identities_meta`, `blocks`, `verified_relationships`, minimal Group state/revocations/dissolutions, up to 5 Web Push subscriptions per identity, and `offline_queue`).
- Offline queue boundaries (P2): encrypted text messages (`message.send`, `group.message.send`) and control/invite/SenderKey frames have a 7-day (`604,800`s) TTL with periodic cleanup, a cap of 200 text messages per recipient (`offline_queue_full`), a separate 64-item reserve for control frames, and immediate deletion upon WebSocket delivery before `queue.drained`.
- Text is limited to 4,000 characters in both 1-to-1 Conversazioni and Gruppi. Photo Albums are supported in 1-to-1 Conversazioni only when both contacts are online (1–10 photos; JPEG, PNG, WebP originals resized and re-encoded before transmission; video, animated GIFs, and offline Album delivery are unsupported); Gruppi in `2.0.0` are text-only without Album attachments.
- Photo reception requires consent. The global reception setting overrides per-Contatto choices. Blocking is unilateral; blocks persist in SQLite, purge pending offline queue items between the pair, prevent reconnect receipts, offline queueing, Web Push triggers, and Group invitations/routing, and unblocking does not recreate a Relazione.
- Automatic reconnection for legacy or un-persisted sessions uses a separate relay budget of up to 64 verified Ricevute di riconnessione per Identità (distinct from the 5-intent limit on manual `contact.add` requests).
- Group capacity is bounded at up to 16 active Gruppi per Identità, 32 Membri del Gruppo, 32 pending Inviti al Gruppo (7-day TTL), and 256 revocations per Gruppo. Only the Creatore may invite, cancel invites, remove members, or dissolve the Gruppo. Verified Group state, revocations, and dissolution tombstones persist in SQLite across relay restarts.
- Interrupted Albums do not resume automatically. Relay acknowledgement (`queued` / `queued_count` when stored for offline delivery) attests only relay acceptance/queueing, not device receipt, decryption, or reading.
- History, drafts, photo assets, contact preferences, Ricevute di riconnessione, Group certificates/history, `offline_capable` session/SenderKey snapshots, and blocks are encrypted locally. Removing a Contatto deletes its Conversazione, Albums, session state, and Ricevuta di riconnessione. Cancella dati removes the device's identity, keys, contacts, groups, session states, history, Web Push subscription, and preferences (including desktop notification sound and sidebar width).
- Notifications are opt-in: Web Push payloads and Service Worker banners (*«Tacitus — Hai ricevuto un nuovo messaggio»*) plus 1-to-1 desktop notifications are strictly generic with zero sender, contact, or message preview; live in-app desktop notifications for Gruppi display only the local Group name (*«Tacitus · <nome> — Nuovo messaggio in <nome>»*) on the open device without exposing message content or sender. In Web/PWA, Web Push (RFC 8291 + VAPID, rate-limited to 1 push per 5s per recipient, anti-SSRF protected) wakes offline Android (browser/PWA) and iOS Safari 16.4+ (installed Home Screen PWA) devices when offline messages or invites are queued. On desktop browsers, the opt-in `Suono notifiche` setting synthesizes a Web Audio chime only when a desktop notification triggers (hidden on Tauri mobile where OS channels manage notification sounds).
- Resizable sidebar (`240px–min(520px, 45vw)`, default `340px`, persisted locally) applies only to desktop (`> 720px`); mobile (`<= 720px`) hides the resize handle and keeps single-view navigation.
- Internal observability (`GET /metrics` on `:9090`, never exposed on the public Ingress) exports strictly aggregate zero-PII Prometheus metrics (including `tacitus_offline_queue_*` and `tacitus_web_push_*`, with no Tacitus IDs, Group IDs, nicknames, endpoints, or IPs) to the Tailscale-only `deploy/monitoring/` stack.
- The relay can observe interlocutors, group membership, offline queue depth, timing, frame direction, and size buckets. Do not claim anonymity or complete resistance to traffic analysis.
- UI copy is currently primarily Italian. Future language coverage and any product-specific accessibility standard remain open decisions.

Protocol details, limits, and platform exceptions are maintained in `README.md`;
this record does not replace that specification.

## Brand Commitments

The existing product name is Tacitus. The current brand displays TACITUS, the app
version, and ethos-adamas. No additional voice or visual commitment was established
during init.

## Evidence on Hand

- `README.md`: documented behavior, security boundaries, persistence, and limits.
- `frontend/README.md`: shared client, platform behavior, and development commands.
- `deploy/monitoring/README.md`: Tailscale-only K3s VictoriaMetrics, node-exporter, kube-state-metrics, and Grafana setup.
- `CONTEXT-MAP.md` and context glossaries: established domain terminology.
- `frontend/src/ui/`: implemented identity, contact, conversation, group, photo, resizable sidebar, and settings workflows; existing Italian copy.
- `frontend/e2e/messaggistica.spec.ts` and `frontend/e2e/tacitus-2-0.spec.ts`: browser scenarios against the local relay (including PWA manifest/Service Worker and offline 1-to-1 and Group delivery).
- `protocol/tests/protocol.rs`: protocol, skipped keys, state export/import, reconnect receipt, group certificate, Sender Key, and interoperability test scenarios.
- `backend/tests/metriche.rs`, `backend/tests/gruppi.rs`, `backend/tests/offline_queue.rs`, and `backend/tests/web_push.rs`: internal zero-PII metrics exposition, group relay, SQLite P2 offline queue, and RFC 8291/VAPID Web Push tests.

These are implementation evidence, not an independent security audit. No customer
testimonials, adoption figures, or external security certification were established
during init; future work must not invent them.

## Product Principles

1. Make mutual consent explicit before initial contact and photo transmission.
2. Keep content and private keys under device control; describe the relay's
   visibility and temporary 7-day encrypted offline queue accurately.
3. Distinguish Presenza del Contatto, Relazione, Sessione sicura, and Conversazione
   so connection changes do not misrepresent history or delivery.
4. Explain irreversible local deletion and device-bound identity before people
   commit to destructive actions.
5. Preserve online-only mutual consent for first contact and Photo Albums, and
   communicate offline text queue boundaries (7-day TTL, 200-message cap) honestly.

# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Tacitus uses one React web interface in browsers and in Tauri apps for Android
and iOS. Mobile apps provide native identity storage and notifications; the
interface shares its design language across platforms.

## Users

People who know each other and want private conversations. They exchange their
Tacitus IDs through an existing channel and arrange to be online together.
The primary audience and the current product constraints were confirmed by the
maintainer during init.

## Product Purpose

Enable people who know each other to establish consensual 1-to-1 Contatti (text and photo Albums) and IRC-style online-only Gruppi (text via Sender Keys) without creating accounts or entrusting message contents to the server. Success means participants understand consent and online availability, establish end-to-end encrypted sessions, and communicate while online.

## Positioning

Device-bound Identità, reciprocal contact consent (with cryptographic Ricevute di riconnessione for saved Contatti), Creator-signed Group certificates, and an opaque volatile relay replace accounts, public directories, and server message storage. Conversazioni and Group histories persist locally in encrypted storage even though Sessioni sicure and Sender Keys are ephemeral. "Ephemeral" must not imply that local history disappears on disconnect.

## Operating Context

- Create an Identità locale with an immutable nickname and a Tacitus ID.
- Share the Tacitus ID and enter the other person's ID. Both people must be online and express an Intento di contatto before a Relazione forms. Once matched on 2.0.0, peers exchange a signed Ricevuta di riconnessione so saved Contatti reconnect automatically (`contact.reconnect.sync`) without pressing Riattiva after disconnects longer than 30 seconds or server restarts.
- Open a Conversazione to send text or prepare an Anteprima Album. Photo bytes are sent only after the recipient's consent permits transmission.
- Create a Gruppo from saved Contatti (3–32 printable characters). The Creatore manages invites (`Aggiunti` / `In attesa` tabs once members accept, or pending-only before any acceptance), removes members (with epoch revocation and optional re-invite), or dissolves the Gruppo globally (`Elimina Gruppo`). Online Membri del Gruppo exchange text messages using Sender Keys; offline members do not receive missed messages. Removed members and members of dissolved Gruppi keep read-only encrypted local history until they run `Elimina cronologia locale`.
- After a disconnect, local history remains. A reconnect creates a new Sessione sicura and new Group Sender Keys; legacy pre-2.0.0 Contatti without a Ricevuta di riconnessione still require Riattiva once until receipts are exchanged.
- Manage photo consent, removal, and blocking per Contatto. Global settings govern photo reception, theme, notifications, desktop notification sound (`Suono notifiche`), and Cancella dati. On desktop (`> 720px`), drag or keyboard-adjust the sidebar resize handle (`240px–min(520px, 45vw)`, default `340px`); mobile (`<= 720px`) keeps single-view navigation.

Use the domain vocabulary in `frontend/CONTEXT.md` and `backend/CONTEXT.md`.

## Capabilities and Constraints

- No accounts, contact directory, offline delivery, backup, identity recovery, synchronization, or multi-device support.
- Private identity keys stay on the device and are non-exportable. Secure session state and Sender Keys are volatile. The relay stores no Conversazioni, Group histories, or photo Albums.
- Text is limited to 4,000 characters in both 1-to-1 Conversazioni and Gruppi. Photo Albums are supported in 1-to-1 Conversazioni (1–10 photos; JPEG, PNG, WebP originals resized and re-encoded before transmission; video and animated GIFs unsupported); Gruppi in `2.0.0` are text-only without Album attachments.
- Photo reception requires consent. The global reception setting overrides per-Contatto choices. Blocking is unilateral; unblocking does not recreate a Relazione, and blocking prevents both reconnect receipts and Group invitations/routing with the blocked identity.
- Automatic reconnection uses a separate relay budget of up to 64 verified Ricevute di riconnessione per Identità (distinct from the 5-intent limit on manual `contact.add` requests).
- Group capacity is bounded at up to 16 active Gruppi per Identità and 32 online Membri del Gruppo / 32 pending Inviti al Gruppo per Gruppo. Only the Creatore may invite, cancel invites, remove members, or dissolve the Gruppo. Because the relay has no database, if a member is removed while both they and another member are offline and the server restarts before the Creatore returns online, the revocation propagates once the Creatore or an updated member reconnects.
- Interrupted messages have no automatic retry or offline queue. Interrupted Albums do not resume automatically. Relay acknowledgement does not establish device receipt, decryption, or reading.
- History, drafts, photo assets, contact preferences, Ricevute di riconnessione, Group certificates/history, and blocks are encrypted locally. Removing a Contatto deletes its Conversazione, Albums, and Ricevuta di riconnessione. Cancella dati removes the device's identity, keys, contacts, groups, history, and preferences (including desktop notification sound and sidebar width).
- Notifications are opt-in and local, with no message text preview and no push delivery while the tab or app is suspended or closed. On desktop browsers, the opt-in `Suono notifiche` setting synthesizes a Web Audio chime only when a desktop notification triggers (hidden on Tauri mobile where OS channels manage notification sounds).
- Resizable sidebar (`240px–min(520px, 45vw)`, default `340px`, persisted locally) applies only to desktop (`> 720px`); mobile (`<= 720px`) hides the resize handle and keeps single-view navigation.
- Internal observability (`GET /metrics` on `:9090`, never exposed on the public Ingress) exports strictly aggregate zero-PII Prometheus metrics (no Tacitus IDs, Group IDs, nicknames, or IPs) to the Tailscale-only `deploy/monitoring/` stack.
- The relay can observe interlocutors, group room membership while online, timing, frame direction, and size buckets. Do not claim anonymity or complete resistance to traffic analysis.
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
- `frontend/e2e/messaggistica.spec.ts` and `frontend/e2e/tacitus-2-0.spec.ts`: browser scenarios against the local relay.
- `protocol/tests/protocol.rs`: protocol, reconnect receipt, group certificate, Sender Key, and interoperability test scenarios.
- `backend/tests/metriche.rs` and `backend/tests/gruppi.rs`: internal zero-PII metrics exposition and group relay tests.

These are implementation evidence, not an independent security audit. No customer
testimonials, adoption figures, or external security certification were established
during init; future work must not invent them.

## Product Principles

1. Make mutual consent explicit before contact and photo transmission.
2. Keep content and private keys under device control; describe the relay's
   visibility accurately.
3. Distinguish Presenza del Contatto, Relazione, Sessione sicura, and Conversazione
   so connection changes do not misrepresent history or delivery.
4. Explain irreversible local deletion and device-bound identity before people
   commit to destructive actions.
5. Preserve the online-only model and communicate interruption honestly.

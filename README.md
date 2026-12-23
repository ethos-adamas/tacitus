# Tacitus

**Messaggi, foto, vocali e chiamate private — senza account, senza numero di telefono e senza cloud.**

Tacitus è una web app installabile su smartphone e computer progettata per restare semplice da usare e sobria nei dati che lascia in giro: scegli un nickname, condividi il tuo link o codice QR con chi vuoi sentire e inizi a scrivere. Tutto viene cifrato sui tuoi dispositivi prima di partire.

Puoi leggere la cronologia completa delle novità in italiano semplice in [`CHANGELOG.md`](CHANGELOG.md).

---

## Come iniziare in 3 passaggi

1. **Scegli un nickname** — Apri Tacitus, scegli un nome da 3 a 24 caratteri e premi *Crea identità*. Non servono email, numero di telefono né password su alcun server.
2. **Scambia il contatto** — Tocca *Condividi il mio link* per mostrare il tuo codice QR o inviare il tuo link personale, oppure premi *Aggiungi contatto* per incollare il link o il Tacitus ID di un'altra persona (funziona anche se in quel momento è offline).
3. **Inizia a parlare** — Appena l'altra persona accetta la richiesta, la conversazione è subito pronta e protetta automaticamente.

---

## Cosa puoi fare su Tacitus

- **Chat singole e gruppi privati** — Messaggi di testo con risposte (su computer basta un doppio clic), reazioni emoji, messaggi fissati a catena, menzioni `@nickname` e `@all`, ricerca dentro una chat o in tutte le chat (`Ctrl+K`), chat fissate e riordinabili in cima, **chat archiviate**, **nomi locali** per i contatti visibili solo a te e *Messaggi salvati* per i tuoi appunti personali.
- **Foto, album e file originali** — Invia fino a 10 foto insieme con un pannello compatto a fisarmonica che si richiude automaticamente mentre le immagini partono; ogni foto inviata viene automaticamente ripulita da tutti i metadati nascosti (posizione GPS, modello della fotocamera, data di scatto e profili). Puoi anche inviare file originali senza compressione, sempre con consenso esplicito alla ricezione.
- **Messaggi vocali** — Tieni premuto il microfono per registrare con l'onda acustica in tempo reale (o scorri verso l'alto per registrare a mani libere). I vocali arrivano anche se il destinatario è offline (restano disponibili fino a 7 giorni) e si ascoltano a velocità `1x`, `1.5x` o `2x`.
- **Chiamate vocali, video e condivisione schermo** — Chiamate 1:1 e di gruppo (fino a 8 persone) cifrate end-to-end, con possibilità di tenere accese **webcam e condivisione schermo insieme**, regolare il volume di ogni partecipante, adattare ogni video senza ritagli e trasferire o affiancare un altro tuo dispositivo durante la chiamata.
- **Fino a 5 dispositivi alla pari, senza cloud** — Collega smartphone, tablet e computer allo stesso Tacitus ID inquadrando un codice QR (con Passkey opzionale per autorizzare o revocare dispositivi). I tuoi dispositivi si sincronizzano direttamente tra loro in forma cifrata — chat, foto, file, vocali, chat fissate, archiviate e nomi locali — senza mai salvare la cronologia in chiaro sul server.
- **App installabile e Blocco app con passcode** — Funziona nel browser e si installa come app su Android, iOS/iPadOS e desktop, con notifiche discrete che non mostrano mai mittente né testo. Puoi attivare un **Blocco app con passcode** e blocco automatico dopo inattività.
- **Quattro temi** — *Chiaro* e *Scuro* (con finitura *Vetro satinato*), *Rétro* ed *Evangelion*, tutti con la stessa impaginazione stabile.

---

## Come protegge i tuoi dati (e cosa vede il server)

Su Tacitus il server fa soltanto da **postino cieco**: smista buste chiuse tra persone che si sono accettate a vicenda. Se la persona a cui scrivi è offline, il server tiene da parte la busta cifrata per **massimo 7 giorni** e la cancella subito appena la consegna.

> **Cosa vede e cosa NON vede il server**
>
> - **Il server NON vede mai**: il testo dei messaggi, le foto, i file allegati, l'audio dei vocali, il flusso audio/video/schermo delle chiamate, i nomi locali dei tuoi contatti, le note nei *Messaggi salvati* né le tue chiavi private.
> - **Il server vede soltanto**: chi è connesso in quel momento, quale Tacitus ID invia una busta cifrata a quale destinatario, l'orario, la dimensione approssimativa a fasce fisse e i metadati minimi indispensabili per recapitare richieste di contatto, inviti di gruppo, blocchi e notifiche push generiche.

Sotto il cofano, Tacitus v5.2.0 protegge automaticamente chat, gruppi, chiamate e sincronizzazione multi-dispositivo con crittografia ibrida **post-quantistica** (Tacitus V5 / Suite `0x05`) e include una **suite di verifica formale in Lean 4** che dimostra meccanicamente le proprietà critiche del protocollo e del relay.

---

## Documentazione tecnica e architettura

| Componente | Descrizione | Documentazione |
| --- | --- | --- |
| `protocol/` | Core Rust condiviso (compilato anche in WebAssembly): Tacitus V5 / Suite `0x05`, SIGMA-PQ, Hybrid Double Ratchet, Sender Keys, SFrame v5 e contratti condivisi | [`protocol/README.md`](protocol/README.md) |
| `formal/` | Specifiche e prove formali in **Lean 4** (zero `sorry`, zero assiomi custom) con controllo anti-deriva rispetto a Rust | [`formal/README.md`](formal/README.md) |
| `frontend/` | PWA React/Vite/TypeScript, IndexedDB v4 cifrato, chiamate WebRTC + SFrame v5, 4 temi e suite Vitest / Playwright | [`frontend/README.md`](frontend/README.md) |
| `backend/` | Relay WebSocket Axum/Tokio zero-plaintext, SQLite WAL dual-pool, coda offline 7 giorni, media cifrati e worker Web Push | [`backend/README.md`](backend/README.md) |
| `deploy/` | Manifest K3s per frontend, backend, TURN (`coturn`) e stack di osservabilità Grafana/VictoriaMetrics solo via Tailscale | [`deploy/monitoring/README.md`](deploy/monitoring/README.md) |
| Dominio e UI | Mappa dei contesti di dominio e design system (*Lettera*, *Vetro satinato*, *Rétro*, *Evangelion*) | [`CONTEXT-MAP.md`](CONTEXT-MAP.md) · [`DESIGN.md`](DESIGN.md) |

<details>
<summary><strong>Sviluppo in locale e verifica completa</strong></summary>

Servono Rust `1.96.0` (vedi `rust-toolchain.toml`), Node 24, il target WASM e `wasm-pack` `0.15.0` (più Lean 4 `v4.37.1` se vuoi rigenerare le prove in `formal/`):

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.0 --locked
npm --prefix frontend install
(cd frontend && npx playwright install chromium) # una tantum prima del primo test:e2e
```

Avvio in locale (Vite inoltra `/ws` e `/api/v5/media` a `http://127.0.0.1:3000`):

```bash
cargo run -p tacitus-backend
npm --prefix frontend run dev
```

Verifica completa (Rust, contratto Lean ↔ Rust, prove Lean 4, frontend e browser E2E):

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --locked
(cd formal && lake build)
npm --prefix frontend run format:check
npm --prefix frontend run lint
npm --prefix frontend run typecheck
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix frontend run test:e2e
```

</details>

<details>
<summary><strong>Self-hosting, variabili d'ambiente e deploy K3s</strong></summary>

In produzione l'Ingress pubblico usa un solo origin: `/` serve il client statico e `/ws` (più `/api/v5/media/...`) raggiunge il backend. La porta interna `9090` delle metriche Prometheus zero-PII non viene mai esposta sull'Ingress.

Il manifest [`deploy/backend.yaml`](deploy/backend.yaml) esegue `tacitus-backend` a replica singola (`Recreate`, `readOnlyRootFilesystem: true`) con PVC SQLite `tacitus-backend-data` (`1Gi` su `/var/lib/tacitus/tacitus.db`). Le principali variabili d'ambiente del backend (documentate in dettaglio in [`backend/README.md`](backend/README.md)) sono:

- `BIND_ADDRESS` (default `0.0.0.0:3000`), `PUBLIC_ORIGINS`, `TRUSTED_PROXY_IPS`
- `DATABASE_PATH` (se omesso usa SQLite `:memory:`)
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (opzionali, per notifiche Web Push RFC 8291 + VAPID)
- `ICE_STUN_URLS`, `TURN_URLS`, `TURN_SECRET` (opzionali, per credenziali TURN temporanee RFC 5389 con [`deploy/coturn.yaml`](deploy/coturn.yaml))
- `MEDIA_TOKEN_SECRET` (segreto HMAC per `/api/v5/media/{voice,sync}`)
- `METRICS_LISTEN_ADDR` (default `0.0.0.0:9090`, vuoto per disabilitarlo)

Per generare una coppia di chiavi VAPID P-256 e creare il Secret `tacitus-vapid` su K3s (non committare mai la chiave privata):

```bash
node -e '
const { generateKeyPairSync } = require("node:crypto");
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = privateKey.export({ format: "jwk" });
const pub = Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url");
console.log("VAPID_PUBLIC_KEY=" + pub);
console.log("VAPID_PRIVATE_KEY=" + jwk.d);
'

kubectl -n tacitus create secret generic tacitus-vapid \
  --from-literal=VAPID_PUBLIC_KEY='<VAPID_PUBLIC_KEY>' \
  --from-literal=VAPID_PRIVATE_KEY='<VAPID_PRIVATE_KEY>' \
  --from-literal=VAPID_SUBJECT='mailto:admin@example.com'
```

Lo stack di osservabilità Tailscale-only (VictoriaMetrics, `node-exporter`, `kube-state-metrics` e Grafana) è documentato in [`deploy/monitoring/README.md`](deploy/monitoring/README.md).

</details>

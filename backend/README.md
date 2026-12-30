# Relay Tacitus (v5.5.1)

Backend Rust Axum/Tokio zero-plaintext con persistenza minima su [`SqliteStore`](src/infrastructure/storage/sqlite/mod.rs). Verifica identità e firme composite post-quantistiche **Suite `0x05`** (`ECDSA P-256 + ML-DSA-65`), coordina richieste di contatto, relazioni, blocchi, gruppi, dispositivi collegati, sottoscrizioni Web Push e segnalazione chiamate WebRTC, instrada body opachi e custodisce temporaneamente payload cifrati offline con TTL di 7 giorni. Non cifra, non decifra, non conserva testo in chiaro né metadati applicativi nei log, ed esclude `ml-kem` / `client-crypto` a tempo di compilazione (`default-features = false`).

Per il linguaggio di dominio e le note architetturali complete vedi [`CONTEXT.md`](CONTEXT.md) e [`../protocol/README.md`](../protocol/README.md).

## Protocollo Wire V5 e capacità principali

- **Wire V5 (`"v": 5`)**: contratto spec-driven verificato contro `../protocol/contracts/wire_v5_golden.json` (`42` frame client, `62` frame server, `27` limiti, `15` codici errore), con limiti dimensionati per il traffico PQ (`64 KiB` body relay, `96 KiB` coda offline, `128 KiB` frame WebSocket). La verifica crittografica PQ in ingresso viene scaricata su `tokio::task::spawn_blocking` prima di entrare nel `RelayActor`.
- **Richieste di contatto asincrone (`contact.request`)**: funzionano anche con destinatario offline (persistite in `contact_requests`, TTL 7 giorni), protette da Proof-of-Work SHA-256 a `16` bit, rate limit scorrevole (`10` richieste / `10` minuti → `rate_limited`), limite di `5` richieste uscenti e `10` entranti pendenti; due richieste reciproche si associano automaticamente.
- **Multi-dispositivo paritario (`1..=5` dispositivi)**: tutte le sessioni `(tacitus_id, device_id)` operano alla pari con routing mirato per `device_id`, presenza aggregata, pairing QR v3 commitment-gated (`device.pairing.publish` / `device.pairing.fetch` su `pairing_prekeys` e `pairing_key_bundles` con TTL `600 s`), autorizzazione/revoca dispositivi (Suite `0x05` o Passkey WebAuthn `ES256` opzionale) e sync cifrato `device.sync.send`.
- **Coda offline e Gruppi persistenti**: `offline_queue` per destinatario/dispositivo con TTL `7 giorni` (`604.800 s`), massimo `200` messaggi (`kind = 'message'`), riserva di `64` frame di controllo (`kind = 'control'`), massimo `200` eventi di sincronizzazione per dispositivo (`kind = 'sync'`) e cancellazione *write-before-delete* prima di `queue.drained`. Gruppi (`group_rooms`, `group_members`, `group_invites`, `group_revocations`, `group_dissolutions`) con verifica firme Suite `0x05` del Creatore e paginazione revoche (`group.revocations.sync`).
- **Media cifrati E2EE e chiamate WebRTC**:
  - `/api/v5/media/voice` (e `/ws/media/voice`): upload/download blob vocali cifrati (`max 2 MiB`, TTL `7 giorni`, rate limit `20` upload/min e `120` download/min per `TacitusId`);
  - `/api/v5/media/sync` (e `/ws/media/sync`): blob cifrati per sync media multi-dispositivo (`max 5 MiB`, TTL `7 giorni`, rate limit `60` upload/min e `180` download/min per `TacitusId`);
  - `/api/v5/media/attachment/{digest}` e `/ws/media/attachment/{digest}` per blocchi cifrati fino a 1 MiB, conservati fino a 7 giorni. La quota complessiva è 128 MiB e il limite è 4.096 blocchi. Vedi [ADR 0005](../docs/adr/0005-asynchronous-attachments.md).
  - I tre servizi richiedono il Bearer `media_token` HMAC.
  - segnalazione online-only per chiamate 1:1 (`call.*`, con `answered_elsewhere`) e di gruppo (`group.call.*`, fino a `8` partecipanti) + fornitura di `ice_servers` STUN e credenziali TURN temporanee RFC 5389 in `auth.ready`.
- **Web Push asincrono**: worker separato dal `RelayActor` con RFC 8291 (`aes128gcm`), VAPID ES256 (RFC 8292), payload generico zero-PII, coalescing `5 s`, protezione anti-SSRF con DNS IP pinning e pulizia automatica su HTTP `404`/`410`.

## Ricerca online delle GIF

Nel pannello GIF la stessa ricerca mostra le corrispondenze sul dispositivo e sul relay. Quando la ricerca online è abilitata e la sessione è connessa, l'app attende una pausa nella digitazione prima di interrogare il [proxy Tacitus](docs/adr/0003-proxy-gif.md). Il proxy riceve i termini tramite HTTPS e li elabora in chiaro in memoria. Il dispositivo cifra la GIF scelta come allegato prima di inviarla.

Il relay include 16 reazioni in MP4 muto e [14 GIF selezionate](media/gif/commons/README.md). Con almeno quattro corrispondenze offre subito i risultati del proprio catalogo. Con meno corrispondenze può estendere la ricerca a Wikimedia Commons, che riceve le parole normalizzate e l'indirizzo IP del relay. Se Wikimedia non risponde restano disponibili i risultati già trovati.

L'immagine Docker distribuita imposta `GIF_PROVIDER=commons` e il manifesto K3s conferma questo valore. **Per disattivare le richieste a Wikimedia impostare `GIF_PROVIDER=tacitus`** nell'ambiente del container e ricrearlo. Su K3s cambiare il valore nel Deployment e applicare l'aggiornamento. Rimuovere la variabile dal manifesto ripristina il valore `commons` dell'immagine. Per il binario avviato fuori dal container, in assenza della variabile è disponibile solo il catalogo incorporato.

Wikimedia richiede DNS e accesso HTTPS in uscita a `commons.wikimedia.org` e `upload.wikimedia.org`. Non occorrono chiavi API. Evitare la registrazione di corpi HTTP e intestazioni di autorizzazione anche sui proxy intermedi.

Per verificare la configurazione dopo il rilascio, aprire una Sessione e usare il pannello Rete del browser senza esportare i dati.

1. Disattivare la ricerca online nelle preferenze e verificare che una ricerca nel pannello GIF non invii richieste al proxy.
2. Riattivarla, digitare «gatti» e attendere la fine della ricerca. Il POST a `/ws/media/gif/search` deve restituire sei risultati. Il POST a `/ws/media/gif/content` restituisce `video/mp4` per «Miao!» e `image/gif` per le altre cinque animazioni, con `Cache-Control: no-store`. Per le anteprime già presenti nella cache cifrata il client può evitare il download.
3. Con Commons abilitato cercare «terra». Oltre a «La Luna e la Terra» possono comparire altre animazioni. Tutte le richieste del browser restano sull'origine Tacitus. Un sovraccarico di Commons può ridurre i risultati o restituire 502 o 503 quando manca una corrispondenza nel catalogo incorporato.
4. Con `GIF_PROVIDER=tacitus` verificare che «terra» restituisca solo «La Luna e la Terra» e «gatti» gli stessi sei risultati.

## Architettura e `SqliteStore` WAL dual-pool

- Layer `domain/` puro senza dipendenze Axum/Tokio/Serde; `RelayActor` centrale con 6 porte di persistenza segregate e port `Orologio` iniettabile.
- **`SqliteStore` dual-pool WAL**: quando `DATABASE_PATH` è impostato su file, separa una connessione `writer` (`journal_mode = WAL`, `synchronous = NORMAL`, `busy_timeout = 5000`, `foreign_keys = ON`) da una connessione `reader` read-only dedicata (`SQLITE_OPEN_READ_ONLY`, `query_only = ON`) con cache prepared statements, indici secondari verificati con `EXPLAIN QUERY PLAN`, Unit-of-Work atomiche, offload I/O (`block_in_place` / `spawn_blocking`) e purge periodico ogni 15 minuti.

## Avvio, configurazione e test

```bash
cargo run -p tacitus-backend
cargo test -p tacitus-backend
```

Test contrattuali e di architettura dedicati:

```bash
cargo test -p tacitus-backend --test wire_contract
cargo test -p tacitus-backend --test architecture_fitness
cargo test -p tacitus-backend --test lean_contract_drift
```

`lean_contract_drift` verifica l'allineamento 1:1 tra le costanti Rust del protocollo/backend e le specifiche formali Lean 4 in [`../formal/README.md`](../formal/README.md).

### Variabili d'ambiente

- `BIND_ADDRESS`: listener pubblico WebSocket/HTTP (default `0.0.0.0:3000`);
- `PUBLIC_ORIGINS`: origin consentiti separati da virgole (es. `https://tacitus.ethos-adamas.it`);
- `DATABASE_PATH`: percorso file SQLite WAL; se omesso o vuoto usa `:memory:`;
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`: configurazione opzionale Web Push RFC 8291 + VAPID ES256 (una configurazione parziale blocca l'avvio);
- `ICE_STUN_URLS`: lista CSV di URL `stun:`/`stuns:` (se omessa usa STUN pubblici predefiniti; se esplicitamente vuota disabilita STUN);
- `TURN_URLS`, `TURN_SECRET`: URL `turn:`/`turns:` e segreto condiviso per generare credenziali TURN temporanee RFC 5389 (impostare insieme; configurazione parziale rifiutata);
- `MEDIA_TOKEN_SECRET` firma i Bearer `media_token` degli endpoint `/api/v5/media/{voice,sync,attachment,gif}`. In assenza di questo valore il relay genera un segreto a ogni avvio.
- `GIF_PROVIDER` vale `commons` nell'immagine distribuita. Impostare `GIF_PROVIDER=tacitus` per consultare solo il catalogo incorporato.
- `METRICS_LISTEN_ADDR`: listener interno Prometheus zero-PII `GET /metrics` (default `0.0.0.0:9090`; vuoto per disabilitarlo; mai esposto su `:3000`);
- `TRUSTED_PROXY_IPS`: IP esatti dei reverse proxy autorizzati per leggere `X-Forwarded-For` da destra verso sinistra.

`GET /health` sul listener pubblico restituisce lo stato e la versione del protocollo.

## Limiti di ammissione

- **Registro in RAM**: max `1.024` Identità (comprese quelle nei `30 s` di tolleranza), `5` richieste/intenti manuali uscenti, `64` ricevute di riconnessione (`contact.reconnect.sync`, ≤ `8`/frame), `16` Gruppi attivi (`32` membri, `32` inviti, `256` revoche per gruppo), `1.024` blocchi e fino a `5` dispositivi collegati per Identità.
- **Upgrade WebSocket**: max `1.088` socket globali, `64` autenticazioni pendenti, `64` socket e `8` autenticazioni per IP, `128` tentativi/s globali e `120`/min per IP (`429`/`503` con `Retry-After`, senza loggare IP né Identità).
- **Traffico autenticato**: max `600` frame e `16 MiB` di body opachi ogni `10 s` per connessione (`64 KiB` body, `96 KiB` coda offline, `128 KiB` frame WS).

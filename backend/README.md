# Relay Tacitus (2.0.0)

Backend Axum/Tokio zero-plaintext con persistenza minima su [`SqliteStore`](src/infrastructure/storage/sqlite_store.rs). Autentica un'Identità ECDSA P-256, coordina Intenti, Relazioni, Blocchi, stanze di Gruppo e sottoscrizioni Web Push, inoltra body opachi di handshake/messaggi e accoda temporaneamente i payload cifrati destinati a peer `2.0.0` offline (`offline_delivery`). Non cifra, non decifra, non conserva testo in chiaro e non scrive metadati applicativi nei log.

## Persistenza P2, Gruppi e retrocompatibilità `1.4.0`

- **Coppie `2.0.0` (`offline_delivery`)**: quando entrambi i peer annunciano `"offline_delivery"` in `auth.respond`, la Relazione verificata (`verified_relationships`), i metadati minimi (`identities_meta`) e i Blocchi (`blocks`) persistono in `SqliteStore`. Alla disconnessione i 30 secondi di tolleranza emettono soltanto `presence.changed { online: false }` senza chiudere la Relazione; i messaggi testuali (`message.send`) e gli eventi/messaggi di Gruppo (`group.*`, `group.pairwise.send`, `group.message.send`) per destinatari offline vengono cifrati dai client e accodati in `offline_queue` con **TTL di 7 giorni (`604.800` s)**, limite di **200 messaggi testuali** + **64 frame di controllo** per destinatario (`offline_queue_full` al superamento) e cancellazione *write-before-delete* seguita da `queue.drained` al rientro.
- **Retrocompatibilità `1.4.0`**: i client `1.4.0` (senza `"offline_delivery"`) mantengono integralmente la semantica online-only: tolleranza di 30 secondi prima di trasformare la Relazione in Intento unilaterale del peer online (`contact.state { active: false }`), nessun accodamento offline e nessuna persistenza delle stanze di Gruppo tra riavvii. Se entrambi i peer `1.4.0` vanno offline, gli Intenti volatili vengono persi.
- **Gruppi persistenti (`2.0.0`)**: stanze (`group_rooms`), membri verificati (`group_members`), inviti pendenti (`group_invites`, TTL 7 giorni, senza duplicare righe in `offline_queue` sul replay alla riconnessione del Creatore), revoche (`group_revocations`) e tombstone di scioglimento (`group_dissolutions`) sopravvivono ai riavvii del relay.

Il protocollo completo, inclusi autenticazione, handshake, Double Ratchet, Gruppi e frame JSON V3, è documentato nel [`README` principale](../README.md#protocollo-wire-v3).

## Architettura

Il dominio contiene Identità, Sessioni, Intenti, Relazioni, Blocchi e Gruppi senza dipendenze da Axum, Tokio o Serde. Un `RelayActor` centrale possiede lo stato applicativo e riceve comandi attraverso una mailbox limitata; ogni WebSocket autenticato ha un `ActorSessione` con una propria mailbox limitata. Gli adapter traducono protocollo V3, autenticazione crittografica, timer, storage SQLite, Web Push e trasporto nelle porte applicative. Il worker Web Push asincrono gira in un task Tokio separato fuori dal loop di `RelayActor`, così eventuali ritardi o errori HTTP verso gli endpoint push non bloccano il routing dei frame.

Una sessione lenta viene chiusa senza bloccare il relay. Se la mailbox centrale è satura, il client riceve `server_busy`. Un arresto inatteso del `RelayActor` termina il processo affinché K3s lo riavvii.

## Avvio, configurazione e test

```bash
cargo run -p tacitus-backend
cargo test -p tacitus-backend
```

Variabili d'ambiente:

- `BIND_ADDRESS`: indirizzo listener WebSocket/HTTP pubblico, default `0.0.0.0:3000`;
- `PUBLIC_ORIGINS`: lista separata da virgole degli origin esatti accettati in produzione (il deploy include Web e i due origin Tauri mobile);
- `DATABASE_PATH`: percorso del database SQLite (`PRAGMA journal_mode = WAL; PRAGMA temp_store = MEMORY;`). Se omesso o vuoto usa `:memory:` (sviluppo locale e test); in K3s monta il PVC `tacitus-backend-data` (`1Gi`) su `/var/lib/tacitus/tacitus.db`;
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`: configurazione opzionale per le notifiche Web Push **RFC 8291 (`aes128gcm`) + VAPID ES256** (fino a **5** subscription per `tacitus_id`, coalescing **5 s** per destinatario, protezione anti-SSRF con solo `https://`, blocco IP non globali e hostname single-label, DNS pinning, zero redirect, timeout `5 s`, rimozione automatica su HTTP `404`/`410`). Se tutte assenti o vuote, il Web Push resta disabilitato; una configurazione parziale o incoerente blocca l'avvio;
- `METRICS_LISTEN_ADDR`: indirizzo del listener interno delle metriche Prometheus zero-PII (`GET /metrics`), default `0.0.0.0:9090` (valore vuoto o whitespace per disabilitarlo). Il listener pubblico `:3000` risponde `404` su `/metrics`, mentre `:9090` risponde `404` su `/health` e `/ws`;
- `TRUSTED_PROXY_IPS`: lista separata da virgole degli IP esatti dei proxy autorizzati da cui interpretare `X-Forwarded-For` da destra verso sinistra fino al primo hop non fidato.

`GET /health` sul listener pubblico restituisce anche la versione del protocollo. Il Dockerfile copia il binario già costruito dalla pipeline da `backend/artifacts/tacitus-backend`; non contiene uno stage di build.

## Limiti di ammissione

Il relay ammette al massimo 1.024 Identità in RAM, comprese quelle nei 30 secondi di tolleranza: una Sessione già nota può riconnettersi anche a registro pieno. Ogni Identità può avere 5 Intenti manuali in attesa, 64 ricevute di riconnessione sincronizzabili (`contact.reconnect.sync`), 16 Gruppi attivi (massimo 32 Membri, 32 inviti in attesa e 256 revoche per Gruppo) e 1.024 Blocchi, inclusi quelli aggiunti dopo l'autenticazione. Le Relazioni `1.4.0` che scadono conservano un Intento soltanto se rimane posto nel limite di 5.

All'upgrade WebSocket sono ammessi al massimo 1.088 socket complessivi, 64 autenticazioni pendenti, 64 socket e 8 autenticazioni per IP. I tentativi sono limitati a 128 al secondo globali e 120 al minuto per IP. I rifiuti producono HTTP 429/503, `Retry-After` ed eventi aggregabili senza registrare IP o Identità. `/health` non consuma questi posti. I contatori IP restano soltanto in RAM: un controllo ogni 30 secondi rimuove quelli senza connessioni e senza tentativi da almeno 60 secondi; la tabella contiene al massimo 4.096 IP.

Dietro un reverse proxy configurare `TRUSTED_PROXY_IPS` con gli IP esatti dei proxy autorizzati, separati da virgole. Solo da questi peer viene interpretato `X-Forwarded-For`, da destra verso sinistra fino al primo hop non fidato. In assenza di configurazione conta l'IP del peer TCP: le connessioni provenienti dallo stesso proxy condividono quindi i limiti. Non autorizzare IP controllabili dai client.

Il traffico autenticato ha un limite di 600 frame e 16 MiB di body opachi ogni 10 secondi per connessione. Ogni body resta limitato a 48 KiB, ogni riga in `offline_queue` a 64 KiB e ogni frame WebSocket a 64 KiB; gli Album vengono suddivisi e confermati dai client online senza introdurre storage di immagini sul relay.

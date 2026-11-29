# Tacitus 2.0.0 Addendum — PWA, Web Push Mobile (iOS/Android), Consegna Asincrona E2EE (P2) & CHANGELOG

**Data:** 2026-11-29  
**Release target:** incluso in `2.0.0` (branch `tacitus-2-0`, prima del merge su `main` e del tag `2.0.0`)

## 1. Intento e motivazione

Su dispositivi mobili (iOS e Android), quando l'utente mette in background o chiude il browser, il sistema operativo sospende la connessione WebSocket dopo pochi secondi. Nel modello puramente online-only questo rende Tacitus quasi inutilizzabile da telefono: chi è chiuso risulta offline e non riceve né messaggi né notifiche.

Con questo addendum completiamo Tacitus `2.0.0` rendendolo una **Progressive Web App (PWA)** installabile su iOS e Android con **notifiche Web Push native del browser** e **consegna asincrona end-to-end encrypted (Modello P2)** sia per le **Conversazioni 1-a-1** sia per i **Gruppi**, accompagnata da un `CHANGELOG.md` in italiano scritto in prosa chiara per utenti non tecnici su tutte le versioni (`0.1.0` → `2.0.0`).

---

## 2. Obiettivi, non-obiettivi e anti-obiettivi

### Obiettivi
- Trasformare `frontend/` in una **PWA installabile** (`manifest.webmanifest`, icone app, Service Worker dedicato, meta tag iOS `apple-mobile-web-app-*`, configurazione Nginx cache/MIME/CSP) con supporto nativo alle **Web Push Notifications** su Android (browser + PWA) e iOS Safari 16.4+ (PWA aggiunta a Schermata Home).
- Implementare il **Modello P2 (Consegna asincrona E2EE per Contatti e Gruppi già associati)**:
  - Persistere in forma cifrata sul dispositivo (nello snapshot AES-256-GCM in IndexedDB/Keychain) lo stato del Double Ratchet 1-a-1 (`PeerSession`), delle `PeerSession` pairwise di Gruppo e delle `GroupSenderKey` / `GroupReceiverKey`.
  - Consentire l'invio di messaggi testuali cifrati anche quando il destinatario (1-a-1 o Membro del Gruppo) è offline, purché esista già una sessione/chiave condivisa stabilita con consenso reciproco.
  - Introdurre sul backend uno **store SQLite locale su PVC K3s (`local-path`, `1Gi`)** esclusivamente per: `PushSubscription`, coda cifrata temporanea con TTL (`7 giorni`, cancellata subito alla consegna), `Blocchi`, coppie di `Relazioni` verificate e membership/revoche/tombstone dei Gruppi necessari al routing offline.
  - Inviare **Web Push cifrate (RFC 8291 + VAPID)** con notifica visibile generica (*«Tacitus — Hai ricevuto un nuovo messaggio»*, zero mittente/testo) ogni volta che un messaggio cifrato o invito viene accodato per un destinatario offline.
- Scrivere [CHANGELOG.md](file:///home/daniele/Dev/tacitus/CHANGELOG.md) in italiano semplice e leggibile dall'utente medio coprendo tutte le versioni dalla `0.1.0` alla `2.0.0`.
- Aggiornare [deploy/backend.yaml](file:///home/daniele/Dev/tacitus/deploy/backend.yaml), metriche `/metrics`, dashboard Grafana, `README.md`, `PRODUCT.md`, `CONTEXT.md` e test unitari/integrazione/E2E.

### Non-obiettivi
- Nessun X3DH / Prekey Bundle (Opzione P3): il **primo** handshake 1-a-1 tra due nuovi Contatti resta online con consenso reciproco esplicito; da quel momento in poi i messaggi viaggiano anche offline.
- Nessuna coda offline per gli **Album foto**: gli Album restano trasferimenti interattivi online-only (evita di parcheggiare decine di MiB sul server e preserva il consenso interattivo).
- Nessuna archiviazione permanente di cronologie o testi in chiaro sul server: ogni ciphertext in coda viene **cancellato immediatamente alla consegna** o alla scadenza del TTL (`7 giorni`).
- Nessun supporto multi-replica backend in questa release: SQLite su PVC `ReadWriteOnce` (`local-path`) è pensato per il deploy K3s a replica singola (`replicas: 1`, `strategy: type: Recreate`).

### Anti-obiettivi
- Decifrare qualsiasi contenuto o metadato applicativo (testo, mittente nella push, anteprima) sul server o nei payload inviati ad Apple APNs / Google FCM.
- Permettere a un'Identità bloccata o non autorizzata di accodare messaggi offline o generare notifiche push verso una vittima (nemmeno dopo un riavvio del server).
- Perdere messaggi in coda perché il client apre un nuovo handshake SIGMA-I prima di drenare e decifrare la coda offline sul Double Ratchet persistito.
- Rompere il funzionamento in tab desktop standard (senza PWA), i test esistenti o la compatibilità `1.4.0` per chat online 1-a-1.

---

## 3. Vincoli tecnici e compatibilità K8s

- **SQLite in K3s single-node**: [deploy/backend.yaml](file:///home/daniele/Dev/tacitus/deploy/backend.yaml) usa già `replicas: 1` e `strategy: type: Recreate`, quindi montare un PVC `ReadWriteOnce` (`local-path`, `1Gi`) in `/var/lib/tacitus` con `fsGroup: 65532` (matching `USER 65532:65532` in `backend/Dockerfile`) e `readOnlyRootFilesystem: true` sul resto del container è sicuro e privo di race tra pod durante i rollout. SQLite verrà compilato staticamente (`rusqlite` con `bundled`, modalità WAL, busy timeout) senza dipendenze di sistema nel container `ubuntu:24.04`.
- **Web Push RFC 8291 + VAPID senza OpenSSL di sistema**: invio HTTPS verso endpoint push Apple/Google/Mozilla tramite client HTTP con `rustls` + root CA incluse (`webpki-roots`), così `backend/Dockerfile` (`ubuntu:24.04` minimale) non richiede `libssl` né `ca-certificates` esterni.
- **Chiavi VAPID**: configurate via variabili d'ambiente da Secret Kubernetes `tacitus-vapid` (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, es. `mailto:admin@ethos-adamas.it`). Se non configurate (es. sviluppo locale o test senza push), il backend avvia normalmente disabilitando solo l'invio Web Push (mantenendo attiva la coda offline!).
- **Nginx & CSP (`frontend/nginx.conf`)**: aggiungere MIME `application/manifest+json` per `.webmanifest`, header `Cache-Control: no-cache` per `/sw.js` (preservando gli stessi header di sicurezza `Content-Security-Policy`, `Referrer-Policy`, `X-Content-Type-Options`), mantenendo `default-src 'self'` (che già autorizza `manifest-src` e `worker-src` same-origin).
- **Regole `AGENTS.md`**: tutte le regole frontend (funzioni `const name = () => {}`, niente handler inline in JSX, HTML in `frontend/src/ui/`, test Given/When/Then in `__test__/`, niente `utils`/`common`/`constants`, stato non serializzabile fuori da Redux).

---

## 4. Design dettagliato

### 4.1 Persistenza crittografica in `protocol/` (Double Ratchet & Sender Keys)

Per riprendere le sessioni E2EE tra aperture della PWA e decifrare la coda offline senza perdere la forward secrecy del ratchet:

1. **`PeerSession` export / import e finestra `skipped_keys` (`protocol/src/lib.rs`)**:
   - Estendere `Ratchet` con una finestra limitata di `skipped_keys` (`MAX_SKIP = 64`, indicizzata per `(ratchet_key: [u8; 32], message_number: u32)`, con evizione FIFO e zeroizzazione su consumo/evizione/`Drop`, analoga a `GroupReceiverKey`), così un eventuale messaggio scaduto dopo 7 giorni o scartato per `offline_queue_full` non desincronizza mai in modo permanente la `Sessione sicura`.
   - `PeerSession::export_state_json(&self) -> Result<String, ProtocolError>` (solo in `SessionState::Ready`): serializza `version: 1`, `own` doc, `peer` doc, `session_id`, `root`, `own_secret`, `own_public`, `peer_public`, `sending_chain`, `receiving_chain`, `sent`, `received`, `previous_sent` e `skipped_keys` (campi binari Base64URL, `#[serde(deny_unknown_fields)]`).
   - `PeerSession::import_state_json(expected_own: &IdentityDocument, expected_peer: &[u8], json: &str) -> Result<Self, ProtocolError>`: verifica che `own` e `peer` corrispondano esattamente a `expected_own` e `expected_peer` e ripristina `SessionState::Ready(Ratchet)`.
   - WASM exports: `session.exportStateJson(): string`, `PeerSession.importStateJson(own: IdentityDocument, expectedPeerId: string, json: string): PeerSession`.
2. **`GroupSenderKey` & `GroupReceiverKey` export / import (`protocol/src/groups.rs`)**:
   - `GroupSenderKey::export_state_json(&self)` / `GroupSenderKey::import_state_json(group_id, sender_id, json)` (serializza `version: 1`, `key_id`, `chain_key`, `iteration`, `signing_secret: 32B` validato con `SigningKey::from_slice`).
   - `GroupReceiverKey::export_state_json(&self)` / `GroupReceiverKey::import_state_json(group_id, sender_id, json)` (serializza `version: 1`, `key_id`, `chain_key`, `iteration`, `signing_public: 65B`, `skipped_keys` fino a `MAX_SKIP = 64`).
   - WASM exports: `senderKey.exportStateJson()`, `GroupSenderKey.importStateJson(...)`, `receiverKey.exportStateJson()`, `GroupReceiverKey.importStateJson(...)`.
3. **Salvataggio atomico cifrato sul dispositivo (`frontend/src/infrastructure/persistence/localPersistence.ts`)**:
   - Le stringhe JSON esportate dalle sessioni 1-a-1 (`sessioniSicure: Record<TacitusId, string>`) e dai Gruppi (`sessioniGruppo: Record<GroupId, { pairwise, senderKey, receiverKeys }>`) vengono salvate **dentro lo stesso snapshot cifrato AES-256-GCM** insieme a `conversazioni`, `relazioni` e `gruppi`, subito dopo ogni handshake completato, rotazione Sender Key, invio o decifratura di messaggio (e mai messe in Redux!).
   - All'avvio dell'app autenticata, prima ancora della connessione WebSocket, il client re-importa in `sessioniSicureAttive` e `sessioniGruppoAttive` tutte le sessioni persistite e segna i relativi Contatti/Gruppi pronti in Redux (`sessioniSicure[id] = 'pronta'`, `prontiPerGruppo[groupId] = true` se `senderKey` è stata distribuita ad almeno un altro Membro).
   - **Rimozione / Blocco / `Cancella dati`**: elimina immediatamente anche gli stati ratchet/Sender Key persistiti.

---

### 4.2 Semantica P2 per 1-a-1 e Gruppi (Online + Offline)

#### 4.2.1 Chat 1-a-1 asincrona (e retrocompatibilità `1.4.0`)
- **Capability dedicata `"offline_delivery"`**: i client `2.0.0` annunciano `"features": ["reconnect_receipt", "groups", "offline_delivery"]` in `auth.respond`. Solo le coppie in cui **entrambi** i peer supportano `"offline_delivery"` diventano `offline_capable = 1` in SQLite; le sessioni con peer `1.4.0` (`offline_capable = 0`) restano 100% invariate (scadenza 30 s → `contact.state { active: false }`, nessuna coda offline).
- **Prima associazione**: invariata — entrambi online, `contact.add` reciproco, handshake SIGMA-I, scambio `reconnect.receipt`, stato `PeerSession` salvato cifrato in locale.
- **Dopo la prima associazione (anche se il peer è offline)**:
  - Per le Relazioni `offline_capable = 1`, `scadenza_sessione` (dopo 30 s) **non** termina la Relazione e **non** invia `contact.state { active: false }`: invia soltanto `presence.changed { online: false }`.
  - Su Alice, `presenzeContatti[Bob]` diventa `'offline'`, ma la `Sessione sicura` persistita **rimane pronta** (non viene eliminata su `offline` né su `relayDisconnesso`, ma solo su `contattoRimosso`, `contattoBloccato`, `relazioneDisattivata` o re-handshake esplicito).
  - Al rientro (anche dopo riavvio del server), `snapshot_relazioni` carica da SQLite le Relazioni `offline_capable = 1` (con `nickname` e `peer_features` dalla tabella `identities_meta`) ed emette `contact.matched { online: false, peer_features }` anche per Contatti offline, così il client sa subito che la Relazione è ancora attiva (e non rimossa/bloccata mentre era offline).
  - In UI, il composer 1-a-1 resta **abilitato per i messaggi di testo** appena il proprio relay è `online` e `sessioniSicure[Bob] === 'pronta'` (placeholder *«Scrivi un messaggio (sarà consegnato al rientro)»* quando il Contatto è offline; il bottone **Album foto** resta disabilitato finché il Contatto è offline).
  - Quando Alice invia `message.send(to_id: Bob, body)`:
    - Se Bob è **online**: instradamento live identico a oggi (`message.received` + `message.sent`).
    - Se Bob è **offline**: il backend verifica che `(Alice, Bob)` sia in `verified_relationships` con `offline_capable = 1` (e nessun `Blocco` in SQLite), inserisce `(recipient: Bob, kind: "message", from_id: Alice, body)` nella tabella `offline_queue` (TTL `7 giorni`, max `200` elementi per destinatario; se piena restituisce `offline_queue_full`), invia `message.sent { queued: true }` ad Alice e invia una **Web Push** generica alle `PushSubscription` registrate per Bob.
- **Drenaggio ordinato (`queue.drained`) e recupero asimmetrico**:
  - Subito dopo `auth.ready`, il backend **drena in ordine FIFO** tutte le righe in `offline_queue` destinate a Bob (cancellandole subito da SQLite appena inserite nella mailbox) ed emette il frame marcatore `{ "v": 3, "type": "queue.drained" }`.
  - Bob decifra tutti i messaggi accodati col proprio Double Ratchet persistito **prima** di accettare o avviare eventuali re-handshake SIGMA-I.
  - Se dopo `queue.drained` uno dei due lati (con entrambi online) non possiede una `PeerSession` persistita (es. Contatto pre-P2 o recovery dopo errore), **qualsiasi lato privo di sessione** può avviare un `offer` (con tie-breaker `ownId < peerId` in caso di `offer` simultaneo), e l'altro lato accetta l'`offer` sostituendo la sessione precedente e persistendo la nuova.

#### 4.2.2 Gruppi asincroni (Sender Keys persistite + coda offline)
- **`group.state` completo e sincronizzazione eventi di membership**:
  - `group.state` restituisce **tutti i Membri verificati** persistiti in SQLite per quel `group_id` con campo `online: boolean` (retrocompatibile via `#[serde(default = "default_true")]`).
  - Gli eventi di ciclo di vita `group.invite.send` (`group.invite.received`), `group.invite.accepted`, `group.invite.declined`, `group.member.left`, `group.member.removed` e `group.dissolved` vengono **tutti** consegnati live agli online **e accodati in `offline_queue`** per il Creatore/Membri offline (così il Creatore offline non reinvia inviti già accettati/rifiutati e tutti i Membri conoscono ingressi/uscite appena rientrano).
- **Rotazione Sender Key (stile Signal reale)**:
  - La `SenderKey` di un Membro **NON viene più ruotata quando un Membro va semplicemente offline** (così i Membri offline possono decifrare tutti i messaggi in coda al rientro).
  - La `SenderKey` viene invece ruotata **solo al cambio effettivo di appartenenza del Gruppo**: rimozione (`group.member.removed`), uscita definitiva (`group.leave` / `group.member.left`) o ingresso di un **nuovo Membro** (`group.invite.accepted` / nuovo `member_id` non ancora presente nella distribuzione corrente).
  - La nuova `SenderKey` viene distribuita cifrata sulle `PeerSession` pairwise del Gruppo verso tutti i Membri del Gruppo — live per gli online e **accodata in `offline_queue`** per i Membri offline con cui esiste già una `PeerSession` pairwise persistita.
- **Membri mai sovrapposti online (senza X3DH)**:
  - Se il Membro C entra in un Gruppo mentre il Membro B è offline (quindi B e C non hanno ancora una `PeerSession` pairwise), anche i frame `group.pairwise.send` (`kind: "handshake"` e `kind: "sender_key"`) possono attraversare la `offline_queue` in modo asincrono; se un messaggio di Gruppo arriva prima che lo scambio `SenderKey` tra B e C sia completato (chiave `(senderId, keyId)` non ancora presente), il client lo scarta silenziosamente senza toast di errore né corruzione di stato, e scambia la `SenderKey` appena il pairwise si completa.
- **Invio messaggi di Gruppo con Membri offline**:
  - Il composer del Gruppo è abilitato appena la propria `SenderKey` è stata distribuita ad almeno un altro Membro del Gruppo (online **o** offline con `PeerSession` già stabilita) e il proprio relay è `online`.
  - Alla ricezione di `group.message.send(group_id, body)`:
    - Il backend consegna subito `group.message.received` a tutti i Membri **online** del Gruppo (esclusi i bloccati);
    - Per tutti gli altri Membri **verificati** del Gruppo in SQLite (non revocati, non bloccati reciprocamente col mittente) che sono attualmente **offline**, accoda `(recipient: M, kind: "group_message", group_id, from_id: mittente, body)` in `offline_queue` (TTL `7 giorni`, max `200` elementi totali per destinatario) e invia loro una **Web Push** generica.

---

### 4.3 Store SQLite sul Backend (`backend/`) & Web Push (VAPID)

#### 4.3.1 Persistenza SQLite (`backend/src/infrastructure/storage/sqlite_store.rs`)
- Nuova configurazione env in `Configurazione`:
  - `DATABASE_PATH` (default: `None` nei test in-memory, `/var/lib/tacitus/tacitus.db` in `deploy/backend.yaml`; se `None` usa SQLite `:memory:` così tutti i test esistenti girano velocissimi senza toccare disco!).
  - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (opzionali: se assenti, Web Push è disabilitato in modo pulito e `auth.ready` comunica `vapid_public_key: null`).
- Schema SQLite (tabelle minimali, **zero testo in chiaro**, **zero cronologie permanenti**):
  1. `identities_meta(tacitus_id TEXT PRIMARY KEY, nickname TEXT NOT NULL, features_json TEXT NOT NULL, updated_at INTEGER NOT NULL)` — metadati pubblici minimi per emettere `contact.matched { online: false, peer_features }` e `group.state` anche per peer offline o dopo riavvio.
  2. `blocks(from_id TEXT, to_id TEXT, PRIMARY KEY(from_id, to_id))` — sincronizzata con `contact.blocks.sync`, `contact.block`, `contact.unblock`.
  3. `verified_relationships(id_a TEXT, id_b TEXT, offline_capable INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(id_a, id_b))` — inserita su `contact.matched` e `contact.reconnect.sync` verificato (`offline_capable = 1` solo se entrambi annunciano `"offline_delivery"`); rimossa su `contact.remove` e `contact.block`.
  4. `group_rooms` + `group_members` + `group_invites` + `group_revocations` + `group_dissolutions` — stato minimo verificato crittograficamente dei Gruppi (Group ID, nome, creatore, `member_epoch` dei membri verificati, inviti con TTL 7 giorni, revoche e tombstone firmati) per consentire il fan-out offline e la sopravvivenza ai riavvii del pod.
  5. `offline_queue(id INTEGER PRIMARY KEY AUTOINCREMENT, recipient_id TEXT NOT NULL, kind TEXT NOT NULL, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)` — indice `(recipient_id, id)`.
     - **TTL**: `7 giorni` (`604_800` secondi). Task di pulizia periodico ogni 15 minuti elimina le righe scadute.
     - **Limiti**: massimo `200` messaggi testuali in coda per destinatario (`offline_queue_full` in caso di superamento; nei Gruppi la coda piena di un singolo membro non blocca gli altri), mentre i frame di controllo (revoche, scioglimenti, inviti/risposte, rotazioni `SenderKey` / handshake pairwise) dispongono di una riserva separata (fino a `64` frame di controllo per destinatario) così non vengono mai bloccati dai messaggi di testo; massimo `48 KiB` per `payload_json`.
     - **Cancellazione immediata**: al drenaggio dopo `auth.ready`, ogni riga viene rimossa da SQLite appena inserita nella mailbox della sessione attiva, seguito dal frame marcatore `queue.drained`.
  6. `push_subscriptions(id INTEGER PRIMARY KEY AUTOINCREMENT, tacitus_id TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, updated_at INTEGER NOT NULL)` — massimo `5` subscription per `tacitus_id`; pulizia automatica su HTTP `404` / `410 Gone` dal push service.

#### 4.3.2 Protocollo Wire V3 — Nuovi frame per Push & Consegna Offline
- **`auth.ready`** (server → client): aggiunge campo opzionale `vapid_public_key?: string` (Base64URL uncompressed P-256 public key del server, omesso se VAPID non configurato; ignorato dai client `1.4.0`).
- **`queue.drained`** (server → client): `{ "v": 3, "type": "queue.drained" }`, inviato una volta per sessione subito dopo aver svuotato la `offline_queue` iniziale del client (i client `1.4.0` non avendo `"offline_delivery"` non lo ricevono).
- **`push.subscribe`** (client → server):
  ```json
  { "v": 3, "type": "push.subscribe", "request_id": "...", "endpoint": "https://...", "p256dh": "<b64url>", "auth": "<b64url>" }
  ```
  Validazione strict: `endpoint` deve essere `https://` valido (no `localhost`/IP privati/SSRF — verifica dominio/IP pubblico o lista sicura! Max 2048 caratteri), `p256dh` 65B SEC1 valida, `auth` 16B. Risponde `push.subscribed { v: 3, request_id }`.
- **`push.unsubscribe`** (client → server):
  ```json
  { "v": 3, "type": "push.unsubscribe", "request_id": "...", "endpoint": "https://..." }
  ```
  Rimuove la subscription da SQLite e risponde `push.unsubscribed { v: 3, request_id }`.
- **Conferma accodamento**: `message.sent` e `group.message.sent` possono includere `#[serde(skip_serializing_if = "Option::is_none")] queued: Option<bool>` (o `queued_count: Option<u32>` per i gruppi), così i client `1.4.0` restano compatibili.
- **Nuovo codice errore**: `offline_queue_full` (se la coda del destinatario ha già 200 elementi in attesa).

#### 4.3.3 Invio Web Push asincrono (non bloccante sul RelayActor!)
- **Anti-SSRF e sicurezza**: l'invio HTTPS verso `endpoint` gira in un **worker asincrono dedicato** (canale `mpsc` bounded, es. 512 elementi, **mai** dentro il loop del `RelayActor`!), con timeout stretto (`5s`), **zero redirect HTTP** (`redirect::Policy::none()`), verifica che l'host risolto non sia loopback/privato/link-local/metadata (`169.254.169.254`, `10.0.0.0/8`, `127.0.0.0/8`, `::1`, ecc.) e rate-limit/coalescing per destinatario (es. max 1 push ogni 5 secondi per lo stesso `tacitus_id` per evitare tempeste di notifiche se arrivano 10 messaggi di fila!).
- **Payload cifrato RFC 8291 (`aes128gcm`)**: JSON minimale generico `{"v":1,"event":"new_message"}` (nessun `tacitus_id`, nessun mittente, nessun testo!).
- **Gestione `404`/`410 Gone`**: rimuove automaticamente la subscription scaduta da SQLite.
- **Nuove metriche Prometheus su `:9090/metrics`** (zero PII, integrate anche nella Dashboard 1):
  - `tacitus_offline_queue_depth` (gauge)
  - `tacitus_offline_queue_total{result="enqueued|delivered|expired|rejected_full"}` (counter)
  - `tacitus_web_push_subscriptions` (gauge)
  - `tacitus_web_push_total{result="sent|gone|failed|coalesced"}` (counter)

#### 4.3.4 Aggiornamento K3s (`deploy/backend.yaml`)
- Aggiungere `PersistentVolumeClaim` `tacitus-backend-data` (`storageClassName: local-path`, `accessModes: [ReadWriteOnce]`, `storage: 1Gi`) nel namespace `tacitus`.
- Montarlo in `/var/lib/tacitus` sul container `backend`, aggiungere `fsGroup: 65532` nel `pod.securityContext`, mantenere `readOnlyRootFilesystem: true`, e aggiungere le env:
  - `DATABASE_PATH=/var/lib/tacitus/tacitus.db`
  - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` da Secret opzionale `tacitus-vapid` (`optional: true`, così il pod parte anche prima della creazione del Secret!).
- Documentare il comando per generare e applicare il Secret `tacitus-vapid` in `README.md` / `deploy/`.

---

### 4.4 Frontend PWA, Service Worker & Push UI (`frontend/`)

1. **Manifest PWA & Icone (`frontend/public/`)**:
   - `frontend/public/manifest.webmanifest`: `name: "Tacitus"`, `short_name: "Tacitus"`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`, `background_color: "#111110"`, `theme_color: "#1a1e1d"`, `lang: "it"`, icone `192x192`, `512x512` (standard + `maskable`) e `apple-touch-icon` `180x180` generate in stile coerente con Tacitus (SVG/PNG puliti).
   - Aggiornare [frontend/index.html](file:///home/daniele/Dev/tacitus/frontend/index.html) con `<link rel="manifest" href="/manifest.webmanifest">`, `<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">`, `<meta name="apple-mobile-web-app-capable" content="yes">`, `<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">`, `<meta name="apple-mobile-web-app-title" content="Tacitus">`, `<meta name="theme-color" content="#1a1e1d">`.

2. **Service Worker (`frontend/public/sw.js`)**:
   - Gestore `install` (`skipWaiting`) e `activate` (`clients.claim`).
   - Gestore `push`: legge il segnale generico e chiama subito `event.waitUntil(self.registration.showNotification('Tacitus', { body: 'Hai ricevuto un nuovo messaggio', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: 'tacitus-message', renotify: true }))`.
   - Gestore `notificationclick`: chiude la notifica, porta in primo piano un eventuale client/finestra aperta di Tacitus oppure apre `/` (`clients.openWindow('/')`).
   - Nessuna cache aggressiva di HTML/API che possa bloccare aggiornamenti di versione (solo registrazione SW pulita + push handling!).

3. **Gestione Web Push nelle Impostazioni (`frontend/src/infrastructure/notifications/webPush.ts` & `AppHeader.tsx`)**:
   - Quando l'utente abilita `Notifiche` nelle Impostazioni (su Web browser / PWA, non Tauri) **e** il server ha fornito `vapidPublicKey` in `auth.ready`:
     - Registra `/sw.js`, chiama `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })` e invia `push.subscribe` al backend!
   - Quando l'utente disabilita `Notifiche` o preme `Cancella dati`:
     - Chiama `subscription.unsubscribe()` e invia `push.unsubscribe` al backend!
   - **Guida contestuale chiara su iOS Safari non installato**:
     - Se il browser è iOS Safari e **non** è in modalità `standalone` (`!window.matchMedia('(display-mode: standalone)').matches`), il testo di aiuto sotto `Notifiche` spiega chiaramente in una riga: *«Su iPhone/iPad, aggiungi Tacitus alla schermata Home (Condividi → Aggiungi alla schermata Home) per attivare le notifiche push.»*
   - All'avvio successivo, se `Notifiche` è abilitato e la `PushSubscription` esiste già nel browser, la ri-sincronizza silenziosamente via `push.subscribe` dopo `auth.ready` (così la subscription resta sempre valida anche se il DB backend venisse ricreato).

4. **UX messaggi offline (1-a-1 & Gruppi)**:
   - Se una `Sessione sicura` è pronta (anche se il Contatto è `offline`), il composer 1-a-1 resta attivo con placeholder *«Scrivi un messaggio (sarà consegnato al rientro)»*; l'icona allegato foto/Album mostra tooltip e resta disabilitata finché il Contatto è offline.
   - Nei Gruppi, appena la propria `SenderKey` è distribuita ad almeno un altro Membro (anche se attualmente offline), il composer resta attivo con placeholder *«Scrivi un messaggio (consegna al rientro dei membri)»* se nessuno degli altri è online in quel momento.

---

### 4.5 `CHANGELOG.md` in italiano per l'utente medio

Creazione di [CHANGELOG.md](file:///home/daniele/Dev/tacitus/CHANGELOG.md) nella root del repo, scritto in italiano chiaro, scorrevole e comprensibile da chiunque (zero gergo crittografico/tecnico: niente "HKDF", "SIGMA-I", "Redux", "WASM", "PromQL"), basato sulla storia reale dei tag git:
- **`2.0.0`** — App installabile su telefono (PWA) con notifiche push su Android e iPhone/iPad; consegna dei messaggi anche quando l'altra persona o i membri del gruppo sono offline; chat di gruppo private con gestione di invitati e membri da parte del creatore; riattivazione automatica dei contatti all'apertura; suono "bling" opzionale per le notifiche su PC; pannello conversazioni ridimensionabile su PC; dashboard privata di monitoraggio per chi gestisce il server.
- **`1.4.0`** — Nuovo stile grafico «Lettera» (chiaro, scuro e rétro), digitazione molto più fluida nelle chat lunghe, visualizzatore foto a schermo intero migliorato e sistemazioni di layout su smartphone.
- **`1.3.1`** — Miglioramenti e correzioni alla visualizzazione della chat e delle foto.
- **`1.3.0`** — Aggiornamento grafico dell'interfaccia e miglioramenti di stabilità generale.
- **`1.2.0`** — Invio di foto e album con richiesta di consenso esplicita, anteprima prima dell'invio, zoom sulle foto, drag & drop e incolla immagini, scelta del tema (chiaro, scuro, rétro), notifiche locali e pannello impostazioni per singolo contatto (blocco, rimozione e consenso foto).
- **`1.1.0`** — Inserimento rapido delle emoji nella barra di scrittura.
- **`1.0.0`** — Prima versione stabile di Tacitus: chat privata 1-a-1 senza registrazione, codice identificativo personale, consenso reciproco tra contatti e cronologia salvata solo sul proprio dispositivo.
- **`0.1.0`** — Prototipo iniziale del progetto.

---

## 5. Decisioni prese da noi (da confermare alla lettura)

- **TTL e capacità coda offline**: scadenza automatica dopo **7 giorni** (cancellazione immediata appena consegnato), massimo **200 messaggi** in coda per destinatario.
- **Foto/Album**: rimangono **online-only** (solo testo, inviti/eventi di gruppo, revoche/scioglimenti e rotazioni Sender Key passano dalla coda offline).
- **Resilienza ratchet e recupero asimmetrico**: aggiunta finestra `skipped_keys` (max `64`) anche in `PeerSession` (così una scadenza TTL o `offline_queue_full` non rompe la sessione), frame marcatore `queue.drained` a fine drenaggio iniziale, e capability `"offline_delivery"` per mantenere `1.4.0` 100% intatto.
- **Gruppi offline senza X3DH**: `group.state` include tutti i Membri verificati con flag `online`, gli eventi `group.invite.accepted`/`declined`/`member.left`/`removed`/`dissolved` sono accodati anche per chi è offline, e i `group.pairwise.send` attraversano la coda offline così due Membri possono scambiare chiavi anche senza sovrapporsi nello stesso istante.
- **SQLite su K3s**: PVC `local-path` da `1Gi` montato in `/var/lib/tacitus` (`fsGroup: 65532`, `readOnlyRootFilesystem: true` sul resto del container, `replicas: 1`, `strategy: type: Recreate`), con `rusqlite` `bundled` e `reqwest` `rustls`+`webpki-roots` per zero dipendenze OS in `backend/Dockerfile`.
- **Rate-limit / coalescing Web Push**: al massimo 1 notifica push ogni 5 secondi per lo stesso destinatario offline, payload generico cifrato RFC 8291 (*«Hai ricevuto un nuovo messaggio»*), protezione anti-SSRF sugli endpoint push.
- **Secret VAPID opzionale**: se non configurato in sviluppo/test, il backend funziona comunque con coda offline attiva e senza invio push.

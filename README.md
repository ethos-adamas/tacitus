# Tacitus

Tacitus è una messaggistica privata end-to-end encrypted per Web (Progressive Web App installabile su smartphone e desktop), Android e iOS con Conversazioni 1-a-1 (testo asincrono e Album foto online-only) e Gruppi testuali privati basati su Sender Keys. Non ha account, directory pubbliche o cronologie permanenti sul server: per comunicare 1-a-1 due Identità devono approvarsi reciprocamente dal vivo la prima volta, mentre in seguito i messaggi testuali (1-a-1 e di Gruppo) viaggiano anche quando il destinatario è offline tramite una coda cifrata temporanea (TTL 7 giorni) accompagnata da notifiche Web Push generiche.

Tacitus usa la versione 2 del protocollo crittografico e la versione 3 del protocollo wire (esteso nella `2.0.0` con capability negotiation retrocompatibile per `1.4.0`). Il wire V3 sostituisce integralmente V1 e V2: i vecchi frame non sono accettati né migrati.

Le novità per gli utenti dalla versione `0.1.0` alla `2.0.0` sono raccontate in italiano semplice in [`CHANGELOG.md`](CHANGELOG.md).

## Componenti

- `protocol/`: core Rust condiviso, usato nativamente nei test e compilato in WebAssembly nel client (handshake SIGMA-I, Double Ratchet con finestra `skipped_keys` ed export/import dello stato crittografico, ricevute di riconnessione, certificati di gruppo e Sender Keys persistibili);
- `frontend/`: unica SPA React/Vite e **PWA installabile** (`manifest.webmanifest`, Service Worker `/sw.js`, icone app, meta tag iOS e Web Push) per Web e Tauri mobile;
- `frontend/src-tauri/plugins/identity/`: provider Android Keystore/StrongBox e iOS Secure Enclave/Keychain;
- `backend/`: registry e relay WebSocket Axum con `SqliteStore` locale minimo (`DATABASE_PATH`, in-memory `:memory:` quando omesso), coda cifrata offline P2, worker Web Push asincrono (RFC 8291 + VAPID con anti-SSRF) e listener interno `/metrics` senza PII;
- `deploy/`: deploy K3s a replica singola (`Recreate`, PVC `tacitus-backend-data` da `1Gi` su `local-path` e Secret opzionale `tacitus-vapid`);
- [`deploy/monitoring/`](deploy/monitoring/README.md): stack K3s di osservabilità (VictoriaMetrics, `node-exporter`, `kube-state-metrics`, Grafana) accessibile esclusivamente via Tailscale.

In produzione l'Ingress pubblico usa un solo origin: `/` serve il client e `/ws` il relay. La porta interna `9090` delle metriche non viene mai esposta sull'Ingress.

## Protocollo crittografico Tacitus V2

### Identità e Tacitus ID

L'Identità contiene un nickname immutabile e una chiave pubblica ECDSA P-256 SEC1 non compressa. Il documento canonico è:

```text
0x02 | nickname_len:u8 | nickname_ascii | 0x41 | p256_public_key:65
```

Il nickname viene normalizzato in minuscolo e deve rispettare `^[a-z0-9_]{3,24}$`. La chiave privata è non esportabile:

- Web: `CryptoKey` WebCrypto in IndexedDB;
- Android: P-256 in Android Keystore, StrongBox quando disponibile;
- iOS: P-256 nel Secure Enclave; il simulatore usa Keychain software per consentire lo sviluppo.

Il Tacitus ID è lungo 128 bit:

```text
SHA-256("tacitus/id/v2\0" || documento_identità)[0..16]
```

Viene mostrato come 26 caratteri Crockford Base32 nel formato `5-5-5-5-6`. È un locator umano, non una credenziale. Una collisione con una chiave diversa viene rifiutata.

### Autenticazione del relay

Il relay invia un nonce casuale monouso di 32 byte. Il client firma con ECDSA P-256/SHA-256:

```text
"tacitus/auth/v2\0" | documento_len:u16_be | documento_identità | nonce:32
```

La firma wire è `r || s` a 64 byte, codificata Base64URL. Una nuova Sessione autenticata della stessa Identità chiude la precedente. Il relay conserva il binding ID/chiave soltanto in RAM e non registra metadati applicativi nei log.

### Consenso, consegna asincrona (P2) e handshake

La prima associazione tra due nuovi Contatti richiede ancora che entrambe le Identità siano online ed esprimano Intenti di contatto reciproci (nessun X3DH o prekey bundle). Una volta stabilita la Relazione, il comportamento dipende dalle capability negoziate:

- **Coppie `2.0.0` con `"offline_delivery"` (`offline_capable = 1`)**: quando entrambi i peer annunciano `"offline_delivery"`, la Relazione verificata e i relativi metadati minimi (`identities_meta`) vengono persistiti in `SqliteStore` insieme ai Blocchi. La scadenza dei 30 secondi alla disconnessione non termina più la Relazione e non emette `contact.state { active: false }`, ma soltanto `presence.changed { online: false }`. Al rientro (anche dopo riavvio del server), `snapshot_relazioni` emette `contact.matched { online: false, peer_features }` prima del drenaggio FIFO della coda offline (`queue.drained`), così il client decifra i messaggi accodati sul proprio Double Ratchet persistito prima di avviare eventuali re-handshake mancanti.
- **Coppie pre-P2 o `1.4.0` (`offline_capable = 0`)**: conservano integralmente la semantica online-only (scadenza dopo 30 secondi → `contact.state { active: false }`, nessuna coda offline, riattivazione tramite `Riattiva` o `Ricevuta di riconnessione`).

La rimozione cancella la Relazione e il relativo stato locale/server; per ricrearla servono due nuovi Intenti. Un Blocco è unilaterale: elimina Relazione, coda pendente tra i due peer e Intenti reciproci, e impedisce nuovi Intenti, accodamenti offline, inviti ai Gruppi, notifiche push e Messaggi cifrati tra le due Identità (anche dopo riavvii del backend grazie alla persistenza dei `blocks` in `SqliteStore`). Lo sblocco non ricrea alcuna Relazione.

### Auto-riattivazione dei Contatti (`Ricevuta di riconnessione`)

Per evitare di dover premere `Riattiva` dopo ogni disconnessione oltre 30 secondi o riavvio del server con i peer senza `"offline_delivery"` (o per recuperare coppie prive di sessione locale persistita) senza però indebolire il limite anti-spam sui nuovi Intenti manuali (`5`), i client `2.0.0` usano ricevute crittografiche firmate:

- **Negoziazione capability (retrocompatibilità `1.4.0`)**: in `auth.respond` i client `2.0.0` dichiarano `"features": ["reconnect_receipt", "groups", "offline_delivery"]` (opzionale, default `[]` per `1.4.0`); il relay propaga `"peer_features"` in `contact.matched` (ignorato dai client `1.4.0`). Le nuove funzionalità si attivano solo quando entrambi i peer le dichiarano.
- **Scambio silenzioso della ricevuta**: appena una `Sessione sicura` 1-a-1 diventa pronta con un peer che supporta `reconnect_receipt`, ciascun client firma con ECDSA P-256 il payload canonico:

```text
"tacitus/reconnect/v1\0" | beneficiary_id:16 | signer_id:16
```

  e lo invia nel canale cifrato come contenuto di controllo `content_version = 3` (`{ "type": "reconnect.receipt", "signature": "<b64url-64B>" }`), senza creare messaggi o notifiche. Il destinatario verifica la firma contro il documento pubblico autenticato nella `Sessione sicura` e salva la ricevuta nello snapshot locale cifrato associato al Contatto (eliminandola in caso di rimozione o Blocco).
- **Sincronizzazione all'accesso (`contact.reconnect.sync`)**: al momento della connessione (`auth.ready` / `relayConnesso`), il client invia le proprie ricevute salvate (fino a **64** Contatti, esclusi i Contatti bloccati). Il relay verifica `IdentityDocument` + firma (`verify_reconnect_receipt`), ignora voci verso sé stessi, in presenza di un Blocco o di Relazioni già attive, e usa un budget separato di **64** intenti di riconnessione per Identità distinto dal limite di **5** Intenti manuali (`contact.add`). Se l'altra Identità è online con un intento reciproco (manuale o di riconnessione), la `Relazione` viene stabilita immediatamente emettendo `contact.matched`; altrimenti l'intento viene accodato e il client mostra `In attesa del Contatto` senza il pulsante `Riattiva`. Contatti salvati prima della `2.0.0` restano `da-riattivare` solo al primo riaccesso e acquisiscono la ricevuta al primo handshake `2.0.0`.

L'Identità col Tacitus ID lessicograficamente minore inizia un handshake autenticato in stile SIGMA-I. Ogni lato genera X25519 effimero, deriva chiavi distinte con HKDF-SHA-256 e cifra i documenti e le firme dell'Identità con AES-256-GCM-SIV. Le firme coprono versione, ID, session ID, entrambe le chiavi effimere, ruolo e prima chiave ratchet; non firmano i singoli messaggi.

```text
Alice                          Relay opaco                         Bob
  |                                |                                |
  |-- contact.add(Bob ID) -------->|                                |
  |                                |<------- contact.add(Alice ID) --|
  |<------- contact.matched -------|------- contact.matched -------->|
  |                                |                                |
  | genera eA, session ID          |                                |
  |-- OFFER(session, eA) --------->|------------------------------->|
  |                                |        genera eB, DH(eB,eA)     |
  |                                |        firma transcript come B |
  |<-- RESPONSE(eB, AEAD{docB,sigB}) <------------------------------|
  | DH(eA,eB), verifica ID e sigB  |                                |
  | genera ratchet A, firma come A |                                |
  |-- CONFIRM(rA, AEAD{docA,sigA})->|------------------------------>|
  |                                | verifica ID e sigA, ratchet     |
  |<================ Sessione Double Ratchet pronta ===============>|
```

Il relay vede mittente, destinatario, tempi e dimensione a bucket, ma non chiavi di sessione, documenti cifrati nell'handshake o testo.

### Double Ratchet, persistenza locale e coda offline P2

La chiave root iniziale viene derivata dal DH dell'handshake. Il ratchet DH usa X25519; ogni cambio di chiave DH aggiorna root key e sending/receiving chain con HKDF-SHA-256. Ogni messaggio consuma una message key diversa derivata con HMAC-SHA-256. `PeerSession` mantiene una finestra limitata di `skipped_keys` (fino a **64** chiavi saltate tra epoche DH, con evizione FIFO e zeroizzazione al consumo o `Drop`).

Per le Relazioni `offline_capable`, lo stato del Double Ratchet (`PeerSession::export_state_json`) viene salvato cifrato esclusivamente sul dispositivo dentro lo snapshot AES-256-GCM (mai in Redux, mai in chiaro sul server) subito dopo handshake, invio o ricezione. In assenza di sessione persistita (es. Contatto `1.4.0` o recovery), un lato privo di sessione con entrambi online avvia un re-handshake SIGMA-I con tie-breaker deterministico `ownId < peerId`.

Il testo viene cifrato con AES-256-GCM-SIV e nonce casuale da 96 bit. L'associated data canonica autentica:

```text
versione | session ID | from ID | to ID | ratchet public key |
previous chain length | message number | bucket | nonce
```

Il plaintext autenticato contiene versione, timestamp, message ID casuale, lunghezza reale, UTF-8 e padding casuale. I bucket del plaintext sono `256, 512, 1024, 2048, 4096, 8192, 16384, 32768` byte; il ciphertext aggiunge il tag da 16 byte. Il limite UI è 4.000 caratteri.

Il receiver rifiuta AEAD non valida, ID/sessione errati, replay, salti oltre `64` messaggi e messaggi fuori ordine non coperti da `skipped_keys`. Per le coppie `offline_capable = 1`, il backend accoda in `offline_queue` (SQLite locale, zero testo in chiaro) i Messaggi cifrati destinati a un Contatto offline entro limiti rigidi:

- **TTL 7 giorni (`604.800` s)**: le righe scadute vengono rimosse automaticamente ogni 15 minuti (e alla rilevazione di coda piena).
- **Capacità per destinatario**: massimo **200** messaggi testuali (`kind = 'message'`, errore `offline_queue_full` al superamento) più una riserva separata fino a **64** frame di controllo (`kind = 'control'` per inviti/eventi di gruppo, revoche, scioglimenti e distribuzione `SenderKey`/pairwise), così i messaggi di testo non bloccano mai i frame critici di sicurezza; ogni riga JSON accodata è limitata a `64 KiB` (a copertura di `CorpoCifrato` fino a `48 KiB`).
- **Cancellazione immediata (write-before-delete)**: al rientro dopo `auth.ready`, il server drena la coda in ordine FIFO, elimina le righe da SQLite soltanto dopo la scrittura effettiva sul WebSocket e chiude il drenaggio con `{ "v": 3, "type": "queue.drained" }`.

Il padding nasconde la lunghezza esatta all'interno del bucket, non il bucket, la frequenza o gli orari. Non c'è cover traffic; la resistenza completa alla traffic analysis non è una garanzia della V2.

### Foto, Album e consenso (online-only)

Un Album contiene da 1 a 10 foto. Il client accetta JPEG, PNG e WebP fino a 20 MiB e 24 megapixel per originale, ridimensiona il lato maggiore a 2048 pixel e ricodifica in WebP statico (massimo 5 MiB per foto). Non invia nomi di file, EXIF o XMP; può conservare il profilo colore generato dall'encoder. Il browser decodifica le foto; dove manca l'encoder WebP del canvas, il modulo WASM usa `image-webp`. **Gli Album foto restano rigorosamente online-only** anche nella `2.0.0`: non è prevista alcuna coda offline per le immagini, GIF animate o video (in UI il pulsante foto, il drag & drop e l'incolla immagini restano disabilitati finché il Contatto è offline).

Prima di inviare qualsiasi byte delle foto viene scambiata un'offerta cifrata. Per un Contatto nuovo il destinatario vede un piccolo avviso: accettando autorizza anche gli Album successivi. Rifiutando disabilita ulteriori richieste da quel Contatto. L'ingranaggio del Contatto permette di tornare a «Chiedi consenso», accettare automaticamente o non ricevere; «Ricevi foto e album» nelle impostazioni globali prevale sulle scelte dei singoli Contatti. Il consenso riguarda la ricezione, non l'invio, e viene conservato solo nello snapshot locale cifrato.

Il wire esterno rimane V3 e il relay continua a inoltrare esclusivamente body opachi, senza conservare immagini o offerte. Nel plaintext cifrato, la versione contenuto `2` identifica il testo esistente e `3` identifica JSON UTF-8 limitato a 32.000 byte. La struttura autenticata e il Double Ratchet restano gli stessi. Per scambiare Album entrambi i client devono essere aggiornati: i client precedenti non comprendono il contenuto `3`.

| Contenuto cifrato | Campi oltre a `type` e `id` (UUID casuale dell'Album) |
| --- | --- |
| `album.offer` | `sizes`: 1–10 dimensioni in byte delle foto WebP |
| `album.answer` | `accepted`: consenso alla trasmissione |
| `album.chunk` | `index`: foto da 0; `offset`: byte da 0; `data`: Base64URL senza padding, massimo 18.000 byte decodificati |
| `album.ack` | `index`, `offset`: posizione successiva attesa |
| `album.cancel` | nessun altro campo |

Il mittente aspetta l'ACK di ogni blocco e distanzia i blocchi di almeno 50 ms. Il destinatario accetta solo dimensioni, indice e offset concordati, controlla il contenitore [WebP](https://developers.google.com/speed/webp/docs/riff_container) e decodifica la foto prima di salvarla. Sono ammessi un trasferimento in uscita e uno in ingresso per dispositivo, con al massimo cinque offerte in attesa. L'offerta scade dopo due minuti; un blocco senza risposta scade dopo 30 secondi. Questi timeout riguardano gli Album, non gli Intenti di contatto. Disconnessione, annullamento o rimozione del Contatto interrompono il trasferimento senza ripresa automatica.

Le foto diventano visibili nella cronologia dopo il salvataggio dell'intero Album. L'ultimo ACK viene inviato dopo il commit locale del destinatario. Se la connessione cade proprio tra commit e ACK, il destinatario può avere l'Album e il mittente vedere un trasferimento interrotto: non esiste una copia sul server con cui riconciliarli.

Il relay non vede consenso, tipo di contenuto, nomi o dimensioni esatte delle foto. Vede ancora gli interlocutori, i bucket (ora anche 32.768 byte), tempi, numero e direzione dei frame: un trasferimento di immagini può essere dedotto da questi segnali. Non viene fornita resistenza completa all'analisi del traffico.

### Gruppi E2EE (Sender Keys e consegna asincrona)

I Gruppi estendono il modello E2EE a relay cieco di Tacitus alle chat multi-partecipante solo testuali (nella `2.0.0` i Gruppi supportano testo fino a 4.000 caratteri, senza Album foto) con supporto alla consegna asincrona P2:

- **Identità del Gruppo e ruoli**: ogni Gruppo ha un `Group ID` casuale a 128 bit in Crockford Base32 (`5-5-5-5-6`) e un nome di `3..=32` caratteri stampabili (senza caratteri di controllo). Solo il **Creatore** può invitare Contatti dalla propria rubrica, annullare Inviti al Gruppo in attesa, visualizzare i tab `Aggiunti (N)` / `In attesa (M)` (quando non ci sono altri Membri aggiunti vede solo gli invitati in attesa; quando esistono aggiunti il tab `In attesa (0)` resta visibile con `0 contatti in attesa`), rimuovere Membri del Gruppo ed eliminare globalmente il Gruppo (`Elimina Gruppo`). I **Membri del Gruppo** non Creatore vedono i Membri osservati (con badge `Creatore` e presenza online/offline), partecipano alla chat e possono uscire volontariamente (`Esci dal Gruppo`), senza vedere gli inviti pendenti né gestire altri partecipanti.
- **Stato persistito su `SqliteStore` e coda offline P2**: per i Gruppi abilitati a `"offline_delivery"`, il backend persiste stanze, Membri verificati, Inviti pendenti (TTL **7 giorni**), revoche e tombstone firmati di scioglimento in `SqliteStore`. `group.state` restituisce tutti i Membri verificati con il flag `online: boolean`. Gli eventi di ciclo di vita (`group.invite.received`, `group.invite.accepted`, `group.invite.declined`, `group.member.left`, `group.member.removed`, `group.dissolved`) e i messaggi testuali (`group.message.send`) vengono consegnati live ai Membri online e accodati in `offline_queue` per i Membri verificati offline (con notifica Web Push generica; in un Gruppo, la coda piena di un singolo membro non blocca la consegna agli altri).
- **Certificati firmati e ciclo di vita (`protocol/`)**:
  - **Appartenenza**: `"tacitus/group-member/v1\0" | group_id:16 | creator_id:16 | member_id:16 | epoch:u64_be | group_name_len:u8 | group_name_utf8` firmato dal Creatore con ECDSA P-256 (`epoch >= 1`). La membership duratura vive nello snapshot locale cifrato sui dispositivi dei Membri.
  - **Revoca e re-invito**: quando il Creatore rimuove un Membro incrementa `epoch` e firma `"tacitus/group-revoke/v1\0" | group_id:16 | creator_id:16 | revoked_member_id:16 | epoch:u64_be`. Una revoca invalida qualsiasi certificato con `member_epoch <= revoked_epoch`; se il Creatore re-invita quel Contatto, emette un nuovo certificato con `member_epoch > revoked_epoch` che riabilita il Membro preservandone la cronologia locale.
  - **Scioglimento globale (`Elimina Gruppo`)**: il Creatore firma `"tacitus/group-dissolve/v1\0" | group_id:16 | creator_id:16`. Il relay annulla tutti gli inviti pendenti, notifica `group.dissolved` ai Membri online e accoda l'evento per gli offline, conservando in `SqliteStore` il tombstone per `(group_id, creator_id)` e rifiutando futuri `group.join` con `group_dissolved`.
  - **Sola lettura locale**: i Membri rimossi (`group.member.removed` / `group_member_revoked`) o appartenenti a un Gruppo sciolto (`group.dissolved` / `group_dissolved`) passano in stato persistito di sola lettura (`Sei stato rimosso dal Gruppo` / `Il Gruppo è stato eliminato dal Creatore`) conservando la cronologia cifrata locale con l'azione `Elimina cronologia locale`.
- **Canali pairwise e Sender Keys persistite (server sempre cieco)**:
  - Per ogni coppia `(A, B)` di Membri verificati non bloccati nello stesso Gruppo (`A < B` inizia l'handshake), i client negoziano una `PeerSession` SIGMA-I + Double Ratchet dedicata tramite `group.pairwise.send` (`kind: "handshake"`), isolata dalle Conversazioni 1-a-1; anche i frame `group.pairwise.send` possono attraversare la coda offline di controllo quando i membri non si sovrappongono online.
  - Ogni Membro genera una `GroupSenderKey` (`key_id: 16B`, `chain_key: 32B`, `iteration = 0`, coppia effimera ECDSA P-256 `signing_key`) e ne distribuisce la copia (`kind: "sender_key"`) cifrata sulla `PeerSession` pairwise verso ciascun Membro verificato (live o via coda offline). Le `PeerSession` pairwise, `GroupSenderKey` e `GroupReceiverKey` sono salvate cifrate nello snapshot locale AES-256-GCM del dispositivo.
  - A ogni messaggio inviato, `protocol` avanza la catena con HMAC-SHA-256 cancellando la `chain_key` precedente (forward secrecy), applica il padding nei bucket `256..32768`, cifra una sola volta con AES-256-GCM-SIV e associated data `"tacitus/group-msg/v1\0" | group_id:16 | sender_id:16 | key_id:16 | iteration:u32_be | bucket:u32_be | nonce:12`, e firma `(AD || ciphertext)` con la propria chiave effimera P-256. Il relay effettua il fan-out dell'unico ciphertext opaco verso i Membri online (`group.message.received`) e accoda il payload opaco in `offline_queue` per i Membri verificati offline.
  - Il destinatario verifica la firma effimera tramite `GroupReceiverKey`, rifiuta replay e salti oltre `64` messaggi e decifra il testo. La `SenderKey` **non** ruota quando un Membro va semplicemente offline (per permettere la decifratura dei messaggi accodati al rientro), ma ruota **solo** al cambio effettivo di appartenenza (ingresso di un nuovo Membro, uscita volontaria o rimozione). Se un messaggio arriva prima del completamento della `SenderKey` tra due peer che non avevano ancora stabilito un canale pairwise, il client scarta silenziosamente il frame inatteso e avvia/ripara lo scambio `SenderKey` senza errori.
- **Limiti operativi sul relay**: massimo **16** Gruppi attivi per Identità, **32** Membri e **32** Inviti al Gruppo in attesa e **256** revoche per Gruppo; massimo **4.096** stanze attive e **4.096** tombstone di scioglimento (**64** per Creatore).

### Cronologia locale, PWA, Web Push e interfaccia desktop

La Conversazione è separata dalla Sessione. Il client conserva testo, bozze, riferimenti agli Album, consenso, ricevute di riconnessione, stati crittografici delle sessioni `offline_capable` e Gruppi (inclusa la cronologia locale cifrata, certificati e stati pairwise/Sender Key) in uno snapshot cifrato:

- Web: AES-256-GCM con chiave WebCrypto non esportabile;
- Android: AES-256-GCM con chiave Android Keystore/StrongBox;
- iOS: AES-256-GCM con chiave `ThisDeviceOnly` in Keychain.

Gli Album sono record cifrati separati in IndexedDB, identificati da UUID opachi; il Contatto e le foto stanno nel ciphertext. La cancellazione di un Contatto elimina i relativi Album. Non vengono misurati lo spazio disponibile né imposte quote complessive o cancellazioni automatiche: un errore di spazio viene segnalato e non crea un Album incompleto. Un crash può lasciare un asset temporaneo non referenziato; non è prevista manutenzione automatica dello spazio.

`Cancella dati` elimina Identità, chiavi, Contatti, Gruppi, Conversazioni, Album, stati crittografici, eventuale subscription Web Push (`push.unsubscribe`) e preferenze del dispositivo (incluse le chiavi `localStorage` per notifiche, suono e larghezza sidebar). Non esistono backup, recovery, sincronizzazione o multi-device.

Il client segue inizialmente il tema del sistema e conserva un'eventuale scelta `light`, `dark` o `retro`. Le notifiche sono disattivate di default e richiedono un consenso esplicito.

- **PWA installabile (Android e iOS)**: `frontend/public/manifest.webmanifest` (`display: "standalone"`), icone `192x192`, `512x512` (`any` e `maskable`), `apple-touch-icon` `180x180`, meta tag Apple (`apple-mobile-web-app-capable`) e Service Worker [`frontend/public/sw.js`](frontend/public/sw.js) serviti da [`frontend/nginx.conf`](frontend/nginx.conf) con `Cache-Control: no-cache`, `Service-Worker-Allowed: /`, MIME `application/manifest+json` e header CSP `worker-src 'self'; manifest-src 'self'`.
  - **Android**: installabile da browser o PWA standalone con supporto diretto alle notifiche Web Push.
  - **iOS / iPadOS (Safari 16.4+)**: le notifiche Web Push sono attive esclusivamente quando l'app viene aggiunta alla schermata Home (**Condividi → Aggiungi alla schermata Home**); se aperta nel browser Safari non installato, le Impostazioni mostrano una guida dedicata.
- **Notifiche Web Push cifrate (RFC 8291 + VAPID)**: quando `Notifiche` è abilitato su Web/PWA e `auth.ready` fornisce `vapid_public_key`, il frontend registra `/sw.js`, sottoscrive `PushManager` e sincronizza la subscription via `push.subscribe` (massimo **5** subscription per `tacitus_id` in SQLite). Ogni volta che un messaggio o invito viene accodato per un destinatario offline, un worker asincrono dedicato sul backend (fuori dal loop di `RelayActor`) cifra il payload generico zero-PII `{"v":1,"event":"new_message"}` con RFC 8291 (`aes128gcm`), firma il token VAPID ES256, applica rate-limit/coalescing (massimo 1 push ogni **5 secondi** per `tacitus_id`), impone controlli anti-SSRF rigorosi (solo `https://`, blocco IP privati/loopback/link-local/riservati e hostname single-label, risoluzione DNS con IP pinning, zero redirect HTTP, timeout `5s`) e rimuove automaticamente le subscription scadute su HTTP `404`/`410 Gone`. Quando una finestra dell'app è già visibile e focalizzata `/sw.js` sopprime il banner; altrimenti mostra una notifica push strettamente generica zero-PII *«Tacitus — Hai ricevuto un nuovo messaggio»* (zero mittente, zero gruppo, zero testo).
- **Notifiche desktop in-app e suono (desktop)**: le notifiche desktop/Tauri per messaggi 1-a-1 restano generiche (*«Tacitus — Hai ricevuto un nuovo messaggio»*), mentre le notifiche live in-app dei Gruppi mostrano localmente sul dispositivo aperto soltanto il nome del Gruppo (*«Tacitus · <nome> — Nuovo messaggio in <nome>»*, senza mittente né testo del messaggio). Nel popover Impostazioni, sotto `Notifiche`, l'opzione opt-in separata **Suono notifiche** (visibile su browser desktop e nascosta sulle piattaforme mobile Tauri Android/iOS dove i suoni appartengono al canale di notifica nativo, persistita in `localStorage` sotto `tacitus.v3.notifications.sound`) sintetizza un breve segnale acustico tramite **Web Audio API** (CSP-safe, senza risorse esterne) esclusivamente quando scatta una notifica desktop, più una breve anteprima all'attivazione.
- **Sidebar ridimensionabile su PC**: sui viewport desktop (`> 720px`) una maniglia accessibile (`role="separator"`) lungo il pannello Conversazioni permette di regolare `--sidebar-width` tra **`240px`** e **`min(520px, 45vw)`** (default **`340px`**) tramite trascinamento, frecce Sinistra/Destra (`16px`) oppure doppio clic / `Home` per il ripristino; il valore è salvato in `localStorage` (`tacitus.v3.sidebar.width`) e viene clampato dinamicamente al ridimensionamento della finestra. Su mobile (`<= 720px`) la maniglia è nascosta e la navigazione a vista singola resta invariata.

## Protocollo wire V3

I frame sono JSON V3; ciphertext e campi binari usano Base64URL. Dopo `auth.respond` (che nei client `2.0.0` include `"features": ["reconnect_receipt", "groups", "offline_delivery"]`), il client deve inviare `contact.blocks.sync`; soltanto allora riceve `auth.ready` (con eventuale `vapid_public_key` se il Web Push è configurato), l'eventuale snapshot dei Contatti (`contact.matched`), il drenaggio FIFO degli elementi offline seguito da `queue.drained` (per sessioni con `"offline_delivery"`), e diventa online.

Il relay accetta soltanto:

```text
auth.respond
contact.blocks.sync | contact.reconnect.sync
contact.add | contact.cancel | contact.remove | contact.block | contact.unblock
handshake.send
message.send
push.subscribe | push.unsubscribe
group.join | group.invite.send | group.invite.cancel | group.invite.respond
group.member.remove | group.delete | group.leave
group.pairwise.send | group.message.send
```

e produce:

```text
auth.challenge | auth.ready | queue.drained
contact.pending | contact.matched | contact.reconnect.synced | contact.state | contact.removed
contact.blocked | contact.unblocked
presence.changed
handshake.sent | handshake.received
message.sent | message.received
push.subscribed | push.unsubscribed
group.state | group.member.online | group.member.offline | group.member.left | group.member.removed | group.dissolved
group.invite.received | group.invite.sent | group.invite.cancelled | group.invite.accepted | group.invite.declined
group.pairwise.sent | group.pairwise.received
group.message.sent | group.message.received | group.left | group.deleted
error
```

I body di `handshake.send`, `message.send`, `group.pairwise.send` e `group.message.send` sono opachi per il backend.

`message.sent` (con campo opzionale `queued: true` quando accodato per destinatario offline), `handshake.sent`, `group.pairwise.sent` e `group.message.sent` (con `queued_count` opzionale) attestano soltanto che il relay ha inserito il payload nella mailbox della Sessione attiva del destinatario o nella coda cifrata offline SQLite dei destinatari offline idonei (al superamento del limite `200` messaggi / `64` frame di controllo il server risponde con errore `offline_queue_full`; nei Gruppi la coda piena di un singolo membro non blocca gli altri). Non attestano ricezione sul dispositivo, decifratura o lettura. `group.state.members[]` espone per ogni Membro verificato il flag `online: boolean` (default `true`). Una mailbox destinataria bloccata causa `contact_unavailable`; la saturazione della mailbox centrale causa `server_busy` senza disconnettere il mittente.

## Sviluppo

Servono Rust 1.96, Node 24, il target WASM e `wasm-pack` 0.15:

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.0 --locked
npm --prefix frontend ci
```

Avvio:

```bash
cargo run -p tacitus-backend
npm --prefix frontend run dev
```

Vite inoltra `/ws` a `localhost:3000`.

Verifica completa:

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --locked
npm --prefix frontend run lint
npm --prefix frontend test
npm --prefix frontend run typecheck
npm --prefix frontend run build
npm --prefix frontend run test:e2e
```

Le istruzioni specifiche sono in [`frontend/README.md`](frontend/README.md) e [`backend/README.md`](backend/README.md).

## Osservabilità e deploy

Le pipeline frontend e backend pubblicano immagini distinte su GHCR. Una modifica a `protocol/` le attiva entrambe perché entrambe dipendono dal protocollo condiviso.

### Persistenza SQLite e Web Push (VAPID) su K3s (`deploy/backend.yaml`)

Il manifest [`deploy/backend.yaml`](deploy/backend.yaml) esegue il backend a replica singola (`replicas: 1`, `strategy: type: Recreate`, `readOnlyRootFilesystem: true`, `fsGroup: 65532`) con:

- **PVC SQLite `tacitus-backend-data`**: `PersistentVolumeClaim` da **`1Gi`** (`storageClassName: local-path`, `accessModes: [ReadWriteOnce]`) montato in `/var/lib/tacitus` e configurato con `DATABASE_PATH=/var/lib/tacitus/tacitus.db` (se `DATABASE_PATH` non è impostato, ad esempio nei test o in sviluppo locale, il backend usa SQLite `:memory:`).
- **Secret opzionale `tacitus-vapid`**: fornisce `VAPID_PUBLIC_KEY` (65 byte SEC1 P-256 non compressa in Base64URL senza padding), `VAPID_PRIVATE_KEY` (scalare P-256 32 byte in Base64URL senza padding) e `VAPID_SUBJECT` (`mailto:...` o `https://...`). I riferimenti nel Deployment hanno `optional: true`: se il Secret manca, il pod parte regolarmente con la coda offline attiva e l'invio Web Push disabilitato (`auth.ready` omette `vapid_public_key`).

Per generare la coppia di chiavi VAPID P-256 e creare il Secret nel namespace `tacitus` (non committare mai la chiave privata in Git):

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
  --from-literal=VAPID_SUBJECT='mailto:admin@ethos-adamas.it'
```

- **Endpoint metriche interno (`GET /metrics`)**: `tacitus-backend` avvia un listener HTTP interno configurato da `METRICS_LISTEN_ADDR` (default `0.0.0.0:9090`; valore vuoto o whitespace per disabilitarlo) che espone esclusivamente `GET /metrics` in formato Prometheus text `0.0.4`. Il listener pubblico `:3000` risponde `404` su `/metrics` e il listener `:9090` risponde `404` su `/health` e `/ws`. La porta `9090` è esposta soltanto sul `Service` interno `tacitus-backend` (`deploy/backend.yaml`) e **non** è mai riferita da `deploy/ingress.yaml`.
- **Zero PII**: tutte le metriche sono contatori, gauge e istogrammi aggregati senza Tacitus ID, Group ID, nickname o IP:
  - `tacitus_online_identities`, `tacitus_active_sessions`, `tacitus_grace_period_sessions`, `tacitus_auth_total`, `tacitus_ws_connections_total`, `tacitus_session_duration_seconds`
  - `tacitus_active_relationships`, `tacitus_pending_intents`, `tacitus_pending_reconnect_intents`, `tacitus_reconnect_sync_total`
  - `tacitus_active_groups`, `tacitus_group_online_members`, `tacitus_group_pending_invites`, `tacitus_group_messages_total`
  - `tacitus_offline_queue_depth`, `tacitus_offline_queue_total` (`result="enqueued|delivered|expired|rejected_full"`), `tacitus_web_push_subscriptions`, `tacitus_web_push_total` (`result="sent|gone|failed|coalesced"`)
  - `tacitus_frames_routed_total`, `tacitus_payload_bytes`, `tacitus_relay_errors_total` (incluso `code="offline_queue_full"`), `tacitus_mailbox_dropped_total`, `tacitus_build_info`
- **Stack K3s Tailscale-only (`deploy/monitoring/`)**: overlay Kustomize separato nel namespace `tacitus-monitoring` con **VictoriaMetrics** (PVC `local-path` `5Gi`, retention `90d`), **node-exporter**, **kube-state-metrics** e **Grafana** (dashboard *«Tacitus — Piattaforma & Utenti»* — inclusa la riga *«Coda Offline & Notifiche Web Push»* — e *«Tacitus — Infrastruttura & Stress»*) esposto esclusivamente sulla tailnet privata tramite sidecar Tailscale (`TS_SERVE_CONFIG`), senza alcun `Ingress` pubblico su Internet. Istruzioni operative in [`deploy/monitoring/README.md`](deploy/monitoring/README.md).

# Messaggistica privata

Tacitus consente alle Identità approvate reciprocamente online di stabilire una Relazione, scambiare Messaggi cifrati 1-a-1 (dal vivo o tramite coda cifrata temporanea offline), ripristinare Contatti tramite Ricevuta di riconnessione e partecipare a Gruppi E2EE asincroni tramite instradamento opaco e notifiche Web Push generiche senza affidare chiavi o testi in chiaro al server.

## Language

**Identità**:
Il nickname immutabile, il Tacitus ID e la chiave pubblica legati in memoria dal relay durante la Sessione attiva (con metadati minimi pubblici `identities_meta` in SQLite per i peer `offline_delivery`).
_Avoid_: Account, profilo

**Tacitus ID**:
L'identificatore pubblico corto derivato dalle chiavi dell'Identità, usato dal backend esclusivamente come locator di instradamento e coda temporanea. Non è una credenziale di autorizzazione.
_Avoid_: Fingerprint, username, account ID

**Sessione**:
La connessione autenticata corrente di un’Identità; una nuova Sessione sostituisce la precedente.
_Avoid_: Identità, account

**Intento di contatto**:
La volontà unilaterale e temporanea di stabilire una Relazione con un Contatto.
_Avoid_: Richiesta di amicizia, invito

**Relazione**:
Il consenso reciproco tra due Identità stabilito online. Per i peer `offline_delivery` (`offline_capable = 1`), la Relazione è persistita in SQLite (`verified_relationships`) e sopravvive a disconnessioni oltre 30 secondi e riavvii del server; per i peer `1.4.0` (`offline_capable = 0`), la disconnessione conserva la Relazione per 30 secondi prima di tornare all'Intento unilaterale.
_Avoid_: Amicizia, connessione

**Blocco**:
La decisione unilaterale persistita sia sul dispositivo sia in `SqliteStore` (`blocks`) di impedire Intenti, Relazioni, accodamenti offline, notifiche push, inviti ai Gruppi e Messaggi cifrati con un’altra Identità.
_Avoid_: Ban, blacklist

**Messaggio cifrato**:
Il ciphertext end-to-end opaco che il backend instrada dal vivo o custodisce temporaneamente nella `offline_queue` senza poterlo decifrare.
_Avoid_: Messaggio in chiaro, contenuto

**Ricevuta di riconnessione**:
La firma ECDSA P-256 presentata da una Sessione in fase di sincronizzazione per attestare il consenso pregresso di un’altra Identità; il relay la verifica contro il documento pubblico dell’Identità firmataria in un budget dedicato (fino a 64 voci) separato dal limite di 5 Intenti di contatto manuali.
_Avoid_: Token di sessione, credenziale permanente

**Richiesta di contatto (`contact.request` / `contact_requests`)**:
La richiesta unilaterale e asincrona di stabilire una Relazione con un'altra Identità (funziona anche con destinatario offline, persistita in SQLite `contact_requests` con TTL di 7 giorni). Protetta da Proof-of-Work SHA-256 (`16` bit, legato a `(from_id, to_id)`), rate limit scorrevole per mittente (`10` richieste / `10` minuti, codice errore `rate_limited`), limite di `5` richieste uscenti pendenti (condiviso con gli Intenti legacy) e limite di `10` richieste entranti pendenti per destinatario (`contact_unavailable`). Chi riceve la richiesta può rispondere `accept`, `decline` o `block`; due richieste reciproche si associano automaticamente.
_Avoid_: Richiesta di amicizia pubblica, ricerca utenti per nickname

**Archivio SQLite (`SqliteStore`)**:
Lo store locale configurato da `DATABASE_PATH` (`:memory:` se omesso, `/var/lib/tacitus/tacitus.db` su PVC K3s in produzione) che conserva esclusivamente metadati pubblici minimi (`identities_meta`), `blocks`, `verified_relationships`, `contact_requests` (TTL 7 giorni), stato verificato dei Gruppi, `push_subscriptions` e la `offline_queue` cifrata con TTL di 7 giorni. Non contiene mai chiavi private o messaggi in chiaro.
_Avoid_: Database messaggi, archivio cronologie utente

**Coda offline (`offline_queue` / `queue.drained`)**:
La coda cifrata temporanea per destinatario offline abilitato a `offline_delivery`: TTL `7 giorni` (`604.800` s), massimo `200` messaggi (`kind = 'message'`, errore `offline_queue_full`) più riserva separata fino a `64` frame di controllo (`kind = 'control'`), drenata in ordine FIFO all'autenticazione con cancellazione immediata write-before-delete prima del frame marcatore `queue.drained`.
_Avoid_: Backup server-side, casella di posta permanente

**Worker Web Push**:
Il task asincrono separato dal `RelayActor` che cifra payload generici zero-PII (`{"v":1,"event":"new_message"}`) con RFC 8291 (`aes128gcm`), firma JWT VAPID ES256, applica coalescing (`5s` per `tacitus_id`), impone controlli anti-SSRF (solo `https://`, blocco IP non globali, DNS IP pinning, `redirect::Policy::none()`, timeout `5s`) e rimuove automaticamente le subscription scadute su HTTP `404`/`410`.
_Avoid_: Servizio push in chiaro, notificatore nel loop del relay

**Gruppo**:
La stanza persistita nei metadati verificati (`group_rooms`, `group_members`, `group_invites`, `group_revocations`, `group_dissolutions`) per i peer `offline_delivery` (o volatile in RAM per `1.4.0`), in cui il backend verifica le firme del Creatore e instrada o accoda frame pairwise e Messaggi cifrati del Gruppo senza chiavi di decifratura né salvataggio di cronologie.
_Avoid_: Canale pubblico, chat salvata in chiaro

**Group ID**:
L’identificatore a 128 bit in Crockford Base32 (`5-5-5-5-6`) che individua un Gruppo oppure il relativo tombstone firmato di scioglimento per una coppia `(Group ID, Creatore)`.
_Avoid_: Tacitus ID, account ID, nome stanza

**Creatore**:
L’Identità la cui chiave pubblica firma i certificati di appartenenza, le revoche dei Membri del Gruppo e il certificato di scioglimento del Gruppo; il relay verifica crittograficamente le sue firme e autorizza solo il Creatore a inviare o annullare Inviti al Gruppo, rimuovere Membri ed eliminare il Gruppo.
_Avoid_: Admin, moderatore, proprietario dell'account

**Invito al Gruppo**:
La richiesta emessa dal Creatore e corredata dal certificato firmato per un Membro del Gruppo; per `offline_delivery` è persistita fino a 7 giorni (e accodata se il destinatario è offline) finché viene accettata, rifiutata, annullata o impedita da un Blocco.
_Avoid_: Intento di contatto, richiesta di amicizia

**Membro del Gruppo**:
L’Identità ammessa in un Gruppo grazie a un certificato firmato dal Creatore la cui epoca supera eventuali revoche registrate per quel Gruppo; partecipa all’instradamento pairwise e al fan-out dei Messaggi cifrati (dal vivo quando online o tramite `offline_queue` quando offline). `group.state` elenca tutti i Membri verificati con `online: bool`.
_Avoid_: Account di gruppo

**Sender Key**:
Il materiale crittografico simmetrico esclusivo dei client che i Membri del Gruppo si distribuiscono tramite frame pairwise opachi (`group.pairwise.send` con tipo `sender_key`, anche attraverso la coda offline) per cifrare una sola volta ogni Messaggio cifrato prima del fan-out sul relay; il backend non ha visibilità sulle chiavi né sui testi.
_Avoid_: Chiave lato server, chiave decifrata dal relay

## Note architetturali

- **`SqliteStore` (`ArchivioRelay`)**: implementato con `rusqlite` (`bundled`, WAL + `busy_timeout = 5000` su `DATABASE_PATH`, `:memory:` se non configurato). Idrata `identities_meta`, `blocks`, `verified_relationships`, stato verificato dei Gruppi e `offline_queue` all'avvio di `Relay::con_archivio`; un task periodico ogni 15 minuti (`purge_expired_detailed`) elimina righe scadute dopo 7 giorni (`604.800` s) e stanze di invito vuote.
- **Drenaggio write-before-delete**: alla connessione WebSocket (`registra_con_drenaggio`), `connessione.rs` invia in ordine `auth.ready` (con `vapid_public_key` opzionale), gli snapshot `contact.matched`, le voci FIFO di `offline_queue`, gli inviti di gruppo deduplicati e infine `queue.drained` (con `CAPACITA_MAILBOX_SESSIONE = 512`). Ogni voce accodata viene rimossa da SQLite solo dopo l'effettiva scrittura su socket (`conferma_consegne_coda`).
- **Web Push Worker e anti-SSRF**: `main.rs` avvia il worker asincrono solo quando `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` sono configurati (`Configurazione.vapid`). `RelayActor` notifica il worker tramite canale bounded `mpsc::try_send` (`512`) senza mai bloccare il loop di instradamento; il worker applica coalescing di `5s` per `tacitus_id`, cifra il payload generico con RFC 8291 (`aes128gcm`), firma JWT VAPID ES256, valida endpoint HTTPS e indirizzi IP globalmente instradabili sia al subscribe sia dopo risoluzione DNS con IP pinning (`redirect::Policy::none()`, timeout `5s`), e rimuove subscription su HTTP `404`/`410`.
- **Metriche aggregate zero-PII**: `:9090/metrics` esporta anche `tacitus_offline_queue_depth`, `tacitus_offline_queue_total`, `tacitus_web_push_subscriptions` e `tacitus_web_push_total` (oltre a `tacitus_relay_errors_total{code="offline_queue_full"}`).

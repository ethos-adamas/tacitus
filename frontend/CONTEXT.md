# Messaggistica privata

Tacitus è una Progressive Web App (PWA) installabile su smartphone e desktop che consente a persone approvate reciprocamente online di avviare una Relazione e poi scambiare Messaggi cifrati asincroni 1-a-1, Album foto online-only e Messaggi di Gruppo E2EE con Sender Key senza affidare chiavi o testi in chiaro al server.

## Language

**Identità locale**:
L'identità crittografica condivisa tra i dispositivi collegati, individuata pubblicamente dal **Tacitus ID** immutabile derivato da `IdentityDocument(identity_nickname, public_key)` e presentata tramite un **nickname visualizzato mutabile** (`3–24` caratteri `[a-z0-9_]`, aggiornabile via `identity.nickname.update` firmato ECDSA P-256 con `updated_at` monotono). `identity_nickname` resta immutabile per la verifica di autenticazione, `PeerSession`, Ricevuta di riconnessione e certificati di Gruppo.
_Avoid_: Account, profilo, utente locale, nickname immutabile

**Dispositivo collegato e sync P2P simmetrico**:
Ogni dispositivo associato alla medesima Identità locale riceve via `key_bundle` la chiave identità condivisa in modello paritario peer-to-peer (`1..=5` dispositivi uguali, senza nodi Primario/Secondario) e converge su Contatti, Conversazioni, Gruppi, Messaggi salvati e nickname visualizzato (`identita.nickname`) attraverso log HLC cifrati end-to-end (`device.sync.send`).
_Avoid_: Dispositivo primario, dispositivo secondario, master/slave

**Provider di Identità**:
La capacità della piattaforma di creare la chiave privata non esportabile dell'Identità locale e firmare senza esporla al protocollo condiviso.
_Avoid_: Keystore, wallet

**Tacitus ID**:
L'identificatore pubblico corto derivato dall'Identità locale, usato per stabilire un contatto iniziale mentre entrambe le Identità sono online. Non è una credenziale di autorizzazione.
_Avoid_: Fingerprint, username, account ID

**Contatto**:
Una persona la cui Identità locale è stata accettata attraverso Intenti di contatto reciproci e vincolata al relativo Tacitus ID.
_Avoid_: Amico, account, destinatario

**Intento di contatto**:
La volontà unilaterale e temporanea di stabilire una relazione con un Contatto.
_Avoid_: Richiesta di amicizia, invito

**Relazione**:
Il consenso reciproco corrente tra due Identità, valido per una specifica coppia di Tacitus ID. Per coppie che negoziano la capability `offline_delivery`, la Relazione resta attiva anche attraverso disconnessioni oltre 30 secondi e riavvii del server.
_Avoid_: Amicizia, connessione

**Presenza del Contatto**:
Lo stato volatile online o offline osservato dal frontend per un Contatto, distinto sia dalla Relazione sia dalla Sessione sicura (un Contatto offline con Sessione sicura `offline_delivery` pronta può comunque ricevere Messaggi cifrati testuali via coda offline, mentre gli Album foto restano online-only).
_Avoid_: Stato della Relazione, connessione del Contatto

**Sessione sicura**:
Lo stato crittografico Double Ratchet stabilito da due Identità per proteggere i Messaggi cifrati di una Relazione; può cambiare senza creare una nuova Conversazione. Per le Relazioni `offline_delivery`, lo stato esportato di `PeerSession` (inclusa la finestra `skipped_keys` fino a 64 chiavi) è salvato cifrato nello snapshot locale AES-256-GCM fuori da Redux e ripristinato prima della connessione WebSocket, mentre per i peer `1.4.0` resta solo in memoria.
_Avoid_: Relazione, Conversazione

**Conversazione**:
La cronologia locale cifrata associata a un Contatto, mantenuta tra connessioni e cancellata definitivamente insieme al Contatto o all'Identità locale.
_Avoid_: Relazione, stanza, canale

**Messaggio cifrato**:
La rappresentazione end-to-end cifrata di un testo scambiato nella Sessione sicura (dal vivo oppure attraverso la coda offline).
_Avoid_: Payload, messaggio in chiaro

**Contenuto del messaggio**:
Il testo e i dati di Relazione autenticati dalla cifratura end-to-end.
_Avoid_: Payload

**Album**:
Un insieme di una o più foto raggruppate in un unico invio online-only a un Contatto attualmente connesso.
_Avoid_: Cartella, galleria

**Anteprima Album**:
L'insieme delle foto scelte per un Album destinato a uno specifico Contatto e ancora in attesa della conferma di invio, al quale possono essere aggiunte altre foto. Rimane associato al Contatto anche quando si apre un'altra Conversazione.
_Avoid_: Album inviato, coda di invio

**Evento locale**:
Una voce della Conversazione generata dal client, non inviata, che registra un cambiamento rilevante della Relazione.
_Avoid_: Messaggio di sistema

**Ricevuta di riconnessione**:
La firma ECDSA P-256 emessa da un Contatto in una Sessione sicura che autorizza il dispositivo beneficiario a inviare al relay un intento automatico di riconnessione all'accesso senza richiedere `Riattiva` (usata per peer pre-P2 o recovery senza sessione persistita). Viene conservata nello snapshot locale cifrato associato al Contatto ed eliminata alla rimozione o al Blocco.
_Avoid_: Token di sessione, credenziale permanente, cookie

**Coda offline (`offline_delivery`)**:
La consegna asincrona end-to-end cifrata per Relazioni e Gruppi già stabiliti con consenso reciproco: permette di inviare Messaggi cifrati testuali e frame di controllo anche quando il destinatario è offline (TTL 7 giorni, massimo 200 messaggi in attesa per destinatario, consegna FIFO al rientro prima del marcatore `queue.drained`).
_Avoid_: Chat salvata sul server, sincronizzazione cloud

**Drenaggio coda (`queue.drained`)**:
Il segnale wire V4 emesso dal relay al termine della consegna FIFO dei messaggi accodati all'accesso; i listener trattengono i nuovi frame `handshake.received` fino a `queue.drained` così i messaggi accodati vengono decifrati sul Double Ratchet persistito prima di eventuali nuovi handshake.
_Avoid_: Sync cronologia

**Notifica Web Push**:
Il segnale cifrato e generico (*«Tacitus — Hai ricevuto un nuovo messaggio»*, privo di mittente e anteprima) gestito dal Service Worker `/sw.js` e sincronizzato via `push.subscribe` / `push.unsubscribe` su browser Android e su PWA iOS installata alla schermata Home.
_Avoid_: Messaggio push in chiaro

**Gruppo**:
Una chat testuale multi-partecipante end-to-end cifrata tra Membri del Gruppo tramite Sender Key con supporto alla consegna asincrona offline, identificata da un Group ID e governata dal Creatore tramite certificati firmati; la cronologia locale resta cifrata sul dispositivo e passa in sola lettura se il Membro del Gruppo viene rimosso o il Gruppo viene eliminato.
_Avoid_: Stanza pubblica, canale persistente, chat salvata sul server

**Group ID**:
L'identificatore casuale a 128 bit di un Gruppo formattato come 26 caratteri Crockford Base32 (`5-5-5-5-6`), distinto dal Tacitus ID di un'Identità locale.
_Avoid_: Tacitus ID, nome stanza, URL stanza

**Creatore**:
L'Identità locale che crea un Gruppo ed emette con la propria chiave privata i certificati di appartenenza, le revoche e il certificato di scioglimento; è l'unico ruolo che può invitare Contatti dalla rubrica, annullare Inviti al Gruppo in attesa, rimuovere Membri del Gruppo ed eliminare il Gruppo.
_Avoid_: Admin, moderatore, proprietario dell'account

**Invito al Gruppo**:
La proposta esplicita emessa dal Creatore verso un Contatto in rubrica, corredata dal certificato firmato per quello specifico Gruppo ed epoca; resta in attesa (accodata fino a 7 giorni se l'invitato è offline) finché il Contatto invitato non accetta o rifiuta oppure finché il Creatore non annulla.
_Avoid_: Intento di contatto, richiesta di amicizia, link pubblico

**Membro del Gruppo**:
Un'Identità locale autorizzata da un certificato firmato dal Creatore a partecipare a un Gruppo; i Membri del Gruppo non Creatore scambiano Messaggi cifrati (dal vivo o via coda offline), osservano la presenza online/offline degli altri Membri e possono uscire volontariamente dal Gruppo, senza poter invitare o rimuovere altri partecipanti.
_Avoid_: Follower, iscritto, partecipante anonimo

**Sender Key**:
La chiave simmetrica a catena HMAC-SHA-256 con coppia di firma effimera ECDSA P-256 che ciascun Membro del Gruppo genera, salva cifrata nello snapshot locale insieme ai canali pairwise `PeerSession` e alle `GroupReceiverKey`, distribuisce tramite Sessioni sicure pairwise dedicate (anche via coda offline) agli altri Membri del Gruppo verificati e ruota soltanto al cambio effettivo di appartenenza (nuovo ingresso, uscita o rimozione), mai per una semplice disconnessione temporanea.
_Avoid_: Chiave condivisa sul server, chiave di gruppo statica

**Chat fissate e ordinamento cronologico**:
L'elenco unificato di Conversazioni 1-a-1 e Gruppi (`elencoChat.ts`, `chatFissateSlice.ts`, `selectElencoChatOrdinato`) pone sempre in cima le chat fissate dall'utente nel loro ordine esplicito (riordinabili con drag-and-drop animato, menu contestuale o scorciatoie da tastiera e sincronizzate tra dispositivi collegati tramite `chat.fissate` / `sync.snapshot_pinned`), seguite dalle chat non fissate ordinate per timestamp dell'ultimo messaggio più recente.
_Avoid_: Cartelle chat, preferiti sul server

## Note architetturali

- **Persistenza IndexedDB v4 partizionata e stato crittografico fuori da Redux**: `sessioniSicureAttive` (`PeerSession`) e `sessioniGruppoAttive` (`GroupSenderKey`, `GroupReceiverKey`, sessioni pairwise) vivono in memoria WASM dietro il solo adapter `protocolAdapter.ts` (`frontend/src/infrastructure/protocol/protocolAdapter.ts`, con helper RAII `.free()`) e vengono serializzati (`exportStateJson` / `importStateJson`) nella partizione cifrata `meta` dell'object store `partitions` del database `tacitus-v3` v4 (`idbConnection.ts`, `statePartitions.ts`, `snapshotCodec.ts`, `localPersistence.ts`). Le cronologie sono partizionate in `conv:<tacitusId>`, `group:<groupId>` e `saved` con dirty tracking referenziale (`diffDirtyPartitions`), coalescing su `enqueueStateSave`, migrazione trasparente v3→v4 e `rewrapEncryptedState` atomico per App Lock su `partitions`, `snapshot` e `assets` (`encryptedAssetStore.ts` con indice cifrato `asset-scope-index`); Redux conserva solo gli indicatori serializzabili di stato (`'assente' | 'negoziazione' | 'pronta'`, `prontiPerGruppo`).
- **Composition root `ApplicationPorts` e PoW su Web Worker**: `applicationPorts.ts` (`frontend/src/application/runtime/applicationPorts.ts`) e le factory `createAppStore` / `createTestStore` in `store.ts` iniettano identità, relay, sessioni sicure/di gruppo, persistenza, visibilità viewport e clock nei listener applicativi (`sessioniSicureListeners`, `messaggiListeners`, `gruppiListeners`, `dispositiviSyncListeners`, `persistenzaListeners`), eliminando la dipendenza da singleton globali nei test multi-store. Il calcolo Proof-of-Work SHA-256 per `contact.request` è scaricato in `powWorker.ts` tramite `powSolver.ts` (con fallback sincrono trasparente).
- **Nickname mutabile e broadcast in tempo reale**: `useGestioneIdentitaLocale.cambiaNickname` firma `nicknameUpdatePayload(tacitusId, nickname, updatedAt)` (`signNicknameUpdate`), attende `identity.nickname.updated`, aggiorna il solo campo `nickname` in IndexedDB (`updateStoredIdentityNickname`, senza toccare `identityNickname` o chiavi), aggiorna Redux/Gruppi tramite `applyLocalNicknameUpdate.ts` e propaga il delta `identita.nickname` ai dispositivi gemelli via HLC CRDT; `useRelayConnection` applica `identity.nickname.updated`, `contact.nickname.updated` e `group.member.nickname.updated` in tempo reale preservando i campi immutabili di verifica (`ricevutaRiconnessione.nickname`, `creatoreIdentityNickname`), mentre `GroupConversation` e `useRicercaMessaggi` risolvono dinamicamente i nomi dai membri e dai contatti correnti.
- **Drenaggio coda, recupero asimmetrico e contratto wire V4**: al boot autenticato `useIdentitaLocale` ripristina le sessioni idonee prima di aprire il WebSocket. `sessioniSicureListeners` bufferizza i `handshake.received` fino a `queue.drained` affinché i messaggi accodati vengano decifrati sul Double Ratchet persistito, poi avvia eventuali handshake mancanti (tie-breaker `ownId < peerId`). `messaggiListeners` e `gruppiListeners` (modulare in `listeners/gruppi/`) effettuano rollback ottimistico (`messaggioNonInviato` / `messaggioGruppoNonInviato`) su errori come `offline_queue_full`, mantenendo gli Album foto rigorosamente online-only. L'adapter wire (`relayFrame.ts`, `relayConnection.ts`) è verificato contro la fixture condivisa `protocol/contracts/wire_v4_golden.json`, inclusi i frame di segnalazione chiamate WebRTC (`call.*` / `group.call.*`, fino a 8 partecipanti) e i campi `media_token` / `ice_servers` in `auth.ready` per l'upload/download cifrato E2EE dei messaggi vocali (`voice_blobs`, max 2 MiB, TTL 7 giorni).
- **PWA pura, CSS semantico modulare e Web Push**: Tacitus opera esclusivamente come PWA pura senza shell Tauri (`frontend/public/manifest.webmanifest`, `/sw.js`, `webPush.ts` per registrazione, verifica VAPID, `push.subscribe` / `push.unsubscribe` e suggerimento standalone su iOS). Il design system usa CSS semantico modulare (`index.css` → `styles/tokens.css`, `base.css`, `shell.css`, `conversation.css`, `overlays.css`, `glass.css`) con caricamento lazy di `styles/themes/evangelion.css` e dei font `retro`/`evangelion` (`theme.ts`, `themeFonts.ts`), primitive headless `radix-ui` confinate in `ui/kit/vendor/`, `PhotoDropzone.tsx` su drag-and-drop HTML5 nativo, shell conversazionale condivisa `ConversationShell.tsx` e invarianti zero-layout-shift verificati da `themeLayoutStability.test.ts`.

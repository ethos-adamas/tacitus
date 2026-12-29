# Messaggistica privata

Tacitus è una Progressive Web App (PWA) installabile su smartphone e desktop che consente a persone approvate reciprocamente online di avviare una Relazione e poi scambiare Messaggi cifrati asincroni 1-a-1, Messaggi vocali cifrati, Album foto e file asincroni, Messaggi di Gruppo E2EE con Sender Key e chiamate audio/video/condivisione schermo E2EE (SFrame v5) con sicurezza ibrida post-quantistica Suite `0x05`, senza affidare chiavi o testi in chiaro al server.

## Language

**Identità locale**:
L'identità crittografica ibrida post-quantistica Suite `0x05` (`ECDSA P-256 + ML-DSA-65`, chiave pubblica composita di `2.018 B`, firma composita di `3.374 B` con verifica logica AND) condivisa tra i dispositivi collegati, individuata pubblicamente dal **Tacitus ID** immutabile derivato da `IdentityDocument(identity_nickname, public_key)` e presentata tramite un **nickname visualizzato mutabile** (`3–24` caratteri `[a-z0-9_]`, aggiornabile via `identity.nickname.update` firmato Suite `0x05` con `updated_at` monotono). `identity_nickname` resta immutabile per la verifica di autenticazione, `PeerSession`, Ricevuta di riconnessione e certificati di Gruppo.
_Avoid_: Account, profilo, utente locale, nickname immutabile

**Dispositivo collegato e sync P2P simmetrico**:
Ogni dispositivo associato alla medesima Identità locale si associa tramite pairing QR v3 commitment-gated (`tacitus-pair://v3/` con commitment `SHA-256` + `device.pairing.publish` / `device.pairing.fetch`), riceve via `key_bundle` cifrato il materiale dell'Identità locale Suite `0x05` in modello paritario peer-to-peer (`1..=5` dispositivi uguali, senza nodi Primario/Secondario) e converge su Contatti, Conversazioni, Gruppi, Messaggi salvati e nickname visualizzato (`identita.nickname`) attraverso log HLC cifrati end-to-end (`device.sync.send`), usando WASM Hybrid KEM (`X25519 + ML-KEM-768`) per il sync live/sibling e chiavi derivate via `HKDF-SHA-384` per il sync offline.
_Avoid_: Dispositivo primario, dispositivo secondario, master/slave

**Provider di Identità**:
La capacità della piattaforma di creare la chiave privata WebCrypto `ECDSA P-256` non esportabile e il seme `32 B` `ML-DSA-65` sigillato con `storageKey` `AES-256-GCM` (`tacitus/sealed-identity-key/v5`) dell'Identità locale, producendo firme composite Suite `0x05` (`3.374 B`, `ECDSA P-256 + ML-DSA-65`) senza esporre il materiale segreto al protocollo condiviso né a Redux.
_Avoid_: Keystore, wallet

**Foto del profilo**

Miniatura WebP facoltativa dell'Identità locale, condivisa dopo conferma con i Dispositivi collegati e i Contatti compatibili tramite canali cifrati. Ogni dispositivo conserva localmente anche la foto dei propri Contatti. Le rimozioni restano registrate per impedire che una vecchia copia ripristini la foto. Vedi [ADR-0005](docs/adr/0005-profile-photos.md).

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
Lo stato volatile online o offline osservato dal frontend per un Contatto, distinto sia dalla Relazione sia dalla Sessione sicura (un Contatto offline con Sessione sicura `offline_delivery` pronta può comunque ricevere Messaggi cifrati con testo, foto e file tramite coda offline).
_Avoid_: Stato della Relazione, connessione del Contatto

**Sessione sicura**:
Lo stato crittografico post-quantistico **SIGMA-PQ** + **Hybrid DH/KEM Double Ratchet** (`X25519 + ML-KEM-768`, `HKDF-SHA-384`, `HMAC-SHA-384`, `AES-256-GCM-SIV`) stabilito da due Identità per proteggere i Messaggi cifrati di una Relazione; può cambiare senza creare una nuova Conversazione. Per le Relazioni `offline_delivery`, lo stato esportato di `PeerSession` (inclusa la finestra `skipped_keys` fino a 64 chiavi) è salvato cifrato nello snapshot locale `AES-256-GCM` fuori da Redux e ripristinato prima della connessione WebSocket.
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
Da una a dieci foto WebP inviate insieme a un Contatto o a un Gruppo con una didascalia facoltativa. Il destinatario può scaricarle al rientro.
_Avoid_: Cartella, galleria

**Anteprima Album**:
L'insieme delle foto scelte per un Album destinato a uno specifico Contatto o Gruppo e ancora in attesa della conferma di invio, al quale possono essere aggiunte altre foto. Rimane associato al destinatario anche quando si apre un'altra Conversazione.
_Avoid_: Album inviato, coda di invio

**Evento locale**:
Una voce della Conversazione generata dal client, non inviata, che registra un cambiamento rilevante della Relazione.
_Avoid_: Messaggio di sistema

**Ricevuta di riconnessione**:
La firma composita Suite `0x05` (`ECDSA P-256 + ML-DSA-65`, `3.374 B`) emessa da un Contatto in una Sessione sicura che autorizza il dispositivo beneficiario a inviare al relay un intento automatico di riconnessione all'accesso senza richiedere `Riattiva` (usata per recovery senza sessione persistita). Viene conservata nello snapshot locale cifrato associato al Contatto ed eliminata alla rimozione o al Blocco.
_Avoid_: Token di sessione, credenziale permanente, cookie

**Coda offline (`offline_delivery`)**:
La consegna asincrona end-to-end cifrata per Relazioni e Gruppi già stabiliti con consenso reciproco: permette di inviare Messaggi cifrati con testo o riferimenti agli allegati e frame di controllo anche quando il destinatario è offline (TTL 7 giorni, massimo 200 messaggi in attesa per destinatario, consegna FIFO al rientro prima del marcatore `queue.drained`).
_Avoid_: Chat salvata sul server, sincronizzazione cloud

**Drenaggio coda (`queue.drained`)**:
Il segnale wire V5 emesso dal relay al termine della consegna FIFO dei messaggi accodati all'accesso; i listener trattengono i nuovi frame `handshake.received` fino a `queue.drained` così i messaggi accodati vengono decifrati sul Double Ratchet ibrido persistito prima di eventuali nuovi handshake.
_Avoid_: Sync cronologia

**Notifica Web Push**:
Il segnale cifrato e generico (*«Tacitus — Hai ricevuto un nuovo messaggio»*, privo di mittente e anteprima) gestito dal Service Worker `/sw.js` e sincronizzato via `push.subscribe` / `push.unsubscribe` su browser Android e su PWA iOS installata alla schermata Home.
_Avoid_: Messaggio push in chiaro

**Gruppo**:
Una chat testuale multi-partecipante end-to-end cifrata tra Membri del Gruppo tramite Sender Key con supporto alla consegna asincrona offline, identificata da un Group ID e governata dal Proprietario tramite certificati firmati; la cronologia locale resta cifrata sul dispositivo e passa in sola lettura se il Membro del Gruppo viene rimosso o il Gruppo viene eliminato.
_Avoid_: Stanza pubblica, canale persistente, chat salvata sul server

**Group ID**:
L'identificatore casuale a 128 bit di un Gruppo formattato come 26 caratteri Crockford Base32 (`5-5-5-5-6`), distinto dal Tacitus ID di un'Identità locale.
_Avoid_: Tacitus ID, nome stanza, URL stanza

**Creatore**:
L’Identità che ha creato il Gruppo ed è il suo primo Proprietario. La sua Identità resta il punto di partenza per verificare i cambi di ruolo firmati.

**Proprietario del Gruppo**:
L’unico Membro del Gruppo che può nominare o retrocedere Amministratori, trasferire la proprietà ed eliminare il Gruppo. Può anche invitare e rimuovere Membri. Per uscire deve prima trasferire la proprietà a un altro Membro, diventando a sua volta un Membro senza privilegi.

**Amministratore del Gruppo**:
Un Membro autorizzato dal Proprietario a invitare Contatti, annullare Inviti e rimuovere Membri senza privilegi. Più Amministratori possono operare nello stesso Gruppo. Il ruolo termina con la retrocessione o l’uscita dal Gruppo. Quando il mittente perde il diritto di invitare, anche per trasferimento della proprietà, gli Inviti ancora in attesa vengono annullati. Le ammissioni già accettate restano valide.

**Invito al Gruppo**:
La proposta esplicita emessa dal Proprietario o da un Amministratore verso un Contatto in rubrica, corredata dal certificato firmato per quello specifico Gruppo ed epoca; resta in attesa (accodata fino a 7 giorni se l'invitato è offline) finché il Contatto invitato non accetta o rifiuta oppure finché l’Invito non viene annullato.
_Avoid_: Intento di contatto, richiesta di amicizia, link pubblico

**Membro del Gruppo**:
L’Identità ammessa con un certificato firmato all’ingresso. Il cambio di Proprietario o Amministratore conserva il certificato, la cronologia cifrata e la partecipazione.
_Avoid_: Follower, iscritto, partecipante anonimo

**Sender Key**:
La chiave simmetrica a catena `HMAC-SHA-384` con cifratura `AES-256-GCM-SIV` e coppia di firma effimera ibrida `ECDSA P-256 + ML-DSA-65` che ciascun Membro del Gruppo genera, salva cifrata nello snapshot locale insieme ai canali pairwise `PeerSession` e alle `GroupReceiverKey`, distribuisce tramite Sessioni sicure pairwise dedicate (anche via coda offline) agli altri Membri del Gruppo verificati e ruota soltanto al cambio effettivo di appartenenza (nuovo ingresso, uscita o rimozione), mai per una semplice disconnessione temporanea.
_Avoid_: Chiave condivisa sul server, chiave di gruppo statica

**Chat fissate e ordinamento cronologico**:
L'elenco unificato di Conversazioni 1-a-1 e Gruppi (`elencoChat.ts`, `chatFissateSlice.ts`, `selectElencoChatOrdinato`) pone sempre in cima le chat fissate dall'utente nel loro ordine esplicito (riordinabili con drag-and-drop animato, menu contestuale o scorciatoie da tastiera e sincronizzate tra dispositivi collegati tramite `chat.fissate` / `sync.snapshot_pinned`), seguite dalle chat non fissate ordinate per timestamp dell'ultimo messaggio più recente.
_Avoid_: Cartelle chat, preferiti sul server

## Note architetturali

- [Gli allegati asincroni](../docs/adr/0005-asynchronous-attachments.md) usano il contenuto cifrato `chat.attachment` e blocchi HTTP cifrati da massimo 1 MiB. L’app conserva i punti di ripresa e i blocchi locali in IndexedDB v4 sotto la stessa protezione della cronologia. Dopo lo sblocco e il drenaggio della coda riparte dal primo blocco mancante. In chat privata chiede il consenso solo per foto e video, anche se inviati come documenti. Sticker, GIF e altri file arrivano automaticamente se la ricezione è abilitata. Nei Gruppi verifica appartenenza, revoche e preferenze. I file possono pesare fino a 32 MiB in privato o 10 MiB nei Gruppi.

- **Distribuzione delle chiavi di gruppo**. Dopo la creazione o la rotazione di una Sender Key il client attende fino a cinque secondi per inviarla ai dispositivi online dei Membri abilitati. Per inviare serve comunque una distribuzione riuscita verso almeno un Membro remoto verificato. Un dispositivo che completa lo scambio dopo la scadenza può leggere solo i messaggi successivi alla distribuzione.
- **Persistenza IndexedDB v4 partizionata, App Lock 600k e stato crittografico fuori da Redux**: `sessioniSicureAttive` (`PeerSession` SIGMA-PQ + Hybrid DH/KEM Double Ratchet) e `sessioniGruppoAttive` (`GroupSenderKey`, `GroupReceiverKey`, sessioni pairwise) vivono in memoria WASM dietro il solo adapter `protocolAdapter.ts` (`frontend/src/infrastructure/protocol/protocolAdapter.ts`, con helper RAII `.free()`) e vengono serializzati (`exportStateJson` / `importStateJson`) nella partizione cifrata `meta` dell'object store `partitions` del database `tacitus-v3` v4 (`idbConnection.ts`, `statePartitions.ts`, `snapshotCodec.ts`, `localPersistence.ts`). Il Provider di Identità (`identityProvider.ts`) conserva la chiave `ECDSA P-256` WebCrypto non esportabile accanto al seme `32 B` `ML-DSA-65` sigillato con `storageKey` `AES-256-GCM`. Le cronologie sono partizionate in `conv:<tacitusId>`, `group:<groupId>` e `saved` con dirty tracking referenziale (`diffDirtyPartitions`), coalescing su `enqueueStateSave`, migrazione trasparente v3→v4 e `rewrapEncryptedState` atomico per App Lock (`appLock.ts`, `PBKDF2-HMAC-SHA-256` a `600.000` iterazioni con retrocompatibilità legacy `210.000` iterazioni) su `partitions`, `snapshot` e `assets` (`encryptedAssetStore.ts` con indice cifrato `asset-scope-index`); Redux conserva solo gli indicatori serializzabili di stato (`'assente' | 'negoziazione' | 'pronta'`, `prontiPerGruppo`).
- **Composition root `ApplicationPorts`, grafo aciclico (`rootReducer.ts`) e PoW su Web Worker**: `rootReducer.ts` (`frontend/src/application/store/rootReducer.ts`) disaccoppia gli slice dallo store assicurando 0 cicli di import in tutto `frontend/src/`. `applicationPorts.ts` (`frontend/src/application/runtime/applicationPorts.ts`) e le factory `createAppStore` / `createTestStore` in `store.ts` iniettano identità, relay, sessioni sicure/di gruppo, persistenza, visibilità viewport e clock nei listener applicativi (`sessioniSicureListeners`, `messaggiListeners`, `gruppiListeners`, `dispositiviSyncListeners`, `persistenzaListeners`), eliminando la dipendenza da singleton globali nei test multi-store. Il calcolo Proof-of-Work SHA-256 per `contact.request` è scaricato in `powWorker.ts` tramite `powSolver.ts` (con fallback sincrono trasparente).
- **Nickname mutabile e broadcast in tempo reale**: `useGestioneIdentitaLocale.cambiaNickname` firma `nicknameUpdatePayload(tacitusId, nickname, updatedAt)` con firma composita Suite `0x05` (`signNicknameUpdate`), attende `identity.nickname.updated`, aggiorna il solo campo `nickname` in IndexedDB (`updateStoredIdentityNickname`, senza toccare `identityNickname` o chiavi), aggiorna Redux/Gruppi tramite `applyLocalNicknameUpdate.ts` e propaga il delta `identita.nickname` ai dispositivi gemelli via HLC CRDT; `useRelayConnection` applica `identity.nickname.updated`, `contact.nickname.updated` e `group.member.nickname.updated` in tempo reale preservando i campi immutabili di verifica (`ricevutaRiconnessione.nickname`, `creatoreIdentityNickname`), mentre `GroupConversation` e `useRicercaMessaggi` risolvono dinamicamente i nomi dai membri e dai contatti correnti.
- **Contratto wire V5, drenaggio coda e riparazione vocale EBML WebM**: al boot autenticato `useIdentitaLocale` ripristina le sessioni idonee prima di aprire il WebSocket. `sessioniSicureListeners` bufferizza i `handshake.received` fino a `queue.drained` affinché i messaggi accodati vengano decifrati sul Double Ratchet ibrido persistito, poi avvia eventuali handshake mancanti (tie-breaker `ownId < peerId`). `messaggiListeners` e `gruppiListeners` (modulare in `listeners/gruppi/`) effettuano rollback ottimistico (`messaggioNonInviato` / `messaggioGruppoNonInviato`) su errori come `offline_queue_full`, con ripresa degli allegati asincroni dopo lo sblocco e il drenaggio della coda. L'adapter wire (`relayFrame.ts`, `relayConnection.ts`) è verificato contro la fixture condivisa `protocol/contracts/wire_v5_golden.json` (`"v": 5`, 42 frame client, 62 frame server, 27 limiti, 15 codici errore), inclusi `device.pairing.publish`/`fetch`, il chunking di `contact.reconnect.sync` (≤ 8/frame), la paginazione di `group.revocations.sync` (≤ 16/frame), la segnalazione chiamate WebRTC (`call.*` / `group.call.*`, fino a 8 partecipanti) e i campi `media_token` / `ice_servers` in `auth.ready` per l'upload/download cifrato E2EE dei messaggi vocali (`voice_blobs`, max 2 MiB, TTL 7 giorni, `/api/v5/media/voice`). La riproduzione vocale normalizza gli header EBML/WebM di MediaRecorder (durata e ricerca affidabili su tutti i browser) tramite `voiceWebmRepair.ts` (`frontend/src/infrastructure/media/voiceWebmRepair.ts`), mentre `TransferStatusIndicator` nel composer compatta lo stato dei trasferimenti media/file attivi.
- **Chiamate dual-track E2EE, SFrame v5 e architettura `CallStateSink`**: le chiamate 1-a-1 e di Gruppo supportano flussi simultanei webcam + condivisione schermo cifrati con **SFrame v5** (`AES-256-GCM` + `HKDF-SHA-384`, verificato contro `protocol/contracts/sframe_v5_vectors.json`, con subkey separate `'audio' | 'video' | 'screen'` in `sframeCodec.ts`, `sframeWorker.ts` e `sframeKeyCoordinator.ts`). L'orchestratore delle chiamate è decomposto dietro il port `CallStateSink` (`reduxCallStateSink.ts`, `callCoordinator.ts` e moduli coesi ≤ 900 LOC in `frontend/src/infrastructure/calls/` e `frontend/src/ui/calls/` senza alcuna dipendenza `infrastructure/ -> application/`). Ogni tile video/schermo in `CallStage` offre il menu contestuale `CallTileContextMenu` posizionato dentro `.call-stage` (compatibile con schermo intero e Liquid Glass) per il controllo locale di adattamento (`Adatta`/`Riempi`) e gestione della vista.
- **PWA pura, CSS semantico modulare, Web Push e Fitness 1–9**: Tacitus opera esclusivamente come PWA pura senza shell Tauri (`frontend/public/manifest.webmanifest`, `/sw.js`, `webPush.ts` per registrazione, verifica VAPID, `push.subscribe` / `push.unsubscribe` e suggerimento standalone su iOS). Il design system usa CSS semantico modulare (`index.css` → `styles/tokens.css`, `base.css`, `shell.css`, `conversation.css`, `overlays.css`, `voice.css`, `calls.css`, `glass.css`) con caricamento lazy di `styles/themes/evangelion.css` e dei font `retro`/`evangelion` (`theme.ts`, `themeFonts.ts`), primitive headless `radix-ui` confinate in `ui/kit/vendor/`, `PhotoDropzone.tsx` su drag-and-drop HTML5 nativo, shell conversazionale condivisa `ConversationShell.tsx`, invarianti zero-layout-shift verificati da `themeLayoutStability.test.ts` e **Fitness 1–9** automatizzati (`frontend/src/__test__/architectureFitness.test.ts`: chiusura `domain/`, aciclicità `persistence/`, isolamento WASM in `infrastructure/protocol/`, disciplina UI adapter e dipendenze, invarianti `AGENTS.md`, divieto `infrastructure/ -> application/`, 0 cicli import Tarjan SCC, divieto `*Manager`/`*Helpers` e tetto ≤ 900 LOC su `calls/`, budget binario WASM ≤ 650 KiB e 0 usi di `ECDH` classico in `security/` e `secure-session/`).

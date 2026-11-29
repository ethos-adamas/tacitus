# Tacitus 2.0.0 — Design Specification

**Data:** 2026-11-29  
**Release target:** `2.0.0` (tag git `2.0.0`)

## 1. Intento e motivazione

Tacitus 1.4.0 è una chat testuale e fotografica 1-a-1 effimera, end-to-end encrypted, priva di account e di database sul server. L'uso quotidiano ha evidenziato cinque esigenze concrete:

1. **Riconnessione automatica dei Contatti**: dover premere manualmente `Riattiva` per ogni Contatto salvato dopo ogni disconnessione > 30 s o riavvio del server introduce attrito continuo, pur dovendo evitare che un client malevolo abusi degli Intenti pendenti sul relay.
2. **Feedback sonoro sulle notifiche desktop**: su PC una notifica silenziosa può passare inosservata; serve un suono breve e gradevole ("bling") opt-in che suoni solo quando scatta la notifica desktop.
3. **Sidebar ridimensionabile su PC**: la colonna sinistra delle Conversazioni ha larghezza fissa (`340px`); su schermi desktop poterla ridimensionare migliora leggibilità ed ergonomia, mantenendo invariata l'esperienza mobile.
4. **Chat di gruppo E2EE stile IRC**: estendere la filosofia online-only e a relay cieco di Tacitus alle chat di gruppo, permettendo a più persone di parlare in tempo reale quando sono online senza alcun salvataggio sul server e senza esporre il testo in chiaro al server.
5. **Osservabilità e analytics della piattaforma**: il gestore oggi non ha alcuna visibilità sullo stress della macchina K3s, sul numero di utenti online o su eventuali errori/colli di bottiglia del relay; serve una dashboard privata, sicura e rigorosamente priva di dati personali.

---

## 2. Obiettivi, non-obiettivi e anti-obiettivi

### Obiettivi
- Riattivare automaticamente all'accesso i Contatti già autorizzati in precedenza, distinguendo crittograficamente le riconnessioni legittime dallo spam di nuovi Intenti.
- Offrire un'impostazione separata «Suono notifiche» su PC che riproduce un chime sintetizzato esclusivamente quando viene emessa una notifica desktop.
- Consentire il ridimensionamento orizzontale del pannello Conversazioni su desktop (`> 720px`) con persistenza locale, lasciando invariato il mobile (`<= 720px`).
- Introdurre Gruppi E2EE stile IRC basati su Sender Keys (server sempre cieco), con creazione da parte del Creatore verso i propri Contatti, gestione membri/invitati a tab riservata al Creatore e cronologia locale cifrata.
- Esporre metriche aggregate anonime dal backend su porta interna e fornire lo stack K3s (VictoriaMetrics + node-exporter + Grafana) accessibile esclusivamente via Tailscale.
- Allineare documentazione, versioni e creare la release `2.0.0`.

### Non-obiettivi
- Nessuna consegna offline di messaggi (né 1-a-1 né nei Gruppi) e nessun salvataggio di contenuti o cronologie sul server.
- Nessun supporto agli Album foto nei Gruppi in questa release `2.0.0` (solo messaggi di testo).
- Nessuna delega di permessi di invito/rimozione ad altri membri del Gruppo (nella `2.0.0` solo il Creatore invita/gestisce).
- Nessuna esportazione di metadati personali (Tacitus ID, nickname, IP, grafi sociali) verso le metriche o i log di osservabilità.
- Nessun Ingress pubblico su Internet per Grafana o VictoriaMetrics.

### Anti-obiettivi (cosa renderebbe il lavoro un fallimento anche se "funzionasse")
- Decifrare i messaggi di gruppo sul server (anche solo in RAM).
- Permettere a un client malevolo di bypassare il limite di 5 nuovi Intenti pendenti verso Identità sconosciute.
- Rompere il layout mobile (`<= 720px`), i temi (`light`, `dark`, `retro`) o la UX esistente delle Conversazioni 1-a-1.
- Esporre `/metrics` o Grafana sull'Ingress pubblico `tacitus.ethos-adamas.it`.
- Violare le regole di architettura frontend (`AGENTS.md`: niente funzioni `function`, handler nominati, HTML in `frontend/src/ui/`, stato non serializzabile fuori da Redux, niente cartelle `utils`/`common`/`constants`).

---

## 3. Vincoli di sistema

- **Stack esistente**: `protocol/` (Rust + WASM), `backend/` (Rust/Axum WebSocket, solo stato volatile in RAM, limite 512 MiB su K3s single-node), `frontend/` (React 19 + Redux Toolkit + Radix UI + Tailwind + Tauri mobile).
- **Privacy & CSP**: CSP di Tauri (`tauri.conf.json`) non consente sorgenti media remote; il suono va sintetizzato via Web Audio API.
- **Compatibilità wire**: manteniamo il protocollo wire `v: 3` estendendolo con nuovi tipi di frame opzionali per riconnessione e Gruppi e con un campo opzionale `features` su `auth.respond` / `peer_features` su `contact.matched` (ignorato dai client `1.4.0`), così i client `1.4.0` possono continuare a usare l'1-a-1 durante il rollout senza errori spuri; le nuove feature 2.0.0 si attivano quando entrambi i peer dichiarano la relativa capability.
- **Vocabolario di dominio**: aggiornare `frontend/CONTEXT.md` e `backend/CONTEXT.md` aggiungendo i nuovi concetti (`Ricevuta di riconnessione`, `Gruppo`, `Group ID`, `Creatore`, `Invito al Gruppo`, `Membro del Gruppo`, `Sender Key`) senza introdurre sinonimi vietati.

---

## 4. Approcci valutati e scelte concordate

| Area | Alternative valutate | Scelta adottata e motivazione |
| --- | --- | --- |
| **1. Auto-riattivazione Contatti** | **1A** Ricevuta firmata di consenso pregresso (P-256) con budget separato dal limite di 5 nuovi Intenti vs **1B** Solo aumento del limite di Intenti a 50–64 senza prova crittografica | **1A (scelta dall'utente)**: permette al relay senza database di verificare crittograficamente che il Contatto aveva già dato il consenso, mantenendo il limite stretto a `5` per nuovi Intenti manuali verso sconosciuti. |
| **2. Suono "bling"** | Web Audio API sintetizzato (zero file esterni, CSP-safe) vs file `.mp3`/`.wav` statico | **Web Audio API sintetizzato (scelta concordata)** con checkbox separato «Suono notifiche» e riproduzione solo su notifica desktop. |
| **3. Resize sidebar** | Drag handle CSS/Pointer Events su `--sidebar-width` solo desktop (`> 720px`) vs libreria esterna di pannelli | **Drag handle nativo su `--sidebar-width` (scelta concordata)**: zero dipendenze nuove, si integra col CSS Grid esistente e non tocca il mobile (`<= 720px`). |
| **4. Chat di gruppo** | **A** Nodo fittizio sul server (decifra/ricifra in RAM, rompe E2EE verso il server) vs **B** Vera E2EE stile IRC con **Sender Keys** (stile Signal) + **G1** (invito da Contatti) vs **G2** (codice stanza pubblico) | **Vera E2EE con Sender Keys + G1 (scelta dall'utente)**: mantiene il server completamente cieco e preserva la filosofia del consenso esplicito sui Contatti in rubrica. |
| **5. Analytics & Dashboard** | Prometheus + Grafana (pesante in RAM) vs Netdata vs **VictoriaMetrics + Grafana + node-exporter**; accesso **M1** (Tailscale/nessun Ingress pubblico) vs **M2** (mTLS su Traefik) | **VictoriaMetrics + Grafana + node-exporter con M1 via Tailscale e PVC locale `local-path` (scelta dall'utente)**: leggero su K3s single-node, zero superficie d'attacco esposta su Internet, storico persistente senza intaccare la volatilità di `tacitus-backend`. |

---

## 5. Design dettagliato delle feature

### Feature 1 — Auto-riattivazione dei Contatti con ricevuta crittografica (1A)

#### 1.1 Protocollo crittografico (`protocol/`)
- Nuovo payload canonico per la **Ricevuta di riconnessione**:
  ```text
  "tacitus/reconnect/v1\0" | beneficiary_id:16 | signer_id:16
  ```
- Esporre su `PeerSession` (quando `ready`) il documento pubblico verificato del peer (`peer_public_key` / `peer_document`), già autenticato durante l'handshake SIGMA-I.
- Aggiungere helper in `protocol/`:
  - `reconnect_receipt_payload(beneficiary_id, signer_id) -> Vec<u8>`
  - `verify_reconnect_receipt(beneficiary_id, signer_doc, signature) -> Result<(), ProtocolError>` (verifica che `signer_doc` derivi `signer_id` e che la firma ECDSA P-256 sia valida sul payload canonico).

#### 1.2 Scambio e salvataggio della ricevuta (frontend)
- **Negoziazione capability (retrocompatibilità `1.4.0`)**: in `auth.respond` i client `2.0.0` inviano `"features": ["reconnect_receipt", "groups"]` (opzionale, default `[]` per `1.4.0`). Il backend include `"peer_features"` in `contact.matched` (i client `1.4.0` ignorano i campi extra in `relayFrame.ts`).
- Non appena una `Sessione sicura` 1-a-1 diventa `pronta` **e il peer supporta `reconnect_receipt`**:
  - Il client firma `reconnect_receipt_payload(peer_id, own_id)` tramite il Provider di Identità e invia un messaggio cifrato `content_version = 3` di controllo:
    ```json
    { "type": "reconnect.receipt", "signature": "<b64url-64B>" }
    ```
  - Alla ricezione di `reconnect.receipt`, il client verifica la firma rispetto al documento pubblico del peer nella `Sessione sicura` attiva e salva nello snapshot locale cifrato (associata al `Contatto`) la `RicevutaDiRiconnessione`:
    ```ts
    type RicevutaRiconnessione = {
      nickname: string;
      publicKey: string; // Base64URL SEC1 65B
      signature: string; // Base64URL 64B
    };
    ```
  - Lo scambio avviene silenziosamente (non crea messaggi nella cronologia né notifiche) ed è idempotente (se già valida per quella chiave, non è necessario risalvarla ogni volta, ma può essere rinviata se manca o a ogni nuova sessione per aggiornare eventuali Contatti pre-2.0.0). Se il peer è `1.4.0` (senza `reconnect_receipt`), il client `2.0.0` non invia `reconnect.receipt`, evitando qualsiasi toast di errore sul peer `1.4.0`.
  - La rimozione o il blocco di un Contatto elimina anche la sua ricevuta locale.

#### 1.3 Sincronizzazione alla riconnessione (`backend/` + `frontend/`)
- Nuovo frame client wire V3: `contact.reconnect.sync`:
  ```json
  {
    "v": 3,
    "type": "contact.reconnect.sync",
    "request_id": "...",
    "contacts": [
      {
        "tacitus_id": "AAAAA-...",
        "nickname": "bob",
        "public_key": "<b64url>",
        "signature": "<b64url>"
      }
    ]
  }
  ```
- **Regole sul backend**:
  - Accettato solo dopo `auth.ready` (una volta per sessione o rate-limited).
  - Massimo **64** voci per Identità in un budget separato (`intenti_riconnessione`, distinto dal limite di **5** per `contact.add` manuale).
  - Per ogni voce:
    1. Se `tacitus_id == mittente`, ignora.
    2. Se esiste un `Blocco` in una delle due direzioni, ignora silenziosamente (nessun errore toast al client).
    3. Se esiste già una `Relazione` attiva (es. rientro entro i 30 s di grazia), ignora (lo snapshot della Relazione è già stato inviato in `auth.ready`).
    4. Verifica `IdentityDocument::new(nickname, public_key)` → controlla che l'ID derivato corrisponda esattamente a `tacitus_id` e verifica `verify_reconnect_receipt(mittente, signer_doc, signature)`. Se non valida, ignora la voce (e incrementa la metrica di scarto).
    5. Se l'altra Identità è online e ha già un intento (manuale o di riconnessione) verso il mittente, stabilisce subito la `Relazione` emettendo `contact.matched` a entrambi. Altrimenti inserisce l'intento nel set `intenti_riconnessione` (fino a max 64 per Identità) e invia `contact.pending` al mittente (oppure conferma il batch).
  - **Comportamento se l'altro ci ha rimosso**: l'intento di riconnessione resta unilaterale e non produce mai una `Relazione` finché l'altra parte non invia un proprio intento.
  - **Contatti legacy (pre-2.0.0 senza ricevuta)**: restano in stato `da-riattivare`; appena l'utente preme `Riattiva` una volta e la sessione 2.0.0 si stabilisce, la ricevuta viene scambiata e da quel momento la riconnessione diventa automatica.
  - **Scelta di design (nostra chiamata)**: in UI i Contatti con intento di riconnessione in attesa mostrano lo stato `In attesa del Contatto` (già esistente) senza mostrare il pulsante `Riattiva`, e non generano toast di errore se un Contatto ci ha bloccati nel frattempo.

---

### Feature 2 — Suono "bling" per notifiche desktop (PC)

- **Impostazione separata**:
  - Nel popover Impostazioni di [AppHeader.tsx](file:///home/daniele/Dev/tacitus/frontend/src/ui/shell/AppHeader.tsx), subito sotto il checkbox `Notifiche` (e il relativo testo di aiuto), aggiungere un `CheckboxField` identico nello stile:
    - Etichetta: **`Suono notifiche`**
    - Testo di aiuto: *«Riproduce un segnale acustico su PC quando arriva una notifica.»*
    - Disabilitato quando `Notifiche` è spento o non supportato/negato.
    - Non mostrato (o nascosto su piattaforme mobile Tauri Android/iOS dove le notifiche di sistema gestiscono già il suono nativo). *(Nostra chiamata: su Web desktop è sempre visibile; su Tauri mobile è nascosto perché il suono appartiene al canale di notifica nativo del sistema operativo.)*
  - Default: `false` (opt-in). Persistito in `localStorage` (`tacitus.v3.notifications.sound`) e ripulito da `Cancella dati`.
  - Stato serializzabile in `notificheSlice` (`suonoAbilitato: boolean`).
- **Sintesi audio (`frontend/src/infrastructure/notifications/notificationSound.ts`)**:
  - Modulo dedicato nel layer `infrastructure/notifications/` che genera un "bling" brillante e morbido tramite **Web Audio API** (`AudioContext`, due armoniche brevi in stile bell Apple/Telegram, es. nota fondamentale + quinta/ottava superiore con attack ~8 ms e decay esponenziale ~380 ms, volume moderato ~0.18).
  - Attivare il checkbox `Suono notifiche` riproduce subito una breve anteprima del suono (utile sia come feedback immediato per l'utente sia per sbloccare l'`AudioContext` con gesto utente secondo le policy autoplay dei browser).
- **Trigger**:
  - In [notificheListeners.ts](file:///home/daniele/Dev/tacitus/frontend/src/application/listeners/notificheListeners.ts), il suono viene riprodotto **esclusivamente** quando `shouldNotify(...)` è `true` (cioè finestra non visibile o senza focus, quando scatta effettivamente la notifica desktop) e `state.notifiche.suonoAbilitato` è `true` — sia per messaggi 1-a-1 sia per messaggi di Gruppo.
  - Eventuali errori audio (es. browser senza supporto Web Audio o autoplay bloccato) vengono ignorati silenziosamente senza interrompere la notifica visiva né mostrare toast di errore.

---

### Feature 3 — Sidebar ridimensionabile su PC (mobile invariato)

- **Comportamento desktop (`> 720px`)**:
  - In [AuthenticatedApplication.tsx](file:///home/daniele/Dev/tacitus/frontend/src/ui/shell/AuthenticatedApplication.tsx), quando la sidebar non è collassata (`!contactsCollapsed`), inserire un separatore trascinabile (es. `<div role="separator" ... className="sidebar-resizer" />`) posizionato lungo il bordo destro del pannello sinistro (nello spazio di `12px` tra colonna 1 e colonna 2).
  - **Interazione**:
    - Pointer drag (`onPointerDown` + `setPointerCapture` + `onPointerMove` + `onPointerUp`) aggiorna la larghezza in tempo reale applicando `--sidebar-width` su `.app-shell`.
    - Limiti (nostra chiamata): minimo `240px`, massimo `min(520px, 45vw)`, default `340px`.
    - Doppio clic sulla maniglia ripristina `340px`.
    - Supporto tastiera completo (`tabIndex={0}`, `aria-orientation="vertical"`, `aria-label="Ridimensiona elenco Conversazioni"`, `aria-valuemin`/`max`/`now`, frecce Sinistra/Destra a step di `16px`, `Home` ripristina `340px`).
    - Feedback visivo coerente con tutti e tre i temi (`light`, `dark`, `retro`): cursore `col-resize` e sottile linea evidenziata su hover/drag/focus.
  - **Persistenza**: salvata in `localStorage` (`tacitus.v3.sidebar.width`) e cancellata da `Cancella dati`. Se la finestra del browser viene ristretta, il valore effettivo viene clampato dinamicamente al massimo consentito dal viewport.
  - **Interazione con collassa/espandi**: quando collassata (`76px`), la maniglia è nascosta/disabilitata; alla riapertura torna alla larghezza personalizzata.
- **Comportamento mobile (`<= 720px`)**:
  - Maniglia nascosta (`display: none`) e `--sidebar-width` ignorata dalla media query `@media (max-width: 720px)`; layout mobile 100% invariato.

---

### Feature 4 — Chat di gruppo E2EE stile IRC (Sender Keys + Opzione G1)

#### 4.1 Modello concettuale e ruoli
- **Gruppo**: identificato da un `GroupId` casuale a 128 bit formattato come Crockford Base32 (`5-5-5-5-6`, stesso formato leggibile del Tacitus ID ma tipo distinto nel dominio), con `nome` (`3–32` caratteri) e `creatoreId: TacitusId`.
- **Ruoli**:
  - **Creatore**: chi crea il Gruppo. Può invitare Contatti dalla propria rubrica, annullare inviti in attesa, vedere i tab `Aggiunti` / `In attesa`, rimuovere Membri ed eliminare/uscire dal Gruppo.
  - **Membro**: chi ha accettato l'invito del Creatore. Può partecipare alla chat quando online, vedere l'elenco dei Membri e uscire dal Gruppo. Non può invitare né vedere gli invitati in attesa.
- **Stile IRC (online-only)**:
  - Solo i Membri attualmente online nel Gruppo ricevono i messaggi cifrati.
  - Se il Gruppo ha 3 Membri (es. Alice, Bob, Charlie) e sono online solo 2 (anche se il Creatore è offline!), quei 2 possono scriversi liberamente.
  - Se il 3° è disconnesso non riceve i messaggi scambiati nel frattempo; quando si riconnette vede solo i messaggi inviati da quel momento in poi.
  - Il backend mantiene i Gruppi **solo in RAM** (nessun database, nessun salvataggio messaggi). La membership duratura vive nei dispositivi dei Membri (nello snapshot locale cifrato) sotto forma di **Certificato di appartenenza** firmato dal Creatore.

#### 4.2 Crittografia E2EE del Gruppo (`protocol/`) — Server sempre cieco

1. **Certificato di appartenenza (Membership Certificate)** (per permettere il rientro stile IRC anche dopo riavvio del server o quando il Creatore è offline, con supporto alla re-invitazione):
   - Firmato dal Creatore con la propria chiave privata ECDSA P-256 non esportabile:
     ```text
     "tacitus/group-member/v1\0" | group_id:16 | creator_id:16 | member_id:16 | epoch:u64_be | group_name_len:u8 | group_name_utf8
     ```
   - Include il documento pubblico del Creatore (`creator_nickname`, `creator_public_key`), `epoch` (`>= 1`) e la firma del Creatore.
   - Qualsiasi Membro (e il relay) può verificare in modo indipendente che:
     - `creator_doc` deriva `creator_id`,
     - la firma del Creatore autorizza `member_id` in `group_id` all'epoca `epoch`.
   - Il Creatore mantiene localmente un contatore `epoch` strettamente crescente per Gruppo (inizializzato a `1`, incrementato a ogni rimozione o re-invito).
   - **Revoca / Rimozione membro e re-invito**:
     - Quando il Creatore rimuove un Membro, incrementa `epoch` e firma una **Revoca**:
       ```text
       "tacitus/group-revoke/v1\0" | group_id:16 | creator_id:16 | revoked_member_id:16 | epoch:u64_be
       ```
     - La Revoca viene inviata al relay (`group.member.remove`) — che espelle subito il Membro dalla stanza in RAM e conserva la revoca finché la stanza esiste — e ai Membri online (che la persistono localmente nello snapshot cifrato).
     - **Regola di prevalenza per re-invito**: una Revoca con `revoked_epoch` invalida qualsiasi Certificato del Membro con `member_epoch <= revoked_epoch`. Se in seguito il Creatore decide di **re-invitare** quel Contatto, emette un nuovo Certificato con `member_epoch > revoked_epoch`: accettando l'invito, il nuovo Certificato supera la vecchia Revoca sia sul relay sia presso gli altri Membri.
     - Alla rimozione, i Membri rimasti online ruotano immediatamente la propria `SenderKey` e non distribuiscono nuove chiavi a un Membro con `member_epoch <= revoked_epoch`.
     - *(Limite onesto della natura senza database)*: se un Membro viene rimosso mentre sia lui sia un terzo Membro erano offline e il server riavvia prima che il Creatore torni online, la revoca si propaga appena il Creatore (o un Membro aggiornato) torna online.
   - **Scioglimento globale del Gruppo (`Elimina Gruppo`)**:
     - Quando il Creatore sceglie `Elimina Gruppo`, firma un **Certificato di scioglimento**:
       ```text
       "tacitus/group-dissolve/v1\0" | group_id:16 | creator_id:16
       ```
     - Lo invia al relay (`group.delete`): il relay annulla tutti gli inviti pendenti del Gruppo, notifica `group.dissolved` (con la firma del Creatore) a tutti i Membri online, rimuove la stanza attiva e conserva in RAM il tombstone firmato per rifiutare futuri `group.join` (con errore dedicato `group_dissolved`). I client che ricevono `group.dissolved` (o l'errore `group_dissolved`) marcano localmente il Gruppo come `eliminato` (sola lettura) e non tentano più `group.join`.

2. **Canali pairwise tra Membri online del Gruppo**:
   - Due Membri online dello stesso `group_id` potrebbero non essere Contatti 1-a-1 tra loro.
   - Il relay instrada frame `group.pairwise.send` esclusivamente tra due Membri attualmente presenti online nello stesso `group_id` (entrambi con certificato valido e non bloccati reciprocamente).
   - Tra ogni coppia `(A, B)` di Membri online nel Gruppo (dove `A < B` lessicograficamente inizia l'handshake), i client stabiliscono una **`PeerSession` dedicata al Gruppo** (stesso core SIGMA-I + Double Ratchet di `protocol/src/lib.rs`, completamente isolata dalle Conversazioni 1-a-1 — non aggiunge Contatti in rubrica).
   - **Nota sul Blocco**: se un Membro ha bloccato un altro Membro, non stabilisce sessione pairwise né scambia Sender Key con lui.

3. **Sender Keys (stile Signal) in `protocol/`**:
   - Nuovo stato in `protocol/`: `GroupSenderKey` (lato mittente) e `GroupReceiverKey` (lato destinatario).
   - Quando un Membro entra in un Gruppo online (o quando cambia il set di Membri online — ingresso, disconnessione, rimozione):
     - Genera una nuova `SenderKey` per quel Gruppo:
       - `key_id: [u8; 16]` casuale,
       - `chain_key: [u8; 32]` casuale,
       - `iteration: u32 = 0`,
       - coppia di firma effimera ECDSA P-256 (`signing_secret` / `signing_public: 65B` SEC1) generata in memoria in `protocol/`.
     - Distribuisce il pacchetto `group.sender_key` (`group_id`, `key_id`, `chain_key`, `iteration`, `signing_public`) a ciascun altro Membro attualmente online nel Gruppo, **cifrato tramite la `PeerSession` pairwise** (`group.pairwise.send`, tipo `sender_key`).
   - **Invio di un messaggio di Gruppo**:
     - `protocol` fa avanzare il chain ratchet con HMAC-SHA-256 (`message_key`, `next_chain_key`), cancella subito la vecchia `chain_key` (forward secrecy), impacchetta il plaintext (versione, timestamp, `message_id`, testo max 4.000 caratteri, padding casuale nei soliti bucket `256..32768`), cifra una sola volta con **AES-256-GCM-SIV** con AD:
       ```text
       "tacitus/group-msg/v1\0" | group_id:16 | sender_id:16 | key_id:16 | iteration:u32_be | bucket:u32_be | nonce:12
       ```
     - Firma il digest di `(AD || ciphertext)` con la propria `signing_secret` effimera P-256 (così nessun altro membro del Gruppo né il server può falsificare un messaggio fingendosi un altro mittente).
     - Il client invia **un singolo frame opaco** `group.message.send(group_id, body)` al relay.
     - Il relay inoltra quel `body` opaco (`group.message.received`) a tutti gli altri Membri attualmente online in `group_id`.
   - **Ricezione**:
     - Il destinatario cerca la `GroupReceiverKey` corrispondente a `(group_id, sender_id, key_id)`, verifica la firma effimera con `signing_public`, avanza la catena fino a `iteration` (rifiutando replay e salti eccessivi, es. > 64 messaggi persi), decifra AES-256-GCM-SIV e mostra il messaggio con il nickname del mittente.
   - **Rotazione automatica**:
     - Quando un Membro si disconnette o viene rimosso, tutti i Membri rimasti online ruotano la propria `SenderKey` al successivo invio (o immediatamente) distribuendola solo ai Membri rimasti online → chi esce non può decifrare messaggi futuri.
     - Quando un nuovo Membro entra online, i Membri online ruotano la propria `SenderKey` (o inviano la nuova catena da `iteration = 0`) ai presenti e il nuovo entrato distribuisce la propria → chi entra vede solo i messaggi da quel momento in poi.

#### 4.3 Flusso operativo e frame wire V3 dei Gruppi (`backend/`)

Limiti anti-abuso sul backend (stesso stile rigoroso dell'1-a-1):
- Massimo **16 Gruppi attivi** a cui una singola Identità può partecipare contemporaneamente in una sessione.
- Massimo **32 Membri** per Gruppo e **32 Inviti in attesa** per Gruppo.
- Nome del Gruppo validato: `3..=32` caratteri stampabili (trimmato, senza caratteri di controllo).

Frame client → relay:
- `group.join`: `{ group_id, group_name, creator_id, creator_nickname, creator_public_key, member_epoch, member_signature, revocations?: [...] }`  
  Usato sia dal Creatore alla creazione/riconnessione sia dai Membri alla riconnessione. Il relay verifica il certificato del Creatore, verifica che il Gruppo non sia sciolto (`group_dissolved`) e che `member_epoch` superi eventuali revoche note per il mittente (altrimenti risponde con errore dedicato `group_member_revoked`), inserisce il mittente tra i Membri online del Gruppo e restituisce `group.state` (elenco Membri attualmente online con `tacitus_id`, `nickname` e `member_epoch`, più eventuali revoche firmate) notificando `group.member.online` agli altri online.
- `group.invite.send`: `{ group_id, group_name, target_id, creator_nickname, creator_public_key, member_epoch, member_signature }`  
  Solo dal Creatore (verificato dal relay: `mittente == creator_id`, Gruppo non sciolto e certificato valido per `target_id` con `member_epoch` superiore a eventuali revoche precedenti). Se esiste un `Blocco` tra Creatore e `target_id`, viene rifiutato con `contact_unavailable`. Il relay mantiene l'invito in RAM finché il Creatore è online; se `target_id` è online gli consegna subito `group.invite.received`. Quando `target_id` si connette successivamente mentre l'invito è ancora in RAM, riceve `group.invite.received`.
- `group.invite.cancel`: `{ group_id, target_id }`  
  Solo dal Creatore: rimuove l'invito dalla RAM e notifica `group.invite.cancelled` a `target_id` se online.
- `group.invite.respond`: `{ group_id, accepted: boolean }`  
  Da `target_id`:
  - Se `accepted: true`: rimuove l'invito pendente, aggiunge `target_id` ai Membri online del Gruppo usando il certificato dell'invito (aggiornando `member_epoch`), notifica `group.invite.accepted` al Creatore (e `group.member.online` agli online) e invia `group.state` al nuovo Membro.
  - Se `accepted: false`: rimuove l'invito pendente e notifica `group.invite.declined` al Creatore se online.
- `group.member.remove`: `{ group_id, target_id, epoch, revocation_signature }`  
  Solo dal Creatore: verifica firma di revoca, espelle `target_id` dalla stanza in RAM, salva la revoca nella stanza in RAM e notifica `group.member.removed` a tutti i Membri online (incluso `target_id` se online).
- `group.delete`: `{ group_id, dissolution_signature }`  
  Solo dal Creatore: verifica `tacitus/group-dissolve/v1`, annulla tutti gli inviti pendenti del Gruppo, notifica `group.dissolved` a tutti i Membri online (e `group.invite.cancelled` agli invitati online), rimuove la stanza attiva e conserva il tombstone firmato in RAM per bloccare futuri `group.join`.
- `group.leave`: `{ group_id }`  
  Un Membro non Creatore lascia volontariamente il Gruppo; il relay lo rimuove dalla stanza in RAM e notifica `group.member.left` agli online (distinto dalla semplice disconnessione temporanea `group.member.offline`).
- `group.pairwise.send`: `{ group_id, to_id, kind: "handshake" | "sender_key", body }`  
  Instradamento opaco pairwise tra due Membri online dello stesso `group_id`.
- `group.message.send`: `{ group_id, body }`  
  Instradamento fan-out opaco del singolo ciphertext firmato verso tutti gli altri Membri online del `group_id` (produce `group.message.received` agli altri e `group.message.sent` di conferma al mittente).

Alla disconnessione di una Sessione (stessa logica della tolleranza 30 s, o rimozione immediata dalla presenza online del Gruppo):
- Alla chiusura del WebSocket, il Membro diventa subito `offline` nel Gruppo (`group.member.offline` agli altri online così ruotano la Sender Key e smettono di inoltrargli messaggi); gli inviti in attesa emessi dal Creatore sopravvivono ai 30 s di tolleranza e poi scadono con la sessione (e il Creatore li ri-sincronizza automaticamente al prossimo accesso, così come ogni Membro ri-invia `group.join` al prossimo accesso!).

#### 4.4 UI e flussi dei Gruppi (`frontend/`)

Coerenza totale con lo stile Lettera / Olivetti esistente (temi `light`, `dark`, `retro`, Radix UI via `ui/kit/`):

1. **Creazione Gruppo**:
   - Nel pannello `Conversazioni` (accanto al pulsante `+` Aggiungi Contatto, o tramite scelta chiara nella barra titolo: `+` Contatto e icona `Users` / `Nuovo Gruppo`), aprire `CreateGroupDialog` (usando `Modal` di `ui/kit/`):
     - Campo **Nome del Gruppo** (`3–32` caratteri).
     - Lista selezionabile (checkbox) dei **Contatti già presenti in rubrica** (obbligatorio selezionarne **almeno uno**; se non ci sono Contatti in rubrica, messaggio esplicito *«Aggiungi prima almeno un Contatto per creare un Gruppo.»* e pulsante Crea disabilitato).
     - Alla conferma: il Gruppo viene creato subito localmente con il Creatore come unico Membro attivo e i Contatti selezionati in `invitatiInAttesa`; vengono inviati `group.join` e `group.invite.send` al relay, e la Conversazione del Gruppo si apre subito.

2. **Elenco Conversazioni (`ConversationList.tsx`)**:
   - **Inviti al Gruppo ricevuti**: appaiono in cima (stile analogo a `IntentRow`) mostrando nome del Gruppo, *«Invito da <nickname creatore>»* e pulsanti `Accetta` / `Rifiuta`.
   - **Gruppi**: elencati insieme alle Conversazioni con avatar circolare distinto (icona `Users` + colore deterministico da `groupId` tramite `contactField`), nome del Gruppo, stato sintetico (`N online`, `Solo tu online`, `Connessione sicura…`) e badge non letti `.unread`.

3. **Vista Chat di Gruppo**:
   - **Header** (banda colorata col colore del Gruppo): pulsante indietro su mobile, avatar gruppo, **nome del Gruppo** (cliccabile per aprire le impostazioni del Gruppo) + sottotitolo membri online (`2 online` / `Solo tu online`), e a destra il pulsante **3 puntini (`Ellipsis`)** identico a `ContactSettingsDialog`.
   - **Cronologia messaggi**:
     - Bolle in uscita identiche all'1-a-1.
     - Bolle in ingresso mostrano il **nickname del mittente** in testa alla bolla (quando cambia mittente rispetto al messaggio precedente) così la lettura di gruppo è immediata.
     - Eventi locali sintetici opzionali/puliti o stato chiaro quando qualcuno entra/esce.
     - Nessun pulsante allegato foto/Album nel composer dei Gruppi.
   - **Composer**: abilitato appena c'è almeno un altro Membro online pronto a ricevere (Sender Key distribuita); se sei solo online, disabilitato con placeholder *«In attesa di altri membri online»*.
   - **Stato di sola lettura (`rimosso` / `eliminato`)**:
     - Se un Membro viene rimosso dal Creatore (sia online tramite `group.member.removed` sia al rientro tramite `group_member_revoked`), il Gruppo passa localmente in stato persistito `rimosso`: il client conserva la cronologia locale cifrata in sola lettura, disabilita il composer mostrando un avviso esplicito (*«Sei stato rimosso dal Gruppo»*), smette di inviare `group.join` e offre nelle impostazioni il pulsante `Elimina cronologia locale` per rimuovere definitivamente il Gruppo dal dispositivo. Se il Creatore lo re-invita in seguito, accettando il nuovo invito lo stato torna `attivo` riprendendo la cronologia.
     - Se il Creatore elimina il Gruppo (`group.dissolved` / `group_dissolved`), i Membri passano analogamente in stato persistito `eliminato` (cronologia in sola lettura con avviso *«Il Gruppo è stato eliminato dal Creatore»* e pulsante `Elimina cronologia locale`).

4. **Modale «Impostazioni del Gruppo» (3 puntini o click sul nome del Gruppo)**:
   - Stesso stile della modale `Impostazioni del Contatto` (`Modal` di `ui/kit/`).
   - **Coerenza della lista membri (senza DB sul server)**: il Creatore conserva in locale l'elenco autorevole dei Membri che hanno accettato (`Aggiunti`) e degli inviti pendenti (`In attesa`), aggiornando la presenza Online/Offline in tempo reale da `group.state` / `group.member.online` / `group.member.offline` e rimuovendo un Membro se osserva `group.leave`. I Membri non Creatore vedono i Membri attualmente online da `group.state` uniti ai Membri osservati in precedenza sul proprio dispositivo.
   - **Vista del Creatore** (esattamente come richiesto):
     - Intestazione con nome del Gruppo.
     - **Prima sezione — Tab Membri / Invitati**:
       - Se **non ci sono ancora altri utenti aggiunti** (solo il Creatore è nel Gruppo): mostra direttamente l'elenco degli **utenti in attesa** (senza mostrare una lista vuota di aggiunti).
       - Se **ci sono utenti aggiunti**: mostra due tab: **`Aggiunti (N)`** e **`In attesa (M)`**. Anche quando `M = 0` (tutti hanno accettato / nessuno in attesa), il tab `In attesa` **resta visibile** e selezionandolo mostra **`0 contatti in attesa`**.
       - Nel tab `Aggiunti`: elenco dei Membri (con stato Online/Offline e azione per il Creatore di rimuovere il Membro con conferma).
       - Nel tab `In attesa`: elenco dei Contatti invitati in attesa di accettazione (con pulsante per annullare l'invito).
     - **Azione `Invita Contatto`** (solo Creatore): permette di scegliere altri Contatti dalla rubrica (escludendo chi è già Membro o già in attesa, ma includendo eventuali Contatti rimossi in precedenza per consentire il re-invito) e inviare nuovi inviti.
     - **Sezione `Gestione del Gruppo`**: pulsante rosso **`Elimina Gruppo`** (con `ConfirmDialog` che avvisa sia dello scioglimento globale per tutti i Membri sia della cancellazione definitiva della cronologia locale sul proprio dispositivo).
   - **Vista dei Membri (non Creatore)**:
     - **Non** vedono il tab `In attesa`, **non** vedono chi è stato invitato e **non** vedono azioni di invito/rimozione.
     - Vedono nome del Gruppo, elenco dei Membri osservati (con indicazione online/offline e badge Creatore) e nella sezione `Gestione del Gruppo` il pulsante rosso `Esci dal Gruppo` (o `Elimina cronologia locale` se in stato `rimosso`/`eliminato`, sempre con `ConfirmDialog`).

---

### Feature 5 — Analytics & Dashboard Grafana su K3s via Tailscale (M1)

#### 5.1 Strumentazione Backend (`backend/`)
- Nuova configurazione env opzionale in `backend/src/infrastructure/configurazione.rs`:
  - `METRICS_LISTEN_ADDR` (default `0.0.0.0:9090` in container, disabilitabile se vuota nei test).
- Secondo listener HTTP Axum interno su porta `9090` che espone esclusivamente `GET /metrics` in formato Prometheus text (`0.0.4`). La porta `9090` **non è mai riferita da `deploy/ingress.yaml`**.
- **Metriche esposte (100% aggregate, zero PII/ID/nickname/IP)**:
  - **Utenti & Sessioni**:
    - `tacitus_online_identities` (gauge)
    - `tacitus_active_sessions` (gauge)
    - `tacitus_grace_period_sessions` (gauge)
    - `tacitus_auth_total{result="ok|failed|collision|capacity"}` (counter)
    - `tacitus_ws_connections_total{result="accepted|rejected_limit|rejected_origin"}` (counter)
    - `tacitus_session_duration_seconds` (histogram)
  - **Relazioni & Riconnessioni**:
    - `tacitus_active_relationships` (gauge)
    - `tacitus_pending_intents` (gauge)
    - `tacitus_pending_reconnect_intents` (gauge)
    - `tacitus_reconnect_sync_total{result="matched|queued|rejected"}` (counter)
  - **Gruppi**:
    - `tacitus_active_groups` (gauge)
    - `tacitus_group_online_members` (gauge)
    - `tacitus_group_pending_invites` (gauge)
    - `tacitus_group_messages_total` (counter)
  - **Traffico, Salute & Errori**:
    - `tacitus_frames_routed_total{kind="handshake|message|group_handshake|group_key|group_message"}` (counter)
    - `tacitus_payload_bytes` (histogram allineato ai bucket `256..32768`)
    - `tacitus_relay_errors_total{code="..."}` (counter)
    - `tacitus_mailbox_dropped_total` (counter)
    - `tacitus_build_info{version="2.0.0"}` (gauge = 1)
- Aggiornamento `deploy/backend.yaml`: aggiungere `containerPort: 9090` (nome `metrics`) e relativa porta sul `Service` interno `tacitus-backend` (lasciando `deploy/ingress.yaml` invariato su porta `http`).

#### 5.2 Stack di Monitoring K3s (`deploy/monitoring/`)
Cartella Kustomize separata `deploy/monitoring/` (così il deploy applicativo in `deploy/` resta snello e indipendente), nel namespace `tacitus-monitoring`:
- **VictoriaMetrics single-node** (`victoriametrics/victoria-metrics`):
  - PVC `local-path` da `5Gi`, retention `90d`, limiti risorse contenuti (`cpu: 500m`, `memory: 256Mi`).
  - Scrape config (`vm-scrape.yaml`) che raccoglie ogni 15 s:
    1. `tacitus-backend.tacitus.svc.cluster.local:9090/metrics`
    2. `node-exporter` (metriche macchina host: CPU, RAM, load average, disco, rete, file descriptor)
    3. Kubelet cAdvisor K3s (utilizzo CPU/RAM effettivo dei container nel namespace `tacitus`)
    4. **`kube-state-metrics`** (conteggio reale dei restart pod `kube_pod_container_status_restarts_total` e limiti Kubernetes `kube_pod_container_resource_limits` per calcolare le % rispetto ai limits senza valori hardcoded).
- **Prometheus Node Exporter** (`prom/node-exporter`):
  - `DaemonSet` read-only (`hostNetwork: true`, `hostPID: true`, limiti minimi `memory: 64Mi`).
- **kube-state-metrics** (`registry.k8s.io/kube-state-metrics/kube-state-metrics`):
  - Singolo `Deployment` leggero (`memory: 64Mi`) con `ClusterRole` read-only ristretto alle sole risorse pod/container/node necessarie.
- **Grafana** (`grafana/grafana`):
  - Datasource VictoriaMetrics provisionata automaticamente via ConfigMap.
  - **Autenticazione su tailnet singola (scelta dell'utente)**: `GF_AUTH_ANONYMOUS_ENABLED=true`, `GF_AUTH_ANONYMOUS_ORG_ROLE=Admin` (o `Viewer`, nessun form di login) — l'accesso è protetto interamente dalle chiavi crittografiche di Tailscale e dall'assenza totale di esposizione pubblica.
  - **Due dashboard JSON preconfigurate e versionate nel repo**:
    1. **`Tacitus — Piattaforma & Utenti`**: utenti online attuali + grafico storico (24h / 7g / 30g), tasso autenticazioni riuscite vs fallite, Relazioni attive, Intenti manuali vs riconnessioni automatiche, Gruppi attivi e membri online, throughput messaggi/handshake, errori per codice, mailbox drops, uptime & versione build.
    2. **`Tacitus — Infrastruttura & Stress`**: CPU %, RAM %, Load 1/5/15m, Disco libero %, traffico di rete del server K3s; utilizzo RAM/CPU di `tacitus-backend` e `tacitus-frontend` in % rispetto ai limits Kubernetes (via `kube-state-metrics` + cAdvisor); conteggio restart pod; pannelli con soglie colore (verde/giallo/rosso) per capire a colpo d'occhio se serve intervenire o scalare.
- **Accesso sicuro esclusivamente via Tailscale (M1)**:
  - **Nessun `Ingress` Traefik**.
  - Sidecar **Tailscale** (`tailscale/tailscale`) nello stesso Pod di Grafana con `TS_SERVE_CONFIG` che espone Grafana esclusivamente sulla tua tailnet privata con HTTPS automatico (es. `https://tacitus-metrics.<tua-tailnet>.ts.net`), autenticato dalle chiavi crittografiche del tuo nodo Tailscale (richiede solo creare una volta il Secret Kubernetes `tailscale-auth` con una auth key Tailscale, documentato in `deploy/monitoring/README.md`).
  - Come fallback senza sidecar, il Service `ClusterIP` di Grafana resta comunque raggiungibile via `kubectl port-forward` sul tuo tunnel SSH/Tailscale.

---

### Feature 6 — Release `2.0.0` e documentazione

- Aggiornare versioni a `2.0.0`:
  - `frontend/package.json` (`tauri.conf.json` la legge automaticamente)
  - `protocol/Cargo.toml`
  - `backend/Cargo.toml`
  - `Cargo.lock` (aggiornato dal build)
- Aggiornare la documentazione di progetto:
  - `README.md` (nuove sezioni per riconnessione con ricevute, suono notifiche, sidebar resizable, Gruppi E2EE Sender Keys, metriche `/metrics`)
  - `PRODUCT.md`
  - `frontend/CONTEXT.md` e `backend/CONTEXT.md`
  - `deploy/monitoring/README.md` (guida operativa setup Secret Tailscale + apply Kustomize)
- Verifica completa prima del tag:
  - `cargo fmt --all --check`
  - `cargo clippy --workspace --all-targets --locked -- -D warnings`
  - `cargo test --locked`
  - `npm --prefix frontend run lint`
  - `npm --prefix frontend test`
  - `npm --prefix frontend run typecheck`
  - `npm --prefix frontend run build`
  - E2E Playwright (`npm --prefix frontend run test:e2e`) per coprire anche i nuovi flussi (auto-riattivazione, suono/toggle, resize desktop vs mobile, creazione/invito/chat/modale Gruppi).
- Creazione commit finali e tag git annotato `2.0.0` (su conferma finale dell'utente).

---

## 6. Decisioni prese da noi (da confermare alla lettura)

- **Retrocompatibilità `1.4.0` per `reconnect.receipt`**: segnalazione opzionale `features` in `auth.respond` → `peer_features` in `contact.matched`, così `2.0.0` invia `reconnect.receipt` solo a peer `2.0.0` ed evita toast di errore spuri sui client `1.4.0` durante il rollout.
- **Limite riconnessioni automatiche**: fino a `64` Contatti con ricevuta verificata per Identità (separato dal limite di `5` nuovi Intenti manuali).
- **Contatti pre-2.0.0**: rimangono `da-riattivare` solo la prima volta; al primo handshake 2.0.0 acquisiscono la ricevuta e poi si riattivano in automatico.
- **Suono notifiche su mobile**: il checkbox «Suono notifiche» è dedicato al desktop/PC (su Tauri mobile i suoni sono gestiti dal sistema operativo tramite il canale di notifica nativo).
- **Limiti resize sidebar**: `min 240px`, `max min(520px, 45vw)`, default `340px`, doppio clic / tasto `Home` per ripristinare.
- **Limiti e semantica Gruppi**: max `16` Gruppi attivi per sessione, max `32` Membri e `32` Inviti pendenti per Gruppo, nome `3–32` caratteri, solo testo nella `2.0.0` (niente Album nei Gruppi), cronologia salvata cifrata in locale. Lista membri coerente col modello senza DB: il Creatore traccia in locale `Aggiunti` e `In attesa` con presenza live; i Membri vedono i presenti online + i membri osservati sul proprio dispositivo.
- **Monitoring K3s**: incluso `kube-state-metrics` (~64 MiB RAM, RBAC read-only) oltre a VictoriaMetrics, `node-exporter` e Grafana per avere restart pod e % rispetto ai limits reali nella Dashboard 2; esposizione Grafana via sidecar Tailscale con `TS_SERVE_CONFIG` (HTTPS privato sulla tailnet, zero Ingress pubblico) + guida in `deploy/monitoring/README.md`.

## 7. Cosa è lasciato al piano implementativo

- Dettaglio di organizzazione dei file/slice Redux (`gruppiSlice.ts`, listener, nuovi adapter in `infrastructure/`), nomi precisi delle struct Rust interne e delle metriche ausiliarie.
- Parametri acustici esatti (frequenze/inviluppo) del chime Web Audio per ottenere un "bling" piacevole e non invasivo.
- Layout interno dettagliato dei pannelli JSON delle due dashboard Grafana.

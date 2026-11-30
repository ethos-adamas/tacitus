# Tacitus 2.1.0 — Risposte a Messaggi, Reazioni Emoji Adattive e Fix Mobile UX

## 1. Intento e Motivazione

Dopo il rilascio di Tacitus 2.0.0 su iPhone PWA, l'uso quotidiano da mobile e desktop ha evidenziato tre attriti concreti e una funzionalità essenziale di messaggistica:

1. **Tastiera mobile che nasconde l'ultimo messaggio**: toccando il campo «Scrivi un messaggio», la tastiera virtuale riduce l'altezza visibile della chat senza spostare lo scroll in fondo, lasciando l'ultimo messaggio (a cui si vuole rispondere) fuori schermo sotto la barra di scrittura.
2. **Zoom / dezoom indesiderato su mobile**:
   - iOS Safari attiva lo zoom automatico quando si toccano `<input>`, `<select>` o la ricerca emoji con `font-size < 16px` (oggi `label { font-size: 14px }` + `input, select { font: inherit }` nei temi chiaro/scuro, e la ricerca interna di `emoji-picker-element`).
   - È possibile pizzicare (pinch-to-zoom / zoom-out) sull'intera PWA mobile, riducendo l'applicazione in un angolo dello schermo perché `AuthenticatedApplication` tratta il restringimento di `visualViewport.height` dovuto allo zoom come apertura della tastiera.
3. **Selezione testo invisibile sui propri messaggi**: in `frontend/src/index.css` la regola `::selection { color: var(--text); background: var(--outgoing); }` coincide esattamente con lo sfondo (`var(--outgoing)`) e il testo (`var(--text)`) delle proprie bolle, rendendo impossibile vedere cosa si sta evidenziando.
4. **Risposta a un messaggio specifico + Reazioni emoji (stile Telegram)**:
   - Su **desktop**, click col tasto destro su qualsiasi messaggio (proprio o altrui, sia in chat 1-a-1 che nei gruppi) apre un menu compatto con barra di 6 emoji rapide + espansione picker completo + unica azione **Rispondi**.
   - Su **mobile**, pressione prolungata (long-press) su un messaggio oscura/sfoca lo sfondo della chat isolando la bolla selezionata, con sopra la pillola delle 6 emoji rapide + espansione picker e sotto il menu compatto con solo **Rispondi**.
   - Le 6 emoji rapide partono da un set generico e si adattano automaticamente nel tempo mostrando le emoji più usate dall'utente come reazione.
5. **Aggiornamento automatico alla nuova versione**: essendo un'app usata da un gruppo ristretto come PWA, ogni volta che viene rilasciata una nuova versione del frontend l'app deve accorgersene automaticamente e ricaricarsi per allineare subito tutti i client (evitando client bloccati su versioni vecchie).
6. **Rilascio `2.1.0`**: aggiornamento versioni del workspace, aggiornamento `CHANGELOG.md` e pubblicazione della release GitHub `2.1.0`.

---

## 2. Obiettivi, Non-Obiettivi e Anti-Obiettivi

### Obiettivi
- **Mobile scroll-to-bottom affidabile**: all'apertura della tastiera o al focus del composer (sia 1-a-1 che gruppi), la cronologia scorre automaticamente all'ultimo messaggio in fondo.
- **Zero zoom involontario su mobile**: disabilitare pinch-zoom, double-tap zoom e auto-zoom iOS su input/select/search in tutta l'app mobile, mantenendo intatto il pinch-to-zoom **solo** nel visualizzatore foto (`PhotoViewer`).
- **Selezione testo leggibile ovunque**: contrasto netto per `::selection` su bolle in uscita, bolle in entrata, banner e input in tutti e tre i temi (`light`, `dark`, `retro`).
- **Risposte citate E2EE** in chat 1-a-1 e nei gruppi (supporto testo e album foto come target della risposta), sia online che con coda offline 7 giorni.
- **Reazioni emoji E2EE** in chat 1-a-1 e nei gruppi, con regola **1 reazione per persona per messaggio** (cliccare/toccare la stessa emoji la rimuove; sceglierne un'altra la sostituisce), sincronizzate anche tramite coda offline 7 giorni, con **notifica locale + incremento badge non letti + pulsante flottante in chat** per saltare direttamente al messaggio che ha ricevuto la reazione.
- **Foto e album anche nei gruppi**: invio, ricezione, galleria e visualizzatore foto a schermo intero disponibili anche nelle chat di gruppo tramite Sender Keys (`CONTENT_VERSION = 2`), con pieno supporto a risposte e reazioni sugli album di gruppo.
- **Top-6 emoji adattive per frequenza**: 6 emoji predefinite all'inizio (`👍`, `❤️`, `😂`, `😮`, `😢`, `🙏`), aggiornate dinamicamente in base alla frequenza d'uso locale dell'utente e azzerate da «Cancella dati locali».
- **Menu contestuale minimale stile Telegram**: solo barra reazioni + azione **Rispondi** (su mobile con backdrop blur/scrim che isola il messaggio; su desktop popover leggero al cursore).
- **Auto-refresh su nuova versione**: rilevamento automatico di una nuova build pubblicata (`/version.json`) con ricaricamento automatico dell'app (e protezione anti-loop).
- **Zero modifiche al backend relay**: il server resta completamente cieco ai contenuti, alle risposte, alle reazioni e alle foto di gruppo.

### Non-Obiettivi
- Nessuna azione extra nel menu contestuale (niente *Copia*, *Fissa*, *Inoltra*, *Elimina*, *Seleziona*, *Segnala*).
- Nessuna reazione multipla simultanea dallo stesso utente sullo stesso messaggio.
- Nessuna negoziazione di compatibilità verso client fermi alla `2.0.0` per risposte/reazioni/foto di gruppo (si assume aggiornamento uniforme alla `2.1.0`, garantito dal nuovo auto-refresh).
- Nessuna modifica allo schema o agli endpoint del backend relay (`backend/src/`).
- Nessuna migrazione retroattiva degli ID dei messaggi già scambiati prima della 2.1.0 (gestiti con fallback pulito lato UI).

### Anti-Obiettivi (cosa renderebbe il risultato un fallimento)
- Rompere il pinch-to-zoom nel `PhotoViewer` durante il fix anti-zoom mobile.
- Triggerare il menu long-press mobile mentre l'utente sta semplicemente scorrendo la chat (scroll verticale) o far collidere il long-press con la selezione nativa iOS/Android.
- Causare loop infiniti di reload durante il controllo nuova versione (es. in caso di cache browser bloccata o offline).
- Saturare la coda offline (200 messaggi per destinatario) con un singolo album di gruppo non limitato.
- Esporre metadati di risposte, reazioni o foto in chiaro al backend relay.

---

## 3. Vincoli Tecnici e di Architettura

- **Zero-knowledge relay**: risposte e reazioni viaggiano esclusivamente dentro il ciphertext E2EE esistente (`chat.message` 1-a-1 e `group.message` gruppi).
- **Frontend `AGENTS.md`**:
  - Funzioni e componenti React dichiarati come `const name = () => {}`.
  - Handler JSX sempre nominati (nessuna funzione inline nelle prop evento).
  - HTML/markup solo nei componenti dentro `frontend/src/ui/`.
  - Test nel `__test__/` del modulo proprietario in formato Given / When / Then.
  - Nessun modulo generico `utils`, `common`, `constants`: ogni logica resta nel dominio o adattatore proprietario.
  - Validazione input non fidati una sola volta al boundary dell'adattatore (payload cifrati decodificati e snapshot persistiti).
  - Stato applicativo serializzabile in Redux; timer long-press, listener DOM e chiavi crittografiche fuori da Redux.
- **Persistenza cifrata locale**: `localPersistence.ts` (`tacitus-v3`) valida in modo rigoroso ogni campo di `Messaggio` e `MessaggioGruppo` al caricamento; i nuovi campi opzionali (`rispostaA`, `reazioni`) devono essere retrocompatibili con gli snapshot `2.0.0` già salvati sul dispositivo dell'utente.
- **Compatibilità di versione**: le versioni nei manifest (`frontend/package.json`, `protocol/Cargo.toml`, `backend/Cargo.toml`, `frontend/src-tauri/Cargo.toml`) vengono allineate a `2.1.0`.

---

## 4. Approcci Valutati e Scelta

| Approccio | Descrizione | Pro | Contro | Esito |
|---|---|---|---|---|
| **1. Estensione `CONTENT_VERSION` + `message_id` allineato in `protocol/`** | `PeerSession` e `GroupSenderKey` accettano un `message_id` canonico (16 byte già presenti nel wire format) o lo restituiscono al mittente; `GroupSenderKey` espone `encrypt_content` (`CONTENT_VERSION = 2`) come già fa `PeerSession`. Risposte (`chat.reply`) e reazioni (`chat.reaction`) viaggiano come payload JSON cifrati dentro `CONTENT_VERSION`. | Zero modifiche al backend; compatibile con coda offline 7 giorni e gruppi; separazione netta tra testo (`VERSION=1`) e contenuti strutturati (`CONTENT_VERSION=2`); retrocompatibile sul wire. | Richiede una piccola aggiunta al crate Rust/WASM (`protocol/`). | **Scelto dall'utente** |
| **2. JSON prefissato dentro `encrypt(text)` (senza toccare Rust)** | Incapsulare metadati dentro il testo normale. | Non tocca `protocol/`. | Fragile (collisioni col testo utente), i client 2.0.0 vedrebbero JSON grezzo in chat, non allinea i `message_id` reali. | Scartato |
| **3. Frame dedicati sul backend relay** | Aggiungere nuovi tipi di frame WebSocket sul server. | Semplicità lato client. | Viola il modello zero-knowledge esponendo al server chi risponde/reagisce a quale messaggio. | Scartato |

---

## 5. Specifica Dettagliata

### 5.1 Protocollo Crittografico (`protocol/` + `frontend/src/infrastructure/secure-session/`)

#### Allineamento `message_id` tra mittente e destinatario
Oggi `padded_plaintext(text, created_at, version)` in `protocol/src/lib.rs` genera 16 byte casuali per `message_id` (`plaintext[9..25]`) ma non li restituisce al mittente, che invece salva localmente un `crypto.randomUUID()` diverso.

- **Formato canonico `message_id`**:
  - `decode_padded_plaintext` codifica già `bytes[9..25]` con `base64url` senza padding (22 caratteri per 16 byte). Verificare la rappresentazione esatta in `decode_padded_plaintext` in `protocol/src/lib.rs` e usarla come formato canonico condiviso!
  - Aggiungere un metodo / firma che permette di cifrare con un `message_id` esplicito di 16 byte (o restituisce `{ body, message_id }` al chiamante) sia su `PeerSession` sia su `GroupSenderKey`, mantenendo intatti i metodi esistenti (`encrypt`, `encrypt_content`) per non rompere i test Rust/TS esistenti (oppure esponendo nuovi metodi dedicati `encrypt_with_id` / `encrypt_content_with_id` o `encrypt_message` / `encrypt_content_message` che restituiscono un oggetto JSON/struct `{ body, message_id }`).
  - **Scelta proposta (call del progettista)**: aggiungere su `PeerSession` e `GroupSenderKey`:
    - `encrypt_with_id(text, created_at, message_id_b64)` e `encrypt_content_with_id(content, created_at, message_id_b64)` (dove `message_id_b64` è il base64url di 16 byte random generati dal client, oppure un helper `generate_message_id()` / `crypto.getRandomValues(new Uint8Array(16))` codificato in base64url), più `GroupSenderKey::encrypt_content(content, created_at)` per parità con `PeerSession`.
    - Aggiornare `decrypt_group_payload()` in `protocol/src/groups.rs` (che nella `2.0.0` rifiutava `message.content.is_some()` con `"invalid group message version"`) affinché accetti sia `VERSION` (testo) sia `CONTENT_VERSION` (contenuti strutturati `chat.reply` e `chat.reaction`).
    - In alternativa, se `decode_padded_plaintext` formatta `message_id` come hex o UUID o base64url, il builder deve usare **esattamente** la stessa codifica usata da `decode_padded_plaintext` così che il `messageId` salvato dal mittente sia bit-per-bit identico a `DecryptedMessage.message_id` decifrato dal destinatario.
  - Per i **messaggi di testo normali senza risposta**: continuano a usare `VERSION = 1` (`encrypt_with_id`), restando 100% leggibili anche da client 2.0.0.
  - Per i **messaggi album foto**: condividono già `transfer.id` tra mittente e destinatario, quindi sono già referenziabili da risposte e reazioni senza cambiare il protocollo album.

#### Nuovi payload cifrati (`CONTENT_VERSION = 2`)
Validati una sola volta al boundary di ricezione (un modulo parser dedicato nel layer applicativo/infrastrutturale di messaggistica, sia per 1-a-1 che per gruppi):

1. **Messaggio con risposta (`chat.reply`)**:
   ```json
   {
     "type": "chat.reply",
     "text": "testo della risposta (1..=4000 caratteri, trimmed non vuoto)",
     "replyTo": {
       "messageId": "<id messaggio target, 1..=64 char non vuoto>",
       "senderId": "<TacitusId opzionale del mittente originale>",
       "excerpt": "<anteprima testuale troncata lato mittente, 0..=160 char>"
     }
   }
   ```
   - `replyTo.excerpt` è generato dal mittente: primi 120 caratteri normalizzati su una riga del testo del messaggio citato (o `"Foto"` / `"Album (N foto)"` se il target è un album foto). Garantisce che la citazione sia sempre leggibile anche se il destinatario non ha più quel messaggio in cronologia o se il messaggio era pre-2.1.0.
   - `replyTo.senderId` (opzionale ma sempre inviato): `TacitusId` del mittente del messaggio originale, utile nei gruppi (e in 1-a-1) per mostrare il nome corretto dell'autore citato (`"Tu"` se coincide con l'identità locale, altrimenti nickname del contatto/membro).
   - Il `message_id` della risposta stessa è il `message_id` del frame cifrato (`encrypt_content_with_id`), così è possibile rispondere o reagire anche a una risposta!
   - **Notifiche e non letti**: una `chat.reply` è a tutti gli effetti un nuovo messaggio di chat → incrementa `nonLetti` se la chat non è attiva e invia la notifica locale (salvo durante `drainingOfflineQueue`).

2. **Reazione emoji (`chat.reaction`)**:
   ```json
   {
     "type": "chat.reaction",
     "targetMessageId": "<id messaggio target, 1..=64 char non vuoto>",
     "emoji": "❤️"
   }
   ```
   oppure rimozione reazione:
   ```json
   {
     "type": "chat.reaction",
     "targetMessageId": "<id messaggio target, 1..=64 char non vuoto>",
     "emoji": null
   }
   ```
   - Validazione `emoji` al boundary: `null` oppure stringa non vuota di lunghezza ≤ 32 code unit (sufficiente per emoji ZWJ + modificatori skin tone, priva di caratteri di controllo `\p{Cc}`).
   - **Semantica 1 reazione per persona per messaggio**:
     - Ogni messaggio mantiene `reazioni?: Record<TacitusId, string>` (mappa `autoreId -> emoji`).
     - Quando arriva `chat.reaction` da `mittenteId` per `targetMessageId`:
       - Se `targetMessageId` non esiste nella cronologia locale (es. messaggio pre-2.1.0 con ID diverso o cronologia cancellata): ignorare silenziosamente senza errore (`dispatch(statoCrittograficoAggiornato())` per persistere l'avanzamento del ratchet!).
       - Se `emoji === null`: rimuovere la chiave `mittenteId` da `messaggio.reazioni` (e rimuovere la proprietà se resta vuota).
       - Se `emoji` è stringa valida: impostare `messaggio.reazioni[mittenteId] = emoji` (aggiunge o sostituisce la precedente reazione di quel mittente).
   - **Notifiche, non letti e pulsante salto alla reazione (confermato dall'utente)**:
     - Quando arriva una `chat.reaction` con `emoji !== null` riferita a un messaggio presente in cronologia:
       - Se la conversazione/gruppo non è attiva, incrementa `nonLetti += 1`.
       - Accoda `targetMessageId` in `reazioniNonLette: string[]` della conversazione/gruppo (deduplicato, mantenendo l'ordine di arrivo) così l'utente può sempre risalire a quale messaggio ha ricevuto la reazione tramite il pulsante flottante in chat.
       - Se `!drainingOfflineQueue`, emette la notifica locale (`notificaMessaggioRichiesta` / `notificaGruppoRichiesta`).
     - La rimozione di una reazione (`emoji === null`) o una reazione su messaggio non trovato in cronologia **non** incrementa `nonLetti`, **non** accoda in `reazioniNonLette` e **non** invia notifiche (persiste comunque lo stato crittografico).
   - **Rollback ottimistico su errore relay**: se il relay restituisce errore (`erroreMessaggioRelayRicevuto` / `erroreMessaggioGruppoRelayRicevuto`) su una reazione inviata, ripristinare la reazione precedente del mittente locale; se fallisce una `chat.reply`, rimuovere il messaggio e ripristinare bozza + stato `rispostaInCorso`.

3. **Album foto nei gruppi (`group.album.*` su `CONTENT_VERSION = 2`)**:
   - Riutilizza l'encoder statico WebP (`prepareImages` + `validateWebP`, max 10 foto, `CHUNK_BYTES = 18_000`) e lo storage cifrato `ASSET_STORE` in IndexedDB (`saveAlbum` / `loadAlbum` / `deleteContactAlbums` generalizzato per `TacitusId | GroupId`).
   - Trasferimento broadcast cifrato con Sender Keys (`group.message.send`, zero handshake per-membro):
     - `{ type: "group.album.start", id: "<UUIDv4>", sizes: number[] }` (1..10 immagini, ciascuna 12..5 MiB, cap totale a **160 chunk** ≈ 2.8 MiB compressi WebP per album così da non saturare mai la coda offline da 200 frame dei membri temporaneamente offline).
     - `{ type: "group.album.chunk", id: "<UUIDv4>", index: number, offset: number, data: "<base64url>" }` — il mittente attende la conferma relay (`messaggioGruppoConfermatoRelay`) tra un chunk e il successivo per backpressure pulita.
     - `{ type: "group.album.cancel", id: "<UUIDv4>" }` in caso di errore o interruzione lato mittente.
   - Lato ricezione:
     - Rispetta la preferenza globale `album.preferenze.abilitate` (se disattivata nelle impostazioni, ignora i frame pur avanzando la Sender Key).
     - Riassembla in memoria per chiave `(groupId, fromId, albumId)` con timeout 60s; al completamento valida ogni WebP, salva in `ASSET_STORE`, emette `messaggioGruppoRicevuto` con `id: albumId` e `album: { id: albumId, count }`, e invia `notificaGruppoRichiesta` (salvo durante `drainingOfflineQueue`).
     - Alla rimozione locale del gruppo (`gruppoEliminatoLocalmente`), elimina anche gli album associati a quel `groupId`.
   - In `GroupConversation`: abilita foto nel `MessageComposer` (`PhotoPicker`, drag-and-drop, paste, `AlbumPreview`, stato progresso), renderizza `AlbumGallery` nelle bolle gruppo e apre il lightbox `PhotoViewer` a schermo intero.

4. **Gestione messaggi `content` sconosciuti**:
   - In 1-a-1 `messaggiListeners.ts`: controllare nell'ordine `reconnect.receipt` → `chat.reply` → `chat.reaction` → `riceviAlbum`.
   - Nei gruppi `gruppiListeners.ts`: controllare nell'ordine `chat.reply` → `chat.reaction` → `group.album.*`.

---

### 5.2 Modello di Dominio, Stato Redux e Persistenza

#### Dominio (`frontend/src/domain/messaggi.ts` e `gruppi.ts`)
- Tipo condiviso per citazione:
  ```ts
  export type RiferimentoRisposta = {
    messageId: string;
    senderId?: TacitusId;
    excerpt: string;
  };
  ```
- `Messaggio` (1-a-1) aggiunge `rispostaA?: RiferimentoRisposta` e `reazioni?: Record<TacitusId, string>`.
- `MessaggioGruppo` (gruppi) aggiunge `album?: { id: string; count: number }`, `rispostaA?: RiferimentoRisposta` e `reazioni?: Record<TacitusId, string>`.
- `Conversazione` e `Gruppo` aggiungono:
  - `rispostaInCorso?: RiferimentoRisposta;` (stato UI in Redux per conversazione/gruppo, azzerato all'invio o annullamento, non necessario su disco).
  - `reazioniNonLette?: string[];` (coda ordinata di `messageId` con nuove reazioni non ancora visitate tramite il pulsante flottante in chat; persistita nello snapshot locale così sopravvive all'auto-refresh).

#### Persistenza locale (`frontend/src/infrastructure/persistence/localPersistence.ts`)
- Aggiornare `parseMessage` e `parseGroupMessage` per accettare opzionalmente `rispostaA` e `reazioni` validandoli rigorosamente:
  - Se assenti (snapshot 2.0.0 esistenti): caricamento valido senza migrazione distruttiva.
  - Se presenti: validare tipi, lunghezze (`messageId` 1..64, `excerpt` 0..160, `senderId` tramite `parseTacitusId` se presente, chiavi `reazioni` tramite `parseTacitusId`, valori emoji validi).
- Persistenza frequenza emoji reazioni:
  - Modulo dedicato nel proprio dominio/adattatore (es. `frontend/src/infrastructure/emoji/reactionFrequency.ts`), salvato in `localStorage` sotto chiave dedicata `tacitus.reaction-emoji-frequency` (JSON `{ [emoji: string]: number }`, validato al caricamento, fallback sicuro su oggetto vuoto se corrotto).
  - Esportare la costante della chiave e rimuoverla esplicitamente in `clearLocalData()` in `localPersistence.ts` (oltre a `localStorage.clear()`).
  - **Algoritmo top-6 emoji rapide**:
    - Default iniziale fisso (6 emoji): `['👍', '❤️', '😂', '😮', '😢', '🙏']`.
    - Ogni volta che l'utente **aggiunge o cambia** una reazione con un'emoji `E` (non quando la rimuove), incrementa il contatore `counts[E] = (counts[E] ?? 0) + 1` (con cap di voci tracciate es. max 100 emoji per non crescere all'infinito).
    - Calcolo barra rapida (6 slot): ordina tutte le emoji con `count > 0` per `count` decrescente (a parità, ordine recente o ordine default), prende fino a 6, e completa gli slot rimanenti (se < 6) con le emoji default non ancora incluse, preservando l'ordine naturale.

---

### 5.3 Esperienza Utente — Menu Contestuale, Risposte e Reazioni

#### Attivazione del menu (Desktop vs Mobile)
- **Desktop (`contextmenu`)**:
  - Click col tasto destro su una bolla messaggio (propria o ricevuta, sia testo che album) previene il menu nativo del browser e apre il menu contestuale compatto ancorato vicino al puntatore (clamped dentro la viewport per non uscire mai dai bordi).
  - Se l'utente ha del testo attualmente selezionato dentro la bolla (`window.getSelection()?.toString()`), **call del progettista**: in quel caso si può decidere se lasciare comunque il menu Tacitus o il menu nativo — per soddisfare letteralmente la richiesta dell'utente (*«fare tasto destro ad un messaggio sia mio che dell'altra persona per poter rispondere»*), il tasto destro sulla bolla apre il menu Tacitus quando non c'è selezione di testo attiva; se c'è testo evidenziato, lascia il menu nativo del browser per poter copiare! (Comodo e intuitivo.)
- **Mobile (Long-press touch — comportamento identico a Telegram iOS)**:
  - Sui dispositivi touch (`@media (pointer: coarse)`), sulle bolle in lista chat si imposta `user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;` così la pressione prolungata non fa mai scattare le maniglie di selezione o il menu nativo iOS/Android.
  - Pressione prolungata (~420 ms) con `pointerdown` (solo `pointerType === 'touch'`) su una bolla messaggio.
  - **Protezione anti-falsi-positivi**: se il dito si muove di più di `10px` (es. durante lo scroll della chat), il timer si annulla immediatamente.
  - Quando scatta il long-press:
    - Feedback aptico leggero se supportato (`navigator.vibrate?.(10)`).
    - Apre l'**overlay fullscreen stile Telegram**:
      - Backdrop con sfondo oscurato + blur (`background: var(--backdrop); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);`).
      - Al centro/posizione della bolla, la **copia/anteprima isolata e nitida del messaggio selezionato** (con eventuale mittente e ora). **Dentro questo overlay la bolla isolata ha `user-select: text; -webkit-user-select: text;`** così da mobile è comunque possibile selezionare e copiare il testo del messaggio (con il nuovo `::selection` ad alto contrasto) senza dover aggiungere voci extra al menu!
      - **Sopra la bolla**: pillola arrotondata galleggiante con le **6 emoji più usate** + pulsante chevron `⌄` che apre il picker completo (`EmojiPicker` già esistente). L'eventuale emoji già selezionata dall'utente su quel messaggio è visivamente evidenziata nella pillola.
      - **Sotto la bolla**: card compatta con una sola voce: icona freccia risposta + **«Rispondi»**.
      - Tocco sul backdrop o tasto `Escape` chiude l'overlay.
- **Disabilitazione in sola lettura / offline non capace**:
  - Se non è possibile inviare messaggi nella chat (es. gruppo `rimosso` / `eliminato`, sessione non pronta, offline senza `offlineCapable`, relazione non attiva), il menu contestuale non si apre (nessuna azione possibile).

#### Composizione della risposta (`MessageComposer`)
- Quando l'utente sceglie **Rispondi**:
  - Imposta `rispostaInCorso` nello store della conversazione/gruppo attivo.
  - Porta automaticamente il focus sulla textarea del composer (così su desktop e mobile si può subito digitare) e scorre la chat se necessario.
  - Sopra la pillola del composer appare una **barra di anteprima risposta** compatta:
    - Barra verticale colorata con il colore campo (`--field` o `--action`).
    - Intestazione: `Rispondi a <Nickname>` (oppure `Rispondi a te stesso`).
    - Anteprima su 1 riga con ellissi (`excerpt`, es. testo citato o `Foto` / `Album (N foto)`).
    - Bottone `×` (`aria-label="Annulla risposta"`) + scorciatoia `Escape` nella textarea per annullare la risposta.
  - All'invio: spedisce il frame `chat.reply` (e azzera `rispostaInCorso` e `bozza`).

#### Visualizzazione nella bolla messaggio
- **Citazione risposta (in cima alla bolla)**:
  - Blocco cliccabile (`<button type="button" className="reply-quote">`) con bordo sinistro colorato, nome autore originale e anteprima troncata a 1–2 righe.
  - Al click/tap sulla citazione: se il messaggio target esiste nella cronologia corrente, scorre fluidamente fino a quel messaggio (`scrollIntoView({ behavior: 'smooth', block: 'center' })`) e applica una breve evidenziazione animata (`1.2s`) sulla bolla target.
- **Badge reazioni (sotto la bolla)**:
  - Raggruppa `messaggio.reazioni` per emoji: mostra pillole compatte es. `👍` (se 1) oppure `👍 2` (se ≥ 2 nei gruppi o entrambi in 1-a-1).
  - La pillola che include la propria reazione ha uno stile attivo/evidenziato (`aria-pressed="true"`).
  - Cliccare/toccare una pillola fa toggle immediato della propria reazione su quell'emoji (se già mia la toglie, altrimenti la imposta/sostituisce) — disabilitato se la chat è in sola lettura o offline non capace.
- **Pulsante flottante in chat per risalire alle reazioni**:
  - Quando `reazioniNonLette.length > 0` nella conversazione o gruppo aperto, mostra nell'angolo in basso a destra sopra il composer un pulsante circolare compatto (`aria-label="Vai al messaggio con nuova reazione"`) con icona cuore/reazione e contatore (`reazioniNonLette.length`).
  - Al click/tap scorre fluidamente al primo `messageId` in coda, evidenzia brevemente la bolla target (`1.2s`) e lo rimuove da `reazioniNonLette` (se quel messaggio non esiste più, lo scarta e passa al successivo).

---

### 5.4 Fix Mobile UX & Highlight

#### Fix 1 — Scroll automatico all'ultimo messaggio all'apertura tastiera mobile
- **Causa attuale**: `Conversation.tsx` e `GroupConversation.tsx` hanno solo `useEffect(() => { history.scrollTop = history.scrollHeight; }, [messaggi])`. Quando si tocca il composer su mobile e la tastiera si apre, `.messages` riduce la propria `clientHeight` ma `scrollTop` rimane quello precedente, spingendo gli ultimi messaggi sotto il bordo inferiore.
- **Soluzione**:
  - Aggiungere un hook condiviso (es. `useScrollToBottomOnKeyboard` nel layer UI conversazione) collegato al contenitore `.messages` e al focus del composer:
    1. Quando la textarea del composer riceve `focus` (su mobile), portare lo scroll all'ultimo messaggio in fondo (`scrollTop = scrollHeight`) sia subito sia nel `requestAnimationFrame` successivo.
    2. Osservare il ridimensionamento del contenitore `.messages` tramite `ResizeObserver` e gli eventi `window.visualViewport` (`resize`): quando l'altezza del contenitore `.messages` **diminuisce** (apertura tastiera) e il focus è dentro il composer (o l'utente era vicino al fondo, entro es. `80px`), aggiornare `history.scrollTop = history.scrollHeight`.
  - Questo garantisce che sia su iOS Safari PWA (dove `visualViewport` si riduce gradualmente durante l'animazione tastiera) sia su Android Chrome (`interactive-widget=resizes-content`), l'ultimo messaggio resti sempre ben visibile subito sopra il composer.

#### Fix 2 — Blocco zoom / dezoom mobile e fix auto-zoom iOS sugli input
- **Cause identificate**:
  1. `frontend/index.html`: `<meta name="viewport">` non ha `maximum-scale=1.0, user-scalable=no`.
  2. `frontend/src/index.css`: `label { font-size: calc(14px * var(--ui)); }` viene ereditato da `<input>` e `<select>` (`font: inherit`), risultando `14px` (< `16px`) nei temi chiaro/scuro e attivando l'auto-zoom iOS Safari al tap. Anche il campo ricerca dentro `emoji-picker` ha default `< 16px`.
  3. `AuthenticatedApplication.tsx`: il controllo `layoutHeight - viewport.height > 100` scatta anche quando `viewport.scale !== 1` (pinch-zoom), fissando `.app-shell` a una dimensione ridotta.
  4. iOS Safari ignora `user-scalable=no` sui gesti `gesturestart`/`gesturechange` se non bloccati esplicitamente.
- **Soluzione completa a 4 livelli**:
  1. **Viewport meta (`frontend/index.html`)**: aggiungere `maximum-scale=1.0, user-scalable=no`.
  2. **Font minimo `16px` su tutti i controlli form (`frontend/src/index.css`)**:
     - Su `@media (max-width: 720px)` (o globalmente per `input, textarea, select`): forzare `font-size: max(16px, 1rem)` (rispettando `--ui` nel tema rétro dove `16px * 1.3` è già > 16px) così nessun `<input>`, `<textarea>` o `<select>` scenda mai sotto `16px`.
     - Su `.emoji-picker-panel emoji-picker` (e sul picker reazioni): impostare `--input-font-size: 16px`.
  3. **Blocco gesti pinch-zoom fuori da `PhotoViewer`**:
     - CSS: `touch-action: manipulation` su `html, body, .app-shell` su mobile (lasciando `.photo-viewer-zoom-area { touch-action: none; }` intatto per `react-zoom-pan-pinch`).
     - JS (in `AuthenticatedApplication.tsx` / root): listener `gesturestart` / `gesturechange` (non-passive) che chiamano `event.preventDefault()` quando `!(event.target instanceof Element && event.target.closest('.photo-viewer'))`.
  4. **Guardia `viewport.scale` in `AuthenticatedApplication.tsx`**:
     - Considerare `keyboardOpen` vero solo se `Math.abs((viewport.scale ?? 1) - 1) < 0.05 && layoutHeight - viewport.height > 100`. Se `viewport.scale` dovesse comunque discostarsi, non rimpicciolire mai `.app-shell`!

#### Fix 3 — Evidenziazione testo (`::selection`) visibile nei propri messaggi
- **Causa attuale**: in `frontend/src/index.css` riga 154: `::selection { color: var(--text); background: var(--outgoing); }`, identico allo sfondo di `.message.outgoing p`.
- **Soluzione**:
  - Introdurre token semantici dedicati `--selection-bg` e `--selection-ink` nei tre temi:
    - **Light**: `--selection-bg: #2f5aa8; --selection-ink: #ffffff;` (blu focus ad alto contrasto su entrambi gli sfondi `#dce5ee` e `#eeece6`, contrasto > 6:1).
    - **Dark**: `--selection-bg: #8fb0f0; --selection-ink: #111110;` (azzurro chiaro ad alto contrasto su `#22344a` e `#2a2a27`, contrasto > 8:1).
    - **Retro**: `--selection-bg: #ffb000; --selection-ink: #140e00;` (ambra terminale ad alto contrasto su `#133a1f` e `#0f1c13`, contrasto > 9:1).
  - Applicare `::selection { color: var(--selection-ink); background: var(--selection-bg); }`.

---

### 5.5 Aggiornamento Automatico Nuova Versione (`version.json` + Auto-Refresh)

Per garantire che tutti gli utenti PWA eseguano sempre l'ultima build pubblicata senza rimanere bloccati su versioni precedenti in cache:

- **Generazione manifest di build (`frontend/vite.config.ts`)**:
  - In fase di build, un piccolo plugin Vite calcola un identificatore univoco di build (`buildId`, es. `${packageJson.version}-${Date.now()}` o hash deterministico in dev), lo inietta come costante globale (`__APP_BUILD_ID__`) nel bundle e genera `dist/version.json` con `{ "version": "<packageJson.version>", "buildId": "<buildId>" }`.
- **Nessuna cache su `/version.json` e `/index.html` (`frontend/nginx.conf`)**:
  - Aggiungere `location = /version.json` e `location = /index.html` con `Cache-Control: no-store, no-cache, must-revalidate` (mantenendo invariati tutti gli header di sicurezza CSP/XFO/Referrer/Permissions-Policy).
- **Controllo client e auto-refresh (`frontend/src/infrastructure/version/appVersionCheck.ts`)**:
  - Attivo solo nel browser/PWA (disattivo in Tauri nativo e in dev mode).
  - Esegue `fetch('/version.json', { cache: 'no-store' })`:
    1. All'avvio dell'app;
    2. Ogni volta che l'app torna in primo piano (`visibilitychange` → `'visible'`) o torna la rete (`online`);
    3. Periodicamente ogni 5 minuti finché la pagina è visibile.
  - Valida la risposta JSON (`version` e `buildId` stringhe non vuote); errori di rete o risposte non-200 vengono ignorati silenziosamente.
  - Se `remote.buildId !== currentBuildId`:
    - Controlla una guardia in `sessionStorage` (`tacitus.reload-target-build`):
      - **Caso normale (99.9%)**: salva `remote.buildId` in `sessionStorage` ed esegue subito `window.location.reload()` (la cronologia e l'eventuale bozza sono già salvate in IndexedDB).
      - **Fallback anti-loop**: se `sessionStorage` indica che si è già tentato il reload per lo stesso `remote.buildId` (es. cache browser ostinata), **non** entra in loop ma mostra una schermata/modale bloccante *«Nuova versione disponibile»* con pulsante *«Aggiorna ora»* che forza un ricaricamento cache-busting (`window.location.replace(...)`).

---

### 5.6 Rilascio `2.1.0` e `CHANGELOG.md`

- Aggiornare la versione a `2.1.0` in `frontend/package.json`, `protocol/Cargo.toml`, `backend/Cargo.toml`, `frontend/src-tauri/Cargo.toml` (e relativi lockfile).
- Aggiungere la sezione `## 2.1.0` in cima a `CHANGELOG.md` con lo stesso tono semplice e orientato a chi usa l'app ogni giorno:
  - Risposte dirette ai singoli messaggi (in chat singole e gruppi, con citazione cliccabile).
  - Reazioni emoji rapide sui messaggi (tasto destro su computer, pressione prolungata con sfondo sfocato su telefono, barra rapida che impara le 6 emoji più usate + picker completo).
  - Aggiornamento automatico dell'app quando è disponibile una nuova versione.
  - Miglioramenti su smartphone: scorrimento automatico all'ultimo messaggio quando si apre la tastiera e blocco dello zoom/dezoom accidentale (incluso lo zoom automatico sugli input su iPhone).
  - Evidenziazione del testo finalmente visibile anche quando selezioni parole nei tuoi messaggi.
- Dopo verifica completa (test Rust, unit/component Vitest, lint, format, typecheck, Playwright E2E) e deploy CI su K3s:
  - Creare e pushare tag annotato `2.1.0` (`Daniele <daniele+dev@ferroli.ovh>`).
  - Pubblicare GitHub Release `2.1.0` (`--title "2.1.0" --latest`).

---

## 6. Decisioni Prese dal Progettista (verificate e approvate)

1. **Reazioni con notifica, non letti e salto rapido (confermato dall'utente)**: ricevere una reazione (`emoji !== null`) invia notifica, incrementa il badge non letti se la chat non è aperta e accoda il messaggio nel pulsante flottante in chat per saltarci subito.
2. **Foto e album anche nei gruppi (richiesto dall'utente)**: invio, ricezione, galleria e visualizzatore foto funzionano anche nei gruppi tramite Sender Keys, con limite di 160 chunk per album (≈ 2.8 MiB compressi WebP) per proteggere la coda offline da 200 frame.
3. **Tasto destro desktop con testo selezionato**: se l'utente ha del testo evidenziato dentro un messaggio e fa tasto destro, lasciamo il menu nativo del browser (per *Copia*); senza selezione di testo attiva, apre il menu contestuale Tacitus (6 emoji + *Rispondi*).
4. **Messaggi pre-2.1.0**: rispondere a un vecchio messaggio mostra comunque la citazione (grazie all'estratto nel payload); reagire a un vecchio messaggio con ID non allineato viene ignorato silenziosamente lato destinatario senza errori.
5. **Persistenza bozza risposta**: `rispostaInCorso` vive nello stato Redux per conversazione/gruppo durante la sessione (non persistita su IndexedDB); `reazioniNonLette` invece è persistita nello snapshot cifrato così sopravvive all'auto-refresh.
6. **Auto-refresh con fallback anti-loop**: quando `/version.json` espone una nuova build, l'app ricarica automaticamente; se la stessa build fallisse a caricarsi una seconda volta, evita il loop mostrando una schermata bloccante con pulsante *Aggiorna ora*.

---

## 7. Ciò che Resta al Builder

- Scelta puntuale della firma WASM/Rust per `encrypt_with_id` / `encrypt_content_with_id` in `protocol/` in coerenza con la codifica `message_id` già usata da `decode_padded_plaintext`.
- Struttura interna dei componenti UI del menu contestuale (es. `MessageContextMenu.tsx` / `MessageReactions.tsx` / `ReplyQuote.tsx` / `ReplyBanner.tsx`), animazione di evidenziazione al salto sulla citazione e clamp del posizionamento viewport.
- Dettagli implementativi dei test unitari (Rust + Vitest Given/When/Then) ed E2E Playwright (desktop right-click + mobile viewport/long-press + scroll + selection CSS).

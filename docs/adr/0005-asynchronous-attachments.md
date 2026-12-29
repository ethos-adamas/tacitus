# ADR-0005 — Allegati asincroni e ripresa dei trasferimenti

## Stato

Accettata il 29 dicembre 2026.

## Contesto

Un Album o un file suddiviso in piccoli messaggi WebSocket richiedeva che il destinatario fosse presente oppure consumava rapidamente i 200 posti della coda offline. Una perdita di connessione poteva obbligare a ricominciare. I dispositivi che aggiornano da 5.2.3 devono conservare cronologia, Contatti, chiavi e allegati locali.

## Decisione

Il client cifra ogni blocco separatamente con AES-256-GCM, chiave casuale e IV casuale da 96 bit usando Web Crypto. Il blocco occupa al massimo 1 MiB compreso il tag da 16 byte. Il digest SHA-256 del blocco cifrato identifica la risorsa per `PUT` e `GET` su `/ws/media/attachment/{digest}`, disponibile anche sotto `/api/v5/media/attachment/{digest}`. Una scrittura ripetuta dello stesso blocco è idempotente e conserva la scadenza originaria.

Dopo il caricamento il mittente invia un contenuto applicativo `chat.attachment` tramite i messaggi cifrati del wire V5. Ogni dispositivo raggiunto in privato riceve una busta con il Double Ratchet. Nel Gruppo il mittente usa la Sender Key. La busta autentica il nome, il tipo, le dimensioni, la didascalia, l'ordine dei blocchi, i digest e i parametri di decifratura. L'ID stabile dell'allegato permette di riconoscere una proposta ripetuta dopo una conferma persa.

Da Tacitus 5.4.0, in privato il destinatario autorizza il download della prima foto o del primo video, anche quando il mittente li invia come documenti. La sua app conserva la proposta cifrata mentre aspetta. L'accettazione vale per le foto e i video successivi fino alla revoca. Sticker, GIF e altri file arrivano senza richiesta e lasciano invariato il consenso. Il rifiuto blocca tutti gli allegati di quel Contatto. Le impostazioni di ricezione e i Blocchi prevalgono sui consensi precedenti. Nei Gruppi valgono anche appartenenza e revoche. Un invio preparato offline viene scartato se cambiano i membri del Gruppo.

Il campo facoltativo `kind` nei metadati cifrati del file indica `sticker`, `gif`, `video` o `document`. Accompagna il messaggio durante l'inoltro, il salvataggio e la sincronizzazione. I client verificano tipo MIME e dimensioni, poi controllano il formato binario di sticker e GIF prima di archiviarli. Gli sticker PNG o WebP possono pesare fino a 2 MiB, le GIF fino a 10 MiB. Il limite per lato delle immagini in linea è 4.096 pixel. Un documento esplicito mantiene la scheda file.

Nel ripristino delle proposte 5.3.0 il client ricalcola il consenso richiesto. Per i messaggi precedenti senza `kind` riconosce le GIF dal MIME e gli sticker dal nome `adesivo-…` con estensione PNG o WebP e MIME corrispondente. Nel trasferimento classico l'app risponde automaticamente alla proposta dei file che non richiedono consenso per permettere al mittente di inviare i blocchi. I client precedenti ignorano il nuovo campo e continuano ad applicare le proprie regole di consenso e visualizzazione.

## Persistenza e limiti

- IndexedDB resta alla versione 4. La coda locale usa la stessa cifratura e lo stesso blocco app della cronologia. Il dispositivo salva i blocchi in uscita prima di caricarli. Dopo ogni download verifica dimensioni, digest e tag, poi salva blocco e posizione in una transazione. La ripresa avviene dopo lo sblocco e `queue.drained`.
- Una transazione conserva l'allegato ricevuto, l'indice della Conversazione e il punto di ripresa. Dopo il salvataggio della cronologia l'app elimina i dati temporanei. I file grandi sono divisi anche in locale. Il lettore continua a riconoscere i file di 5.2.3 salvati interi.
- La coda locale ammette 32 trasferimenti, fino a 128 MiB di contenuti complessivi, con al massimo due trasferimenti in corso. I dati cifrati e la codifica locale richiedono spazio aggiuntivo. Un file può pesare fino a 32 MiB in privato. Un Album contiene da una a dieci foto WebP da 5 MiB ciascuna al massimo. Nei Gruppi il limite complessivo per file o Album è 10 MiB.
- Il relay autentica ogni richiesta con il token media di `auth.ready`. Consente 80 caricamenti e 160 letture al minuto per Identità. La nuova tabella SQLite `attachment_blocks` accetta al massimo 4.096 blocchi per un totale di 128 MiB. Rifiuta con HTTP 507 i nuovi blocchi oltre la quota. La lettura fallisce alla scadenza dei sette giorni e la manutenzione elimina le righe scadute.

## Conseguenze

Il relay vede l'identità autenticata, i digest dei blocchi cifrati, le dimensioni e gli orari delle richieste. Può correlare il traffico. La tabella conserva solo digest, blocco cifrato, dimensione e scadenza. Chi dispone di un token valido e conosce un digest può leggere il relativo blocco cifrato. Le chiavi sono racchiuse nella busta end-to-end.

Annullare interrompe le richieste in corso ed elimina il punto di ripresa locale. Il mittente può segnalare l'annullamento a un Contatto connesso in attesa del consenso. Le copie già consegnate restano sui dispositivi e i blocchi già caricati restano cifrati fino alla scadenza, anche in caso di rifiuto.

Il nuovo formato richiede client e relay aggiornati. In privato, quando il Contatto non dichiara `async_attachments`, il mittente usa il trasferimento classico online per Album e file fino a 10 MiB senza didascalia. Negli altri casi aspetta che il relay segnali l'aggiornamento del Contatto. Nei Gruppi il relay non comunica le funzionalità dei singoli membri. La ricezione del nuovo formato richiede l'aggiornamento dei partecipanti. I lettori dei vecchi trasferimenti restano disponibili.

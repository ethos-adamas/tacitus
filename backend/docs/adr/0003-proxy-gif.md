# ADR 0003 — Ricerca facoltativa tramite proxy GIF

## Stato

Accettata per Tacitus 5.5.0 e aggiornata per la ricerca unificata in 5.5.1.

## Contesto

La ricerca locale deve funzionare senza rete. Quando la ricerca online è abilitata, la persona vuole evitare che il fornitore riceva l'indirizzo IP del Dispositivo, credenziali o informazioni sulla Conversazione. L'invio e la sincronizzazione devono conservare le garanzie degli [allegati cifrati](../../../docs/adr/0005-asynchronous-attachments.md).

Le condizioni di [GIPHY](https://developers.giphy.com/docs/api/) e di [KLIPY](https://docs.klipy.com/integration-requirements) escludono un proxy senza accordi specifici. Le [API di Wikimedia Commons](https://commons.wikimedia.org/wiki/Commons:API) consentono la ricerca e offrono [metadati leggibili dal software](https://commons.wikimedia.org/wiki/Commons:Machine-readable_data) per selezionare le licenze ammesse. [Commons non offre video H.264](https://commons.wikimedia.org/wiki/Commons:Video/en). Decodificare e transcodificare file di terzi nel relay introdurrebbe un costo di CPU e memoria a carico delle Sessioni attive.

## Decisione

Un modulo HTTP separato dal RelayActor serve due POST autenticati con il Bearer media di `auth.ready`, senza parametri nell'URL. Si applicano gli stessi controlli di origine degli allegati. I percorsi sotto `/api/v5/media/gif` sono disponibili anche sotto `/ws/media/gif`.

| Percorso | Corpo JSON con un solo campo | Risposta |
|---|---|---|
| `/search` | `query` di 1–80 caratteri, con almeno un carattere diverso da uno spazio e senza caratteri di controllo | `results` con al massimo 12 coppie `id`, `title` |
| `/content` | `id` di 1–64 caratteri ASCII alfanumerici, trattini o trattini bassi | `video/mp4` oppure `image/gif` fino a 1 MiB |

Il relay incorpora [16 reazioni Tacitus originali](../../media/gif/) con prefisso `tc-`, codificate in H.264 a 320 × 240, 16 fotogrammi al secondo, durata due secondi e nessuna traccia audio. Il lettore ripete il video. Gli identificativi e i contenuti restano stabili perché il client riconosce le reazioni dal digest SHA-256. Aggiungere una nuova reazione richiede di aggiornare anche il catalogo dei digest del client.

Dalla 5.5.1 il relay include anche [14 GIF selezionate](../../media/gif/commons/README.md), ricavate da animazioni e video liberi. Le conversioni avvengono offline prima della compilazione. Anche a Wikimedia indisponibile si possono scaricare cinque GIF di gatti e tre di cani, oltre a reazioni su altri temi. Per le copie incorporate l'identificativo `wm-` lega la pagina al checksum del file distribuito, che può differire dalla sorgente. Il relay serve direttamente quei byte. I client 5.5.0 riconoscono già identificatori e formati.

L'app attende una pausa nella digitazione prima di cercare sul relay, salvo invio esplicito, e unisce i risultati alle corrispondenze locali. L'utente può disabilitare la ricerca online. L'immagine distribuita imposta `GIF_PROVIDER=commons`. L'operatore evita le richieste a Wikimedia impostando `GIF_PROVIDER=tacitus` nel container.

Il relay normalizza una volta le parole italiane e inglesi e consulta il proprio catalogo. Con almeno quattro corrispondenze conclude la ricerca, evitando la divulgazione dei termini e i risultati fuori tema che possono derivare da nomi ambigui. Per esempio, una ricerca generica di «cat» su Commons poteva trovare un movimento di parkour. Con meno di quattro risultati il relay prova a integrare la pagina con altri contenuti. La ricerca esterna ha un limite di 850 ms con due o tre corrispondenze, 1,2 secondi con una e 3 secondi senza corrispondenze. Il relay controlla che i termini siano presenti nel titolo e scarta i duplicati della stessa pagina.

Quando consulta Commons, il relay invia a Wikimedia con POST solo le parole normalizzate e filtri fissi. Wikimedia riceve l'indirizzo del relay e lo User-Agent di Tacitus. Il proxy non inoltra intestazioni del dispositivo. Per ogni risultato controlla spazio dei nomi File, licenza CC0 o pubblico dominio, restrizioni assenti, GIF animata in ciclo, lati da 96 a 640 pixel, durata da 0,1 a 8 secondi, da 2 a 160 fotogrammi e al massimo 24 milioni di pixel complessivi.

Per i risultati dinamici l'identificativo `wm-` contiene il numero della pagina e il checksum SHA-1 della revisione pubblica. Prima del download il proxy legge di nuovo i metadati e riesegue gli stessi controlli. Scarica l'originale solo da `upload.wikimedia.org/wikipedia/commons/` eliminando eventuali parametri. Verifica tipo, dimensioni, intestazione, terminatore e corrispondenza dei byte con il checksum. Le GIF scaricate a richiesta restano nel formato originale. Il checksum identifica la revisione del fornitore. Per gli allegati il client continua a usare le verifiche di integrità e autenticità previste dal protocollo Tacitus.

## Conseguenze

Il relay vede in transito l'Identità autenticata, i termini e le anteprime richieste. Può correlare orari e dimensioni. Non scrive ricerche, risultati, immagini o termini nei log o in SQLite. I limiti per Identità conservano in RAM soltanto identificativi e istanti di ammissione. Le risposte usano `Cache-Control: no-store` e `X-Content-Type-Options: nosniff`. La cache locale cifrata e la sincronizzazione dei preferiti e recenti sono responsabilità dei dispositivi. Il destinatario riceve il contenuto tramite allegato cifrato senza contattare il fornitore.

Wikimedia può trattare le ricerche secondo le proprie regole. I filtri di licenza dipendono dalla correttezza dei metadati pubblici. Non offrono una classificazione dei contenuti per età. Il catalogo è più limitato di quello di un servizio commerciale. Quando Commons non risponde, la ricerca restituisce le corrispondenze Tacitus disponibili. In assenza di tali corrispondenze segnala un errore temporaneo. Un server precedente alla 5.5 non offre queste rotte e il client mantiene la ricerca locale.

## Limiti e verifiche

Il corpo in entrata può occupare 1.024 byte. Ogni Identità ha un massimo di 20 ricerche e 120 richieste di contenuto in 60 secondi, condiviso tra gli alias. Il superamento produce HTTP 429 con `Retry-After: 60`. Ogni finestra ammette fino a 4.096 Identità. Ogni 30 secondi, anche in assenza di traffico, il relay elimina gli istanti scaduti da entrambe le finestre e rimuove le Identità senza richieste negli ultimi 60 secondi.

Il client HTTPS del relay rifiuta indirizzi non pubblici, proxy ambientali, reindirizzamenti e URL ricevuti dal dispositivo. Applica 2 secondi per la connessione e 5 per ciascuna richiesta, legge al massimo 256 KiB di metadati e controlla la dimensione dei blocchi man mano che arrivano. Una ricerca richiede al massimo una chiamata esterna e un contenuto ne richiede al massimo due. Per rispettare i [limiti di Wikimedia](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits), il processo consente tre richieste concorrenti e 180 chiamate al minuto senza coda né tentativi automatici. In caso di HTTP 429 o 503 da Wikimedia sospende le richieste per il tempo in secondi indicato da `Retry-After` o per un minuto. Se una ricerca fallisce, anche quando Commons segnala `cirrussearch-too-busy-error` in una risposta HTTP 200, il relay sospende le ricerche esterne per almeno tre secondi. Il catalogo incorporato resta disponibile.

Verificare rifiuto di credenziali, origini e campi estranei, limiti, assenza di URL esterni e formato delle reazioni. La [procedura di verifica dopo il rilascio](../../README.md#ricerca-online-delle-gif) distingue disponibilità del catalogo Tacitus e accesso effettivo a Commons. L'ingress instrada già i prefissi `/ws` e `/api`. La CSP del frontend ammette le richieste alla stessa origine e le anteprime tramite URL `blob:`.

## Note

Decisione del 30 dicembre 2026 per la richiesta [#8](https://github.com/ethos-adamas/tacitus/issues/8). Non modifica il contratto WebSocket V5 o lo schema SQLite.

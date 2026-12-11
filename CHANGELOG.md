# Cronologia delle versioni

Tutte le novità principali di Tacitus, raccontate in modo semplice per chi usa l'app ogni giorno.

## 3.3.0

Tacitus 3.3.0 aggiunge il nuovo tema **Evangelion**, permette di assegnare un **nome locale** ai propri contatti visibile solo sul proprio dispositivo e rende più pulita la gestione dei messaggi di errore con chiusura automatica dopo 5 secondi.

- **Nuovo tema Evangelion**: nelle *Impostazioni* è ora disponibile **Evangelion** come quarto tema opzionale (ispirato a EVA-UI Original 1995 MAGI/NERV), completo di palette ossidiana/ambra/vermiglio/cel-menta, font self-hosted offline (`Barlow Condensed`, `Share Tech Mono`, `Shippori Mincho B1`), geometria tattica squadrata, fascia conversazione *Status Plate*, dialoghi di emergenza con banda hazard e zero spostamenti del layout nel cambio tema.
- **Nickname locale per i contatti**: dalle *Impostazioni del contatto* puoi impostare un nome personalizzato visibile soltanto a te (salvato cifrato in locale, mai condiviso con il contatto né con terzi), evidenziato da un'icona discreta accanto al nome e con il nickname originale sempre consultabile nella testata chat, in sidebar, nei gruppi, nella ricerca globale e nei dettagli contatto, oltre al ripristino rapido all'originale.
- **Chiusura automatica dei messaggi di errore**: i banner di errore scompaiono automaticamente con una transizione fluida dopo 5 secondi, mantenendo il pulsante di chiusura manuale e il reset automatico del timer se arrivano nuovi errori.

## 3.2.1

Correzione urgente sull'unione di due dispositivi e sulla riattivazione dei contatti migrati.

- **Risolto crash dopo unione con contatti senza messaggi**: sincronizzando o migrando contatti privi di messaggi viene sempre inizializzata la relativa conversazione vuota, con auto-riparazione automatica di eventuali snapshot già salvati così l'app riparte subito al ricaricamento senza perdere dati.
- **Richieste di contatto automatiche e pulsante *Riattiva* affidabili dopo l'unione**: l'unione verso un nuovo `Tacitus ID` invia correttamente le richieste di contatto ai contatti migrati (rimuovendo le vecchie ricevute di riconnessione scadute) e il pulsante **Riattiva** invia ora una vera richiesta di contatto persistente anziché un intento volatile.

## 3.2.0

Tacitus 3.2.0 rende l'uso su più dispositivi completamente paritario e istantaneo, introduce la modifica del nickname con aggiornamento automatico per tutti i contatti e i gruppi, corregge le sovrapposizioni nella barra laterale sinistra e ripulisce l'interfaccia rimuovendo elementi superflui.

- **Dispositivi indipendenti e chat sempre immediata**: ogni dispositivo collegato allo stesso Tacitus ID opera alla pari senza alcuna distinzione tra dispositivo principale e secondario. L'invio dei messaggi in chat 1-a-1 e nei gruppi è sempre istantaneo senza attese bloccanti, mentre la condivisione tra i tuoi dispositivi aperti avviene in background.
- **Cambio nickname**: dalle *Impostazioni* è ora possibile modificare il proprio nickname in qualsiasi momento mantenendo invariato il Tacitus ID; la modifica aggiorna automaticamente contatti, gruppi e gli altri dispositivi.
- **Correzione sovrapposizioni barra laterale**: risolto il bug che faceva sovrapporre le richieste di contatto in attesa, le identità bloccate e le righe multi-linea alle conversazioni sottostanti, preservando la stabilità del layout su tutti i temi (`Chiaro`, `Scuro`, `Rétro`).
- **Pulizia interfaccia e accessibilità**: rimossi testi tecnici superflui, indicatori ridondanti e variabili CSS non definite, migliorando il contrasto dei badge silenziati e la gestione del focus nelle modali.

## 3.1.0

Tacitus 3.1.0 completa l'esperienza **Multi-Device end-to-end**: ora un nuovo dispositivo può unirsi a un Tacitus ID esistente direttamente dalla schermata di accesso, due dispositivi già esistenti possono fondersi sotto un unico Tacitus ID unendo tutte le chat senza perdere messaggi, e tutte le modali sono scrollabili comodamente su mobile.

- **Accesso da nuovo dispositivo su Tacitus ID esistente**: nella schermata iniziale è ora presente la scheda **Collega dispositivo** per collegare un nuovo smartphone, tablet o PC a un dispositivo già autenticato tramite codice/QR, autenticazione `device_id` crittografica e sincronizzazione automatica E2EE delle chat e dei Messaggi salvati.
- **Unione di due dispositivi già autenticati con merge cronologico senza perdite**: in *Dispositivi collegati & Passkey* puoi scegliere quale Tacitus ID mantenere (*Tieni questo ID* oppure *Passa a un altro ID*); le chat 1-a-1 con gli stessi contatti, i gruppi e i Messaggi salvati di entrambi i dispositivi vengono fusi in ordine cronologico senza duplicati né perdite, mentre ai contatti presenti solo sul dispositivo migrato viene inviata automaticamente la richiesta di contatto dal Tacitus ID scelto.
- **Canale di sincronizzazione E2EE tra dispositivi + invio coordinato**: gli scambi `device.sync` tra dispositivi dello stesso Tacitus ID sono cifrati end-to-end tramite ECDH P-256 firmato + HKDF-SHA-256 + AES-256-GCM (zero testo in chiaro sul server), con supporto per inviare messaggi anche dal dispositivo collegato.
- **Scroll fluido su mobile per Impostazioni e tutte le modali**: risolto il blocco dello scroll nel pannello *Impostazioni Tacitus* e in tutte le finestre modali su smartphone, con chiusura automatica del pannello impostazioni all'apertura di una sotto-modale.

## 3.0.0

Tacitus 3.0.0 inaugura l'architettura **Multi-Device con Passkey e sincronizzazione eventual-consistent (zero storico sul server)**, il **Blocco locale cifrato con Passcode**, le **menzioni `@nickname` e `@all`** con **mute selettivo nei gruppi**, la **condivisione contatti in-app** e il **drag & drop a doppia zona** per foto compresse o file originali non compressi.

- **Multi-Device senza storico sul server (Passkey + Eventual Consistency)**: collega più dispositivi allo stesso Tacitus ID autorizzandoli e revocandoli tramite **Passkey WebAuthn sincronizzata** (iCloud Keychain, Google Password Manager, Bitwarden, 1Password o YubiKey) verificata crittograficamente in Rust. I dispositivi operano alla pari e si sincronizzano direttamente tra loro in E2EE tramite log CRDT con Hybrid Logical Clock e anti-entropy delta-sync, senza mai salvare cronologia sul server.
- **Blocco locale cifrato con Passcode (App Lock)**: opzione nelle Impostazioni per proteggere l'accesso su PC e smartphone con un passcode locale (PBKDF2 + doppio strato AES-GCM sui dati in IndexedDB), blocco manuale immediato e blocco automatico per inattività (1, 5, 15 o 30 minuti) con pulizia della memoria.
- **Menzioni `@nickname` e `@all` nei Gruppi**: digitando `@` nel compositore di gruppo appare il selettore dei membri con **`@all`** per taggare tutti; le menzioni viaggiano cifrate E2EE e sono evidenziate nella conversazione.
- **Mute selettivo dei Gruppi**: nelle impostazioni del gruppo puoi silenziare le notifiche per 1 ora, 8 ore, 24 ore o sempre, con indicatore dedicato in sidebar e opzione per continuare a ricevere le notifiche quando vieni menzionato (`@tuonome` o `@all`).
- **Condivisione Contatti direttamente in Tacitus**: dal pulsante *Condividi contatto* nel compositore puoi inoltrare una scheda contatto cifrata E2EE in chat 1-a-1 o in gruppo; il destinatario può cliccare **Aggiungi Contatto** direttamente dalla scheda per inviare la richiesta di contatto senza uscire dall'app.
- **Drag & Drop a doppia zona (Foto vs File originale) e terminologia "Dati"**: trascinando file sulla chat puoi scegliere tra **Invia come Foto (compresso)** e **Invia come File (non compresso)** (anche per immagini originali in alta qualità); i consensi sono stati uniformati in **Dati** (foto e file).
- **Correzione layout sidebar ridotta**: risolti gli overflow verticali dei controlli e del footer identità quando la barra laterale desktop è collassata, con test di regressione dedicato.

## 2.5.0

La versione 2.5.0 introduce lo spazio personale **Messaggi salvati**, l'invio cifrato di file di qualsiasi tipo, i link cliccabili nei messaggi e le gesture swipe per smartphone e PWA, oltre a due correzioni importanti su foto e notifiche delle reazioni.

- **Messaggi salvati (chat con te stesso)**: toccando o cliccando sulla tua identità in basso a sinistra apri uno spazio personale cifrato sul dispositivo — disponibile anche offline — dove salvare note, link, foto e file, completo di ricerca globale/interna, risposte, reazioni e galleria Media.
- **Invio di qualsiasi file**: accanto al selettore foto nel compositore trovi ora il pulsante graffetta per inviare e scaricare in modo cifrato documenti, archivi o qualsiasi altro file (fino a 10 MB nelle chat singole e nei Messaggi salvati, fino a 2 MB nei gruppi).
- **Link cliccabili nei messaggi**: gli indirizzi web (`https://`, `http://`, `www.`) diventano automaticamente link sicuri apribili in una nuova scheda, mantenendo anche le evidenziazioni della ricerca.
- **Gesture swipe su mobile e PWA**: su smartphone puoi scorrere con il dito verso destra dentro una conversazione per tornare all'elenco chat, e scorrere verso sinistra sull'elenco per rientrare subito nell'ultima chat aperta.
- **Navigazione completa tra tutte le foto della chat**: aprendo una foto dentro una conversazione puoi ora scorrere tra tutte le foto dell'intera cronologia della chat (con caricamento on-demand degli album fuori finestra), proprio come nella sezione Media.
- **Nessuna notifica per reazioni già viste dal vivo**: le reazioni sui tuoi messaggi non mostrano più notifiche né il pulsante del cuore quando stai già guardando quel messaggio in tempo reale nella chat aperta (e restano comunque silenziate le reazioni sui messaggi altrui).

## 2.4.1

La versione 2.4.1 rende istantanea l'apertura delle conversazioni molto lunghe, corregge la visualizzazione delle foto nella sezione Media e uniforma l'interfaccia nel passaggio al tema Rétro.

- **Apertura istantanea anche nelle chat con migliaia di messaggi**: all'apertura di una conversazione vengono caricati subito soltanto gli ultimi messaggi (o la finestra attorno al punto salvato o al messaggio cercato) e gli album visibili, caricando il resto della cronologia su richiesta durante lo scorrimento e liberando la memoria dei media fuori schermo.
- **Foto individuali e nitide nella sezione Media**: ogni foto condivisa appare ora come miniatura quadrata ben separata senza sovrapposizioni, con caricamento progressivo a blocchi, apertura singola a schermo intero e rilascio della memoria alla chiusura del pannello.
- **Nessuno spostamento dell'interfaccia cambiando tema**: passare tra tema Chiaro, Scuro e Rétro mantiene ora identiche le altezze delle barre, delle righe e dei controlli senza movimenti dell'interfaccia.

## 2.4.0

La versione 2.4.0 introduce la ricerca istantanea su tutte le conversazioni e dentro ogni singola chat, insieme alla nuova sezione Media per sfogliare tutte le foto scambiate in un contatto o in un gruppo.

- **Ricerca globale in tutte le chat**: dal pulsante di ricerca nella barra laterale (o con `Ctrl+K` / `⌘+K`) puoi trovare istantaneamente contatti, gruppi e messaggi in tutta la cronologia locale, tollerando accenti, maiuscole, parole parziali e piccoli errori di battitura, e saltare subito al messaggio trovato.
- **Ricerca all'interno della singola chat**: dall'icona lente nell'intestazione della conversazione (o con `Ctrl+F` / `⌘+F`) puoi cercare dentro la chat attiva con evidenziazione immediata delle corrispondenze, contatore dei risultati e navigazione rapida avanti e indietro tra un messaggio e l'altro.
- **Sezione Media in contatti e gruppi**: aprendo i dettagli di un contatto o di un gruppo trovi la nuova sezione *Media* con la galleria ordinata di tutte le foto scambiate in quella conversazione, apribili a schermo intero con ingrandimento e con il pulsante rapido per tornare direttamente al messaggio originale nella chat.

## 2.3.1

La versione 2.3.1 risolve due problemi di fluidità e lettura emersi nelle conversazioni lunghe e ricche di foto.

- **Digitazione fluida anche nelle chat lunghe**: scrivere un messaggio nella casella di testo aggiorna ora soltanto il compositore senza ri-renderizzare l'intera cronologia dei messaggi né la barra laterale, eliminando i rallentamenti sia nelle chat singole sia nei gruppi.
- **Posizione di lettura affidabile anche con foto e album**: cambiando chat su computer e smartphone — o mettendo l'app in background — la posizione resta ancorata esattamente al messaggio che stavi leggendo anche mentre foto e album terminano di caricarsi.

## 2.3.0

La versione 2.3.0 rende immediato aggiungere nuove persone su Tacitus: non serve più copiarsi il codice a vicenda nello stesso momento. Basta condividere il proprio link o QR code e l'altra persona può inviarti una richiesta anche mentre sei offline.

- **Link personale fisso e QR code integrato**: dal pulsante QR in basso nella barra laterale (o dalle Impostazioni) puoi mostrare il tuo codice QR o condividere direttamente il tuo link personale con la finestra di condivisione del telefono o copiandolo negli appunti.
- **Aggiunta in un tocco dal link**: aprendo un link di contatto Tacitus — anche prima di aver creato un'Identità — il codice viene riconosciuto automaticamente e ti propone subito di inviare la richiesta. Puoi anche incollare un intero link direttamente nel campo *Aggiungi Contatto*.
- **Richieste di contatto asincrone con Accetta, Rifiuta e Blocca**: puoi inviare una richiesta di contatto anche quando l'altra persona è offline; la richiesta resta valida fino a 7 giorni, attiva una notifica generica e appare in cima all'elenco conversazioni (anche con barra laterale ridotta) così chi la riceve può accettare, rifiutare o bloccare in qualsiasi momento. Se vi aggiungete a vicenda, il collegamento si completa automaticamente.
- **Protezione anti-spam invisibile**: ogni richiesta di contatto include una prova computazionale leggera sul dispositivo (pochi millisecondi per chi usa l'app normalmente, costosa per i bot), limiti di frequenza e tetti sulle richieste pendenti; bloccare un mittente silenzia definitivamente qualsiasi nuova richiesta.

## 2.2.2

La versione 2.2.2 sistema il ripristino della posizione di lettura quando passi da una chat all'altra.

- **Posizione salvata correttamente al cambio chat**: spostandoti su un'altra conversazione e tornando indietro, la chat riparte esattamente dal punto in cui eri rimasto senza tornare in fondo.

## 2.2.1

La versione 2.2.1 risolve alcuni fastidi emersi nell'uso quotidiano dopo la 2.2.0 su reazioni, notifiche e scorrimento delle chat.

- **Reazioni sempre leggibili senza sovrapposizioni**: il pulsante rapido del cuore in basso a destra non copre più le reazioni degli ultimi messaggi inviati, sia su computer sia su smartphone.
- **Notifiche reazioni solo per i tuoi messaggi**: il pulsante del cuore, il conteggio non letti e la notifica ora scattano soltanto quando qualcuno reagisce a un messaggio scritto da te, evitando avvisi per le reazioni messe ai messaggi di altre persone.
- **Notifiche più discrete, generiche e cliccabili**: le notifiche del browser su computer si chiudono da sole dopo pochi secondi invece di restare fisse sullo schermo; anche per i gruppi l'avviso resta completamente generico senza rivelare il nome del gruppo; cliccando o toccando una notifica vieni portato direttamente alla conversazione interessata.
- **Posizione di lettura salvata per ogni chat e pulsante «Torna in fondo» affidabile**: ogni conversazione ricorda localmente a che punto eri arrivato nella cronologia quando cambi chat o ricarichi l'app, e il pulsante in basso a destra è sempre disponibile e funzionante per tornare subito all'ultimo messaggio.

## 2.2.0

La versione 2.2.0 cura la fluidità dell'uso quotidiano su computer e smartphone, rendendo più comodi lo scorrimento delle chat, la lettura delle reazioni nei gruppi e l'interazione su iPhone.

- **Barra laterale più fluida e inviti ai gruppi sempre visibili**: aprire e chiudere l'elenco delle conversazioni su computer avviene ora con una transizione fluida; quando la barra è ridotta, eventuali inviti ai gruppi mostrano subito un segnale evidente e si espandono con un clic per farti accettare o rifiutare.
- **Opzioni del contatto direttamente dal nome in alto**: anche nelle chat singole, proprio come già nei gruppi, puoi cliccare o toccare il nome del contatto nell'intestazione della conversazione per aprire subito le relative impostazioni.
- **Scorrimento intelligente e pulsante «Nuovi messaggi»**: se stai leggendo vecchi messaggi più in alto in una chat o in un gruppo, i nuovi messaggi in arrivo non spostano più la schermata; in basso a destra compare invece un pulsante rapido con il conteggio dei messaggi arrivati per tornare subito all'ultimo messaggio.
- **Elenco di chi ha reagito nei gruppi**: toccando o cliccando una reazione emoji in un gruppo puoi vedere quali partecipanti hanno aggiunto ciascuna emoji e mettere o togliere la tua reazione direttamente da lì (mentre nelle chat singole il clic continua ad aggiungere o togliere subito la reazione).
- **Smartphone e iOS più stabili sotto la tastiera**: su telefono la schermata resta ancorata senza scorrimenti accidentali della pagina, sparisce lo spazio extra sotto la barra di scrittura quando si apre la tastiera, il tasto di conferma suggerisce l'invio del messaggio e finestre come *Aggiungi Contatto* o *Crea Gruppo* restano ben visibili sotto la barra di stato.

## 2.1.0

La versione 2.1.0 rende le conversazioni più vive ed espressive nelle chat singole e nei gruppi, porta le foto anche nei gruppi e rifinisce l'uso quotidiano su telefono e computer.

- **Risposte dirette ai singoli messaggi**: sia nelle chat singole sia nei gruppi puoi rispondere a un messaggio specifico in modo chiaro, vedendo l'anteprima della citazione mentre scrivi e toccando la citazione nei messaggi ricevuti per tornare subito al punto originale della conversazione.
- **Reazioni emoji sui messaggi**: fai clic con il tasto destro su computer — oppure tieni premuto un messaggio su telefono per isolarlo su uno sfondo sfocato — per reagire con un'emoji. La barra rapida impara nel tempo le tue 6 emoji più usate, con la possibilità di aprire l'elenco completo per sceglierne qualsiasi altra. Quando qualcuno reagisce a un tuo messaggio ricevi una notifica, vedi il conteggio dei messaggi non letti e trovi un pulsante rapido in basso a destra nella chat per saltare subito al messaggio interessato.
- **Foto e album anche nei gruppi**: puoi inviare da 1 a 10 foto direttamente dentro un gruppo, sfogliarle nella galleria o a schermo intero con ingrandimento e persino rispondere o reagire a un singolo album.
- **Aggiornamento automatico dell'app**: quando viene pubblicata una nuova versione di Tacitus, l'app si aggiorna da sola all'apertura o al ritorno in primo piano, così usi sempre la versione più recente senza dover svuotare la cache.
- **Sistemazioni su smartphone e leggibilità**: la chat scorre automaticamente fino all'ultimo messaggio quando si apre la tastiera sul telefono, è stato bloccato lo zoom accidentale dell'interfaccia (compreso l'ingrandimento automatico sui campi di testo su iPhone, lasciando intatto lo zoom sulle foto a schermo intero) e la selezione del testo è ora ben visibile anche dentro i tuoi messaggi inviati.

## 2.0.0

La versione 2.0.0 trasforma Tacitus da chat utilizzabile solo dal vivo a messaggistica privata comoda anche da telefono, mantenendo i contenuti leggibili soltanto a chi partecipa alla conversazione.

- **Installazione sul telefono come app**: su Android e su iPhone o iPad puoi aggiungere Tacitus alla schermata Home («Condividi → Aggiungi alla schermata Home» su iOS, oppure l'opzione di installazione del browser su Android) per aprirlo a tutto schermo come un'app dedicata.
- **Notifiche sul telefono anche ad app chiusa**: attivando le notifiche dalle impostazioni puoi ricevere un avviso sul telefono anche quando Tacitus è chiuso o non è in primo piano. Per proteggere la riservatezza, la notifica mostra soltanto un avviso generico (*«Hai ricevuto un nuovo messaggio»*) senza mai rivelare né il mittente né il testo. Su iPhone e iPad è necessario prima aggiungere Tacitus alla schermata Home.
- **Messaggi consegnati anche quando l'altra persona è offline**: dopo esservi aggiunti la prima volta mentre eravate entrambi connessi, tu e i tuoi contatti potete scrivervi messaggi di testo in qualsiasi momento, anche se uno dei due non è connesso. I messaggi in attesa restano custoditi sul server in forma illeggibile fino a un massimo di **7 giorni** (fino a 200 messaggi per destinatario), vengono consegnati automaticamente appena l'altra persona riapre Tacitus e vengono cancellati subito dopo la consegna.
- **Foto e album solo dal vivo**: l'invio di foto e album nelle chat singole rimane disponibile esclusivamente quando entrambi i partecipanti sono connessi nello stesso momento, così da preservare il consenso immediato e non parcheggiare immagini sul server.
- **Gruppi privati protetti**: puoi creare gruppi di testo privati invitando i contatti già presenti nella tua rubrica. Chi crea il gruppo gestisce gli inviti, controlla facilmente chi ha già accettato e chi è ancora in attesa, può rimuovere o riammettere partecipanti oppure sciogliere definitivamente il gruppo per tutti. Anche nei gruppi i messaggi vengono recapitati ai partecipanti momentaneamente offline al loro rientro (sempre fino a 7 giorni). Chi viene rimosso o apparteneva a un gruppo eliminato mantiene la propria cronologia sul dispositivo in sola lettura, finché non sceglie di eliminarla.
- **Riconnessione automatica dei contatti salvati**: i contatti con cui hai già stretto un legame si ritrovano da soli quando riapri l'app o dopo lunghe disconnessioni, senza dover premere «Riattiva».
- **Suono opzionale per le notifiche su computer**: nelle impostazioni è disponibile la voce **Suono notifiche** per riprodurre un breve segnale acustico quando arriva una notifica su computer (con una breve anteprima sonora al momento dell'attivazione).
- **Barra laterale ridimensionabile su computer**: su schermo grande puoi trascinare il bordo dell'elenco conversazioni (oppure usare le frecce da tastiera) per regolarne la larghezza a piacere; l'impostazione resta salvata sul dispositivo.
- **Pannello di monitoraggio privato per chi gestisce il server**: aggiunto un sistema di controllo interno accessibile solo privatamente a chi amministra il servizio per osservare traffico, code e stato di salute tramite statistiche aggregate e anonime, senza mai accedere a nomi, contatti o messaggi.

## 1.4.0 — 22 ottobre 2026

- **Nuovo stile grafico «Lettera»**: veste visiva aggiornata e più curata in tutte e tre le varianti (chiaro, scuro e rétro), con migliore leggibilità delle conversazioni e dei controlli.
- **Digitazione molto più fluida**: scrivere messaggi lunghi in chat con centinaia di messaggi precedenti è ora reattivo e privo di rallentamenti.
- **Visualizzatore foto a schermo intero migliorato**: esperienza più pulita e ordinata quando apri un'immagine per guardarla da vicino.
- **Sistemazioni su smartphone**: risolti problemi di scorrimento invertito e proporzioni eccessive sugli schermi piccoli.

## 1.3.1 — 5 ottobre 2026

- **Correzioni alla chat e alle foto**: rifinita la visualizzazione dell'elenco contatti (compresa la modalità compatta su computer), migliorata la barra di composizione con le emoji e resa più pratica la barra strumenti del visualizzatore foto con controlli di zoom più chiari.

## 1.3.0 — 5 ottobre 2026

- **Rinnovamento grafico dell'interfaccia**: ridisegnata l'impaginazione generale di chat, dialoghi e impostazioni per rendere più chiara la lettura e la navigazione, insieme ad aggiornamenti generali di stabilità.

## 1.2.0 — 10 settembre 2026

- **Album di foto con consenso esplicito**: puoi inviare da 1 a 10 foto insieme; la prima volta viene chiesto al destinatario se desidera ricevere foto da quel contatto, con possibilità di cambiare idea in qualsiasi momento sia per il singolo contatto sia dalle impostazioni generali.
- **Anteprima condivisa, trascinamento e incolla**: puoi preparare un album aggiungendo più foto, incollando immagini dagli appunti o trascinandole nella chat, controllando l'anteprima prima di confermare l'invio.
- **Visualizzatore foto con zoom**: apertura delle immagini con ingrandimento, scorrimento tra le foto dell'album e salvataggio sul dispositivo.
- **Impostazioni del singolo contatto**: nuovo menu per gestire il consenso alle foto, rimuovere un contatto o bloccarlo e sbloccarlo.
- **Temi e notifiche locali**: aggiunta la scelta tra tema chiaro, scuro e rétro (oltre a quello di sistema) e le notifiche sul dispositivo mentre l'app resta aperta in una scheda non in primo piano, senza mostrare il testo del messaggio.

## 1.1.0 — 20 agosto 2026

- **Inserimento rapido delle emoji**: aggiunta la selezione delle emoji direttamente nella barra in cui si scrive il messaggio.

## 1.0.0 — 20 agosto 2026

- **Prima versione stabile di Tacitus**: messaggistica privata uno-a-uno senza registrazione, account o rubrica centrale. Ogni dispositivo genera una propria identità con nickname e codice personale; due persone possono parlarsi solo con consenso reciproco mentre sono online, e la cronologia resta salvata esclusivamente e in forma protetta sul dispositivo fino alla cancellazione manuale dei dati.

## 0.1.0 — 19 agosto 2026

- **Prototipo iniziale**: prime basi del progetto con creazione dell'identità sul dispositivo, scambio messaggi cifrati dal vivo tra due persone connesse e prima predisposizione del servizio.

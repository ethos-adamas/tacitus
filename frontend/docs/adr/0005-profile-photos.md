# ADR-0005. Foto del profilo tra dispositivi collegati e Contatti

## Stato

Adottata per Tacitus 5.4.0.

## Contesto

Una persona può impostare, sostituire o rimuovere la propria foto da qualsiasi Dispositivo collegato, anche senza rete. I suoi dispositivi possono ricevere aggiornamenti in ordine diverso. Anche un Contatto può usare più dispositivi con versioni diverse dell'app. Il Tacitus ID, il nickname di verifica e la Relazione devono restare indipendenti dalla foto.

## Decisione

La conferma in Impostazioni autorizza la distribuzione della miniatura ai Dispositivi collegati e ai Contatti. Il client ritaglia una foto quadrata e codifica un WebP statico senza metadati, al massimo 192 × 192 pixel e 16.000 byte. Il limite lascia spazio alla codifica Base64 e ai campi di versione in un unico contenuto cifrato di 32.000 byte. Il ricevente controlla il contenitore, i limiti e la codifica. L'interfaccia genera localmente l'URL dei dati.

### Persistenza e conflitti

Ogni Tacitus ID ha un solo valore corrente. Il client conserva le foto e i dispositivi compatibili nell'apposita partizione cifrata `profiles` di IndexedDB v4. La partizione è facoltativa, partecipa al commit atomico e alla ricifratura per App Lock. L'assenza o la corruzione della partizione lascia leggibili le cronologie. Una voce non valida in una partizione leggibile viene ignorata singolarmente. La UI mostra le iniziali finché non è disponibile una foto leggibile.

Il valore in attesa entra nella vista da salvare. Soltanto dopo il commit il client lo rende visibile e lo propaga. Se il salvataggio fallisce l'utente riceve un errore e continua a vedere la versione confermata. Blocco e rimozione di un Contatto eliminano sia la foto sia l'elenco dei suoi dispositivi compatibili. Il cambio di Identità locale azzera questo archivio.

La revisione si ordina per epoca, numero e UUID dell'operazione. La sostituzione incrementa il numero. La rimozione avanza l'epoca, azzera il numero e conserva una revisione priva di immagine. Una serie di modifiche offline basate su un'epoca superata perde sempre contro la rimozione. Si può pubblicare di nuovo dopo aver osservato la nuova epoca. A parità di epoca e numero prevale l'UUID lessicograficamente maggiore. Ogni replica conserva l'UUID originale e ignora duplicati e revisioni superate. Questa scelta evita di dipendere dall'orologio o di esporre al Contatto l'identificatore del dispositivo autore.

### Trasporto e recupero

- **Dispositivi collegati.** La busta autonoma `sync.snapshot_profile` usa il canale cifrato esistente tra dispositivi oppure la chiave di sincronizzazione offline. Copia sia la propria foto sia quelle dei Contatti già in rubrica. Lo snapshot completo manda prima i Contatti. Dopo l'handshake o la sincronizzazione manuale, `sync.profile_request` confronta gli identificatori di revisione in gruppi di massimo 25 voci. La riparazione funziona anche con il log della cronologia già allineato. I dispositivi revocati sono esclusi.
- **Contatti.** Il campo facoltativo `profilePhoto` nella Ricevuta di riconnessione cifrata comunica l'UUID della foto del destinatario già presente sul mittente, oppure `null` se manca. La ricezione di una firma valida, anche se già conservata, abilita solo la coppia Contatto e dispositivo che ha dichiarato il supporto. Una ricevuta senza il campo disabilita la distribuzione a quel dispositivo. La Sessione sicura protegge il campo aggiunto. La firma della ricevuta continua a riguardare esclusivamente la riconnessione.
- **Consegna.** Il contenuto privato `profile.photo` trasporta solo la foto dell'Identità locale. La ricezione associa la foto al mittente autenticato dalla Sessione sicura. Richiede una Relazione attiva e un Contatto non bloccato. Il contenuto resta fuori da Conversazioni, contatori, Album, messaggi inoltrati e log HLC. Una revisione propria arrivata da un Dispositivo collegato può essere ritrasmessa ai Contatti. La foto di un Contatto può essere replicata esclusivamente ai propri Dispositivi collegati.
- **Guasti temporanei.** Il client ritenta le consegne private in errore temporaneo fino a tre volte con attesa crescente e una componente casuale. Ogni tentativo verifica di nuovo destinatario, Relazione, Sessione sicura e revisione. Dopo il drenaggio della coda e al ritorno online del Contatto si rinnova lo scambio delle revisioni. Lo stato locale corrente permette di recuperare una consegna scaduta.
- **Duplicati.** I metadati cifrati conservano l'ultima revisione della foto personale già inviata a ogni dispositivo. Per i Contatti la registrazione avviene alla conferma del relay o quando la ricevuta indica la stessa versione. Per i Dispositivi collegati avviene alla trasmissione al relay. La riapertura di Tacitus salta i reinvii offline già registrati. Questo dato serve a limitare le ripetizioni. La riparazione online confronta comunque le copie reali e può richiedere nuovamente una foto mancante.

## Conseguenze

Le versioni precedenti ignorano le buste di sincronizzazione autonome e il campo facoltativo della ricevuta. I Contatti con client precedenti continuano a usare le iniziali. Non cambiano versione wire, schema IndexedDB, chiavi o servizi del relay.

Lo spazio locale cresce con il numero delle foto correnti. Cambiare una foto comporta la ricifratura della partizione delle foto. I messaggi ordinari con archivio invariato ne riusano il salvataggio. Le copie sui Dispositivi collegati consentono il recupero finché almeno una copia è raggiungibile. La rimozione raggiunge le repliche alla successiva sincronizzazione utile. Il client non può cancellare copie esportate da altri o recuperare una foto dopo la perdita di tutte le copie e la scadenza della coda.

## Verifica

Verificare il passaggio da archivi senza foto, la riapertura con App Lock, la perdita della sola partizione delle foto, l'abbinamento da zero, le modifiche concorrenti offline, una rimozione seguita da una consegna ritardata, l'invio a un Contatto con dispositivi di versioni diverse e il blocco durante un ritento. Cronologia e numero di messaggi non letti devono restare invariati.

## Note

Decisione del team frontend del 29 dicembre 2026. Si applicano le regole di [persistenza partizionata e ApplicationPorts](0003-partitioned-indexeddb-v4-and-application-ports.md) e del [wire V5](../../../docs/adr/0004-post-quantum-hybrid-cryptography-and-wire-v5.md).

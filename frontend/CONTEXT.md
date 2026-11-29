# Messaggistica privata

Tacitus consente a persone contemporaneamente online di stabilire un contatto consensuale per Conversazioni 1-a-1 (testo e Album) o partecipare a Gruppi testuali stile IRC con Sender Key senza affidare i contenuti al server.

## Language

**Identità locale**:
L'identità crittografica generata per una singola installazione, riconosciuta pubblicamente dalla coppia composta da nickname immutabile e Tacitus ID.
_Avoid_: Account, profilo, utente locale

**Provider di Identità**:
La capacità della piattaforma di creare la chiave privata non esportabile dell'Identità locale e firmare senza esporla al protocollo condiviso.
_Avoid_: Keystore, wallet

**Tacitus ID**:
L'identificatore pubblico corto derivato dall'Identità locale, usato per stabilire un contatto mentre entrambe le Identità sono online. Non è una credenziale di autorizzazione.
_Avoid_: Fingerprint, username, account ID

**Contatto**:
Una persona la cui Identità locale è stata accettata attraverso Intenti di contatto reciproci e vincolata al relativo Tacitus ID.
_Avoid_: Amico, account, destinatario

**Intento di contatto**:
La volontà unilaterale e temporanea di stabilire una relazione con un Contatto.
_Avoid_: Richiesta di amicizia, invito

**Relazione**:
Il consenso reciproco corrente tra due Identità, valido per una specifica coppia di Tacitus ID.
_Avoid_: Amicizia, connessione

**Presenza del Contatto**:
Lo stato volatile online o offline osservato dal frontend per un Contatto, distinto sia dalla Relazione sia dalla Sessione sicura.
_Avoid_: Stato della Relazione, connessione del Contatto

**Sessione sicura**:
Lo stato crittografico volatile stabilito da due Identità per proteggere i Messaggi cifrati di una Relazione; può cambiare senza creare una nuova Conversazione.
_Avoid_: Relazione, Conversazione

**Conversazione**:
La cronologia locale cifrata associata a un Contatto, mantenuta tra connessioni e cancellata definitivamente insieme al Contatto o all'Identità locale.
_Avoid_: Relazione, stanza, canale

**Messaggio cifrato**:
La rappresentazione end-to-end cifrata di un testo scambiato nella Sessione sicura.
_Avoid_: Payload, messaggio in chiaro

**Contenuto del messaggio**:
Il testo e i dati di Relazione autenticati dalla cifratura end-to-end.
_Avoid_: Payload

**Album**:
Un insieme di una o più foto raggruppate in un unico invio a un Contatto.
_Avoid_: Cartella, galleria

**Anteprima Album**:
L'insieme delle foto scelte per un Album destinato a uno specifico Contatto e ancora in attesa della conferma di invio, al quale possono essere aggiunte altre foto. Rimane associato al Contatto anche quando si apre un'altra Conversazione.
_Avoid_: Album inviato, coda di invio

**Evento locale**:
Una voce della Conversazione generata dal client, non inviata, che registra un cambiamento rilevante della Relazione.
_Avoid_: Messaggio di sistema

**Ricevuta di riconnessione**:
La firma ECDSA P-256 emessa da un Contatto in una Sessione sicura che autorizza il dispositivo beneficiario a inviare al relay un intento automatico di riconnessione all'accesso senza richiedere `Riattiva`. Viene conservata nello snapshot locale cifrato associato al Contatto ed eliminata alla rimozione o al Blocco.
_Avoid_: Token di sessione, credenziale permanente, cookie

**Gruppo**:
Una chat testuale multi-partecipante online-only ed end-to-end cifrata tra Membri del Gruppo tramite Sender Key, identificata da un Group ID e governata dal Creatore tramite certificati firmati; la cronologia locale resta cifrata sul dispositivo e passa in sola lettura se il Membro del Gruppo viene rimosso o il Gruppo viene eliminato.
_Avoid_: Stanza pubblica, canale persistente, chat salvata sul server

**Group ID**:
L'identificatore casuale a 128 bit di un Gruppo formattato come 26 caratteri Crockford Base32 (`5-5-5-5-6`), distinto dal Tacitus ID di un'Identità locale.
_Avoid_: Tacitus ID, nome stanza, URL stanza

**Creatore**:
L'Identità locale che crea un Gruppo ed emette con la propria chiave privata i certificati di appartenenza, le revoche e il certificato di scioglimento; è l'unico ruolo che può invitare Contatti dalla rubrica, annullare Inviti al Gruppo in attesa, rimuovere Membri del Gruppo ed eliminare il Gruppo.
_Avoid_: Admin, moderatore, proprietario dell'account

**Invito al Gruppo**:
La proposta esplicita emessa dal Creatore verso un Contatto in rubrica, corredata dal certificato firmato per quello specifico Gruppo ed epoca; resta in attesa finché il Contatto invitato non accetta o rifiuta oppure finché il Creatore non annulla o esce dalla finestra di tolleranza.
_Avoid_: Intento di contatto, richiesta di amicizia, link pubblico

**Membro del Gruppo**:
Un'Identità locale autorizzata da un certificato firmato dal Creatore a partecipare a un Gruppo online; i Membri del Gruppo non Creatore scambiano Messaggi cifrati mentre sono online, osservano i partecipanti e possono uscire volontariamente dal Gruppo, senza poter invitare o rimuovere altri partecipanti.
_Avoid_: Follower, iscritto, partecipante anonimo

**Sender Key**:
La chiave simmetrica a catena HMAC-SHA-256 con coppia di firma effimera ECDSA P-256 che ciascun Membro del Gruppo online genera in memoria, distribuisce tramite Sessioni sicure pairwise dedicate agli altri Membri del Gruppo attualmente online e ruota a ogni cambio di presenza o rimozione per proteggere i Messaggi cifrati del Gruppo.
_Avoid_: Chiave condivisa sul server, chiave di gruppo statica

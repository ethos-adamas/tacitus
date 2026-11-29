# Messaggistica privata

Tacitus consente a persone contemporaneamente online di stabilire un contatto consensuale, ripristinare Contatti tramite Ricevuta di riconnessione e partecipare a Gruppi online-only tramite instradamento opaco senza affidare chiavi o contenuti al server.

## Language

**Identità**:
Il nickname immutabile, il Tacitus ID e la chiave pubblica legati in memoria dal relay.
_Avoid_: Account, profilo

**Tacitus ID**:
L'identificatore pubblico corto derivato dalle chiavi dell'Identità, usato dal backend esclusivamente come locator temporaneo. Non è una credenziale di autorizzazione.
_Avoid_: Fingerprint, username, account ID

**Sessione**:
La connessione autenticata corrente di un’Identità; una nuova Sessione sostituisce la precedente.
_Avoid_: Identità, account

**Intento di contatto**:
La volontà unilaterale e temporanea di stabilire una Relazione con un Contatto.
_Avoid_: Richiesta di amicizia, invito

**Relazione**:
Il consenso reciproco tra due Identità contemporaneamente online. Una disconnessione conserva la Relazione per 30 secondi; alla scadenza rimane soltanto l’Intento dell’Identità ancora online. Un riavvio elimina lo stato volatile.
_Avoid_: Amicizia, connessione

**Blocco**:
La decisione unilaterale persistita sul dispositivo di impedire Intenti, Relazioni e Messaggi cifrati con un’altra Identità. Il dispositivo sincronizza i Blocchi prima che la Sessione diventi attiva.
_Avoid_: Ban, blacklist

**Messaggio cifrato**:
Il ciphertext end-to-end opaco che il backend instrada senza decifrarlo.
_Avoid_: Messaggio in chiaro, contenuto

**Ricevuta di riconnessione**:
La firma ECDSA P-256 presentata da una Sessione in fase di sincronizzazione per attestare il consenso pregresso di un’altra Identità; il relay la verifica contro il documento pubblico dell’Identità firmataria in un budget dedicato (fino a 64 voci) separato dal limite di 5 Intenti di contatto manuali.
_Avoid_: Token di sessione, credenziale permanente

**Gruppo**:
La stanza volatile mantenuta in RAM dal relay finché restano Membri del Gruppo online, Inviti al Gruppo pendenti o revoche attive con Creatore online; il backend instrada frame pairwise e Messaggi cifrati del Gruppo senza chiavi di decifratura né salvataggio di cronologie.
_Avoid_: Canale persistente, chat salvata, database di gruppo

**Group ID**:
L’identificatore a 128 bit in Crockford Base32 (`5-5-5-5-6`) che individua in memoria un Gruppo oppure il relativo tombstone firmato di scioglimento per una coppia `(Group ID, Creatore)`.
_Avoid_: Tacitus ID, account ID, nome stanza

**Creatore**:
L’Identità la cui chiave pubblica firma i certificati di appartenenza, le revoche dei Membri del Gruppo e il certificato di scioglimento del Gruppo; il relay verifica crittograficamente le sue firme e autorizza solo il Creatore a inviare o annullare Inviti al Gruppo, rimuovere Membri ed eliminare il Gruppo.
_Avoid_: Admin, moderatore, proprietario dell'account

**Invito al Gruppo**:
La richiesta volatile in RAM emessa dal Creatore e corredata dal certificato firmato per un Membro del Gruppo; rimane disponibile finché il Creatore resta autenticato (inclusi i 30 secondi di tolleranza) o finché viene accettato, rifiutato, annullato o impedito da un Blocco.
_Avoid_: Intento di contatto, richiesta di amicizia

**Membro del Gruppo**:
L’Identità ammessa nella stanza volatile di un Gruppo grazie a un certificato firmato dal Creatore la cui epoca supera eventuali revoche registrate per quel Gruppo; partecipa all’instradamento pairwise e al fan-out dei Messaggi cifrati soltanto mentre è online.
_Avoid_: Iscritto persistente, account di gruppo

**Sender Key**:
Il materiale crittografico simmetrico esclusivo dei client che i Membri del Gruppo si distribuiscono tramite frame pairwise opachi (`group.pairwise.send` con tipo `sender_key`) per cifrare una sola volta ogni Messaggio cifrato prima del fan-out sul relay; il backend non ha visibilità sulle chiavi né sui testi.
_Avoid_: Chiave lato server, chiave decifrata dal relay

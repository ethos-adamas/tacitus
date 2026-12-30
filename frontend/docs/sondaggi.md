# Sondaggi di Gruppo in Tacitus 5.5.0

Ogni Membro può vedere chi ha scelto ciascuna risposta. La scheda risolve nomi e foto sul dispositivo di chi legge. Il messaggio di voto contiene solo il riferimento al sondaggio e le scelte. L’autore e l’istante del voto provengono dal messaggio cifrato di Gruppo. L’inoltro conserva la domanda e le opzioni, senza votanti.

La percentuale di ciascuna risposta è il rapporto tra chi l’ha scelta e le persone con almeno una risposta attiva. In un sondaggio multiplo due risposte possono raggiungere entrambe il 100%.

## Consegna e sincronizzazione

Il contenuto cifrato `group.poll` include `multiple` quando il creatore consente più risposte. In sua assenza il sondaggio ammette una sola risposta, sostituibile. Ogni `group.vote` sostituisce tutte le scelte precedenti dell’autore. L’indice più basso va in `option`, gli altri in `additionalOptions`, in ordine crescente senza duplicati. Gli indici partono da zero e devono riferirsi alle opzioni della domanda. Solo i sondaggi multipli accettano le scelte aggiuntive e il ritiro dell’ultima risposta con `group.vote.clear`.

La coda conserva un solo aggiornamento in attesa per sondaggio e Identità locale. La cronologia cifrata e la sincronizzazione dei Dispositivi collegati conservano l’ultima risposta per Tacitus ID in `voti` oppure la data del ritiro in `ritiri`. L’ora locale di ogni modifica supera di almeno un millisecondo l’ultima data osservata per quel votante. Una consegna duplicata o più vecchia non cambia il risultato. Un nuovo voto dopo il ritiro sostituisce la data del ritiro.

Se due dispositivi della stessa persona modificano il voto mentre sono scollegati, prevale l’aggiornamento con data maggiore. A parità di data vince il ritiro, poi l’insieme con il valore più alto interpretando gli indici come posizioni di bit. Questo mantiene il criterio storico per la scelta singola e privilegia il voto completo rispetto a una sua copia parziale.

## Versioni miste

Tacitus 5.4.0 legge e invia i sondaggi singoli come prima. Nei sondaggi multipli mostra e conserva soltanto la prima scelta in ordine di elenco. Il voto inviato dalla 5.4.0 sostituisce tutte le scelte di quella persona con una sola. La 5.4.0 ignora il ritiro e può continuare a mostrare una scelta ritirata. Per risultati completi occorre aggiornare i dispositivi del Gruppo.

La 5.5.0 recupera la modalità multipla, le scelte aggiuntive e i ritiri quando riceve una copia completa del sondaggio da un Dispositivo collegato che li conserva. Può accadere, per esempio, quando quel dispositivo registra un nuovo voto o invia una copia completa della cronologia. Se entrambi hanno già registrato gli stessi aggiornamenti, la sincronizzazione manuale può lasciare invariata la copia semplificata della 5.4.0. Se nessun dispositivo conserva i dati mancanti, aggiornare l’app non permette di ricostruirli.

Il formato del relay, la cifratura e la versione di IndexedDB restano invariati.

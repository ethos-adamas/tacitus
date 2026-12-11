# ADR-0003: Persistenza IndexedDB v4 partizionata con dirty tracking, PoW su Web Worker e ApplicationPorts

## Status

Accepted (2026-12-11)

## Context

L'architettura client di Tacitus conserva l'intera cronologia locale cifrata AES-256-GCM in IndexedDB (`tacitus-v3`) e coordina cifratura Double Ratchet / Sender Key, sincronizzazione multi-dispositivo e salvataggi attraverso i listener Redux (`frontend/src/application/listeners/`).

Prima del refactoring, tre limitazioni strutturali incidevano direttamente su reattività e testabilità:

1. **Write amplification $O(N_{\text{totale}})$ su IndexedDB v3**: l'intero stato persistito (tutte le Conversazioni, tutti i Gruppi, Messaggi salvati, Relazioni, stato CRDT e sessioni crittografiche esportate) era salvato come un unico blob cifrato nell'object store `snapshot` sotto chiave `'current'`. Ogni singolo Messaggio cifrato inviato o ricevuto richiedeva di serializzare in JSON, cifrare AES-256-GCM e riscrivere su disco l'intera cronologia di tutti i Contatti e Gruppi.
2. **Proof-of-Work sincrono sul main thread**: la risoluzione del Proof-of-Work SHA-256 a 16 bit (`solveContactRequestPow`) per `contact.request` veniva eseguita sul thread UI, causando possibili micro-freeze su dispositivi mobili.
3. **Connascence of Identity sui singleton di modulo**: i Redux listener (`sessioniSicureListeners`, `messaggiListeners`, `gruppiListeners`, `dispositiviSyncListeners`, `persistenzaListeners`) leggevano direttamente singleton globali (`identitaLocaleCorrente`, `relayAttivo`, `sessioniSicureAttive`, `sessioniGruppoAttive`, `localPersistence`, `Date.now()`). Ciò impediva di eseguire più store isolati in parallelo nello stesso processo di test (es. Alice e Bob in comunicazione reale) senza inquinamento dello stato globale.

Le alternative valutate sono state:

1. **Mantenere lo snapshot monolitico v3 aumentando solo il debounce**: riduce la frequenza ma non elimina la complessità $O(N_{\text{totale}})$ per scrittura e aumenta la finestra di perdita dati su chiusura improvvisa della tab.
2. **Persistenza per singolo messaggio in IndexedDB**: moltiplica IV/tag AES-256-GCM e numero di transazioni/letture al boot, complicando il `rewrapEncryptedState` di App Lock e la validazione di integrità d'insieme.
3. **IndexedDB v4 partizionato per aggregato (`partitions` object store) con dirty tracking referenziale e coalescing + Web Worker dedicato per il PoW (`powWorker.ts`) + composition root `ApplicationPorts` (`applicationPorts.ts`)**.

## Decision

Adottiamo tre interventi coordinati nel frontend:

1. **Persistenza cifrata IndexedDB v4 partizionata con dirty tracking (`idbConnection.ts`, `statePartitions.ts`, `snapshotCodec.ts`, `localPersistence.ts`, `encryptedAssetStore.ts`)**:
   - Aggiorniamo il database `tacitus-v3` alla versione `4` aggiungendo l'object store `partitions` accanto a `identity`, `snapshot` e `assets`, con connessione `IDBDatabase` memorizzata in cache e invalidata su `close`/`error`/`versionchange`.
   - Partizioniamo lo stato persistito in record cifrati indipendenti AES-256-GCM (`sealValue`): `meta` (metadati Conversazioni/Gruppi, Relazioni, outbox, stato sync dispositivi e sessioni crittografiche esportate `sessioniSicure`/`sessioniGruppo`), `conv:<tacitusId>`, `group:<groupId>` e `saved`.
   - `diffDirtyPartitions` confronta in memoria i riferimenti immutabili degli array di messaggi (`TrackedMessageArray`) e dei metadati rispetto all'ultimo salvataggio (`SavedPartitionSnapshot`): cifra e scrive in un unico commit transazionale (`idbCommitBatch`) **solo le partizioni modificate**, rimuove le chiavi orfane alla cancellazione di Contatti/Gruppi e salta completamente i salvataggi no-op.
   - `loadState` legge trasparentemente anche snapshot monolitici legacy v3 da `snapshot['current']`; al primo `saveState`, la migrazione v3→v4 scrive le partizioni e cancella atomicamente il blob legacy nella stessa transazione.
   - `enqueueStateSave` applica coalescing sulle raffiche ravvicinate; `saveAlbum`/`deleteContactAlbums` operano su coda dedicata usando l'indice cifrato `asset-scope-index` senza decifrare asset di altri Contatti; `isStoredStateLocked` e `rewrapEncryptedState` supportano l'intero ciclo App Lock ricifrando atomicamente `partitions`, `snapshot` e `assets`.
2. **Proof-of-Work offloaded su Web Worker (`powSolver.ts`, `powWorker.ts`)**:
   - `solveContactRequestPowAsync` istanzia pigramente e riusa un Web Worker ES module (`powWorker.ts`) che inizializza `protocolAdapter.ts` e risolve `solveContactRequestPow` fuori dal main thread, correlando richieste concorrenti tramite `id` e ripiegando trasparentemente sul calcolo sincrono se `Worker` non è disponibile, bloccato da CSP o fallisce.
3. **Composition root `ApplicationPorts` (`frontend/src/application/runtime/applicationPorts.ts`, `frontend/src/application/store/store.ts`)**:
   - Definiamo l'interfaccia `ApplicationPorts` (`getIdentity`, `getRelay`, `secureSessions`, `groupSessions`, `persistence`, `messageVisibility`, `clock`) con factory `createDefaultApplicationPorts`, `resolveApplicationPorts`, `createAppStore(ports, preloadedState)` e `createTestStore(preloadedState, ports)`.
   - Tutti i listener core ricevono le dipendenze tramite `ports` iniettate da `registerCoreListeners`, eliminando l'obbligo di mutare singleton globali nei test e preservando retrocompatibilità per il runtime di default e `createTestStore(preloadedState?)`.

### Perché (Seconda Legge dell'Architettura Software e trade-off ponderati)

1. **Sicurezza e Privacy E2E (peso massimo)**:
   - Ogni partizione (`meta`, `conv:<id>`, `group:<id>`, `saved`) resta cifrata AES-256-GCM con `identity.storageKey` (e rivestita da `sealWithLockKey` quando App Lock è attivo) e conserva la versione schema `4` + l'identificativo di aggregato (`tacitusId`/`groupId`) verificato in `reassemblePartitionedState`, così che partizioni scambiate, manomesse o mancanti vengano rifiutate esplicitamente.
   - Lo stato crittografico WASM (`PeerSession`, `GroupSenderKey`, `GroupReceiverKey`) continua a vivere rigorosamente fuori da Redux ed è salvato cifrato nella partizione `meta`.
   - `rewrapEncryptedState` attende eventuali salvataggi e asset in volo e aggiorna tutti e tre gli object store (`partitions`, `snapshot`, `assets`) in un'unica transazione `idbCommitBatch`, evitando finestre con chiave App Lock mista.
2. **Reattività e Performance Percepita**:
   - Il partizionamento + dirty tracking riduce il costo di persistenza di un messaggio da $O(\text{intera cronologia})$ a $O(\text{singola Conversazione o Gruppo modificato})$, eliminando lag percepiti durante conversazioni attive con archivi estesi.
   - Il riuso dell'handle `IDBDatabase`, il coalescing di `enqueueStateSave` (10 chiamate ravvicinate ridotte a ≤ 2 scritture cifrate) e la coda asset indipendente evitano accodamenti tra salvataggi testuali e trasferimenti Album.
   - L'offload del PoW su `powWorker.ts` mantiene il main thread a 60 fps durante l'invio di Richieste di contatto (`AddContactDialog.tsx`, `Conversation.tsx`, `SharedContactCard.tsx`).
3. **Manutenibilità e Testabilità**:
   - `ApplicationPorts` trasforma una *Connascence of Identity* globale in iniezione esplicita di dipendenze, permettendo test end-to-end in-memory con due store completi e paralleli (Alice e Bob che completano il Double Ratchet e si scambiano Messaggi cifrati con clock e persistenza indipendenti senza toccare alcun singleton globale).
   - La separazione della persistenza in `idbConnection.ts`, `snapshotCodec.ts`, `statePartitions.ts`, `encryptedAssetStore.ts` e `localPersistence.ts` conferisce a ogni modulo una singola responsabilità chiara.

## Consequences

### Positivi

- Abbattimento drastico della write amplification su CPU Web Crypto e I/O IndexedDB al crescere di Contatti e Gruppi.
- Migrazione v3→v4 completamente trasparente per le Identità locali esistenti, con pulizia atomica del blob legacy e piena continuità di App Lock.
- Nessun blocco del main thread UI durante il Proof-of-Work SHA-256 di `contact.request`.
- Piena isolabilità dei test di integrazione multi-store tramite `ApplicationPorts`, `createAppStore` e `createTestStore`.
- Codice di persistenza decomposto in moduli piccoli, testabili e ad alta coesione.

### Negativi (trade-off accettati)

- **Fan-in parallelo al boot (`loadState`)**: caricare lo stato completo richiede la lettura multi-chiave `idbReadMany` e la decifratura parallela `Promise.all(openValue)` di tutte le partizioni attive invece di una sola decifratura monolitica. Il costo è ampiamente compensato dal parallelismo Web Crypto e dal guadagno continuo ad ogni scrittura.
- **Dipendenza dall'immutabilità referenziale Redux**: `diffDirtyPartitions` rileva i cambiamenti tramite confronto di riferimento e lunghezza degli array (`TrackedMessageArray`). Una mutazione in-place di un array fuori da Redux Toolkit/Immer verrebbe ignorata; l'invariante è protetto dai reducer Immer e dai test di regressione.
- **Fallback sincrono in ambienti senza Web Worker**: se il browser o una CSP bloccano `new Worker(...)`, `powSolver.ts` esegue `solveContactRequestPow` in modo sincrono (mantenendo la funzionalità al costo di un breve blocco del thread).

## Compliance

- `frontend/src/infrastructure/persistence/__test__/localPersistence.test.ts`:
  - Verifica migrazione trasparente v3→v4 e rimozione atomica del blob legacy (`carica trasparentemente uno snapshot monolitico legacy v3 sotto DB v4 e lo migra a partizioni v4 al successivo saveState rimuovendo il blob legacy`).
  - Fitness function anti write-amplification (`elimina la write amplification cifrando e scrivendo soltanto le partizioni modificate`, `cifra solo la partizione di gruppo o salvati modificata, salta scritture no-op e rifiuta partizioni scambiate o mancanti`).
  - Verifica eliminazione partizioni orfane, coalescing `enqueueStateSave` (10 chiamate → ≤ 2 scritture), riuso handle `IDBDatabase`, indice cifrato `asset-scope-index` e ciclo completo App Lock (`isStoredStateLocked` + `rewrapEncryptedState` su v4 e v3 legacy).
- `frontend/src/application/runtime/__test__/applicationPorts.test.ts`:
  - Verifica esecuzione parallela di due store completi e indipendenti (Alice e Bob) con Double Ratchet, clock e `PersistencePort` iniettati tramite `ApplicationPorts` e zero mutazioni su `leggiIdentitaLocale()` e `leggiRelay()`, più retrocompatibilità di `createTestStore`.
- `frontend/src/infrastructure/protocol/__test__/powSolver.test.ts`:
  - Verifica lazy init e riutilizzo di `powWorker.ts`, correlazione fuori ordine di richieste concorrenti, recovery su errore Worker e fallback sincrono trasparente.
- `frontend/src/__test__/architectureFitness.test.ts`:
  - `Fitness 1`: verifica la purezza di `frontend/src/domain/` (nessun import verso `application/`, `infrastructure/`, `ui/`, `generated/`, React, Redux o Radix UI).
  - `Fitness 2`: garantisce la direzione aciclica di `frontend/src/infrastructure/persistence/` (nessuna dipendenza verso `application/store` né `identityProvider`).
  - `Fitness 5`: tutela le invarianti strutturali e prestazionali di `AGENTS.md` (assenza di scan lineari `messages.find()`/`messaggi.find()` nei componenti di conversazione e assenza di moduli generici `utils`/`common`/`constants`/`helpers`).

## Notes

- **Data**: `2026-12-11`
- **File e ADR correlati**:
  - `frontend/src/infrastructure/persistence/idbConnection.ts`
  - `frontend/src/infrastructure/persistence/statePartitions.ts`
  - `frontend/src/infrastructure/persistence/localPersistence.ts`
  - `frontend/src/infrastructure/persistence/encryptedAssetStore.ts`
  - `frontend/src/infrastructure/protocol/powSolver.ts` e `frontend/src/infrastructure/protocol/powWorker.ts`
  - `frontend/src/application/runtime/applicationPorts.ts` e `frontend/src/application/store/store.ts`
  - `docs/adr/0001-pure-pwa-without-tauri.md`
  - `frontend/docs/adr/0002-semantic-css-and-minimal-ui-dependencies.md`

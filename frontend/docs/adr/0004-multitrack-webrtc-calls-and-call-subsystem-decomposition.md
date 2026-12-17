# ADR-0004: Chiamate WebRTC multi-traccia (webcam + schermo simultanei) e decomposizione del sottosistema chiamate

## Status

Accepted (2026-12-17)

## Context

Le chiamate audio/video E2E 1-a-1 e di Gruppo (fino a 8 partecipanti in P2P Full-Mesh con SFrame, `docs/adr/0003-protocol-v4-voice-blobs-and-e2ee-calls.md`) supportano attualmente una sola traccia video per partecipante: attivare la condivisione schermo spegne la fotocamera e viceversa. Le GitHub Issue **#33** (webcam e condivisione schermo contemporanee in chiamate 1-a-1 e di Gruppo, compatibili con SFrame E2E e handoff multi-dispositivo) e **#34** (menu contestuale tasto destro / long-press per alternare `object-fit: cover` e `object-fit: contain` per singolo riquadro video, anche a schermo intero) hanno fatto emergere cinque debiti strutturali gravi nell'architettura frontend:

1. **Entity Trap e God Object `callManager.ts` (`7.155` LOC, `1.464` branch)**: `frontend/src/infrastructure/calls/callManager.ts` accorpa **9 responsabilità distinte** in una singola closure con `16` mappe mutabili e oltre `14` timer di watchdog (segnalazione 1-a-1, mesh di Gruppo, gestione `RTCPeerConnection`/transceiver, parsing SDP/codec/DTLS, rotazione chiavi SFrame, acquisizione dispositivi media locali, handoff/companion tra Dispositivi collegati, diagnostica e dispatch Redux). Inoltre è l'**unico file in tutta `frontend/src/infrastructure/`** (su oltre 50 moduli) a violare il confine esagonale importando direttamente `application/store/chiamateSlice.ts`, mentre `siblingCallBridge.ts` introduce *Connascence of Identity* tramite singleton globali di modulo.
2. **Singolo sender/receiver video in `sframeWorker.ts` e bug di priorità in `resolveFrameMediaKind`**: `sframeWorker.ts` mantiene un solo `videoSender` per tutti i flussi video e `resolveFrameMediaKind(frame, optionKind)` ispeziona `frame.type` (`'key' | 'delta' | 'empty'`) e `RTCEncodedVideoFrame` **prima** di `optionKind`. Con due tracce video simultanee (webcam + schermo) ciò impedirebbe di distinguere il ruolo `'screen'` da `'video'`, accoppiando contatori e finestre anti-replay tra due flussi a frame-rate diversi.
3. **Ciclo di import a 23 file attorno a `application/store/store.ts`**: l'analisi statica Tarjan SCC ha rilevato una componente fortemente connessa di `23` file (`store.ts` ↔ `listeners/*` ↔ `album/*` ↔ `files/*` ↔ `transfers/*`) perché i listener e i controller importano i tipi `RootState`/`AppDispatch` direttamente da `store.ts` mentre `store.ts` importa tutti i listener per registrarli (più un secondo ciclo di tipi tra `domain/persistenza.ts` e `domain/sincronizzazioneDispositivi.ts`).
4. **Monolite UI `CallStage.tsx` (`1.151` LOC) e trappola CSS `backdrop-filter` in modalità Glass**: `CallStage.tsx` unisce layout griglia/spotlight, ciclo di vita video `CallParticipantTile`, controllo volume e selezione dispositivi. Inoltre in `frontend/src/styles/calls.css`, `:root[data-surface='glass'] .call-stage:not(.expanded)` applica `backdrop-filter: blur(18px) saturate(180%)`: un menu contestuale posizionato con `position: fixed` dentro `.call-stage` risulterebbe spostato rispetto al viewport perché `backdrop-filter` crea un containing block locale, mentre un portal verso `document.body` scomparirebbe dietro la modalità Fullscreen nativa del browser.
5. **Vincolo di banda upstream e quota `coturn` (`user-quota = 12`)**: in chiamate di Gruppo fino a `8` partecipanti, aprire una seconda `RTCPeerConnection` dedicata allo schermo raddoppierebbe le allocazioni TURN (superando `user-quota = 12` in `deploy/coturn.yaml`) e duplicherebbe i worker SFrame e i conflitti di negoziazione.

Le alternative valutate sono state:

1. **Estendere direttamente `callManager.ts` (7.155 LOC) e condividere un solo `videoSender` SFrame**: velocizza il primo prototipo ma porta il file oltre `8.500` LOC, aggrava il rischio di regressioni/race condition tra webcam e schermo e mantiene l'inversione esagonale `infrastructure -> application`.
2. **Aprire una seconda `RTCPeerConnection` per la condivisione schermo**: isola le tracce a livello trasporto, ma raddoppia allocazioni ICE/TURN (violando `user-quota = 12` su `coturn`), duplicando handshake DTLS, worker SFrame e logica di glare/ICE restart.
3. **Applicare *Tidy First?* decomponendo prima `callManager.ts`, `CallStage.tsx` e il ciclo `store.ts` (commit strutturali `S`), e realizzare poi la chiamata multi-traccia su singola `RTCPeerConnection` con 3 transceiver dedicati (`audio` / `camera` / `screen`), sottochiavi SFrame dedicate per ruolo e menu contestuale `position: absolute` dentro `.call-stage` (commit comportamentali `B`)**.

## Decision

Adottiamo un piano a due fasi (strutturale `S` seguita da comportamentale `B`) su sei pilastri architetturali nel frontend:

1. **Inversione pulita tramite `CallStateSink` e decomposizione di `callManager.ts` (7.155 LOC → 8 moduli coesi ≤ 900 LOC)**:
   - Definiamo il port `CallStateSink` in `frontend/src/infrastructure/calls/callPorts.ts` (con adapter Redux in `frontend/src/application/calls/reduxCallStateSink.ts`), eliminando l'unico import `infrastructure/ -> application/` dell'intero frontend e iniettando il bridge multi-dispositivo via dipendenze anziché tramite singleton globali in `siblingCallBridge.ts`.
   - Scomponiamo `callManager.ts` (rimuovendo il suffisso Entity Trap `*Manager`) in moduli a singola responsabilità:
     - `callSignals.ts` (schemi E2E, parser, helper SDP/codec/DTLS);
     - `localMediaStreams.ts` (cattura e ciclo di vita indipendente di microfono, `localCameraStream` e `localScreenStream`, fallback, cambio dispositivo, speaking monitor);
     - `peerMediaTransport.ts` (singola `RTCPeerConnection` con `audioSender` / `cameraSender` / `screenSender`, attachment transform SFrame, polite-peer rollback, ICE queue/restart, diagnostica);
     - `sframeKeyCoordinator.ts` (derivazione chiavi d'epoca per-peer e di Gruppo, ratchet, code retry e buffer chiavi anticipate);
     - `directCallFlow.ts` (macchina a stati chiamate 1-a-1 e fan-out multi-dispositivo);
     - `groupCallMesh.ts` (reconciliazione roster Gruppo ≤ 8 partecipanti, watchdog, repair pairwise);
     - `siblingCallHandoff.ts` (trasferimento/companion intra-identità);
     - `callCoordinator.ts` (façade sottile che compone i sette moduli).
2. **Eliminazione dei cicli di import (`store.ts` 23-file SCC e ciclo `domain/`)**:
   - Estraiamo `frontend/src/application/store/rootReducer.ts` (`rootReducer`, `RootState`) in modo che tutti i listener, controller di trasferimento e slice importino i tipi da `rootReducer.ts` e mai da `store.ts`.
   - Estraiamo i contratti condivisi di sincronizzazione per sciogliere il ciclo tra `domain/persistenza.ts` e `domain/sincronizzazioneDispositivi.ts` e rinominiamo `ui/kit/photoDropHelpers.ts` eliminando il suffisso `*Helpers`.
3. **Singola `RTCPeerConnection` con 3 transceiver dedicati (`audio` / `camera` / `screen`) e metadata E2E deterministico**:
   - Ogni connessione peer mantiene tre ruoli media indipendenti senza aggiungere alcuna allocazione `coturn`: `audioSender`, `cameraSender` (`video`, bidirezionale) e `screenSender` (`video`, configurato con transceiver dedicato `sendonly` lato mittente).
   - Attivare/disattivare la condivisione schermo non spegne né sostituisce mai la traccia webcam (e viceversa), sia in chiamate 1-a-1 sia di Gruppo, con **zero modifiche al contratto wire del backend** (tutto viaggia nei `body` cifrati E2E).
   - I segnali E2E `call.offer`, `call.answer`, `call.media_state` e `group.call.signal` trasportano il metadata esplicito dei ruoli traccia (`cameraVideo: boolean`, `screenShare: boolean`, `cameraMid?: string`, `screenMid?: string`, `screenStreamId?: string`), consentendo al ricevitore di associare deterministicamente ogni `RTCRtpReceiver` remoto a `remoteCameraStream` o `remoteScreenStream` al momento di `ontrack`, senza race condition.
4. **Sottochiavi SFrame dedicate per ruolo (`'audio' | 'video' | 'screen'`) e correzione di `resolveFrameMediaKind`**:
   - Estendiamo `SFrameMediaKind` a `'audio' | 'video' | 'screen'` (`deriveMediaKindEpochSecret(secret, 'screen')`), dotando `sframeWorker.ts` di tre istanze indipendenti `audioSender`, `videoSender` (camera) e `screenSender` e di ricevitori isolati per ruolo su ciascun `DecryptStreamSlot`.
   - Correggiamo `resolveFrameMediaKind(frame, optionKind)` affinché rispetti con **massima priorità `optionKind === 'screen'`** prima di ispezionare `frame.type` o `RTCEncodedVideoFrame`, garantendo zero collisioni di contatore, nonce o finestra anti-replay tra webcam e condivisione schermo (sia su SFrame v4 che v5 AES-256-GCM).
5. **Controllo banda adattivo dual-stream e handoff multi-dispositivo per sorgente**:
   - Quando webcam e condivisione schermo sono attive contemporaneamente (specialmente in chiamate di Gruppo > 2 peer), `peerMediaTransport.ts` applica tramite `RTCRtpSender.setParameters` un cap adattivo sul `cameraSender` (es. `maxBitrate: 250_000`, `scaleResolutionDownBy: 2`, `maxFramerate: 15`) preservando la nitidezza dello `screenSender` (`contentHint = 'detail'`).
   - Il coordinamento tra Dispositivi collegati (`call.sibling_camera_claim`) applica la cessione esclusiva **per singola sorgente (`'camera'` vs `'screen'`)**, permettendo a un dispositivo di condividere lo schermo senza spegnere la webcam attiva su un dispositivo gemello (e preservando l'handoff di entrambe le sorgenti).
6. **Decomposizione di `CallStage.tsx` (`1.151` LOC → 5 componenti) e `CallTileContextMenu` compatibile con Glass e Fullscreen (#33 & #34)**:
   - Scomponiamo `frontend/src/ui/calls/CallStage.tsx` in `CallStage.tsx` (layout griglia/spotlight con auto-spotlight sullo schermo condiviso e tile webcam separato `${chiave}` vs `${chiave}::screen`), `CallParticipantTile.tsx` (ciclo di vita video e prop `videoFit: 'cover' | 'contain'`), `CallTileContextMenu.tsx`, `CallControlsBar.tsx` e `CallDeviceSettingsPopover.tsx`.
   - `CallTileContextMenu.tsx` viene montato **direttamente dentro `.call-stage` con `position: absolute`** (coordinate calcolate rispetto a `stageRef.getBoundingClientRect()` e clamping ai bordi del contenitore), aggirando la trappola `backdrop-filter` del tema Glass e restando sempre visibile sopra i video (`z-index` corretto) sia nella vista integrata sia in modalità schermo intero su tutti e 4 i temi (`light`, `dark`, `retro`, `evangelion`).

### Perché (Seconda Legge dell'Architettura Software e trade-off ponderati)

1. **Sicurezza Post-Quantistica e Privacy E2E (peso massimo)**:
   - Isolare le chiavi SFrame per ruolo (`'audio' | 'video' | 'screen'`) tramite derivazione HKDF dedicata impedisce qualunque condivisione di contatore o interferenza della finestra anti-replay tra webcam e schermo condiviso, e mantiene tutti i metadati di traccia (`cameraMid`, `screenMid`, `screenStreamId`) rigorosamente cifrati end-to-end fuori dalla vista del relay.
2. **Reattività e Performance Percepita**:
   - Riutilizzare un'unica `RTCPeerConnection` per peer evita il raddoppio delle allocazioni `coturn` e dei worker SFrame, mentre il cap adattivo sul `cameraSender` durante lo screen-share impedisce la saturazione dell'upload nei Gruppi fino a 8 partecipanti.
   - Il posizionamento `position: absolute` dentro `.call-stage` garantisce un menu contestuale privo di scatti o offset errati con `backdrop-filter` Glass e zero regressioni di layout sui 4 temi.
3. **Modularità, Evolvibilità e Testabilità**:
   - Eliminare il God Object `callManager.ts`, l'inversione esagonale `infrastructure -> application` e il ciclo a 23 file su `store.ts` trasforma il sottosistema chiamate da hotspot fragile (1.464 branch) in componenti testabili isolatamente con stub minimali, pronti ad evolvere in sicurezza per Tacitus 5.0.

## Consequences

### Positivi

- Webcam e condivisione schermo operano contemporaneamente e indipendentemente in chiamate 1-a-1 e di Gruppo (desktop e mobile) con cifratura E2E SFrame isolata per traccia e zero modifiche al backend.
- Riquadri video adattabili individualmente (`cover` / `contain` con bande nere) tramite tasto destro o long-press in griglia, spotlight e schermo intero su tutti e 4 i temi.
- Confine esagonale del frontend 100% pulito (zero import `infrastructure -> application`, zero cicli di import tra file di produzione) e sottosistema chiamate decomposto in moduli ≤ `900` LOC.
- Compatibilità piena con `coturn` (`user-quota = 12`) e con la modalità companion/transfer multi-dispositivo.

### Negativi (trade-off accettati)

- **Costo di rinegoziazione SDP all'avvio/arresto dello schermo**: attivare il transceiver `screen` `sendonly` richiede una rinegoziazione SDP (gestita dal meccanismo polite-peer già presente in `peerMediaTransport.ts`), aggiungendo ~1 RTT rispetto a un `replaceTrack` su singolo transceiver; è il costo necessario per trasmettere due flussi video simultanei con ruoli distinti.
- **Doppio encoding video lato mittente durante la condivisione simultanea**: il dispositivo che condivide schermo e webcam codifica due flussi video verso ciascun peer della mesh; il cap adattivo sul `cameraSender` (`250 kbps` / `15 fps` nei Gruppi) contiene il carico CPU/banda riducendo la risoluzione della sola miniatura webcam mentre lo schermo è condiviso.
- **Sforzo iniziale di refactoring strutturale (`S`) prima della feature (`B`)**: richiede una serie dedicata di commit strutturali prima di abilitare #33, ripagata immediatamente da test più rapidi, zero regressioni nel caos distribuito e sblocco della manutenzione futura.

## Compliance

- `frontend/src/__test__/architectureFitness.test.ts`:
  - `Fitness 1` – `Fitness 5` esistenti (zero violazioni di layer `domain/`, persistenza aciclica, WASM isolato, adapter UI, naming/arrow functions/O(1)).
  - `Fitness 6 — hexagonal_infrastructure_never_imports_application`: verifica che **nessun** file di produzione sotto `frontend/src/infrastructure/` importi da `src/application/` (blocca definitivamente regressioni come `callManager.ts -> chiamateSlice.ts`).
  - `Fitness 7 — zero_production_import_cycles`: esegue Tarjan SCC sull'intero grafo di import di produzione `frontend/src/**/*.ts(x)` imponendo **0 cicli** (blocca la ricomparsa del ciclo a 23 file di `store.ts` e del ciclo in `domain/`).
  - `Fitness 8 — entity_trap_and_module_size_guardrail`: vieta nuovi file di produzione con suffisso `*Manager.ts` / `*Helpers.ts` e impone il tetto ≤ `900` LOC sui moduli di `infrastructure/calls/` e `ui/calls/`.
  - `Fitness 9 — wasm_size_budget_and_pqc_crypto_boundary`: verifica il budget di peso di `tacitus_protocol_bg.wasm` (≤ `650 KiB` non compresso) e l'isolamento della crittografia PQ.
- Test unitari e di caos distribuito del sottosistema chiamate (`frontend/src/infrastructure/calls/__test__/`): verificano attivazione/disattivazione indipendente webcam + schermo, priorità `resolveFrameMediaKind('screen')`, derivazione SFrame `media:screen` senza replay/collisioni, rinegoziazione glare-free, cap bitrate dual-stream e handoff per sorgente tra Dispositivi collegati.
- Test componenti ed E2E Playwright (`frontend/src/ui/calls/__test__/`, `frontend/e2e/`): verificano rendering simultaneo riquadro schermo + webcam (1-a-1 e Gruppo), menu contestuale tasto destro / long-press per `cover`/`contain` fuori e dentro fullscreen con Glass `backdrop-filter`, e stabilità layout sui 4 temi (`themeLayoutStability.test.ts`).

## Notes

- **Data**: `2026-12-17`
- **Issue correlate**: GitHub Issues `#33` e `#34`
- **File e ADR correlati**:
  - `frontend/src/infrastructure/calls/` (`callPorts.ts`, `callSignals.ts`, `localMediaStreams.ts`, `peerMediaTransport.ts`, `sframeKeyCoordinator.ts`, `directCallFlow.ts`, `groupCallMesh.ts`, `siblingCallHandoff.ts`, `callCoordinator.ts`, `sframeCodec.ts`, `sframeWorker.ts`, `webrtcAdapter.ts`)
  - `frontend/src/application/calls/reduxCallStateSink.ts` e `frontend/src/application/store/rootReducer.ts`
  - `frontend/src/ui/calls/` (`CallStage.tsx`, `CallParticipantTile.tsx`, `CallTileContextMenu.tsx`, `CallControlsBar.tsx`, `CallDeviceSettingsPopover.tsx`)
  - `frontend/src/styles/calls.css`
  - `frontend/src/__test__/architectureFitness.test.ts`
  - `docs/adr/0003-protocol-v4-voice-blobs-and-e2ee-calls.md`
  - `docs/adr/0004-post-quantum-hybrid-cryptography-and-wire-v5.md`
  - `frontend/docs/adr/0003-partitioned-indexeddb-v4-and-application-ports.md`

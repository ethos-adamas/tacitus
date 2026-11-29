# Client Tacitus (2.0.0)

La stessa SPA React funziona come **Progressive Web App (PWA) installabile** nel browser (con manifest, icone e Service Worker `/sw.js`) e nelle app Tauri per Android e iOS, appoggiandosi al core Rust `tacitus-protocol` compilato in WebAssembly. La chiave persistente dell'Identità resta dietro un provider non esportabile: WebCrypto nel browser, Android Keystore/StrongBox o iOS Secure Enclave nelle app Tauri.

Gli stati crittografici delle `PeerSession` 1-a-1 (`offline_delivery`), delle `PeerSession` pairwise di Gruppo, delle `GroupSenderKey` e delle `GroupReceiverKey` vivono fuori da Redux nei moduli WASM e vengono salvati localmente dentro lo snapshot cifrato AES-256-GCM del dispositivo, così i messaggi ricevuti mentre il dispositivo era offline vengono decifrati subito al rientro.

Il tema segue il sistema (`light`, `dark` o `retro`) finché non viene selezionato manualmente. Su desktop (`> 720px`) la sidebar è ridimensionabile con persistenza locale della larghezza. Le notifiche sono opt-in: su Web/PWA usano Notification API e **Web Push (RFC 8291 + VAPID)** tramite `/sw.js` (su iOS Safari 16.4+ dopo aggiunta alla schermata Home) con payload generico zero-PII, più un opzionale **Suono notifiche** Web Audio su browser desktop; su Android/iOS Tauri usano il plugin nativo di notifica.

Il protocollo wire e crittografico completo è documentato nel [`README` principale](../README.md#protocollo-wire-v3).

## Struttura

Il frontend è organizzato per layer e responsabilità della Messaggistica privata:

- `src/domain/`: linguaggio e invarianti di Identità, Relazioni, Conversazioni, Gruppi e Messaggi;
- `src/application/store/`: stato Redux normalizzato e selector derivati;
- `src/application/hooks/`: capability usate dai componenti e lifecycle React;
- `src/application/listeners/`: effetti di Sessioni sicure, Gruppi, Messaggi, notifiche e persistenza cifrata;
- `src/infrastructure/`: adapter per Relay, Provider di Identità, WASM, IndexedDB, Web Push e piattaforma;
- `src/ui/`: componenti che possiedono HTML e stato strettamente visuale.

Redux contiene soltanto stato serializzabile. Chiavi, `WebSocket`, timer, `PeerSession`, `GroupSenderKey` e `GroupReceiverKey` restano rigorosamente nei rispettivi moduli fuori da Redux. Le transizioni dello slice e i selector costituiscono il seam principale dei test del modello client.

## Web

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.0 --locked
npm install
npm run dev
```

`npm run build` rigenera automaticamente `src/generated/` e produce `dist/`. Il Dockerfile contiene soltanto Nginx e il `dist/` già costruito dalla pipeline.

## Android e iOS

Il guscio Tauri è in `src-tauri/`; il plugin nativo è in `src-tauri/plugins/identity/`. Dopo aver installato i prerequisiti Tauri della piattaforma:

```bash
npm run tauri android init
npm run tauri android dev
```

Su macOS:

```bash
npm run tauri ios init
npm run tauri ios dev
```

Le app usano `wss://tacitus.ethos-adamas.it/ws`; `VITE_RELAY_URL` permette di puntare un relay di sviluppo diverso.

Android richiede API 23 o successiva; StrongBox viene usata da API 28 quando disponibile. Su dispositivo iOS la creazione P-256 richiede Secure Enclave; il simulatore usa una chiave software non esportabile per lo sviluppo.

## Test

```bash
npm test
npm run typecheck
npm run lint
npm run format:check
npm run build
npm run test:e2e
```

I vettori di interoperabilità handshake/ratchet, Sender Keys e snapshot crittografici sono testati nativamente in `protocol/tests/protocol.rs`. Vitest copre dominio, reducer, listener, adapter e UI; Playwright (`messaggistica.spec.ts` e `tacitus-2-0.spec.ts`) esercita gli use case completi contro il Relay locale su Chromium desktop e viewport mobile (inclusi PWA manifest/Service Worker, Gruppi E2EE e consegna offline P2).

### Prestazioni

`npm run test:perf` riempie una Conversazione e misura la latenza tasto→frame del compositore per ogni passo di cronologia (`TACITUS_PERF_HISTORY=0,200,500`). Su Chromium rallenta la CPU 4× e attribuisce il tempo CPU alle funzioni dell'app; `TACITUS_PERF_BROWSER=firefox` misura solo la latenza. Contro il dev server l'attribuzione è leggibile ma React dev gonfia i tempi: per numeri realistici avviare prima `npx vite preview --host 127.0.0.1 --port 5173` dopo `npm run build`, che Playwright riusa.

Sul client in esecuzione, `localStorage.setItem('tacitus.perf', '1')` seguito da un reload registra in console i frame lunghi (solo Chromium) e gli eventi di input oltre 50 ms con attesa, handler e rendering.

## Versione e interfaccia

`package.json` è la fonte della versione mostrata nel brand e della versione dell'app Tauri (`src-tauri/tauri.conf.json` la legge direttamente). Il brand resta visibile su mobile. Tema, notifiche e cancellazione dati sono raccolti sotto l'ingranaggio Impostazioni.

La chat segue la viewport visibile, comprese le variazioni della tastiera; scorre soltanto la cronologia. Il componente emoji richiede stili inline, autorizzati dalla policy CSS di Nginx come già avviene in Tauri; la policy degli script resta invariata.

Tacitus non gestisce lo spazio del dispositivo: nessuna quota applicativa, monitoraggio dello spazio o cancellazione automatica. Gli errori di quota vengono segnalati esplicitamente; ogni salvataggio attende il commit IndexedDB prima di considerarsi riuscito.

## Gruppi, Album online-only e consegna offline P2

I **Gruppi E2EE** supportano chat multi-partecipante solo testuali basate su certificati firmati dal Creatore, canali pairwise SIGMA-I e `Sender Keys` persistite (con ruoli Creatore/Membro, revoca, scioglimento globale e sola lettura locale dopo rimozione o scioglimento).

Per le coppie `2.0.0` (`offline_delivery`) e i Gruppi, i messaggi testuali vengono accodati cifrati sul relay quando i destinatari sono offline e decifrati automaticamente al rientro, mentre per i Contatti `1.4.0` resta attiva la modalità online-only (con auto-riattivazione tramite `Ricevuta di riconnessione` per `reconnect_receipt`, o pulsante `Riattiva` per peer precedenti).

La scelta multipla delle foto mostra anteprime annullabili prima dell'invio. **Gli Album foto restano rigorosamente online-only** in chat 1-a-1 (pulsante foto, drag & drop e incolla immagini vengono disabilitati quando il Contatto è offline). Il consenso iniziale, la revoca per Contatto e l'interruttore globale sono descritti nel [protocollo Album](../README.md#foto-album-e-consenso-online-only). I test browser coprono anche un mittente che tenta di anticipare il consenso, WebP corrotti, mancanza di spazio, indici locali opachi, persistenza dopo reload e cancellazione.

La riattivazione conserva Contatto e Conversazione. Una conferma ripetuta di una Relazione non riporta una Sessione pronta in negoziazione; frame, firme e callback di una vecchia connessione vengono scartati dopo la riconnessione. Il test di chiusura di entrambi i client attende oltre i 30 secondi di tolleranza del relay e verifica lo scambio senza rimuovere i Contatti. Non viene introdotta una scadenza di 30 secondi agli Intenti nuovi.

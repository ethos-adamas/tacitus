# Client Tacitus (v5.5.1)

SPA React/TypeScript/Vite distribuita come **Progressive Web App (PWA) pura** installabile su smartphone e desktop (con `manifest.webmanifest`, icone e Service Worker `/sw.js`), appoggiata al core Rust `tacitus-protocol` V5 Suite `0x05` compilato in WebAssembly.

Per la panoramica utente vedi [`../README.md`](../README.md); per il linguaggio di dominio e i dettagli architetturali vedi [`CONTEXT.md`](CONTEXT.md) e [`../DESIGN.md`](../DESIGN.md).

## Funzionalità principali (v5.5.1)

- **Identità post-quantistica Suite `0x05` e Blocco app con passcode**: chiave `ECDSA P-256` WebCrypto non esportabile + seme `ML-DSA-65` sigillato in IndexedDB; cambio nickname firmato con propagazione live; **Blocco app con passcode** opzionale (`PBKDF2-HMAC-SHA-256`, `600.000` iterazioni) e blocco automatico per inattività.
- **Foto del profilo** — In *Impostazioni → Identità* il client prepara una miniatura WebP senza metadati fino a 192 × 192 pixel e 16.000 byte. La condivide dopo la conferma. Una revisione conserva anche la rimozione e impedisce il ripristino di vecchie copie. Il [contratto di sincronizzazione](docs/adr/0005-profile-photos.md) copre dispositivi offline e versioni diverse.
- **Chat 1:1, Gruppi E2EE e Messaggi salvati**: cronologia a finestra scorrevole (zero mount dell'intera cronologia), risposte (incluso doppio clic su desktop), reazioni emoji, messaggi fissati a catena, menzioni `@nickname`/`@all` con completamento da tastiera, ricerca in chat e globale (`Ctrl+K`), chat fissate riordinabili, **chat archiviate** (con pull-down mobile) e **nomi locali** per i contatti.
- **Modalità offline** — Il service worker di produzione installa le sole risorse statiche del build. Testi, vocali e allegati in coda sono conservati cifrati in IndexedDB. I trasferimenti riprendono dopo lo sblocco e il drenaggio della coda del relay. Vedi [ADR 0005](../docs/adr/0005-asynchronous-attachments.md).
- **Consenso per gli allegati** — In privato foto e video richiedono il consenso anche come documenti. Sticker, GIF e altri file lasciano invariata la scelta sulle foto. La stessa regola vale per i trasferimenti classici, quelli asincroni e la ripresa delle proposte salvate. Restano attivi i blocchi e, nei gruppi, le verifiche di appartenenza e revoca.
- **Emoji, sticker e GIF** — Il selettore offre ricerca, recenti e pacchetti locali. La scheda GIF filtra subito i contenuti disponibili. Con la ricerca online attiva, dopo 400 ms di pausa o premendo `Invio`, il client interroga il [proxy del relay](../backend/docs/adr/0003-proxy-gif.md) e integra i risultati nella stessa griglia. La preferenza è locale al dispositivo e si modifica in *Impostazioni → Privacy e sicurezza*. Importa PNG, WebP o GIF fino a 2.048 pixel per lato, anche da ZIP. Limiti per importazione di 120 elementi e 32 MiB, con un massimo di 2 MiB per sticker e 10 MiB per GIF. La libreria cifrata sul dispositivo può contenere fino a 32 pacchetti e 128 MiB. I pacchetti personali restano sul dispositivo che li importa.
- **Foto, video, file e vocali** — Il composer include fotocamera, didascalie e modifica delle immagini. La selezione multipla accetta fino a 32 video. Per i trasferimenti la coda locale ha un limite complessivo di 128 MiB. I video inviati come documenti compaiono nella scheda *File*, gli altri nella scheda *Foto e video*. Un unico lettore riproduce vocali e allegati audio anche quando si cambia chat. Sui dispositivi compatibili integra i comandi di sistema tramite Media Session e mostra il titolo generico *Tacitus*. Il Blocco app chiude il lettore. Le anteprime PDF usano un worker locale. *Dati e archiviazione* permette di verificare le copie sui dispositivi collegati, pulire gli allegati ed esportare il testo della cronologia con password.
- **Organizzazione e privacy** — Selezione multipla, inoltro, modifica del testo, ricerca per mittente, etichette, liste e promemoria nei salvati. I dispositivi collegati sincronizzano anche il riferimento alla chat e al messaggio di origine. Ultra Privacy copre con particelle il contenuto dei messaggi nella chat aperta. L’anteprima nell’elenco chat è indipendente. Se attiva, mostra il testo della bozza tre secondi dopo l’ultima modifica. Entrambe le opzioni sono inizialmente disattivate. I sondaggi nei gruppi sono visibili ai soli membri e i voti sono attribuibili.
- **Chiamate audio/video e condivisione schermo (SFrame v5)**: chiamate 1:1 e di gruppo (fino a 8 partecipanti) con **webcam e condivisione schermo simultanee**, volume per partecipante (`0%`–`200%`), menu contestuale *Adatta/Riempi* sul riquadro video e gestione multi-dispositivo (*Trasferisci* o *Aggiungi questo dispositivo*).
- **Multi-dispositivo paritario (1–5 dispositivi)**: abbinamento via QR v3 (`tacitus-pair://v3/`) con commitment SHA-256, Passkey WebAuthn opzionale e sincronizzazione cifrata end-to-end basata su HLC/CRDT di chat, media, preferenze, chat fissate/archiviate e nomi locali.
- **4 temi con zero layout shift**: *Chiaro* e *Scuro* con finitura *Vetro satinato* (con fallback automatici per `prefers-reduced-transparency` e `forced-colors`), *Rétro* ed *Evangelion* (fogli di stile e font dedicati caricati su richiesta).
- **IndexedDB v4 partizionato**: stato locale cifrato `AES-256-GCM` suddiviso nelle partizioni `meta`, `conv:<tacitusId>`, `group:<groupId>`, `saved`, `profiles` (facoltativa) e object store `assets` con dirty tracking e scrittura coalescente.
- **Notifiche discrete**: Notification API desktop + **Web Push (RFC 8291 + VAPID)** via `/sw.js` (anche su iOS Safari 16.4+ installata alla schermata Home) con testo generico zero-PII e **Suono notifiche** opzionale tramite Web Audio API.

## Struttura

- `src/domain/`: tipi, invarianti e regole pure di Identità, Relazioni, Conversazioni, Gruppi, Messaggi e Chiamate (zero dipendenze React/Redux/infrastruttura).
- `src/application/store/`: stato Redux normalizzato serializzabile, `rootReducer.ts` aciclico e selector memoizzati.
- `src/application/hooks/`: capability per i componenti e lifecycle React.
- `src/application/listeners/`: orchestrazione di Sessioni sicure, Gruppi, Messaggi, Sync multi-dispositivo, Notifiche e Persistenza cifrata.
- `src/infrastructure/`: adapter per Relay Wire V5, Provider di Identità, WASM (`protocol/`), IndexedDB v4, WebRTC/SFrame (`calls/`), media/vocali, Web Push e temi.
- `src/ui/`: componenti React/HTML e primitive headless Radix isolate in `ui/kit/vendor/`.
- `src/styles/`: CSS semantico modulare (`tokens.css`, `base.css`, `shell.css`, `conversation.css`, `overlays.css`, `voice.css`, `calls.css`, `glass.css` + `themes/evangelion.css` caricato lazy).

Redux contiene soltanto stato serializzabile. Chiavi, `WebSocket`, timer, `PeerSession`, `GroupSenderKey`, `GroupReceiverKey`, stream WebRTC e worker PoW/SFrame vivono fuori da Redux.

## Avvio in sviluppo

Servono Rust `1.96.0`, Node 24, target `wasm32-unknown-unknown` e `wasm-pack` `0.15.0`:

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.0 --locked
npm install
npm run dev
```

`npm run build` rigenera `src/generated/` da `../protocol` e produce `dist/`. `VITE_RELAY_URL` consente di puntare un relay diverso in sviluppo.

## Test e qualità

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium # una tantum prima del primo test:e2e
npm run test:e2e
```

- **Vitest (`npm test`)**: copre dominio, reducer, listener, adapter, UI, contratti Wire V5 / SFrame v5, invarianti di layout e zero-layout-shift su tutti e 4 i temi (`src/infrastructure/theme/__test__/themeLayoutStability.test.ts`) e le **9 Architecture Fitness Functions** (`src/__test__/architectureFitness.test.ts`).
- **Playwright (`npm run test:e2e`)**: esercita gli scenari completi contro il backend locale su Chromium desktop e viewport mobile (`Pixel 7`), inclusi richieste di contatto, gruppi, chiamate distribuite, allegati, temi, multi-dispositivo e PWA.
- **Riavvio senza rete** — Dopo la build di produzione e `cargo build -p tacitus-backend --locked` dalla radice, esegui `node --test scripts/__test__/upgrade-offline.mjs` da `frontend/`. Con `TACITUS_PREVIOUS_DIST` puoi indicare la cartella `dist` della versione di partenza. Il test chiude e riavvia Chromium con lo stesso profilo, recupera un allegato e una conversazione, registra un vocale e verifica la consegna alla riconnessione.
- **Prestazioni (`npm run test:perf`)**: misura la latenza tasto→frame del compositore con cronologia crescente (`TACITUS_PERF_HISTORY=0,200,500`); in esecuzione si può attivare `localStorage.setItem('tacitus.perf', '1')` per loggare frame lunghi e input lenti.

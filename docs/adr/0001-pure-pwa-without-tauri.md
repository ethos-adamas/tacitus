# ADR-0001: Progressive Web App pura senza shell nativa Tauri

## Status

Accepted (2026-12-11)

## Context

In una fase iniziale, Tacitus aveva affiancato alla distribuzione web uno scaffolding nativo Tauri v2 (`frontend/src-tauri/`), completo di plugin custom `identity` (Rust, Kotlin per Android e Swift per iOS), un secondo `Cargo.lock` da oltre 5.000 righe e dipendenze npm dedicate (`@tauri-apps/api`, `@tauri-apps/plugin-notification`, `@tauri-apps/cli`). Questo doppio target introduceva diramazioni condizionali di runtime (`isTauri` / desktop-mobile nativo vs browser) distribuite in `identityProvider.ts`, `notifications.ts`, `webPush.ts`, `localPersistence.ts`, `appLock.ts`, `contactLink.ts`, `relayConnection.ts`, `AppHeader.tsx` e nei workflow CI.

Nel frattempo il prodotto si è consolidato attorno a una Progressive Web App (PWA) installabile su smartphone e desktop (`frontend/public/manifest.webmanifest`, Service Worker `frontend/public/sw.js`, Notifiche Web Push cifrate RFC 8291, Provider di Identità su Web Crypto API, IndexedDB cifrato AES-256-GCM, WebAuthn/Passkey per la gestione multi-dispositivo paritaria e modulo crittografico `protocol/` compilato in WebAssembly). La shell Tauri non era più distribuita né coperta da test end-to-end reali, ma continuava a generare complessità accidentale, rischio supply-chain e codice morto.

Le alternative valutate sono state:

1. **Mantenere il dual-runtime Tauri v2 + PWA**, sostenendo tre toolchain native (Rust, Gradle/Kotlin, Xcode/Swift), firme app store e doppi percorsi di test.
2. **Sostituire Tauri con un altro wrapper nativo** (Capacitor o Electron), che ripropone i costi di packaging nativo, aggiornamento differito e superficie bridge IPC.
3. **Adottare una PWA pura su standard Web**, rimuovendo completamente `frontend/src-tauri/`, il plugin `identity`, le dipendenze `@tauri-apps/*` e tutti i rami condizionali nativi.

## Decision

Adottiamo la **Progressive Web App (PWA) pura** come unico runtime client di Tacitus e rimuoviamo definitivamente `frontend/src-tauri/`, il plugin nativo `identity`, le dipendenze `@tauri-apps/*` e ogni ramo condizionale Tauri da codice applicativo, configurazione di workspace (`Cargo.toml` limitato a `["backend", "protocol"]`) e pipeline CI.

### Perché (Seconda Legge dell'Architettura Software e trade-off ponderati)

La scelta non è una semplice riduzione di boilerplate, ma una decisione strategica sullo spettro tra distribuzione nativa e web standard (*Terza Legge*), ponderata rispetto alle **Top 3 caratteristiche architetturali** di Tacitus:

1. **Sicurezza e Privacy E2E (peso massimo)**:
   - Un runtime nativo non esercitato in produzione è un debito di sicurezza silenzioso: il bridge IPC Tauri, il codice Kotlin/Swift non auditato continuamente e un secondo grafo dipendenze Rust/npm ampliavano la superficie d'attacco senza offrire garanzie reali in esercizio.
   - Concentrare l'intero client su un solo percorso auditabile — Provider di Identità Web Crypto (`frontend/src/infrastructure/identity/identityProvider.ts`) con chiavi ECDSA P-256 non esportabili (e copia sigillata AES-256-GCM con `storageKey` per il sync P2P simmetrico), Passkey WebAuthn (`frontend/src/infrastructure/identity/passkeyProvider.ts`), App Lock cifrato (`frontend/src/infrastructure/security/appLock.ts`) e crittografia E2E in WASM (`frontend/src/infrastructure/protocol/protocolAdapter.ts`) — garantisce che ogni controllo di sicurezza sia effettivamente testato ed eseguito su tutti i dispositivi.
2. **Reattività e Performance Percepita**:
   - L'eliminazione del bridge IPC asincrono e del bootstrap della WebView nativa riduce la latenza di avvio e consente aggiornamenti istantanei tramite deploy web verificati da `frontend/src/infrastructure/version/appVersionCheck.ts` (`version.json`).
   - Le Notifiche Web Push generiche zero-PII funzionano in background su Android e su PWA iOS installata alla schermata Home tramite `/sw.js` (`frontend/public/sw.js`) e `frontend/src/infrastructure/notifications/webPush.ts`, senza richiedere SDK proprietari FCM/APNs lato client.
3. **Manutenibilità e Testabilità**:
   - Rimuovere circa 6.500 righe di codice nativo e branch condizionali unifica il client in un singolo Architecture Quantum frontend costruito con Vite + `wasm-pack` e verificato end-to-end da Playwright (`frontend/e2e/`).
   - Il workspace Rust alla radice (`Cargo.toml`) si riduce ai soli crate attivi `backend` e `protocol`, eliminando divergenze tra toolchain e accelerando la CI.

## Consequences

### Positivi

- Riduzione netta della superficie d'attacco e della supply-chain: zero dipendenze `@tauri-apps/*`, zero plugin Kotlin/Swift/Rust nativi e un solo `Cargo.lock` di workspace.
- Unico percorso di esecuzione client su Linux, macOS, Windows, Android e iOS, completamente coperto da test unitari Vitest e test E2E Playwright.
- Rilasci immediati senza tempi di revisione o vincoli di distribuzione degli app store, con verifica di aggiornamento integrata in-app (`UpdateRequiredDialog.tsx`).
- Semplificazione di `identityProvider.ts`, `notifications.ts`, `webPush.ts`, `localPersistence.ts` e `appLock.ts`, liberati da ramificazioni di piattaforma non più necessarie.

### Negativi (trade-off accettati)

- **Assenza di hardware enclave nativa OS-level**: il client non accede direttamente a Secure Enclave (Apple) o StrongBox/TEE (Android). Il trade-off è mitigato da chiavi Web Crypto non esportabili (`extractable: false`), autorizzazione/revoca dispositivi protetta da WebAuthn/Passkey (`passkeyProvider.ts`) e doppio livello di cifratura App Lock PBKDF2/AES-256-GCM (`appLock.ts`).
- **Vincolo iOS per le Notifiche Web Push**: su iOS Safari le Notifiche Web Push sono disponibili solo quando la PWA è installata alla schermata Home in modalità standalone. Il vincolo è gestito esplicitamente in `webPush.ts` mostrando istruzioni chiare all'utente.
- **Policy di eviction dello storage browser**: IndexedDB resta soggetto alle quote del browser. Il rischio è mitigato dalla persistenza partizionata compatta (`frontend/docs/adr/0003-partitioned-indexeddb-v4-and-application-ports.md`) e dalla replica P2P simmetrica cifrata tra Dispositivi collegati (`1..=5`).

## Compliance

- `frontend/src/__test__/architectureFitness.test.ts` (`Fitness 4`): fitness function strutturale eseguita in CI che vieta qualsiasi riferimento a `@tauri-apps` in `frontend/package.json` e in tutto `frontend/src/`.
- `backend/tests/architecture_fitness.rs` (`fitness_5_backend_dependency_graph_stays_lean`): presidia la snellezza del grafo dipendenze Rust del workspace (`backend` + `protocol`, con `tacitus-protocol` a `default-features = false`).
- `frontend/src/infrastructure/identity/__test__/identityProvider.test.ts`: verifica il Provider di Identità puramente browser basato su Web Crypto API e `protocolAdapter.ts`.
- `frontend/src/infrastructure/notifications/__test__/notifications.test.ts` e `frontend/src/infrastructure/notifications/__test__/webPush.test.ts`: verificano il ciclo di vita delle notifiche desktop/Service Worker e delle Notifiche Web Push zero-PII senza branch nativi.

## Notes

- **Data**: `2026-12-11`
- **Spec e ADR correlati**:
  - `docs/superpowers/specs/2026-11-29-tacitus-2-0-pwa-push-offline-design.md`
  - `docs/adr/0002-spec-driven-v3-wire-contract.md`
  - `frontend/docs/adr/0003-partitioned-indexeddb-v4-and-application-ports.md`

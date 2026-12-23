# Domain context map

- [`frontend/CONTEXT.md`](frontend/CONTEXT.md): Identità locali Suite `0x05`, Provider di Identità, Contatti, Gruppi E2EE, Sessioni sicure (SIGMA-PQ + Hybrid Double Ratchet), Conversazioni, Messaggi vocali, Chiamate E2EE (SFrame v5), Multi-dispositivo paritario e sync cifrato HLC.
- [`backend/CONTEXT.md`](backend/CONTEXT.md): Identità e Sessioni dispositivo Wire V5, Richieste di contatto con PoW, Relazioni, Blocchi, Gruppi persistenti, Coda offline, Media cifrati (`/api/v5/media/{voice,sync}`), segnalazione Chiamate WebRTC e worker Web Push.
- [`formal/README.md`](formal/README.md): Specifiche e prove formali in Lean 4 del protocollo Tacitus V5, handshake SIGMA-PQ, Hybrid Double Ratchet, relazioni, gruppi, coda offline e sincronizzazione multi-dispositivo (con verifica anti-deriva `lean_contract_drift`).

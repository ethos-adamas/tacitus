# ADR-0006. Foto HEIC e HEIF nella PWA

## Stato

Adottata per Tacitus 5.5.0.

## Contesto

La Galleria di iOS può consegnare immagini HEIC e HEIF, anche con tipo MIME generico oppure assente. I browser supportano formati diversi. L’Album e la foto del profilo richiedono un WebP statico senza metadati. Convertire sul server renderebbe accessibile la foto originale a un servizio esterno.

## Decisione

La PWA prova la decodifica nativa. Se il browser non apre un file HEIC o HEIF, l’adapter delle foto avvia un Web Worker dedicato. Il worker controlla le dimensioni, decodifica la sola immagine principale con libheif e applica l’eventuale orientamento EXIF residuo. Restituisce un bitmap trasferibile. La stessa procedura serve Galleria, trascinamento e foto del profilo.

Il worker e il modulo WebAssembly sono risorse separate della stessa origine. Il Service Worker li conserva nella cache statica durante l’installazione. La decodifica non richiede rete, modifiche alla Content Security Policy o accesso alle chiavi. Le foto restano fuori dalla cache dell’applicazione. I percorsi di codifica degli Album e del profilo rimuovono i metadati e convalidano il WebP prima dell’invio. Una foto HEIC scelta come documento diventa un JPEG a risoluzione piena o, se necessario, un WebP. Anche in questo caso il client rimuove i metadati.

## Conseguenze

Il modulo aggiunge circa 631 KiB alla cache. Un solo worker HEIF alla volta evita di moltiplicare il consumo di memoria tra Album e profilo. La PWA lo termina dopo ogni foto, anche in caso di errore o dopo 25 secondi. Il limite per originale è 20 MiB. Le foto HEIC e HEIF possono avere fino a 25 milioni di pixel per includere il formato da 5.712 × 4.284 degli iPhone. JPEG, PNG e WebP mantengono il limite di 24 milioni. Una foto da 48 megapixel va ridotta prima dell’importazione. L’Album conserva il limite di 2.048 pixel per lato e 5 MiB per foto. La foto del profilo segue [ADR-0005](0005-profile-photos.md).

## Verifica

Verificare il caricamento nativo, la conversione offline di un HEIC in un browser senza supporto nativo, l’orientamento, la preparazione di un Album misto e la foto del profilo. Verificare anche la selezione con tipo MIME generico, i file danneggiati, i limiti e il rilascio del worker. Controllare che la build includa il decoder nell’elenco della cache e che l’avvio della PWA non ne richieda l’esecuzione.

## Note

Decisione del team frontend del 30 dicembre 2026. La versione 0.9.0 di [heic-converter](https://github.com/keeratita/heic-converter/tree/e5c50a641d0f2120766377966c80aabdd2973e74) distribuisce [libheif 1.23.7 e libde265 1.1.3](https://github.com/keeratita/heic-converter/blob/e5c50a641d0f2120766377966c80aabdd2973e74/WASM_DEPENDENCIES.md) in un modulo WebAssembly separato. La PWA pubblica [licenze e istruzioni di sostituzione](../../public/heic-licenses.txt).

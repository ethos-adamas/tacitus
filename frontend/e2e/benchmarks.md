# Misurare la reattività di Tacitus

Il workflow Frontend esegue i due benchmark in serie su Chromium, prima delle prove funzionali del progetto desktop. Usa la stessa build di produzione già preparata per il controllo di riapertura offline. Un superamento delle soglie blocca la distribuzione. L'artefatto `performance-<SHA>` conserva per 30 giorni i risultati JSON disponibili, anche se una soglia non è rispettata.

## Ripetere le misure

Dalla cartella `frontend`, con le dipendenze del progetto installate, preparare una build ed eseguire un solo worker. Il comando usa un relay locale in memoria e l'anteprima della cartella `dist`. Liberare le porte 3000 e 4173 prima della prova.

```sh
npx playwright install chromium
npm run build
npx playwright test --config e2e/benchmarks.config.ts
```

Per eseguire soltanto un caso, aggiungere `typing550.benchmark.ts` o `calls550.benchmark.ts` al comando. Playwright scrive `typing.json` e `webrtc.json` sotto `test-results/benchmarks/`. Copiare i risultati prima della prova successiva. Le esecuzioni usano identità effimere, nessuna traccia video del browser e nessun tentativo automatico.

Per confrontare due build già servite localmente, impostare `TACITUS_URL` con l'origine da misurare. Usare lo stesso browser, lo stesso host, due relay equivalenti e lo stesso fattore di rallentamento. Lasciare la macchina libera da altre compilazioni e chiamate. Per la scrittura usare la sequenza A, B, B, A, in cui A è la versione precedente. Per la chiamata alternare A e B tre volte. Confrontare le mediane delle repliche, tenendo conto anche delle variazioni fra esecuzioni.

```sh
TACITUS_URL=http://127.0.0.1:4173 TACITUS_METRICS="$PWD/typing-a1.json" \
  npx playwright test -c e2e/benchmarks.config.ts typing550.benchmark.ts
TACITUS_URL=http://127.0.0.1:4173 CALL_METRICS="$PWD/misure" CALL_RUN=a1 \
  npx playwright test -c e2e/benchmarks.config.ts calls550.benchmark.ts
```

## Digitazione, selezione e impostazioni

La prova confronta una chat vuota e la stessa chat con 180 messaggi alternati tra due partecipanti. Dopo 25 tasti di riscaldamento registra tre sequenze di 68 caratteri, con intervallo richiesto di 16 ms. Il report include l'intervallo effettivo. Testo finale, numero di eventi e validità di ciascun campione sono verificati prima di calcolare le latenze.

| Misura                                                                                                | Soglia obbligatoria | Motivo                                                                                                            |
| ----------------------------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Mediana dei p95 da tasto a fine propagazione dell'evento di input                                     | < 17 ms             | Un fotogramma a 60 Hz dura 16,67 ms                                                                               |
| Mediana dei p95 da tasto alla seconda richiesta di fotogramma completata                              | < 67 ms             | Due fotogrammi per osservare il risultato e due di margine per la pianificazione del browser                      |
| Aumento della misura precedente dopo 180 messaggi                                                     | < 17 ms             | La cronologia deve aggiungere meno di un fotogramma                                                               |
| Mediana del blocco cumulato per replica                                                               | < 50 ms             | Per ogni attività lunga si somma solo il tempo oltre i primi 50 ms. Un'attività da 100 ms esaurisce già il budget |
| Mediana da Ctrl+A alla barra visibile e due fotogrammi                                                | < 150 ms            | Include la verifica automatica di visibilità, lasciando meno di un sesto di secondo prima dell'azione successiva  |
| Mediana dei p95 da Invio sul pulsante Impostazioni al fotogramma successivo alla comparsa del dialogo | < 150 ms            | Stesso budget di risposta dell'apertura della barra di selezione                                                  |

Il p95 indica il tempo entro cui si completa il 95% degli eventi di una replica. Due richieste successive di fotogramma stimano la presentazione del testo. Il test non osserva il monitor fisico. Event Timing è una misura complementare limitata agli eventi segnalati da Chromium.

Per le impostazioni, dopo tre aperture di riscaldamento la prova registra tre serie di dodici aperture da tastiera. Il rilevamento parte dall'evento del tasto Invio e misura il primo fotogramma con un dialogo visibile e quello successivo. La verifica del nome del dialogo conferma che si siano aperte le impostazioni. Il p95 su dodici campioni è il massimo della serie. Il campo `openings` di `typing.json` contiene le singole serie e le mediane dei p95.

La prova ordinaria usa un interlocutore e nessun rallentamento. Impostando `TACITUS_CONTACTS=15` si aggiungono le anteprime e le bozze su più righe e da 3.999 caratteri, anche con Ultra Privacy. Impostando `TACITUS_CPU_RATE=8` si rallenta otto volte il processo di rendering del mittente durante il campionamento. In queste condizioni artificiali il comando mantiene le stesse soglie e può uscire con errore. I file delle misure vengono scritti prima delle asserzioni sui tempi. La prova separata `npm run test:perf` profila anche una cronologia di 500 messaggi e controlla che restino montati al massimo 160 messaggi.

## Videochiamata con schermo condiviso

Due contesti di Chromium sullo stesso host simulano un telefono e un computer. Le sorgenti sintetiche animate possono produrre 30 fotogrammi al secondo. L'acquisizione, la codifica, il trasporto e la decodifica usano WebRTC. Dopo quattro secondi di assestamento la prova raccoglie dieci intervalli di circa un secondo, alternando l'accensione e lo spegnimento del microfono.

| Misura                                            | Soglia obbligatoria                                      | Motivo                                                                                                                                             |
| ------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sorgenti configurate e stima dei pixel codificati | Ciascuna < 60 milioni di pixel/s                         | Due flussi a 1280 × 720 e 1920 × 1080 a 30 fps richiedono circa 90 milioni di pixel/s. L'obiettivo è ridurre il carico nominale di almeno un terzo |
| Fotogrammi decodificati                           | Almeno 1 per intervallo e > 5 fps medi su ciascun flusso | Impedire che la riduzione del carico nasconda un flusso fermo                                                                                      |
| Risoluzione ricevuta finale                       | Almeno 360 righe per lo schermo e 144 per la webcam      | Rilevare un calo grave della definizione durante l'adattamento alla rete                                                                           |
| Latenza p90 del comando microfono                 | < 500 ms                                                 | Il comando deve completarsi entro metà della cadenza di prova di un secondo                                                                        |

Il test abbina i due flussi mediante SSRC, controlla il traffico effettivo e verifica il ritorno alla sola webcam con i parametri iniziali. La stima dei pixel codificati moltiplica i nuovi fotogrammi per la risoluzione alla fine di ciascun intervallo. Il tempo CPU include tutti i processi Chromium dei due partecipanti e viene espresso come percentuale di un core. Il report distingue anche l'occupazione del thread principale sul telefono emulato, il bitrate e i tempi di codifica. Le prove non misurano il calore della scocca, la batteria o la temperatura di un dispositivo fisico.

## Confronto del 30 dicembre 2026

Le misure sono state raccolte su Linux x64 con Chromium 161.0.8219.4 e Playwright 1.66.1, a parità di macchina tra le versioni. Il confronto è descrittivo. Le soglie in CI si applicano ai tempi e ai flussi effettivi di ogni esecuzione.

### Condivisione da telefono emulato

Tre coppie di chiamate, prima la candidata `5.5.0-preview-1798636976721`, poi la versione `5.4.0-1798564701237`. Ogni valore è la mediana delle tre chiamate per versione. Il telefono emulato usa un'area di 320 × 568 e il desktop di 1280 × 800.

| Misura                                        |    5.4.0 | 5.5.0 candidata |
| --------------------------------------------- | -------: | --------------: |
| Acquisizione configurata (milioni di pixel/s) |    89,86 |           34,56 |
| Codifica stimata (milioni di pixel/s)         |    64,56 |           32,06 |
| Tempo di codifica (ms/s)                      |    97,39 |           39,38 |
| Bitrate video in uscita (kbit/s)              | 1.135,93 |          661,96 |
| CPU totale di Chromium (% di un core)         |   112,62 |           67,65 |
| Thread principale del telefono occupato (%)   |     2,77 |            2,36 |
| Comando microfono, p90 (ms)                   |   123,47 |          127,00 |
| Webcam ricevuta (fps)                         |    29,69 |           14,89 |
| Schermo ricevuto (fps)                        |    29,99 |           14,99 |

Il tempo CPU aggregato si è ridotto del 39,9%. Lo schermo ha mantenuto la risoluzione finale di 1920 × 1080 in tutte le repliche. La frequenza è scesa e in una delle tre chiamate della candidata lo schermo è arrivato a soli 5,80 fps medi. Tutte le chiamate hanno mantenuto fotogrammi in ogni intervallo. La risposta del comando microfono è aumentata di 3,53 ms.

### Digitazione con rallentamento 8×

La variante estesa ha confrontato la 5.4.0 con la candidata `5.5.0-preview-1798637394413` su AMD Ryzen 7 9700X, 16 processori logici, area di 1440 × 900. Ciascun ciclo è iniziato con identità nuove. Le ultime quattro condizioni usano 15 contatti e anteprime attive. I comandi per questa variante sono gli stessi della prova di digitazione, con `TACITUS_CPU_RATE=8` e `TACITUS_CONTACTS=15`.

Le colonne riportano i millisecondi della 5.4.0 e della candidata, separati da una freccia. Ogni condizione comprende sei repliche per versione. Per la fine dell'evento e il secondo fotogramma si usa la mediana dei sei p95. Per la selezione si usa la mediana delle sei durate.

| Condizione                        | Fine evento (ms) | Secondo fotogramma (ms) |   Ctrl+A (ms) |
| --------------------------------- | ---------------: | ----------------------: | ------------: |
| Chat vuota                        |     10,40 → 9,60 |           37,10 → 37,30 | 47,70 → 33,25 |
| 180 messaggi                      |      8,90 → 7,85 |           35,20 → 35,30 | 44,80 → 42,90 |
| Anteprime e 15 contatti           |    14,15 → 10,20 |           43,45 → 40,55 | 51,35 → 43,55 |
| Bozza su più righe                |    14,30 → 11,20 |           42,05 → 45,00 | 45,10 → 43,95 |
| 3.999 caratteri                   |    17,40 → 11,95 |           39,75 → 48,05 | 60,75 → 42,45 |
| 3.999 caratteri con Ultra Privacy |    36,05 → 11,75 |           80,40 → 42,70 | 91,85 → 59,10 |

Entrambe le versioni hanno conservato i 2.448 caratteri misurati. Con la bozza lunga e Ultra Privacy attiva il p95 mediano di Event Timing è sceso da 64 a 32 ms, su 405 e 408 eventi osservati rispettivamente. Senza Ultra Privacy, nella stessa bozza la misura del secondo fotogramma è salita di 8,30 ms e quella di Event Timing è rimasta a 32 ms su tutti i 408 eventi di entrambe le versioni. Il confronto include l'insieme degli interventi nelle due build e non permette di attribuire i cambiamenti a una singola modifica.

### Bozze e apertura delle impostazioni nella 5.5.1

Il confronto riguarda la 5.5.0 e la candidata `5.5.1-preview-1798646476601` su Chromium headless 161.0.8219.4 e AMD Ryzen 7 9700X, con finestra 1440 × 900. Le quattro esecuzioni seguono l'ordine A, B, B, A con rallentamento di 8 volte e 15 contatti. Ogni versione ha conservato i 2.040 tasti misurati nelle cinque condizioni indicate. Il confronto specifico delle bozze esclude la prova aggiuntiva con Ultra Privacy riportata per la versione precedente.

| Condizione              | Fine evento (ms) | Secondo fotogramma (ms) |   Ctrl+A (ms) |
| ----------------------- | ---------------: | ----------------------: | ------------: |
| Chat vuota              |     10,10 → 7,90 |           36,30 → 34,35 | 39,35 → 34,40 |
| 180 messaggi            |      8,25 → 7,20 |           34,35 → 34,35 | 44,05 → 44,15 |
| Anteprime e 15 contatti |      9,90 → 8,05 |           35,80 → 34,70 | 46,70 → 34,45 |
| Bozza su più righe      |      9,10 → 7,80 |           38,85 → 35,30 | 32,45 → 39,00 |
| 3.999 caratteri         |     10,70 → 9,35 |           42,15 → 37,65 | 44,20 → 43,65 |

Le colonne degli eventi e dei fotogrammi mostrano la mediana dei sei p95 per versione. Per la barra di selezione si considera la mediana delle sei durate. La risposta di Ctrl+A con una bozza su più righe è aumentata di 6,55 ms.

Sui due cicli per versione, 72 aperture delle impostazioni hanno dato un p95 mediano di 37,45 → 29,05 ms al primo fotogramma con il dialogo visibile e di 51,55 → 42,45 ms al successivo. Questi tempi dipendono da browser, sistema e carico della macchina e descrivono le build misurate sullo stesso host.

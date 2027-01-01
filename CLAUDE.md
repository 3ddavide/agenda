# La mia agenda

Agenda personale (abitudini, attività, obiettivi) su tre livelli: giorno, settimana, mese.
L'utente è uno studente universitario italiano. Rispondi sempre in italiano, in modo semplice:
non dare per scontato che conosca la programmazione e spiega cosa stai per fare prima di farlo.

## Come è fatta

- `index.html`: la pagina (struttura e stile). Nessun build step, nessun framework.
- `app.js`: tutta la logica (livelli Giorno / Settimana / Mese a widget, pannelli, login, salvataggio).
- `config.js`: la settimana tipo dell'utente (abitudini, orari università, allenamenti,
  impegni ricorrenti) più URL e chiave anon di Supabase. Gli orari qui sono quelli di partenza: l'utente li cambia
  dentro l'agenda (tabella `settings`). Anche le abitudini qui sono solo quelle di partenza: si cambiano dalla schermata Abitudini → Modifica.
- `supabase/schema.sql`: tabelle `days`, `tasks`, `goals` con Row Level Security
  (ogni utente vede solo le proprie righe).
- `icon.png` (180 px, schermata Home dell'iPhone), `icon-192.png` e `icon-512.png` (installazione come app
  sul computer con Edge o Chrome, anche "maskable"): stesso disegno, blu `#2347D6` con spunta bianca.
- `manifest.webmanifest` (display standalone, percorsi relativi `./`) e `sw.js` (service worker:
  notifiche push e copia del sito per aprirsi senza internet, vedi "Senza internet").
- `supabase/functions/promemoria/index.ts`: Edge Function che invia le notifiche
  (cifratura Web Push RFC 8291 e firma VAPID scritte a mano con WebCrypto, nessuna libreria).
  Si incolla dal sito di Supabase (Edge Functions → editor) con **Verify JWT disattivato**:
  l'autorizzazione è dentro la funzione.
- `supabase/migrazione_*.sql`: migrazioni già eseguite dall'utente, in ordine di creazione.
- `.segreti/` (esclusa da git con `.gitignore`): file locali con segreti, mai da pubblicare.
- `_prova/` (esclusa da git): anteprime e prove locali con un finto Supabase (`build.sh`,
  `build-artifact.sh` per l'anteprima privata su claude.ai senza chiavi).

Pubblicata come sito statico su GitHub Pages; i dati stanno su Supabase.

## Interfaccia (a widget)

- **Principio:** su iPhone (390 × 844) ogni livello sta in una schermata senza scorrere
  (scorrere è ammesso solo sotto 720 px di altezza, es. iPhone SE). Il widget mostra
  un'anteprima; toccandolo si apre un **pannello dal basso** con la funzione completa.
- **Cornice uguale per i tre livelli** (`shellHead` in `app.js`): data piccola + titolo grande,
  pulsanti rotondi **⋯** (Impostazioni) e **+** (Aggiungi attività, da qualsiasi livello);
  sotto, il selettore **Giorno / Settimana / Mese** (route `#oggi`, `#settimana`, `#mese`) con
  la data di riferimento. In Settimana e Mese, frecce ‹ › e "oggi" accanto alla data.
- **Scorrere col dito (stile iPhone)**: sul telefono i tre livelli stanno affiancati in una striscia
  (`pagerView`: `.pager > .trk`, quelli non visibili sono `inert`); trascinando in orizzontale la striscia
  segue il dito e la pillola del selettore (`.seg .ind`, `--i`) scorre insieme; al rilascio cambia livello
  se il gesto supera 1/4 di larghezza o è veloce (`swEnd` → `goLevel`), altrimenti torna. Nel Calendario lo
  stesso gesto cambia mese (`calGrid` disegna mese precedente, attuale e successivo; `goMonth`, usato anche
  dalle frecce ‹ ›). Gesto verticale = scorrimento normale. Con "Riduci movimento" niente animazioni.
  Fluidità su iPhone: la durata finale segue la spinta (`slideMs`); a fine gesto
  NON si ridisegna tutto (`lightLevel`/`swapHead` per il livello, solo la pagina Mese per il mese).
  Regole dei movimenti (tappa 2 del piano, 27/12/2026): un gesto o un tocco può interrompere un'animazione e riparte **da dove si trova** (`take`, `sliding`), mai dall'inizio;
  il livello nuovo è attivo dall'inizio dell'animazione; i dati che arrivano durante un movimento si disegnano alla fine (`inMotion`, `waiting`, `settle`) e `morph` non tocca
  ciò che si muove (`held`); `swJust` ignora solo il clic lasciato da un trascinamento, un nuovo dito lo azzera. `touch-action:pan-y` su tutto dentro `.pager` e `.page`,
  altrimenti i riquadri che scorrono da soli interrompono il gesto. Prove: `_prova/build-movimenti.py` → `movimenti.html`.
- **Griglia a 2 colonne** (`.board.<livello>` con `grid-template-areas` in `index.html`):
  piccolo 1×1, largo 2×1, alto 1×2, grande 2×2 (solo il Calendario).
- **Aggiornamento della pagina** (`paint`/`morph`): `render` cambia solo i nodi diversi, non ricrea tutto; così anello, acqua e
  spunte si animano e lo scorrimento non salta. `data-key` diverso = nodo nuovo (pannelli, viste).
- **Anello del giorno** (`ringParts`): abitudini + priorità scritte + attività che finiscono oggi + acqua (una voce sola).
- **Acqua**: `days.h._acqua` (numero, non è un'abitudine); obiettivo in `config.js` → `water`.
  `days.h._acquao` = ora di ogni bicchiere segnato oggi (["HH:MM"]), per il grafico "Quando bevi".
- **Schermate intere** (`PAGES`, `pageView`, `sheet.kind = 'page'`): toccando il widget si apre una schermata vera (entra da
  destra; si chiude con ‹, Esc o trascinando verso destra) con comandi, grafici e statistiche. Per ora **Acqua**
  (`waterPage`) e **Abitudini** del Giorno (`habitsPage`: spunte di oggi, confronto, andamento, calendario di 5 settimane da cui
  si corregge un giorno passato, 12 settimane, giorni migliori, legame con le altre; si conta dal primo giorno con una
  spunta, `firstDay`, e le medie escludono oggi). **Allenamenti** (`trainPage`, dal livello Settimana):
  settimana da spuntare con salta/sposta, 30 giorni, 12 settimane, giorni e tipi; contano solo i giorni con un allenamento previsto
  (nel giorno di riposo la spunta vuol dire "piano rispettato"), non quelli saltati con ⋯; i facoltativi non rompono il piano.
  **Modifica abitudini** (`habManView`, `habEdView`, 30/12/2026): aggiungere, rinominare, riordinare, eliminare, riattivare; massimo `HAB_MAX` = 12. `allen` si rinomina ma non si
  elimina. Ogni abitudine ha i periodi in cui è attiva: conti e grafici guardano solo quei giorni, quindi **usare sempre `habs(giorno)`, `habsIn(giorni)`, `habOn`**, mai `C.habits`.
  Con più di 5 abitudini la scelta del grafico è un elenco (`habpick`); con più di 6 i cerchi della schermata scorrono di lato. Prove: `_prova/abitudini.js` (`abitudini.html`).
  Un pannello aperto da una schermata ci torna chiudendosi (`sheet.back`, `sheetBack`). Gli altri widget usano ancora i pannelli;
  candidato: Obiettivi.
  **Statistiche** (`statsPage`, dal livello Mese, al posto del vecchio pannello): un mese (`stOff`) confrontato con quello prima, poi Mesi, Anno (un quadratino
  per giorno), Tempo (ore *previste* per area, `areaHours` su `dayPlan`), Carico (abitudini nei giorni leggeri e pieni). Umore, puntualità e priorità: scartati.
  I livelli cambiano con `location.replace`, così non riempiono la cronologia.
  **Ogni schermata sta in una visuale senza scorrere** (`onePage`, richiesta dell'utente): comandi in alto, tre numeri, poi un grafico
  alla volta scelto con i pulsanti (`pgTab`); sul computer i grafici sono tutti visibili. In Abitudini, toccando un giorno del
  calendario i cerchi in alto passano a quel giorno per correggerlo; in Allenamenti si tocca un giorno (`trDay`) e sotto c'è il dettaglio.
- **Grafici da leggere col dito** (`sc`, `scShow`, `scEnd`): scorrendo su `.wc` (o passando il mouse) cambiano solo barra scelta e scritta (`data-t`, `data-s` su ogni barra),
  la pagina si ridisegna al rilascio; in `.yr` (Anno) si legge un giorno. Dentro i grafici il gesto "indietro" non parte. Un grafico nuovo a barre deve avere `data-t`/`data-s`.
- **Tutte le prove insieme**: `_prova/build-tutte.py` → `tutte.html` (circa un minuto e mezzo, `ESITI`, `FINE`); ogni gruppo su un indirizzo `pN.localhost`, così i dati non si mescolano.
  Se il pannello del browser è nascosto le animazioni non girano e le prove dei gesti falliscono: usare `python _prova/tutte-avvia.py` (Edge nascosto, anche un solo gruppo).
- **Scrittura veloce** (`parseQuick`, `quickFill`): in "Aggiungi attività" riconosce giorno, ora, periodo, area, reminder e scadenza.
- **Settimana a orari** (`hoursView`, solo computer, scelta in `agenda-vista-pc`): attività trascinabili su giorno e ora, impegni fissi
  solo sull'ora (salvati in `fx`), clic su uno spazio vuoto = nuova attività.
- **Giorno** (`viewGiorno`): Abitudini (largo, cerchi spuntabili dal widget, una riga sola; con più di 5
  abitudini scorre di lato, `.habrow.many`, scelta dell'utente 01/01/2027: lì il gesto orizzontale è lo scorrimento del telefono e non cambia livello; al computer rotellina o trascinamento, `hx`; prove `_prova/riga.js`), Agenda (alto,
  linea "adesso", passati barrati), Acqua (piccolo, + e −), Priorità (piccolo, spuntabili), In sospeso (piccolo,
  contatore), Domani (piccolo: i primi impegni del giorno dopo, in evidenza dalle 19).
  Nel riquadro Abitudini il pulsante "ieri" (`habOff`) serve a rimediare a una sera dimenticata; torna a oggi riaprendo l'app.
  Attività vecchie senza data (`undated`): in fondo al pannello In sospeso; non se ne creano più.
- **Settimana** (`viewSett`): Abitudini (griglia pallini con tutte le abitudini: riga dei giorni ferma,
  righe che scorrono, se ne vedono 3 e mezza; percentuale),
  Giorni (largo, impegno principale per giorno: `mainOf`, e quanti altri), Allenamenti (largo, fatti/previsti da piano
  in config.js + abitudine `allen`). **In arrivo** (`soon`, `soonView`: reminder e scadenze da oggi) e
  **Settimane in arrivo** (`weeksAhead`, `weeksView`, tappa 5: le prossime 8 da lunedì, sempre da oggi e non dalla settimana guardata; ore da `areaHours`; piena = almeno 6 ore
  più del solito o almeno 2 scadenze, segno d'oro). I conti si rifanno solo quando cambia `rev`: chi modifica `S` fuori da `record`/`loadAll` deve aumentarlo.
  **Prima o poi** e **Review** tolti il 27/12/2026: l'utente non li usava mai.
- **Mese** (`viewMese`): Calendario 2×2 (sfondo più blu = più abitudini, oggi con il bordo d'oro, un
  segno per attività inserita (`dayMarks`: pallino = impegno, lineetta = scadenza aperta, max 4
  e poi "+"; gli impegni fissi non contano; gli impegni su più giorni sono invece una lineetta arrotondata
  in fondo a ogni casella, staccata dalle vicine e sempre alla stessa altezza, `spanLanes`/`spanBars`, al massimo 2 corsie), tocco = pannello del giorno), Scadenze (del mese + in arrivo), Obiettivi
  (spuntabili), Statistiche (barre per abitudine), Orari e vacanze (prossima festa o vacanza e impegni fissi).
- **Orari e vacanze** (`orariView`, tappa 4, 27/12/2026): università con orari diversi per giorno, allenamenti, impegni fissi (anche ogni N settimane),
  vacanze (con "sospendi anche gli allenamenti"), feste nazionali calcolate (`festa`, `pasqua`; 4 ottobre dal 2026). Feste e vacanze tolgono università e impegni con `off`;
  gli allenamenti restano. Ogni cambio di orario ha una data "vale dal" (`setOrari`, `orari(ds)`): **il passato e le statistiche non cambiano mai**.
  "Si ripete" ha "Salta festività e vacanze": le righe restano in `tasks`, ma quelle non fatte che cadono in un giorno libero sono nascoste (`nascosta`):
  nelle viste usare `attive()`, non `Object.entries(S.tasks)`. L'università si può saltare un solo giorno con ⋯ (`fx.uni`). Prove: `_prova/build-orari.py` → `orari.html`.
- **Pannelli** (`sheetView`, `panelBody`, `panelSub`): si fermano sotto il selettore, che
  resta visibile; si chiudono con ✕, tocco fuori, Esc, trascinando in giù; cambiare livello
  li chiude. Animazioni spente con "Riduci movimento".
- **Computer** (`deskView`, da 1200 px di larghezza, `matchMedia` in `DESK`): Giorno, Settimana e
  Mese affiancati in tre colonne (ognuna larga circa come un iPhone, stessi widget), intestazione unica
  con ⋯ e +, titolo per colonna con frecce ‹ › e "oggi"; niente selettore. Pannelli come cassetto
  laterale da destra (niente trascinamento; Esc anche fuori dalla pagina). Sotto 720 px di altezza
  la pagina scorre e i widget restano interi. Installabile come app (Edge/Chrome) grazie a
  `manifest.webmanifest` + `icon-192.png`/`icon-512.png`.
- **Finanze** (`finView`, solo computer, terzo pulsante in alto): mostra `risultati/dashboard.html` del progetto separato
  `documenti/finanza`, letto dal disco (File System Access, collegamento ricordato in IndexedDB `agenda-finanze`), in un iframe
  `sandbox="allow-scripts"` senza internet. Il file non viene mai caricato, copiato o salvato; colori dell'agenda aggiunti al volo
  (`FIN_DARK`/`FIN_LIGHT`/`FIN_CSS`), sezioni cambiate da `FIN_JS`. Si rilegge da solo quando il file cambia (`finFresh`).
  Nessun importo nelle altre schermate.
- **PIN delle finanze** (`pinView`, `pinKey`, solo computer): 4 cifre, impronta PBKDF2 in localStorage `agenda-pin-finanze`, attesa di 30 s ogni
  5 errori, si richiude cambiando sezione o dopo 5 minuti fuori. Tiene lontani i curiosi: non cifra il file sul disco. "PIN dimenticato" scollega il file.
- **Finanze sul telefono** (`finPhone`, pulsante € nel livello Mese; nel Giorno taglierebbe i titoli lunghi): sola lettura, in una visuale.
  Il computer (`finSync`, pannello **Telefono**) manda a `fin_summary` un riassunto (`finSummary`: totali, categorie, saldi, **mai i movimenti**) cifrato
  AES-GCM con chiave PBKDF2 dalla password dell'utente, mai salvata né inviata; si aggiorna quando si apre Finanze sul computer.
  Sul telefono la password si scrive una volta, poi Face ID (WebAuthn, `finFaceOn`/`finFace`): la chiave resta in IndexedDB, non esportabile, solo
  se Face ID è attivo. Face ID è un controllo dell'app, non cifra la chiave. Si richiude uscendo dall'app; "Esci" cancella chiave e copia locale.
  Prova: `_prova/build-finvero.py` → `finvero.html` (dati inventati, Face ID simulato).
- **Carica estratti** (`up`, `finUp*`): CSV, Excel .xlsx (letti da `finanza/programma/excel.py`) o report HTML di Tickmill (MetaTrader 4, `finanza/programma/conti/tickmill.py`; sezione Investimenti della dashboard, prove `_prova/invest-prove.py` e `invest-misure.html`) vanno in `finanza/da-caricare` (unica cartella scrivibile) con `richiesta.json`; il
  collegamento `agenda-finanze:` avvia `finanza/programma/carica.py`, che risponde con `esito.json`. Il collegamento si crea con il doppio
  clic dell'utente su `finanza/collega-agenda.bat` (dal terminale di Claude il registro resta nell'area privata dell'app).
  Prove: `_prova/build-finanze.py` → `finanze.html` (`?auto=1` = scelta file simulata), `_prova/estratti-finti.py` e `_prova/finanza-prova/`
  con soli dati inventati. Mai stampare o pubblicare dati veri delle finanze.
- **Impostazioni (⋯):** tema Blu / Rosso / Nero / Bianco (`THEMES`; localStorage `agenda-tema` = `dark` / `red` / `black` / `light`, imposta
  `data-theme` su `<html>`), promemoria (attiva / notifica di prova), backup, esci, versione.

## Senza internet (tappa 6, 28/12/2026)

- `sw.js` tiene una copia dei soli file del sito (`agenda-copia-1`: pagina, `config.js`, `app.js`, libreria Supabase, caratteri, icone), mai dei dati. La pagina arriva sempre
  dalla rete; la copia si usa se la rete manca, dà errore o supera 3 secondi. La copia si rifà a ogni apertura e solo se `config.js`, `app.js` e `VERSION` hanno la
  **stessa versione**: per questo i tre punti vanno sempre aumentati insieme, altrimenti la copia non si aggiorna più.
- Accesso (`savedUser`, `authKey`): senza rete il permesso scade dopo un'ora e la libreria risponde "nessun utente"; si resta dentro con l'accesso ricordato, solo `SIGNED_OUT`
  riporta al login. Le richieste ai dati con la sola chiave pubblica sono bloccate in `createClient` (un elenco vuoto cancellerebbe la copia locale).
- Prove: `python _prova/rete-avvia.py` (circa un minuto: sito vero, vera libreria, finto Supabase, Edge nascosto con profilo temporaneo). Il browser interno di Claude non
  permette i service worker. Non eseguirle insieme a `tutte.html`: le prove dei gesti dipendono dai tempi.

## Notifiche push

- **Solo queste quattro** (scelta dell'utente), testi in `index.ts` (`msgSera`, `msgAcqua`, `msgScadenze`, `msgImpegni`):
  - **21:30** cosa c'è domani, scadenze e reminder di domani, cosa manca stasera; di domenica anche il riassunto della settimana;
  - **15:00 e 20:30** acqua: bicchieri bevuti e ritmo (stesso calcolo di `waterPage`); niente se l'obiettivo è raggiunto;
  - **9:00** scadenze che cadono tra 3 giorni;
  - **un'ora prima** delle attività con un orario inserite a mano (mai università, laboratorio, allenamenti fissi).
- La funzione legge gli orari dalla tabella `settings` e, dove manca, da `config.js` pubblicato (come testo, con JSON5: mai eseguito) e contiene una **copia identica**
  di `dayPlan` e funzioni collegate (anche `abitudini` e `attivaIl`): se cambiano in `app.js` vanno ricopiate in `index.ts` e la funzione va ripubblicata.
  Controllo: `_prova/build-notifiche.sh` → `notifiche.html` (`avvia()`, `F.chiama(ora)`) esegue la funzione vera con dati finti.
- Nell'app: nelle Impostazioni (⋯) "Attiva promemoria" (con un pallino sul ⋯ finché non
  sono attivi) e "Invia notifica di prova". Su iPhone funziona solo aprendo l'agenda
  dall'icona Home (iOS 16.4+).
- Chiave VAPID **pubblica** in `config.js` (`vapidPublicKey`) e in `index.ts` (devono coincidere);
  la **privata** SOLO nel segreto `VAPID_PRIVATE_KEY` di Supabase (Edge Functions → Secrets).
- Programmazione (`supabase/migrazione_notifiche.sql`, sostituisce i due job di `migrazione_promemoria_cron.sql`): un job ogni 5 minuti
  chiama la funzione con `{"mode":"cron"}`; è lei a decidere in base all'ora italiana, quindi l'ora legale si gestisce da sola.
  Ordine obbligato: prima la funzione, poi l'SQL.
- La chiamata da pg_cron è protetta dall'intestazione `x-cron-secret`: il codice è generato nel
  Vault (`promemoria_cron`) e letto con `public.promemoria_secret()` (solo `service_role`).
- `{"mode":"test"}` (pulsante di prova) richiede il login dell'utente e invia solo a lui.
- Il vecchio progetto Supabase (`mpzyrywlzsacjnnlhxed`, account perso) è ancora acceso e notificava anche lui:
  `renewSub` rinnova una volta per dispositivo l'iscrizione (segno `agenda-push-rinnovo-1`), così la sua scade.
- Iscrizioni scadute (risposta 404/410 da Apple) vengono cancellate da `push_subs`.

## Modello dei dati

- `days` (chiave `user_id` + `date`): `h` = oggetto JSON abitudine → true/false
  (chiavi come in `config.js` → `habits[].k`), `top` = 3 priorità, `topd` = 3 booleani,
  `fx` = impegni fissi cambiati solo quel giorno (`{"train": {"skip": true}, "rec:<nome>": {"t": "HH:MM"}}`).
  Le chiavi `rec:` usano il `name` (o `id`) dell'impegno in `config.js`: rinominarlo fa perdere le modifiche.
- `tasks`: attività con `date`, `end_date` (ultimo giorno, vuoto = un giorno solo), `time`
  ("HH:MM" o vuoto; su più giorni vale per il primo), `end_time` (fine fascia; su più giorni vale
  per l'ultimo), `area`
  (`uni` | `sport` | `lavoro` | `pers` | `eventi`), `dl` (scadenza), `done`.
  `date` vuota = elenco "Prima o poi" (vista Settimana).
- Reminder (compleanni ecc.): righe di `tasks` con `id` che inizia per `rem-` (`isRem`), un solo giorno, senza
  orario e sempre `done = true`, così non occupano tempo, non vanno "in sospeso" e la Edge Function li ignora.
  Non sono "fatti": l'app non li barra. Nel calendario cerchietto vuoto (`.mk.rm`), nelle agende stella in cima.
  Trasformare un'attività in reminder (o viceversa) crea una riga con id nuovo e cancella la vecchia.
- **Impegni che si ripetono** ("Si ripete" in Aggiungi attività: `repBox`, `ripFill`, `ripDates`): nessuna colonna in più, ogni volta è una riga
  di `tasks` con id `rip-<serie>-<AAAAMMGG>` (reminder: `rem-rip-…`), al massimo `RIP_MAX` = 100 per serie, salvate insieme (`putMany`).
  Modifica: "solo questa volta" o "questa e le successive"; × apre la scelta (`sheet.kind = 'rip'`). In sospeso (`lateTasks`, copiata in `index.ts`)
  conta solo l'ultima volta mancata di ogni serie. La scrittura veloce capisce "ogni lunedì e giovedì", "ogni 2 settimane", "fino al 30 giugno".
  `loadAll` legge a pagine (`readAll`) perché Supabase dà al massimo 1000 righe per volta.
- **Salvataggio** (`record`, `flush`, `loadAll` in `app.js`): ogni modifica entra in una coda sul dispositivo (localStorage `agenda-coda-<utente>/<tabella>/<id>`)
  ed esce solo quando il database conferma; senza rete riprova da sola (evento `online`, riapertura, ogni 20 s). Si mandano **solo i campi cambiati**: per `days` si
  rilegge il giorno online e si uniscono le chiavi (`dayDiff`, `dayApply`), così telefono e computer non si cancellano a vicenda. Le letture mettono la coda sopra
  ai dati online. Mai scrivere su Supabase saltando `put`/`putMany`. "Esci" avvisa se ci sono modifiche in attesa.
- **Backup**: "Ripristina backup" nelle Impostazioni (`bkRead`, `bkView`, `bkGo`): file controllato campo per campo, si recupera ciò che manca o si riporta indietro
  ciò che è diverso; non cancella mai niente. Prove: `_prova/build-dati.py` → `dati-prove.html` (rete che cade, due dispositivi) e `dati-funzioni.html`.
- `settings` (chiave `user_id` + `id`, `migrazione_orari.sql`): `data` JSON controllato da `setClean`. Id: `o-AAAAMMGG` settimana tipo intera da quel giorno
  (`uni`, `train`, `rec`), `v-…` vacanza, `r-rip-<serie>` serie che salta feste e vacanze,
  `a-<chiave>` abitudine aggiunta o cambiata (`name`, `short`, `ord`, `on` = periodi [dal, al], null = da sempre / ancora; le nuove hanno chiave `x…`). Se la tabella manca (`setOk` falso) valgono gli orari di `config.js`.
- `goals`: obiettivi del mese con `month` ("AAAA-MM").
- `fin_summary` (chiave `user_id`, `migrazione_finanze.sql`): riassunto cifrato delle finanze (`data`, `iv`, `salt`, `iter`), illeggibile senza password.
- `push_subs` (chiave `endpoint`): iscrizioni alle notifiche push del telefono
  (`user_id`, `p256dh`, `auth`), con RLS come le altre tabelle.
- Permessi: il progetto Supabase NON dà in automatico i permessi sulle tabelle nuove; servono i
  `grant ... to authenticated` (`migrazione_permessi_tabelle.sql`, `migrazione_promemoria_permessi.sql`).
  Senza, l'app lavora solo sulla copia locale (localStorage `agenda-cache-v1`) e i dispositivi non si parlano.
  Recupero una tantum (`recoverLocal` in `loadAll`, segno `agenda-recupero-1`): al primo collegamento
  riuscito carica online ciò che il dispositivo ha e il database no (giorni: abitudini unite).
- Gli impegni fissi (università, laboratorio, allenamenti, pulizia camera) NON sono nel
  database: vengono calcolati da `settings` o `config.js` ogni volta che si apre l'app.
- Riorganizzazione (`dayPlan` in `app.js`), solo calcolata e mai salvata:
  - impegni su più giorni (`lastDay`, `onDay`): compaiono in ogni giorno; occupano dal `time` del
    primo giorno a fine giornata, i giorni in mezzo per intero, l'ultimo fino a `end_time`; sono "in
    sospeso" solo dopo l'ultimo giorno; le scadenze restano di un giorno solo;
  - attività senza ora di fine: durata stimata (`trainingDur` per area sport, altrimenti
    `defaultDur`); le scadenze senza fine non occupano tempo;
  - impegno fisso spostabile sovrapposto (allenamenti, `move: true`): va nel buco libero più
    vicino dentro `planner.from`–`planner.to`; il laboratorio non si sposta ma viene segnato;
  - università (`fitUni`): l'arrivo slitta se l'inizio è coperto, l'uscita anticipata è segnalata;
    le attività di area `uni` non sono in conflitto con l'università;
  - rientro a casa (`fitReturn`, calcolato per ultimo): slitta alla fine degli impegni che seguono
    entro 30 minuti; sparisce se l'università è saltata o se si finisce dopo mezzanotte.

## Regole

- Non cambiare le chiavi delle abitudini già in uso (si perderebbe lo storico).
- Non mettere mai la chiave `service_role` di Supabase nei file del sito: solo la chiave anon.
- La chiave privata VAPID e qualsiasi altro segreto non vanno MAI nel repository: solo nei
  segreti di Supabase (o, temporaneamente, in `.segreti/`, che è esclusa da git).
- Prima di modifiche alla struttura del database, scrivi la migrazione SQL in
  `supabase/` e spiega all'utente dove incollarla.
- Dopo una modifica, ricorda all'utente di fare commit e push per aggiornare il sito.
- A ogni pubblicazione che cambia `app.js` o `config.js`, aumenta la versione in **tre punti
  uguali**: `VERSION` in `app.js` e i due `?v=` in `index.html`. Senza, l'iPhone può continuare
  a usare i file vecchi (la versione è mostrata in fondo alla pagina per controllarla).
- Stile **"notte e oro" a vetro** (scelte dell'utente, 25 e 26/12/2026, dal suo video): sfondo **blu così scuro che sembra nero** (non schiarirlo),
  riquadri di **vetro scuro** semitrasparenti con **bordo dorato sottile** (`--edge`): la luce blu parte dall'alto a sinistra e sfuma da un riquadro
  all'altro (`--a`/`--b` per riquadro, `--g` direzione, `--k` intensità generale, 0 nel tema chiaro). Nel chiaro i riquadri sono pieni e il principale
  azzurrino (`--lit`). **Pervinca** `--solid` = fatto e pulsanti principali, **oro** `--hi`/`--num`/`--tit` = numeri, titoli, linea "adesso".
  Tutto ciò che è **scelto o di oggi** (livello, scheda, filtro, giorno nel calendario) ha solo il **contorno** d'oro (`--ring`), mai lo sfondo pieno.
  I segni nelle caselle del calendario (pallini, lineette, barre) e la loro legenda sono oro (`--mark`).
  Barre dei grafici **tutte pervinca** (anche sotto l'obiettivo), tranne quella scelta o di oggi che è **oro pieno** (`--ring`): il solo bordo lì si vedeva poco. `--water` = acqua.
  Titoli e numeri in Barlow Condensed (`--cond`), testo in Inter. Tema blu predefinito finché l'utente non sceglie; il bianco usa
  la stessa famiglia di colori. Il **rosso** (26/12/2026) è il blu con la sola luce, le spunte e le barre rosse: oro uguale, acqua sempre azzurra.
  **Nero** (30/12/2026): nero puro, riquadri grigio scurissimo, spunte e barre argento, oro uguale, acqua azzurra. Verde (`#133b16`) e oro brillante provati e scartati dall'utente.
  Il blu è in `:root`, gli altri in `[data-theme=…]`; `HI_DA` = soglia dei numeri nel calendario Abitudini; `--l1`/`--l2` = luce dei riquadri. Per le Finanze: `FIN_TEMI` in `app.js`.
  Niente `backdrop-filter`: sull'iPhone rendeva i movimenti pesanti. Bersagli tattili ≥ 44px; margini con `env(safe-area-inset-*)`.
- Prima di pubblicare un cambio d'interfaccia, verifica che i tre livelli stiano in una
  schermata a 390 × 844 e 375 × 812, in chiaro e in scuro (anteprima in `_prova/`), **anche
  simulando i margini dell'iPhone** (padding di `.shell` + 47/34 px e + 50/34 px): nel browser sono zero.
  Per il computer controlla anche 1920 × 1000, 1440 × 860, 1280 × 760 e 1366 × 650 (scorre, niente tagli).

## Stato del progetto (28/12/2026)

Il piano "salto di qualità" ha 6 tappe: 1 dati al sicuro, 2 movimenti su iPhone, 3 pulizia ed estratti Excel, 4 orari e vacanze, 5 In arrivo, Settimane in arrivo e
grafici col dito, 6 apertura senza internet.

Da verificare solo dall'utente: un vero estratto Excel della banca (se viene rifiutato guardarne solo la struttura), Face ID e movimenti sull'iPhone,
nuove registrazioni chiuse su Supabase (Authentication → Sign In / Providers).

## Preferenze e decisioni dell'utente

- Usa telefono e computer più o meno allo stesso modo: di giorno scrive impegni, la sera segna le abitudini. Usa poco le priorità.
- Non vuole cose inutili: togliere ciò che non si usa, niente funzioni aggiunte "per riempire". Umore e puntualità scartati; Prima o poi e Review tolti.
- Grafici interattivi sì, ma leggibili e in una sola visuale. Per le novità grafiche vuole prima un'anteprima.
- Vuole cambiare da solo ciò che cambia spesso (orari, vacanze), senza chiedere a Claude.
- Una tappa alla volta: anteprima locale, prove vere, spiegazione semplice di cosa è cambiato e cosa controllare, dire cosa non è stato verificato, pubblicare solo dopo il suo ok.
- Non togliere funzioni e non cambiare il formato dei dati senza dirglielo; i dati già inseriti devono restare. Backup prima dei lavori grandi (cartella `agenda-copie` accanto ad `agenda`).
- Finanze: niente collegamento diretto ai conti, importi mai nelle altre schermate.

## Idee per il futuro (agenti)

- Review della domenica: leggere le abitudini della settimana da Supabase,
  riassumere cosa ha funzionato e proporre la settimana successiva.

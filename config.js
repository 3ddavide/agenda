// Configurazione dell'agenda.
// 1) Incolla qui URL e chiave "anon / publishable" del tuo progetto Supabase
//    (Supabase → Project Settings → API). La chiave anon è pensata per stare
//    nel browser: i dati sono protetti dalle regole RLS in supabase/schema.sql.
// 2) Tutto il resto è la tua settimana tipo: modificalo qui (o chiedi a Claude Code).

window.AGENDA_CONFIG = {
  supabaseUrl: "https://kbjpwwixfbmvfhlckmcw.supabase.co",
  supabaseAnonKey: "sb_publishable_uPNmDvuJjbcrtIFifZptvg_ipxTRtGA",

  // Chiave PUBBLICA VAPID per le notifiche push (la privata sta solo nei segreti di Supabase).
  vapidPublicKey: "BCVC2YpGYYc9tWnt7jNQ5hNTSA0Mez_7SkEFkDVx6cVvQUPicR9aSnTSbqL9IQBSnkMM6cRD6NMZiGGwJCHiYCg",

  // Abitudini: la chiave (k) non va cambiata dopo che hai iniziato a usarle,
  // altrimenti lo storico di quella abitudine non viene più mostrato.
  // Abitudini di partenza: si cambiano dentro l’agenda (Abitudini → Modifica). Non toccare le chiavi "k": tengono lo storico.
  habits: [
    { k: "sveglia", label: "Alzarsi alla sveglia" },
    { k: "spese", label: "Niente spese inutili" },
    { k: "medit", label: "Meditazione" },
    { k: "allen", label: "Allenamento" },
    { k: "cibo", label: "Cibo pulito" }
  ],

  // Acqua: goal = bicchieri al giorno, ml = quanto contiene un bicchiere.
  water: { goal: 8, ml: 250 },

  // DA QUI IN GIÙ (università, allenamenti, ricorrenti) sono gli orari DI PARTENZA: valgono finché non li cambi
  // dentro l'agenda (Mese → Orari e vacanze). Da quel giorno in poi vale ciò che hai scritto lì.

  // Università: giorni (0 = domenica, 1 = lunedì … 6 = sabato) e orari.
  uni: { days: [1, 2, 3, 4, 5], start: "09:00", end: "20:00" },

  // Riorganizzazione automatica della giornata: se aggiungi un'attività con un orario che
  // si sovrappone a un impegno spostabile (allenamenti, impegni con move: true), l'app lo
  // sposta nel buco libero più vicino tra "from" e "to". Arrivo e rientro si adattano da soli.
  // trainingDur / defaultDur = durata in minuti quando non c'è un orario di fine
  // (trainingDur vale per allenamenti e attività di area sport, defaultDur per il resto).
  planner: { from: "07:00", to: "22:30", step: 15, trainingDur: 90, defaultDur: 60 },

  // Allenamenti per giorno della settimana. t = orario, null = riposo.
  // Facoltativi: dur = durata in minuti, move: false = non spostarlo mai.
  training: {
    0: { name: "Corsa", t: "10:00" },
    1: { name: "Palestra", t: "20:30" },
    2: { name: "Corsa", t: "07:30" },
    3: { name: "Riposo", t: null },
    4: { name: "Palestra", t: "20:30" },
    5: { name: "Palestra", t: "20:30" },
    6: { name: "Palestra (facoltativa)", t: "10:00" }
  },

  // Impegni ricorrenti.
  // - weekdays: giorni della settimana; oppure everyDays + anchor (data di partenza)
  // - from / to: periodo di validità (facoltativi, formato AAAA-MM-GG)
  // - area: uni | sport | lavoro | pers | eventi
  // - end o dur (minuti): quanto dura; move: true = si può spostare se serve
  recurring: [
    { name: "Laboratorio di urbanistica", weekdays: [2, 3], t: "14:00", end: "19:30", area: "uni", from: "2026-09-01", to: null },
    { name: "Pulizia della camera", everyDays: 14, anchor: "2026-11-21", t: "11:30", dur: 60, area: "pers", move: true }
  ]
};

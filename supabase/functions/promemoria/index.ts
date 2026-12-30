// @ts-nocheck
// Edge Function "promemoria": invia le notifiche dell'agenda.
//   21:30  cosa c'è domani (di domenica anche il riassunto della settimana)
//   15:00 e 20:30  acqua        09:00  scadenze tra 3 giorni
//   un'ora prima delle attività con un orario inserite a mano
//
// Chiamate possibili (POST, corpo JSON):
//   { "mode": "cron" }  da pg_cron ogni 5 minuti, con l'intestazione x-cron-secret (segreto nel Vault).
//                       Decide da sola, in base all'ora italiana, se c'è qualcosa da inviare.
//   { "mode": "test" }  dal pulsante "Invia notifica di prova", con il login dell'utente: manda quella
//                       della sera. Con "kind": "acqua" manda quella dell'acqua.
//
// Abitudini e obiettivo d'acqua si leggono da config.js pubblicato sul sito; orari, feste e vacanze dalla
// tabella settings (finché è vuota valgono gli orari di config.js).
//
// Segreti necessari (Supabase → Edge Functions → Secrets):
//   VAPID_PRIVATE_KEY   chiave privata VAPID (mai nel repository).
//   SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY sono già disponibili in automatico.
// Impostazione: "Verify JWT" DISATTIVATO (l'autorizzazione è controllata qui sotto).

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import JSON5 from 'npm:json5@2.2.3';

// Chiave PUBBLICA VAPID (la stessa di config.js).
const VAPID_PUBLIC = 'BCVC2YpGYYc9tWnt7jNQ5hNTSA0Mez_7SkEFkDVx6cVvQUPicR9aSnTSbqL9IQBSnkMM6cRD6NMZiGGwJCHiYCg';
const VAPID_SUBJECT = 'https://3ddavide.github.io/agenda/';
const APP_URL = './#oggi';
const CONFIG_URL = 'https://3ddavide.github.io/agenda/config.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// ---------- Date in ora italiana (gestisce da sola l'ora legale) ----------
function romeNow(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map(x => [x.type, x.value]));
  const today = `${p.year}-${p.month}-${p.day}`;
  const m = Math.floor(+p.minute / 5) * 5;   // un piccolo ritardo di pg_cron non cambia l'orario
  return { today, hhmm: `${p.hour}:${String(m).padStart(2, '0')}` };
}

// ---------- Utilità byte / base64url ----------
const enc = new TextEncoder();
const b64uDecode = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const b64uEncode = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const concat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
async function hmac(key: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

// ---------- VAPID (RFC 8292): firma che dimostra chi invia ----------
let vapidKey: CryptoKey | null = null;
async function vapidAuth(endpoint: string) {
  if (!vapidKey) {
    const d = Deno.env.get('VAPID_PRIVATE_KEY');
    if (!d) throw new Error('Manca il segreto VAPID_PRIVATE_KEY');
    const pub = b64uDecode(VAPID_PUBLIC);
    vapidKey = await crypto.subtle.importKey('jwk', {
      kty: 'EC', crv: 'P-256', d: d.trim(), x: b64uEncode(pub.slice(1, 33)), y: b64uEncode(pub.slice(33, 65)), ext: true,
    }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  }
  const head = b64uEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64uEncode(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: VAPID_SUBJECT })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapidKey, enc.encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${b64uEncode(sig)}, k=${VAPID_PUBLIC}`;
}

// ---------- Cifratura del messaggio (RFC 8291, aes128gcm) ----------
async function encrypt(payload: Uint8Array, p256dh: string, authSecret: string) {
  const uaPub = b64uDecode(p256dh), auth = b64uDecode(authSecret);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const prkKey = await hmac(auth, shared);
  const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPub, asPub, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const rs = new Uint8Array(4); new DataView(rs.buffer).setUint32(0, 4096);
  return concat(salt, rs, new Uint8Array([asPub.length]), asPub, cipher);
}

type Sub = { endpoint: string; user_id: string; p256dh: string; auth: string };
async function sendPush(sub: Sub, { ttl, urgent, ...message }) {
  const body = await encrypt(enc.encode(JSON.stringify({ ...message, url: APP_URL })), sub.p256dh, sub.auth);
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuth(sub.endpoint),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),   // secondi: se il telefono è spento più a lungo, la notifica non arriva in ritardo
      Urgency: urgent ? 'high' : 'normal',
    },
    body,
  });
  return { status: r.status, text: r.ok ? '' : await r.text() };
}

// ===== INIZIO PARTE PROVATA (JavaScript semplice: _prova/notifiche.html la esegue nel browser) =====
// Calcolo della giornata: COPIA IDENTICA da app.js (dayPlan e funzioni collegate), generata il 27/12/2026.
// Se cambi quella parte in app.js, va ricopiata qui: _prova/notifiche.html controlla che i risultati coincidano.
function makePlan(C, S) {
  const TRAIN = C.training || {}, UNI = C.uni || { days: [], start: '', end: '' }, REC = C.recurring || [];
  const pad = n => String(n).padStart(2, '0');
  const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addD = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; };
  const monday = d => addD(d, -((d.getDay() + 6) % 7));
  const PL = { from: '07:00', to: '22:30', step: 15, trainingDur: 90, defaultDur: 60, ...(C.planner || {}) };
  const toMin = s => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };
  const toHM = n => pad(Math.floor(n / 60)) + ':' + pad(n % 60);
  const overlaps = (a, b) => a.rs < b.re && b.rs < a.re;

  // ---------- Orari, feste e vacanze (S.settings) ----------
  // "o-AAAAMMGG" = settimana tipo valida da quel giorno (prima vale config.js), così cambiare gli orari non cambia il passato.
  // "v-…" = vacanza. "r-<serie>" = impegno che si ripete ma salta feste e vacanze.
  const BASE = { uni: Object.fromEntries(UNI.days.map(w => [w, [UNI.start, UNI.end]])), train: Object.fromEntries(Object.entries(TRAIN).filter(([, p]) => p.t)), rec: REC.map(r => ({ id: r.name, off: r.area === 'uni', ...r })) };
  const setOf = pre => Object.entries(S.settings || {}).filter(([k, v]) => k.startsWith(pre) && v);
  // ---------- Abitudini ----------
  // "a-<chiave>" = abitudine aggiunta o cambiata nell'agenda; le altre valgono come in config.js. `on` = periodi [dal, al] in cui è attiva
  // (null = da sempre / ancora adesso): eliminarla chiude il periodo, così i giorni e le statistiche di prima non cambiano.
  const attivaIl = (h, ds) => h.on.some(([a, b]) => (!a || a <= ds) && (!b || ds <= b));
  function abitudini() {
    const m = new Map((C.habits || []).map((h, i) => [h.k, { k: h.k, name: h.label, short: '', ord: i, on: [[null, null]] }]));
    for (const [id, v] of setOf('a-')) if (Array.isArray(v.on)) m.set(id.slice(2), { k: id.slice(2), ...v });
    return [...m.values()].sort((a, b) => a.ord - b.ord || (a.k < b.k ? -1 : 1));
  }
  function orari(ds) { let b = null; for (const [, v] of setOf('o-')) if (v.dal <= ds && (!b || v.dal > b.dal)) b = v; return b || BASE; }
  function pasqua(y) {   // calcolo gregoriano
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30;
    const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
    return new Date(y, Math.floor(n / 31) - 1, n % 31 + 1);
  }
  const FESTE = { '01-01': 'Capodanno', '01-06': 'Epifania', '04-25': 'Liberazione', '05-01': 'Festa del lavoro', '06-02': 'Festa della Repubblica', '08-15': 'Ferragosto', '11-01': 'Ognissanti', '12-08': 'Immacolata', '12-25': 'Natale', '12-26': 'Santo Stefano' };
  function festa(ds) {
    const y = +ds.slice(0, 4), md = ds.slice(5);
    if (md === '10-04' && y >= 2026) return 'San Francesco';   // di nuovo festa nazionale dal 2026
    if (md > '03-20' && md < '04-28') { const p = pasqua(y); if (ds === iso(p)) return 'Pasqua'; if (ds === iso(addD(p, 1))) return 'Pasquetta'; }
    return FESTE[md] || '';
  }
  // Giorno di festa o vacanza: { n: nome, allen: true se sono sospesi anche gli allenamenti }, altrimenti null.
  function libero(ds) {
    const v = setOf('v-').map(x => x[1]).filter(v => v.from <= ds && ds <= v.to), n = festa(ds) || v[0]?.name;
    return n ? { n, allen: v.some(x => x.allen) } : null;
  }
  const serieOf = id => (id.match(/^(?:rem-)?(rip-[a-z0-9]+)-\d{8}$/) || [])[1] || '';
  const saltaFeste = id => { const g = serieOf(id); return !!g && !!S.settings?.['r-' + g]; };
  const nascosta = (id, t) => !t.done && !!t.date && saltaFeste(id) && !!libero(t.date);
  const attive = () => Object.entries(S.tasks).filter(([id, t]) => !nascosta(id, t));   // senza le volte che cadono in feste e vacanze

  function recurringOn(d) {
    const ds = iso(d), w = d.getDay(), out = [], lib = libero(ds);
    for (const r of orari(ds).rec) {
      if (r.from && ds < r.from) continue;
      if (r.to && ds > r.to) continue;
      if (r.off && lib) continue;
      let hit = false;
      if (r.weekdays) hit = r.weekdays.includes(w) && (!(r.every > 1) || Math.round((monday(d) - monday(parse(r.anchor))) / 6048e5) % r.every === 0);
      else if (r.everyDays && r.anchor) { const gap = Math.round((parse(ds) - parse(r.anchor)) / 864e5); hit = gap >= 0 && gap % r.everyDays === 0; }
      if (!hit) continue;
      const x = { t: r.t || '', e: r.end || '', n: r.name, a: r.area || 'pers', fx: 1, mv: !!r.move, k: 'rec:' + (r.id || r.name) };
      if (r.t) { x.rs = toMin(r.t); x.re = r.end ? toMin(r.end) : x.rs + (r.dur || PL.defaultDur); }
      out.push(override(x, ds));
    }
    return out;
  }
  // Modifiche "solo per questo giorno" salvate in days.fx: { chiave: { skip: true } | { t: "HH:MM" } }.
  function override(x, ds) {
    x.t0 = x.t;
    const ov = S.days[ds]?.fx?.[x.k];
    if (!ov) return x;
    x.mv = false; x.ov = 1;
    if (ov.skip) { x.skip = true; x.why = 'Saltato solo per questo giorno'; }
    else if (ov.t && x.rs != null) {
      const len = x.re - x.rs, s = toMin(ov.t);
      x.why = 'Orario cambiato solo per questo giorno (di solito ' + x.t + ')';
      x.t = ov.t; x.rs = s; x.re = s + len; if (x.e) x.e = toHM(s + len);
    }
    return x;
  }
  // Impegni fissi del giorno. rs / re = inizio e fine in minuti (servono per le sovrapposizioni).
  function fixed(d) {
    const ds = iso(d), w = d.getDay(), out = [], O = orari(ds), lib = libero(ds), uni = !lib && O.uni[w], p = !lib?.allen && O.train[w];
    if (uni) out.push(override({ t: uni[0], n: 'Arrivo in università', a: 'uni', fx: 1, uni: 1, k: 'uni', rs: toMin(uni[0]), re: toMin(uni[1]) }, ds));
    out.push(...recurringOn(d));
    if (p && p.t) { const s = toMin(p.t); out.push(override({ t: p.t, n: p.name, a: 'sport', fx: 1, train: 1, k: 'train', mv: p.move !== false, rs: s, re: s + (p.dur || PL.trainingDur) }, ds)); }
    if (uni) out.push({ t: uni[1], n: 'Rientro a casa', a: 'pers', fx: 1, uni: 1 });
    return out;
  }
  // Impegni su più giorni: da `date` a `endDate` (le scadenze restano di un giorno solo).
  const lastDay = t => (!t.dl && t.endDate && t.endDate > t.date) ? t.endDate : t.date;
  // Reminder (es. un compleanno): segnato sul giorno ma non è un impegno, quindi non occupa tempo e non va
  // mai "in sospeso". Si riconosce dall'id "rem-…" ed è salvato con done = true: così anche la notifica
  // serale, che conta le attività non fatte, lo ignora. Nessuna colonna in più nel database.
  const isRem = id => id.startsWith('rem-');
  const onDay = (t, ds) => !!t.date && t.date <= ds && ds <= lastDay(t);
  const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
  function tasksOn(ds) {
    return attive().filter(([, t]) => onDay(t, ds)).map(([id, t]) => {
      if (isRem(id)) return { id, t: '', e: '', n: t.title, a: t.area || 'pers', rem: 1 };
      const x = { id, t: t.time || '', e: t.end || '', n: t.title, a: t.area || 'pers', done: !!t.done, dl: !!t.dl };
      const end = lastDay(t);
      if (end !== t.date) {
        // Primo giorno: dall'ora di partenza; giorni in mezzo: tutto il giorno; ultimo: fino all'ora di fine.
        const first = ds === t.date, last = ds === end;
        x.span = `Giorno ${daysBetween(t.date, ds) + 1} di ${daysBetween(t.date, end) + 1}${last && t.end ? ' · fino alle ' + t.end : ''}`;
        x.rs = first && t.time ? toMin(t.time) : 0;
        x.re = last && t.end ? toMin(t.end) : 24 * 60;
        x.t = first ? t.time || '' : ''; x.e = '';
        return x;
      }
      if (x.t && x.e && x.e > x.t) { x.rs = toMin(x.t); x.re = toMin(x.e); }
      // Senza ora di fine la durata è stimata (le scadenze invece non occupano tempo).
      else if (x.t && !x.dl) { x.rs = toMin(x.t); x.re = x.rs + (x.a === 'sport' ? PL.trainingDur : PL.defaultDur); x.est = true; }
      return x;
    });
  }
  // Primo orario libero (il più vicino a "pref") in cui sta un impegno lungo "len" minuti.
  function freeSlot(blocks, len, pref) {
    let best = null;
    for (let s = toMin(PL.from); s + len <= toMin(PL.to); s += PL.step) {
      if (blocks.some(b => overlaps({ rs: s, re: s + len }, b))) continue;
      if (best === null || Math.abs(s - pref) < Math.abs(best - pref)) best = s;
    }
    return best;
  }
  const GO_HOME_GAP = 30;   // minuti: se il prossimo impegno inizia prima, non si passa da casa
  const names = list => list.map(b => b.n + (b.est ? ' (durata stimata)' : '')).join(', ');
  // Accorcia l'università se altri impegni ne coprono l'inizio o la fine.
  function fitUni(arrivo, out) {
    let start = arrivo.rs, end = arrivo.re;
    const before = [], after = [];
    for (let b; (b = out.find(b => b.rs <= start && b.re > start));) { start = b.re; before.push(b); }
    for (let b; (b = out.find(b => b.rs < end && b.re >= end));) { end = b.rs; after.push(b); }
    if (start >= end) {
      // Se un solo impegno copre tutta l'università, cita solo quello.
      const whole = out.find(b => b.rs <= arrivo.rs && b.re >= arrivo.re);
      arrivo.skip = true; arrivo.why = 'Saltato per ' + names(whole ? [whole] : [...new Set([...before, ...after])]); return;
    }
    const why = [];
    if (before.length) { why.push(`Posticipato dalle ${arrivo.t} per ${names(before)}`); arrivo.t = toHM(start); }
    if (after.length) why.push(`Esci alle ${toHM(end)} per ${names(after)}`);
    arrivo.rs = start; arrivo.re = end;
    if (why.length) arrivo.why = why.join(' · ');
  }
  // Il rientro slitta alla fine di ciò che segue l'università; si elimina se non ha senso.
  function fitReturn(rientro, arrivo, fx, busy) {
    if (arrivo.skip) { rientro.gone = true; return; }
    const others = fx.filter(x => x.rs != null && !x.uni && !x.skip);
    let home = toMin(rientro.t);
    const chain = [];
    for (;;) {
      // Lo fanno slittare solo attività e impegni spostati; una volta slittato, conta tutto ciò che segue.
      const list = [...busy, ...(chain.length ? others : others.filter(x => x.moved || x.ov))];
      const next = list.find(x => x.rs < home + GO_HOME_GAP && x.re > home);
      if (!next) break;
      home = next.re; chain.push(next);
    }
    if (!chain.length) return;
    if (home >= 24 * 60) { rientro.gone = true; return; }
    rientro.why = `Spostato dalle ${rientro.t} per ${names(chain)}`;
    rientro.t = toHM(home);
  }
  // La giornata completa: impegni fissi adattati alle attività con un orario.
  function dayPlan(d) {
    const tasks = tasksOn(iso(d)), fx = fixed(d), busy = tasks.filter(x => x.rs != null);
    // Le attività di area Università si fanno lì: non sono in conflitto con l'università.
    const outside = busy.filter(x => x.a !== 'uni');
    const arrivo = fx.find(x => x.uni && x.rs != null), rientro = fx.find(x => x.uni && x.rs == null);
    if (arrivo && !arrivo.skip) fitUni(arrivo, outside);
    // 1) Impegni fissi non spostabili (università, laboratorio): restano, ma segnalati.
    for (const x of fx) if (x.rs != null && !x.mv && !x.skip) {
      const c = (x.uni ? outside : busy).filter(b => overlaps(x, b));
      if (!c.length) continue;
      x.skip = c.some(b => b.rs <= x.rs && b.re >= x.re);
      x.why = (x.why ? x.why + ' · ' : '') + (x.skip ? 'Saltato per ' : 'Sovrapposto a ') + names(c);
    }
    // 2) Impegni spostabili (allenamenti, pulizia): se toccano un'attività, si spostano.
    const clash = x => busy.filter(b => overlaps(x, b));
    const toMove = fx.filter(x => x.rs != null && x.mv && !x.skip && clash(x).length);
    const blocks = [...busy, ...fx.filter(x => x.rs != null && !x.skip && !toMove.includes(x))];
    for (const x of toMove) {
      const c = clash(x), len = x.re - x.rs, s = freeSlot(blocks, len, x.rs);
      if (s === null) { x.skip = true; x.why = 'Saltato per ' + names(c) + ': nessun orario libero'; continue; }
      x.why = 'Spostato dalle ' + x.t + ' per ' + names(c);
      x.t = toHM(s); if (x.e) x.e = toHM(s + len); x.rs = s; x.re = s + len; x.moved = true;
      blocks.push(x);
    }
    // 3) Il rientro va calcolato per ultimo, quando gli altri orari sono definitivi.
    if (arrivo && rientro) fitReturn(rientro, arrivo, fx, busy);
    return [...fx.filter(x => !x.gone), ...tasks].sort((a, b) => (b.rem || 0) - (a.rem || 0) || (a.t || '99').localeCompare(b.t || '99'));
  }
  return { abitudini, attivaIl, dayPlan, iso, parse, addD, monday, isRem, libero, attive };
}

const GIORNI = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const giorno = d => `${GIORNI[d.getDay()]} ${d.getDate()} ${MESI[d.getMonth()]}`;
const quanti = (n, uno, tanti) => n === 1 ? `1 ${uno}` : `${n} ${tanti}`;
const elenco = (list, max) => list.slice(0, max).join(', ') + (list.length > max ? ` e altri ${list.length - max}` : '');
const minuti = s => { const [h, m] = s.split(':').map(Number); return h * 60 + (m || 0); };

// 1) Ogni sera alle 21:30: cosa c'è domani, cosa manca stasera e, di domenica, com'è andata la settimana.
function msgSera(C, S, today) {
  const P = makePlan(C, S), oggi = P.parse(today), dom = P.addD(oggi, 1), tomorrow = P.iso(dom);
  const plan = P.dayPlan(dom).filter(x => !x.skip && !x.done && !(x.uni && x.rs == null));
  const nome = x => (x.t ? x.t + ' ' : '') + (x.uni ? 'Università' : x.n) + (x.span ? ` (${x.span.split(' · ')[0].toLowerCase()})` : '');
  const righe = [], cose = plan.filter(x => !x.dl && !x.rem), scad = plan.filter(x => x.dl), rem = plan.filter(x => x.rem);
  const lib = P.libero(tomorrow);
  if (lib) righe.push(lib.n);
  righe.push(cose.length ? elenco(cose.map(nome), 5) : 'Nessun impegno: giornata libera');
  if (scad.length) righe.push('Scade: ' + elenco(scad.map(x => x.n + (x.t ? ' alle ' + x.t : '')), 3));
  if (rem.length) righe.push('Da ricordare: ' + elenco(rem.map(x => x.n), 3));
  const h = S.days[today]?.h || {}, attive = ds => P.abitudini().filter(x => P.attivaIl(x, ds));   // quelle attive in quel giorno
  const manca = attive(today).filter(x => !h[x.k]).length;
  // Come lateTasks in app.js: di un impegno che si ripete conta solo l'ultima volta mancata.
  const serie = (id: string) => (id.match(/^(?:rem-)?(rip-[a-z0-9]+)-\d{8}$/) || [])[1] || '', ult: Record<string, string> = {};
  const passate = Object.entries(S.tasks).filter(([, t]) => t.date && (t.endDate || t.date) < today);
  for (const [id, t] of passate) { const g = serie(id); if (g && !(ult[g] > t.date)) ult[g] = t.date; }
  const sospese = passate.filter(([id, t]) => !t.done && (!serie(id) || t.date === ult[serie(id)])).length;
  const stasera = [...(manca ? [quanti(manca, 'abitudine non segnata', 'abitudini non segnate')] : []), ...(sospese ? [`${sospese} in sospeso`] : [])];
  if (stasera.length) righe.push('Stasera: ' + stasera.join(', '));
  if (oggi.getDay() === 0 && attive(today).length) {
    const sett = [...Array(7)].map((_, i) => P.addD(oggi, i - 6));
    // Media dei giorni, come nell'app: un'abitudine nuova o eliminata a metà settimana pesa solo nei giorni in cui c'era.
    const media = sett.reduce((n, d) => { const ds = P.iso(d), l = attive(ds); return n + (l.length ? l.filter(x => S.days[ds]?.h?.[x.k]).length / l.length : 0); }, 0) / 7;
    const all = sett.filter(d => { const t = P.dayPlan(d).find(x => x.train); return t && !t.skip && !/facoltativ/i.test(t.n); });
    const fatti = all.filter(d => S.days[P.iso(d)]?.h?.allen).length;
    righe.push(`La tua settimana: abitudini al ${Math.round(media * 100)}%${all.length ? `, allenamenti ${fatti} su ${all.length}` : ''}`);
  }
  return { title: 'Domani, ' + giorno(dom), body: righe.join('\n'), tag: 'prepara-domani', ttl: 6 * 3600 };
}

// 2) Acqua alle 15:00 e alle 20:30. Se l'obiettivo è già raggiunto non arriva niente.
function msgAcqua(C, S, today, hhmm) {
  const W = { goal: 8, ml: 250, ...(C.water || {}) }, n = +(S.days[today]?.h?._acqua) || 0;
  if (n >= W.goal) return null;
  // Stesso ritmo dell'app: obiettivo diviso in modo uniforme tra le 8 e le 22.
  const passo = Math.max(0, Math.min(W.goal, Math.floor(W.goal * (minuti(hhmm) - 480) / 840)));
  const litri = x => (x * W.ml / 1000).toLocaleString('it-IT', { maximumFractionDigits: 2 });
  const manca = W.goal - n;
  return {
    title: `Acqua: ${n} ${n === 1 ? 'bicchiere' : 'bicchieri'} su ${W.goal}`,
    body: `${n ? `Hai bevuto ${litri(n)} litri su ${litri(W.goal)}` : 'Oggi non ne hai ancora segnati'}. ${n >= passo ? `Sei al passo, ${manca === 1 ? 'ne manca 1' : `ne mancano ${manca}`}.` : `A quest'ora saresti al passo con ${passo}.`}`,
    tag: 'acqua', ttl: 2 * 3600,
  };
}

// 3) Scadenze: alle 9:00, tre giorni prima. (La sera prima compaiono già nella notifica delle 21:30.)
function msgScadenze(C, S, today) {
  const P = makePlan(C, S), d = P.addD(P.parse(today), 3), ds = P.iso(d);
  const list = Object.values(S.tasks).filter(t => t.dl && !t.done && t.date === ds).map(t => t.title + (t.time ? ' alle ' + t.time : ''));
  if (!list.length) return null;
  return { title: list.length === 1 ? 'Scadenza tra 3 giorni' : `${list.length} scadenze tra 3 giorni`, body: `${giorno(d).replace(/^./, c => c.toUpperCase())}: ${elenco(list, 4)}`, tag: 'scadenze', ttl: 10 * 3600 };
}

// 4) Un'ora prima di un'attività inserita a mano con un orario (mai per università, laboratorio, allenamenti fissi).
// La funzione viene chiamata ogni 5 minuti: ogni orario cade in una sola finestra, quindi avvisa una volta sola.
function msgImpegni(C, S, today, hhmm) {
  const P = makePlan(C, S), tomorrow = P.iso(P.addD(P.parse(today), 1)), now = minuti(hhmm);
  return Object.entries(S.tasks).flatMap(([id, t]) => {
    if (t.done || P.isRem(id) || !/^\d{1,2}:\d{2}/.test(t.time || '')) return [];
    const tra = t.date === today ? minuti(t.time) - now : t.date === tomorrow ? minuti(t.time) + 1440 - now : -1;
    if (tra < 60 || tra >= 65) return [];
    return [{ title: t.dl ? `${t.title}: scade alle ${t.time}` : `${t.title} alle ${t.time}`, body: `Tra un'ora${!t.dl && t.end && !(t.endDate > t.date) ? ', fino alle ' + t.end : ''}`, tag: 'impegno-' + id, ttl: 3600, urgent: true }];
  });
}

// Cosa inviare in questo momento (ora italiana, arrotondata ai 5 minuti).
const FISSE = { '09:00': 'scadenze', '15:00': 'acqua', '20:30': 'acqua', '21:30': 'sera' };
const crea = (tipo, C, S, today, hhmm) => tipo === 'sera' ? msgSera(C, S, today) : tipo === 'acqua' ? msgAcqua(C, S, today, hhmm) : tipo === 'scadenze' ? msgScadenze(C, S, today) : null;
function daInviare(C, S, today, hhmm) {
  return [crea(FISSE[hhmm], C, S, today, hhmm), ...msgImpegni(C, S, today, hhmm)].filter(Boolean);
}
// ===== FINE PARTE PROVATA =====

// ---------- Dati ----------
// config.js è un file del sito: viene letto come testo (JSON5), mai eseguito.
async function loadConfig() {
  const r = await fetch(`${CONFIG_URL}?t=${Date.now()}`);
  if (!r.ok) throw new Error('config.js non raggiungibile: ' + r.status);
  const t = await r.text(), a = t.indexOf('{', t.indexOf('window.AGENDA_CONFIG'));
  // I giorni degli allenamenti sono chiavi numeriche (0: …), che JSON5 vuole tra virgolette.
  return JSON5.parse(t.slice(a, t.lastIndexOf('}') + 1).replace(/^(\s*)(\d+)\s*:/gm, '$1"$2":'));
}
async function loadData(db, userId: string, today: string) {
  const from = new Date(Date.parse(today) - 7 * 864e5).toISOString().slice(0, 10);
  const [d, t, o] = await Promise.all([
    db.from('days').select('date,h,top,fx').eq('user_id', userId).gte('date', from),
    db.from('tasks').select('id,title,date,time,end_time,end_date,area,dl,done').eq('user_id', userId)
      .not('date', 'is', null).or(`done.eq.false,date.gte.${from},end_date.gte.${from}`),
    db.from('settings').select('id,data').eq('user_id', userId),
  ]);
  if (d.error) throw d.error;
  if (t.error) throw t.error;
  if (o.error && !['42P01', 'PGRST205'].includes(o.error.code)) throw o.error;   // tabella non ancora creata: valgono gli orari di config.js
  return {
    settings: Object.fromEntries((o.data || []).map(r => [r.id, r.data])),
    days: Object.fromEntries(d.data.map(r => [r.date, r])),
    tasks: Object.fromEntries(t.data.map(r => [r.id, { title: r.title, date: r.date, time: r.time || '', end: r.end_time || '', endDate: r.end_date || '', area: r.area, dl: r.dl, done: r.done }])),
  };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'usa POST' }, 405);
  const input = await req.json().catch(() => ({})) as { mode?: string; kind?: string };
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  // Chi può chiamarla e per quali utenti.
  const { today, hhmm } = romeNow();
  let userIds: string[];
  let prefix = '';
  if (input.mode === 'cron') {
    const { data: secret, error } = await db.rpc('promemoria_secret');
    if (error || !secret || req.headers.get('x-cron-secret') !== secret) return json({ error: 'non autorizzato' }, 401);
    const { data, error: e2 } = await db.from('push_subs').select('user_id');
    if (e2) return json({ error: e2.message }, 500);
    userIds = [...new Set((data ?? []).map(r => r.user_id as string))];
  } else if (input.mode === 'test') {
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data, error } = await db.auth.getUser(token);
    if (error || !data.user) return json({ error: 'devi essere collegato' }, 401);
    userIds = [data.user.id];
    prefix = 'Prova · ';
  } else {
    return json({ error: 'mode deve essere "cron" o "test"' }, 400);
  }

  let C;
  try { C = await loadConfig(); } catch (e) { return json({ error: String(e) }, 502); }
  let sent = 0, failed = 0, removed = 0;
  const errors: string[] = [];
  for (const userId of userIds) {
    const { data: subs, error } = await db.from('push_subs').select('*').eq('user_id', userId);
    if (error) { errors.push(error.message); continue; }
    if (!subs?.length) continue;
    let msgs;
    try {
      const S = await loadData(db, userId, today);
      S.tasks = Object.fromEntries(makePlan(C, S).attive());   // via le volte che cadono in feste e vacanze
      msgs = input.mode === 'cron' ? daInviare(C, S, today, hhmm) : [crea(input.kind === 'acqua' ? 'acqua' : 'sera', C, S, today, hhmm)].filter(Boolean);
    } catch (e) { errors.push(String(e?.message ?? e)); continue; }
    for (const msg of msgs) for (const sub of subs as Sub[]) {
      try {
        const r = await sendPush(sub, { ...msg, title: prefix + msg.title });
        if (r.status >= 200 && r.status < 300) sent++;
        else if (r.status === 404 || r.status === 410) { await db.from('push_subs').delete().eq('endpoint', sub.endpoint); removed++; }
        else { failed++; errors.push(`${r.status} ${r.text}`.slice(0, 200)); }
      } catch (e) { failed++; errors.push(String(e).slice(0, 200)); }
    }
  }
  return json({ sent, failed, removed, errors });
});

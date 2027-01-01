// La mia agenda: logica dell'app.
// Dati: Supabase (tabelle days, tasks, goals). Settimana tipo: config.js.
{
const C = window.AGENDA_CONFIG || {};
const AREE = { uni: 'Università', sport: 'Sport', lavoro: 'Lavoro', pers: 'Personale', eventi: 'Eventi' };
const TRAIN = C.training || {};
const UNI = C.uni || { days: [], start: '', end: '' };
const REC = C.recurring || [];
const GG = ['Domenica','Lunedì','Martedì','Mercoledì','Giovedì','Venerdì','Sabato'];
const GS = ['Dom','Lun','Mar','Mer','Gio','Ven','Sab'];
const MM = ['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto','settembre','ottobre','novembre','dicembre'];

const pad = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addD = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; };
const monday = d => addD(d, -((d.getDay() + 6) % 7));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const PL = { from: '07:00', to: '22:30', step: 15, trainingDur: 90, defaultDur: 60, ...(C.planner || {}) };
const toMin = s => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };
const toHM = n => pad(Math.floor(n / 60)) + ':' + pad(n % 60);
const overlaps = (a, b) => a.rs < b.re && b.rs < a.re;

const S = { days: {}, tasks: {}, goals: {}, settings: {} };
let setOk = true;   // la tabella settings esiste?
let sb = null, user = null, weekOff = 0, monthOff = 0, selDay = null, pending = false, lastDel = null, signup = false;
let sheet = null;   // modulo aperto: { kind: 'task', id } oppure { kind: 'fx', ds, k }
let pushState = 'unknown';   // promemoria: unknown | unsupported | denied | off | on
const app = document.getElementById('app'), note = document.getElementById('note');
const toast = document.getElementById('toast'), tmsg = document.getElementById('tmsg'), tundo = document.getElementById('tundo');
const CACHE = 'agenda-cache-v1';
// Versione mostrata in fondo alla pagina: aggiornala insieme ai "?v=" in index.html a ogni pubblicazione.
const VERSION = '2027-01-01.2';

function flash(msg, undo, ms) { tmsg.textContent = msg; tundo.hidden = !undo; toast.classList.add('show'); clearTimeout(flash.t); flash.t = setTimeout(() => toast.classList.remove('show'), ms || (undo ? 5000 : 1800)); }
function cacheSave() { try { localStorage.setItem(CACHE, JSON.stringify(S)); } catch (e) {} }
let rev = 0;   // cresce a ogni modifica dei dati: chi fa conti lunghi li rifà solo allora (weeksAhead)
function cacheLoad() { rev++; try { const v = JSON.parse(localStorage.getItem(CACHE) || 'null'); if (v) for (const k of ['days', 'tasks', 'goals', 'settings']) S[k] = v[k] || {}; } catch (e) {} }

// ---------- Database ----------
const KEY = { days: 'date', tasks: 'id', goals: 'id', settings: 'id' };
function toRow(col, id, v) {
  const base = { user_id: user.id };
  if (col === 'days') return { ...base, date: id, h: v.h || {}, top: v.top || null, topd: v.topd || null, fx: v.fx && Object.keys(v.fx).length ? v.fx : null };
  if (col === 'tasks') return { ...base, id, title: v.title, date: v.date || null, time: v.time || null, end_time: v.end || null, end_date: v.endDate || null, area: v.area || 'pers', dl: !!v.dl, done: !!v.done };
  if (col === 'settings') return { ...base, id, data: v };
  return { ...base, id, title: v.title, month: v.month, area: v.area || 'pers', done: !!v.done };
}
// Coda delle modifiche: ognuna resta scritta sul dispositivo finché il database non conferma, così senza internet
// non si perde niente. Si manda solo ciò che è cambiato: due dispositivi sullo stesso giorno non si cancellano a vicenda.
// Q['colonna/id'] = { full: riga intera } | { del: 1 } | { p: solo i campi cambiati }.
const Q = {}, readers = new Set(), isObj = o => !!o && typeof o === 'object' && !Array.isArray(o), same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const qKey = k => `agenda-coda-${user.id}/${k}`, qLen = () => Object.keys(Q).length;
let qOff = false, qErr = '', qRun = null;
function qLoad() {
  for (const k in Q) delete Q[k];
  try { const pre = qKey(''); for (const k of Object.keys(localStorage)) if (k.startsWith(pre)) Q[k.slice(pre.length)] = JSON.parse(localStorage.getItem(k)); } catch (e) { console.error(e); }
}
function qSave(k) { try { if (Q[k]) localStorage.setItem(qKey(k), JSON.stringify(Q[k])); else localStorage.removeItem(qKey(k)); } catch (e) { console.error(e); } }
// Differenze di un giorno: h e fx per chiave (null = tolta), priorità per posizione.
function dayDiff(a = {}, b = {}) {
  const p = {};
  for (const f of ['h', 'fx']) for (const k of new Set([...Object.keys(a[f] || {}), ...Object.keys(b[f] || {})])) if (!same(a[f]?.[k], b[f]?.[k])) (p[f] = p[f] || {})[k] = b[f]?.[k] ?? null;
  for (const f of ['top', 'topd']) for (const i of [0, 1, 2]) if ((a[f]?.[i] || '') !== (b[f]?.[i] || '')) (p[f] = p[f] || {})[i] = b[f]?.[i] ?? (f === 'top' ? '' : false);
  return p;
}
function dayApply(row, p) {
  const r = { ...row };
  for (const f of ['h', 'fx']) if (p[f]) { r[f] = { ...(r[f] || {}) }; for (const [k, v] of Object.entries(p[f])) if (v === null) delete r[f][k]; else r[f][k] = v; }
  if (r.fx && !Object.keys(r.fx).length) r.fx = null;
  for (const [f, z] of [['top', ''], ['topd', false]]) if (p[f]) { r[f] = [0, 1, 2].map(i => r[f]?.[i] ?? z); for (const [i, v] of Object.entries(p[f])) r[f][i] = v; }
  return r;
}
function qJoin(col, a, b) {   // due modifiche alla stessa riga, una dopo l'altra
  if (!a || !b.p) return b;
  if (a.del) return a;
  if (a.full) return { full: { ...a.full, ...b.p } };
  if (col !== 'days') return { p: { ...a.p, ...b.p } };
  const p = { ...a.p }; for (const f in b.p) p[f] = { ...(p[f] || {}), ...b.p[f] };
  return { p };
}
const qApply = (col, row, id, e) => e.del ? null : e.full ? e.full : col === 'days' ? dayApply(row || { date: id, h: {} }, e.p) : row ? { ...row, ...e.p } : null;
function record(col, id, old, val, whole) {
  rev++;
  let e;
  if (val === null) e = { del: 1 };
  else if (col === 'days') e = { p: dayDiff(old, val) };
  else if (!old || whole) e = { full: toRow(col, id, val) };
  else { const a = toRow(col, id, old), b = toRow(col, id, val); e = { p: Object.fromEntries(Object.entries(b).filter(([k, v]) => !same(a[k], v))) }; }
  if (e.p && !Object.keys(e.p).length) return;
  const k = col + '/' + id;
  Q[k] = qJoin(col, Q[k], e); qSave(k);
  for (const L of readers) L[k] = qJoin(col, L[k], e);   // vale anche per le letture già partite
}
const fromRow = {
  days: r => ({ h: r.h || {}, ...(r.top ? { top: r.top } : {}), ...(r.topd ? { topd: r.topd } : {}), ...(r.fx ? { fx: r.fx } : {}) }),
  tasks: r => ({ title: r.title, date: r.date, time: r.time || '', end: r.end_time || '', endDate: r.end_date || '', area: r.area, dl: r.dl, done: r.done }),
  goals: r => ({ title: r.title, month: r.month, area: r.area, done: r.done }),
  settings: r => setClean(r.id, r.data),
};
// Una riga di settings controllata campo per campo (dal database o da un backup); null se non è valida.
function setClean(id, v) {
  const tx = (s, n = 80) => typeof s === 'string' ? s.trim().slice(0, n) : '', w = Array.from({ length: 7 }, (_, i) => i), num = (n, a, b) => Number.isInteger(n) && n >= a && n <= b;
  if (!isObj(v)) return null;
  if (/^r-rip-[a-z0-9]+$/.test(id)) return { off: true };
  if (/^v-\w+$/.test(id)) return isDay(v.from) && isDay(v.to) && v.from <= v.to ? { name: tx(v.name) || 'Vacanza', from: v.from, to: v.to, allen: !!v.allen } : null;
  if (/^a-[a-z0-9]\w{0,39}$/i.test(id)) {   // abitudine: nome, nome breve, posto, periodi in cui è attiva
    const on = (Array.isArray(v.on) ? v.on : []).filter(p => Array.isArray(p) && (p[0] === null || isDay(p[0])) && (p[1] === null || isDay(p[1])) && !(p[0] && p[1] && p[0] > p[1])).slice(-50).map(p => [p[0], p[1]]);
    return tx(v.name, 40) && on.length ? { name: tx(v.name, 40), short: tx(v.short, SHORT_MAX), ord: num(v.ord, 0, 999) ? v.ord : 99, on } : null;
  }
  if (!/^o-\d{8}$/.test(id) || !isDay(v.dal)) return null;
  const uni = {}, train = {}, U = isObj(v.uni) ? v.uni : {}, T = isObj(v.train) ? v.train : {};
  for (const i of w) {
    if (Array.isArray(U[i]) && isHM(U[i][0]) && isHM(U[i][1]) && U[i][0] < U[i][1]) uni[i] = [U[i][0], U[i][1]];
    if (isObj(T[i]) && isHM(T[i].t)) train[i] = { name: tx(T[i].name) || 'Allenamento', t: T[i].t, ...(num(T[i].dur, 5, 600) ? { dur: T[i].dur } : {}), ...(T[i].move === false ? { move: false } : {}) };
  }
  const rec = (Array.isArray(v.rec) ? v.rec : []).filter(r => isObj(r) && tx(r.name)).slice(0, 50).map(r => ({
    id: tx(r.id, 120) || tx(r.name), name: tx(r.name), area: AREE[r.area] ? r.area : 'pers', t: isHM(r.t) ? r.t : '', end: isHM(r.t) && isHM(r.end) && r.end > r.t ? r.end : '',
    ...(num(r.dur, 5, 1440) ? { dur: r.dur } : {}), from: isDay(r.from) ? r.from : null, to: isDay(r.to) ? r.to : null, move: !!r.move, off: !!r.off,
    ...(Array.isArray(r.weekdays) ? { weekdays: w.filter(i => r.weekdays.includes(i)) } : {}), ...(num(r.everyDays, 1, 366) && isDay(r.anchor) ? { everyDays: r.everyDays } : {}),
    ...(num(r.every, 2, 30) && isDay(r.anchor) ? { every: r.every } : {}), ...(isDay(r.anchor) ? { anchor: r.anchor } : {}) }));
  return { dal: v.dal, uni, train, rec };
}
const ask = async q => { const r = await q; if (r.error) throw Object.assign(new Error(r.error.message || 'errore'), { net: !r.error.code && !(r.status >= 400) }); return r.data; };
async function sendDays(ids, L) {   // si legge il giorno com'è adesso online e si aggiungono solo le modifiche
  const got = Object.fromEntries((await ask(sb.from('days').select('*').in('date', ids))).map(r => [r.date, r]));
  const rows = ids.map(ds => { const r = dayApply(got[ds] || { date: ds, h: {} }, L['days/' + ds].p); return toRow('days', ds, r); });
  await ask(sb.from('days').upsert(rows, { onConflict: 'user_id,date' }));
  return rows;
}
// Svuota la coda. Senza rete si ferma e riprova da sola; un errore su una riga non blocca le altre.
function flush() { return qRun = qRun || flushAll().finally(() => { qRun = null; }); }
async function flushAll() {
  const who = user?.id, bad = new Set(), had = qLen(); let moved = false;
  const work = async (list, fn) => {
    const L = Object.fromEntries(list.map(k => [k, Q[k]]));
    try {
      const rows = await fn(list.map(k => k.slice(k.indexOf('/') + 1)), L);
      if (user?.id !== who) return;
      for (const k of list) if (Q[k] === L[k]) { delete Q[k]; qSave(k); }
      if (rows) for (const r of rows) {   // il giorno può contenere anche ciò che ha scritto l'altro dispositivo
        const e = Q['days/' + r.date], v = fromRow.days(e ? qApply('days', r, r.date, e) : r);
        if (dayDiffers(S.days[r.date], v)) { S.days[r.date] = v; moved = true; }
      }
    } catch (e) {
      if (e.net) throw e;
      if (list.length > 1) { for (const k of list) if (Q[k]) await work([k], fn); return; }
      console.error(e); bad.add(list[0]); qErr = e.message;
    }
  };
  qErr = '';
  try {
    for (;;) {
      const ks = Object.keys(Q).filter(k => !bad.has(k)); if (!ks.length || user?.id !== who || !who) break;
      const pick = f => ks.filter(f).slice(0, 100), days = pick(k => k.startsWith('days/'));
      if (days.length) await work(days, sendDays);
      for (const col of ['tasks', 'goals', 'settings']) {
        const mine = f => pick(k => k.startsWith(col + '/') && f(Q[k] || {})), full = mine(e => e.full), part = mine(e => e.p), del = mine(e => e.del);
        if (full.length) await work(full, async (ids, L) => { await ask(sb.from(col).upsert(ids.map(i => L[col + '/' + i].full), { onConflict: col === 'settings' ? 'user_id,id' : 'id' })); });
        for (const k of part) if (Q[k]) await work([k], async (ids, L) => { await ask(sb.from(col).update(L[k].p).eq('id', ids[0])); });
        if (del.length) await work(del, async ids => { await ask(sb.from(col).delete().in('id', ids)); });
      }
    }
    if (qErr) flash('Non salvato online: resta su questo dispositivo. ' + qErr.slice(0, 80), false, 6000);
    else if (qOff && had) flash('Tutto salvato online');
    qOff = false;
  } catch (e) {
    if (!qOff) flash('Senza rete: salvato qui, parte da solo quando torna', false, 3500);
    qOff = true;
  }
  if (user?.id !== who) return;
  if (moved) { rev++; cacheSave(); render(); }
  if (qLen()) { clearTimeout(flush.t); flush.t = setTimeout(() => { if (user && qLen()) flush(); }, 20000); }
}
const dayDiffers = (a, b) => Object.keys(dayDiff(a, b)).length > 0;
function put(col, id, val, quiet) {
  record(col, id, S[col][id], val);
  if (val === null) delete S[col][id]; else S[col][id] = val;
  if (!quiet) render(true);
  cacheSave(); flush();
}
// Più righe in una volta sola: list = [[id, valore o null per eliminare]] (attività) oppure [[id, valore, raccolta]].
function putMany(list) {
  for (const [id, v, col = 'tasks'] of list) { record(col, id, S[col][id], v, true); if (v === null) delete S[col][id]; else S[col][id] = v; }
  render(true); cacheSave(); flush();
}
function setDay(ds, patch, quiet) { put('days', ds, { ...(S.days[ds] || {}), ...patch }, quiet); }

// Recupero (una volta per dispositivo): finché il database negava i permessi, ogni dispositivo
// ha salvato solo nella propria memoria. Al primo collegamento riuscito, quello che c'è qui e
// manca nel database viene caricato; per i giorni si uniscono le abitudini spuntate.
const RECOVER = 'agenda-recupero-1';
function mergeDay(a, b) {
  const h = { ...(a.h || {}) };
  for (const [k, v] of Object.entries(b.h || {})) if (v) h[k] = typeof v === 'number' ? Math.max(v, h[k] || 0) : Array.isArray(v) ? (v.length > (h[k] || []).length ? v : h[k]) : true;
  const src = (b.top || []).some(x => x) ? b : a, r = { h };
  if (src.top) r.top = src.top;
  if (src.topd) r.topd = src.topd;
  const fx = { ...(a.fx || {}), ...(b.fx || {}) };
  if (Object.keys(fx).length) r.fx = fx;
  return r;
}
async function recoverLocal(srv) {
  if (localStorage.getItem(RECOVER)) return;
  // Si parte dalla copia salvata nel dispositivo (dopo un nuovo accesso S è ancora vuoto), più le modifiche in memoria.
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(CACHE) || '{}') || {}; } catch (e) {}
  const L = {};
  for (const k of ['days', 'tasks', 'goals']) L[k] = { ...(saved[k] || {}), ...S[k] };
  const up = { days: [], tasks: [], goals: [] };
  for (const [id, v] of Object.entries(L.tasks)) if (!srv.tasks[id]) { srv.tasks[id] = v; up.tasks.push(toRow('tasks', id, v)); }
  for (const [id, v] of Object.entries(L.goals)) if (!srv.goals[id]) { srv.goals[id] = v; up.goals.push(toRow('goals', id, v)); }
  for (const [ds, v] of Object.entries(L.days)) {
    const m = srv.days[ds] ? mergeDay(srv.days[ds], v) : v;
    if (JSON.stringify(m) !== JSON.stringify(srv.days[ds])) { srv.days[ds] = m; up.days.push(toRow('days', ds, m)); }
  }
  try {
    for (const col of ['days', 'tasks', 'goals']) if (up[col].length) {
      const r = await sb.from(col).upsert(up[col], { onConflict: col === 'days' ? 'user_id,date' : 'id' });
      if (r.error) throw r.error;
    }
    localStorage.setItem(RECOVER, new Date().toISOString());
    const n = up.days.length + up.tasks.length + up.goals.length;
    if (n) flash('Dati di questo dispositivo salvati online');
  } catch (e) { console.error(e); flash('Recupero non riuscito: riprova più tardi'); }
}
// Supabase dà al massimo 1000 righe alla volta: si legge a pagine, altrimenti con molti impegni ne mancherebbero.
async function readAll(col) {
  const data = [];
  for (;;) {
    const r = await sb.from(col).select('*').order(KEY[col]).range(data.length, data.length + 999);
    if (r.error) return r;
    data.push(...r.data);
    if (r.data.length < 1000) return { data, error: null };
  }
}
let loadN = 0, loadOk = 0;
async function loadAll() {
  const me = ++loadN, who = user.id, L = JSON.parse(JSON.stringify(Q)), cols = ['days', 'tasks', 'goals', 'settings'];
  readers.add(L);
  try {
    const res = await Promise.all(cols.map(readAll)), had = setOk;
    if (user?.id !== who || me < loadOk) return;   // è già arrivata una lettura più recente
    // Tabella settings non ancora creata: il resto funziona lo stesso, con gli orari di config.js.
    if (['42P01', 'PGRST205'].includes(res[3].error?.code)) { setOk = false; res[3] = { data: [], error: null }; } else if (!res[3].error) setOk = true;
    const bad = res.find(r => r.error);
    if (bad) { if (!qOff && bad.error.code) note.textContent = 'Non riesco a leggere i dati (' + bad.error.message + ').'; return; }
    loadOk = me;
    const rows = Object.fromEntries(cols.map((c, i) => [c, Object.fromEntries(res[i].data.map(r => [r[KEY[c]], r]))]));
    // Le modifiche non ancora arrivate online (o fatte durante la lettura) restano sopra ai dati letti.
    for (const [k, e] of Object.entries(L)) { const i = k.indexOf('/'), c = k.slice(0, i), id = k.slice(i + 1), r = qApply(c, rows[c][id], id, e); if (r) rows[c][id] = r; else delete rows[c][id]; }
    const srv = Object.fromEntries(cols.map(c => [c, Object.fromEntries(Object.entries(rows[c]).map(([id, r]) => [id, fromRow[c](r)]).filter(x => x[1]))]));
    await recoverLocal(srv);
    if (user?.id !== who) return;
    // Modifiche fatte mentre il recupero salvava.
    for (const [k, e] of Object.entries(L)) if (k.startsWith('days/') && e.p) { const id = k.slice(5); srv.days[id] = fromRow.days(dayApply(srv.days[id] || { h: {} }, e.p)); }
    note.textContent = '';
    if (had === setOk && cols.every(c => same(sorted(S[c]), sorted(srv[c])))) return;   // niente di nuovo: non si ridisegna
    Object.assign(S, srv); rev++; cacheSave(); render();
  } finally { readers.delete(L); }
}
const sorted = o => Object.keys(o).sort().map(k => [k, Object.entries(o[k]).filter(x => x[1] !== undefined).sort((a, b) => a[0] < b[0] ? -1 : 1)]);
const sync = () => { if (user) { if (qLen()) flush(); loadAll(); } };

// ---------- Ripristino del backup ----------
// Il file viene controllato campo per campo; niente di ciò che c'è adesso viene cancellato.
let bk = null;   // { name, when, miss, diff, err }
const isDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && iso(parse(s)) === s, isHM = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
function bkClean(j) {
  if (!isObj(j) || !isObj(j.days) || !isObj(j.tasks) || !isObj(j.goals)) throw new Error('Questo file non è un backup dell’agenda.');
  const out = { days: {}, tasks: {}, goals: {}, settings: {} }, tx = s => typeof s === 'string' ? s.slice(0, 500) : '', ok = id => /^[\w-]{1,80}$/.test(id), ar = a => AREE[a] ? a : 'pers';
  for (const [ds, v] of Object.entries(j.days)) if (isDay(ds) && isObj(v)) {
    const d = { h: {} };
    for (const [k, x] of Object.entries(isObj(v.h) ? v.h : {})) if (/^\w{1,40}$/.test(k) && k !== '__proto__' && (typeof x === 'boolean' || (typeof x === 'number' && x >= 0 && x <= 30) || (Array.isArray(x) && x.every(isHM)))) d.h[k] = x;
    if (Array.isArray(v.top)) d.top = [0, 1, 2].map(i => tx(v.top[i]));
    if (Array.isArray(v.topd)) d.topd = [0, 1, 2].map(i => !!v.topd[i]);
    if (isObj(v.fx)) { const fx = Object.fromEntries(Object.entries(v.fx).filter(([k, x]) => k !== '__proto__' && isObj(x) && (x.skip === true || isHM(x.t))).map(([k, x]) => [k.slice(0, 200), x.skip ? { skip: true } : { t: x.t }])); if (Object.keys(fx).length) d.fx = fx; }
    out.days[ds] = d;
  }
  for (const [id, t] of Object.entries(j.tasks)) if (ok(id) && isObj(t) && tx(t.title).trim()) {
    const date = isDay(t.date) ? t.date : null;
    out.tasks[id] = { title: tx(t.title), date, time: isHM(t.time) ? t.time : '', end: isHM(t.end) ? t.end : '', endDate: date && isDay(t.endDate) && t.endDate >= date ? t.endDate : '', area: ar(t.area), dl: !!t.dl, done: !!t.done };
  }
  for (const [id, g] of Object.entries(j.goals)) if (ok(id) && isObj(g) && tx(g.title).trim() && /^\d{4}-(0[1-9]|1[0-2])$/.test(g.month)) out.goals[id] = { title: tx(g.title), month: g.month, area: ar(g.area), done: !!g.done };
  for (const [id, v] of Object.entries(isObj(j.settings) ? j.settings : {})) { const c = setClean(id, v); if (c) out.settings[id] = c; }   // nei backup vecchi non c'è
  return out;
}
function bkRead(text, name) {
  let j; try { j = JSON.parse(text); } catch (e) { throw new Error('Questo file non è un backup dell’agenda.'); }
  const B = bkClean(j), miss = [], diff = [];
  for (const id in B.days) {
    const a = S.days[id], b = B.days[id], m = a && { ...a, ...b, h: { ...a.h, ...b.h }, ...(a.fx || b.fx ? { fx: { ...(a.fx || {}), ...(b.fx || {}) } } : {}) };
    if (!a) miss.push([id, b, 'days']); else if (dayDiffers(a, m)) diff.push([id, m, 'days']);
  }
  for (const c of ['tasks', 'goals', 'settings']) for (const id in B[c]) { const a = S[c][id], b = B[c][id]; if (!a) miss.push([id, b, c]); else if (!same(toRow(c, id, a), toRow(c, id, b))) diff.push([id, b, c]); }
  return { name, when: isDay(String(j.exported).slice(0, 10)) ? String(j.exported).slice(0, 10) : '', n: ['days', 'tasks', 'goals'].map(c => Object.keys(B[c]).length), miss, diff };
}
function bkPick() {
  const f = document.createElement('input'); f.type = 'file'; f.accept = '.json,application/json';
  f.onchange = async () => {
    const x = f.files[0]; if (!x) return;
    try { if (x.size > 2e7) throw new Error('Il file è troppo grande per essere un backup.'); bk = bkRead(await x.text(), x.name); } catch (e) { bk = { err: e.message }; }
    openSheet({ kind: 'panel', p: 'restore' });
  };
  f.click();
}
function bkGo(all) {
  const l = [...bk.miss, ...(all ? bk.diff : [])]; if (!l.length) return;
  // I giorni nuovi, annullando, tornano vuoti: una riga di "days" non si cancella mai.
  lastDel = ['many', l.map(([id, , c]) => [id, S[c][id] || (c === 'days' ? { h: {} } : null), c])];
  sheet = null; bk = null; putMany(l); flash(l.length === 1 ? 'Recuperato 1 elemento' : `Recuperati ${l.length} elementi`, true, 9000);
}
const quante = (n, a, b) => `${n} ${n === 1 ? a : b}`;
function bkView() {
  if (!bk || bk.err) return `<p class="empty">${esc(bk?.err || 'Scegli un file di backup.')}</p><div class="row"><button class="primary" data-act="bkpick">Scegli un altro file</button></div>`;
  const d = bk.when && parse(bk.when), m = bk.miss.length, c = bk.diff.length;
  return `<p class="sub">Backup${d ? ` del ${d.getDate()} ${MM[d.getMonth()]} ${d.getFullYear()}` : ''}: ${quante(bk.n[0], 'giorno', 'giorni')}, ${quante(bk.n[1], 'attività', 'attività')}, ${quante(bk.n[2], 'obiettivo', 'obiettivi')}.</p>
    ${m || c ? `<section class="card"><h2>${m ? quante(m, 'elemento manca', 'elementi mancano') + ' nell’agenda' : 'Non manca niente'}</h2><p class="hint">${m ? 'Tra questi può esserci anche ciò che hai eliminato apposta.' : 'Tutto ciò che è nel backup è già nell’agenda.'}</p>${m ? `<div class="row"><button class="primary" data-act="bkgo">Recupera ciò che manca</button></div>` : ''}</section>
    ${c ? `<section class="card"><h2>${quante(c, 'elemento è diverso', 'elementi sono diversi')}</h2><p class="hint">Li hai cambiati dopo il backup. Puoi riportarli a com’erano.</p><div class="row"><button class="ghost" data-act="bkgo" data-v="tutto">${m ? 'Recupera e riporta indietro' : 'Riporta a com’erano'}</button></div></section>` : ''}<p class="hint">Quello che hai aggiunto dopo resta.</p>` : '<p class="empty">È tutto uguale: non c’è niente da recuperare.</p>'}`;
}

// ---------- Promemoria (notifiche push) ----------
// L'iPhone le permette solo se l'agenda è aperta dall'icona sulla schermata Home (iOS 16.4+).
const pushOk = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!C.vapidPublicKey;
const b64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
async function saveSub(sub) {
  const j = sub.toJSON();
  const r = await sb.from('push_subs').upsert({ endpoint: j.endpoint, user_id: user.id, p256dh: j.keys.p256dh, auth: j.keys.auth }, { onConflict: 'endpoint' });
  if (r.error) throw r.error;
}
// Rinnovo (una volta per dispositivo): il vecchio progetto Supabase, non più accessibile, conosce ancora
// l'iscrizione di questo telefono e manda una seconda notifica alle 21:30. Con un'iscrizione nuova la
// vecchia smette di valere, e resta solo la notifica del progetto attuale.
const RENEW = 'agenda-push-rinnovo-1';
const newSub = reg => reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(C.vapidPublicKey) });
async function renewSub(reg, sub) {
  try { if (localStorage.getItem(RENEW)) return sub; } catch (e) { return sub; }
  const old = sub.endpoint;
  if (!(await sub.unsubscribe())) return sub;
  localStorage.setItem(RENEW, new Date().toISOString());
  const r = await sb.from('push_subs').delete().eq('endpoint', old);
  if (r.error) console.error(r.error);   // non blocca: la funzione toglie da sola le iscrizioni scadute
  try { return await newSub(reg); }
  catch (e) {   // se il telefono pretende un tocco, si completa al primo tocco sull'app
    app.addEventListener('click', () => { if (pushState !== 'on') pushOn(); }, { once: true });
    throw e;
  }
}
async function pushInit() {
  if (pushInit.started) return;
  pushInit.started = true;
  if (!pushOk()) { pushState = 'unsupported'; render(); return; }
  try {
    const reg = await navigator.serviceWorker.register('sw.js');
    const sub = await reg.pushManager.getSubscription();
    if (Notification.permission === 'denied') pushState = 'denied';
    else if (sub && Notification.permission === 'granted') { const s = await renewSub(reg, sub); pushState = 'on'; await saveSub(s); }
    else pushState = 'off';
  } catch (e) { console.error(e); if (pushState === 'unknown') pushState = 'off'; }
  render();
}
async function pushOn() {
  const perm = await Notification.requestPermission();   // deve partire subito dal tocco sul pulsante
  if (perm !== 'granted') { pushState = perm === 'denied' ? 'denied' : 'off'; render(true); flash('Notifiche non consentite'); return; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || await newSub(reg);
    await saveSub(sub);
    pushState = 'on'; render(true); flash('Notifiche attivate');
  } catch (e) { console.error(e); flash('Attivazione non riuscita: ' + String((e && (e.message || e.name)) || e).slice(0, 90), false, 8000); }
}
async function pushTest() {
  flash('Invio in corso…');
  const { data, error } = await sb.functions.invoke('promemoria', { body: { mode: 'test' } });
  if (error) { console.error(error); flash('Prova non riuscita: ' + String(error.message || error).slice(0, 90), false, 8000); return; }
  if (data && data.errors && data.errors.length && !data.sent) { flash('Prova non riuscita: ' + String(data.errors[0]).slice(0, 90), false, 8000); return; }
  flash(data && data.sent ? 'Inviata: arriva tra pochi secondi' : 'Nessun dispositivo iscritto');
}
const pushList = `<ul class="plist"><li><b>21:30</b> cosa c’è domani</li><li><b>15:00 e 20:30</b> a che punto sei con l’acqua</li><li><b>9:00</b> scadenze tra 3 giorni</li><li><b>Un’ora prima</b> delle attività con un orario</li></ul>`;
// Riquadro visibile finché i promemoria non sono attivi (con la spiegazione se non si può).
function pushCard() {
  if (pushState === 'on' || pushState === 'unknown') return '';
  const inSafari = /iPhone|iPad/.test(navigator.userAgent) && navigator.standalone === false;
  const why = pushState === 'denied' ? 'Le notifiche sono bloccate: riattivale in Impostazioni → Notifiche → Agenda, poi riapri l’app.'
    : pushState === 'unsupported' ? (inSafari ? 'Sei in Safari: apri l’agenda dall’icona sulla schermata Home per attivarli.'
      : 'Qui le notifiche non sono disponibili. Su iPhone servono iOS 16.4 o successivo e l’agenda aperta dall’icona sulla schermata Home.') : '';
  return `<section class="card"><h2>Notifiche</h2>${pushList}
  ${why ? `<p class="hint">${why}</p>` : '<div class="row"><button class="primary" data-act="pushon">Attiva promemoria</button></div>'}</section>`;
}

// ---------- Agenda ----------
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
function setFx(ds, k, val) {
  const fx = { ...(S.days[ds]?.fx || {}) };
  if (val) fx[k] = val; else delete fx[k];
  sheet = sheetBack(); setDay(ds, { fx });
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
// Impegni che si ripetono: ogni volta è una riga di tasks, con id "rip-<serie>-<AAAAMMGG>" (reminder: "rem-rip-…").
const RIP_MAX = 100, RIP_U = { g: ['giorno', 'giorni'], s: ['settimana', 'settimane'], m: ['mese', 'mesi'], a: ['anno', 'anni'] };
const serie = id => { const g = serieOf(id); return g ? Object.entries(S.tasks).filter(([k, t]) => t.date && serieOf(k) === g).sort((a, b) => a[1].date.localeCompare(b[1].date)) : []; };
// Date da start a end, ogni n unità; per le settimane days = giorni scelti (0 = domenica). I mesi corti usano l'ultimo giorno.
function ripDates(start, end, n, u, days) {
  const s = parse(start), out = [], add = d => { const x = iso(d); if (x >= start && x <= end) out.push(x); return x <= end; };
  for (let i = 0; out.length <= RIP_MAX && i < 4000; i += n) {
    if (u === 's') { const m = addD(monday(s), i * 7); if (iso(m) > end) break; for (let j = 0; j < 7; j++) { const d = addD(m, j); if ((days.length ? days : [s.getDay()]).includes(d.getDay())) add(d); } }
    else if (u === 'g') { if (!add(addD(s, i))) break; }
    else { const k = u === 'm' ? i : i * 12, last = new Date(s.getFullYear(), s.getMonth() + k + 1, 0).getDate(); if (!add(new Date(s.getFullYear(), s.getMonth() + k, Math.min(s.getDate(), last)))) break; }
  }
  return out;
}
const ripText = (n, u) => n === 1 ? 'ogni ' + RIP_U[u][0] : `ogni ${n} ${RIP_U[u][1]}`;
// Attività arretrate. Di un impegno che si ripete conta solo l'ultima volta mancata, così non si accumulano.
function lateTasks(today) {
  const all = attive(), l = all.filter(([, t]) => t.date && lastDay(t) < today && !t.done), last = {};
  for (const [id, t] of all) { const g = serieOf(id); if (g && t.date && lastDay(t) < today && !(last[g] > t.date)) last[g] = t.date; }
  return l.filter(([id, t]) => !serieOf(id) || t.date === last[serieOf(id)]);
}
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
const trainOf = d => dayPlan(d).find(x => x.train) || null;
// Abitudini attive in un giorno: [chiave, nome]. Si chiede per centinaia di giorni, quindi si ricorda finché non cambia `rev`.
let habMemo = { rev: -1 };
function habAll() { if (habMemo.rev !== rev) { const all = abitudini(); habMemo = { rev, all, by: new Map(all.map(h => [h.k, h])), day: new Map() }; } return habMemo.all; }
const habOf = k => { habAll(); return habMemo.by.get(k); };
function habs(ds = iso(new Date())) {
  const all = habAll(); let l = habMemo.day.get(ds);
  if (!l) habMemo.day.set(ds, l = all.filter(h => attivaIl(h, ds)).map(h => [h.k, h.name]));
  return l;
}
const habOn = (ds, k) => { const h = habOf(k); return !!h && attivaIl(h, ds); };
// Abitudini attive almeno un giorno in un periodo; se il periodo non è finito, solo quelle di oggi.
function habsIn(days) {
  const today = iso(new Date()), l = days.map(iso);
  return l[l.length - 1] >= today ? habs(today) : habAll().filter(h => l.some(ds => attivaIl(h, ds))).map(h => [h.k, h.name]);
}
function countDay(ds) { const h = S.days[ds]?.h || {}; return habs(ds).filter(([k]) => h[k]).length; }
function pctDay(ds) { const n = habs(ds).length; return n ? countDay(ds) / n : 0; }
function streak(k) {
  let d = new Date(), n = 0;
  if (!S.days[iso(d)]?.h?.[k]) d = addD(d, -1);
  while (S.days[iso(d)]?.h?.[k]) { n++; d = addD(d, -1); }
  return n > 1 ? n + ' giorni di fila' : '';
}

// ---------- Acqua e anello del giorno ----------
// I bicchieri stanno in days.h con la chiave "_acqua" (un numero): nessuna colonna in più nel database.
// Non è un'abitudine: percentuali e grafici guardano solo le abitudini (habs).
const WATER = { goal: 8, ml: 250, ...(C.water || {}) };
const waterOf = ds => Number(S.days[ds]?.h?._acqua) || 0;
// "_acquao" = l'ora di ogni bicchiere segnato oggi ("HH:MM"), per il grafico "Quando bevi".
function setWater(n, ds = iso(new Date())) {
  const h = { ...(S.days[ds]?.h || {}) }, now = new Date();
  n = Math.max(0, Math.min(30, n));
  if (ds === iso(now)) {
    const t = [...(h._acquao || [])].slice(0, n), add = n - waterOf(ds);
    for (let i = 0; i < add; i++) t.push(toHM(now.getHours() * 60 + now.getMinutes()));
    h._acquao = t;
  }
  h._acqua = n;
  setDay(ds, { h });
}
// Cosa conta nell'anello: abitudini, priorità scritte, attività che finiscono oggi, acqua (vale come una voce).
function ringParts() {
  const ds = iso(new Date()), day = S.days[ds] || {}, top = day.top || [], topd = day.topd || [];
  const pri = [0, 1, 2].filter(i => top[i] && top[i].trim());
  const tk = attive().filter(([id, t]) => t.date && !isRem(id) && lastDay(t) === ds);
  const w = waterOf(ds), parts = [
    { p: 'habits', icon: 'habit', n: 'Abitudini', a: countDay(ds), of: habs(ds).length },
    { p: 'prio', icon: 'list', n: 'Priorità', a: pri.filter(i => topd[i]).length, of: pri.length },
    { p: 'agenda', icon: 'clock', n: 'Attività di oggi', a: tk.filter(([, t]) => t.done).length, of: tk.length },
    { p: 'water', icon: 'drop', n: 'Acqua', a: w, of: WATER.goal, one: 1 },
  ];
  let got = 0, tot = 0;
  for (const x of parts) if (x.of) { got += x.one ? Math.min(1, x.a / x.of) : x.a; tot += x.one ? 1 : x.of; }
  const f = tot ? got / tot : 0;
  return { parts, f, pct: f >= 1 ? 100 : Math.min(99, Math.round(f * 100)) };
}
const ringSvg = f => `<svg class="rg" viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="26"/><circle class="v" cx="30" cy="30" r="26" pathLength="100" style="stroke-dashoffset:${(100 - f * 100).toFixed(1)}"/></svg>`;
function ringButton() {
  const { f, pct } = ringParts();
  return `<button class="dayring${f ? '' : ' zero'}" data-act="open" data-p="ring" aria-label="Giornata completata al ${pct}%: apri">${ringSvg(f)}<b>${pct}<small>%</small></b></button>`;
}
const glassEl = n => `<span class="gls" aria-hidden="true"><i style="transform:scaleY(${Math.min(1, n / WATER.goal).toFixed(3)})"></i></span>`;

// ---------- Grafici delle abitudini ----------
let pgTab = 0, trDay = '';   // grafico mostrato nella schermata intera; giorno scelto negli allenamenti
let trWeek = '';   // settimana scelta nel grafico degli allenamenti
let habSel = '', habDay = '', habWeek = '';   // abitudine ('' = tutte), giorno e settimana scelti nei grafici
const dayVal = (ds, k) => k ? (S.days[ds]?.h?.[k] ? 1 : 0) : pctDay(ds);
// Si conta dal primo giorno in cui hai spuntato qualcosa, così i giorni prima non abbassano le medie.
const firstDay = () => Object.keys(S.days).filter(ds => countDay(ds) > 0).sort()[0] || iso(new Date());
const pc = f => f === null ? '—' : Math.round(f * 100) + '%';

// ---------- Scrittura veloce ----------
// "dentista martedì alle 16" → titolo "dentista", martedì prossimo, 16:00. Restituisce null se non riconosce niente.
const deacc = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const WD = GG.map(g => deacc(g).toLowerCase());
const QAREA = [['uni', /\b(esame|lezione|studi\w*|ripass\w*|capitolo|universita|tesi|relazione|consegna|revisione|prof\w*|laboratorio)\b/], ['sport', /\b(palestra|corsa|correre|allenamento|calcetto|calcio|nuoto|piscina|padel|tennis|partita)\b/],
  ['lavoro', /\b(lavoro|turno|riunione|colloquio|cliente)\b/], ['eventi', /\b(concerto|festa|finale|mostra|cinema|teatro|viaggio|matrimonio|laurea|aperitivo)\b/]];
function parseQuick(text, now = new Date()) {
  // Si lavora su una copia senza accenti e minuscola, lunga uguale, e si segnano i pezzi riconosciuti.
  const src = text.normalize('NFC'), low = [...src].map(c => deacc(c).toLowerCase().charAt(0) || ' ').join('');
  if (low.length !== src.length) return null;
  let rest = low;
  const r = {}, take = (re, fn) => { const m = rest.match(re); if (!m) return false; if (fn(m) === false) return false; rest = rest.slice(0, m.index) + '\u0001'.repeat(m[0].length) + rest.slice(m.index + m[0].length); return true; };
  const MON = MM.join('|'), today = addD(now, 0);
  const mk = (day, mon, yr) => {   // prossima data valida con quel giorno (e mese)
    for (let i = 0; i < 24; i++) {
      const d = new Date(yr || today.getFullYear(), (mon != null ? mon : today.getMonth()) + (mon != null ? 0 : i), day);
      if (mon != null && !yr) d.setFullYear(today.getFullYear() + i);
      if (d.getDate() === day && (yr || d >= today)) return d;
      if (yr) return null;
    }
    return null;
  };
  const hm = (h, m, part) => { h = +h; m = +(m || 0); if (h > 24 || m > 59) return null; if (h === 24) h = 0; else if (h < 12 && /\b(stasera|questa sera)\b/.test(low)) h += 12; else if (h < 12 && (part ? /sera|pomeriggio/.test(part) : h > 0 && h < 7)) h += 12; return h * 60 + m; };
  // Ripetizione: "ogni lunedì e giovedì", "ogni 2 settimane", "tutti i giorni"… e "fino al 30 giugno", "fino a giugno"
  const WL = `(?:${WD.join('|')})`;
  take(new RegExp(`\\b(?:ogni|tutti i|tutte le) (${WL}(?:(?:, ?| e )${WL})*)\\b`), m => {
    const days = m[1].split(/, ?| e /).map(x => WD.indexOf(x)); let d = today; while (!days.includes(d.getDay())) d = addD(d, 1);
    r.rep = { n: 1, u: 's', days }; r.date = iso(d);
  }) || take(/\b(?:ogni|tutti i|tutte le|tutti gli) (?:(\d{1,2}|due|tre|quattro) )?(giorn[oi]|settiman[ae]|mes[ei]|ann[oi])\b/, m => {
    const n = { due: 2, tre: 3, quattro: 4 }[m[1]] || +(m[1] || 1); if (n < 1 || n > 30) return false;
    r.rep = { n, u: m[2][0] };
  });
  if (r.rep) take(new RegExp(`\\bfino al(?:l')? ?(\\d{1,2}) (${MON})(?: (20\\d{2}))?\\b`), m => { const d = mk(+m[1], MM.indexOf(m[2]), m[3] && +m[3]); if (!d) return false; r.until = iso(d); })
    || take(new RegExp(`\\bfino a(?:d)? (${MON})\\b`), m => { const d = mk(1, (MM.indexOf(m[1]) + 1) % 12); r.until = iso(addD(d, -1)); });
  // Periodo: "dal 3 al 5 gennaio"
  take(new RegExp(`\\bdal(?:l')? ?(\\d{1,2})(?: (${MON}))? al(?:l')? ?(\\d{1,2})(?: (${MON}))?\\b`), m => {
    const m2 = m[4] ? MM.indexOf(m[4]) : null, m1 = m[2] ? MM.indexOf(m[2]) : m2;
    const a = mk(+m[1], m1); if (!a) return false;
    let b = new Date(a.getFullYear(), m2 != null ? m2 : a.getMonth(), +m[3]); if (b < a) b = m2 != null ? new Date(a.getFullYear() + 1, m2, +m[3]) : new Date(a.getFullYear(), a.getMonth() + 1, +m[3]);
    r.date = iso(a); r.endDate = iso(b);
  });
  // Orari: fascia, poi ora singola
  const H = '(\\d{1,2})(?:[:.](\\d{2}))?', PART = '(?: (?:di|del) (mattina|pomeriggio|sera))?';
  const span = m => { const a = hm(m[1], m[2]), b = hm(m[3], m[4]); if (a === null || b === null || b <= a) return false; r.time = toHM(a); r.end = toHM(b); };
  take(new RegExp(`\\bdalle (?:ore )?${H} alle (?:ore )?${H}\\b`), span) || take(/\b(\d{1,2})[:.](\d{2}) ?- ?(\d{1,2})[:.](\d{2})\b/, span)
    || take(new RegExp(`\\b(?:alle|dalle|ore|h) ?(?:ore )?${H}( e mezza)?${PART}\\b`), m => { const t = hm(m[1], m[3] ? 30 : m[2], m[4]); if (t === null) return false; r.time = toHM(t); })
    || take(/\b(\d{1,2}):(\d{2})\b/, m => { const t = hm(m[1], m[2], 'x'); if (t === null) return false; r.time = toHM(t); })
    || take(/\ba mezzogiorno\b/, () => { r.time = '12:00'; });
  // Giorno
  if (!r.date) take(new RegExp(`(?:\\b(?:${WD.join('|')}) )?\\b(?:il |l')?(\\d{1,2}) (${MON})(?: (20\\d{2}))?\\b`), m => { const d = mk(+m[1], MM.indexOf(m[2]), m[3] && +m[3]); if (!d) return false; r.date = iso(d); })
    || take(/\b(?:il )?(\d{1,2})\/(\d{1,2})(?:\/(20\d{2}))?\b/, m => { if (+m[2] < 1 || +m[2] > 12) return false; const d = mk(+m[1], +m[2] - 1, m[3] && +m[3]); if (!d) return false; r.date = iso(d); })
    || take(/\b(dopodomani|domani mattina|domattina|domani|oggi|stasera|stamattina)\b/, m => { r.date = iso(addD(today, m[1] === 'dopodomani' ? 2 : /^doma/.test(m[1]) ? 1 : 0)); })
    || take(/\b(?:tra|fra) (\d{1,2}|un|una|due|tre) (giorn[oi]|settiman[ae])\b/, m => { const n = { un: 1, una: 1, due: 2, tre: 3 }[m[1]] || +m[1]; r.date = iso(addD(today, n * (m[2][0] === 's' ? 7 : 1))); })
    || take(new RegExp(`\\b(?:di |questo |questa )?(${WD.join('|')})(?: prossim[oa])?(?: (\\d{1,2})(?![\\d:.]))?\\b`), m => {
      const w = WD.indexOf(m[1]); let d = addD(today, ((w - today.getDay() + 7) % 7) || 7);
      if (m[2]) {   // "martedì 16": è il giorno 16 se cade di martedì entro un mese, altrimenti le 16:00
        const c = mk(+m[2], null);
        if (c && c.getDay() === w && daysBetween(iso(today), iso(c)) <= 31) d = c;
        else if (!r.time && +m[2] >= 1 && +m[2] <= 24) r.time = toHM(hm(m[2], 0)); else return false;
      }
      r.date = iso(d);
    })
    || take(/\b(?:il giorno|il|l') ?(\d{1,2})\b/, m => { const d = mk(+m[1], null); if (!d) return false; r.date = iso(d); });
  if (/\bcompleanno\b/.test(low)) r.rem = true;
  if (/\b(scadenza|consegna|consegnare|esame)\b/.test(low) && !r.endDate) r.dl = true;
  if (!r.date && !r.time && !r.rem && !r.rep) return null;
  r.area = (QAREA.find(([, re]) => re.test(low)) || ['pers'])[0];
  const title = [...src].map((c, i) => rest[i] === '\u0001' ? '\u0001' : c).join('').replace(/\u0001+/g, ' ').replace(/\s+/g, ' ').replace(/(?:^|\s)(?:alle|il|di|per)\s*$/i, '').replace(/^[\s,;-]+|[\s,;-]+$/g, '');
  r.title = title ? cap(title) : cap(src.trim());
  return r;
}
// Mentre scrivi: riempie i campi sotto (tranne quelli che hai già cambiato a mano) e mostra cosa ha capito.
function quickFill(f) {
  const r = parseQuick(f.title.value), out = f.querySelector('.qk');
  const set = (n, v) => { const el = f.elements[n]; if (el && !el.dataset.man) { if (el.type === 'checkbox') el.checked = !!v; else el.value = v; } };
  set('date', r?.date || f.elements.date.defaultValue); set('time', r?.time || f.elements.time.defaultValue); set('end', r?.end || ''); set('enddate', r?.endDate || '');
  set('rip', r?.rep); set('ripn', r?.rep?.n || 1); set('ripu', r?.rep?.u || 's'); f.ripq = r?.rep?.days || null; f.ripFine = r?.until || '';
  set('rem', r?.rem); set('dl', r?.dl); set('area', r?.area || 'pers');
  if (!r) { out.innerHTML = '<span>Prova: “dentista martedì alle 16”</span>'; return; }
  const v = n => f.elements[n].value, d = v('date') ? parse(v('date')) : null, e = v('enddate') ? parse(v('enddate')) : null, rem = f.elements.rem.checked;
  const bits = [d && (e ? `dal ${d.getDate()} ${MM[d.getMonth()]} al ${e.getDate()} ${MM[e.getMonth()]}` : longDate(d)), !rem && v('time') && (v('end') ? `${v('time')}–${v('end')}` : 'alle ' + v('time')), rem ? 'reminder' : AREE[v('area')], !rem && f.elements.dl.checked && 'scadenza', f.elements.rip.checked && +f.elements.ripn.value > 0 && (f.ripq?.length && !f.dataset.wman && f.elements.ripu.value === 's' && f.elements.ripn.value === '1' ? 'ogni ' + f.ripq.map(g => GG[g].toLowerCase()).join(' e ') : ripText(+f.elements.ripn.value, f.elements.ripu.value))].filter(Boolean);
  out.innerHTML = `<b>${esc(r.title)}</b>${bits.map(b => `<i>${esc(b)}</i>`).join('')}`;
}

// Titolo di un'attività: toccandolo si apre il modulo di modifica.
const taskName = (id, title) => `<button class="nm lk" data-act="edit" data-id="${id}" aria-label="Modifica: ${esc(title)}">${esc(title)}</button>`;
function agenda(d) {
  const it = dayPlan(d);
  if (!it.length) return '<p class="empty">Niente in programma.</p>';
  // Passati (giorni prima di oggi, o già finiti oggi): barrati come nel widget.
  const ds = iso(d), now = new Date(), today = iso(now), nowMin = now.getHours() * 60 + now.getMinutes();
  const isPast = x => !x.rem && (ds < today || (ds === today && !!x.t && (x.re != null ? x.re : toMin(x.t)) <= nowMin));
  const sub = x => x.rem ? 'Reminder' : x.why || (x.id ? [x.span, AREE[x.a]].filter(Boolean).join(' · ') : x.fx ? 'impegno fisso' : '');
  return '<ul class="ag">' + it.map(x => `<li class="${x.done ? 'done' : ''}${x.skip ? ' skip' : ''}${isPast(x) ? ' past' : ''}">
    <span class="tm">${x.t ? esc(x.t) + (x.e ? '<small>' + esc(x.e) + '</small>' : '') : x.rem ? svg('star', 'i star') : '—'}</span>
    <span class="dot ${esc(x.a)}"></span>
    <span class="tt${x.fx ? ' fx' : ''}">${x.dl ? '<span class="dl">Scadenza · </span>' : ''}${x.id ? taskName(x.id, x.n) : `<span class="nm">${esc(x.n)}</span>`}${sub(x) ? '<small class="why">' + esc(sub(x)) + '</small>' : ''}</span>
    ${x.id ? `<span class="acts">${x.rem ? '' : `<button class="mini${x.done ? ' on' : ''}" data-act="done" data-id="${x.id}" aria-label="Segna come fatto">✓</button>`}<button class="mini" data-act="del" data-id="${x.id}" aria-label="Elimina">×</button></span>`
      : x.k ? `<span class="acts"><button class="mini${x.ov ? ' ovr' : ''}" data-act="fx" data-d="${iso(d)}" data-k="${esc(x.k)}" aria-label="Opzioni per ${esc(x.n)}">⋯</button></span>` : '<span></span>'}
  </li>`).join('') + '</ul>';
}
const areaOpts = sel => Object.entries(AREE).map(([k, v]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${v}</option>`).join('');
// Con "reminder" spuntato i campi che non servono (.norem) si nascondono da soli (vedi index.html).
const remBox = on => `<label class="cb"><input type="checkbox" name="rem"${on ? ' checked' : ''}> È un reminder (es. compleanno): non occupa la giornata</label>`;
// "Si ripete": ogni quanto, in quali giorni (solo per le settimane) e fino a quando. Lo completa ripFill.
const repBox = () => `<label class="ript"><input type="checkbox" name="rip">${svg('repeat')}<span>Si ripete</span></label>
  <div class="rip"><div class="row"><label class="tl">Ogni<input type="number" name="ripn" min="1" max="30" value="1" inputmode="numeric" aria-label="Ogni quanti"></label><select name="ripu" aria-label="Giorni, settimane, mesi o anni">${Object.entries(RIP_U).map(([k, [a]]) => `<option value="${k}"${k === 's' ? ' selected' : ''}>${a}</option>`).join('')}</select></div>
  <div class="ripd" role="group" aria-label="Giorni della settimana">${[1, 2, 3, 4, 5, 6, 0].map(g => `<label><input type="checkbox" name="ripd" value="${g}" aria-label="${GG[g]}"><span>${GG[g][0]}</span></label>`).join('')}</div>
  <div class="row"><label class="tl">Ripeti fino al<input type="date" name="ripe" aria-label="Ripeti fino al"></label></div>
  <label class="cb norem"><input type="checkbox" name="ripoff"> Salta festività e vacanze</label>
  <p class="ripo" aria-live="polite"></p></div>`;
function ripGet(f) {
  const v = n => f.elements[n].value, date = v('date') || iso(new Date()), n = Math.round(+v('ripn')), u = v('ripu'), end = v('ripe');
  const days = [...f.querySelectorAll('[name=ripd]:checked')].map(x => +x.value);
  return { date, n, u, end, list: n >= 1 && n <= 30 && end >= date ? ripDates(date, end, n, u, days) : [] };
}
const ripErr = r => !(r.n >= 1 && r.n <= 30) ? 'Scrivi un numero da 1 a 30' : !r.end ? 'Scegli fino a quando si ripete' : r.end < r.date ? '“Ripeti fino al” deve venire dopo il primo giorno' : r.list.length > RIP_MAX ? `Sono più di ${RIP_MAX} volte: scegli una data più vicina` : !r.list.length ? 'In questo periodo non cade nessun giorno scelto' : '';
function ripFill(f) {
  const E = f.elements, on = E.rip.checked, d = parse(E.date.value || iso(new Date())), u = E.ripu.value;
  if (!f.dataset.wman) for (const x of f.querySelectorAll('[name=ripd]')) x.checked = (f.ripq || [d.getDay()]).includes(+x.value);
  // Durata proposta: un mese per i giorni, tre per le settimane, un anno per i mesi, cinque per gli anni.
  if (!E.ripe.dataset.man) E.ripe.value = f.ripFine || iso(new Date(d.getFullYear(), d.getMonth() + { g: 1, s: 3, m: 12, a: 60 }[u], d.getDate()));
  f.querySelector('.ripd').hidden = u !== 's';
  for (const o of E.ripu.options) o.textContent = RIP_U[o.value][+E.ripn.value === 1 ? 0 : 1];
  const r = ripGet(f), err = ripErr(r), n = r.list.length, dm = s => `${GS[parse(s).getDay()].toLowerCase()} ${parse(s).getDate()} ${MM[parse(s).getMonth()].slice(0, 3)}${s.slice(0, 4) !== r.date.slice(0, 4) ? ' ' + s.slice(0, 4) : ''}`;
  const via = E.ripoff.checked && !E.rem.checked ? r.list.filter(libero).length : 0;
  f.querySelector('.ripo').innerHTML = err ? esc(err) + '.' : (n === 1 ? `<b>1 volta</b>, ${dm(r.list[0])}` : `<b>${n} volte</b>, da ${dm(r.list[0])} a ${dm(r.list[n - 1])}`) + (via ? `. ${via === 1 ? '1 cade' : via + ' cadono'} in feste o vacanze: non si vedrà${via === 1 ? '' : 'nno'}` : '');
  f.querySelector('button.primary').textContent = on && !err && n > 1 ? `Aggiungi ${n} volte` : 'Aggiungi';
}
function addForm(ds, tm = '') {
  return `<form class="card" data-form="task"><h2>Aggiungi attività</h2>
  <input name="title" placeholder="Scrivi: dentista martedì alle 16" required autocomplete="off" aria-label="Attività (puoi scrivere anche giorno e ora)">
  <p class="qk" aria-live="polite"><span>Giorno e ora si compilano da soli mentre scrivi.</span></p>
  <div class="row"><input type="date" name="date" value="${ds}" aria-label="Giorno"><select class="norem" name="area" aria-label="Area">${areaOpts('pers')}</select></div>
  ${remBox(false)}
  <div class="row norem"><label class="tl">Fino al<input type="date" name="enddate" aria-label="Fino al (facoltativo, per impegni di più giorni)"></label></div>
  <div class="row norem"><label class="tl">Dalle<input type="time" name="time" value="${tm}" aria-label="Ora di inizio (facoltativa)"></label><label class="tl">alle<input type="time" name="end" aria-label="Ora di fine (facoltativa)"></label></div>
  <label class="cb norem"><input type="checkbox" name="allday"> Tutto il giorno</label>
  <label class="cb norem"><input type="checkbox" name="dl"> È una scadenza (esame, consegna)</label>
  ${repBox()}
  <button class="primary">Aggiungi</button></form>`;
}

// ---------- Viste ----------
// ---------- Interfaccia a widget: elementi comuni ----------
const ICON = {
  lock: '<rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  habit: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  hourglass: '<path d="M6 3h12M6 21h12M7 3v2.5a5 5 0 0 0 10 0V3M7 21v-2.5a5 5 0 0 1 10 0V21"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3 7 7M17 17l1.7 1.7M5.3 18.7 7 17M17 7l1.7-1.7"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.2"/>',
  fin: '<path d="M18 6.5A7 7 0 1 0 18 17.5M4 10.5h9M4 13.5h8"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  dumbbell: '<path d="M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11"/>',
  inbox: '<path d="M4 13.5 6.5 5h11l2.5 8.5V19H4z"/><path d="M4 13.5h4.5l1.5 2.5h4l1.5-2.5H20"/>',
  repeat: '<path d="M4 11a8 8 0 0 1 14-5l2 2M20 4v4h-4M20 13a8 8 0 0 1-14 5l-2-2M4 20v-4h4"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r=".8"/>',
  bars: '<path d="M6 20v-6M12 20V6M18 20v-9"/>',
  pin: '<path d="M12 21s-6.5-5.7-6.5-11a6.5 6.5 0 0 1 13 0c0 5.3-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  star: '<path d="m12 3.8 2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/>',
  drop: '<path d="M12 3.5s6.2 6.6 6.2 10.8a6.2 6.2 0 0 1-12.4 0C5.8 10.1 12 3.5 12 3.5z"/>',
  minus: '<path d="M5 12h14"/>',
  left: '<path d="m14.5 6-6 6 6 6"/>',
  right: '<path d="m9.5 6 6 6-6 6"/>',
};
const svg = (n, cls = 'i') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
// Nome breve di un'abitudine per i cerchi: dalla chiave ("medit" → "Medit.", "sveglia" → "Sveglia").
// Nome sotto il cerchio: quello scelto; per le abitudini di config.js non rinominate viene dalla chiave; altrimenti la prima parola che dice qualcosa.
const SHORT_MAX = 9;
function autoShort(name) {
  const l = name.trim().split(/\s+/), w = name.trim().length <= SHORT_MAX ? name.trim() : l.find(x => x.length > 2 && !/^(niente|non|fare|una|uno|dei|del|della|delle|alla|alle|con|per|più|meno|almeno|\d+)$/i.test(x)) || l[0];
  return cap(w.length > SHORT_MAX ? w.slice(0, SHORT_MAX - 1) + '.' : w);
}
function shortHab(k, l) {
  const h = habOf(k); if (h?.short) return h.short;
  return (C.habits || []).some(x => x.k === k && x.label === l) ? cap(k) + (new RegExp('\\b' + k + '\\b', 'i').test(l) ? '' : '.') : autoShort(l);
}
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())), wd = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - wd);
  return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
}
function weekRange(m) {
  const e = addD(m, 6);
  return m.getMonth() === e.getMonth() ? `${m.getDate()}–${e.getDate()} ${MM[e.getMonth()].slice(0, 3)}`
    : `${m.getDate()} ${MM[m.getMonth()].slice(0, 3)} – ${e.getDate()} ${MM[e.getMonth()].slice(0, 3)}`;
}
function since(ds, today) {
  const d = parse(ds), n = Math.round((parse(today) - d) / 864e5);
  return n === 1 ? 'da ieri' : n < 7 ? 'da ' + GG[d.getDay()].toLowerCase() : 'dal ' + d.getDate() + ' ' + MM[d.getMonth()].slice(0, 3);
}
// Un widget: icona squadrata, titolo, dato sintetico a destra; toccandolo si apre il pannello "p".
const widget = (cls, p, icon, title, right, body) =>
  `<div class="w glass ${cls}" data-act="open" data-p="${p}" role="button" tabindex="0" aria-label="${esc(title)}: apri"><div class="wh"><span class="ic">${svg(icon)}</span><span class="wt">${esc(title)}</span>${right || ''}</div><div class="wb">${body}</div></div>`;
const badge = n => n ? `<span class="badge" aria-label="${n} da recuperare">${n}</span>` : '';
let popKey = '';   // abitudine appena spuntata (per la piccola animazione)

// Tema: automatico (segue l'iPhone), chiaro o scuro. Ricordato solo su questo telefono.
const THEME_KEY = 'agenda-tema';
// Chi aveva "Automatico" o non ha mai scelto vede il Blu.
const THEMES = [['dark', 'Blu', '#010208'], ['red', 'Rosso', '#080102'], ['black', 'Nero', '#000000'], ['light', 'Bianco', '#eef1fa']];
// Da che intensità il numero in una casella del calendario passa al colore che si legge sopra il pieno.
const HI_DA = { dark: .55, red: .8, black: .45, light: .75 };
let themeMem = 'dark';
function getTheme() { let t = themeMem; try { t = localStorage.getItem(THEME_KEY) || t; } catch (e) {} return THEMES.some(x => x[0] === t) ? t : 'dark'; }
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEMES.find(x => x[0] === t)[2]);
}
function setTheme(t) { themeMem = t; try { localStorage.setItem(THEME_KEY, t); } catch (e) {} applyTheme(t); finBuild(); render(true); }
applyTheme(getTheme());

// Intestazione (data piccola + titolo grande, pulsanti + e ⋯) e selettore dei tre livelli.
function shellHead(v) {
  const now = new Date(), wm = addD(monday(now), weekOff * 7), mf = new Date(now.getFullYear(), now.getMonth() + monthOff, 1);
  const head = {
    oggi: [`${MM[now.getMonth()]} · settimana ${isoWeek(now)}`, `${GG[now.getDay()]} ${now.getDate()}`],
    settimana: [`settimana ${isoWeek(wm)}`, weekRange(wm)],
    mese: [String(mf.getFullYear()), cap(MM[mf.getMonth()])],
  }[v];
  const seg = [['oggi', 'Giorno', `${GS[now.getDay()].toLowerCase()} ${now.getDate()}`], ['settimana', 'Settimana', weekRange(wm)], ['mese', 'Mese', MM[mf.getMonth()]]];
  return `<header class="hd"><div class="tx"><p class="kick">${navKick(v, head[0])}</p><h1>${esc(head[1])}</h1></div>${v === 'oggi' ? ringButton() : ''}${v === 'mese' ? `<button class="rbtn glass" data-act="finpage" aria-label="Finanze">${svg('fin')}</button>` : ''}${headButtons()}</header>
  <nav class="seg glass" aria-label="Livelli"><i class="ind" aria-hidden="true" style="--i:${LEVELS.indexOf(v)}"></i>${seg.map(([k, l, s]) => `<a href="#${k}"${k === v ? ' aria-current="page"' : ''}>${l}<small>${esc(s)}</small></a>`).join('')}</nav>`;
}
// Settimana e Mese: frecce per spostarsi e "oggi" per tornare al periodo attuale.
function navKick(v, text) {
  const nav = { settimana: ['wk', weekOff, 'Settimana'], mese: ['mo', monthOff, 'Mese'] }[v];
  if (!nav) return esc(text);
  return `<button class="kn" data-act="${nav[0]}" data-v="-1" aria-label="${nav[2]} precedente">${svg('left')}</button><span>${esc(text)}</span><button class="kn" data-act="${nav[0]}" data-v="1" aria-label="${nav[2]} successiva">${svg('right')}</button>${nav[1] ? `<button class="kn txt" data-act="${nav[0]}0">oggi</button>` : ''}`;
}
const headButtons = () => `<button class="rbtn glass" data-act="menu" aria-label="Impostazioni, backup e promemoria">${svg('more')}${pushState === 'off' ? '<span class="pip"></span>' : ''}</button>
    <button class="rbtn glass" data-act="add" aria-label="Aggiungi attività">${svg('plus')}</button>`;

// ---------- Computer (schermo largo): Giorno, Settimana e Mese affiancati ----------
const DESK = matchMedia('(min-width: 1200px)');
const isDesk = () => DESK.matches;
DESK.addEventListener?.('change', () => { sheet = null; render(true); });
// Due viste: panoramica (i tre livelli affiancati) e settimana a orari. La scelta resta su questo computer.
const DESK_KEY = 'agenda-vista-pc';
let deskTab = 'pan';
try { deskTab = localStorage.getItem(DESK_KEY) || 'pan'; } catch (e) {}
function deskView() {
  const now = new Date(), wm = addD(monday(now), weekOff * 7), mf = new Date(now.getFullYear(), now.getMonth() + monthOff, 1);
  const cols = [
    ['oggi', 'Giorno', `${GS[now.getDay()].toLowerCase()} ${now.getDate()}`],
    ['settimana', 'Settimana', `settimana ${isoWeek(wm)} · ${weekRange(wm)}`],
    ['mese', 'Mese', `${cap(MM[mf.getMonth()])} ${mf.getFullYear()}`],
  ];
  const ore = deskTab === 'ore';
  return `<div class="shell desk" data-key="desk"><header class="hd">${ringButton()}<div class="tx"><p class="kick">${MM[now.getMonth()]} · settimana ${isoWeek(now)}</p>
    <h1>${GG[now.getDay()]} ${now.getDate()} ${MM[now.getMonth()]}</h1></div>
    ${deskTab === 'fin' && PN.open && fin.st === 'ok' ? '<button class="ghost finadd" data-act="fintel">Telefono</button>' : ''}${deskTab === 'fin' && PN.open && fin.st === 'ok' && window.showDirectoryPicker ? '<button class="primary finadd" data-act="finup">Carica estratti</button>' : ''}<div class="dtab" role="group" aria-label="Vista">${[['pan', 'Panoramica'], ['ore', 'Settimana a orari'], ['fin', 'Finanze']].map(([k, l]) => `<button data-act="dtab" data-v="${k}" aria-pressed="${deskTab === k}">${l}</button>`).join('')}</div>${headButtons()}</header>
    ${deskTab === 'fin' ? finView() : ore ? hoursView() : `<div class="cols" data-key="cols">${cols.map(([v, title, sub]) => `<div class="col"><div class="colh"><b>${title}</b><span class="kick">${navKick(v, sub)}</span></div>
      <section class="board ${v}" aria-label="${title}">${VIEWS[v]()}</section></div>`).join('')}</div>`}</div>`;
}

// ---------- Settimana a orari (computer) ----------
// Le attività si trascinano su un altro giorno o orario; gli impegni fissi solo su un altro orario
// dello stesso giorno (vale solo per quel giorno). Clic su uno spazio vuoto = nuova attività.
let hv = { from: 7 * 60, to: 24 * 60 };
function lanes(list) {   // impegni sovrapposti: affiancati
  list.sort((a, b) => a.rs - b.rs || b.re - a.re);
  let group = [], end = -1;
  const close = () => { const n = Math.max(0, ...group.map(x => x.ln)) + 1; for (const x of group) x.ln2 = n; group = []; };
  for (const x of list) {
    if (x.rs >= end) { close(); end = -1; }
    let l = 0; while (group.some(g => g.ln === l && g.re > x.rs)) l++;
    x.ln = l; group.push(x); end = Math.max(end, x.re);
  }
  close();
  return list;
}
// ---------- Finanze (computer: dashboard intera; telefono: riassunto, più sotto) ----------
// Mostra la dashboard del progetto "finanza" leggendola dal disco: il file non viene caricato, copiato o salvato da nessuna parte
// (in IndexedDB resta solo il collegamento al file). Sta in un riquadro isolato (sandbox) che non può usare internet né leggere l'agenda.
const fin = { st: 'vuoto', name: '', text: '', url: '', at: 0, h: null, font: '' };
const finDB = fn => new Promise((ok, no) => {
  const r = indexedDB.open('agenda-finanze', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('f');
  r.onerror = () => no(r.error);
  r.onsuccess = () => { const db = r.result; let q; try { q = fn(db.transaction('f', 'readwrite').objectStore('f')); } catch (e) { db.close(); return no(e); } q.onsuccess = () => { ok(q.result); db.close(); }; q.onerror = () => { no(q.error); db.close(); }; };
});
const finSet = (st, more) => { Object.assign(fin, { st }, more); render(true); };
// Titoli e numeri dell'agenda dentro la dashboard: il riquadro non ha internet, quindi il carattere gli viene passato già pronto.
async function finFont() {
  if (fin.font) return;
  try {
    const css = await fetch('https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@700&display=swap').then(r => r.text());
    const u = css.split('/* latin */')[1].match(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/)[1];
    const b = new Uint8Array(await fetch(u).then(r => r.arrayBuffer()));
    fin.font = `@font-face{font-family:"Barlow Condensed";font-weight:700;src:url(data:font/woff2;base64,${btoa(b.reduce((t, c) => t + String.fromCharCode(c), ''))}) format("woff2")}`;
  } catch (e) { fin.font = ' '; }
}
// Il file com'è, più i colori dell'agenda (FIN_CSS) e il divieto di collegarsi a internet.
function finBuild() {
  if (!fin.text) return;
  const t = getTheme();
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'">`;
  const html = fin.text.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, '').replace(/<head>/i, () => '<head>' + csp)
    .replace(/<\/head>/i, () => `<style>${fin.font}${(t === 'light' ? FIN_LIGHT : FIN_DARK) + (FIN_TEMI[t] || '')}${FIN_CSS}</style></head>`)
    .replace(/<\/body>/i, () => `<script>${FIN_JS}<\/script></body>`);
  if (fin.url) URL.revokeObjectURL(fin.url);
  fin.url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
}
async function finLoad(file) {
  const text = await file.text();
  if (!text.includes('id="dati"') || !text.includes('<title>Le mie finanze</title>')) return finSet('sbagliato', { text: '', name: file.name });
  await finFont();
  Object.assign(fin, { text, name: file.name, at: file.lastModified });
  finBuild(); finSet('ok'); finSync();
}
// Dopo "Aggiorna finanze" il file sul disco è cambiato: si rilegge da solo.
async function finFresh() {
  if (deskTab !== 'fin' || !PN.open || fin.st !== 'ok' || !fin.h || up.st === 'lavoro') return;
  try { const f = await fin.h.getFile(); if (f.lastModified !== fin.at) await finLoad(f); } catch (e) { console.error(e); finSet('manca'); }
}
addEventListener('focus', finFresh);
async function finOpen(ask) {
  if (fin.st === 'ok') { await finFresh(); return finSync(); }
  try {
    fin.h = fin.h || await finDB(s => s.get('file')) || null;
    if (!fin.h) return finSet('vuoto');
    fin.name = fin.h.name;
    let p = await fin.h.queryPermission({ mode: 'read' });
    if (p !== 'granted' && ask) p = await fin.h.requestPermission({ mode: 'read' });
    if (p !== 'granted') return finSet('permesso');
    await finLoad(await fin.h.getFile());
  } catch (e) { console.error(e); finSet(fin.h ? 'manca' : 'vuoto'); }
}
async function finPick() {
  if (window.showOpenFilePicker) {
    try {
      const [h] = await window.showOpenFilePicker({ id: 'finanze', types: [{ description: 'Dashboard finanze', accept: { 'text/html': ['.html'] } }] });
      const f = await h.getFile();
      await finLoad(f);
      if (fin.st === 'ok') { fin.h = h; try { await finDB(s => s.put(h, 'file')); } catch (e) { console.error(e); } if (sheet) closeSheet(); }
    } catch (e) { if (e.name !== 'AbortError') { console.error(e); finSet('manca'); } }
    return;
  }
  const i = Object.assign(document.createElement('input'), { type: 'file', accept: '.html' });   // altri browser: si sceglie ogni volta
  i.onchange = () => i.files[0] && finLoad(i.files[0]);
  i.click();
}
async function finForget() {
  if (fin.url) URL.revokeObjectURL(fin.url);
  Object.assign(fin, { st: 'vuoto', name: '', text: '', url: '', h: null });
  up.dir = null;
  try { await finDB(s => s.delete('file')); await finDB(s => s.delete('dir')); } catch (e) { console.error(e); }
  if (sheet) closeSheet(); else render(true);
}
// Caricare gli estratti: l'agenda copia i file scelti nella cartella finanza\da-caricare (l'unica dove può scrivere), lascia
// richiesta.json e apre il collegamento agenda-finanze:, che su Windows avvia finanza\programma\carica.py. La risposta è esito.json.
const up = { st: 'scelta', files: [], err: '', res: null, dir: null, slow: false, run: 0 };
const UP_DIR = 'da-caricare';
async function finUpOpen() {
  if (up.st !== 'lavoro') Object.assign(up, { st: 'scelta', files: [], err: '', res: null });
  try { up.dir = up.dir || await finDB(s => s.get('dir')) || null; } catch (e) { console.error(e); }
  openSheet({ kind: 'panel', p: 'finup' });
}
function finUpAdd(list) {
  if (up.st !== 'scelta') return;
  up.err = '';
  for (const f of list) {
    if (/\.xls$/i.test(f.name)) up.err = `“${f.name}” è un Excel vecchio: aprilo, salvalo come .xlsx e riprova.`;
    else if (!/\.(csv|xlsx|html?)$/i.test(f.name)) up.err = `“${f.name}” non va bene: serve l'estratto in Excel (.xlsx) o CSV, oppure il report HTML di Tickmill.`;
    else if (f.size > 2e7) up.err = `“${f.name}” è troppo grande per essere un estratto.`;
    else up.files = [...up.files.filter(x => x.name !== f.name), f];
  }
  render(true);
}
function finUpPick() {
  const i = Object.assign(document.createElement('input'), { type: 'file', accept: '.csv,.xlsx,.xls,.htm,.html', multiple: true });
  i.onchange = () => finUpAdd(i.files);
  i.click();
}
async function finUpDir() {
  try {
    const d = await window.showDirectoryPicker({ id: 'finanze', mode: 'readwrite' });
    if (d.name !== UP_DIR) { up.err = `Hai scelto “${d.name}”: serve la cartella “${UP_DIR}”, dentro finanza.`; return render(true); }
    up.dir = d; up.err = '';
    try { await finDB(s => s.put(d, 'dir')); } catch (e) { console.error(e); }
    render(true);
  } catch (e) { if (e.name !== 'AbortError') { console.error(e); up.err = 'Non sono riuscito ad aprire la cartella.'; render(true); } }
}
const finWrite = async (name, data) => { const w = await (await up.dir.getFileHandle(name, { create: true })).createWritable(); await w.write(data); await w.close(); };
const finLaunch = () => { location.href = 'agenda-finanze:aggiorna'; };
async function finUpSend() {
  if (!up.files.length || !up.dir || up.st === 'lavoro') return;
  const run = ++up.run, id = crypto.randomUUID();
  Object.assign(up, { st: 'lavoro', err: '', slow: false }); render(true);
  const fail = t => { if (run === up.run) { Object.assign(up, { st: 'scelta', err: t }); render(true); } };
  try {
    if (await up.dir.requestPermission({ mode: 'readwrite' }) !== 'granted') return fail('Senza il permesso di scrivere nella cartella non posso passare gli estratti.');
    try { await up.dir.removeEntry('esito.json'); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
    for (const f of up.files) await finWrite(f.name, f);
    await finWrite('richiesta.json', JSON.stringify({ id, file: up.files.map(f => f.name) }));
  } catch (e) {
    console.error(e);
    if (e.name === 'NotFoundError') { up.dir = null; return fail(`Non trovo più la cartella “${UP_DIR}”: sceglila di nuovo.`); }
    return fail('Non sono riuscito a preparare i file. Chiudili se sono aperti in Excel e riprova.');
  }
  finLaunch();
  for (let i = 0; i < 280; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (i === 4) { up.slow = true; render(true); }
    let r = null;
    try { r = JSON.parse(await (await (await up.dir.getFileHandle('esito.json')).getFile()).text()); } catch (e) { continue; }   // non ancora pronto
    if (r.id !== id) continue;
    Object.assign(up, { st: 'fatto', res: r });
    if (r.ok) { try { await finLoad(await fin.h.getFile()); } catch (e) { console.error(e); finSet('manca'); } }
    if (sheet?.p !== 'finup') flash(r.ok ? 'Finanze aggiornate' : 'Estratti non aggiunti: apri Carica estratti e riprova', false, 4000);
    return render(true);
  }
  for (const n of ['richiesta.json', ...up.files.map(f => f.name)]) { try { await up.dir.removeEntry(n); } catch (e) {} }
  fail('“Aggiorna finanze” non è partito. Riprova e, quando il browser lo chiede, premi Apri.');
}
function finUpView() {
  const err = up.err ? `<p class="finerr" role="alert">${esc(up.err)}</p>` : '';
  if (up.st === 'lavoro') return `<div class="findrop on" data-key="lavoro"><b>${up.slow ? 'Aspetto la tua conferma' : 'Sto aggiungendo gli estratti…'}</b><span>In alto il browser chiede di aprire “Aggiorna finanze”: premi <strong>Apri</strong>, non Annulla. Se spunti “Consenti sempre” non lo chiede più.</span></div>
    ${up.slow ? '<div class="row"><button class="ghost" data-act="finlaunch">Mostra di nuovo la richiesta</button></div>' : ''}`;
  if (up.st === 'fatto') {
    const r = up.res, n = r.aggiunti, gg = d => d ? `${parse(d).getDate()} ${MM[parse(d).getMonth()].slice(0, 3)}` : '';
    return r.ok ? `<section class="card finres"><h2>${n === 1 ? '1 movimento aggiunto' : n ? `${n} movimenti aggiunti` : 'Niente di nuovo'}</h2>
      ${r.estratti.map(e => `<p class="sub">${esc(e.conto)}${e.dal ? `: dal ${gg(e.dal)} al ${gg(e.al)}` : ''}</p>`).join('')}
      ${r.gia.map(g => `<p class="sub">${esc(g)}: lo avevi già caricato</p>`).join('')}</section>
      <div class="row"><button class="ghost" data-act="finmore">Carica altro</button><button class="primary" data-act="close">Fatto</button></div>`
      : `<section class="card finres"><h2>Non ho aggiunto niente</h2>${r.problemi.map(t => `<p class="sub">${esc(t)}</p>`).join('')}<p class="hint">Le tue finanze sono rimaste com'erano.</p></section>
      <div class="row"><button class="primary" data-act="finmore">Riprova con altri file</button></div>`;
  }
  if (!up.dir) return `<section class="card"><h2>Solo la prima volta</h2><p class="sub">Scegli la cartella <b>da-caricare</b>, dentro <b>finanza</b>. L'agenda può scrivere solo lì: gli estratti già salvati non li tocca.</p>${err}
    <div class="row"><button class="primary" data-act="findir">Scegli la cartella</button></div></section>`;
  return `<button class="findrop" data-act="finfiles" data-key="scelta"><b>Trascina qui gli estratti</b><span>oppure tocca per sceglierli</span></button>${err}
    ${up.files.length ? `<ul class="finlist">${up.files.map((f, i) => `<li><span>${esc(f.name)}</span><button class="ghost" data-act="finrm" data-i="${i}" aria-label="Togli ${esc(f.name)}">Togli</button></li>`).join('')}</ul>
    <div class="row"><button class="primary" data-act="finsend">Aggiungi alle finanze</button></div>` : ''}
    <p class="hint">I file restano su questo computer. Se uno non va bene, non viene aggiunto niente.</p>`;
}
// Trascinare i file: sul pannello si aggiungono; sulla dashboard aprono il pannello. Fuori non devono sostituire la pagina.
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
for (const k of ['dragover', 'drop']) document.addEventListener(k, e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  const on = sheet?.p === 'finup' && up.st === 'scelta' && !!up.dir;
  e.dataTransfer.dropEffect = on ? 'copy' : 'none';
  app.querySelector('.findrop')?.classList.toggle('on', on && k === 'dragover');
  if (on && k === 'drop') finUpAdd(e.dataTransfer.files);
});
addEventListener('message', e => { const f = app.querySelector('.finf'); if (f && e.source === f.contentWindow && e.data === 'agenda-trascina' && !sheet && window.showDirectoryPicker) finUpOpen(); });
// ---------- Finanze sul telefono (sola lettura) ----------
// Il computer prepara un riassunto (totali, categorie, saldi: mai i singoli movimenti), lo cifra con la password scelta dall'utente
// e lo salva in fin_summary. La password non viene salvata né inviata: resta solo la chiave ricavata, non leggibile, in IndexedDB.
const FIN_ITER = 600000, FIN_MINPW = 12;
const b64 = u => btoa(Array.from(new Uint8Array(u), c => String.fromCharCode(c)).join('')), unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const utf = s => new TextEncoder().encode(s);
async function finDerive(pw, salt, iter) {
  const k = await crypto.subtle.importKey('raw', utf(pw.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: iter }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
// L'id dell'utente è legato al testo cifrato: una riga non si può scambiare con quella di un altro.
const finDecrypt = async (key, r) => JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(r.iv), additionalData: utf(user.id) }, key, unb64(r.data))));
const finRow = async () => { const r = await sb.from('fin_summary').select('*').limit(1); if (r.error) throw r.error; return r.data[0] || null; };
function finSummary(text) {
  const d = JSON.parse(new DOMParser().parseFromString(text, 'text/html').getElementById('dati').textContent);
  return { fine: d.fine, conti: d.conti.map(c => c.nome), mesi: d.mesi.map(m => {
    const v = m.viste.tutti;
    return { k: m.k, inCorso: !!m.inCorso, fino: m.fino, e: v.entrate, u: v.nette, r: v.risparmio, lorde: v.lorde, rimb: v.rimborsi, fisse: v.fisse, var: v.variabili, evi: v.evitabili, cat: v.categorie, saldi: d.conti.map(c => m.saldi[c.id] || 0) };
  }) };
}
// Lato computer: ps.st = spento | attivo | errore
const ps = { st: '', at: '', err: '', busy: false };
async function finSync() {
  if (!PN.open || fin.st !== 'ok' || !fin.text || ps.busy) return;
  ps.busy = true;
  try {
    const row = await finRow(), k = await finDB(s => s.get('key'));
    if (!row || !k || k.user !== user.id || k.salt !== row.salt) { ps.st = row ? 'altrove' : 'spento'; ps.at = row?.updated_at || ''; return; }
    const txt = JSON.stringify(finSummary(fin.text)), old = await finDecrypt(k.key, row).then(JSON.stringify, () => '');
    ps.at = txt === old ? row.updated_at : await finSend(k, txt);
    ps.st = 'attivo';
  } catch (e) { console.error(e); ps.st = 'errore'; }
  finally { ps.busy = false; render(); }
}
async function finSend(k, txt) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), at = new Date().toISOString();
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf(user.id) }, k.key, utf(txt));
  const r = await sb.from('fin_summary').upsert({ user_id: user.id, data: b64(data), iv: b64(iv), salt: k.salt, iter: k.iter, updated_at: at }, { onConflict: 'user_id' });
  if (r.error) throw r.error;
  return at;
}
async function finSetPw(pw, pw2) {
  if (ps.busy) return;
  ps.err = pw.length < FIN_MINPW ? `Servono almeno ${FIN_MINPW} caratteri.` : pw !== pw2 ? 'Le due password non sono uguali.' : '';
  if (ps.err) return render(true);
  ps.busy = true; render(true);
  try {
    const salt = b64(crypto.getRandomValues(new Uint8Array(16))), k = { key: await finDerive(pw, salt, FIN_ITER), salt, iter: FIN_ITER, user: user.id };
    ps.at = await finSend(k, JSON.stringify(finSummary(fin.text)));
    await finDB(s => s.put(k, 'key'));
    ps.st = 'attivo'; flash('Finanze pronte sul telefono');
  } catch (e) { console.error(e); ps.err = 'Non sono riuscito a salvare il riassunto. Controlla la connessione e riprova.'; }
  ps.busy = false; render(true);
}
async function finPhoneOff() {
  if (ps.busy) return;
  ps.busy = true; ps.err = '';
  try { const r = await sb.from('fin_summary').delete().eq('user_id', user.id); if (r.error) throw r.error; await finDB(s => s.delete('key')); ps.st = 'spento'; flash('Riassunto cancellato da internet'); }
  catch (e) { console.error(e); ps.err = 'Non sono riuscito a cancellarlo: riprova.'; }
  ps.busy = false; render(true);
}
function finTelView() {
  const err = ps.err ? `<p class="finerr" role="alert">${esc(ps.err)}</p>` : '', on = ps.st === 'attivo' || ps.st === 'altrove', d = ps.at ? new Date(ps.at) : null;
  if (ps.st === 'errore') return '<section class="card"><h2>Non riesco a collegarmi</h2><p class="sub">Controlla la connessione. Se è la prima volta, forse manca la tabella su Supabase.</p><div class="row"><button class="primary" data-act="finresync">Riprova</button></div></section>';
  const form = `<form class="card" data-form="finpw" data-key="finpw"><h2>${on ? 'Cambia password' : 'Scegli una password'}</h2><p class="sub">Almeno ${FIN_MINPW} caratteri: vanno bene quattro parole a caso. Deve essere diversa dal PIN e da quella dell'agenda.</p>
    <input type="password" name="pw" autocomplete="new-password" required aria-label="Password" placeholder="Password"><input type="password" name="pw2" autocomplete="new-password" required aria-label="Ripeti la password" placeholder="Ripeti la password">${err}
    <div class="row"><button class="primary"${ps.busy ? ' disabled' : ''}>${ps.busy ? 'Un momento…' : on ? 'Cambia' : 'Attiva sul telefono'}</button></div><p class="hint">Non posso recuperarla: se la dimentichi, ne scegli un'altra da qui.</p></form>`;
  return (on ? `<section class="card"><h2>${ps.st === 'attivo' ? 'Attive sul telefono' : 'Serve di nuovo una password'}</h2><p class="sub">${ps.st === 'attivo' ? `Ultimo invio: ${d.getDate()} ${MM[d.getMonth()]} alle ${toHM(d.getHours() * 60 + d.getMinutes())}. Si aggiorna da solo quando apri Finanze qui.` : 'Il telefono mostra ancora gli ultimi dati inviati. Per aggiornarli da questo computer scegli di nuovo una password.'}</p>
    <div class="row"><button class="ghost" data-act="finteloff"${ps.busy ? ' disabled' : ''}>Togli dal telefono</button></div></section>`
    : '<section class="card"><h2>Cosa va online</h2><p class="sub">Solo un riassunto cifrato: totali dei mesi, categorie e saldi. I singoli movimenti restano su questo computer.</p></section>') + form;
}
// Lato telefono. FL.st: carica | vuoto | errore | password | faceid | blocco | aperto. La chiave si salva solo se si attiva Face ID.
const FL = { st: '', d: null, m: 0, serie: 'u', err: '', busy: false, row: null, key: null, run: 0 };
const FACE_KEY = 'agenda-finanze-faceid';
const faceId = () => { try { const o = JSON.parse(localStorage.getItem(FACE_KEY)); return o && o.user === user?.id ? o.id : ''; } catch (e) { return ''; } };
const soldi = (c, seg) => { const r = Math.round(Math.abs(c) / 100); return (r && c < 0 ? '−' : r && seg ? '+' : '') + String(r).replace(/\B(?=(\d{3})+$)/g, '.') + ' €'; };
const finMese = k => cap(MM[+k.slice(5) - 1]);
const finHere = run => run === FL.run && sheet?.p === 'finp';
function finLock() { FL.run++; Object.assign(FL, { st: faceId() ? 'blocco' : 'password', d: null, key: null, err: '', busy: false }); }
function finPhoneOpen() {
  finLock(); Object.assign(FL, { row: null, serie: 'u' });
  if (!faceId()) FL.st = 'carica';
  openSheet({ kind: 'panel', p: 'finp' });
  if (faceId()) finFace(); else finFetch(FL.run);
}
// La riga cifrata resta anche sul telefono, così senza rete si vede l'ultima versione.
async function finFetch(run) {
  try {
    FL.row = await finRow();
    try { await finDB(s => FL.row ? s.put({ user: user.id, r: FL.row }, 'row') : s.delete('row')); } catch (e) { console.error(e); }
  } catch (e) {
    console.error(e);
    const c = await finDB(s => s.get('row')).catch(() => null);
    FL.row = c && c.user === user.id ? c.r : null;
    if (!FL.row) { if (finHere(run)) { FL.st = 'errore'; render(true); } return null; }
  }
  if (finHere(run) && (!FL.row || FL.st === 'carica')) { FL.st = FL.row ? 'password' : 'vuoto'; render(true); }
  return FL.row;
}
function finShow(d) { Object.assign(FL, { st: 'aperto', d, m: d.mesi.length - 1, err: '', busy: false, key: null }); render(true); }
// Safari vuole che la richiesta di Face ID parta subito dal tocco: prima get, poi il resto.
async function finFace() {
  if (FL.busy) return;
  const run = ++FL.run; FL.busy = true; FL.err = ''; FL.st = 'blocco';
  const ask = navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ type: 'public-key', id: unb64(faceId()), transports: ['internal'] }], userVerification: 'required', timeout: 60000 } });
  render(true);
  const load = finFetch(run);
  try {
    const c = await ask;
    if (!finHere(run)) return;
    if (!(new Uint8Array(c.response.authenticatorData)[32] & 4)) throw new Error('volto non verificato');
    const row = await load, k = await finDB(s => s.get('key'));
    if (!finHere(run) || !row) { FL.busy = false; return render(true); }
    if (!k || k.user !== user.id) { Object.assign(FL, { st: 'password', busy: false }); return render(true); }
    let d; try { d = await finDecrypt(k.key, row); } catch (e) { Object.assign(FL, { st: 'password', busy: false, err: 'La password è stata cambiata dal computer: scrivi quella nuova.' }); return render(true); }
    if (finHere(run)) finShow(d);
  } catch (e) {
    if (!finHere(run)) return;
    console.error(e.name); Object.assign(FL, { busy: false, err: 'Non ti ho riconosciuto. Riprova o usa la password.' }); render(true);
  }
}
async function finPwEnter(pw) {
  if (FL.busy) return;
  const run = FL.run; Object.assign(FL, { busy: true, err: '' }); render(true);
  try {
    const row = FL.row || await finFetch(run); if (!finHere(run) || !row) { FL.busy = false; return; }
    const key = await finDerive(pw, row.salt, row.iter); let d;
    try { d = await finDecrypt(key, row); } catch (e) { if (finHere(run)) { Object.assign(FL, { busy: false, err: 'Password sbagliata.' }); render(true); } return; }
    if (!finHere(run)) return;
    const can = await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false);
    if (!finHere(run)) return;
    if (faceId()) { await finDB(s => s.put({ key, salt: row.salt, iter: row.iter, user: user.id }, 'key')).catch(console.error); return finHere(run) && finShow(d); }
    if (!can) return finShow(d);
    Object.assign(FL, { st: 'faceid', key: { key, salt: row.salt, iter: row.iter, user: user.id }, d, busy: false }); render(true);
  } catch (e) { console.error(e); if (finHere(run)) { Object.assign(FL, { busy: false, err: 'Qualcosa non ha funzionato: riprova.' }); render(true); } }
}
async function finFaceOn() {
  if (FL.busy) return;
  const run = FL.run, { key, d } = FL; FL.busy = true; FL.err = '';
  const ask = navigator.credentials.create({ publicKey: { rp: { name: 'La mia agenda' }, user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'Finanze', displayName: 'Finanze' }, challenge: crypto.getRandomValues(new Uint8Array(32)),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'discouraged', userVerification: 'required' }, attestation: 'none', timeout: 60000 } });
  render(true);
  try {
    const c = await ask;
    if (!finHere(run)) return;
    await finDB(s => s.put(key, 'key'));
    localStorage.setItem(FACE_KEY, JSON.stringify({ user: user.id, id: b64(c.rawId) }));
    if (finHere(run)) finShow(d);
  } catch (e) { console.error(e.name); if (finHere(run)) { Object.assign(FL, { busy: false, err: 'Face ID non attivato. Puoi riprovare o entrare senza.' }); render(true); } }
}
document.addEventListener('visibilitychange', () => { if (document.hidden && FL.st === 'aperto') { finLock(); render(true); } });
// Uscendo dall'agenda si dimentica tutto ciò che apre le finanze su questo dispositivo.
async function finLogout() {
  finLock(); FL.row = null; pinLock(); ps.st = '';
  try { localStorage.removeItem(FACE_KEY); } catch (e) {}
  try { await finDB(s => s.delete('key')); await finDB(s => s.delete('row')); } catch (e) { console.error(e); }
}
function finPhone() {
  if (FL.st !== 'aperto') {
    const err = `<p class="perr" role="alert">${esc(FL.err)}</p>`, dis = FL.busy ? ' disabled' : '';
    const [t, s, more] = {
      carica: ['Un momento…', 'Cerco il riassunto delle tue finanze.', ''],
      vuoto: ['Attivale dal computer', 'Apri Finanze sul computer e premi <b>Telefono</b>: scegli una password e le ritrovi qui.', ''],
      errore: ['Non riesco a collegarmi', 'Controlla la connessione e riprova.', '<button class="primary" data-act="finpage">Riprova</button>'],
      password: ['Scrivi la password', 'Quella scelta sul computer per vedere le finanze qui.', `<form data-form="finopenpw" data-key="fop"><input type="password" name="pw" autocomplete="off" autocapitalize="off" required aria-label="Password delle finanze">${err}<button class="primary"${dis}>${FL.busy ? 'Un momento…' : 'Apri'}</button></form>${faceId() ? `<button class="ghost" data-act="finface"${dis}>Usa Face ID</button>` : ''}`],
      faceid: ['Entrare con Face ID?', 'La prossima volta basta il volto, senza scrivere la password.', `${err}<button class="primary" data-act="finfaceon"${dis}>Attiva Face ID</button><button class="ghost" data-act="finfaceno"${dis}>Non ora</button>`],
      blocco: ['Finanze bloccate', 'Si richiudono da sole quando esci.', `${err}<button class="primary" data-act="finface"${dis}>${FL.busy ? 'Un momento…' : 'Sblocca con Face ID'}</button><button class="ghost" data-act="finusepw">Usa la password</button>`],
    }[FL.st];
    return `<div class="one flk" data-key="flk-${FL.st}"><section class="pcard lit"><span class="ic">${svg('lock')}</span><h2>${t}</h2><p>${s}</p>${more}</section></div>`;
  }
  const M = FL.d.mesi, i = FL.m, m = M[i], tot = x => x.saldi.reduce((a, b) => a + b, 0), prev = i ? tot(M[i - 1]) : null, t = tot(m), [eu, ce] = [soldi(Math.trunc(t / 100) * 100).replace(' €', ''), String(Math.abs(t) % 100).padStart(2, '0')];
  const hero = `<section class="pcard lit fhero"><div class="fnav"><button class="wbt" data-act="finm" data-v="${i - 1}" aria-label="Mese precedente"${i ? '' : ' disabled'}>${svg('left')}</button><p><b>${finMese(m.k)} ${m.k.slice(0, 4)}</b><span>${m.inCorso ? `fino al ${m.fino}` : 'mese intero'}</span></p><button class="wbt" data-act="finm" data-v="${i + 1}" aria-label="Mese successivo"${i < M.length - 1 ? '' : ' disabled'}>${svg('right')}</button></div>
    <p class="fpat"><span>Patrimonio</span><b>${eu}<small>,${ce} €</small></b><em>${prev === null ? 'primo mese dei tuoi dati' : `${soldi(t - prev, true)} ${m.inCorso ? 'da inizio mese' : 'nel mese'}`}</em></p></section>`;
  const kpis = [[soldi(m.e), 'entrate'], [soldi(m.u), 'uscite'], [soldi(m.r, true), 'risparmio']];
  const S3 = { u: ['Uscite', x => x.u], e: ['Entrate', x => x.e], p: ['Patrimonio', tot] }, val = S3[FL.serie][1];
  const da = Math.max(0, Math.min(i - 11, M.length - 12)), vis = M.slice(da, da + 12), mx = Math.max(1, ...vis.map(val)) * 1.04, med = M.filter(x => !x.inCorso), avg = med.length ? med.reduce((a, x) => a + val(x), 0) / med.length : 0;
  const mesi = `<div class="tseg" role="group" aria-label="Cosa guardare">${Object.entries(S3).map(([k, [l]]) => `<button data-act="finser" data-v="${k}" aria-pressed="${k === FL.serie}">${l}</button>`).join('')}</div>
    <div class="wread"><p aria-live="polite"><b>${finMese(m.k)}: ${soldi(val(m))}</b><span>${FL.serie === 'p' ? `a fine periodo` : `media dei mesi interi: ${soldi(avg)}`}</span></p></div>
    <div class="wc" data-key="fc">${vis.map((x, j) => `<button data-act="finm" data-v="${da + j}" data-t="${finMese(x.k)}: ${soldi(val(x))}" aria-pressed="${da + j === i}" aria-label="${finMese(x.k)}: ${soldi(val(x))}"><i style="height:${Math.max(1.5, val(x) / mx * 100).toFixed(1)}%"></i></button>`).join('')}</div>
    <div class="wx" aria-hidden="true">${vis.map(x => `<span>${MM[+x.k.slice(5) - 1].slice(0, 3)}</span>`).join('')}</div>`;
  const c = m.cat.length > 8 ? [...m.cat.slice(0, 7), ['Tutte le altre', m.cat.slice(7).reduce((a, x) => a + x[1], 0)]] : m.cat;
  const cats = c.length ? `${hbars(c.map(([n, v]) => [esc(n), v]), Math.max(...c.map(x => x[1])), soldi)}<p class="hint">Pagato ${soldi(m.lorde)}${m.rimb ? `, di cui ${soldi(m.rimb)} rimborsati` : ''}.</p>` : '<p class="sub">Nessuna spesa in questo mese.</p>';
  const conti = `<div class="fsub">Saldi a fine periodo</div>${hbars(FL.d.conti.map((n, j) => [esc(n), m.saldi[j]]), Math.max(1, ...m.saldi), soldi)}
    <div class="fsub">Come hai speso</div>${hbars([['Spese fisse', m.fisse], ['Variabili', m.var], ['Evitabili', m.evi]], Math.max(1, m.fisse, m.var), soldi)}<p class="hint">Le evitabili sono già comprese nelle variabili.</p>`;
  return onePage('ofi', hero, kpis, [['Mesi', 'Mese per mese', mesi], ['Categorie', 'Per categoria', cats], ['Conti', 'Conti e tipi di spesa', conti]]);
}
// ---------- PIN delle finanze sul computer ----------
// Tiene lontani i curiosi: non cifra il file sul disco. Si salva solo l'impronta del PIN (PBKDF2), su questo computer.
const PN = { open: false, d: '', first: '', err: '', busy: false, ask: false };
const PIN_KEY = 'agenda-pin-finanze', PIN_LOCK = 300000;
const pinGet = () => { try { return JSON.parse(localStorage.getItem(PIN_KEY)); } catch (e) { return null; } };
const pinPut = o => localStorage.setItem(PIN_KEY, JSON.stringify(o));
const pinHash = async (p, salt) => b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: 300000 }, await crypto.subtle.importKey('raw', utf(p), 'PBKDF2', false, ['deriveBits']), 256));
function pinLock() { Object.assign(PN, { open: false, d: '', first: '', err: '', ask: false }); if (['finup', 'fintel'].includes(sheet?.p)) sheet = null; }
const pinWait = () => Math.max(0, (pinGet()?.until || 0) - Date.now());
async function pinKey(n) {
  if (PN.busy || PN.open || PN.ask || pinWait()) return;
  PN.err = ''; PN.d = n === 'x' ? PN.d.slice(0, -1) : PN.d + n; render(true);
  if (PN.d.length < 4) return;
  PN.busy = true;
  const d = PN.d, o = pinGet();
  try {
    await new Promise(r => setTimeout(r, 120));   // il quarto pallino si fa vedere
    if (!o && !PN.first) { PN.first = d; return; }
    if (!o && d !== PN.first) { PN.first = ''; PN.err = 'I due PIN non coincidono: ricomincia.'; return; }
    if (!o) { const salt = b64(crypto.getRandomValues(new Uint8Array(16))); pinPut({ salt, h: await pinHash(d, salt), n: 0, until: 0 }); }
    else if (await pinHash(d, o.salt) !== o.h) {
      o.n = (o.n || 0) + 1; PN.err = 'PIN sbagliato.';
      if (o.n % 5 === 0) { o.until = Date.now() + 30000; PN.err = 'Troppi tentativi: riprova tra 30 secondi.'; setTimeout(() => { PN.err = ''; render(true); }, 30100); }
      pinPut(o); return;
    } else pinPut({ ...o, n: 0, until: 0 });
    if (deskTab !== 'fin') return;
    Object.assign(PN, { open: true, first: '' }); finOpen(true);
  } catch (e) { console.error(e); PN.err = 'Qualcosa non ha funzionato: riprova.'; }
  finally { PN.d = ''; PN.busy = false; render(true); }
}
async function pinReset() { localStorage.removeItem(PIN_KEY); pinLock(); try { await finDB(s => s.delete('key')); } catch (e) { console.error(e); } await finForget(); }
document.addEventListener('keydown', e => {
  if (!user || !isDesk() || deskTab !== 'fin' || PN.open || sheet || e.ctrlKey || e.metaKey || e.altKey) return;
  if (/^\d$/.test(e.key)) pinKey(e.key); else if (e.key === 'Backspace') { e.preventDefault(); pinKey('x'); }
});
let pinHid = 0;
document.addEventListener('visibilitychange', () => { if (document.hidden) pinHid = Date.now(); else if (PN.open && up.st !== 'lavoro' && Date.now() - pinHid > PIN_LOCK) { pinLock(); render(true); } });
function pinView() {
  if (PN.ask) return `<section class="finv glass" data-key="pinask"><span class="ic">${svg('lock')}</span><h2>PIN dimenticato?</h2><p>Scegli un PIN nuovo e poi di nuovo il file <b>dashboard.html</b>. Le finanze non si perdono. Se le usi sul telefono, dovrai riscegliere anche quella password.</p><button class="primary" data-act="pinreset">Ricomincia</button><div class="row"><button class="ghost" data-act="pinask">Torna indietro</button></div></section>`;
  const has = !!pinGet(), w = pinWait(), err = PN.err || (w ? 'Troppi tentativi: aspetta qualche secondo.' : '');
  const [t, s] = has ? ['Finanze bloccate', 'Scrivi il tuo PIN.'] : PN.first ? ['Ripeti il PIN', 'Scrivilo un’altra volta per conferma.'] : ['Scegli un PIN', 'Quattro cifre, per aprire le finanze su questo computer.'];
  return `<section class="finv glass pin" data-key="pin"><span class="ic">${svg('lock')}</span><h2>${t}</h2><p>${s}</p><div class="pdots${PN.err ? ' no' : ''}" role="img" aria-label="${PN.d.length} cifre su 4">${[0, 1, 2, 3].map(i => `<i class="${i < PN.d.length ? 'on' : ''}"></i>`).join('')}</div>
    <p class="perr" role="alert">${err}</p><div class="pkeys">${[1, 2, 3, 4, 5, 6, 7, 8, 9, '', 0, 'x'].map(n => n === '' ? '<span></span>' : `<button data-act="pinkey" data-v="${n}" aria-label="${n === 'x' ? 'Cancella' : n}">${n === 'x' ? svg('left') : n}</button>`).join('')}</div>
    ${has ? '<button class="plink" data-act="pinask">PIN dimenticato?</button>' : '<p class="hint">Puoi usare anche la tastiera.</p>'}</section>`;
}
function finView() {
  if (!PN.open) return pinView();
  if (fin.st === 'ok') return `<iframe class="finf" data-key="fin" title="Le mie finanze" sandbox="allow-scripts" src="${fin.url}"></iframe>`;
  const T = {
    vuoto: ['Collega le tue finanze', 'Scegli il file <b>dashboard.html</b> nella cartella <b>finanza \\ risultati</b>. La prossima volta lo ritrovo da solo.', 'finpick', 'Scegli il file'],
    permesso: ['Apri le tue finanze', 'Il browser chiede il permesso di leggere il file dal tuo disco.', 'finopen', 'Apri'],
    sbagliato: ['Non è la dashboard', `Il file <b>${esc(fin.name)}</b> non è quello delle finanze. Cerca <b>dashboard.html</b> in finanza \\ risultati.`, 'finpick', 'Scegli un altro file'],
    manca: ['Non trovo il file', 'Forse è stato spostato o rinominato. Sceglilo di nuovo.', 'finpick', 'Scegli il file'],
  }[fin.st];
  return `<section class="finv glass" data-key="finv"><span class="ic">${svg('fin')}</span><h2>${T[0]}</h2><p>${T[1]}</p><button class="primary" data-act="${T[2]}">${T[3]}</button><p class="hint">Il file resta su questo computer: non viene caricato su internet.</p></section>`;
}
// Colori dell'agenda per la dashboard. Pervinca = dati, oro = numeri, titoli e ciò che è scelto.
const FIN_DARK = `:root:root{color-scheme:dark;--k:.62;--l1:100 124 240;--l2:84 100 205;--bg2:#0a0d1a;--glass:rgba(165,180,255,.03);--glass-hi:rgba(168,184,255,.11);--chip:rgba(168,184,255,.12);--stroke:rgba(180,194,255,.15);--gloss:rgba(200,212,255,.05);--shadow:0 14px 30px -18px rgba(0,0,0,.9);
--ink:#f5f2ea;--mut:#b4b8cc;--line:rgba(190,204,255,.12);--solid:#a3b2f0;--onsolid:#0b0e20;--empty:#717899;--scrim:rgba(1,2,8,.72);--sheet:#05070f;--mid:#6473bd;--low:#363f6e;--edge:rgba(230,200,120,.42);--ring:#e6c878;--num:#f0d794;--tit:#e3d196}`;
const FIN_TEMI = {
red: `:root:root{--l1:226 58 70;--l2:190 44 62;--bg2:#180809;--glass:rgba(255,175,170,.03);--glass-hi:rgba(255,178,172,.11);--chip:rgba(255,178,172,.12);--stroke:rgba(255,188,182,.15);--gloss:rgba(255,208,202,.05);--mut:#ccb6b4;--line:rgba(255,198,192,.12);--solid:#e0555b;--onsolid:#1c0304;--empty:#997270;--scrim:rgba(8,1,2,.72);--sheet:#0f0506;--mid:#8f353d;--low:#5e282d}`,
black: `:root:root{--k:.3;--l1:255 255 255;--l2:200 200 205;--bg2:#0a0a0b;--glass:#0c0c0d;--glass-hi:rgba(255,255,255,.12);--chip:rgba(255,255,255,.11);--stroke:rgba(255,255,255,.15);--gloss:rgba(255,255,255,.05);--mut:#b9b9bd;--line:rgba(255,255,255,.12);--solid:#d9d9de;--onsolid:#0c0c0d;--empty:#77777c;--scrim:rgba(0,0,0,.76);--sheet:#0a0a0b;--mid:#8a8a90;--low:#48484c}` };
const FIN_LIGHT = `:root:root{color-scheme:light;--k:0;--l1:100 124 240;--l2:84 100 205;--bg2:#fffdf8;--glass:#fffefb;--glass-hi:#ffffff;--chip:#f2ecde;--stroke:#e2d9c4;--gloss:rgba(255,255,255,.5);--shadow:0 12px 28px -18px rgba(50,56,110,.42);
--ink:#1c1a16;--mut:#665f50;--line:rgba(110,84,28,.15);--solid:#4356ad;--onsolid:#fff;--empty:#a3987f;--scrim:rgba(110,116,150,.38);--sheet:#fffdf8;--mid:#8494d6;--low:#c9d1f0;--edge:rgba(168,126,36,.5);--ring:#a87e24;--num:#73540f;--tit:#6a4f14}`;
const FIN_CSS = `html,body{background:transparent!important}.glass,.ov,.sheet{backdrop-filter:none!important}
.shell{max-width:none!important;max-height:none!important;padding:0 2px 4px!important}
.glass{background:linear-gradient(var(--g,150deg),rgb(var(--l1)/calc(var(--a,.13)*var(--k))),rgb(var(--l2)/calc(var(--b,.05)*var(--k)))),var(--glass)}
.w{border-color:var(--edge)}.w.largo{--a:.34;--b:.11;--g:125deg}.board .w:nth-child(n+5){--a:.16;--b:.05}.board .w:nth-child(n+7){--a:.10;--b:.04}
.wh .wt,.shb h3{color:var(--tit)}.hd h1,.num,.cifre b,.shh h2,.wh .meta:not(:has(span)){font-family:"Barlow Condensed","Arial Narrow",Inter,sans-serif;font-weight:700;letter-spacing:0;color:var(--num)}
.hd{min-height:46px!important}.hd h1{font-size:32px!important;min-width:150px}.wh .meta:not(:has(span)){font-size:17px}.num{font-size:clamp(27px,min(15cqw,38cqh),46px)}.num.eroe{font-size:clamp(36px,min(10cqw,40cqh),60px)}
.seg a[aria-current=page]{background:none;color:var(--num);box-shadow:inset 0 0 0 1.5px var(--ring)}.seg a{min-height:50px!important;font-size:17px!important}
.filtri button[aria-pressed=true]{background:none;color:var(--num);box-shadow:inset 0 0 0 1.5px var(--ring)}
.scelto{fill:none;stroke:var(--ring);stroke-width:1.5}.ch text.forte{fill:var(--num)}tr.totale td{border-top-color:var(--ring)}
.p1{fill:var(--mid)}.t1{background:var(--mid)}.p3{fill:url(#f4)}.t3{background:repeating-linear-gradient(135deg,var(--solid) 0 1.2px,var(--low) 1.2px 4px)}.p4{fill:url(#f1)}.t4{background:repeating-linear-gradient(45deg,var(--solid) 0 2.5px,var(--mid) 2.5px 5px)}
#etichetta{background:var(--sheet);color:var(--ink);border:1px solid var(--edge)}option{background:var(--sheet);color:var(--ink)}a[href="verifica.html"]{text-decoration:none;cursor:text}`;
// Nel riquadro isolato i link non funzionano: le tre sezioni si cambiano così, e la pagina di verifica resta solo testo.
const FIN_JS = `for (const k of ['dragenter', 'dragover', 'drop']) document.addEventListener(k, e => {
  if (![...e.dataTransfer.types].includes('Files')) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'none';
  if (k === 'dragenter') parent.postMessage('agenda-trascina', '*');
});
document.addEventListener('click', e => {
  const a = e.target.closest('a'); if (!a) return;
  e.preventDefault();
  if (a.closest('.seg') && !a.hasAttribute('aria-current')) { S.sez = a.getAttribute('href').slice(1); S.pannello = null; S.indietro = []; etichetta.hidden = true; disegna(); }
});`;
function hoursView() {
  const days = weekDays(), now = new Date(), today = iso(now), nowMin = now.getHours() * 60 + now.getMinutes();
  const data = days.map(d => {
    const it = dayPlan(d), timed = [], loose = []; let uni = null;
    for (const x of it) {
      if (x.uni) { if (x.rs != null && !x.skip) uni = x; continue; }
      if (x.skip || x.rem || x.span || !x.t) { loose.push(x); continue; }
      const rs = toMin(x.t), re = Math.min(1440, x.re != null ? x.re : rs + 30);
      timed.push({ ...x, rs, re: Math.max(re, rs + 15) });
    }
    return { d, ds: iso(d), timed: lanes(timed), loose, uni };
  });
  const from = Math.min(7 * 60, ...data.flatMap(c => c.timed.map(x => Math.floor(x.rs / 60) * 60))), to = 24 * 60, tot = to - from;
  hv = { from, to };
  const y = m => ((m - from) / tot * 100).toFixed(3) + '%';
  const hours = [...Array(tot / 60)].map((_, i) => from / 60 + i);
  const open = x => x.id ? `data-act="edit" data-id="${x.id}"` : `data-act="fx" data-k="${esc(x.k)}"`;
  const block = (x, ds) => `<button class="hb${x.done ? ' done' : ''}${x.id ? '' : ' fxd'}${x.dl ? ' ddl' : ''}${x.re - x.rs < 75 ? ' sm' : ''}" data-key="${esc(x.id || x.k)}" data-drag ${open(x)} data-d="${ds}" data-s="${x.rs}" data-l="${x.re - x.rs}"
    style="top:${y(x.rs)};height:${((x.re - x.rs) / tot * 100).toFixed(3)}%;left:${(x.ln / x.ln2 * 100).toFixed(2)}%;width:${(100 / x.ln2).toFixed(2)}%" title="${esc(x.n)}${x.why ? ' · ' + esc(x.why) : ''}"><b>${esc(x.n)}</b><small>${toHM(x.rs)}${x.e ? '–' + esc(x.e) : ''}</small></button>`;
  const wm = days[0];
  return `<div class="hv glass" data-key="ore"><div class="hvn"><span class="kick">${navKick('settimana', `settimana ${isoWeek(wm)} · ${weekRange(wm)}`)}</span><span class="hvt">Trascina per spostare, clicca per modificare, clicca uno spazio vuoto per aggiungere</span></div>
    <div class="hvs"><div class="hvtop"><div class="hvh"><span></span>${data.map(c => `<div class="${c.ds === today ? 'td' : ''}"><span>${GS[c.d.getDay()]}</span><b>${c.d.getDate()}</b></div>`).join('')}</div>
    <div class="hvl"><span></span>${data.map(c => `<div>${c.loose.map(x => `<button class="hc2${x.done || x.skip ? ' off' : ''}" ${x.id || x.k ? open(x) : 'disabled'} data-d="${c.ds}" title="${esc(x.why || x.n)}">${x.rem ? svg('star', 'i star') : ''}${esc(x.n)}</button>`).join('')}</div>`).join('')}</div></div>
      <div class="hvb" style="--h:${hours.length}"><div class="hva">${hours.map((h, i) => `<span style="top:${y(h * 60)}">${i ? pad(h) + ':00' : ''}</span>`).join('')}</div>
      ${data.map(c => `<div class="hd2${c.ds === today ? ' td' : ''}" data-slot="${c.ds}">${c.uni ? `<span class="hu" style="top:${y(c.uni.rs)};height:${((c.uni.re - c.uni.rs) / tot * 100).toFixed(3)}%">università</span>` : ''}${c.timed.map(x => block(x, c.ds)).join('')}${c.ds === today && nowMin >= from ? `<span class="hn2" style="top:${y(nowMin)}"></span>` : ''}</div>`).join('')}</div></div></div>`;
}
let hd = null;
app.addEventListener('pointerdown', e => {
  const b = e.target.closest('[data-drag]'); if (!b || e.button || sheet) return;
  hd = { b, id: e.pointerId, x: e.clientX, y: e.clientY, on: false };
});
app.addEventListener('pointermove', e => {
  if (!hd || e.pointerId !== hd.id) return;
  const { b } = hd, dx = e.clientX - hd.x, dy = e.clientY - hd.y;
  if (!hd.on) {
    if (Math.hypot(dx, dy) < 5) return;
    const col = b.closest('.hd2'), cols = [...col.parentElement.querySelectorAll('.hd2')];
    Object.assign(hd, { on: true, cols, i: cols.indexOf(col), px: col.getBoundingClientRect().height / (hv.to - hv.from), s: +b.dataset.s, l: +b.dataset.l, sy: b.closest('.hvs').scrollTop });
    b.classList.add('drag'); try { b.setPointerCapture(e.pointerId); } catch (x) {}
  }
  const { cols, i, px, s, l } = hd;
  let j = i;
  if (b.dataset.id) { j = cols.findIndex(c => e.clientX < c.getBoundingClientRect().right); if (j < 0) j = cols.length - 1; }
  const raw = s + (dy + b.closest('.hvs').scrollTop - hd.sy) / px, max = Math.floor((1439 - l) / PL.step) * PL.step;
  hd.ns = Math.max(hv.from, Math.min(max, Math.round(raw / PL.step) * PL.step)); hd.j = j;
  b.style.transform = `translate(${cols[j].getBoundingClientRect().left - cols[i].getBoundingClientRect().left}px,${(hd.ns - s) * px}px)`;
  b.querySelector('small').textContent = toHM(hd.ns);
});
function hoursDrop(e, cancel) {
  if (!hd || e.pointerId !== hd.id) return;
  const { b, on, cols, i, j, ns, s } = hd; hd = null;
  if (!on) return;
  swJust = Date.now(); b.classList.remove('drag');
  if (cancel || (i === j && ns === s) || !b.isConnected) { render(true); b.style.transform = ''; return; }
  const id = b.dataset.id, ds = b.dataset.d, to = cols[j].dataset.slot, t = id && S.tasks[id];
  if (t) {
    lastDel = ['tasks', id, t];
    put('tasks', id, { ...t, date: to, time: toHM(ns), end: t.end ? toHM(ns + toMin(t.end) - toMin(t.time)) : '' });
    flash(`Spostata a ${GG[parse(to).getDay()].toLowerCase()}, ${toHM(ns)}`, true);
  } else if (!id) {
    lastDel = ['days', ds, S.days[ds] || {}];
    setFx(ds, b.dataset.k, { t: toHM(ns) }); flash(`Alle ${toHM(ns)}, solo per questo giorno`, true);
  } else render(true);
}
app.addEventListener('pointerup', e => hoursDrop(e, false));
app.addEventListener('pointercancel', e => hoursDrop(e, true));

// ---------- Livello Giorno ----------
let habOff = 0;   // riquadro Abitudini: 0 = oggi, -1 = ieri (per rimediare a una sera dimenticata)
function viewGiorno() {
  const d = new Date(), ds = iso(d), day = S.days[ds] || {}, hs = iso(addD(d, habOff)), h = S.days[hs]?.h || {}, n = countDay(hs), HAB = habs(hs);
  // Abitudini (largo): cerchi spuntabili direttamente, una riga sola; con più di 5 abitudini scorre di lato.
  const cerchi = `<div class="habrow${HAB.length > 5 ? ' many' : ''}">${HAB.map(([k, l]) => `<button class="hc${h[k] ? ' on' : ''}${popKey === hs + k ? ' pop' : ''}" data-act="hab" data-d="${hs}" data-k="${esc(k)}" aria-pressed="${!!h[k]}" aria-label="${esc(l)}${habOff ? ', ieri' : ''}">
    <span class="ring">${svg('check')}</span><span>${esc(shortHab(k, l))}</span></button>`).join('')}</div>`;
  // Agenda (alto): impegni in ordine di orario, linea "adesso", passati barrati.
  const nowMin = d.getHours() * 60 + d.getMinutes(), it = dayPlan(d), rows = [];
  let placed = false;
  const nowRow = { now: 1 };
  for (const x of it.filter(x => x.t)) {
    const s = toMin(x.t), end = x.re != null ? x.re : s;
    if (!placed && s > nowMin) { rows.push(nowRow); placed = true; }
    rows.push({ ...x, past: !!(x.done || x.skip || end <= nowMin) });
  }
  if (!placed) rows.push(nowRow);
  for (const x of it.filter(x => !x.t && !x.rem)) rows.push({ ...x, past: !!(x.done || x.skip) });
  const from = Math.max(0, rows.indexOf(nowRow) - 3);
  const ag = `<ul class="agl">${it.filter(x => x.rem).map(x => `<li class="rem"><span class="t">${svg('star', 'i star')}</span><span class="n">${esc(x.n)}</span></li>`).join('')}${rows.slice(from).map(x => x.now ? `<li class="now">${toHM(nowMin)}</li>`
    : `<li class="${x.past ? 'past' : ''}"><span class="t">${x.t ? esc(x.t) : '—'}</span><span class="n">${esc(x.n)}</span></li>`).join('')}</ul>`;
  // Priorità (piccolo): spuntabili.
  const top = day.top || ['', '', ''], topd = day.topd || [false, false, false];
  const pr = top.some(s => s && s.trim()) ? `<ul class="pl">${[0, 1, 2].filter(i => top[i] && top[i].trim()).map(i => `<li class="${topd[i] ? 'done' : ''}">
    <button class="cbx${topd[i] ? ' on' : ''}" data-act="topd" data-i="${i}" aria-pressed="${!!topd[i]}" aria-label="Fatta: ${esc(top[i])}"></button><span class="x">${esc(top[i])}</span></li>`).join('')}</ul>`
    : '<p class="small mutd" style="margin:0">Nessuna priorità.</p>';
  // In sospeso (piccolo): prime 2 attività arretrate.
  const late = lateTasks(ds).sort((a, b) => lastDay(b[1]).localeCompare(lastDay(a[1])));
  const so = late.length ? `<ul class="sl">${late.slice(0, 2).map(([, t]) => `<li><b>${esc(t.title)}</b><small>${since(lastDay(t), ds)}</small></li>`).join('')}</ul>`
    : `<p class="small mutd" style="margin:0">${undated().length ? quante(undated().length, 'attività senza data', 'attività senza data') : 'Niente in sospeso.'}</p>`;
  // Acqua (piccolo): bicchiere che si riempie, + e − direttamente dal widget.
  const w = waterOf(ds);
  const ac = `<div class="wtr">${glassEl(w)}<button class="wbt" data-act="water" data-v="-1" aria-label="Togli un bicchiere"${w ? '' : ' disabled'}>${svg('minus')}</button><button class="wbt plus" data-act="water" data-v="1" aria-label="Aggiungi un bicchiere d'acqua">${svg('plus')}</button></div>`;
  // Domani (piccolo): i primi impegni del giorno dopo, in evidenza dalle 19:00.
  const tp = dayPlan(addD(d, 1)).filter(x => !x.skip && !x.done && !(x.uni && x.rs == null));
  const td = tp.length ? `<ul class="agl">${tp.slice(0, 3).map(x => `<li><span class="t">${x.rem ? svg('star', 'i star') : esc(x.t || '—')}</span><span class="n">${esc(x.uni ? 'Università' : x.n)}</span></li>`).join('')}</ul>${tp.length > 3 ? `<p class="small faint more">+${tp.length - 3}</p>` : ''}`
    : `<p class="small mutd" style="margin:0">${esc(libero(iso(addD(d, 1)))?.n || 'Giornata libera')}.</p>`;
  return widget('a-hab', 'habits', 'habit', habOff ? 'Abitudini di ieri' : 'Abitudini', `<button class="kn txt hy" data-act="haboff">${habOff ? 'oggi' : 'ieri'}</button><span class="meta">${n} di ${HAB.length}</span>`, cerchi)
    + widget('a-ag', 'agenda', 'clock', 'Agenda', '', ag)
    + widget('a-ac', 'water', 'drop', 'Acqua', `<span class="meta num">${w}<small>/${WATER.goal}</small></span>`, ac)
    + widget('a-pr', 'prio', 'list', 'Priorità', '', pr)
    + widget('a-so', 'late', 'hourglass', 'In sospeso', badge(late.length), so)
    + widget('a-pd' + (d.getHours() >= 19 && tp.length ? ' hot' : ''), 'tomorrow', 'moon', 'Domani', '', td);
}

// ---------- Schermate intere ----------
// Alcuni riquadri aprono una schermata vera (sheet.kind = 'page') invece del pannello: comandi, grafici e
// statistiche. Per aggiungerne una: una voce in PAGES con titolo e funzione. Per ora acqua, abitudini e allenamenti.
const PAGES = { water: ['Acqua', waterPage], habits: ['Abitudini', habitsPage], wtrain: ['Allenamenti', trainPage], finp: ['Finanze', finPhone], stats: ['Statistiche', statsPage] };
let waterRange = '7', waterSel = '';   // periodo del grafico e barra scelta
const litri = n => (n * WATER.ml / 1000).toLocaleString('it-IT', { maximumFractionDigits: 2 });
const bicch = n => n === 1 ? '1 bicchiere' : `${String(n).replace('.', ',')} bicchieri`;
const r1 = n => Math.round(n * 10) / 10;
// Tutto in una schermata: comandi (hero) e tre numeri fissi, poi un grafico alla volta scelto con i pulsanti.
// Sul computer i grafici si vedono tutti insieme. charts = [pulsante, titolo, contenuto].
function onePage(cls, hero, kpis, charts) {
  const on = Math.min(pgTab, charts.length - 1);
  return `<div class="one ${cls}"><div class="opl">${hero}<div class="k3">${kpis.map(([b, t]) => `<div><b>${b}</b><span>${t}</span></div>`).join('')}</div></div>
    <div class="opr"><div class="tseg ptab" role="group" aria-label="Grafico" style="--n:${charts.length}">${charts.map(([t], i) => `<button data-act="pgtab" data-v="${i}" aria-pressed="${i === on}">${t}</button>`).join('')}</div>
    ${charts.map(([, h, c], i) => `<section class="pcard ch${i === on ? ' on' : ''}" data-key="ch${i}"><h2>${h}</h2>${c}</section>`).join('')}</div></div>`;
}
// Righe orizzontali: [nome, valore o null], massimo della scala, testo del valore.
const hbars = (rows, mx, txt) => `<ul class="hbs${rows.length > 8 ? ' many' : ''}">${rows.map(([n, v]) => `<li><span>${n}</span><div><i style="transform:scaleX(${(mx ? (v || 0) / mx : 0).toFixed(3)})"></i></div><b>${v === null ? '—' : txt(v)}</b></li>`).join('')}</ul>`;
function habitsPage() {
  const now = new Date(), today = iso(now), start = firstDay(), HAB = habs(today), k = HAB.some(x => x[0] === habSel) ? habSel : '', h = S.days[today]?.h || {}, tot = HAB.length;
  const gg = x => x === 1 ? 'giorno' : 'giorni', name = k ? shortHab(k, HAB.find(x => x[0] === k)[1]) : '';
  // Giorno mostrato in alto: oggi, oppure quello toccato nel calendario (così si corregge)
  const c0 = addD(monday(now), -28), cd = [...Array(35)].map((_, i) => addD(c0, i));
  const sel = habDay && habDay >= iso(c0) && habDay <= today ? habDay : today, sd = parse(sel), sh = S.days[sel]?.h || {}, sn = countDay(sel), SH = habs(sel), st = SH.length;
  const tr = trainOf(now), trHab = !tr ? 'Oggi riposo: spunta se hai rispettato il piano' : tr.skip ? esc(tr.why) : 'In programma: ' + esc(tr.n) + ' alle ' + esc(tr.t) + (tr.why ? ' (spostato)' : '');
  const run1 = a => { const t = streak(a).split(' ')[0]; return sel === today && t ? t + ' gg' : ''; };
  // Fino a 5 abitudini si scelgono con i pulsanti in fila; di più non ci stanno e diventano un elenco.
  const chips = tot > 5 ? `<label class="hpick"><span>Grafici di</span><select data-act="habpick" aria-label="Abitudine da guardare nei grafici">${[['', 'tutte le abitudini'], ...HAB].map(([a, l]) => `<option value="${esc(a)}"${a === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>${svg('right')}</label>`
    : `<div class="chips row" role="group" aria-label="Abitudine da guardare nei grafici">${[['', 'Tutte'], ...HAB.map(([a, l]) => [a, shortHab(a, l)])].map(([a, l]) => `<button data-act="habsel" data-k="${esc(a)}" aria-pressed="${a === k}">${esc(l)}</button>`).join('')}</div>`;
  const hero = `<section class="pcard lit"><div class="hhero"><div class="bigring">${ringSvg(st ? sn / st : 0)}<b>${sn}<small>/${st}</small></b></div>
    <p aria-live="polite"><b>${sel !== today ? longDate(sd) : sn >= st ? 'Tutto fatto' : sn ? `Ne ${st - sn === 1 ? 'manca 1' : 'mancano ' + (st - sn)}` : 'Da iniziare'}</b><span>${sel !== today ? 'Tocca per correggere questo giorno' : HAB.some(x => x[0] === 'allen') && !h.allen && tr ? trHab : 'Tocca un’abitudine per spuntarla'}</span></p>${sel !== today ? `<button class="pill" data-act="habday" data-k="">Oggi</button>` : ''}</div>
    <div class="hrow${st > 6 ? ' many' : st === 6 ? ' six' : ''}" data-key="hr${sel}">${SH.map(([a, l]) => `<button class="hc${sh[a] ? ' on' : ''}" data-act="hab" data-d="${sel}" data-k="${esc(a)}" aria-pressed="${!!sh[a]}" aria-label="${esc(l)}"><span class="ring">${svg('check')}</span><span>${esc(shortHab(a, l))}</span><em>${run1(a)}</em></button>`).join('')}</div></section>`;
  // Le medie partono dalla prima spunta e non contano oggi, che non è finito.
  // Di un'abitudine contano solo i giorni in cui era attiva: una nuova parte da quando l'hai creata.
  const ok = d => iso(d) >= start && iso(d) < today && (!k || habOn(iso(d), k));
  const avg = (l, a = k) => avgOf((a ? l.filter(d => habOn(iso(d), a)) : l).map(d => dayVal(iso(d), a)));
  const back = (len, end = 1) => [...Array(len)].map((_, i) => addD(now, i - len + 1 - end)).filter(ok);
  const full = d => dayVal(iso(d), k) === 1;
  const d30 = back(30), prev = back(30, 31), m30 = avg(d30), mp = prev.length >= 7 ? avg(prev) : null, diff = m30 !== null && mp !== null ? Math.round((m30 - mp) * 100) : null;
  let run = 0, best = 0;
  for (let d = parse(start); iso(d) <= today; d = addD(d, 1)) { if (full(d)) { run++; best = Math.max(best, run); } else if (iso(d) !== today) run = 0; }
  const kpis = [[pc(m30) + (diff ? `<small class="of"> ${diff > 0 ? '+' : '−'}${Math.abs(diff)}</small>` : ''), 'in 30 giorni'], [run, `${gg(run)} di fila${k ? '' : ', tutto fatto'}`], [best, 'il tuo record']];
  // Calendario delle ultime 5 settimane: si tocca un giorno per leggerlo e correggerlo
  const said = ds => k ? (S.days[ds]?.h?.[k] ? 'fatto' : 'non fatto') : `${countDay(ds)} di ${habs(ds).length}`;
  const cal = `<div class="hcal">${['L', 'M', 'M', 'G', 'V', 'S', 'D'].map(x => `<span aria-hidden="true">${x}</span>`).join('')}${cd.map(d => {
    const ds = iso(d), f = ds > today || (!!k && !habOn(ds, k)), v = f ? 0 : dayVal(ds, k);
    return `<button data-act="habday" data-k="${ds}" class="${v > HI_DA[getTheme()] ? 'hi' : ''}${ds === today ? ' td' : ''}" style="--p:${v.toFixed(2)}" aria-pressed="${ds === sel}" aria-label="${longDate(d)}: ${ds > today ? 'non ancora' : f ? 'non attiva' : said(ds)}"${f ? ' disabled' : ''}>${d.getDate()}</button>`;
  }).join('')}</div>`;
  // 12 settimane
  const dm = d => `${d.getDate()}/${d.getMonth() + 1}`;
  const wk = [...Array(12)].map((_, i) => { const m = addD(monday(now), (i - 11) * 7), l = [...Array(7)].map((_, j) => addD(m, j)).filter(ok); return { k: iso(m), m, l, v: avg(l), x: i % 3 === 2 ? dm(m) : '' }; });
  const w = wk.find(x => x.k === habWeek) || wk[11], wt = x => x === wk[11] ? 'Questa settimana' : `Settimana del ${x.m.getDate()} ${MM[x.m.getMonth()]}`;
  const ws = x => { const fd = x.l.filter(full).length; return x.v === null ? 'nessun giorno da contare' : k ? `${pc(x.v)}, fatto ${fd} ${gg(fd)} su ${x.l.length}` : `${pc(x.v)}, ${fd} ${gg(fd)} con tutto fatto`; };
  const weeks = `<div class="wread"><p aria-live="polite"><b>${wt(w)}</b><span>${ws(w)}</span></p></div>
    <div class="wc" data-key="hw"><span class="goal" style="bottom:100%"><em>100%</em></span>${wk.map(x => `<button data-act="habweek" data-k="${x.k}" data-t="${wt(x)}" data-s="${ws(x)}" aria-pressed="${x === w}" aria-label="Settimana del ${x.m.getDate()} ${MM[x.m.getMonth()]}: ${x.v === null ? 'niente' : pc(x.v)}"><i class="${x.v ? '' : 'no'}" style="height:${Math.max(1.5, (x.v || 0) * 100).toFixed(1)}%"></i></button>`).join('')}</div>
    <div class="wx" aria-hidden="true">${wk.map(x => `<span>${x.x}</span>`).join('')}</div>`;
  // Confronto tra abitudini, giorni della settimana, legame con le altre
  const few = `<p class="sub">Servono 7 giorni: per ora ${back(84).length}.</p>`, enough = back(84).length >= 7, pct = v => v === null ? null : Math.round(v * 100), pt = v => v + '%';
  const comp = `${enough ? hbars(HAB.map(([a, l]) => [esc(shortHab(a, l)), pct(avg(d30, a))]), 100, pt) + '<p class="hint">Quante volte le hai fatte negli ultimi 30 giorni.</p>' : few}`;
  const wd = [1, 2, 3, 4, 5, 6, 0].map(g => [GS[g], pct(avg(back(84).filter(d => d.getDay() === g)))]);
  const byDay = `${enough ? hbars(wd, 100, pt) + '<p class="hint">Media delle ultime 12 settimane.</p>' : few}`;
  let link = '';
  if (k && tot > 1) {
    const l60 = back(60), yes = l60.filter(full), no = l60.filter(d => !full(d));
    const oth = l => Math.round(l.reduce((a, d) => a + (countDay(iso(d)) - dayVal(iso(d), k)) / Math.max(1, habs(iso(d)).length - 1), 0) / l.length * 100);
    link = `${yes.length >= 5 && no.length >= 5 ? hbars([['Se la fai', oth(yes)], ['Se la salti', oth(no)]], 100, pt) + '<p class="hint">Quante delle altre abitudini completi in quei giorni, ultimi 60 giorni.</p>' : '<p class="sub">Servono almeno 5 giorni in cui l’hai fatta e 5 in cui l’hai saltata.</p>'}`;
  }
  const of = k ? ': ' + esc(name) : '';
  return onePage('ohab', hero + chips, kpis, [['Calendario', 'Giorno per giorno' + of, cal], ['Settimane', 'Settimana per settimana' + of, weeks], ['Giorni', 'In quali giorni vai meglio' + of, byDay],
    k && tot > 1 ? ['Legame', esc(name) + ' e le altre abitudini', link] : ['Confronto', 'Abitudini a confronto', comp]]);
}
function trainPage() {
  const now = new Date(), today = iso(now), start = firstDay(), days = weekDays(), gg = x => x === 1 ? 'giorno' : 'giorni', al = x => x === 1 ? 'allenamento' : 'allenamenti';
  const base = n => n.replace(/\s*\(.*\)$/, ''), opt = x => /facoltativ/i.test(x.tr.n), num = v => String(v).replace('.', ',');
  // Settimana guardata (quella scelta nel livello Settimana)
  const tr = trainingsOf(days), dn = tr.filter(x => x.done).length, left = tr.length - dn, open = tr.filter(x => !x.done && x.ds >= today), nx = open[0];
  const when = ds => ds === today ? 'oggi' : ds === iso(addD(now, 1)) ? 'domani' : GG[parse(ds).getDay()].toLowerCase();
  const msg = !tr.length ? 'Nessuno previsto' : !left ? 'Tutti fatti' : open.length ? (open.length === 1 ? 'Ne resta 1' : `Ne restano ${open.length}`) : `${dn} ${dn === 1 ? 'fatto' : 'fatti'}`;
  // Sette giorni in fila: se ne tocca uno e sotto compare il dettaglio con spunta e ⋯ (si parte da oggi o dal prossimo)
  const ids = days.map(iso), cs = ids.includes(trDay) ? trDay : ids.includes(today) ? today : (tr[0] || { ds: ids[0] }).ds;
  const strip = `<div class="tstrip" role="group" aria-label="Giorni della settimana">${days.map(d => {
    const ds = iso(d), t = trainOf(d), on = t && !t.skip && !!S.days[ds]?.h?.allen;
    return `<button class="${on ? 'on' : ''}${!t || t.skip ? ' off' : ''}${ds > today ? ' fut' : ''}" data-act="trday" data-k="${ds}" aria-pressed="${ds === cs}" aria-label="${longDate(d)}: ${!t ? 'riposo' : t.skip ? 'saltato' : esc(t.n) + (on ? ', fatto' : '')}"><small>${GS[d.getDay()]}</small><span class="ring">${on ? svg('check') : d.getDate()}</span></button>`;
  }).join('')}</div>`;
  const cd = parse(cs), ct = trainOf(cd), con = !!S.days[cs]?.h?.allen;
  const det = `<div class="tdet" data-key="d${cs}"><p><b>${cap(when(cs))}: ${ct ? esc(ct.n) : 'riposo'}</b><span>${!ct ? 'Nessun allenamento previsto' : ct.skip ? esc(ct.why || 'Saltato solo per questo giorno') : `alle ${esc(ct.t)}${ct.why ? ' · ' + esc(ct.why) : ''}`}</span></p>${ct ? `<button class="wbt" data-act="fx" data-d="${cs}" data-k="train" aria-label="Salta o sposta: ${esc(ct.n)}, ${longDate(cd)}">${svg('more')}</button>${ct.skip ? '' : `<button class="tkb${con ? ' on' : ''}" data-act="hab" data-d="${cs}" data-k="allen" aria-pressed="${con}" aria-label="Fatto: ${esc(ct.n)}, ${longDate(cd)}"${cs > today ? ' disabled' : ''}><span class="tick"></span></button>`}` : ''}</div>`;
  const hero = `<section class="pcard lit"><div class="hhero"><div class="bigring">${ringSvg(tr.length ? dn / tr.length : 0)}<b>${dn}<small>/${tr.length}</small></b></div>
    <p aria-live="polite"><b>${msg}</b><span>${nx ? `Prossimo: ${esc(base(nx.tr.n))} ${when(nx.ds)} alle ${esc(nx.tr.t)}` : `Settimana ${days[0].getDate()}–${days[6].getDate()} ${MM[days[6].getMonth()]}`}</span></p></div>${strip}${det}</section>`;
  // Storico: ultime 12 settimane, dal primo giorno segnato e senza oggi se non è ancora fatto
  const m0 = addD(monday(now), -77), all = trainingsOf([...Array(84)].map((_, i) => addD(m0, i))).filter(x => x.ds >= start && (x.ds < today || (x.ds === today && x.done)));
  const rate = l => l.length ? Math.round(l.filter(x => x.done).length / l.length * 100) : null, d30 = all.filter(x => x.ds >= iso(addD(now, -30)));
  const wk = [...Array(12)].map((_, i) => {
    const m = addD(m0, i * 7), k = iso(m), e = iso(addD(m, 6)), l = all.filter(x => x.ds >= k && x.ds <= e), n = l.filter(x => x.done).length;
    return { k, m, l, n, ok: l.length > 0 && l.every(x => x.done || opt(x)), end: e < today, x: i % 3 === 2 ? `${m.getDate()}/${m.getMonth() + 1}` : '' };
  });
  // Settimane di fila con il piano rispettato: quella in corso non interrompe la serie, si aggiunge quando finisce.
  let run = 0, best = 0;
  for (const w of wk) if (w.end && w.l.length) { run = w.ok ? run + 1 : 0; best = Math.max(best, run); }
  const n30 = d30.filter(x => x.done).length, r30 = rate(d30);
  const kpis = [[`${n30}<small class="of">/${d30.length}</small>`, 'in 30 giorni'], [r30 === null ? '—' : r30 + '%', 'del piano'], [run, `${run === 1 ? 'settimana' : 'settimane'} di fila, record ${best}`]];
  const wt = x => x === wk[11] ? 'Questa settimana, finora' : `Settimana del ${x.m.getDate()} ${MM[x.m.getMonth()]}`, ws = x => x.l.length ? `${x.n} ${al(x.n)} su ${x.l.length} previsti${x.ok && x.end ? ', piano rispettato' : ''}` : 'niente da contare';
  const w = wk.find(x => x.k === trWeek) || wk[11], top = Math.max(1, ...wk.map(x => x.l.length));
  const weeks = `<div class="wread"><p aria-live="polite"><b>${wt(w)}</b><span>${ws(w)}</span></p></div>
    <div class="wc" data-key="tw">${wk.map(x => `<button data-act="trweek" data-k="${x.k}" data-t="${wt(x)}" data-s="${ws(x)}" aria-pressed="${x === w}" aria-label="Settimana del ${x.m.getDate()} ${MM[x.m.getMonth()]}: ${x.n} su ${x.l.length}"><i class="${x.n ? '' : 'no'}" style="height:${Math.max(1.5, x.n / top * 100).toFixed(1)}%"></i></button>`).join('')}</div>
    <div class="wx" aria-hidden="true">${wk.map(x => `<span>${x.x}</span>`).join('')}</div>`;
  // Giorni e tipi
  const few = `<p class="sub">Servono 7 allenamenti previsti: per ora ${all.length}.</p>`, enough = all.length >= 7, pt = v => v + '%';
  const wd = [1, 2, 3, 4, 5, 6, 0].map(g => [g, all.filter(x => x.d.getDay() === g)]).filter(([, l]) => l.length).map(([g, l]) => ({ g, v: rate(l), l }));
  const hi = Math.max(...wd.map(x => x.v)), lo = Math.min(...wd.map(x => x.v)), best3 = (v, one, many) => { const l = wd.filter(x => x.v === v).map(x => `<b>${GG[x.g].toLowerCase()}</b>`); return l.length === 1 ? `${one} ${l[0]}` : `${many} ${l.slice(0, -1).join(', ')} e ${l[l.length - 1]}`; };
  const byDay = `${enough ? `<p class="trsum">${hi === lo ? 'Sei costante: tutti i giorni alla pari.' : `${best3(hi, 'Il giorno più costante è', 'I giorni più costanti sono')}. ${best3(lo, 'Salti più spesso', 'Salti più spesso')}.`}</p>${hbars(wd.map(x => [GS[x.g], x.v]), 100, pt)}<p class="hint">Fatti su quelli previsti, ultime 12 settimane.</p>` : few}`;
  const types = [...new Set(all.map(x => base(x.tr.n)))].map(t => [t, all.filter(x => base(x.tr.n) === t)]);
  const byType = types.length > 1 ? `${enough ? hbars(types.map(([t, l]) => [esc(t), rate(l)]), 100, pt) + `<p class="hint">${types.map(([t, l]) => `${esc(t)}: ${l.filter(x => x.done).length} su ${l.length}`).join(', ')}.</p>` : few}` : '';
  // Le altre abitudini nei giorni previsti
  const yes = all.filter(x => x.done), no = all.filter(x => !x.done), oth = l => Math.round(l.reduce((a, x) => a + (countDay(x.ds) - (x.done ? 1 : 0)) / Math.max(1, habs(x.ds).length - 1), 0) / l.length * 100);
  const link = `${yes.length >= 5 && no.length >= 5 ? hbars([['Se ti alleni', oth(yes)], ['Se salti', oth(no)]], 100, pt) + '<p class="hint">Quante delle altre abitudini completi nei giorni con un allenamento previsto.</p>' : '<p class="sub">Servono almeno 5 allenamenti fatti e 5 saltati.</p>'}`;
  return onePage('otr', hero, kpis, [['Settimane', 'Settimana per settimana', weeks], ['Giorni', 'In quali giorni ti alleni', byDay], ...(byType ? [['Tipo', 'Per tipo', byType]] : []), ['Abitudini', 'Allenamento e altre abitudini', link]]);
}
// ---------- Statistiche (dal livello Mese) ----------
// Un mese alla volta confrontato con quello prima. Medie dal primo giorno con una spunta, senza oggi che non è finito.
let stOff = 0;   // 0 = mese attuale, -1 = quello prima…
const avgOf = l => l.length ? l.reduce((a, b) => a + b, 0) / l.length : null;
function monthStats(off) {
  const { first, days } = monthInfo(off), start = firstDay(), today = iso(new Date()), l = days.map(iso).filter(ds => ds >= start && ds < today);
  const tr = trainingsOf(days).filter(x => x.ds >= start && x.ds < today);
  return { first, l, hab: avgOf(l.map(pctDay)), one: Object.fromEntries(habAll().map(({ k }) => [k, avgOf(l.filter(ds => habOn(ds, k)).map(ds => dayVal(ds, k)))])), tr: tr.length ? tr.filter(x => x.done).length / tr.length : null, wat: avgOf(l.map(waterOf).filter(x => x)), full: l.filter(ds => pctDay(ds) === 1).length };
}
// Ore in agenda per area (impegni fissi compresi); gli orari sovrapposti contano una volta sola.
function areaHours(d) {
  const by = {}, len = l => { let t = 0, end = 0; for (const [a, b] of l.sort((x, y) => x[0] - y[0])) { t += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b); } return t / 60; };
  for (const x of dayPlan(d)) if (!x.skip && !x.rem && x.rs != null && x.re > x.rs) (by[x.a] = by[x.a] || []).push([Math.max(0, x.rs), Math.min(1440, x.re)]);
  return { all: len(Object.values(by).flat()), by: Object.fromEntries(Object.entries(by).map(([k, l]) => [k, len(l)])) };
}
function statsPage() {
  const now = new Date(), today = iso(now), start = firstDay(), a = monthStats(stOff), b = monthStats(stOff - 1), mn = m => MM[m.first.getMonth()], am = m => (mn(m)[0] === 'a' ? 'ad ' : 'a ') + mn(m), y = a.first.getFullYear();
  const d1 = v => String(r1(v)).replace('.', ','), sg = n => n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '=';
  const dp = (x, z) => x === null || z === null ? '' : sg(Math.round(x * 100) - Math.round(z * 100)), dw = a.wat === null || b.wat === null ? '' : (v => (v > 0 ? '+' : v < 0 ? '−' : '=') + (v ? d1(Math.abs(v)) : ''))(r1(r1(a.wat) - r1(b.wat)));
  const sm = t => t ? `<small class="of"> ${t}</small>` : '', dh = dp(a.hab, b.hab);
  const hero = `<section class="pcard lit"><div class="fnav"><button class="wbt" data-act="stm" data-v="${stOff - 1}" aria-label="Mese precedente"${iso(a.first) > start ? '' : ' disabled'}>${svg('left')}</button><p><b>${cap(mn(a))} ${y}</b><span>${stOff ? 'mese intero' : a.l.length ? 'fino a ieri' : 'appena iniziato'}</span></p><button class="wbt" data-act="stm" data-v="${stOff + 1}" aria-label="Mese successivo"${stOff < 0 ? '' : ' disabled'}>${svg('right')}</button></div>
    <p class="fpat"><span>Abitudini completate</span><b>${a.hab === null ? '—' : Math.round(a.hab * 100) + '<small>%</small>'}</b><em>${!dh ? `Nessun dato di ${mn(b)} da confrontare` : dh === '=' ? `Come ${am(b)}` : `${dh} punti rispetto ${am(b)}`}</em></p></section>`;
  const kpis = [[pc(a.tr) + sm(dp(a.tr, b.tr)), 'allenamenti'], [(a.wat === null ? '—' : d1(a.wat)) + sm(dw), 'bicchieri/giorno'], [a.l.length ? a.full + `<small class="of">/${a.l.length}</small>` : '—', 'giorni completi']];
  // Mesi: due barre per voce, questo mese sopra e quello prima sotto
  const row = (n, x, z, tx, dt) => `<li><span>${esc(n)}</span><div><i style="transform:scaleX(${Math.min(1, x || 0).toFixed(3)})"></i><i class="pv" style="transform:scaleX(${Math.min(1, z || 0).toFixed(3)})"></i></div><b>${x === null ? '—' : tx}</b><em>${dt}</em></li>`;
  const wg = v => v === null ? null : v / WATER.goal;
  const hm = habAll().filter(h => h.k !== 'allen' && (a.one[h.k] !== null || b.one[h.k] !== null || (!stOff && habOn(today, h.k))));   // anche quelle eliminate, nei mesi in cui c'erano
  const mesi = `<p class="cleg2"><span><i></i>${mn(a)}</span><span><i class="pv"></i>${mn(b)}</span></p><ul class="cmp${hm.length > 7 ? ' many' : ''}">${hm.map(({ k, name }) => row(shortHab(k, name), a.one[k], b.one[k], pc(a.one[k]), dp(a.one[k], b.one[k]))).join('')}${row('Allenamenti', a.tr, b.tr, pc(a.tr), dp(a.tr, b.tr))}${row('Acqua', wg(a.wat), wg(b.wat), pc(wg(a.wat)), dp(wg(a.wat), wg(b.wat)))}</ul>`;
  // Anno: una riga per mese, un quadratino per giorno; toccando la riga si apre quel mese
  const yd = Object.keys(S.days).filter(ds => ds.slice(0, 4) === String(y) && ds >= start && ds < today && countDay(ds) > 0), full = yd.filter(ds => pctDay(ds) === 1).length, cm = now.getFullYear() * 12 + now.getMonth();
  const anno = `<p class="trsum"><b>${y}</b>: ${yd.length} ${yd.length === 1 ? 'giorno segnato' : 'giorni segnati'}, ${full} con tutto fatto</p><div class="yr">${MM.map((m, i) => {
    const off = y * 12 + i - cm, nd = new Date(y, i + 1, 0).getDate(), dis = off > 0 || iso(new Date(y, i + 1, 0)) < start;
    return `<button data-act="stm" data-v="${off}" data-m="${y}-${pad(i + 1)}" aria-pressed="${off === stOff}" aria-label="${cap(m)} ${y}"${dis ? ' disabled' : ''}><span>${m.slice(0, 3)}</span>${[...Array(31)].map((_, j) => {
      if (j >= nd) return '<i class="x"></i>';
      const ds = iso(new Date(y, i, j + 1)); return ds > today || ds < start ? '<i class="no"></i>' : `<i${ds === today ? ' class="td"' : ''} style="--p:${pctDay(ds).toFixed(2)}"></i>`; }).join('')}</button>`;
  }).join('')}</div><p class="hint">Ogni quadratino è un giorno: più è acceso, più abitudini hai fatto.</p>`;
  // Tempo: ore in agenda a settimana, per area
  const md = monthInfo(stOff).days.filter(d => iso(d) >= start), hr = md.map(areaHours), wks = md.length / 7;
  const tm = Object.entries(AREE).map(([k, n]) => [n, wks ? hr.reduce((s, x) => s + (x.by[k] || 0), 0) / wks : 0]).filter(x => x[1] >= .05).sort((x, z) => z[1] - x[1]);
  const tempo = tm.length ? `${hbars(tm, tm[0][1], v => (v < 10 ? d1(v) : Math.round(v)) + ' h')}<p class="hint">Ore a settimana in agenda ${am(a)}, impegni fissi compresi. Sono previste, non misurate.</p>` : '<p class="sub">Nessun impegno con un orario in questo mese.</p>';
  // Carico: abitudini nei giorni leggeri, medi e pieni (tre gruppi uguali, ultimi 90 giorni)
  const c90 = [...Array(90)].map((_, i) => addD(now, i - 90)).filter(d => iso(d) >= start).map(d => ({ h: areaHours(d).all, v: pctDay(iso(d)) })).sort((x, z) => x.h - z.h), t3 = Math.floor(c90.length / 3);
  const gr = [c90.slice(0, t3), c90.slice(t3, c90.length - t3), c90.slice(c90.length - t3)], gv = gr.map(g => avgOf(g.map(x => x.v))), gh = gr.map(g => avgOf(g.map(x => x.h))), df = Math.round((gv[2] - gv[0]) * 100);
  const carico = c90.length >= 21 && gh[2] - gh[0] >= 1 ? `<p class="trsum">${Math.abs(df) < 5 ? 'Gli impegni <b>non cambiano</b> le tue abitudini' : `Nei giorni pieni completi <b>${Math.abs(df)} punti in ${df < 0 ? 'meno' : 'più'}</b>`}</p>${hbars(['Leggeri', 'Medi', 'Pieni'].map((n, i) => [`${n}, ${Math.round(gh[i])} h`, gv[i] * 100]), 100, v => Math.round(v) + '%')}<p class="hint">Abitudini completate in base alle ore in agenda, ultimi 90 giorni.</p>` : `<p class="sub">Servono almeno 21 giorni, alcuni leggeri e altri pieni: per ora ${c90.length}.</p>`;
  return onePage('ofi ost', hero, kpis, [['Mesi', `${cap(mn(a))} e ${mn(b)} a confronto`, mesi], ['Anno', 'Il tuo anno', anno], ['Tempo', 'Dove va il tempo', tempo], ['Carico', 'Giorni leggeri e giorni pieni', carico]]);
}
function waterPage() {
  const now = new Date(), today = iso(now), w = waterOf(today), G = WATER.goal;
  // Al passo: l'obiettivo diviso in modo uniforme tra le 8 e le 22.
  const exp = Math.floor(G * Math.max(0, Math.min(1, (now.getHours() + now.getMinutes() / 60 - 8) / 14)));
  const msg = w >= G ? 'Obiettivo raggiunto' : w >= exp ? `Sei al passo, ne mancano ${G - w}` : `Per essere al passo a quest'ora: ${exp}`;
  const hero = `<section class="pcard lit whero"><div class="tank" aria-hidden="true"><i style="transform:translateY(${(100 - Math.min(1, w / G) * 100).toFixed(1)}%)"><svg viewBox="0 0 200 12" preserveAspectRatio="none"><path d="M0 6q12.5-6 25 0t25 0 25 0 25 0 25 0 25 0 25 0 25 0V12H0z"/></svg></i></div>
    <div class="wtx"><p class="num">${w}<small>/${G}</small></p><p class="wl">${litri(w)} litri su ${litri(G)}</p><p class="wm" aria-live="polite">${msg}</p>
      <div class="wtr"><button class="wbt" data-act="water" data-v="-1" aria-label="Togli un bicchiere"${w ? '' : ' disabled'}>${svg('minus')}</button><button class="wbt plus" data-act="water" data-v="1" aria-label="Aggiungi un bicchiere d'acqua">${svg('plus')}</button></div></div>
    <div class="drops" role="group" aria-label="Segna direttamente quanti bicchieri">${[...Array(G)].map((_, i) => `<button class="${i < w ? 'on' : ''}" data-act="waterset" data-v="${i + 1}" aria-label="Segna ${bicch(i + 1)}">${svg('drop')}</button>`).join('')}</div></section>`;
  // Giorni segnati: quelli senza nemmeno un bicchiere non contano (probabilmente non hai usato l'app).
  const rec = Object.keys(S.days).filter(ds => ds <= today && waterOf(ds) > 0).sort(), past = rec.filter(ds => ds < today);
  const d30 = past.filter(ds => ds >= iso(addD(now, -30))), avg = l => l.length ? l.reduce((a, ds) => a + waterOf(ds), 0) / l.length : null;
  const met = ds => waterOf(ds) >= G, m30 = avg(d30), ok30 = d30.filter(met).length;
  let run = 0, best = 0, prev = '';
  for (const ds of rec) { if (ds === today && !met(ds)) break; run = met(ds) ? (prev && daysBetween(prev, ds) === 1 ? run + 1 : 1) : 0; best = Math.max(best, run); prev = ds; }
  if (!prev || daysBetween(prev, today) > 1) run = 0;
  const gg = n => n === 1 ? 'giorno' : 'giorni';
  const kpis = [[m30 === null ? '—' : String(r1(m30)).replace('.', ','), 'media in 30 giorni'], [d30.length ? `${ok30}<small class="of">/${d30.length}</small>` : '—', 'obiettivi raggiunti'], [run, `${gg(run)} di fila, record ${best}`]];
  // Grafico principale
  const dm = d => `${d.getDate()}/${d.getMonth() + 1}`;
  let bars;
  if (waterRange === '12') bars = [...Array(12)].map((_, i) => {
    const m = addD(monday(now), (i - 11) * 7), l = [...Array(7)].map((_, j) => iso(addD(m, j))).filter(ds => ds <= today && waterOf(ds) > 0), v = avg(l);
    return { k: iso(m), v: v === null ? 0 : r1(v), x: i % 3 === 2 ? dm(m) : '', full: `Settimana del ${m.getDate()} ${MM[m.getMonth()]}`, wk: 1 };
  });
  else { const n = +waterRange; bars = [...Array(n)].map((_, i) => { const d = addD(now, i - n + 1), ds = iso(d); return { k: ds, v: waterOf(ds), x: n === 7 ? GS[d.getDay()] : (n - 1 - i) % 7 === 0 ? dm(d) : '', full: ds === today ? 'Oggi' : longDate(d) }; }); }
  const top = Math.max(G, ...bars.map(b => b.v)) * 1.04, sel = bars.find(b => b.k === waterSel) || bars[bars.length - 1], day = !sel.wk && sel.k !== today;
  const num = v => String(v).replace('.', ',');
  const wsub = x => x.v ? `${bicch(x.v)}${x.wk ? ' al giorno' : ''}, ${litri(x.v)} litri` : 'niente segnato';
  const read = `<div class="wread"><p aria-live="polite"><b>${sel.full}</b><span>${wsub(sel)}</span></p>
    ${day ? `<button class="wbt" data-act="water" data-v="-1" data-d="${sel.k}" aria-label="Togli un bicchiere a ${sel.full}"${sel.v ? '' : ' disabled'}>${svg('minus')}</button><button class="wbt" data-act="water" data-v="1" data-d="${sel.k}" aria-label="Aggiungi un bicchiere a ${sel.full}">${svg('plus')}</button>` : ''}</div>`;
  const chart = `<div class="tseg" role="group" aria-label="Periodo">${[['7', '7 giorni'], ['30', '30 giorni'], ['12', '12 sett.']].map(([k, l]) => `<button data-act="waterrange" data-v="${k}" aria-pressed="${k === waterRange}">${l}</button>`).join('')}</div>
    ${read}<div class="wc" data-key="c${waterRange}"><span class="goal" style="bottom:${(G / top * 100).toFixed(1)}%"><em>obiettivo ${G}</em></span>${bars.map(b => `<button data-act="watersel" data-k="${b.k}" data-t="${b.full}" data-s="${wsub(b)}" aria-pressed="${b === sel}" aria-label="${b.full}: ${b.v ? num(b.v) + ' bicchieri' : 'niente'}"><i class="${b.v ? '' : ' no'}" style="height:${Math.max(1.5, b.v / top * 100).toFixed(1)}%"></i></button>`).join('')}</div>
    <div class="wx" aria-hidden="true">${bars.map(b => `<span>${b.x}</span>`).join('')}</div>`;
  const last84 = past.filter(ds => ds >= iso(addD(now, -84)));
  const wd = [1, 2, 3, 4, 5, 6, 0].map(g => { const v = avg(last84.filter(ds => parse(ds).getDay() === g)); return [GS[g], v === null ? null : r1(v)]; });
  const byDay = `${last84.length >= 7 ? hbars(wd, Math.max(...wd.map(x => x[1] || 0)), num) + '<p class="hint">Media di bicchieri, ultime 12 settimane.</p>' : `<p class="sub">Servono 7 giorni segnati: per ora ${last84.length}.</p>`}`;
  const tds = rec.filter(ds => S.days[ds].h._acquao?.length), hrs = tds.slice(-30).flatMap(ds => S.days[ds].h._acquao.map(t => +t.slice(0, 2)));
  const part = f => Math.round(hrs.filter(f).length / hrs.length * 100);
  const when = `${tds.length >= 3 ? hbars([['Mattina', part(h => h < 12)], ['Pomeriggio', part(h => h >= 12 && h < 18)], ['Sera', part(h => h >= 18)]], 100, v => v + '%') + '<p class="hint">Conta l’ora in cui segni il bicchiere.</p>' : `<p class="sub">L’app ha iniziato a segnare l’ora di ogni bicchiere. Il grafico compare dopo 3 giorni: per ora ${tds.length}.</p>`}`;
  const l60 = past.filter(ds => ds >= iso(addD(now, -60))), a1 = l60.filter(met), a0 = l60.filter(ds => !met(ds)), hm = l => Math.round(l.reduce((a, ds) => a + pctDay(ds), 0) / l.length * 100);
  const link = `${a1.length >= 5 && a0.length >= 5 ? hbars([['Obiettivo sì', hm(a1)], ['Obiettivo no', hm(a0)]], 100, v => v + '%') + '<p class="hint">Abitudini completate con e senza l’obiettivo d’acqua, ultimi 60 giorni.</p>' : '<p class="sub">Confronta le abitudini nei giorni in cui bevi abbastanza e negli altri. Servono almeno 5 giorni per tipo.</p>'}`;
  return onePage('owa', hero, kpis, [['Quanto', 'Quanto bevi', chart], ['Giorni', 'In quali giorni bevi di più', byDay], ['Orari', 'Quando bevi', when], ['Abitudini', 'Acqua e abitudini', link]]);
}
function pageView(p = sheet.p, below = false) {
  const [title, fn] = PAGES[p];
  return `<div class="page" data-key="page-${p}"${below ? ' inert' : ''} role="dialog" aria-modal="true" aria-label="${title}"><header class="phd"><button class="rbtn glass" data-act="close" aria-label="Indietro">${svg('left')}</button><div class="tx"><h1>${title}</h1><p>${p === 'finp' && FL.st === 'aperto' ? `Movimenti fino al ${longDate(parse(FL.d.fine)).toLowerCase()}` : longDate(new Date())}</p></div>${p === 'habits' ? '<button class="pill phb" data-act="habman">Modifica</button>' : ''}</header>${fn()}</div>`;
}

// Contenuto dei pannelli (tappa 1: le funzioni di sempre; il nuovo aspetto arriva alla tappa 2).
function panelBody(p) {
  const d = new Date(), ds = iso(d), day = S.days[ds] || {}, h = day.h || {};
  if (p === 'ring') {
    const { parts, f, pct } = ringParts();
    return ['La tua giornata', `<div class="bigring">${ringSvg(f)}<b>${pct}<small>%</small></b></div>
      <ul class="rgl">${parts.map(x => `<li><button data-act="open" data-p="${x.p}"><span class="ic">${svg(x.icon)}</span><span class="rn">${x.n}</span><span class="num">${x.of ? `${x.a}<small>/${x.of}</small>` : '—'}</span><span class="stb"><i style="width:${x.of ? Math.min(100, x.a / x.of * 100).toFixed(0) : 0}%"></i></span></button></li>`).join('')}</ul>
      <p class="hint">Contano le abitudini, le priorità che hai scritto, le attività che finiscono oggi e l'acqua. Gli impegni fissi non contano.</p>`];
  }
  // Toglie il titolo interno dei vecchi riquadri (il titolo ora è nell'intestazione del pannello).
  const noHead = h => h.replace(/<h2>[^<]*<\/h2>/, '').replace(/^(<section class="card">)?\s*<p class="sub">[^<]*<\/p>/, '$1');
  if (p === 'agenda') return ['Agenda', `${agenda(d)}<button class="addrow" data-act="addon" data-d="${ds}">+ Aggiungi a oggi</button>`];
  if (p === 'prio') {
    const top = day.top || ['', '', ''], topd = day.topd || [false, false, false];
    const ph = ['Priorità 1', 'Priorità 2', 'Priorità 3'];
    return ['3 priorità', [0, 1, 2].map(i => `<div class="pri${topd[i] ? ' on' : ''}"><button class="chk${topd[i] ? ' on' : ''}" data-act="topd" data-i="${i}" aria-label="Priorità ${i + 1} fatta" aria-pressed="${!!topd[i]}"></button>
      <input id="pri${i}" data-act="top" data-i="${i}" value="${esc(top[i])}" placeholder="${ph[i]}" aria-label="Priorità ${i + 1}"></div>`).join('')];
  }
  if (p === 'late') return ['In sospeso', (noHead(lateCard(ds)) || '<p class="empty">Niente in sospeso: sei in pari.</p>') + undatedCard()];
  if (p === 'tomorrow') return ['Domani', `${agenda(addD(d, 1))}<button class="addrow" data-act="addon" data-d="${iso(addD(d, 1))}">+ Aggiungi a domani</button>${tomorrowCard(addD(d, 1))}`];
  if (p === 'add') {
    const v = cur(), m = addD(monday(d), weekOff * 7);
    const def = sheet && sheet.d ? sheet.d : v === 'mese' && selDay ? selDay : v === 'settimana' && weekOff ? iso(m) : ds;
    return ['Aggiungi attività', noHead(addForm(def, sheet && sheet.t))];
  }
  // --- Settimana ---
  if (p === 'whab') {
    const days = weekDays(), today = iso(new Date());
    return ['Abitudini della settimana', `<div class="scroll"><table class="grid">
      <thead><tr><th></th>${days.map(d => `<th class="${iso(d) === today ? 'td' : ''}">${GS[d.getDay()]}<small>${d.getDate()}</small></th>`).join('')}</tr></thead>
      <tbody>${habsIn(days).map(([k, l]) => `<tr><th scope="row">${esc(l)}</th>${days.map(d => {
        const dd = iso(d), on = S.days[dd]?.h?.[k];
        if (!habOn(dd, k)) return '<td class="na">–</td>';
        return `<td><button class="dotb${on ? ' on' : ''}" data-act="hab" data-d="${dd}" data-k="${esc(k)}" aria-pressed="${!!on}" aria-label="${esc(l)}, ${GG[d.getDay()]} ${d.getDate()}"></button></td>`;
      }).join('')}</tr>`).join('')}
      <tr class="pct"><th scope="row">Totale</th>${days.map(d => { const dd = iso(d); return `<td>${dd > today ? '–' : Math.round(pctDay(dd) * 100) + '%'}</td>`; }).join('')}</tr></tbody></table></div>`];
  }
  if (p === 'wdays') {
    const today = iso(new Date());
    return ['Giorni della settimana', `<section class="days">${weekDays().map(d => `<div class="day${iso(d) === today ? ' today' : ''}"><h3>${GG[d.getDay()]} <span>${d.getDate()} ${MM[d.getMonth()].slice(0, 3)}</span></h3>${agenda(d)}</div>`).join('')}</section>`];
  }
  // --- Mese ---
  if (p === 'day') {
    const sd = parse(selDay || iso(new Date()));
    return [`${GG[sd.getDay()]} ${sd.getDate()} ${MM[sd.getMonth()]}`, `${agenda(sd)}<button class="addrow" data-act="addon" data-d="${iso(sd)}">+ Aggiungi a questo giorno</button>`];
  }
  if (p === 'deadlines') {
    const { first, mk } = monthInfo(), today = iso(new Date());
    const dls = attive().filter(([, t]) => t.dl && t.date && (t.date.slice(0, 7) === mk || (monthOff === 0 && t.date >= today))).sort((a, b) => a[1].date.localeCompare(b[1].date));
    return [`Scadenze di ${MM[first.getMonth()]}${monthOff === 0 ? ' e in arrivo' : ''}`, dls.length ? '<ul class="ag">' + dls.map(([id, t]) => { const dd = parse(t.date); return `<li class="${t.done ? 'done' : ''}"><span class="tm">${dd.getDate()} ${MM[dd.getMonth()].slice(0, 3)}</span><span class="dot" style="background:var(--solid)"></span><span class="tt">${taskName(id, t.title)}</span><span class="acts"><button class="mini${t.done ? ' on' : ''}" data-act="done" data-id="${id}" aria-label="Segna come fatto">✓</button></span></li>`; }).join('') + '</ul>'
      : '<p class="empty">Nessuna scadenza. Aggiungile con + spuntando “È una scadenza”.</p>'];
  }
  if (p === 'goals') {
    const { first, mk } = monthInfo(), goals = Object.entries(S.goals).filter(([, g]) => g.month === mk);
    return [`Obiettivi di ${MM[first.getMonth()]}`, `${goals.length ? '<ul class="goals">' + goals.map(([id, g]) => `<li class="${g.done ? 'done' : ''}"><button class="chk${g.done ? ' on' : ''}" data-act="gdone" data-id="${id}" aria-label="Obiettivo raggiunto" aria-pressed="${!!g.done}"></button><span class="tt">${esc(g.title)}</span><button class="mini" data-act="gdel" data-id="${id}" aria-label="Elimina obiettivo">×</button></li>`).join('') + '</ul>' : '<p class="empty">Scegli uno o due obiettivi per questo mese, non di più.</p>'}
      <form data-form="goal" data-m="${mk}"><div class="row"><input name="title" placeholder="3 allenamenti a settimana" required aria-label="Nuovo obiettivo"><select name="area" aria-label="Area">${areaOpts('sport')}</select><button class="primary">Aggiungi</button></div></form>`];
  }
  if (p === 'soon') return ['In arrivo', soonView()];
  if (p === 'weeks') return ['Settimane in arrivo', weeksView()];
  if (p === 'fixed') return ['Orari e vacanze', orariView()];
  if (p === 'oruni') return ['Università', oruniView()];
  if (p === 'ortrain') return ['Allenamenti', ortrainView()];
  if (p === 'orrec') return [sheet.id ? 'Impegno fisso' : 'Nuovo impegno fisso', orrecView(sheet.id)];
  if (p === 'orvac') return [sheet.id ? 'Vacanza' : 'Nuova vacanza', orvacView(sheet.id)];
  if (p === 'habman') return ['Le tue abitudini', habManView()];
  if (p === 'habed') return [sheet.id ? 'Modifica abitudine' : 'Nuova abitudine', habEdView(sheet.id)];
  if (p === 'restore') return ['Ripristina backup', bkView()];
  if (p === 'fintel') return ['Finanze sul telefono', finTelView()];
  if (p === 'finup') return ['Carica estratti', finUpView()];
  if (p === 'menu') {
    const pr = pushState === 'on' ? `<section class="card"><h2>Notifiche</h2><p class="sub">Attive:</p>${pushList}<div class="row"><button class="ghost" data-act="pushtest">Invia notifica di prova</button></div></section>` : pushCard();
    const th = getTheme();
    const tema = `<section class="card"><h2>Tema</h2><div class="tseg temi" role="group" aria-label="Tema">${THEMES.map(([k, l]) =>
      `<button data-act="theme" data-v="${k}" aria-pressed="${th === k}">${l}</button>`).join('')}</div>
      </section>`;
    return ['Impostazioni', `${tema}${pr}${isDesk() && PN.open && fin.name ? `<section class="card"><h2>Finanze</h2><p class="sub">File collegato: ${esc(fin.name)}. I movimenti restano solo su questo computer.</p><div class="row"><button class="ghost" data-act="finpick">Cambia file</button><button class="ghost" data-act="finforget">Scollega</button></div></section>` : ''}<div class="foot"><button class="ghost" data-act="export">Scarica backup</button><button class="ghost" data-act="bkpick">Ripristina backup</button><button class="ghost" data-act="logout">Esci</button></div>${qLen() ? `<p class="hint">${quante(qLen(), 'modifica in attesa', 'modifiche in attesa')} di essere salvate online: tieni l’app aperta quando hai rete.</p>` : ''}<p class="hint center">Versione ${VERSION}</p>`];
  }
  return ['', ''];
}
// Le priorità di domani, per chi vuole scriverle (salvate nel giorno di domani).
function tomorrowCard(t) {
  const ds = iso(t), top = S.days[ds]?.top || ['', '', ''];
  return `<section class="card"><h2>Priorità di domani</h2>
  ${[0, 1, 2].map(i => `<div class="pri"><span class="pn">${i + 1}</span><input data-act="top" data-d="${ds}" data-i="${i}" value="${esc(top[i])}" placeholder="Facoltativa" aria-label="Priorità ${i + 1} di domani"></div>`).join('')}</section>`;
}
// Attività di giorni passati non completate.
function lateCard(today) {
  const late = lateTasks(today).sort((a, b) => lastDay(a[1]).localeCompare(lastDay(b[1])));
  if (!late.length) return '';
  return `<section class="card"><h2>In sospeso</h2><ul class="ag">${late.map(([id, t]) => { const d = parse(lastDay(t)); return `<li>
    <span class="tm">${d.getDate()} ${MM[d.getMonth()].slice(0, 3)}</span><span class="dot ${esc(t.area || 'pers')}"></span>
    <span class="tt">${t.dl ? '<span class="dl">Scadenza · </span>' : ''}${taskName(id, t.title)}</span>
    <span class="acts"><button class="mini txt" data-act="mv" data-id="${id}" data-v="0" aria-label="Sposta a oggi">A oggi</button><button class="mini txt" data-act="mv" data-id="${id}" data-v="1" aria-label="Sposta a domani">A domani</button></span></li>`; }).join('')}</ul></section>`;
}

// ---------- Livello Settimana ----------
const DOW = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
const weekDays = () => { const m = addD(monday(new Date()), weekOff * 7); return [...Array(7)].map((_, i) => addD(m, i)); };
// Percentuale abitudini su un elenco di giorni (contano solo quelli fino a oggi).
function pctOf(days) {
  const today = iso(new Date()), past = days.filter(d => iso(d) <= today);
  return past.length ? Math.round(past.reduce((s, d) => s + pctDay(iso(d)), 0) / past.length * 100) : null;
}
// Impegno principale di un giorno: un'attività tua, altrimenti un ricorrente, altrimenti l'allenamento.
function mainOf(d) {
  const all = dayPlan(d), it = all.filter(x => !x.skip && !x.uni && !x.rem), rem = all.filter(x => x.rem).map(x => x.n).join(', ');
  const pick = it.find(x => x.id && !x.done) || it.find(x => x.fx && !x.train) || it.find(x => x.train) || it.find(x => x.id);
  // Nomi brevi per gli impegni fissi ("Laboratorio di urbanistica" → "Laboratorio", "Palestra (facoltativa)" → "Palestra").
  const name = !pick ? '' : pick.id ? pick.n : pick.train ? pick.n.replace(/\s*\(.*\)$/, '') : pick.n.split(' ')[0];
  const base = pick ? name + (pick.train && pick.t ? ' ' + pick.t : '') : all.some(x => x.uni && !x.skip) ? 'Università' : '';
  return [base, rem, libero(iso(d))?.n].filter(Boolean).join(' · ') || '—';   // reminder e festa si aggiungono, non sostituiscono l'impegno
}
// Allenamenti della settimana: previsti dal piano (esclusi i saltati) e fatti secondo l'abitudine "allen".
function trainingsOf(days) {
  const today = iso(new Date());
  return days.map(d => ({ d, ds: iso(d), tr: trainOf(d) })).filter(x => x.tr && !x.tr.skip)
    .map(x => ({ ...x, done: !!S.days[x.ds]?.h?.allen, future: x.ds > today }));
}
// Reminder e scadenze da oggi in poi, in ordine.
const soon = () => { const t0 = iso(new Date()); return attive().filter(([id, t]) => t.date && t.date >= t0 && (isRem(id) || (t.dl && !t.done))).sort((a, b) => a[1].date.localeCompare(b[1].date) || (a[1].time || '').localeCompare(b[1].time || '')); };
const fraPoco = ds => { const n = daysBetween(iso(new Date()), ds); return n === 0 ? 'oggi' : n === 1 ? 'domani' : gma(ds).replace(/ \d{4}$/, ''); };
function soonView() {
  const l = soon(), gruppi = [['Questa settimana', 0], ['La prossima', 7], ['Più avanti', 14]].map(([n, k], i) => { const a = iso(addD(monday(new Date()), k)), b = i < 2 ? iso(addD(monday(new Date()), k + 6)) : '9999'; return [n, l.filter(([, t]) => t.date >= a && t.date <= b)]; });
  return l.length ? gruppi.filter(g => g[1].length).map(([n, g]) => `<section class="card"><h2>${n}</h2><ul class="ag agd">${g.slice(0, 40).map(([id, t]) => `<li><span class="tm">${fraPoco(t.date)}<small>${GS[parse(t.date).getDay()].toLowerCase()}</small></span><span class="dot ${esc(t.area || 'pers')}"></span>
    <span class="tt">${taskName(id, t.title)}<small class="why">${isRem(id) ? 'Reminder' : 'Scadenza' + (t.time ? ' alle ' + esc(t.time) : '')}</small></span><span class="acts">${isRem(id) ? svg('star', 'i star') : `<button class="mini" data-act="done" data-id="${id}" aria-label="Segna come fatto: ${esc(t.title)}">✓</button>`}</span></li>`).join('')}</ul></section>`).join('')
    : '<p class="empty">Nessun reminder e nessuna scadenza in arrivo.</p>';
}
// Le prossime 8 settimane: ore in agenda (impegni fissi compresi) e scadenze. "Solito" = valore centrale tra le 4 passate e le 8 in arrivo.
// Piena = almeno 6 ore più del solito, oppure almeno 2 scadenze.
const WK_N = 8, WK_PIU = 6;
let wkMemo = null, wkSel = '';
function weeksAhead() {
  const m0 = monday(new Date()), key = rev + iso(m0); if (wkMemo?.key === key) return wkMemo;
  const all = attive(), ore = m => [...Array(7)].reduce((s, _, j) => s + areaHours(addD(m, j)).all, 0);
  const l = [...Array(WK_N + 4)].map((_, i) => { const m = addD(m0, (i - 3) * 7); return { i: i - 3, m, k: iso(m), h: ore(m) }; });
  const base = [...l].sort((a, b) => a.h - b.h)[Math.floor(l.length / 2)].h, w = l.slice(4);
  for (const x of w) {
    const e = iso(addD(x.m, 6));
    x.tk = all.filter(([, t]) => t.date && t.date <= e && lastDay(t) >= x.k).sort((a, b) => a[1].date.localeCompare(b[1].date) || (a[1].time || '99').localeCompare(b[1].time || '99'));
    x.dl = x.tk.filter(([, t]) => t.dl && !t.done).length; x.piu = Math.round(x.h - base); x.full = x.piu >= WK_PIU || x.dl >= 2;
    x.lib = [...Array(7)].map((_, j) => iso(addD(x.m, j))).map(ds => [ds, libero(ds)?.n]).filter(y => y[1]);
  }
  return wkMemo = { key, base, l: w, top: Math.max(1, ...w.map(x => x.h)) };
}
const wkSub = x => [`${Math.round(x.h)} ore in agenda`, Math.abs(x.piu) >= 2 ? `${Math.abs(x.piu)} ${x.piu > 0 ? 'più' : 'meno'} del solito` : 'come al solito', x.dl ? quante(x.dl, 'scadenza', 'scadenze') : ''].filter(Boolean).join(', ');
const wkTit = x => weekRange(x.m) + (x.full ? ': piena' : '');
function weeksView() {
  const W = weeksAhead(), s = W.l.find(x => x.k === wkSel) || W.l.find(x => x.full) || W.l[0], g = ds => { const d = parse(ds < s.k ? s.k : ds); return `${d.getDate()} ${MM[d.getMonth()].slice(0, 3)}<small>${GS[d.getDay()].toLowerCase()}</small>`; };
  const rows = [...s.lib.map(([ds, n]) => [ds, '', `<span class="nm">${esc(n)}</span><small class="why">Festa o vacanza</small>`, 'eventi']), ...s.tk.map(([id, t]) => [t.date, t.time || '', `${t.dl ? '<span class="dl">Scadenza · </span>' : ''}${taskName(id, t.title)}<small class="why">${isRem(id) ? 'Reminder' : [t.time ? esc(t.time) + (t.end ? '–' + esc(t.end) : '') : '', AREE[t.area]].filter(Boolean).join(' · ')}</small>`, t.area || 'pers'])].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  return `<div class="wread"><p aria-live="polite"><b>${wkTit(s)}</b><span>${wkSub(s)}</span></p></div>
    <div class="wc" data-key="wk">${W.l.map(x => `<button data-act="wksel" data-k="${x.k}" aria-pressed="${x === s}" aria-label="${wkTit(x)}, ${wkSub(x)}" data-t="${wkTit(x)}" data-s="${wkSub(x)}">${x.full ? '<u></u>' : ''}<i style="height:${Math.max(1.5, x.h / W.top * 88).toFixed(1)}%"></i></button>`).join('')}</div>
    <div class="wx" aria-hidden="true">${W.l.map(x => `<span>${x.m.getDate()}/${x.m.getMonth() + 1}</span>`).join('')}</div>
    <p class="hint"><u class="fl0"></u> Piena: almeno ${WK_PIU} ore più del solito (${Math.round(W.base)}) o almeno 2 scadenze.</p>
    <section class="card" data-key="l${s.k}"><h2>Cosa c'è, oltre agli impegni fissi</h2>${rows.length ? `<ul class="ag agd">${rows.map(([ds, , h, a]) => `<li><span class="tm">${g(ds)}</span><span class="dot ${esc(a)}"></span><span class="tt">${h}</span><span></span></li>`).join('')}</ul>` : '<p class="sub">Ancora niente.</p>'}</section>
    <button class="addrow" data-act="wkgo" data-v="${s.i}">Apri questa settimana</button>`;
}
function viewSett() {
  const today = iso(new Date()), days = weekDays(), pct = pctOf(days), HAB = habsIn(days);
  // Abitudini: griglia pallini con TUTTE le abitudini; la riga dei giorni resta ferma, le abitudini scorrono
  // (si vedono 3 righe e mezza, così si capisce che sotto ce ne sono altre).
  const hg = `<div class="hgw"><div class="hg hgh"><span></span>${days.map(d => `<span class="hl1${iso(d) === today ? ' td' : ''}">${GS[d.getDay()].charAt(0)}</span>`).join('')}</div>
    <div class="hg hgb${HAB.length > 3 ? ' many' : ''}">${HAB.map(([k, l]) => `<span class="hn">${esc(shortHab(k, l))}</span>${days.map(d => { const ds = iso(d); return `<i class="pd2 ${!habOn(ds, k) ? 'na' : ds > today ? 'fut' : S.days[ds]?.h?.[k] ? 'on' : ''}"></i>`; }).join('')}`).join('')}</div></div>`;
  // Giorni: impegno principale e quanti altri ce ne sono (università e rientro contano come uno; i reminder sono già scritti).
  const more = d => { const n = dayPlan(d).filter(x => !x.skip && !x.rem && !(x.uni && x.rs == null)).length - 1; return n > 0 ? `<small>+${n}</small>` : ''; };
  const gi = `<ul class="gl">${days.map(d => { const ds = iso(d); return `<li class="${ds < today ? 'past' : ds === today ? 'td' : ''}"><b>${cap(DOW[d.getDay()])} <em>${d.getDate()}</em></b><span>${esc(mainOf(d))}</span>${more(d)}</li>`; }).join('')}</ul>`;
  // Allenamenti: fatti / previsti.
  const tr = trainingsOf(days), done = tr.filter(x => x.done).length;
  const al = `<div class="big"><b>${done}</b><span>/${tr.length}</span></div><ul class="tdots">${tr.map(x => `<li><i class="pd2 ${x.done ? 'on' : x.future ? 'fut' : ''}"></i>${GS[x.d.getDay()][0]}</li>`).join('')}</ul>`;
  // In arrivo: i prossimi reminder e scadenze. Settimane in arrivo: barre, con un segno d'oro su quelle piene.
  const sn = soon(), ar = sn.length ? `<ul class="sl">${sn.slice(0, 3).map(([id, t]) => `<li><b><strong>${fraPoco(t.date)}</strong> · ${esc(t.title)}</b></li>`).join('')}</ul>` : '<p class="small mutd" style="margin:0">Niente in arrivo.</p>';
  const W = weeksAhead(), nf = W.l.filter(x => x.full).length;
  const se = `<div class="wkb" aria-hidden="true">${W.l.map(x => `<span>${x.full ? '<u></u>' : ''}<i><s style="height:${Math.max(4, x.h / W.top * 100).toFixed(1)}%"></s></i><em>${x.m.getDate()}/${x.m.getMonth() + 1}</em></span>`).join('')}</div>`;
  return widget('a-hab', 'whab', 'habit', 'Abitudini', `<span class="meta">${pct === null ? '—' : pct + '%'}</span>`, hg)
    + widget('a-gi', 'wdays', 'cal', 'Giorni', '', gi)
    + widget('a-ar', 'soon', 'flag', 'In arrivo', '', ar)
    + widget('a-al', 'wtrain', 'dumbbell', 'Allenamenti', '', al)
    + widget('a-se', 'weeks', 'bars', 'Settimane in arrivo', `<span class="meta">${nf ? quante(nf, 'piena', 'piene') : 'nessuna piena'}</span>`, se);
}
// Attività senza data, rimaste dal vecchio elenco "Prima o poi": non se ne creano più, ma quelle che ci sono non si perdono.
const undated = () => Object.entries(S.tasks).filter(([, t]) => !t.date && !t.done).sort((a, b) => a[1].title.localeCompare(b[1].title));
function undatedCard() {
  const list = undated(); if (!list.length) return '';
  return `<section class="card"><h2>Senza data</h2><p class="hint">Vengono dal vecchio elenco “Prima o poi”. Toccane una per darle un giorno.</p><ul class="ag">${list.map(([id, t]) => `<li><span class="tm">—</span><span class="dot ${esc(t.area || 'pers')}"></span><span class="tt">${taskName(id, t.title)}</span>
    <span class="acts"><button class="mini" data-act="done" data-id="${id}" aria-label="Segna come fatto">✓</button><button class="mini" data-act="del" data-id="${id}" aria-label="Elimina">×</button></span></li>`).join('')}</ul></section>`;
}

// ---------- Livello Mese ----------
function monthInfo(off = monthOff) {
  const now = new Date(), first = new Date(now.getFullYear(), now.getMonth() + off, 1);
  const mk = first.getFullYear() + '-' + pad(first.getMonth() + 1), dim = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return { first, mk, dim, days: [...Array(dim)].map((_, i) => new Date(first.getFullYear(), first.getMonth(), i + 1)) };
}
// Segni sotto il numero nel calendario: lineette (scadenze aperte) poi pallini, al massimo MAX_MARKS e "+".
// Impegni su più giorni nel calendario: una lineetta in ogni giorno, dal primo all'ultimo.
// Ogni impegno ha una "corsia" fissa (al massimo MAX_LANES barre una sopra l'altra).
const MAX_LANES = 2;
function spanLanes(from, to) {
  const list = Object.entries(S.tasks).filter(([, t]) => t.date && lastDay(t) !== t.date && lastDay(t) >= from && t.date <= to)
    .sort((a, b) => a[1].date.localeCompare(b[1].date) || lastDay(b[1]).localeCompare(lastDay(a[1])));
  const laneEnd = [], out = [];
  for (const [id, t] of list) {
    let lane = laneEnd.findIndex(e => e < t.date);
    if (lane < 0) lane = laneEnd.length;
    laneEnd[lane] = lastDay(t);
    out.push({ id, t, lane });
  }
  return out;
}
// Lineetta arrotondata dentro la casella di ogni giorno dell'impegno (sempre nella stessa corsia).
// Le corsie sono sempre presenti (vuote = invisibili), così il numero resta alla stessa altezza in ogni casella.
const spanBars = here => `<span class="spans" aria-hidden="true">${[...Array(MAX_LANES)].map((_, l) => {
  const s = here.find(x => x.lane === l);
  return `<i class="sp${s ? (s.t.done ? ' dn' : '') : ' no'}"></i>`;
}).join('')}</span>`;
const MAX_MARKS = 4;
// Prima i reminder (cerchietto vuoto), poi le scadenze, poi gli impegni.
const dayMarks = (n, nd, nr) => `<span class="marks" aria-hidden="true">${[...Array(Math.min(n, MAX_MARKS))].map((_, i) => `<i class="mk${i < nr ? ' rm' : i < nr + nd ? ' dd' : ''}"></i>`).join('')}${n > MAX_MARKS ? '<b>+</b>' : ''}</span>`;
// Per ogni abitudine: percentuale nel mese, giorni fatti e serie più lunga (solo fino a oggi).
function habitStats(days) {
  const today = iso(new Date()), all = days.filter(d => iso(d) <= today);
  return habsIn(days).map(([k, l]) => {
    let n = 0, run = 0, best = 0; const past = all.filter(d => habOn(iso(d), k));
    for (const d of past) { if (S.days[iso(d)]?.h?.[k]) { n++; run++; best = Math.max(best, run); } else run = 0; }
    return { k, l, n, of: past.length, pct: past.length ? Math.round(n / past.length * 100) : 0, best };
  });
}
// Impegni fissi da config.js, riassunti in poche righe.
// Giorni della settimana in forma breve, da lunedì; 3+ giorni di fila diventano "gio–sab".
function daysTxt(arr) {
  const m = [...new Set(arr)].map(w => (w + 6) % 7).sort((a, b) => a - b), name = i => DOW[(i + 1) % 7], out = [];
  for (let i = 0; i < m.length;) {
    let j = i; while (j + 1 < m.length && m[j + 1] === m[j] + 1) j++;
    out.push(j - i >= 2 ? `${name(m[i])}–${name(m[j])}` : m.slice(i, j + 1).map(name).join(', '));
    i = j + 1;
  }
  return out.join(', ');
}
// Riassunto degli orari in vigore: [nome, quando, orari].
const ORD = [1, 2, 3, 4, 5, 6, 0], quando = r => r.weekdays ? (r.every > 1 ? `ogni ${r.every} sett., ` : '') + daysTxt(r.weekdays) : r.everyDays % 7 === 0 ? `ogni ${r.everyDays === 7 ? '' : r.everyDays / 7 + ' '}${DOW[parse(r.anchor).getDay()]}` : `ogni ${r.everyDays} giorni`;
const gma = s => { const d = parse(s), y = d.getFullYear(); return `${d.getDate()} ${MM[d.getMonth()].slice(0, 3)}${y === new Date().getFullYear() ? '' : ' ' + y}`; };
function perOra(list) {   // [[giorno, testo]] → giorni con lo stesso testo messi insieme
  const m = new Map(); for (const [w, t] of list) m.set(t, [...(m.get(t) || []), w]);
  return [...m].map(([t, ws]) => [daysTxt(ws), t]);
}
function fixedSummary() {
  const today = iso(new Date()), O = orari(today), out = [], u = ORD.filter(w => O.uni[w]), nome = p => p.name.replace(/\s*\(.*\)$/, '');
  if (u.length) out.push(['Università', daysTxt(u), perOra(u.map(w => [w, O.uni[w].join('–')])).map(([g, t], _, a) => a.length > 1 ? g + ' ' + t : t).join(', ')]);
  for (const r of O.rec) if (!r.to || r.to >= today) out.push([r.name, quando(r), r.t ? r.t + (r.end ? '–' + r.end : '') : '']);
  for (const n of new Set(ORD.filter(w => O.train[w]).map(w => nome(O.train[w])))) { const ws = ORD.filter(w => O.train[w] && nome(O.train[w]) === n); out.push([n, daysTxt(ws), ws.map(w => `${DOW[w]} ${O.train[w].t}`).join(', ')]); }
  return out;
}
// Feste e vacanze che devono ancora finire, in ordine: [nome, dal, al, id della vacanza].
function prossime(max) {
  const now = new Date(), today = iso(now), out = setOf('v-').filter(([, v]) => v.to >= today).map(([id, v]) => [v.name, v.from, v.to, id]);
  for (let i = 0, n = 0; i < 370 && n < max; i++) { const ds = iso(addD(now, i)), f = festa(ds); if (f) { out.push([f, ds, ds, '']); n++; } }
  return out.sort((a, b) => a[1].localeCompare(b[1]));
}
const periodo = (a, b) => a === b ? gma(a) : `${gma(a)} – ${gma(b)}`;
// Cambia una parte della settimana tipo ('uni' | 'train' | 'rec') da un certo giorno in poi. I cambi già programmati per il futuro restano.
function setOrari(sec, val, dal) {
  const today = iso(new Date()), ids = [...new Set(['o-' + dal.replace(/-/g, ''), ...setOf('o-').filter(([, v]) => v.dal > dal && v.dal <= today).map(x => x[0])])];
  const out = ids.map(k => { const d = S.settings[k]?.dal || dal, b = orari(d); return [k, setClean(k, { uni: b.uni, train: b.train, rec: b.rec, [sec]: val, dal: d }), 'settings']; });
  lastDel = ['many', out.map(([k]) => [k, S.settings[k] || null, 'settings'])];
  sheet = sheetBack(); putMany(out);
}
const riga = (icon, n, sub, p, id = '') => `<li><button data-act="orapri" data-p="${p}" data-id="${esc(id)}"><span class="ic">${svg(icon)}</span><span class="rn">${esc(n)}<small>${esc(sub)}</small></span>${svg('right')}</button></li>`;
const noTab = () => setOk ? '' : '<p class="finerr" role="alert">Per salvare qui manca un passaggio su Supabase: incolla ed esegui <b>migrazione_orari.sql</b>.</p>';
function orariView() {
  const today = iso(new Date()), O = orari(today), sum = fixedSummary(), u = sum.find(x => x[0] === 'Università' && O.uni), tr = ORD.filter(w => O.train[w]);
  const fut = setOf('o-').filter(([, v]) => v.dal > today).sort((a, b) => a[1].dal.localeCompare(b[1].dal)), vac = setOf('v-').filter(([, v]) => v.to >= today).sort((a, b) => a[1].from.localeCompare(b[1].from));
  return `${noTab()}<section class="card"><h2>Settimana tipo</h2><ul class="orl">${riga('cal', 'Università', Object.keys(O.uni).length ? `${u[1]} · ${u[2]}` : 'Nessun giorno', 'oruni')}
    ${riga('dumbbell', 'Allenamenti', tr.length ? perOra(tr.map(w => [w, O.train[w].name.replace(/\s*\(.*\)$/, '')])).map(([g, t]) => `${t} ${g}`).join(' · ') : 'Nessuno', 'ortrain')}
    ${O.rec.filter(r => !r.to || r.to >= today).map(r => riga('pin', r.name, `${quando(r)}${r.t ? ` · ${r.t}${r.end ? '–' + r.end : ''}` : ''}${r.to ? ` · fino al ${gma(r.to)}` : ''}`, 'orrec', r.id)).join('')}</ul><button class="addrow" data-act="orapri" data-p="orrec" data-id="">+ Impegno fisso</button></section>
  <section class="card"><h2>Vacanze</h2>${vac.length ? `<ul class="orl">${vac.map(([id, v]) => riga('sun', v.name, periodo(v.from, v.to) + (v.allen ? ' · senza allenamenti' : ''), 'orvac', id)).join('')}</ul>` : '<p class="sub">Nei giorni di vacanza spariscono da soli università, laboratorio e gli impegni che hai scelto di saltare.</p>'}<button class="addrow" data-act="orapri" data-p="orvac" data-id="">+ Vacanza</button></section>
  <section class="card"><h2>Prossime feste</h2><p class="sub">${prossime(4).filter(x => !x[3]).map(([n, a]) => `${esc(n)} ${GS[parse(a).getDay()].toLowerCase()} ${gma(a)}`).join(', ')}. Le feste nazionali si calcolano da sole.</p></section>
  ${fut.length ? `<section class="card"><h2>Cambi già programmati</h2><ul class="ag">${fut.map(([id, v]) => `<li><span class="tm">${gma(v.dal)}</span><span class="dot"></span><span class="tt">Nuova settimana tipo</span><span class="acts"><button class="mini" data-act="ordel" data-id="${id}" aria-label="Elimina il cambio del ${gma(v.dal)}">×</button></span></li>`).join('')}</ul></section>` : ''}
  <p class="hint">Per saltare o spostare un impegno un solo giorno usa ⋯ nell'agenda di quel giorno.</p>`;
}
const fine = (x = '') => `<div class="row end">${x}<button type="button" class="ghost" data-act="close">Annulla</button><button class="primary"${setOk ? '' : ' disabled'}>Salva</button></div></form>`;
const daQuando = () => `<div class="row"><label class="tl">Vale dal<input type="date" name="dal" value="${iso(new Date())}" required aria-label="Da quando vale il cambio"></label></div><p class="hint">I giorni prima di questa data restano com'erano.</p>`;
function oruniView() {
  const O = orari(iso(new Date()));
  return `${noTab()}<form data-form="oruni"><p class="sub">Lascia vuoti i giorni in cui non vai.</p><div class="ort">${ORD.map(w => `<b>${GS[w]}</b><input type="time" name="s${w}" value="${esc(O.uni[w]?.[0] || '')}" aria-label="${GG[w]}, arrivo"><input type="time" name="e${w}" value="${esc(O.uni[w]?.[1] || '')}" aria-label="${GG[w]}, uscita"><button type="button" class="mini" data-act="orclr" data-w="${w}" aria-label="Svuota ${GG[w]}">×</button>`).join('')}</div>${daQuando()}${fine()}`;
}
function ortrainView() {
  const O = orari(iso(new Date()));
  return `${noTab()}<form data-form="ortrain"><p class="sub">Lascia vuoti i giorni di riposo.</p><div class="ort tr">${ORD.map(w => `<b>${GS[w]}</b><input name="n${w}" maxlength="60" value="${esc(O.train[w]?.name || '')}" placeholder="Riposo" aria-label="${GG[w]}, allenamento"><input type="time" name="s${w}" value="${esc(O.train[w]?.t || '')}" aria-label="${GG[w]}, ora"><button type="button" class="mini" data-act="orclr" data-w="${w}" aria-label="Svuota ${GG[w]}">×</button>`).join('')}</div>${daQuando()}${fine()}`;
}
function orrecView(id) {
  const today = iso(new Date()), r = orari(today).rec.find(x => x.id === id) || { name: '', area: 'pers', t: '', off: true, weekdays: [new Date().getDay()] }, wd = r.weekdays || [parse(r.anchor).getDay()], n = r.weekdays ? r.every || 1 : r.everyDays / 7;
  return `${noTab()}<form data-form="orrec" data-id="${esc(id)}"><div class="row"><input name="name" maxlength="80" value="${esc(r.name)}" placeholder="Corso di inglese" required aria-label="Nome"></div>
    <div class="ripd" role="group" aria-label="Giorni della settimana">${ORD.map(g => `<label><input type="checkbox" name="wd" value="${g}"${wd.includes(g) ? ' checked' : ''} aria-label="${GG[g]}"><span>${GG[g][0]}</span></label>`).join('')}</div>
    <div class="row"><label class="tl">Dalle<input type="time" name="t" value="${esc(r.t || '')}" aria-label="Ora di inizio"></label><label class="tl">alle<input type="time" name="end" value="${esc(r.end || (r.t && r.dur ? toHM(toMin(r.t) + r.dur) : ''))}" aria-label="Ora di fine"></label></div>
    <div class="row"><label class="tl">Ogni<input type="number" name="n" min="1" max="30" value="${n}" inputmode="numeric" aria-label="Ogni quante settimane">sett.</label><select name="area" aria-label="Area">${areaOpts(r.area || 'pers')}</select></div>
    <div class="row"><label class="tl">Dal<input type="date" name="from" value="${esc(r.from || r.anchor || today)}" required aria-label="Primo giorno"></label></div>
    <div class="row"><label class="tl">Fino al<input type="date" name="to" value="${esc(r.to || '')}" aria-label="Ultimo giorno (facoltativo)"></label></div>
    <label class="cb"><input type="checkbox" name="off"${r.off ? ' checked' : ''}> Salta festività e vacanze</label>
    <label class="cb"><input type="checkbox" name="move"${r.move ? ' checked' : ''}> Se si sovrappone a un impegno, spostalo</label>
    ${fine(id ? `<button type="button" class="ghost" data-act="orrecdel" data-id="${esc(id)}">Elimina</button>` : '')}`;
}
function orvacView(id) {
  const v = S.settings[id] || { name: '', from: '', to: '', allen: false };
  return `${noTab()}<form data-form="orvac" data-id="${esc(id)}"><input name="name" maxlength="80" value="${esc(v.name)}" placeholder="Vacanze di Natale" required aria-label="Nome della vacanza">
    <div class="row"><label class="tl">Dal<input type="date" name="from" value="${esc(v.from)}" required aria-label="Primo giorno"></label></div>
    <div class="row"><label class="tl">Fino al<input type="date" name="to" value="${esc(v.to)}" required aria-label="Ultimo giorno"></label></div>
    <label class="cb"><input type="checkbox" name="allen"${v.allen ? ' checked' : ''}> Sospendi anche gli allenamenti</label>
    ${fine(id ? `<button type="button" class="ghost" data-act="ordel" data-id="${esc(id)}">Elimina</button>` : '')}`;
}
// ---------- Aggiungere, cambiare, eliminare le abitudini ----------
// Si aprono da "Modifica" nella schermata Abitudini. "allen" è legata al piano degli allenamenti: si rinomina ma non si elimina.
const HAB_MAX = 12;
const habRow = (h, x) => ['a-' + h.k, { name: h.name, short: h.short || '', ord: h.ord, on: h.on, ...x }, 'settings'];
function habSave(list) { lastDel = ['many', list.map(([id]) => [id, S.settings[id] || null, 'settings'])]; putMany(list); }
const habSpan = h => { const [a, b] = h.on[h.on.length - 1]; return b ? `${a ? gma(a) + ' – ' : 'fino al '}${gma(b)}` : a ? 'dal ' + gma(a) : ''; };
function habManView() {
  const today = iso(new Date()), l = habAll().filter(h => attivaIl(h, today)), old = habAll().filter(h => !attivaIl(h, today));
  return `${noTab()}<section class="card"><ul class="orl habl">${l.map((h, i) => `<li><button data-act="habed" data-id="${esc(h.k)}" aria-label="Modifica: ${esc(h.name)}"><span class="rn">${esc(h.name)}<small>${h.k === 'allen' ? 'Collegata al piano degli allenamenti' : [esc(shortHab(h.k, h.name)), habSpan(h)].filter(Boolean).join(' · ')}</small></span></button>
    <button class="hmv" data-act="habmove" data-id="${esc(h.k)}" data-v="-1" aria-label="Sposta su: ${esc(h.name)}"${i && setOk ? '' : ' disabled'}>${svg('right')}</button><button class="hmv dn" data-act="habmove" data-id="${esc(h.k)}" data-v="1" aria-label="Sposta giù: ${esc(h.name)}"${i < l.length - 1 && setOk ? '' : ' disabled'}>${svg('right')}</button></li>`).join('')}</ul>
    ${l.length < HAB_MAX ? '<button class="addrow" data-act="habed" data-id="">+ Nuova abitudine</button>' : `<p class="hint">Sono già ${HAB_MAX}: per aggiungerne una, eliminane un’altra.</p>`}</section>
  ${old.length ? `<section class="card"><h2>Eliminate</h2><ul class="orl habl">${old.map(h => `<li><span class="rn">${esc(h.name)}<small>${habSpan(h)}</small></span><button class="ghost" data-act="habre" data-id="${esc(h.k)}"${setOk && l.length < HAB_MAX ? '' : ' disabled'} aria-label="Riattiva: ${esc(h.name)}">Riattiva</button></li>`).join('')}</ul><p class="hint">Restano nelle statistiche dei mesi in cui c’erano.</p></section>` : ''}`;
}
function habEdView(k) {
  const h = habOf(k) || { name: '', short: '' };
  return `${noTab()}<form data-form="habed" data-id="${esc(k || '')}"><label class="hfl">Nome<input name="name" maxlength="40" value="${esc(h.name)}" placeholder="Leggere 10 pagine" required autocomplete="off"></label>
    <label class="hfl">Nome breve, sotto il cerchio<input name="short" maxlength="${SHORT_MAX}" value="${esc(h.short || '')}" placeholder="${esc(h.name ? shortHab(k, h.name) : 'Leggere')}" autocomplete="off"></label>
    <p class="hint">${!k ? 'I suoi grafici si creano da soli e contano da oggi: i giorni passati non si abbassano.' : k === 'allen' ? 'Puoi cambiarle nome, ma non eliminarla: serve alle statistiche degli allenamenti.' : 'Cambia solo il nome. Se diventa un’abitudine diversa, creane una nuova: così lo storico non si mescola.'}</p>
    ${fine(k && k !== 'allen' ? `<button type="button" class="ghost" data-act="habdel" data-id="${esc(k)}"${setOk ? '' : ' disabled'}>Elimina</button>` : '')}`;
}
function habSubmit(f, fd) {
  const k = f.dataset.id, name = String(fd.get('name') || '').trim().replace(/\s+/g, ' '), short = String(fd.get('short') || '').trim(), today = iso(new Date());
  if (!setOk) return;
  if (!name) return flash('Scrivi un nome');
  const eq = habAll().find(h => h.k !== k && h.name.toLowerCase() === name.toLowerCase());
  if (eq) return flash(attivaIl(eq, today) ? 'C’è già un’abitudine con questo nome' : 'È tra quelle eliminate: puoi riattivarla', false, 3500);
  if (k) { const h = habOf(k); if (!h) return; sheet = sheetBack(); habSave([habRow(h, { name, short })]); return flash('Abitudine aggiornata', true); }
  if (habs(today).length >= HAB_MAX) return flash(`Puoi averne al massimo ${HAB_MAX}`);
  const id = 'x' + uid();
  // Si torna nella schermata con la nuova abitudine già scelta: i suoi grafici ci sono e si riempiono giorno per giorno.
  habSel = id; habDay = habWeek = ''; pgTab = 0; sheet = { kind: 'page', p: 'habits' };
  habSave([habRow({ k: id, name, short, ord: Math.min(999, Math.max(-1, ...habAll().map(h => h.ord)) + 1), on: [[today, null]] })]);
  flash('Abitudine aggiunta', true);
}
function habDelete(k) {
  const h = habOf(k), today = iso(new Date()); if (!h || k === 'allen' || !attivaIl(h, today)) return;
  const on = h.on.slice(0, -1), [a] = h.on[h.on.length - 1];
  if (a !== today) on.push([a, iso(addD(new Date(), -1))]);   // creata (o riattivata) oggi: quel periodo sparisce del tutto
  if (habSel === k) habSel = '';
  sheet = sheetBack(); habSave([on.length ? habRow(h, { on }) : ['a-' + k, null, 'settings']]);
  flash('Eliminata, lo storico resta', true, 6000);
}
function habRevive(k) {
  const h = habOf(k), today = iso(new Date()); if (!h || attivaIl(h, today) || habs(today).length >= HAB_MAX) return;
  const [a, b] = h.on[h.on.length - 1], ieri = b === iso(addD(new Date(), -1));   // eliminata oggi: il periodo continua senza buchi
  habSave([habRow(h, { on: ieri ? [...h.on.slice(0, -1), [a, null]] : [...h.on, [today, null]] })]); flash('Riattivata da oggi', true);
}
function habMove(k, v) {
  const today = iso(new Date()), l = habAll().filter(h => attivaIl(h, today)), i = l.findIndex(h => h.k === k), j = i + v; if (i < 0 || !l[j]) return;
  [l[i], l[j]] = [l[j], l[i]];
  habSave(l.map((h, n) => [h, n]).filter(([h, n]) => h.ord !== n).map(([h, n]) => habRow(h, { ord: n })));
}
// Salvataggio dei moduli qui sopra; se qualcosa non torna lo dice e il pannello resta aperto.
function orariSubmit(f, fd) {
  const v = n => String(fd.get(n) || '').trim(), k = f.dataset.form, id = f.dataset.id, today = iso(new Date()), ok = 'Orari aggiornati';
  if (!setOk) return;
  if (k === 'oruni' || k === 'ortrain') {
    const val = {}, prima = orari(today).train;
    for (const w of ORD) {
      const s = v('s' + w), x = v((k === 'oruni' ? 'e' : 'n') + w);
      if (!s && !x) continue;
      if (!s || (k === 'oruni' && !x)) return flash(`${GG[w]}: manca ${k === 'oruni' ? 'un orario' : 'l’ora'}`);
      if (k === 'oruni') { if (x <= s) return flash(`${GG[w]}: l’uscita deve venire dopo l’arrivo`); val[w] = [s, x]; }
      else val[w] = { ...(prima[w] || {}), name: x || 'Allenamento', t: s };
    }
    if (!isDay(v('dal'))) return flash('Scegli da quando vale');
    setOrari(k === 'oruni' ? 'uni' : 'train', val, v('dal')); return flash(ok, true);
  }
  const from = v('from'), to = v('to');
  if (!v('name')) return flash('Scrivi un nome');
  if (!isDay(from) || (to && !isDay(to))) return flash('Controlla le date');
  if (to && to < from) return flash('L’ultimo giorno deve venire dopo il primo');
  if (k === 'orvac') {
    const nid = id || 'v-' + uid(); lastDel = ['many', [[nid, S.settings[nid] || null, 'settings']]];
    sheet = sheetBack(); putMany([[nid, { name: v('name'), from, to: to || from, allen: !!fd.get('allen') }, 'settings']]); return flash('Vacanza salvata', true);
  }
  const wd = fd.getAll('wd').map(Number), n = Math.round(+v('n')), t = v('t'), end = v('end'), list = orari(today).rec, old = list.find(r => r.id === id);
  if (!wd.length) return flash('Scegli almeno un giorno');
  if (!(n >= 1 && n <= 30)) return flash('Scrivi un numero di settimane da 1 a 30');
  if (end && (!t || end <= t)) return flash('L’ora di fine deve essere dopo quella di inizio');
  const r = { id: old ? old.id : uid(), name: v('name'), area: v('area'), t, end, from, to: to || null, move: !!fd.get('move'), off: !!fd.get('off'), weekdays: wd, ...(n > 1 ? { every: n, anchor: from } : {}) };
  setOrari('rec', old ? list.map(x => x === old ? r : x) : [...list, r], today); flash(ok, true);
}

// Griglia di un mese (off = mesi da oggi). Nel widget ce ne sono tre affiancate (precedente, attuale,
// successivo) così, trascinando col dito, il mese vicino entra mentre l'attuale esce.
function calGrid(off, hidden) {
  const today = iso(new Date()), { first, dim } = monthInfo(off);
  const start = monday(first), weeks = Math.ceil((((first.getDay() + 6) % 7) + dim) / 7);
  const byDay = {};
  // Impegni di un giorno: pallini sotto il numero. Quelli su più giorni diventano barre (spanLanes).
  for (const [id, t] of attive()) if (t.date && lastDay(t) === t.date) (byDay[t.date] = byDay[t.date] || []).push({ ...t, rem: isRem(id) });
  const spans = spanLanes(iso(start), iso(addD(start, weeks * 7 - 1)));
  // Calendario: più blu = più abitudini; oggi con il bordo d'oro; segni e barre per le attività inserite.
  const cells = [...Array(weeks * 7)].map((_, i) => {
    const d = addD(start, i), ds = iso(d), inm = d.getMonth() === first.getMonth(), p = inm && ds <= today ? pctDay(ds) : 0;
    const list = inm ? byDay[ds] || [] : [], nd = list.filter(t => t.dl && !t.done).length;
    const rems = list.filter(t => t.rem), nt = list.length - rems.length;
    const here = spans.filter(s => onDay(s.t, ds));
    const label = `${d.getDate()} ${MM[d.getMonth()]}${nt ? `, ${impegni(nt)}` : ''}${rems.map(t => `, reminder: ${t.title}`).join('')}${nd ? `, ${nd === 1 ? '1 scadenza' : nd + ' scadenze'}` : ''}`
      + here.map(s => `, ${s.t.title} (giorno ${daysBetween(s.t.date, ds) + 1} di ${daysBetween(s.t.date, lastDay(s.t)) + 1})`).join('');
    return `<button class="cc${inm ? '' : ' out'}${ds === today ? ' td' : ''}" style="--p:${p.toFixed(2)}" data-act="day" data-d="${ds}" aria-label="${esc(label)}">${d.getDate()}${dayMarks(list.length, nd, rems.length)}${spanBars(here)}</button>`;
  }).join('');
  return `<div class="calw" style="--wk:${weeks}"${hidden ? ' inert aria-hidden="true"' : ''}>${['L', 'M', 'M', 'G', 'V', 'S', 'D'].map(x => `<span class="wd2">${x}</span>`).join('')}${cells}</div>`;
}
function viewMese() {
  const today = iso(new Date()), { mk, days } = monthInfo(), pct = pctOf(days);
  const cal = `<div class="calpager"><div class="trk" style="transform:translateX(-100%)">${[-1, 0, 1].map(o => calGrid(monthOff + o, o !== 0)).join('')}</div></div>
    <p class="cleg small faint"><span>${{ red: 'Più rosso', black: 'Più chiaro' }[getTheme()] || 'Più blu'} = più abitudini</span><span><i class="mk"></i>impegno</span><span><i class="mk dd"></i>scadenza</span><span><i class="mk rm"></i>reminder</span><span><i class="mk sp-leg"></i>più giorni</span></p>`;
  // Scadenze.
  // Nel mese corrente anche le prossime scadenze in arrivo (es. all'inizio del mese dopo).
  const open = attive().filter(([, t]) => t.dl && t.date && !t.done && (t.date.slice(0, 7) === mk || (monthOff === 0 && t.date >= today))).sort((a, b) => a[1].date.localeCompare(b[1].date));
  const next = open.filter(([, t]) => t.date >= today).concat(open.filter(([, t]) => t.date < today));
  const sc = next.length ? `<ul class="sl">${next.slice(0, 2).map(([, t]) => { const d = parse(t.date); return `<li><b><strong>${d.getDate()} ${MM[d.getMonth()].slice(0, 3)}</strong> · ${esc(t.title)}</b></li>`; }).join('')}</ul>`
    : '<p class="small mutd" style="margin:0">Nessuna scadenza.</p>';
  // Obiettivi spuntabili.
  const goals = Object.entries(S.goals).filter(([, g]) => g.month === mk), gd = goals.filter(([, g]) => g.done).length;
  const ob = goals.length ? `<ul class="pl">${goals.map(([id, g]) => `<li class="${g.done ? 'done' : ''}"><button class="cbx${g.done ? ' on' : ''}" data-act="gdone" data-id="${id}" aria-pressed="${!!g.done}" aria-label="Raggiunto: ${esc(g.title)}"></button><span class="x">${esc(g.title)}</span></li>`).join('')}</ul>`
    : '<p class="small mutd" style="margin:0">Scegli 1 o 2 obiettivi.</p>';
  // Statistiche: barre per abitudine.
  const st = habitStats(days);
  const bars = `<div class="bars">${st.map(s => `<div class="bar"><i style="height:${Math.max(4, s.pct)}%"></i><span>${esc(shortHab(s.k, s.l).slice(0, 2))}</span></div>`).join('')}</div>`;
  // Orari e vacanze: la prossima pausa, poi gli impegni fissi.
  const OT = orari(today).train, tn = ORD.filter(w => OT[w]).map(w => OT[w].name.replace(/\s*\(.*\)$/, '')), pr = prossime(1)[0], fx = `<ul class="fl">${pr ? `<li>${pr[1] < today ? `${esc(pr[0])} fino al ${gma(pr[2])}` : `${gma(pr[1]).replace(/ \d{4}$/, '')} · ${esc(pr[0])}`}</li>` : ''}${fixedSummary().slice(0, -[...new Set(tn)].length || undefined).slice(0, 3).map(([n, w]) => `<li>${esc(n.split(' ')[0])} · ${esc(w)}</li>`).join('')}${tn.length ? `<li>Allenamenti · ${daysTxt(ORD.filter(w => OT[w]))}</li>` : ''}</ul>`;
  return widget('a-cal', 'day', 'cal', 'Calendario', `<span class="meta">abitudini ${pct === null ? '—' : pct + '%'}</span>`, cal)
    + widget('a-sc', 'deadlines', 'flag', 'Scadenze', badge(open.length), sc)
    + widget('a-ob', 'goals', 'target', 'Obiettivi', goals.length ? `<span class="meta">${gd} di ${goals.length}</span>` : '', ob)
    + widget('a-st', 'stats', 'bars', 'Statistiche', '', bars)
    + widget('a-fx', 'fixed', 'sun', 'Orari e vacanze', '', fx);
}

// Icona e riga di riepilogo di ogni pannello.
const PANEL_ICON = { finup: 'fin', fintel: 'fin', ring: 'target', habits: 'habit', agenda: 'clock', prio: 'list', late: 'hourglass', tomorrow: 'moon', add: 'plus', menu: 'more',
  whab: 'habit', wdays: 'cal', wtrain: 'dumbbell', day: 'cal', deadlines: 'flag', goals: 'target', stats: 'bars', soon: 'flag', weeks: 'bars', fixed: 'sun', oruni: 'cal', ortrain: 'dumbbell', orrec: 'pin', orvac: 'sun', habman: 'habit', habed: 'habit' };
const longDate = d => `${GG[d.getDay()]} ${d.getDate()} ${MM[d.getMonth()]}`;
const impegni = n => n === 1 ? '1 impegno' : `${n} impegni`;
// "2 impegni · 1 reminder": i reminder non contano come impegni.
function dayCount(d) {
  const it = dayPlan(d), r = it.filter(x => x.rem).length;
  const lib = libero(iso(d));
  return (lib ? lib.n + ' · ' : '') + impegni(it.length - r) + (r ? ` · ${r} reminder` : '');
}
function panelSub(p) {
  const d = new Date(), ds = iso(d), days = weekDays(), { first, mk } = monthInfo();
  switch (p) {
    case 'ring': return longDate(d);
    case 'agenda': return `${longDate(d)} · ${dayCount(d)}`;
    case 'prio': return longDate(d);
    case 'late': { const n = lateTasks(ds).length; return n ? `${n} da recuperare` : 'Tutto in pari'; }
    case 'tomorrow': { const lib = libero(iso(addD(d, 1))); return longDate(addD(d, 1)) + (lib ? ' · ' + lib.n : ''); }
    case 'whab': { const pc = pctOf(days); return `${weekRange(days[0])}${pc === null ? '' : ' · ' + pc + '%'}`; }
    case 'wdays': return weekRange(days[0]);
    case 'day': { const sd = parse(selDay || ds); return dayCount(sd); }
    case 'deadlines': return cap(MM[first.getMonth()]) + ' ' + first.getFullYear();
    case 'goals': { const g = Object.values(S.goals).filter(x => x.month === mk); return g.length ? `${g.filter(x => x.done).length} di ${g.length} raggiunti` : cap(MM[first.getMonth()]); }
    case 'soon': return 'Reminder e scadenze';
    case 'weeks': return `Le prossime ${WK_N}, da lunedì`;
    case 'fixed': return 'Università, allenamenti, feste';
    case 'oruni': case 'ortrain': return 'Settimana tipo';
    case 'orrec': return 'Ogni settimana, o ogni tante';
    case 'habman': return `${habs().length} attive, al massimo ${HAB_MAX}`;
    case 'habed': return sheet.id ? 'Lo storico resta com’è' : 'Conta da oggi';
    case 'orvac': return 'Dal primo all’ultimo giorno';
    case 'menu': return 'Versione ' + VERSION;
    case 'fintel': return 'Solo da guardare, protette da password';
    case 'finup': return 'Revolut, Trade Republic e Tickmill';
    default: return '';
  }
}
function openSheet(s) {
  if (s.kind === 'panel' && PAGES[s.p]) { s = { kind: 'page', p: s.p }; waterSel = ''; waterRange = '7'; habSel = habDay = habWeek = trWeek = trDay = ''; pgTab = 0; stOff = Math.min(0, monthOff); }
  if (sheet?.kind === 'page' && s.kind !== 'page') s.back = sheet.p;
  sheet = s; render(true);
  if (s.kind === 'page') app.querySelector('.page [data-act=close]')?.focus({ preventScroll: true });
}
// Un pannello aperto sopra una schermata intera, chiudendosi, torna a quella schermata.
const sheetBack = () => sheet?.from ? { kind: 'panel', p: sheet.from, ...(sheet.back ? { back: sheet.back } : {}) } : sheet?.back ? { kind: 'page', p: sheet.back } : null;
// Schermata intera: esce verso destra e la pagina sotto torna al suo posto.
const PAGE_MS = 340;
let leaving = false;
function closePage(ms = PAGE_MS) {
  const pg = app.querySelector('.page'), sh = app.querySelector('.shell'), p = sheet.p;
  const end = () => { leaving = false; render(true); if (!sheet && !app.contains(document.activeElement)) app.querySelector(`.w[data-p="${p}"]`)?.focus({ preventScroll: true }); };
  if (!pg || !ms || REDUCE.matches) { sheet = null; return end(); }
  if (pg.dataset.out) return;
  pg.dataset.out = '1'; pg.inert = true; pg.style.pointerEvents = 'none'; leaving = true; sheet = null;
  if (sh) { sh.inert = false; sh.classList.remove('under'); }
  pg.style.animation = 'none'; pg.style.transition = `transform ${ms}ms ${EASE}`; pg.style.transform = 'translateX(100%)';
  if (sh) { sh.style.transition = `transform ${ms}ms ${EASE}`; sh.style.transform = 'none'; }
  setTimeout(() => { if (pg.isConnected && pg.dataset.out) end(); else { leaving = false; settle(); } }, ms);   // riaperta nel frattempo: resta aperta
}
// Chiude il pannello con l'animazione di discesa (subito se "Riduci movimento" è attivo).
function closeSheet() {
  if (sheet?.kind === 'page') return closePage();
  const ov = app.querySelector('.ov'), sh = ov && ov.querySelector('.sheet');
  if (!sh || matchMedia('(prefers-reduced-motion: reduce)').matches) { sheet = sheetBack(); render(true); return; }
  // Sul computer il pannello è laterale ed esce verso destra.
  ov.classList.add('leaving'); sh.style.transition = 'transform .22s ease-in'; sh.style.transform = isDesk() ? 'translateX(105%)' : 'translateY(105%)';
  setTimeout(() => { if (ov.isConnected) { sheet = sheetBack(); render(true); } }, 220);
}
// Il pannello si apre sotto il selettore dei livelli, che resta visibile.
function sheetTop() { const s = document.querySelector('.seg'); return s ? Math.round(s.getBoundingClientRect().bottom + 8) : 0; }
const sheetHead = (icon, title, sub) => `<div class="grab" aria-hidden="true"></div><div class="shh">${icon ? `<span class="ic">${svg(icon)}</span>` : ''}<div class="tx"><h2>${esc(title)}</h2>${sub ? `<p>${esc(sub)}</p>` : ''}</div>
  <button class="rbtn glass x" data-act="close" aria-label="Chiudi">${svg('x')}</button></div>`;

// Pannello che si apre dal basso (widget, +, ⋯, modifica attività, opzioni impegni fissi).
function sheetView() {
  if (!sheet) return '';
  if (sheet.kind === 'page') return pageView();
  let body = '', label = '';
  if (sheet.kind === 'panel') {
    const [title, html] = panelBody(sheet.p);
    label = title;
    body = sheetHead(PANEL_ICON[sheet.p], title, panelSub(sheet.p)) + html;
  }
  if (sheet.kind === 'task') {
    const t = S.tasks[sheet.id]; if (!t) { sheet = null; return ''; }
    label = 'Modifica attività';
    const sr = serie(sheet.id), si = sr.findIndex(x => x[0] === sheet.id), nx = sr.length - si;
    body = sheetHead('list', 'Modifica attività', !t.date ? 'Senza data' : lastDay(t) !== t.date ? `Dal ${parse(t.date).getDate()} ${MM[parse(t.date).getMonth()].slice(0, 3)} al ${parse(lastDay(t)).getDate()} ${MM[parse(lastDay(t)).getMonth()].slice(0, 3)}` : longDate(parse(t.date)) + (sr.length > 1 && si >= 0 ? ` · si ripete, ${si + 1} di ${sr.length}` : '')) + `<form data-form="edit" data-id="${sheet.id}">
    <input name="title" value="${esc(t.title)}" required aria-label="Attività">
    <div class="row"><input type="date" name="date" value="${esc(t.date || '')}" aria-label="Giorno"><select class="norem" name="area" aria-label="Area">${areaOpts(t.area || 'pers')}</select></div>
    ${remBox(isRem(sheet.id))}
    <div class="row norem"><label class="tl">Fino al<input type="date" name="enddate" value="${esc(lastDay(t) !== t.date ? t.endDate : '')}" aria-label="Fino al (facoltativo, per impegni di più giorni)"></label></div>
    <div class="row norem"><label class="tl">Dalle<input type="time" name="time" value="${esc(t.time || '')}" aria-label="Ora di inizio"></label><label class="tl">alle<input type="time" name="end" value="${esc(t.end || '')}" aria-label="Ora di fine"></label></div>
    <label class="cb norem"><input type="checkbox" name="dl"${t.dl ? ' checked' : ''}> È una scadenza (esame, consegna)</label>
    <p class="hint norem">Più giorni: “Fino al” è l'ultimo giorno; “Dalle” vale per il primo, “alle” per l'ultimo.</p>
    ${si >= 0 && nx > 1 ? `<div class="row"><label class="tl">Cambia<select name="scope" aria-label="A quali ripetizioni applicare la modifica"><option value="una">solo questa volta</option><option value="poi">questa e le successive (${nx})</option></select></label></div>` : ''}
    ${si >= 0 && sr.length > 1 && !isRem(sheet.id) ? `<label class="cb norem"><input type="checkbox" name="ripoff"${saltaFeste(sheet.id) ? ' checked' : ''}> Salta festività e vacanze (tutte le volte)</label>` : ''}
    <div class="row end">${sr.length > 1 && si >= 0 ? `<button type="button" class="ghost" data-act="del" data-id="${sheet.id}">Elimina…</button>` : ''}<button type="button" class="ghost" data-act="close">Annulla</button><button class="primary">Salva</button></div></form>`;
  }
  if (sheet.kind === 'rip') {   // eliminare un impegno che si ripete
    const t = S.tasks[sheet.id], sr = serie(sheet.id), si = sr.findIndex(x => x[0] === sheet.id); if (!t || si < 0) { sheet = null; return ''; }
    const nx = sr.length - si, bt = (v, x) => `<button class="ghost" data-act="ripdel" data-id="${sheet.id}" data-v="${v}">${x}</button>`;
    label = 'Elimina impegno che si ripete';
    body = sheetHead('repeat', t.title, `${longDate(parse(t.date))} · ${si + 1} di ${sr.length}`) + `<div class="ripx"><p class="sub">Cosa vuoi eliminare?</p>${bt('una', 'Solo questa volta')}${nx > 1 && si ? bt('poi', `Questa e le successive (${nx})`) : ''}${bt('tutte', `Tutte, anche quelle passate (${sr.length})`)}<button class="primary" data-act="close">Non eliminare</button></div>`;
  }
  if (sheet.kind === 'fx') {
    const d = parse(sheet.ds), x = fixed(d).find(f => f.k === sheet.k); if (!x) { sheet = null; return ''; }
    const when = sheet.ds === iso(new Date()) ? 'oggi' : GG[d.getDay()].toLowerCase() + ' ' + d.getDate();
    label = x.n;
    body = sheetHead(x.train ? 'dumbbell' : 'pin', x.n, `${longDate(d)} · di solito alle ${x.t0}`) + `<form data-form="fxtime" data-d="${sheet.ds}" data-k="${esc(sheet.k)}">
    <div class="row"><button type="button" class="ghost" data-act="fxskip">Salta solo ${when}</button></div>
    ${x.uni ? '' : `<div class="row"><label class="tl">Nuovo orario<input type="time" name="t" value="${esc(x.skip ? x.t0 : x.t)}" required></label><button class="primary">Sposta solo ${when}</button></div>`}
    ${x.ov ? '<div class="row"><button type="button" class="ghost" data-act="fxreset">Ripristina come al solito</button></div>' : ''}
    <div class="row end"><button type="button" class="ghost" data-act="close">Annulla</button></div></form>`;
  }
  const anim = ' anim';   // il nodo resta lo stesso (vedi morph): l'animazione parte solo quando il pannello nasce
  const key = [sheet.kind, sheet.p, sheet.id, sheet.k, sheet.d || sheet.ds, sheet.t].join('|');
  return `${sheet.back ? pageView(sheet.back, true) : ''}<div class="ov${anim}${sheet.back ? ' over' : ''}" data-key="${esc(key)}" data-act="close" style="top:${sheet.back ? 0 : sheetTop()}px"><div class="sheet${anim}" role="dialog" aria-modal="true" aria-label="${esc(label)}">${body}</div></div>`;
}

function viewLogin() {
  const notSet = !C.supabaseUrl || C.supabaseUrl.startsWith('INCOLLA');
  if (notSet) return `<section class="login"><h1>Quasi pronto</h1><p class="sub">Apri <b>config.js</b> e incolla URL e chiave del tuo progetto Supabase. Poi ricarica la pagina.</p></section>`;
  return `<section class="login"><p class="kick">La mia agenda</p><h1>${signup ? 'Crea il tuo account' : 'Accedi'}</h1>
  <form data-form="login"><input type="email" name="email" placeholder="nome@esempio.it" autocomplete="email" required aria-label="Email">
  <input type="password" name="pw" placeholder="Password" autocomplete="${signup ? 'new-password' : 'current-password'}" minlength="6" required aria-label="Password">
  <p class="err" id="lerr"></p><button class="primary">${signup ? 'Crea account' : 'Accedi'}</button></form>
  <button class="alt" data-act="swap">${signup ? 'Ho già un account' : 'Prima volta? Crea l’account'}</button></section>`;
}

const VIEWS = { oggi: viewGiorno, settimana: viewSett, mese: viewMese };
const LEVELS = ['oggi', 'settimana', 'mese'], LEVEL_NAME = { oggi: 'Giorno', settimana: 'Settimana', mese: 'Mese' };
function cur() { const h = location.hash.slice(1); return VIEWS[h] ? h : 'oggi'; }
// Telefono: i tre livelli stanno affiancati in una striscia (.pager > .trk) che scorre col dito;
// quelli non visibili sono "inert" (non si toccano e il lettore dello schermo li salta).
function pagerView(v) {
  const idx = LEVELS.indexOf(v);
  return `<div class="pager"><div class="trk" style="transform:translateX(${-idx * 100}%)">${LEVELS.map(k =>
    `<section class="board ${k}" aria-label="${LEVEL_NAME[k]}"${k === v ? '' : ' inert aria-hidden="true"'}>${VIEWS[k]()}</section>`).join('')}</div></div>`;
}
// Aggiorna la pagina cambiando solo ciò che è diverso, invece di ricrearla: così anello, acqua e spunte
// si animano dal valore vecchio al nuovo, lo scorrimento non salta e il telefono lavora meno.
function morph(from, to) {
  const a = [...from.childNodes], b = [...to.childNodes];
  b.forEach((n, i) => {
    const o = a[i];
    if (!o) { from.appendChild(n); return; }
    if (o.nodeName !== n.nodeName || (n.nodeType === 1 && (o.dataset.key || '') !== (n.dataset.key || ''))) { o.replaceWith(n); return; }
    if (n.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; return; }
    if (o.isEqualNode(n)) return;
    const still = !held(o);   // ciò che si sta muovendo tiene la sua posizione
    for (const { name } of [...o.attributes]) if (!n.hasAttribute(name) && (still || name !== 'style')) { o.removeAttribute(name); if (name === 'checked') o.checked = false; }
    for (const { name, value } of n.attributes) if (o.getAttribute(name) !== value && (still || name !== 'style')) {
      o.setAttribute(name, value);
      if (name === 'value' && 'value' in o) o.value = value;
      if (name === 'checked') o.checked = true;
      if (name === 'selected') o.selected = true;
    }
    morph(o, n);
  });
  for (const o of a.slice(b.length)) o.remove();
}
function paint(html) { const t = document.createElement('template'); t.innerHTML = html; morph(app, t.content); }
// Dati arrivati durante un gesto o un'animazione: si disegnano appena il movimento è finito.
let waiting = false, shown = '';
const inMotion = () => !!(sliding || leaving || sw?.on || pgd?.on || drag || sc?.on);
const held = o => o.classList.contains('trk') ? o === sliding?.trk || (!!sw?.on && o === sw.trk) : o.classList.contains('ind') && (!!sliding?.lvl || (!!sw?.on && !sw.cal));
function settle() { if (waiting && !inMotion()) render(); }
function render(force) {
  if (!force && inMotion()) { waiting = true; return; }
  waiting = false;
  const a = document.activeElement;
  if (!force && a && app.contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) { pending = true; return; }
  pending = false;
  document.body.classList.toggle('out', !user);
  if (!user) { paint(viewLogin()); return; }
  const v = shown = cur();
  paint((isDesk() ? deskView() : `<div class="shell" data-key="tel">${shellHead(v)}${pagerView(v)}</div>`) + sheetView());
  const sh = app.querySelector('.shell'), under = sheet?.kind === 'page' || !!sheet?.back;   // sotto una schermata intera la pagina non si tocca
  if (sh) { sh.inert = under; sh.classList.toggle('under', under); }
}

// ---------- Eventi ----------
app.addEventListener('focusout', () => setTimeout(() => { if (pending && !app.contains(document.activeElement)) render(); }, 0));
// Un nuovo dito appoggiato è sempre un gesto nuovo: solo il "clic" lasciato da un trascinamento va ignorato.
app.addEventListener('pointerdown', () => { swJust = 0; }, true);
app.addEventListener('click', async e => {
  if (Date.now() - swJust < 400) { e.preventDefault(); return; }   // fine di un trascinamento: non è un tocco
  const sa = e.target.closest('.seg a');
  if (sa) { e.preventDefault(); goLevel(LEVELS.indexOf(sa.getAttribute('href').slice(1))); return; }
  const slot = !sheet && !e.target.closest('[data-act]') && e.target.closest('[data-slot]');
  if (slot) {   // settimana a orari: clic su uno spazio vuoto
    const r = slot.getBoundingClientRect(), m = hv.from + Math.floor((e.clientY - r.top) / r.height * (hv.to - hv.from) / 30) * 30;
    openSheet({ kind: 'panel', p: 'add', d: slot.dataset.slot, t: toHM(Math.min(m, 1410)) }); app.querySelector('form[data-form=task] [name=title]')?.focus(); return;
  }
  const b = e.target.closest('[data-act]'); if (!b || b.tagName === 'INPUT') return;
  const a = b.dataset.act, id = b.dataset.id;
  if (a === 'hab') { const ds = b.dataset.d, h = { ...(S.days[ds]?.h || {}) }; h[b.dataset.k] = !h[b.dataset.k]; popKey = h[b.dataset.k] ? ds + b.dataset.k : ''; setDay(ds, { h }); popKey = ''; }
  else if (a === 'open') { if (b.dataset.p === 'weeks') wkSel = ''; openSheet({ kind: 'panel', p: b.dataset.p }); }
  else if (a === 'add' || a === 'menu') openSheet({ kind: 'panel', p: a });
  else if (a === 'day') { selDay = b.dataset.d; openSheet({ kind: 'panel', p: 'day' }); }
  else if (a === 'addon') { selDay = b.dataset.d; openSheet({ kind: 'panel', p: 'add', d: b.dataset.d }); }
  else if (a === 'water') { const ds = b.dataset.d || iso(new Date()); setWater(waterOf(ds) + +b.dataset.v, ds); }
  else if (a === 'waterset') { const n = +b.dataset.v; setWater(waterOf(iso(new Date())) === n ? n - 1 : n); }   // toccare l'ultima goccia piena la toglie
  else if (a === 'waterrange') { waterRange = b.dataset.v; waterSel = ''; render(true); }
  else if (a === 'watersel') { waterSel = b.dataset.k; render(true); }
  else if (a === 'habman') openSheet({ kind: 'panel', p: 'habman' });
  else if (a === 'habed') { openSheet({ kind: 'panel', p: 'habed', id, from: 'habman', ...(sheet?.back ? { back: sheet.back } : {}) }); if (!id) app.querySelector('form[data-form=habed] [name=name]')?.focus(); }
  else if (a === 'habdel') habDelete(id);
  else if (a === 'habre') habRevive(id);
  else if (a === 'habmove') habMove(id, +b.dataset.v);
  else if (a === 'habsel') { habSel = b.dataset.k; render(true); }
  else if (a === 'habday') { habDay = b.dataset.k; render(true); }
  else if (a === 'pgtab') { pgTab = +b.dataset.v; render(true); }
  else if (a === 'trday') { trDay = b.dataset.k; render(true); }
  else if (a === 'wksel') { wkSel = b.dataset.k; render(true); }
  else if (a === 'wkgo') { weekOff = +b.dataset.v; sheet = null; if (!isDesk() && cur() !== 'settimana') location.replace('#settimana'); render(true); }
  else if (a === 'trweek') { trWeek = b.dataset.k; render(true); }
  else if (a === 'habweek') { habWeek = b.dataset.k; render(true); }
  else if (a === 'dtab') { if (b.dataset.v !== deskTab) pinLock(); deskTab = b.dataset.v; if (deskTab !== 'fin') try { localStorage.setItem(DESK_KEY, deskTab); } catch (x) {} render(true); }
  else if (a === 'finpick') finPick();
  else if (a === 'finopen') finOpen(true);
  else if (a === 'finforget') finForget();
  else if (a === 'fintel') { ps.err = ''; openSheet({ kind: 'panel', p: 'fintel' }); }
  else if (a === 'finteloff') finPhoneOff();
  else if (a === 'finresync') finSync();
  else if (a === 'finpage') finPhoneOpen();
  else if (a === 'finface') finFace();
  else if (a === 'finfaceon') finFaceOn();
  else if (a === 'finfaceno') finShow(FL.d);
  else if (a === 'finusepw') { FL.run++; Object.assign(FL, { st: 'password', busy: false, err: '' }); render(true); }
  else if (a === 'stm') { stOff = +b.dataset.v; render(true); }
  else if (a === 'finm') { FL.m = +b.dataset.v; render(true); }
  else if (a === 'finser') { FL.serie = b.dataset.v; render(true); }
  else if (a === 'pinkey') pinKey(b.dataset.v);
  else if (a === 'pinask') { PN.ask = !PN.ask; render(true); }
  else if (a === 'pinreset') pinReset();
  else if (a === 'finup') finUpOpen();
  else if (a === 'finfiles') finUpPick();
  else if (a === 'findir') finUpDir();
  else if (a === 'finrm') { up.files.splice(+b.dataset.i, 1); up.err = ''; render(true); }
  else if (a === 'finsend') finUpSend();
  else if (a === 'finlaunch') finLaunch();
  else if (a === 'finmore') { Object.assign(up, { st: 'scelta', files: [], err: '' }); render(true); }
  else if (a === 'haboff') { habOff = habOff ? 0 : -1; render(true); }
  else if (a === 'theme') setTheme(b.dataset.v);
  else if (a === 'wk0') { weekOff = 0; render(true); }
  else if (a === 'mo0') { monthOff = 0; render(true); }
  else if (a === 'topd') { const ds = iso(new Date()), td = [...(S.days[ds]?.topd || [false, false, false])]; td[+b.dataset.i] = !td[+b.dataset.i]; setDay(ds, { topd: td }); }
  else if (a === 'done' && S.tasks[id]) put('tasks', id, { ...S.tasks[id], done: !S.tasks[id].done });
  else if (a === 'del' && S.tasks[id] && S.tasks[id].date && serie(id).length > 1) openSheet({ kind: 'rip', id });
  else if (a === 'ripdel' && S.tasks[id]) {
    const l = serie(id), i = l.findIndex(x => x[0] === id), k = b.dataset.v === 'tutte' ? l : b.dataset.v === 'poi' ? l.slice(i) : [l[i]];
    lastDel = ['many', k]; sheet = null; putMany(k.map(x => [x[0], null])); flash(k.length === 1 ? 'Eliminata solo questa volta' : `Eliminate ${k.length} ripetizioni`, true);
  }
  else if (a === 'del' && S.tasks[id]) { lastDel = ['tasks', id, S.tasks[id]]; put('tasks', id, null); flash('Attività eliminata', true); }
  else if (a === 'edit' && S.tasks[id]) openSheet({ kind: 'task', id });
  else if (a === 'close') { if (b.classList.contains('ov') && e.target !== b) return; closeSheet(); }
  else if (a === 'pushon') pushOn();
  else if (a === 'pushtest') pushTest();
  else if (a === 'fx') openSheet({ kind: 'fx', ds: b.dataset.d, k: b.dataset.k });
  else if (a === 'orapri') openSheet({ kind: 'panel', p: b.dataset.p, id: b.dataset.id || '', from: 'fixed' });
  else if (a === 'orclr') { for (const n of ['s', 'e', 'n']) { const x = b.form.elements[n + b.dataset.w]; if (x) x.value = ''; } }
  else if (a === 'ordel' && S.settings[id]) { lastDel = ['many', [[id, S.settings[id], 'settings']]]; if (sheet?.from) sheet = sheetBack(); putMany([[id, null, 'settings']]); flash('Eliminato', true); }
  else if (a === 'orrecdel') { const t = iso(new Date()); setOrari('rec', orari(t).rec.filter(r => r.id !== id), t); flash('Impegno fisso tolto da oggi', true); }
  else if (a === 'fxskip' && sheet?.kind === 'fx') { setFx(sheet.ds, sheet.k, { skip: true }); flash('Saltato solo per questo giorno'); }
  else if (a === 'fxreset' && sheet?.kind === 'fx') { setFx(sheet.ds, sheet.k, null); flash('Ripristinato'); }
  else if (a === 'mv' && S.tasks[id]) {
    // Sposta tutto il periodo mantenendo la durata (per gli impegni su più giorni).
    const to = +b.dataset.v, t = S.tasks[id], start = iso(addD(new Date(), to)), len = daysBetween(t.date, lastDay(t));
    put('tasks', id, { ...t, date: start, endDate: len ? iso(addD(parse(start), len)) : '' }); flash(to ? 'Spostata a domani' : 'Spostata a oggi'); }
  else if (a === 'gdone' && S.goals[id]) put('goals', id, { ...S.goals[id], done: !S.goals[id].done });
  else if (a === 'gdel' && S.goals[id]) { lastDel = ['goals', id, S.goals[id]]; put('goals', id, null); flash('Obiettivo eliminato', true); }
  else if (a === 'wk') { weekOff += +b.dataset.v; render(true); }
  else if (a === 'mo') goMonth(+b.dataset.v);
  else if (a === 'swap') { signup = !signup; render(true); }
  else if (a === 'bkpick') bkPick();
  else if (a === 'bkgo' && bk) bkGo(b.dataset.v === 'tutto');
  else if (a === 'logout') {
    if (qLen()) await flush();
    if (qLen() && !(Date.now() - (flush.warn || 0) < 8000)) { flush.warn = Date.now(); flash(`${quante(qLen(), 'modifica non è ancora online', 'modifiche non sono ancora online')}: tocca di nuovo Esci per perderle`, false, 7000); return; }
    for (const k of Object.keys(Q)) { delete Q[k]; qSave(k); }
    await finLogout(); await sb.auth.signOut(); try { localStorage.removeItem(authKey()); } catch (x) {} user = null; rev++; for (const k of ['days', 'tasks', 'goals', 'settings']) S[k] = {}; try { localStorage.removeItem(CACHE); } catch (x) {} render(true); }
  else if (a === 'export') {
    const blob = new Blob([JSON.stringify({ exported: new Date().toISOString(), ...S }, null, 2)], { type: 'application/json' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'agenda-backup-' + iso(new Date()) + '.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  }
});
app.addEventListener('input', e => {
  if (e.target.name === 'name' && e.target.form?.dataset.form === 'habed') e.target.form.elements.short.placeholder = e.target.value.trim() ? autoShort(e.target.value) : 'Leggere';
  const f = e.target.form; if (!f || f.dataset.form !== 'task') return;
  if (e.target.name !== 'title') e.target.dataset.man = '1';   // campo cambiato a mano: la scrittura veloce non lo tocca più
  if (e.target.name === 'ripd') f.dataset.wman = '1';
  quickFill(f); ripFill(f);
});
app.addEventListener('change', e => {
  const t = e.target; if (t.dataset.act === 'habpick') { habSel = t.value; t.blur(); return render(true); }
  if (t.dataset.act !== 'top') return;
  const ds = t.dataset.d || iso(new Date()), top = [...(S.days[ds]?.top || ['', '', ''])]; top[+t.dataset.i] = t.value.trim();
  setDay(ds, { top }, true);
});
app.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.dataset.act === 'top') e.target.blur();
  // Widget da tastiera: Invio o spazio lo aprono.
  if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset.act === 'open' && e.target.tagName === 'DIV') { e.preventDefault(); e.target.click(); }
  if (e.key === 'Escape' && sheet) closeSheet();
});
// Esc chiude il pannello anche quando non è selezionato niente della pagina (sul computer).
document.addEventListener('keydown', e => { if (e.key === 'Escape' && sheet && !app.contains(e.target)) closeSheet(); });
// Trascinare il pannello in giù (dalla maniglia o dall'intestazione) lo chiude.
let drag = null;
app.addEventListener('pointerdown', e => {
  if (isDesk()) return;   // sul computer il pannello laterale non si trascina
  const h = e.target.closest('.grab, .shh'); if (!h || e.target.closest('button')) return;
  const sh = h.closest('.sheet'); if (!sh) return;
  drag = { sh, y: e.clientY, dy: 0, t: Date.now() }; sh.style.transition = 'none';
  try { h.setPointerCapture(e.pointerId); } catch (x) {}
});
app.addEventListener('pointermove', e => {
  if (!drag) return;
  drag.dy = Math.max(0, e.clientY - drag.y); drag.sh.style.transform = `translateY(${drag.dy}px)`;
});
function endDrag() {
  if (!drag) return;
  const { sh, dy, t } = drag; drag = null;
  if (dy > 110 || (dy > 30 && dy / Math.max(1, Date.now() - t) > 0.6)) closeSheet();
  else { sh.style.transition = 'transform .2s ease-out'; sh.style.transform = ''; }
  setTimeout(settle, 230);
}
app.addEventListener('pointerup', endDrag);
app.addEventListener('pointercancel', endDrag);

// ---------- Scorrere col dito, stile iPhone ----------
// Sul calendario: mese precedente / successivo. Altrove (solo telefono): livello Giorno / Settimana / Mese.
// La striscia segue il dito; al rilascio va avanti se il gesto è lungo (1/4 di larghezza) o veloce, altrimenti torna.
const REDUCE = matchMedia('(prefers-reduced-motion: reduce)');
const SLIDE_MS = 320, EASE = 'cubic-bezier(.22,.8,.3,1)';
let sw = null, swJust = 0;
// Durata dell'animazione finale: segue la spinta del dito (un lancio veloce finisce prima).
// La curva parte circa 3,6 volte più veloce della sua media, da cui il fattore.
function slideMs(px, v) {
  if (REDUCE.matches) return 0;
  if (!v || Math.abs(v) < 0.2) return SLIDE_MS;
  return Math.round(Math.max(180, Math.min(420, 3.6 * Math.abs(px) / Math.abs(v))));
}
// Movimento in corso: { trk, lvl, dir, end }. Si può riprendere al volo col dito (take) senza salti.
let sliding = null;
const trkPx = t => new DOMMatrix(getComputedStyle(t).transform).m41;
// Ferma la striscia dov'è, conclude ciò che restava da fare e restituisce la posizione in px.
function take(trk) {
  let px = trkPx(trk);
  if (sliding) {
    const { trk: t, dir, end } = sliding; end();
    if (t === trk) px += (dir || 0) * trk.parentElement.clientWidth;   // il calendario si è ricentrato sul mese nuovo
  }
  trk.style.transition = 'none'; trk.style.transform = `translateX(${px}px)`;
  return px;
}
function slideTo(trk, pct, done, ms, more) {
  if (sliding) { take(trk); trk.offsetWidth; }
  trk.style.transition = ms ? `transform ${ms}ms ${EASE}` : 'none';
  trk.style.transform = `translateX(${pct}%)`;
  let t = 0;
  const end = () => { if (sliding?.end !== end) return; clearTimeout(t); sliding = null; done(); settle(); };
  sliding = { trk, end, ...more };
  if (ms) t = setTimeout(end, ms); else end();
}
function segTo(pos, ms) {
  const ind = document.querySelector('.seg .ind'); if (!ind) return;
  ind.style.transition = ms ? `transform ${ms}ms ${EASE}` : 'none';
  ind.style.setProperty('--i', pos);
}
// Dopo un cambio di livello o di mese non si ridisegna tutto (darebbe uno scatto alla fine):
// si rifanno solo intestazione e selettore e, per il mese, la sola pagina del Mese.
function swapHead() {
  const sh = document.querySelector('.shell:not(.desk)'); if (!sh) return false;
  const tmp = document.createElement('div'); tmp.innerHTML = shellHead(cur());
  sh.querySelector('.hd').replaceWith(tmp.querySelector('.hd'));
  sh.querySelector('.seg').replaceWith(tmp.querySelector('.seg'));
  return true;
}
function lightLevel() {
  const v = shown = cur(), pg = document.querySelector('.pager');
  if (!pg || !swapHead()) return render(true);
  for (const b of pg.querySelectorAll('.board')) {
    const on = b.classList.contains(v);
    b.inert = !on;
    if (on) b.removeAttribute('aria-hidden'); else b.setAttribute('aria-hidden', 'true');
  }
}
// Il livello nuovo è attivo già all'inizio dell'animazione: si può toccare senza aspettare che finisca.
function goLevel(to, ms) {
  to = Math.max(0, Math.min(LEVELS.length - 1, to));
  const pg = document.querySelector('.pager'), trk = pg && pg.querySelector(':scope > .trk'), same = LEVELS[to] === cur();
  if (!trk) { if (!same) location.replace('#' + LEVELS[to]); return; }
  if (ms === undefined) ms = REDUCE.matches ? 0 : SLIDE_MS;
  const pos = -take(trk) / (pg.clientWidth || 1);
  if (!same) {
    location.replace('#' + LEVELS[to]);
    if (sheet) { sheet = null; render(true); trk.style.transition = 'none'; trk.style.transform = `translateX(${-pos * 100}%)`; } else lightLevel();
    segTo(pos, 0);
  }
  trk.offsetWidth;
  pg.classList.add('moving');
  segTo(to, ms);
  slideTo(trk, -to * 100, () => pg.classList.remove('moving'), ms, { lvl: true });
}
function goMonth(dir, ms) {
  const trk = document.querySelector('.calpager > .trk');
  const done = () => {
    if (dir) { monthOff += dir; if (!sheet) selDay = null; }
    const b = !isDesk() && !sheet && document.querySelector('.pager .board.mese');
    if (b && dir) { const t = document.createElement('template'); t.innerHTML = viewMese(); morph(b, t.content); swapHead(); }
    else if (dir || !b) render(true);
  };
  if (!trk) return done();
  if (ms === undefined) ms = REDUCE.matches ? 0 : SLIDE_MS;
  if (sliding) { take(trk); trk.offsetWidth; }
  [...trk.children].forEach((c, i) => { c.inert = i !== 1 + dir; });
  slideTo(trk, -100 - dir * 100, done, ms, { dir });
}
app.addEventListener('pointerdown', e => {
  if (sheet || sw || (e.pointerType === 'mouse' && e.button !== 0) || e.target.closest('.habrow.many')) return;   // la riga delle abitudini scorre da sola
  const cal = e.target.closest('.calpager'), pager = !cal && !isDesk() && e.target.closest('.pager');
  const box = cal || pager; if (!box) return;
  sw = { cal: !!cal, box, trk: box.querySelector(':scope > .trk'), id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, on: false, pts: [] };
});
app.addEventListener('pointermove', e => {
  if (!sw || e.pointerId !== sw.id) return;
  const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
  if (!sw.on) {
    if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { sw = null; return; }   // gesto verticale: è uno scorrimento normale
    if (Math.abs(dx) < 10) return;
    sw.x = e.clientX; sw.w = sw.box.clientWidth || 1;
    sw.base = sw.pos = take(sw.trk); sw.on = true;   // si riparte da dove si trova adesso, anche a metà animazione
    if (!sw.cal) { sw.box.classList.add('moving'); segTo(-sw.base / sw.w, 0); }
    try { sw.box.setPointerCapture(e.pointerId); } catch (x) {}
    return;
  }
  sw.dx = e.clientX - sw.x;
  let pos = sw.base + sw.dx;
  const min = -(sw.trk.children.length - 1) * sw.w;
  if (sw.cal) pos = Math.max(min, Math.min(0, pos));
  else { if (pos > 0) pos *= 0.3; else if (pos < min) pos = min + (pos - min) * 0.3; segTo(-pos / sw.w, 0); }   // ai bordi fa resistenza
  sw.pos = pos;
  sw.pts.push([e.timeStamp, e.clientX]); if (sw.pts.length > 5) sw.pts.shift();
  sw.trk.style.transform = `translateX(${pos}px)`;
});
function swEnd(e, cancel) {
  if (!sw || e.pointerId !== sw.id) return;
  const s = sw; sw = null;
  if (!s.on) return settle();
  swJust = Date.now();
  const p = s.pts, last = p[p.length - 1];
  // Spinta in px/ms; se il dito si era fermato prima di alzarsi non c'è spinta.
  const v = p.length > 1 && e.timeStamp - last[0] < 80 ? (last[1] - p[0][1]) / Math.max(1, last[0] - p[0][0]) : 0;
  const i = s.cal ? 1 : LEVELS.indexOf(cur()), off = -s.pos / s.w - i, back = -s.dx / s.w;   // pagine: distanza da quella attuale, strada fatta col dito
  let dir = 0;
  if (cancel) dir = 0;
  else if (Math.abs(v) > 0.35 && Math.abs(s.dx) > 30) dir = v < 0 ? (back > 0 ? 1 : 0) : (back < 0 ? -1 : 0);
  else if (Math.abs(off) > 0.25) dir = Math.sign(off);
  const n = s.cal ? 3 : LEVELS.length, to = Math.max(0, Math.min(n - 1, i + dir)), ms = slideMs(to * s.w + s.pos, to !== i ? v : 0);
  if (s.cal) goMonth(to - 1, ms); else goLevel(to, ms);
}
app.addEventListener('pointerup', e => swEnd(e, false));
app.addEventListener('pointercancel', e => swEnd(e, true));
// Grafici: scorrendo il dito (o passando il mouse) sulle barre si leggono i valori, senza ridisegnare la pagina.
// Al rilascio resta scelta l'ultima barra. Nel grafico Anno si legge un giorno alla volta, sulla riga del mese toccato.
let sc = null, hov = null;
function scShow(box, b, x) {
  if (box.classList.contains('yr')) {
    const q = [...b.querySelectorAll('i')], r0 = q[0].getBoundingClientRect(), r1 = q[30].getBoundingClientRect(), j = Math.max(0, Math.min(30, Math.floor((x - r0.left) / (r1.right - r0.left) * 31))), i = q[j];
    if (i.matches('.x,.no') || i.classList.contains('cur')) return;
    box.querySelector('i.cur')?.classList.remove('cur'); i.classList.add('cur');
    const day = `${b.dataset.m}-${pad(j + 1)}`; box.parentElement.querySelector('.trsum').innerHTML = `<b>${longDate(parse(day))}</b>: ${countDay(day)} di ${habs(day).length} abitudini`;
    return;
  }
  if (b.getAttribute('aria-pressed') === 'true') return;
  for (const o of box.querySelectorAll('button')) o.setAttribute('aria-pressed', o === b);
  const w = box.parentElement.querySelector('.wread'), p = w.querySelector('p');
  p.querySelector('b').textContent = b.dataset.t; if (b.dataset.s) p.querySelector('span').textContent = b.dataset.s;
  w.classList.add('prev');   // i pulsanti accanto valgono per la barra scelta prima: si nascondono finché non si rilascia
}
const scAt = (box, x) => { const l = [...box.querySelectorAll('button')]; return l.find(o => x < o.getBoundingClientRect().right) || l[l.length - 1]; };
app.addEventListener('pointerdown', e => {
  const box = e.pointerType !== 'mouse' && !sc && e.target.closest('.wc,.yr');
  if (box) sc = { box, id: e.pointerId, x: e.clientX, y: e.clientY, on: false, row: box.classList.contains('yr') ? e.target.closest('button:not(:disabled)') : null };
});
app.addEventListener('pointermove', e => {
  if (e.pointerType === 'mouse' && !e.buttons) {
    const box = e.target.closest?.('.wc,.yr') || null, b = box && e.target.closest('button:not(:disabled)');
    if (hov && hov !== box) { hov = null; render(); }
    if (b) { hov = box; scShow(box, b, e.clientX); }
    return;
  }
  if (!sc || e.pointerId !== sc.id) return;
  if (!sc.on) {
    const dx = Math.abs(e.clientX - sc.x), dy = Math.abs(e.clientY - sc.y);
    if (dy > 8 && dy >= dx) { sc = null; return; }
    if (dx < 6) return;
    if (!sc.box.isConnected || (sc.box.classList.contains('yr') && !sc.row)) { sc = null; return; }
    sc.on = true; try { sc.box.setPointerCapture(e.pointerId); } catch (x) {}
  }
  if (sc.row) scShow(sc.box, sc.row, e.clientX); else scShow(sc.box, sc.b = scAt(sc.box, e.clientX));
});
function scEnd(e, cancel) {
  if (!sc || e.pointerId !== sc.id) return;
  const { on, b } = sc; sc = null; if (!on) return;
  if (b && !cancel && b.isConnected) { swJust = 0; b.click(); } else if (cancel) render(true);
  swJust = Date.now(); settle();
}
app.addEventListener('pointerup', e => scEnd(e, false));
app.addEventListener('pointercancel', e => scEnd(e, true));
app.addEventListener('pointerleave', () => { if (hov) { hov = null; render(); } });
// Riga delle abitudini che scorre di lato: col dito ci pensa il telefono; al computer si usa la rotellina o si trascina col mouse.
let hx = null;
app.addEventListener('wheel', e => {
  const r = e.target.closest('.habrow.many,.hrow.many'); if (!r || e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
  const a = r.scrollLeft; r.scrollLeft += e.deltaMode ? e.deltaY * 30 : e.deltaY;
  if (r.scrollLeft !== a) e.preventDefault();   // in fondo alla riga torna a scorrere la pagina
}, { passive: false });
app.addEventListener('pointerdown', e => {
  const r = e.pointerType === 'mouse' && e.button === 0 && e.target.closest('.habrow.many,.hrow.many');
  hx = r ? { r, id: e.pointerId, x: e.clientX, l: r.scrollLeft, on: false } : null;
});
app.addEventListener('pointermove', e => {
  if (!hx || e.pointerId !== hx.id) return;
  const dx = e.clientX - hx.x;
  if (!hx.on) { if (Math.abs(dx) < 6) return; hx.on = true; try { hx.r.setPointerCapture(e.pointerId); } catch (x) {} }
  hx.r.scrollLeft = hx.l - dx;
});
for (const t of ['pointerup', 'pointercancel']) app.addEventListener(t, () => { if (hx?.on) swJust = Date.now(); hx = null; });
// Schermata intera: trascinando verso destra si torna indietro, come sull'iPhone.
let pgd = null;
app.addEventListener('pointerdown', e => {
  const pg = e.pointerType !== 'mouse' && sheet?.kind === 'page' && !e.target.closest('.wc,.yr,.hrow.many') && e.target.closest('.page');   // sui grafici il dito legge i valori
  if (pg && !pgd && !pg.dataset.out) pgd = { pg, id: e.pointerId, x: e.clientX, y: e.clientY, on: false, pts: [] };
});
app.addEventListener('pointermove', e => {
  if (!pgd || e.pointerId !== pgd.id) return;
  const dx = e.clientX - pgd.x, dy = e.clientY - pgd.y, { pg } = pgd;
  if (!pgd.on) {
    if (dx < -10 || (Math.abs(dy) > 10 && Math.abs(dy) >= dx)) { pgd = null; return; }
    if (dx < 10) return;
    pgd.on = true; pgd.x = e.clientX; pgd.w = pg.clientWidth; pgd.sh = app.querySelector('.shell');
    pg.style.animation = 'none'; pg.style.transition = 'none'; if (pgd.sh) pgd.sh.style.transition = 'none';
    try { pg.setPointerCapture(e.pointerId); } catch (x) {}
    return;
  }
  const d = pgd.d = Math.max(0, dx);
  pgd.pts.push([e.timeStamp, e.clientX]); if (pgd.pts.length > 5) pgd.pts.shift();
  pg.style.transform = `translateX(${d}px)`;
  if (pgd.sh) pgd.sh.style.transform = `translateX(${(-22 * (1 - d / pgd.w)).toFixed(2)}%)`;
});
function pgEnd(e, cancel) {
  if (!pgd || e.pointerId !== pgd.id) return;
  const { pg, sh, on, d = 0, w, pts } = pgd; pgd = null;
  if (!on) return;
  swJust = Date.now();
  const v = pts.length > 1 ? (pts[pts.length - 1][1] - pts[0][1]) / Math.max(1, pts[pts.length - 1][0] - pts[0][0]) : 0;
  if (!cancel && (d > w / 3 || (d > 30 && v > 0.35))) return closePage(slideMs(w - d, v));
  for (const el of [pg, sh]) if (el) { el.style.transition = `transform 260ms ${EASE}`; el.style.transform = ''; }
  setTimeout(settle, 270);
}
app.addEventListener('pointerup', e => pgEnd(e, false));
app.addEventListener('pointercancel', e => pgEnd(e, true));
app.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, fd = new FormData(f);
  if (f.dataset.form === 'login') {
    const err = document.getElementById('lerr'), email = String(fd.get('email')).trim(), password = String(fd.get('pw'));
    err.textContent = '';
    const r = signup ? await sb.auth.signUp({ email, password }) : await sb.auth.signInWithPassword({ email, password });
    if (r.error) { err.textContent = r.error.message; return; }
    if (!r.data.session) { err.textContent = 'Account creato: conferma dal link nell’email, poi accedi.'; signup = false; return; }
    user = r.data.session.user; qLoad(); render(true); sync(); pushInit(); return;
  }
  if (f.dataset.form === 'finpw') return finSetPw(String(fd.get('pw')), String(fd.get('pw2')));
  if (f.dataset.form === 'finopenpw') return finPwEnter(String(fd.get('pw')));
  if (f.dataset.form === 'habed') return habSubmit(f, fd);
  if (['oruni', 'ortrain', 'orrec', 'orvac'].includes(f.dataset.form)) return orariSubmit(f, fd);
  if (f.dataset.form === 'fxtime') { const t = String(fd.get('t') || ''); if (t) { setFx(f.dataset.d, f.dataset.k, { t }); flash('Orario cambiato solo per questo giorno'); } return; }
  const raw = String(fd.get('title') || '').trim(), title = (f.dataset.form === 'task' && parseQuick(raw)?.title) || raw; if (!title) return;
  if (f.dataset.form === 'task' || f.dataset.form === 'edit') {
    // Si ripete: una riga per ogni volta, tutte con lo stesso codice di serie.
    const ripAdd = v => {
      const r = ripGet(f), err = ripErr(r); if (err) { flash(err); return; }
      const g = 'rip-' + uid(), rem = !!fd.get('rem'), len = v.endDate ? daysBetween(v.date, v.endDate) : 0;
      const l = r.list.map(ds => [`${rem ? 'rem-' : ''}${g}-${ds.replace(/-/g, '')}`, { ...v, date: ds, endDate: len ? iso(addD(parse(ds), len)) : '' }]);
      if (fd.get('ripoff') && !rem) l.push(['r-' + g, { off: true }, 'settings']);
      const n = r.list.length; sheet = null; lastDel = ['many', l.map(x => [x[0], null, x[2]])]; putMany(l); f.reset();
      flash(n === 1 ? 'Aggiunto' : `Aggiunto ${n} volte`, true);
    };
    // Modifica di "questa e le successive": stesso spostamento in giorni per tutte, le spunte restano.
    const ripEdit = v => {
      const id = f.dataset.id, t = S.tasks[id], l = serie(id), i = l.findIndex(x => x[0] === id), rem = !!fd.get('rem'), out = [];
      const sh = daysBetween(t.date, v.date), len = v.endDate ? daysBetween(v.date, v.endDate) : 0;
      for (const [k, x] of l.slice(i)) {
        const date = iso(addD(parse(x.date), sh)), nk = (rem ? 'rem-' : '') + k.replace(/^rem-/, '');
        out.push([nk, { ...v, date, endDate: len ? iso(addD(parse(date), len)) : '', done: rem ? true : isRem(k) ? false : !!x.done }]);
        if (nk !== k) out.push([k, null]);
      }
      sheet = null; putMany(out); flash(`Salvato per ${l.length - i} volte`);
    };
    const poi = f.dataset.form === 'edit' && fd.get('scope') === 'poi' && fd.get('date') && S.tasks[f.dataset.id];
    if (fd.get('rem')) {   // reminder: solo titolo e giorno
      const date = String(fd.get('date') || ''), old = f.dataset.form === 'edit' ? f.dataset.id : null;
      if (!date) { flash('Scegli il giorno del reminder'); return; }
      if (old && !S.tasks[old]) return;
      const rv = { title, date, time: '', end: '', endDate: '', area: 'pers', dl: false, done: true };
      if (poi) return ripEdit(rv);
      if (fd.get('rip')) return ripAdd(rv);
      sheet = null;
      put('tasks', old && isRem(old) ? old : 'rem-' + uid(), rv);
      if (old && !isRem(old)) put('tasks', old, null);   // un'attività diventata reminder cambia id
      flash(old ? 'Salvato' : 'Reminder aggiunto'); return;
    }
    let time = String(fd.get('time') || ''), end = String(fd.get('end') || '');
    if (fd.get('allday')) { time = PL.from; end = PL.to; }
    const date = String(fd.get('date') || '') || (f.dataset.form === 'edit' ? '' : iso(new Date()));
    if (!date) { flash('Scegli il giorno'); return; }
    // "Fino al": impegno su più giorni (non per le scadenze né per "Prima o poi").
    let endDate = String(fd.get('enddate') || '');
    if (endDate && date && endDate < date) { flash('“Fino al” deve essere uguale o dopo il primo giorno'); return; }
    if (!date || endDate <= date || fd.get('dl')) endDate = '';
    // Su un solo giorno la fine deve venire dopo l'inizio; su più giorni "alle" è l'ora di fine dell'ultimo.
    if (end && !endDate && (!time || end <= time)) { flash('L’ora di fine deve essere dopo quella di inizio'); return; }
    const v = { title, time, end, endDate, area: fd.get('area') || 'pers', dl: !!fd.get('dl') };
    if (f.dataset.form === 'edit') {
      const id = f.dataset.id; if (!S.tasks[id]) return;
      if (f.elements.ripoff && !!fd.get('ripoff') !== saltaFeste(id)) put('settings', 'r-' + serieOf(id), fd.get('ripoff') ? { off: true } : null, true);
      if (poi) return ripEdit({ ...v, date });
      sheet = null;
      if (isRem(id)) { put('tasks', uid(), { ...v, date, done: false }); put('tasks', id, null); }   // da reminder ad attività normale
      else put('tasks', id, { ...S.tasks[id], ...v, date });
      flash('Salvato'); return;
    }
    if (fd.get('rip')) return ripAdd({ ...v, date, done: false });
    if (f.dataset.form === 'task') sheet = null;   // "Aggiungi" dal pulsante +: chiude il pannello
    put('tasks', uid(), { ...v, date, done: false });
  }
  else put('goals', uid(), { title, month: f.dataset.m, area: fd.get('area') || 'pers', done: false });
  f.reset();   // i pannelli con il modulo restano aperti: si svuota il campo
  flash('Aggiunto');
});
tundo.addEventListener('click', () => { if (lastDel) { if (lastDel[0] === 'many') putMany(lastDel[1]); else put(lastDel[0], lastDel[1], lastDel[2]); lastDel = null; toast.classList.remove('show'); } });
window.addEventListener('hashchange', () => {   // cambiare livello chiude il pannello
  if (cur() === shown) return;   // livello già disegnato da goLevel
  sheet = null; render(true);
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) { habOff = 0; render(); sync(); } });
window.addEventListener('online', sync);
// Ogni minuto: la linea "adesso" avanza e a mezzanotte si passa da soli al giorno nuovo.
let minute = '';
setInterval(() => {
  const n = new Date(), k = iso(n) + toHM(n.getHours() * 60 + n.getMinutes());
  if (document.hidden || !user || k === minute) return;
  if (minute && minute.slice(0, 10) !== iso(n)) habOff = 0;
  minute = k; render();
}, 5000);
// Sul computer la finestra resta aperta a lungo: ogni 2 minuti si vede ciò che è cambiato dal telefono.
setInterval(() => { if (!document.hidden && !sheet && isDesk()) sync(); }, 120000);

// ---------- Avvio ----------
// Accesso ricordato dalla libreria di Supabase: resta valido anche quando senza rete non si può rinnovare (scade ogni ora).
// Solo un vero "uscito" (SIGNED_OUT) riporta alla schermata di accesso.
const authKey = () => `sb-${new URL(C.supabaseUrl).hostname.split('.')[0]}-auth-token`;
function savedUser() { try { const s = JSON.parse(localStorage.getItem(authKey())); return s?.refresh_token && s.user?.id ? s.user : null; } catch (e) { return null; } }
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});   // copia per aprirsi senza internet (sw.js)
(async () => {
  const ready = C.supabaseUrl && !C.supabaseUrl.startsWith('INCOLLA') && window.supabase;
  if (!ready) { render(true); return; }
  // Se l'accesso non è ancora rinnovato la libreria userebbe la chiave pubblica: risposte vuote scambiate per dati. Meglio "senza rete".
  sb = window.supabase.createClient(C.supabaseUrl, C.supabaseAnonKey, { global: { fetch: (u, o) => String(u?.url || u).includes('/rest/v1/') && new Headers(o?.headers).get('Authorization') === 'Bearer ' + C.supabaseAnonKey ? Promise.reject(new TypeError('Accesso non ancora rinnovato')) : fetch(u, o) } });
  user = savedUser();   // si entra subito con l'accesso ricordato, anche senza rete
  if (!user) { const { data } = await sb.auth.getSession(); user = data.session?.user || null; }
  if (user) { cacheLoad(); qLoad(); render(true); sync(); pushInit(); } else render(true);
  if (user && navigator.onLine === false) flash('Senza internet: vedi l’ultima copia salvata qui', false, 3000);
  sb.auth.onAuthStateChange((ev, session) => { const u = session?.user || (ev === 'SIGNED_OUT' ? null : savedUser()); if (ev === 'TOKEN_REFRESHED' && user) sync(); if (!!u !== !!user) { user = u; if (u) qLoad(); render(true); if (u) { sync(); pushInit(); } } });
})();
}

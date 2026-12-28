// Service worker della mia agenda: notifiche push e copia del sito per aprirsi senza internet.
// Con la rete la pagina arriva sempre da internet, quindi ogni aggiornamento pubblicato si vede subito;
// la copia serve solo se la rete manca, risponde male o ci mette più di 3 secondi.
// Qui ci sono solo i file del sito: i dati dell'agenda non passano mai da questa copia.
const COPIA = 'agenda-copia-1', ATTESA = 3000, ROOT = self.registration.scope;
const FUORI = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];   // libreria di Supabase e caratteri
const files = html => [...html.matchAll(/src="((?:config|app)\.js\?v=([^"]+))"/g)].map(m => ({ url: new URL(m[1], ROOT).href, v: m[2] }));
const scarica = async (url, o) => { const r = await fetch(url, o); if (!r.ok) throw new Error(url + ' ' + r.status); return r; };

// Rifà la copia: si salva solo se è completa e tutta della stessa versione, altrimenti resta quella di prima.
async function aggiorna(html) {
  const c = await caches.open(COPIA), l = files(html), prima = await c.match(ROOT), vecchi = prima ? files(await prima.text()).map(f => f.url) : [];
  if (l.length !== 2 || l[0].v !== l[1].v) throw new Error('pagina incompleta');
  const got = await Promise.all(l.map(f => scarica(f.url, { cache: 'no-cache' })));
  for (const [i, f] of l.entries()) if (f.url.includes('app.js') && !(await got[i].clone().text()).includes(`VERSION = '${f.v}'`)) throw new Error('versioni diverse');
  const lib = html.match(/src="(https:\/\/cdn\.jsdelivr\.net\/[^"]+)"/)?.[1];
  if (lib && !(await c.match(lib))) await c.put(lib, await scarica(lib));
  await Promise.all(l.map((f, i) => c.put(f.url, got[i])));
  await c.put(ROOT, new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
  // I file della versione precedente restano per un giro: una pagina aperta in quel momento può ancora chiederli.
  for (const k of await c.keys()) if (/\?v=/.test(k.url) && !vecchi.includes(k.url) && !l.some(f => f.url === k.url)) await c.delete(k);
  await Promise.all(['icon.png', 'icon-192.png', 'manifest.webmanifest'].map(async f => { try { await c.put(new URL(f, ROOT).href, await scarica(f)); } catch (e) {} }));
  try {   // caratteri: se mancano la pagina funziona lo stesso
    const css = html.match(/href="(https:\/\/fonts\.googleapis\.com\/css2[^"]+)"/)?.[1].replace(/&amp;/g, '&');
    if (css && !(await c.match(css, { ignoreVary: true }))) {
      const r = await scarica(css), t = await r.clone().text(); await c.put(css, r);
      const w = new Set([...t.matchAll(/\/\* latin \*\/[^}]*?url\(([^)]+)\)/g)].map(m => m[1]));
      await Promise.all([...w].map(async u => { if (!(await c.match(u, { ignoreVary: true }))) await c.put(u, await scarica(u)); }));
    }
  } catch (e) {}
}
async function pagina(e) {
  const c = await caches.open(COPIA), copia = await c.match(ROOT);
  const rete = scarica(ROOT, { cache: 'no-cache' }).then(r => ({ r, t: r.clone().text() }));
  e.waitUntil(rete.then(x => x.t).then(aggiorna).catch(() => {}));
  if (!copia) return rete.then(x => x.r);
  return Promise.race([rete.then(x => x.r), new Promise(s => setTimeout(() => s(copia), ATTESA))]).catch(() => copia);
}
const primaCopia = async req => (await caches.match(req.url, { ignoreVary: true })) || fetch(req);
async function fuori(req) {
  const c = await caches.open(COPIA), m = await c.match(req.url, { ignoreVary: true }); if (m) return m;
  const r = await fetch(req.url); if (r.ok) await c.put(req.url, r.clone()); return r;
}
self.addEventListener('fetch', e => {
  const q = e.request, u = new URL(q.url); if (q.method !== 'GET') return;
  if (FUORI.includes(u.hostname)) return e.respondWith(fuori(q));
  if (!q.url.startsWith(ROOT)) return;
  const f = q.url.slice(ROOT.length).split('#')[0];
  if (q.mode === 'navigate') { if (/^(index\.html)?(\?.*)?$/.test(f)) e.respondWith(pagina(e)); }
  else if (/^(config|app)\.js\?v=/.test(f)) e.respondWith(primaCopia(q));
  else if (/^(icon[\w-]*\.png|manifest\.webmanifest)$/.test(f)) e.respondWith(fetch(q).catch(async x => { const m = await caches.match(q.url); if (m) return m; throw x; }));
});
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(scarica(ROOT, { cache: 'no-cache' }).then(r => r.text()).then(aggiorna).catch(() => {})); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

// Arriva una notifica dalla Edge Function "promemoria".
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data ? e.data.text() : '' }; }
  // Su iPhone ogni push DEVE mostrare una notifica, altrimenti iOS disattiva le notifiche.
  e.waitUntil(self.registration.showNotification(d.title || 'La mia agenda', {
    body: d.body || '',
    icon: 'icon.png',
    badge: 'icon.png',
    tag: d.tag || 'agenda',
    data: { url: d.url || './#oggi' }
  }));
});

// Tocco sulla notifica: apre (o riporta in primo piano) l'agenda.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope) && 'focus' in c) return c.focus().then(w => (w && 'navigate' in w ? w.navigate(url) : w));
    }
    return self.clients.openWindow(url);
  }));
});

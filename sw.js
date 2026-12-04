// « à deux. » : service worker (fonctionnement hors ligne)
// - la page : la copie en cache tout de suite, la dernière version récupérée en arrière-plan ;
// - les bibliothèques versionnées (Firebase, QR code) : cache d'abord, elles ne changent jamais ;
// - la Bible (gros fichier qui ne change pas) : gardée dans son propre cache, conservé entre les versions ;
// - les rappels (notifications sans serveur) : la page prépare la liste, le service worker la relit
//   quand Android le réveille (Periodic Background Sync) et affiche ceux qui sont arrivés ;
// - la vérification « nouvelle version ? » (?maj=…) : toujours le réseau, jamais le cache ;
// - tout le reste (base Firebase, connexion…) passe sans être touché.
const VERSION = 'adeux-v15';
const BIBLE_CACHE = 'adeux-bible-lsg-1910';
const NOTIF_CACHE = 'adeux-notif';
const SHELL = ['./', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png', 'fonts/gambetta-400.woff2', 'fonts/gambetta-400-italic.woff2', 'fonts/gambetta-500.woff2', 'fonts/gambetta-600.woff2', 'fonts/satoshi-400.woff2', 'fonts/satoshi-500.woff2', 'fonts/satoshi-700.woff2'];
const LIBS = [/^https:\/\/www\.gstatic\.com\/firebasejs\/\d+\.\d+\.\d+\//, /^https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/qrcode-generator\//];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== BIBLE_CACHE && k !== NOTIF_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const scopePath = new URL(self.registration.scope).pathname;
  const isApp = url.pathname === scopePath || url.pathname === scopePath + 'index.html';
  if (url.origin === location.origin && url.searchParams.has('maj')) return;
  // La page : la copie gardée s'affiche tout de suite (même avec un réseau faible), et la dernière version
  // est récupérée en arrière-plan pour la prochaine ouverture. La bannière « nouvelle version » prévient,
  // et son bouton demande d'abord la copie fraîche (message adeuxRefresh) avant de recharger.
  if (req.mode === 'navigate' && url.origin === location.origin && isApp) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const net = refreshApp(cache, req);
      const hit = await cache.match('./');
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      try { return await net; } catch (err) { return Response.error(); }
    })());
    return;
  }
  if (url.origin === location.origin && url.pathname.endsWith('/bible-lsg-1910.json')) {
    e.respondWith((async () => {
      const cache = await caches.open(BIBLE_CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    })());
    return;
  }
  if (LIBS.some(r => r.test(req.url))) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    })());
    return;
  }
  // Enseignements de « Notre foi » : réseau d'abord (dernière version), sinon la copie gardée pour le hors-ligne.
  if (url.origin === location.origin && url.pathname.includes('/foi-cours/')) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      try {
        const res = await fetch(req);
        if (res.ok) cache.put(url.pathname, res.clone());
        return res;
      } catch (err) {
        return (await cache.match(url.pathname)) || Response.error();
      }
    })());
    return;
  }
  if (url.origin === location.origin) {
    e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req)));
  }
});

async function refreshApp(cache, req) {
  const res = await fetch(req || './', { cache: 'no-cache' });
  if (res.ok) await cache.put('./', res.clone());
  return res;
}
// Bouton « Mettre à jour » : la page attend que la copie fraîche soit en cache, puis recharge.
self.addEventListener('message', e => {
  if (!e.data || !e.data.adeuxRefresh || !e.ports || !e.ports[0]) return;
  const port = e.ports[0];
  e.waitUntil(caches.open(VERSION).then(c => refreshApp(c)).then(r => port.postMessage({ ok: r.ok }), () => port.postMessage({ ok: false })));
});

// ─── Rappels, appli fermée ───
const notifUrl = n => new URL(n, self.registration.scope).href;
async function readJSON(cache, n) {
  try { const r = await cache.match(notifUrl(n)); return r ? await r.json() : null; } catch (e) { return null; }
}
async function showDueReminders() {
  const cache = await caches.open(NOTIF_CACHE);
  const data = await readJSON(cache, 'notif-schedule.json');
  if (!data || !data.on || !Array.isArray(data.items)) return;
  // Si l'appli est à l'écran, c'est elle qui prévient.
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (wins.some(w => w.visibilityState === 'visible')) return;
  const shown = (await readJSON(cache, 'notif-shown-sw.json')) || {};
  const pageShown = data.shown || {};
  const now = Date.now();
  const due = data.items.filter(x => x && typeof x.at === 'number' && x.at <= now && x.at > now - 12 * 3600e3 && !shown[x.id] && !pageShown[x.id]);
  for (const x of due) {
    shown[x.id] = now;
    await self.registration.showNotification(String(x.title || 'à deux.'), {
      body: String(x.body || ''), tag: String(x.id), icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', lang: 'fr',
      data: { page: x.page || 'accueil' }
    });
  }
  for (const k of Object.keys(shown)) if (now - shown[k] > 10 * 864e5) delete shown[k];
  if (due.length) await cache.put(notifUrl('notif-shown-sw.json'), new Response(JSON.stringify(shown), { headers: { 'content-type': 'application/json' } }));
}
self.addEventListener('periodicsync', e => {
  if (e.tag === 'adeux-rappels') e.waitUntil(showDueReminders());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const page = (e.notification.data && e.notification.data.page) || 'accueil';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins[0];
    if (w) { try { await w.focus(); } catch (err) {} w.postMessage({ adeuxGo: page }); return; }
    await self.clients.openWindow(new URL('./#' + page, self.registration.scope).href);
  })());
});

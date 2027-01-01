/* Studio 8 — ouverture hors connexion et mise à jour de la page (adresse directe, hors de Claude).
   Réseau d'abord ; si le réseau ne répond pas en 3 secondes, la dernière version gardée s'ouvre, et la nouvelle est rangée pour la fois suivante. */
const C = 's8-3';
const ROOT = new URL('./', self.location).pathname; // dossier de l'application
self.addEventListener('install', e => { self.skipWaiting();
  e.waitUntil(caches.open(C).then(c => c.addAll(['./', 'mouvement.js', 'clip.js', 'ipad.js', 'ipad.css', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png'].map(u => new Request(u, { cache: 'reload' })))).catch(() => {})); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C && /^s8-/.test(k)).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => { const r = e.request; if (r.method !== 'GET') return; const u = new URL(r.url);
  if (u.origin !== location.origin || /\/version\.json$/.test(u.pathname)) return;
  const nav = r.mode === 'navigate';
  if (nav && u.pathname !== ROOT && u.pathname !== ROOT + 'index.html') return; // une autre page du même site : le navigateur s'en charge
  const key = nav ? './' : u.origin + u.pathname; const wait = nav && u.searchParams.has('v');
  let fin; e.waitUntil(new Promise(z => { fin = z; }));
  e.respondWith((async () => { const c = await caches.open(C); const old = await c.match(key);
    const net = (async () => { let x = nav ? await fetch(u.href, { cache: 'no-cache' }) : await fetch(r);
      if (nav && x.redirected) x = await fetch(r);
      if (x.ok && x.type === 'basic' && !x.redirected) c.put(key, x.clone()).then(fin, fin); else fin(); return x; })();
    net.catch(fin); if (!old) return net;
    try { const x = await (wait ? net : Promise.race([net, new Promise(z => setTimeout(z, 3000))]));
      return x && (x.ok || x.type === 'opaqueredirect') ? x : old; } catch (err) { return old; } })()); });

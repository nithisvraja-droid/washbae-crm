// Makes Washbae installable and lets the counter keep billing when the internet drops.
// Network first: staff always get the newest version when online; the stored copy is used only offline.
// Live data (API, bill pages, tags) is never stored here; the app keeps offline bills itself.
const CACHE = 'washbae-shell-v14';
const SHELL = ['/', '/fonts.css', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest'];

// Store the page and the exact versions of the scripts, styles and fonts it uses.
async function precache() {
  const c = await caches.open(CACHE);
  await c.addAll(SHELL);
  const html = await (await fetch('/', { cache: 'no-store' })).text();
  const assets = [...html.matchAll(/(?:src|href)="(\/[^"#]+)"/g)].map((m) => m[1]).filter((u) => /\.(js|css)(\?|$)/.test(u));
  await c.addAll(assets);
  const css = await (await fetch('/fonts.css')).text();
  const fonts = [...css.matchAll(/url\(["']?(\/[^"')]+\.woff2)/g)].map((m) => m[1]).filter((u) => /inter-latin-|inter-latin-ext|noto-sans-tamil/.test(u));
  await c.addAll([...new Set(fonts)]).catch(() => {});
}
self.addEventListener('install', (e) => {
  e.waitUntil(precache().catch(() => {}));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || /^\/(api|b|tag)\//.test(u.pathname)) return;
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok && !r.redirected) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return r;
      })
      .catch(() => caches.match(e.request).then((m) => m || (e.request.mode === 'navigate' ? caches.match('/') : Response.error())))
  );
});

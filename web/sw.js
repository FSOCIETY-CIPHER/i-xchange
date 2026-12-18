/* !Xchange service worker.
   - App shell precached so the app opens instantly and works offline.
   - Pages: network first (always fresh), cached copy then offline page as fallback.
   - Static assets: stale-while-revalidate.
   - API: never cached, except public rates (network first, last good copy offline).
   Bump VERSION on each release so old caches are cleared. */
const VERSION = "ix-v3";
const SHELL = ["/", "/app", "/offline", "/assets/brand.css", "/assets/brand.js", "/assets/logo/mark.svg", "/assets/logo/icon-192.png", "/manifest.webmanifest"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;

  if (url.pathname.startsWith("/api/")) {
    if (url.pathname === "/api/v1/public/rates") e.respondWith(networkFirst(req));
    return; // everything else: straight to the network, never stored
  }
  if (url.pathname.startsWith("/admin")) return; // admin is online-only

  if (req.mode === "navigate") {
    e.respondWith(fetch(req).then((res) => { if (res.ok) put(req, res.clone()); return res; })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match("/offline"))));
    return;
  }
  if (url.pathname.startsWith("/assets/") || url.pathname === "/manifest.webmanifest") {
    e.respondWith(caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => { if (res.ok) put(req, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
  }
});

function networkFirst(req) {
  return fetch(req).then((res) => { if (res.ok) put(req, res.clone()); return res; }).catch(() => caches.match(req));
}
function put(req, res) { caches.open(VERSION).then((c) => c.put(req, res)); }

// CartSplit service worker: lets the installed app open without a connection.
// Network first for the app's own files (so a deploy is picked up on the next load), falling back
// to the last copy cached. Bill data doesn't go through here: Firestore keeps its own offline cache.

const CACHE = "cartsplit-v3";
const SHELL = [
  "/", "/index.html", "/style.css", "/manifest.webmanifest",
  "/js/app.js", "/js/core.js", "/js/bill-view.js", "/js/balances.js", "/js/household.js", "/js/import.js",
  "/js/layout.js", "/js/db.js", "/js/split.js", "/js/approval.js", "/js/parse.js", "/js/export.js",
  "/vendor/xlsx.mini.min.js", "/icons/icon.svg", "/icons/icon-192.png", "/icons/apple-touch-icon.png",
];
const NETWORK_TIMEOUT_MS = 4000; // weak signal in a store: use the cached copy rather than hang

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    if (url.pathname.startsWith("/__/auth/")) return; // Firebase sign-in handler: never cache
    e.respondWith(networkFirst(req, url.pathname.startsWith("/__/") ? req : stripQuery(req, url)));
  } else if (url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/")) {
    e.respondWith(cacheFirst(req)); // versioned URLs never change
  }
});

// The app links to bills and invites with #hash and ?prod, so cache pages by path only.
function stripQuery(req, url) {
  return req.mode === "navigate" ? new Request(url.origin + url.pathname) : req;
}

async function networkFirst(req, cacheKey) {
  const cache = await caches.open(CACHE);
  const network = fetch(req).then((res) => {
    if (res.ok) cache.put(cacheKey, res.clone());
    return res;
  });
  network.catch(() => {}); // a failure after the timeout already fell back to the cache
  const timeout = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT_MS));
  const cachedLater = async () =>
    (await cache.match(cacheKey)) || (req.mode === "navigate" ? cache.match("/index.html") : undefined);
  try {
    const res = await Promise.race([network, timeout]);
    if (res) return res;
    return (await cachedLater()) || network; // slow network and nothing cached: keep waiting
  } catch (err) {
    const cached = await cachedLater();
    if (cached) return cached;
    throw err;
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

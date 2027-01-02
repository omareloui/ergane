// Ergane service worker. Served from /sw.js (root scope) with the deployed commit stamped in
// below, so every deploy installs a new worker; it waits until the page says "reload".
//
// Offline (Phase 7):
// - Precaches the app shell: /offline (a page with no user data that renders from IndexedDB),
//   CSS, JS, vendored libraries, icons, the manifest.
// - Navigations go to the network; when that fails (or hangs), they get the cached /offline.
//   Other pages are never cached: they hold user data.
// - Own static files: network first (they revalidate by ETag anyway), cache when offline.
//   Vendored files are versioned and immutable: cache first.
// - /api/offline-data: network first, last good copy when offline. Cleared on sign-out.
// - Everything else (htmx partials, POSTs, /api/sync) goes straight to the network.
//
// Push (Phase 5): pushes carry no payload (VAPID only). On a push we fetch the text from
// /api/push/pending with the session cookie and show each notification; the tag (session id)
// lets the in-page alert and the push replace each other instead of stacking.

const VERSION = "__ERGANE_VERSION__";
const SHELL = `ergane-shell-${VERSION}`;
const DATA = "ergane-data";
const NETWORK_TIMEOUT_MS = 4000;

const PRECACHE = [
  "/offline",
  "/manifest.webmanifest",
  "/static/app.css",
  "/static/flow.js",
  "/static/app.js",
  "/static/offline-core.js",
  "/static/offline.js",
  "/static/vendor/htmx-2.0.11.min.js",
  "/static/vendor/alpine-csp-3.17.6.min.js",
  "/static/vendor/doto-1.000-ascii.woff2",
  "/static/vendor/space-grotesk-2.000-latin.woff2",
  "/static/icons/sprite.svg",
  "/static/icons/icon.svg",
  "/static/icons/favicon.svg",
  "/favicon.ico",
  "/static/icons/icon-192.png",
  "/static/icons/icon-512.png",
  "/static/icons/maskable-512.png",
  "/static/icons/apple-touch-icon.png",
];

const FALLBACK = { title: "Ergane timer update", body: "Open Ergane to see your timer.", url: "/today" };

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL).then((cache) => cache.addAll(PRECACHE.map((u) => new Request(u, { cache: "reload" })))),
  );
  // No skipWaiting: a new version waits for the page's "Update available — reload".
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const k of await caches.keys()) {
        if (k.startsWith("ergane-shell-") && k !== SHELL) await caches.delete(k);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

/** fetch() that gives up after `ms`, so a bad connection falls back to the cache quickly. */
function fetchWithTimeout(request, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    fetch(request).then(
      (res) => {
        clearTimeout(timer);
        resolve(res);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function fromShell(path) {
  const cache = await caches.open(SHELL);
  return cache.match(path);
}

async function navigation(request) {
  try {
    return await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
  } catch (_) {
    return (await fromShell("/offline")) || Response.error();
  }
}

async function networkFirst(request, cacheName) {
  try {
    const res = await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
    if (res.ok) {
      const cache = await caches.open(cacheName);
      await cache.put(request, res.clone());
    }
    return res;
  } catch (_) {
    const cached = await caches.match(request);
    if (!cached) return Response.error();
    if (cacheName !== DATA) return cached;
    // Mark the stale copy: the page must not take its clock reading as current.
    const headers = new Headers(cached.headers);
    headers.set("X-Ergane-Cached", "1");
    return new Response(await cached.blob(), { status: cached.status, headers });
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok) {
    const cache = await caches.open(SHELL);
    await cache.put(request, res.clone());
  }
  return res;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    event.respondWith(navigation(request));
    return;
  }
  if (url.pathname === "/api/offline-data") {
    event.respondWith(networkFirst(request, DATA));
    return;
  }
  if (url.pathname.startsWith("/static/vendor/")) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (PRECACHE.includes(url.pathname) || url.pathname.startsWith("/static/")) {
    event.respondWith(networkFirst(request, SHELL));
  }
});

// --- Push ---------------------------------------------------------------------------------------

async function pendingNotices() {
  try {
    const res = await fetch("/api/push/pending", { credentials: "include", cache: "no-store" });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.notices) ? data.notices : [];
  } catch (_) {
    return [];
  }
}

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      const notices = await pendingNotices();
      if (notices.length === 0) {
        // Browsers require a visible notification for every push.
        await self.registration.showNotification(FALLBACK.title, {
          body: FALLBACK.body,
          tag: "ergane",
          data: { url: FALLBACK.url },
        });
        return;
      }
      for (const n of notices) {
        await self.registration.showNotification(String(n.title || FALLBACK.title), {
          body: String(n.body || ""),
          tag: String(n.tag || n.id || "ergane"),
          renotify: true,
          data: { url: typeof n.url === "string" && n.url.startsWith("/") ? n.url : "/today" },
        });
      }
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.url) || "/today";
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of all) {
        if (new URL(c.url).origin === self.location.origin && "focus" in c) {
          await c.focus();
          if ("navigate" in c) await c.navigate(target).catch(() => {});
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});

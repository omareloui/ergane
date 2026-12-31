// Ergane service worker. Served from /sw.js (root scope). Phase 5: Web Push only; offline
// caching arrives in Phase 7.
//
// Pushes carry no payload (VAPID only). On a push we fetch the text from /api/push/pending with
// the session cookie and show each notification; the tag (session id) lets the in-page alert and
// the push replace each other instead of stacking.

const FALLBACK = { title: "Ergane timer update", body: "Open Ergane to see your timer.", url: "/track" };

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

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
          data: { url: typeof n.url === "string" && n.url.startsWith("/") ? n.url : "/track" },
        });
      }
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.url) || "/track";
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

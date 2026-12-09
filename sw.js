/* Offline shell cache. Network-first for same-origin GETs; cross-origin
 * requests (Firebase, EmailJS) are never intercepted. */
const CACHE = "aurora-leave-v2";

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

// Push from the Cloudflare sender (push-worker/): show it even when the app
// is closed. The tag is the notification id, so the in-app copy replaces it.
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data ? event.data.text() : "" }; }
  event.waitUntil(self.registration.showNotification(d.title || "Aurora Leave", {
    body: d.body || "", icon: "icons/icon-192.png", tag: d.tag || undefined, data: { url: d.url || "employee.html" },
  }));
});

// Tapping a phone notification opens (or brings back) the employee app.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "employee.html", self.registration.scope).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const page = new URL(url).pathname.split("/").pop();
    const open = wins.find((w) => w.url.includes(page)) || wins[0];
    if (open) return open.focus();
    return self.clients.openWindow(url);
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    try {
      // Skip the HTTP cache so a deploy is picked up on the next reload.
      const response = await fetch(request, { cache: "no-store" });
      if (response.ok) {
        const cache = await caches.open(CACHE);
        cache.put(request, response.clone());
      }
      return response;
    } catch {
      const cached = await caches.match(request);
      return cached || Response.error();
    }
  })());
});

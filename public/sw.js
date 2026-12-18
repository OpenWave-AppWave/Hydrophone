// Hydrophone service worker: makes the app installable, shows an offline page when a page cannot load, and shows push
// notifications (task reminders).
// It never stores member data: pages, /api and auth are always fetched from the network; only the public offline
// page and content-hashed build files (/_next/static, immutable) are cached. Bump VERSION to drop old caches.
const VERSION = "v1";
const CACHE = `hydrophone-${VERSION}`;
const OFFLINE_URL = "/offline";

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const response = await fetch(OFFLINE_URL, { cache: "no-store", credentials: "omit" });
      if (!response.ok) throw new Error(`offline page: ${response.status}`);
      // The offline page's stylesheets and fonts, so it renders in the app's look without a connection.
      const html = await response.clone().text();
      const assets = [...new Set(html.match(/\/_next\/static\/[^"'\s)]+\.(?:css|woff2)/g) ?? [])];
      await cache.put(OFFLINE_URL, response);
      await cache.addAll(["/icon.svg", ...assets]);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith("hydrophone-") && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(async () => (await caches.match(OFFLINE_URL)) ?? Response.error()));
    return;
  }

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) (await caches.open(CACHE)).put(request, response.clone());
        return response;
      })(),
    );
  }
});

// Web Push (010). Every push shows a notification, even an unreadable one: WebKit revokes subscriptions that stay
// silent. Nothing from the payload is stored.
self.addEventListener("push", (event) => {
  let notification = { title: "Hydrophone" };
  try {
    const data = event.data?.json();
    if (data?.notification?.title) notification = data.notification;
  } catch {
    // Not JSON: the fallback title.
  }
  const { title, body, tag, lang, navigate } = notification;
  event.waitUntil(self.registration.showNotification(String(title), { body, tag, lang, icon: "/icon-192.png", data: { url: navigate } }));
});

// Opens only paths of this app (SR-009), in an open window when there is one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      let url = new URL("/", self.location.origin);
      try {
        const target = new URL(event.notification.data?.url ?? "/", self.location.origin);
        if (target.origin === self.location.origin) url = target;
      } catch {
        // Not a URL: home.
      }
      const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (open) {
        await open.focus();
        return open.navigate(url.href).catch(() => self.clients.openWindow(url.href));
      }
      return self.clients.openWindow(url.href);
    })(),
  );
});

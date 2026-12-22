// Service worker for the admin PWA: receives Web Push and handles notification taps.
importScripts("/config.js"); // defines self.API_BASE

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

async function tellPages(msg) {
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  pages.forEach((c) => c.postMessage(msg));
}

self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data && event.data.text() }; }

  const opts = {
    body: d.body || "Някой пита дали има време.",
    icon: "/admin/icon-192.png",
    badge: "/admin/icon-192.png",
    tag: d.id || "imalivreme",
    renotify: true,
    requireInteraction: !!d.id,
    data: { id: d.id || null, token: d.token || null },
  };
  // Action buttons show on Android/desktop; iOS ignores them and opens the app on tap.
  if (d.id) opts.actions = [{ action: "yes", title: "Има време" }, { action: "no", title: "Няма време" }];

  event.waitUntil(Promise.all([
    self.registration.showNotification(d.title || "Има ли време?", opts),
    tellPages({ type: "refresh" }),
  ]));
});

async function openApp() {
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const c of pages) {
    if (new URL(c.url).pathname.startsWith("/admin")) return c.focus();
  }
  return self.clients.openWindow("/admin/");
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { id, token } = event.notification.data || {};

  if (id && (event.action === "yes" || event.action === "no")) {
    event.waitUntil((async () => {
      try {
        const r = await fetch(`${self.API_BASE}/answer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, token, answer: event.action }),
        });
        if (!r.ok) return openApp();
        await tellPages({ type: "refresh" });
      } catch {
        return openApp();
      }
    })());
    return;
  }
  event.waitUntil(openApp());
});

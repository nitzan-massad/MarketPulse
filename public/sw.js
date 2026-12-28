// Shows pushed alerts while the app is closed. Payload: { title, body, url, icon, tag } (worker/push.js).
// No `fetch` handler, on purpose: caching here would serve stale market data.
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let p = {};
  try {
    p = e.data.json() || {};
  } catch {
    /* empty or not JSON: still show something, or iOS revokes the subscription */
  }
  e.waitUntil(
    self.registration.showNotification(p.title || "MarketPulse", {
      body: p.body || "You have a new alert",
      icon: p.icon || "/icon-192.png",
      badge: "/badge-96.png",
      tag: p.tag, // a push delivered twice replaces itself instead of stacking
      data: { url: p.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "/", self.location.origin).href;
  e.waitUntil(
    (async () => {
      // only tabs this worker controls: navigate() fails on the rest, and focus() uses up the tap
      const [win] = await self.clients.matchAll({ type: "window" });
      try {
        if (win) return await (await win.focus()).navigate(url);
      } catch {
        /* that page can't be navigated: open a new one */
      }
      return self.clients.openWindow(url);
    })(),
  );
});

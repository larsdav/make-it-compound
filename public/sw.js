/*
 * Compound service worker — Web Push + a minimal offline fallback.
 *
 * Deliberately conservative about caching. This SW does NOT precache or serve
 * the app shell from cache: the app is a Cloudflare Worker rendering
 * authenticated, per-user data, and serving a stale shell would show one
 * user's chrome to another or break hydration. The only fetch interception is
 * a network-FIRST navigation fallback that returns a tiny inline "you're
 * offline" page when (and only when) the network is unreachable. Everything
 * else passes straight through to the network.
 *
 * The real value here is `push` (deliver notifications to closed tabs) and
 * `notificationclick` (deep-link into the app). Payloads are produced by
 * lib/push/fanout.ts → { title, body, url, tag }.
 */

self.addEventListener("install", () => {
  // Activate immediately so push works on first load without a reload.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// ── Web Push ─────────────────────────────────────────────────────────────────

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Compound", body: event.data ? event.data.text() : "" };
  }

  const title = data.title || "Compound";
  const options = {
    body: data.body || "",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    // tag collapses repeats (e.g. the same bill reminder) into one entry.
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    data: { url: data.url || "/app" },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "/app";

  event.waitUntil(
    (async () => {
      const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Focus an existing app tab if one is open, navigating it to the target.
      for (const client of allClients) {
        if ("focus" in client) {
          try {
            await client.focus();
            if ("navigate" in client && targetUrl) await client.navigate(targetUrl);
            return;
          } catch {
            /* fall through to openWindow */
          }
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(targetUrl);
    })(),
  );
});

// ── Offline navigation fallback (network-first, no shell caching) ────────────

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline · Compound</title>
<style>html,body{height:100%;margin:0}body{display:flex;align-items:center;justify-content:center;
font-family:system-ui,sans-serif;background:#FAF8F4;color:#1A1A18;text-align:center;padding:24px}
.card{max-width:360px}h1{font-size:20px;margin:0 0 8px}p{color:#475569;margin:0 0 20px}
button{padding:12px 20px;background:#085041;color:#fff;border:0;border-radius:12px;font-weight:600;cursor:pointer}</style>
</head><body><div class="card"><h1>You're offline</h1>
<p>Compound needs a connection to load your latest numbers. Reconnect and try again.</p>
<button onclick="location.reload()">Retry</button></div></body></html>`;

self.addEventListener("fetch", (event) => {
  const req = event.request;
  // Only guard top-level navigations; let every other request hit the network
  // untouched (no caching of authenticated JSON/JS/CSS).
  if (req.mode !== "navigate") return;

  event.respondWith(
    fetch(req).catch(
      () =>
        new Response(OFFLINE_HTML, {
          status: 503,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    ),
  );
});

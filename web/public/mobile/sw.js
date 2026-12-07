// Network-only: never cache credentials, transcripts, API responses or pending writes.
// A disconnected phone shows an offline page, never a stale session or replayed approval.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request, { cache: 'no-store' }).catch(() => new Response(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Longhall offline</title><body style="font:18px sans-serif;padding:2rem;background:#f4f3ed;color:#262624"><h1>Hub unreachable</h1><p>Reconnect to your private network, then try again.</p><button onclick="location.reload()">Retry</button></body>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  )));
});

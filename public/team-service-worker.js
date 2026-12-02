self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('opsdeck-v3')).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const {request} = event;
  const url = new URL(request.url);
  if (request.mode !== 'navigate' || request.method !== 'GET' || url.origin !== self.location.origin ||
      !['/','/demo','/demo/'].includes(url.pathname)) return;
  event.respondWith(fetch(request).catch(() => new Response(`<!doctype html>
    <html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>OpsDeck · Offline</title><main><h1>OpsDeck is offline</h1>
    <p>Reconnect to open your workspace.</p><a href="/">Try again</a></main></html>`, {
    status:503, headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}
  })));
});

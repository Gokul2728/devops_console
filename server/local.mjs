import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { URL, pathToFileURL } from 'node:url';
import { InventoryError, listDroplets } from './digitalocean.mjs';

const assets = {
  'index.html': 'text/html; charset=utf-8',
  'styles.css': 'text/css; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'demo.js': 'text/javascript; charset=utf-8',
  'icons.js': 'text/javascript; charset=utf-8',
  'sw.js': 'text/javascript; charset=utf-8',
  'icon.svg': 'image/svg+xml',
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png',
  'manifest.webmanifest': 'application/manifest+json'
};

export function createLocalServer({ token = '', fetcher = fetch } = {}) {
  let cache;
  let loading;
  const discover = async () => {
    if (cache && Date.now() - cache.time < 60_000) return cache.value;
    if (!loading) {
      loading = listDroplets(token, fetcher).then(droplets => {
        cache = { time: Date.now(), value: { droplets, checkedAt: new Date().toISOString() } };
        return cache.value;
      }).finally(() => { loading = undefined; });
    }
    return loading;
  };
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const host = req.headers.host || '';
    if (!/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host)) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    const path = new URL('http://127.0.0.1' + (req.url?.startsWith('/') ? req.url : '/')).pathname;
    if (path === '/api/digitalocean/droplets') {
      if (req.headers['sec-fetch-site'] === 'cross-site' ||
          (req.headers.origin && req.headers.origin !== 'http://' + host)) {
        res.writeHead(403).end();
        return;
      }
      const header = { 'Content-Type': 'application/json; charset=utf-8' };
      try {
        const inventory = await discover();
        res.writeHead(200, header).end(JSON.stringify(inventory));
      } catch (error) {
        const known = error instanceof InventoryError;
        res.writeHead(known ? error.status : 500, header)
          .end(JSON.stringify({ error: known ? error.message : 'Local inventory could not be loaded.' }));
      }
      return;
    }
    const asset = path === '/' ? 'index.html' : path.slice(1);
    if (!Object.hasOwn(assets, asset)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const contents = await readFile(new URL('../dist/' + asset, import.meta.url));
      res.writeHead(200, { 'Content-Type': assets[asset] }).end(contents);
    } catch {
      res.writeHead(500).end();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.OPSDECK_PORT ?? 8000);
  const server = createLocalServer({ token: process.env.DIGITALOCEAN_TOKEN });
  server.listen(port, '127.0.0.1', () => console.log('OpsDeck local console: http://127.0.0.1:' + port));
}

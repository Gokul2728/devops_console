import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { URL, pathToFileURL } from 'node:url';
import { InventoryError, listDroplets } from './digitalocean.mjs';
import { listEc2 } from './aws.mjs';
import { listWorkflowRuns } from './github.mjs';

const assets = {
  'index.html': 'text/html; charset=utf-8',
  'styles.css': 'text/css; charset=utf-8',
  'connected.js': 'text/javascript; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'console-ui.js': 'text/javascript; charset=utf-8',
  'demo.js': 'text/javascript; charset=utf-8',
  'icons.js': 'text/javascript; charset=utf-8',
  'rehearsal.js': 'text/javascript; charset=utf-8',
  'sw.js': 'text/javascript; charset=utf-8',
  'icon.svg': 'image/svg+xml',
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png',
  'manifest.webmanifest': 'application/manifest+json'
};

function cachedDiscovery(read, clock) {
  let cache;
  let loading;
  return async () => {
    if (cache && clock() - cache.time < 60_000) return cache.value;
    if (!loading) {
      loading = read().then(data => {
        const time = clock();
        const value = { ...data, checkedAt: new Date(time).toISOString() };
        const partial = data.regions?.some(region => region.error);
        if (!partial) cache = { time, value };
        return value;
      }).finally(() => { loading = undefined; });
    }
    return loading;
  };
}

export function createLocalServer({
  token = '', fetcher = fetch, awsRegions = '', awsRunner, githubRepository = '', githubToken = '', clock = Date.now
} = {}) {
  const upstreams = {
    '/api/digitalocean/droplets': cachedDiscovery(async () => ({ droplets: await listDroplets(token, fetcher) }), clock),
    '/api/aws/instances': cachedDiscovery(() => listEc2(awsRegions, awsRunner), clock),
    '/api/github/workflows': cachedDiscovery(() => listWorkflowRuns(githubRepository, githubToken, fetcher), clock)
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
    if (Object.hasOwn(upstreams, path)) {
      const fetchSite = req.headers['sec-fetch-site'];
      if ((fetchSite && !['same-origin', 'none'].includes(fetchSite)) ||
          (req.headers.origin && req.headers.origin !== 'http://' + host)) {
        res.writeHead(403).end();
        return;
      }
      const header = { 'Content-Type': 'application/json; charset=utf-8' };
      try {
        const inventory = await upstreams[path]();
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
      const contents = await readFile(new URL('../public/' + asset, import.meta.url));
      res.writeHead(200, { 'Content-Type': assets[asset] }).end(contents);
    } catch {
      res.writeHead(500).end();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.OPSDECK_PORT ?? 8000);
  const server = createLocalServer({
    token: process.env.DIGITALOCEAN_TOKEN,
    awsRegions: process.env.OPSDECK_AWS_REGIONS,
    githubRepository: process.env.OPSDECK_GITHUB_REPOSITORY,
    githubToken: process.env.OPSDECK_GITHUB_TOKEN
  });
  server.listen(port, '127.0.0.1', () => console.log('OpsDeck local console: http://127.0.0.1:' + port));
}

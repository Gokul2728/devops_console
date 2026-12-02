import { mkdir, readFile, writeFile } from 'node:fs/promises';

const path = filename => new URL('../' + filename, import.meta.url);
const MIME = {
  'index.html': 'text/html; charset=utf-8',
  'styles.css': 'text/css; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'console-ui.js': 'text/javascript; charset=utf-8',
  'demo.js': 'text/javascript; charset=utf-8',
  'icons.js': 'text/javascript; charset=utf-8',
  'rehearsal.js': 'text/javascript; charset=utf-8',
  'connected.js': 'text/javascript; charset=utf-8',
  'sw.js': 'text/javascript; charset=utf-8',
  'manifest.webmanifest': 'application/manifest+json',
  'icon.svg': 'image/svg+xml',
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png'
};
const assets = Object.fromEntries(await Promise.all(Object.entries(MIME).map(async ([name, type]) =>
  ['/' + name, [type, (await readFile(path('public/' + name))).toString('base64')]]
)));
const modules = ['server/digitalocean.mjs', 'worker/ec2.mjs', 'worker/api.mjs'];
const source = await Promise.all(modules.map(async filename => {
  const body = await readFile(path(filename), 'utf8');
  // These three modules share names via their explicit, single-line imports in source.
  return body.replace(/^import .*;\r?\n/gm, '').replace(/^export (?=(?:async )?(?:function|class) )/gm, '');
}));
source.push(await readFile(path('worker/index.mjs'), 'utf8'));
const entry = 'const SITE_ASSETS = ' + JSON.stringify(assets) + ';\n' + source.join('\n');
await mkdir(path('dist/server/'), { recursive: true });
await mkdir(path('dist/.openai/'), { recursive: true });
await writeFile(path('dist/server/index.js'), entry.replace(/^import .*;\r?\n/gm, ''));
await writeFile(path('dist/.openai/hosting.json'), await readFile(path('.openai/hosting.json')));

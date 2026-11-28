import { InventoryError, listDroplets } from '../server/digitalocean.mjs';
import { isEc2Region, listHostedEc2 } from './ec2.mjs';

const apiEncoder = new TextEncoder();
const apiDecoder = new TextDecoder();
const apiProviders = ['digitalocean', 'aws'];
const apiMaxBody = 12_288;

function apiJson(data, status = 200, extraHeaders = {}) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extraHeaders }
  });
}

function apiFailure(message, status, code) {
  throw new InventoryError(message, status, code);
}

function sealContext(user, provider) {
  return apiEncoder.encode(JSON.stringify(['opsdeck-provider-v1', user, provider]));
}
function apiBase64(bytes) {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
}
function apiUnbase64(value) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}
async function providerKey(value) {
  if (!value) apiFailure('Connected mode is being configured. Use demo mode in the meantime.', 503, 'setup');
  const bytes = apiUnbase64(value);
  if (bytes.byteLength !== 32) apiFailure('Connected mode is being configured.', 503, 'setup');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function sealCredentials(key, user, provider, credentials) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: sealContext(user, provider) }, key, apiEncoder.encode(JSON.stringify(credentials))
  );
  return apiBase64(iv) + '.' + apiBase64(new Uint8Array(ciphertext));
}
export async function openCredentials(key, user, provider, value) {
  const [iv, ciphertext] = value.split('.');
  const clear = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: apiUnbase64(iv), additionalData: sealContext(user, provider) }, key, apiUnbase64(ciphertext)
  );
  return JSON.parse(apiDecoder.decode(clear));
}

async function requestBody(request) {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    apiFailure('Send connection details as JSON.', 415, 'input');
  }
  if (Number(request.headers.get('content-length')) > apiMaxBody) {
    apiFailure('Connection details are too large.', 413, 'input');
  }
  const reader = request.body?.getReader();
  if (!reader) apiFailure('Enter the provider credentials.', 400, 'input');
  let size = 0;
  let text = '';
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > apiMaxBody) apiFailure('Connection details are too large.', 413, 'input');
      text += decoder.decode(value, { stream: true });
    }
    try { return JSON.parse(text + decoder.decode()); }
    catch { apiFailure('Connection details are invalid.', 400, 'input'); }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
function checkCredentials(provider, values) {
  const valid = (value, min, max) => typeof value === 'string' && value.length >= min &&
    value.length <= max && /^[\x21-\x7e]+$/.test(value);
  if (provider === 'digitalocean') {
    if (!valid(values?.token, 16, 512)) apiFailure('Enter a scoped DigitalOcean API token.', 400, 'input');
    return { token: values.token };
  }
  const { region, accessKeyId, secretAccessKey, sessionToken } = values ?? {};
  if (!isEc2Region(region)) apiFailure('Enter an AWS commercial region, such as ap-south-1.', 400, 'input');
  if (typeof accessKeyId !== 'string' || !/^ASIA[A-Z0-9]{16}$/.test(accessKeyId) ||
      !valid(secretAccessKey, 16, 256) || !valid(sessionToken, 16, 8192)) {
    apiFailure('Enter temporary AWS credentials, including the session token.', 400, 'input');
  }
  return { region, accessKeyId, secretAccessKey, sessionToken };
}
async function readConnection(db, user, provider) {
  return db.prepare(
    'SELECT connection_id, ciphertext FROM provider_connections WHERE user_id = ? AND provider = ?'
  ).bind(user, provider).first();
}
async function discoverProvider(provider, credentials, fetcher) {
  if (provider === 'digitalocean') return { items: await listDroplets(credentials.token, fetcher), region: 'All regions', limited: false };
  const result = await listHostedEc2(credentials, fetcher);
  return { ...result, region: credentials.region };
}
function requireChange(result) {
  if (result.meta?.changes !== 1) apiFailure('This connection changed in another tab. Reload and try again.', 409, 'conflict');
}

export async function handleInventory(request, env, fetcher = fetch) {
  const url = new URL(request.url);
  const user = request.headers.get('oai-authenticated-user-id');
  if (!user) return apiJson({ error: 'Sign in to use Connected mode.', code: 'sign-in' }, 401);
  // The Sites gateway provides the signed-in identity. All database access is scoped to it.
  const origin = request.headers.get('origin');
  const siteOrigin = env.OPSDECK_SITE_ORIGIN || url.origin;
  const fetchSite = request.headers.get('sec-fetch-site');
  const mutation = request.method === 'PUT' || request.method === 'DELETE';
  if ((fetchSite && !['same-origin', 'none'].includes(fetchSite)) ||
      (origin && origin !== siteOrigin) || (mutation && origin !== siteOrigin)) {
    return apiJson({ error: 'Open Connected mode directly in OpsDeck.', code: 'origin' }, 403);
  }
  const path = url.pathname.match(/^\/api\/connections(?:\/(digitalocean|aws)(\/inventory)?)?$/);
  if (!path) return apiJson({ error: 'Unknown endpoint.', code: 'path' }, 404);
  const [, provider, inventory] = path;
  const methods = !provider || inventory ? ['GET'] : ['PUT', 'DELETE'];
  if (!methods.includes(request.method)) {
    return apiJson({ error: 'This method is unavailable.', code: 'method' }, 405, { Allow: methods.join(', ') });
  }
  try {
    if (!env.DB) apiFailure('Connected mode storage is being configured.', 503, 'setup');
    const key = await providerKey(env.OPSDECK_CONNECTION_KEY);
    if (!provider) {
      const { results } = await env.DB.prepare(
        'SELECT provider, checked_at, resource_count FROM provider_connections WHERE user_id = ?'
      ).bind(user).all();
      return apiJson({ providers: apiProviders.map(id => {
        const row = results.find(item => item.provider === id);
        return { id, connected: Boolean(row), checkedAt: row?.checked_at ?? null, count: row?.resource_count ?? null };
      }) });
    }
    const existing = await readConnection(env.DB, user, provider);
    if (request.method === 'DELETE') {
      if (existing) requireChange(await env.DB.prepare(
        'DELETE FROM provider_connections WHERE user_id = ? AND provider = ? AND connection_id = ?'
      ).bind(user, provider, existing.connection_id).run());
      return apiJson({ connected: false });
    }
    if (request.method === 'PUT') {
      const values = checkCredentials(provider, await requestBody(request));
      const result = await discoverProvider(provider, values, fetcher);
      const ciphertext = await sealCredentials(key, user, provider, values);
      const connectionId = crypto.randomUUID();
      const checkedAt = new Date().toISOString();
      const write = existing
        ? env.DB.prepare('UPDATE provider_connections SET connection_id = ?, ciphertext = ?, checked_at = ?, resource_count = ? WHERE user_id = ? AND provider = ? AND connection_id = ?')
          .bind(connectionId, ciphertext, checkedAt, result.items.length, user, provider, existing.connection_id)
        : env.DB.prepare('INSERT INTO provider_connections (connection_id, ciphertext, checked_at, resource_count, user_id, provider) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, provider) DO NOTHING')
          .bind(connectionId, ciphertext, checkedAt, result.items.length, user, provider);
      requireChange(await write.run());
      return apiJson({ ...result, checkedAt });
    }
    if (!existing) apiFailure('Connect this provider before loading inventory.', 404, 'disconnected');
    let credentials;
    try { credentials = await openCredentials(key, user, provider, existing.ciphertext); }
    catch { apiFailure('The stored connection could not be opened. Replace its credentials to reconnect.', 409, 'credentials'); }
    const result = await discoverProvider(provider, credentials, fetcher);
    const checkedAt = new Date().toISOString();
    const updated = await env.DB.prepare(
      'UPDATE provider_connections SET checked_at = ?, resource_count = ? WHERE user_id = ? AND provider = ? AND connection_id = ?'
    ).bind(checkedAt, result.items.length, user, provider, existing.connection_id).run();
    requireChange(updated);
    return apiJson({ ...result, checkedAt });
  } catch (error) {
    if (error instanceof InventoryError) return apiJson({ error: error.message, code: error.code }, error.status);
    return apiJson({ error: 'Connected mode could not complete the request. Try again.', code: 'unexpected' }, 500);
  }
}

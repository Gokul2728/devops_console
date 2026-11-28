const origin = 'https://api.digitalocean.com';
const endpoint = '/v2/droplets';
const pageSize = 200;
const maximumPages = 20;

export class InventoryError extends Error {
  constructor(message, status = 502, code = 'upstream') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function listDroplets(token, fetcher = fetch) {
  if (!token) throw new InventoryError('Set a scoped DigitalOcean token on the local server.', 503);
  const output = new Map();
  const timeout = AbortSignal.timeout(12_000);
  for (let page = 1; page <= maximumPages; page++) {
    const url = new URL(endpoint, origin);
    url.search = new URLSearchParams({ page: String(page), per_page: String(pageSize) });
    let response;
    try {
      response = await fetcher(url, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
        redirect: 'error',
        signal: timeout
      });
    } catch {
      throw new InventoryError('DigitalOcean could not be reached.');
    }
    if (response.status === 401) throw new InventoryError('DigitalOcean rejected the token. It may have expired or been revoked.', 424, 'credentials');
    if (response.status === 403) throw new InventoryError('The DigitalOcean token lacks Droplet read access.', 424, 'credentials');
    if (response.status === 429) throw new InventoryError('DigitalOcean rate limited discovery. Try again later.', 503);
    if (!response.ok) throw new InventoryError('DigitalOcean returned an inventory error.');
    let payload;
    try { payload = await response.json(); } catch { throw new InventoryError('DigitalOcean returned unreadable inventory.'); }
    if (!Array.isArray(payload?.droplets)) throw new InventoryError('DigitalOcean returned an unexpected inventory format.');
    for (const droplet of payload.droplets) {
      if (!Number.isSafeInteger(droplet?.id) || typeof droplet.name !== 'string') continue;
      output.set(droplet.id, {
        id: droplet.id,
        name: droplet.name,
        region: droplet.region?.slug ?? 'Unknown',
        state: droplet.status === 'active' ? 'Running' : droplet.status === 'off' ? 'Stopped' : (droplet.status ?? 'Unknown'),
        size: droplet.size_slug ?? 'Unknown'
      });
    }
    if (!payload.links?.pages?.next) return [...output.values()];
  }
  throw new InventoryError('Inventory exceeds the pilot’s discovery limit.');
}

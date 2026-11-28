import { handleInventory } from './api.mjs';

const csp = "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'";
export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) return handleInventory(request, env);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const assetPath = pathname === '/' ? '/index.html' : pathname;
    const asset = Object.hasOwn(SITE_ASSETS, assetPath) ? SITE_ASSETS[assetPath] : null;
    if (!asset) return new Response('Not found', { status: 404 });
    const [type, data] = asset;
    const headers = {
      'Content-Type': type,
      'Content-Security-Policy': csp,
      'Cache-Control': 'private, no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin'
    };
    const body = request.method === 'HEAD' ? null : Uint8Array.from(atob(data), char => char.charCodeAt(0));
    return new Response(body, { headers });
  }
};

import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { createVault } from './vault.mjs';

export class ConfigurationError extends Error {}

export async function setting(name, required = true) {
  const value = process.env[name];
  const file = process.env[name + '_FILE'];
  if (value && file) throw new ConfigurationError('Configure only one source for ' + name + '.');
  const result = file ? (await readFile(file,'utf8').catch(() => {
    throw new ConfigurationError('Cannot read ' + name + '_FILE.');
  })).trim() : value;
  if (required && !result) throw new ConfigurationError('Missing ' + name + '.');
  return result;
}
export async function openDatabase() {
  let connectionString = await setting('OPSDECK_DATABASE_URL');
  const password = await setting('OPSDECK_DATABASE_PASSWORD',false);
  if (password !== undefined) {
    const url = new URL(connectionString);
    if (url.password) throw new ConfigurationError('Configure only one database password source.');
    if (!password) throw new ConfigurationError('The database password is empty.');
    url.password = password;
    connectionString = url.href;
  }
  return new pg.Pool({ connectionString, max:10, connectionTimeoutMillis:5000, statement_timeout:8000,
    idle_in_transaction_session_timeout:12000 });
}
export async function openVault() {
  return createVault(JSON.parse(await setting('OPSDECK_ENCRYPTION_KEYS')));
}
export function appOrigin() {
  if (!process.env.OPSDECK_ORIGIN) throw new ConfigurationError('Missing OPSDECK_ORIGIN.');
  const value = URL.parse(process.env.OPSDECK_ORIGIN);
  const local = value && ['localhost','127.0.0.1','[::1]'].includes(value.hostname) &&
    process.env.OPSDECK_ALLOW_HTTP_LOCAL === 'true' && value.protocol === 'http:';
  if (!value || (!local && value.protocol !== 'https:') || value.username || value.password || value.pathname !== '/' ||
      value.search || value.hash) throw new ConfigurationError('Set OPSDECK_ORIGIN to the canonical HTTPS origin.');
  return { origin:value.origin, secure:!local };
}

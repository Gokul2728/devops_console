import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { appOrigin, openDatabase, openVault, setting } from './runtime.mjs';
import { connectIdentity } from './oidc.mjs';
import { createStore } from './store.mjs';
import { createTeamHandler } from './http.mjs';

async function start() {
  const { origin, secure } = appOrigin();
  const pool = await openDatabase();
  pool.on('error', () => process.stderr.write('OpsDeck lost an idle database connection.\n'));
  const check = await pool.query('SELECT version FROM opsdeck_team_migrations WHERE version = 1');
  if (!check.rowCount) throw new Error('Run the team database migration.');
  const authMethod = process.env.OPSDECK_OIDC_CLIENT_AUTH || 'client_secret_basic';
  if (!['client_secret_basic','client_secret_post'].includes(authMethod)) throw new Error('Unsupported OIDC client auth method.');
  const oidc = await connectIdentity({
    issuer:await setting('OPSDECK_OIDC_ISSUER'), clientId:await setting('OPSDECK_OIDC_CLIENT_ID'),
    clientSecret:await setting('OPSDECK_OIDC_CLIENT_SECRET'), callback:origin + '/auth/callback', authMethod
  });
  const bootstrapSubject = await setting('OPSDECK_BOOTSTRAP_SUBJECT',false);
  const handler = createTeamHandler({
    origin,secure,bootstrapSubject,oidc,store:createStore(pool),vault:await openVault(),
    onError:() => process.stderr.write('An OpsDeck team request failed.\n')
  });
  const server = createServer({ requestTimeout:30000,headersTimeout:10000 },async (incoming,outgoing) => {
    try {
      if (!incoming.url?.startsWith('/') || incoming.url.startsWith('//') || incoming.url.includes('\\')) {
        outgoing.writeHead(400).end();
        return;
      }
      const url = new URL(origin + incoming.url);
      const method = incoming.method || 'GET';
      const body = ['GET','HEAD'].includes(method) ? undefined : Readable.toWeb(incoming);
      const request = new Request(url,{ method,headers:incoming.headers,body,duplex:body ? 'half' : undefined });
      const result = await handler(request);
      for (const [name,value] of result.headers) {
        if (name !== 'set-cookie') outgoing.setHeader(name,value);
      }
      const cookies = result.headers.getSetCookie();
      if (cookies.length) outgoing.setHeader('Set-Cookie',cookies);
      outgoing.writeHead(result.status);
      if (result.body) await pipeline(Readable.fromWeb(result.body),outgoing);
      else outgoing.end();
    } catch {
      if (!outgoing.headersSent) outgoing.writeHead(500).end();
      else outgoing.destroy();
    }
  });
  const host = process.env.OPSDECK_HOST || '127.0.0.1';
  const port = Number(process.env.OPSDECK_PORT || 8000);
  server.listen(port,host,() => process.stdout.write('OpsDeck team server listening.\n'));
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,() => server.close(() => { void pool.end(); }));
}

start().catch(() => {
  process.stderr.write('OpsDeck startup failed. Check the database migration, server settings, and OIDC configuration.\n');
  process.exit(1);
});

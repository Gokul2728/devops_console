import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { handleInventory } from '../worker/api.mjs';
import { parseEc2Inventory, signedEc2Request, listHostedEc2 } from '../worker/ec2.mjs';

const migration = await readFile(new URL('../drizzle/0000_provider_connections.sql', import.meta.url), 'utf8');
const origin = 'https://opsdeck.example';
const fixture = 'dop_v1_fixture-token-123456789';
const badToken = 'dop_v1_revoked-token-123456789';
function database(db) {
  return {
    prepare(sql) {
      const query = db.prepare(sql);
      return { bind: (...args) => ({
        first: async () => query.get(...args),
        all: async () => ({ results: query.all(...args) }),
        run: async () => ({ meta: { changes: query.run(...args).changes } })
      }) };
    }
  };
}
function openTestDb(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(migration);
  const environment = {
    DB: database(db),
    OPSDECK_CONNECTION_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    OPSDECK_SITE_ORIGIN: origin
  };
  return { db, environment };
}
function request(path, { method = 'GET', user = 'account-a', values, source = origin } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (source) headers.origin = source;
  if (user) headers['oai-authenticated-user-id'] = user;
  return new Request(origin + '/api/connections' + path, {
    method, headers, body: values === undefined ? undefined : JSON.stringify(values)
  });
}
function droplets(label = 'test-droplet') {
  return Response.json({ droplets: [{ id: 17, name: label, status: 'active', region: { slug: 'blr1' }, size_slug: 's-small',
    networks: { v4: [{ ip_address: '192.0.2.10' }] } }] });
}

test('connected APIs require a visitor identity and same-origin mutations', async () => {
  assert.equal((await handleInventory(request('', { user: null }), {})).status, 401);
  assert.equal((await handleInventory(request('/digitalocean', { method: 'PUT', source: null }), {})).status, 403);
  assert.equal((await handleInventory(request('', { source: 'https://other.example' }), {})).status, 403);
  assert.equal((await handleInventory(request('/aws/inventory', { method: 'DELETE' }), {})).status, 405);
  assert.equal((await handleInventory(request('', {}), {})).status, 503);
});

test('DigitalOcean discovery encrypts tokens, filters metadata, and isolates connected accounts', async t => {
  const { db, environment } = openTestDb(t);
  const upstream = async (url, options) => {
    assert.equal(new URL(url).origin, 'https://api.digitalocean.com');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer ' + fixture);
    return droplets();
  };
  const created = await handleInventory(request('/digitalocean', { method: 'PUT', values: { token: fixture } }), environment, upstream);
  assert.equal(created.status, 200);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  const returned = await created.json();
  assert.deepEqual(returned.items, [{ id: 17, name: 'test-droplet', region: 'blr1', state: 'Running', size: 's-small' }]);
  assert.doesNotMatch(JSON.stringify(returned), /192\.0\.2|fixture-token/);
  const stored = db.prepare('SELECT * FROM provider_connections').get();
  assert.doesNotMatch(JSON.stringify(stored), /fixture-token/);
  assert.ok(stored.ciphertext.includes('.'));

  const other = await handleInventory(request('', { user: 'account-b' }), environment, upstream);
  assert.equal((await other.json()).providers[0].connected, false);
  const own = await handleInventory(request(''), environment, upstream);
  assert.equal((await own.json()).providers[0].connected, true);
  const listed = await handleInventory(request('/digitalocean/inventory'), environment, upstream);
  assert.equal((await listed.json()).items.length, 1);
  const replay = db.prepare('UPDATE provider_connections SET user_id = ?').run('account-b');
  assert.equal(replay.changes, 1);
  const wrongAccount = await handleInventory(request('/digitalocean/inventory', { user: 'account-b' }), environment, upstream);
  assert.equal(wrongAccount.status, 409);
});

test('failed replacement preserves current credentials and revoked tokens produce a safe error', async t => {
  const { db, environment } = openTestDb(t);
  const save = token => request('/digitalocean', { method: 'PUT', values: { token } });
  await handleInventory(save(fixture), environment, async () => droplets());
  const before = db.prepare('SELECT ciphertext FROM provider_connections').get().ciphertext;
  const denied = await handleInventory(save(badToken), environment, async () => new Response(badToken, { status: 401 }));
  assert.equal(denied.status, 424);
  const failure = await denied.json();
  assert.equal(failure.code, 'credentials');
  assert.match(failure.error, /expired or been revoked/);
  assert.doesNotMatch(JSON.stringify(failure), /revoked-token-123/);
  assert.equal(db.prepare('SELECT ciphertext FROM provider_connections').get().ciphertext, before);
  const revoked = await handleInventory(request('/digitalocean/inventory'), environment, async () => new Response('', { status: 403 }));
  assert.equal(revoked.status, 424);
  const disconnected = await handleInventory(request('/digitalocean', { method: 'DELETE' }), environment);
  assert.equal((await disconnected.json()).connected, false);
  assert.equal((await handleInventory(request('/digitalocean/inventory'), environment)).status, 404);
});

test('in-flight refresh cannot overwrite a newly rotated connection', async t => {
  const { environment } = openTestDb(t);
  const save = token => request('/digitalocean', { method: 'PUT', values: { token } });
  await handleInventory(save(fixture), environment, async () => droplets());
  let arrive;
  let finish;
  const oldReady = new Promise(resolve => { arrive = resolve; });
  const oldContinue = new Promise(resolve => { finish = resolve; });
  const refresh = handleInventory(request('/digitalocean/inventory'), environment, async () => {
    arrive();
    await oldContinue;
    return droplets();
  });
  await oldReady;
  await handleInventory(save('dop_v1_rotated-fixture-token-12345'), environment, async () => droplets('new-account'));
  finish();
  assert.equal((await refresh).status, 409);
});

const awsCredentials = {
  region: 'ap-south-1', accessKeyId: 'ASIAEXAMPLEKEYABCDEF',
  secretAccessKey: 'fixture-secret-access-key', sessionToken: 'fixture-session-token'
};
const ec2Response = `<?xml version="1.0" encoding="UTF-8"?>
<DescribeInstancesResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
  <requestId>example</requestId>
  <reservationSet><item><instancesSet><item>
    <instanceId>i-123</instanceId><instanceType>t3.small</instanceType>
    <instanceState><code>16</code><name>running</name></instanceState>
    <privateIpAddress>192.0.2.10</privateIpAddress>
    <tagSet><item><key>Name</key><value>API &amp; Worker</value></item></tagSet>
  </item></instancesSet></item></reservationSet><nextToken>page-next</nextToken>
</DescribeInstancesResponse>`;

test('EC2 requests sign the session credential and body without sending its secret', async () => {
  const body = 'Action=DescribeInstances&Version=2016-11-15&MaxResults=100';
  const req = await signedEc2Request(awsCredentials, body, new Date('2026-11-28T10:01:02Z'));
  assert.equal(req.url, 'https://ec2.ap-south-1.amazonaws.com/');
  assert.equal(req.method, 'POST');
  assert.equal(req.headers.get('x-amz-security-token'), awsCredentials.sessionToken);
  assert.equal(req.headers.get('x-amz-date'), '20261128T100102Z');
  assert.doesNotMatch(JSON.stringify([...req.headers]), /fixture-secret-access-key/);
  const scope = '20261128/ap-south-1/ec2/aws4_request';
  const digest = async value => Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(value))).toString('hex');
  const names = 'content-type;host;x-amz-date;x-amz-security-token';
  const canonical = 'POST\n/\n\ncontent-type:' + req.headers.get('content-type') +
    '\nhost:ec2.ap-south-1.amazonaws.com\nx-amz-date:20261128T100102Z\nx-amz-security-token:fixture-session-token\n\n' +
    names + '\n' + await digest(body);
  const signatureKey = ['20261128', 'ap-south-1', 'ec2', 'aws4_request'].reduce((key, part) =>
    createHmac('sha256', key).update(part).digest(), Buffer.from('AWS4' + awsCredentials.secretAccessKey));
  const string = 'AWS4-HMAC-SHA256\n20261128T100102Z\n' + scope + '\n' + await digest(canonical);
  const signature = createHmac('sha256', signatureKey).update(string).digest('hex');
  assert.equal(req.headers.get('authorization').split('Signature=')[1], signature);
});

test('EC2 pagination keeps the selected region and normalizes displayed fields', async () => {
  assert.equal(parseEc2Inventory(ec2Response, 'ap-south-1').nextToken, 'page-next');
  assert.throws(() => parseEc2Inventory('<!DOCTYPE x><DescribeInstancesResponse/>', 'ap-south-1'));
  let count = 0;
  const result = await listHostedEc2(awsCredentials, async req => {
    const params = new URLSearchParams(await req.text());
    assert.equal(params.get('Action'), 'DescribeInstances');
    count++;
    assert.equal(params.get('NextToken'), count === 1 ? null : 'page-next');
    return new Response(count === 1 ? ec2Response : ec2Response.replace('<nextToken>page-next</nextToken>', ''));
  });
  assert.equal(count, 2);
  assert.deepEqual(result, {
    items: [{ id: 'i-123', name: 'API & Worker', region: 'ap-south-1', state: 'running', size: 't3.small' }],
    limited: false
  });
});

test('built worker serves the demo shell and only allows approved assets', async () => {
  const worker = (await import('../dist/server/index.js')).default;
  const root = await worker.fetch(new Request(origin), {});
  assert.match(await root.text(), /OpsDeck/);
  assert.match(root.headers.get('content-security-policy'), /form-action 'self'/);
  const connected = await worker.fetch(new Request(origin + '/connected.js'), {});
  assert.match(await connected.text(), /createConnected/);
  assert.equal((await worker.fetch(new Request(origin + '/worker/api.mjs'), {})).status, 404);
  assert.equal((await worker.fetch(request('', { user: null }), {})).status, 401);
});

test('AWS connected workspace persists one validated temporary session', async t => {
  const { db, environment } = openTestDb(t);
  const upstream = async req => {
    assert.equal(req.headers.get('x-amz-security-token'), awsCredentials.sessionToken);
    return new Response(ec2Response.replace('<nextToken>page-next</nextToken>', ''));
  };
  const invalid = await handleInventory(request('/aws', {
    method: 'PUT', values: { ...awsCredentials, sessionToken: '' }
  }), environment, upstream);
  assert.equal(invalid.status, 400);
  const response = await handleInventory(request('/aws', { method: 'PUT', values: awsCredentials }), environment, upstream);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.region, 'ap-south-1');
  assert.equal(result.items[0].size, 't3.small');
  assert.doesNotMatch(JSON.stringify(result), /fixture-session-token|fixture-secret-access-key/);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM provider_connections').get()), /fixture-session-token|fixture-secret-access-key/);
  const expired = await handleInventory(request('/aws/inventory'), environment, async () =>
    new Response('<Response><Errors><Error><Code>ExpiredToken</Code></Error></Errors></Response>', { status: 400 }));
  assert.equal(expired.status, 424);
  assert.equal((await expired.json()).code, 'credentials');
});

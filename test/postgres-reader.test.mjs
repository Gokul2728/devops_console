import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import Cursor from 'pg-cursor';
import { TeamError } from '../team/errors.mjs';
import { postgresRead } from '../team/postgres-reader.mjs';
import { pgReaderSandbox } from './pg-reader-sandbox.mjs';

const base = {provider:'postgresql',host:'127.0.0.1',port:1,database:'fixture',username:'reader',
  objects:[{schema:'approved',name:'items',fields:['id','label']}]};
const password = 'unused-fixture-password';
const object = 'approved.items';
const safe = (status,pattern) => e => {
  assert.ok(e instanceof TeamError);
  assert.equal(e.status,status,e.message);
  if (pattern) assert.match(e.message,pattern);
  assert.doesNotMatch(e.message,/unused-fixture|fixture_reader|127\.0\.0\.1|private_note|O'Brien/);
  return true;
};

async function localServer(t,handler) {
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close',() => sockets.delete(socket));
    socket.on('error',() => {});
    handler(socket);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => {
    for (const socket of sockets) socket.destroy();
    server.close(resolve);
  }));
  return {...base,port:server.address().port};
}

test('unsupported syntax and references outside the selected object fail before connecting',async t => {
  const target = await localServer(t,socket => { socket.destroy(); assert.fail('denied SQL contacted the provider'); });
  const read = sql => postgresRead(target,password,'query',{object,sql});
  for (const sql of [
    'UPDATE approved.items SET label = label', 'SELECT id FROM items; SELECT label FROM items',
    'WITH sample AS (SELECT id FROM items) SELECT id FROM sample',
    'SELECT count(id) FROM items', 'SELECT id AS number FROM items', 'SELECT id FROM items AS i',
    'SELECT id FROM items JOIN labels ON items.id = labels.id', 'SELECT DISTINCT label FROM items',
    'SELECT id FROM items UNION SELECT id FROM items', 'SELECT id FROM items FOR UPDATE',
    'SELECT id FROM items LIMIT 2 OFFSET 4', 'SELECT id FROM items WHERE id = 10000000000000001'
  ]) await assert.rejects(read(sql),safe(400));
  for (const sql of ['SELECT private_note FROM items','SELECT id FROM other.items',
    'SELECT id FROM items WHERE private_note = 1','SELECT id FROM items ORDER BY private_note']) {
    await assert.rejects(read(sql),safe(403));
  }
});

test('destinations, paging, SQL size and credentials cannot be supplied or widened by query input',async t => {
  const target = await localServer(t,socket => { socket.destroy(); assert.fail('invalid input contacted the provider'); });
  for (const extra of [{host:'localhost'},{page:0},{page:10001,pageSize:2},{pageSize:1001},
    {sql:'SELECT id FROM items',page:2},{sql:' '.repeat(4096)+'SELECT id FROM items'}]) {
    await assert.rejects(postgresRead(target,password,'query',{object,...extra},{limits:{rows:2000}}),safe(400));
  }
  await assert.rejects(postgresRead(target,password,'query',{object:'other.items'}),safe(403));
  await assert.rejects(postgresRead({...target,host:''},password,'metadata',{}),safe(424));
  await assert.rejects(postgresRead(target,'','metadata',{}),safe(400));
  await assert.rejects(postgresRead(target,password,'test',{database:'other'}),safe(400));
  await assert.rejects(postgresRead(target,password,'metadata',{},{signal:AbortSignal.abort()}),safe(409,/cancel/i));
});

test('a permitted selection still requires TLS; a plaintext server receives only SSLRequest',async t => {
  const received = [];
  const target = await localServer(t,socket => {
    socket.on('data',b => {
      received.push(b);
      if (received.length === 1) socket.write('N');
    });
  });
  await assert.rejects(postgresRead(target,password,'query',{
    object,sql:`SELECT "id", label FROM approved.items WHERE id >= 2 AND label = 'O''Brien' ORDER BY id DESC LIMIT 10;`
  }),safe(502,/TLS/));
  assert.equal(Buffer.concat(received).toString('hex'),'0000000804d2162f');
  const disconnected = await localServer(t,socket => socket.destroy());
  await assert.rejects(postgresRead(disconnected,password,'test'),safe(502,/unreachable/));
});

test('abort and hard deadline disconnect a stalled negotiation without waiting for a provider response',{timeout:10000},async t => {
  let arrived,closed;
  const target = await localServer(t,socket => {
    socket.once('data',() => arrived.resolve());
    socket.once('close',() => closed.resolve());
  });
  for (const manual of [true,false]) {
    arrived = Promise.withResolvers(); closed = Promise.withResolvers();
    const controller = new AbortController();
    const done = assert.rejects(postgresRead(target,password,'metadata',{},
      {signal:controller.signal,limits:{ms:manual ? 5000 : 200}}),safe(manual ? 409 : 504));
    await arrived.promise;
    if (manual) controller.abort();
    await done;
    await closed.promise;
  }
});

test('PostgreSQL 16 isolated verified-TLS sandbox',{skip:process.env.OPSDECK_TEST_PG_READER_DOCKER !== '1' &&
  'Set OPSDECK_TEST_PG_READER_DOCKER=1 with postgres:16-alpine and OpenSSL available.',timeout:120000},async t => {
  const {target,password:secret,admin,connectReader} = await pgReaderSandbox(t);
  const read = (op,input = {},opts = {}) => postgresRead(target,secret,op,input,opts);
  const query = (sql,limits) => read('query',{object,sql},{limits});

  await t.test('rejects untrusted TLS, hostname mismatch and invalid credentials without engine details',async () => {
    const {ca,...untrusted} = target;
    await assert.rejects(postgresRead(untrusted,secret,'test'),safe(502,/TLS/));
    await assert.rejects(postgresRead({...target,host:'localhost'},secret,'test'),safe(502,/TLS/));
    await assert.rejects(postgresRead(target,secret+'x','test'),safe(424,/identity/i));
  });
  await t.test('a real approved read distinguishes missing schema USAGE from missing SELECT (42501)',async () => {
    await assert.rejects(read('test'),safe(424,/42501.*schema USAGE/));
    await admin.query('GRANT USAGE ON SCHEMA approved TO fixture_reader');
    await assert.rejects(read('test'),safe(424,/42501.*SELECT/));
    await admin.query(`GRANT SELECT(id,label,body,raw) ON approved.items TO fixture_reader;
      GRANT SELECT(label) ON approved.heap TO fixture_reader;
      GRANT SELECT(id,label) ON approved.item_view TO fixture_reader;
      GRANT SELECT ON approved.session_view TO fixture_reader`);
    assert.deepEqual(await read('test',{}, {limits:{rows:1}}),{verified:true});
  });
  await t.test('identity scope is enforced by PostgreSQL and rechecked for reads',async () => {
    const db = await connectReader();
    try {
      assert.equal((await db.query('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0].ssl,true);
      for (const sql of ['SELECT private_note FROM approved.items','UPDATE approved.items SET label=label WHERE false',
        'SELECT approved.fixture_constant()']) await assert.rejects(db.query(sql),{code:'42501'});
    } finally { await db.end(); }
    const observed = await read('query',{object:'approved.session_view',sql:'SELECT * FROM session_view'},
      {limits:{ms:60000}});
    assert.deepEqual(observed.rows,[['on','30000','1500']]);
    for (const privilege of ['UPDATE(label) ON approved.items','SELECT(private_note) ON approved.items',
      'EXECUTE ON FUNCTION approved.fixture_constant()']) {
      await admin.query(`GRANT ${privilege} TO fixture_reader`);
      try { await assert.rejects(query('SELECT id FROM approved.items'),safe(424,/dedicated read-only/)); }
      finally { await admin.query(`REVOKE ${privilege} FROM fixture_reader`); }
    }
  });
  await t.test('catalog metadata contains approved fields and simple indexes/constraints, not hidden fields',async () => {
    const result = await read('metadata');
    assert.deepEqual(result.objects.map(o => o.name),['items','heap','item_view','session_view']);
    const [items,,view] = result.objects;
    assert.deepEqual(items.fields,[{name:'id',type:'int4'},{name:'label',type:'text'},{name:'body',type:'text'},{name:'raw',type:'bytea'}]);
    assert.ok(items.indexes.some(i => i.primary && i.stable && i.fields.join() === 'id'));
    assert.ok(items.constraints.some(c => c.type === 'check' && c.fields.join() === 'id'));
    assert.equal(view.kind,'view');
    assert.doesNotMatch(JSON.stringify(result),/private_note|café|O'Brien/);
    await assert.rejects(read('metadata',{}, {limits:{bytes:450}}),safe(413));
  });
  await t.test('stable browsing, read-only views, explicit SQL, literal values and bounded pagination',async () => {
    const first = await read('query',{object,page:1,pageSize:2});
    assert.deepEqual(first,{columns:['id','label','body','raw'],rows:[['1','café',null,null],['2',"O'Brien",'second','\\x1234']],truncated:'page',hasMore:true});
    const second = await read('query',{object,page:2,pageSize:2});
    assert.deepEqual(second.rows.map(r => r[0]),['3','4']);
    const selected = await query(`SELECT id, label FROM approved.items WHERE id >= 2 AND label = 'O''Brien' ORDER BY id DESC LIMIT 1`);
    assert.deepEqual(selected,{columns:['id','label'],rows:[['2',"O'Brien"]],truncated:null,hasMore:false});
    const limited = await query('SELECT id FROM approved.items ORDER BY id',{rows:2});
    assert.deepEqual(limited,{columns:['id'],rows:[['1'],['2']],truncated:'rows',hasMore:true});
    const empty = await query('SELECT * FROM approved.items WHERE id = 0');
    assert.deepEqual(empty,{columns:first.columns,rows:[],truncated:null,hasMore:false});
    await assert.rejects(read('query',{object:'approved.heap',page:1,pageSize:1}),safe(400,/non-null unique key/));
    assert.deepEqual((await read('query',{object:'approved.item_view',sql:'SELECT id FROM item_view ORDER BY id LIMIT 1'})).rows,[['1']]);
  });
  await t.test('oversized compressed and escaped text become sentinels before any driver data row is buffered',async t => {
    const wire = [];
    const handle = Cursor.prototype.handleDataRow;
    t.mock.method(Cursor.prototype,'handleDataRow',function(msg) {
      wire.push(msg.fields.map(s => s === null ? null : Buffer.byteLength(s)));
      return handle.call(this,msg);
    });
    const {rows:[physical]} = await admin.query('SELECT pg_column_size(body) AS compressed,octet_length(body) AS raw FROM approved.items WHERE id=99');
    assert.ok(physical.compressed < physical.raw);
    for (const [id,bytes] of [[90,500],[99,500],[99,10*1024*1024]]) {
      const bounded = await query(`SELECT body FROM items WHERE id = ${id}`,{bytes});
      assert.deepEqual(bounded,{columns:['body'],rows:[],truncated:'bytes',hasMore:true});
      assert.deepEqual(wire.pop(),[null]);
    }
    const small = await query('SELECT label,body FROM items WHERE id <= 4 ORDER BY id',{bytes:252});
    assert.equal(small.truncated,'bytes');
    assert.ok(small.rows.length > 0 && small.rows.length < 4);
    assert.ok(Buffer.byteLength(JSON.stringify({...small,elapsedMs:30000,checkedAt:new Date().toISOString(),
      correlationId:'0'.repeat(36)})) <= 252);
  });
  await t.test('lock waits time out; revocation-style abort disconnects a waiting query and its portal',async () => {
    await admin.query('BEGIN');
    try {
      await admin.query('LOCK TABLE approved.items IN ACCESS EXCLUSIVE MODE');
      await assert.rejects(query('SELECT id FROM items',{ms:7000}),safe(504,/lock wait/));
      const controller = new AbortController();
      const done = assert.rejects(read('query',{object,sql:'SELECT id FROM items'},
        {signal:controller.signal,limits:{ms:7000}}),safe(409,/cancel/i));
      let found = false;
      // pg_stat_clear_snapshot ensures the blocker sees the new reader even inside this transaction.
      for (let i=0;i<35;i++) {
        await admin.query('SELECT pg_stat_clear_snapshot()');
        const {rowCount} = await admin.query("SELECT 1 FROM pg_stat_activity WHERE application_name='opsdeck-pg-reader' AND wait_event_type='Lock'");
        if (rowCount) { found = true; break; }
        await sleep(20);
      }
      controller.abort();
      await done;
      assert.ok(found,'observed the TLS reader waiting on the fixture lock');
      for (let i=0;i<75;i++) {
        await admin.query('SELECT pg_stat_clear_snapshot()');
        const {rowCount} = await admin.query("SELECT 1 FROM pg_stat_activity WHERE application_name='opsdeck-pg-reader'");
        if (!rowCount) return;
        await sleep(40);
      }
      assert.fail('a fixture reader session remained connected');
    } finally { await admin.query('ROLLBACK'); }
  });
});

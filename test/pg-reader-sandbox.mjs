import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

function command(program,args,options = {}) {
  const result = spawnSync(program,args,{encoding:'utf8',windowsHide:true,timeout:20000,...options});
  if (result.error || result.status !== 0) throw new Error(`Isolated PostgreSQL fixture: ${program} failed (${result.error?.code ?? result.status}).`);
  return result.stdout.trim();
}

function certificate() {
  let exe = 'openssl';
  if (process.platform === 'win32' && spawnSync(exe,['version'],{windowsHide:true}).error?.code === 'ENOENT') {
    exe = resolve(command('git',['--exec-path']),'..','..','bin','openssl.exe');
  }
  const output = command(exe,['req','-x509','-newkey','rsa:2048','-sha256','-nodes','-days','1',
    '-subj','/CN=pg-reader-fixture.invalid','-addext','subjectAltName=IP:127.0.0.1','-keyout','-','-out','-']);
  const key = output.match(/-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----/)?.[0];
  const ca = output.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)?.[0];
  if (!ca || !key) throw new Error('Isolated PostgreSQL fixture: OpenSSL did not generate disposable TLS material.');
  return {ca,key};
}

export async function pgReaderSandbox(t) {
  const name = 'pg-reader-'+randomUUID();
  const adminPassword = randomBytes(24).toString('hex');
  const password = randomBytes(24).toString('hex');
  const {ca,key} = certificate();
  // No host mounts or real target variables; the only published endpoint is an ephemeral loopback port.
  const id = command('docker',['run','--pull=never','--detach','--rm','--name',name,
    '--publish','127.0.0.1::5432','--tmpfs','/var/lib/postgresql/data:rw,nosuid,nodev',
    '--env','POSTGRES_DB=reader_fixture','--env','POSTGRES_PASSWORD',
    'postgres:16-alpine','sh','-ec',`until [ -f /var/lib/postgresql/tls/ready ]; do sleep 0.1; done
    exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/var/lib/postgresql/tls/server.crt
      -c ssl_key_file=/var/lib/postgresql/tls/server.key -c log_min_error_statement=panic`.replace(/\n\s+-c/g,' -c')],
    {env:{...process.env,POSTGRES_PASSWORD:adminPassword}});
  let admin;
  t.after(async () => {
    try { await admin?.end(); } finally { command('docker',['rm','--force',id]); }
  });
  const inside = (args,options) => command('docker',['exec','-i',id,...args],options);
  inside(['sh','-ec','umask 077; mkdir -p /var/lib/postgresql/tls; cat > /var/lib/postgresql/tls/server.key'],{input:key+'\n'});
  inside(['sh','-ec','cd /var/lib/postgresql/tls; cat > server.crt; chown -R postgres:postgres .; touch ready'],{input:ca+'\n'});
  const expires = Date.now()+45000;
  while (spawnSync('docker',['exec',id,'pg_isready','-h','127.0.0.1','-q'],{windowsHide:true,timeout:3000}).status !== 0) {
    if (Date.now() >= expires) throw new Error('The isolated PostgreSQL fixture did not become ready.');
    await sleep(200);
  }
  const binding = command('docker',['port',id,'5432/tcp']);
  if (!/^127\.0\.0\.1:\d+$/.test(binding)) throw new Error('The isolated PostgreSQL fixture must bind only loopback.');
  const target = {id:'pg-test',workspace:'test',provider:'postgresql',label:'Disposable fixture',environment:'development',
    host:'127.0.0.1',port:Number(binding.split(':')[1]),database:'reader_fixture',username:'fixture_reader',ca,objects:[
      {schema:'approved',name:'items',fields:['id','label','body','raw']},
      {schema:'approved',name:'heap',fields:['label']},
      {schema:'approved',name:'item_view',fields:['id','label']},
      {schema:'approved',name:'session_view',fields:['read_only','statement_ms','lock_ms']}
    ]};
  const connect = async (user,secret) => {
    const db = new pg.Client({host:target.host,port:target.port,database:target.database,user,password:secret,
      application_name:'pg-reader-fixture-control',ssl:{ca,rejectUnauthorized:true},connectionTimeoutMillis:5000});
    await db.connect();
    return db;
  };
  admin = await connect('postgres',adminPassword);
  await admin.query(`
    CREATE ROLE fixture_reader LOGIN PASSWORD '${password}';
    CREATE SCHEMA approved;
    CREATE TABLE approved.items (id integer PRIMARY KEY CHECK(id>0),label text NOT NULL,
      body text,raw bytea,private_note text);
    CREATE INDEX private_note_idx ON approved.items(private_note);
    CREATE TABLE approved.heap(label text UNIQUE);
    CREATE VIEW approved.item_view WITH (security_invoker=true) AS SELECT id,label FROM approved.items;
    CREATE VIEW approved.session_view WITH (security_invoker=true) AS SELECT current_setting('transaction_read_only') AS read_only,
      (SELECT setting FROM pg_settings WHERE name='statement_timeout') AS statement_ms,
      (SELECT setting FROM pg_settings WHERE name='lock_timeout') AS lock_ms;
    CREATE FUNCTION approved.fixture_constant() RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT 1';
    REVOKE EXECUTE ON FUNCTION approved.fixture_constant() FROM PUBLIC;
    INSERT INTO approved.items VALUES (1,'café',NULL,NULL,'hidden'),(2,'O''Brien','second',decode('1234','hex'),NULL),
      (3,'three','third',NULL,NULL),(4,'four','fourth',NULL,NULL),
      (90,'escapes',repeat(chr(10),180),NULL,NULL),(99,'large',repeat('x',8*1024*1024),NULL,NULL);
    INSERT INTO approved.heap VALUES ('fixture'),(NULL);
  `);
  return {target,password,admin,connectReader:() => connect(target.username,password)};
}

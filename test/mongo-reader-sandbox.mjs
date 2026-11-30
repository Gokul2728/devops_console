import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { MongoClient } from 'mongodb';

const image = 'mongo:8.0.16@sha256:4b58ebcb1dc7a7b4e84cd8ce9098d48764ae4478876898ff9551acf2ac4a6a6d';
const docker = (args,options) => execFileSync('docker',args,{
  encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:60000,...options
}).trim();
const password = () => randomBytes(32).toString('base64url');
const start = `
set -eu
cd /data/configdb
umask 077
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=OpsDeck-Test-CA -keyout ca.key -out ca.crt >/dev/null 2>&1
openssl req -new -newkey rsa:2048 -nodes -subj /CN=localhost -keyout server.key -out server.csr >/dev/null 2>&1
printf '%s\\n' 'subjectAltName=DNS:localhost' 'extendedKeyUsage=serverAuth,clientAuth' >server.ext
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 1 -extfile server.ext -out server.crt >/dev/null 2>&1
cat server.key server.crt >server.pem
rm ca.key server.key server.csr
exec mongod --bind_ip_all --nounixsocket --auth --tlsMode requireTLS --tlsCertificateKeyFile /data/configdb/server.pem --tlsCAFile /data/configdb/ca.crt --tlsAllowConnectionsWithoutCertificates --setParameter enableTestCommands=1 --wiredTigerCacheSizeGB 0.25
`;

export async function mongoSandbox(t) {
  const name = 'opsdeck-mongo-reader-'+randomUUID();
  const adminPassword = password(), readerPassword = password(), writerPassword = password();
  // No host mounts, fixed ports, production settings, or credentials in docker arguments.
  docker(['run','--detach','--rm','--name',name,'--publish','127.0.0.1::27017','--tmpfs','/data/db',
    '--tmpfs','/data/configdb','--entrypoint','bash',image,'-ec',start],{timeout:180000});
  t.after(() => docker(['rm','--force',name]));
  const inside = ['exec','-i',name,'mongosh','--norc','--quiet','--tlsCAFile','/data/configdb/ca.crt',
    'mongodb://localhost/admin?directConnection=true&tls=true&serverSelectionTimeoutMS=800','--file','/dev/stdin'];
  let ready = false;
  for (let i=0; i<20 && !ready; i++) {
    try { docker(inside,{input:'db.runCommand({ping:1});',timeout:5000}); ready = true; }
    catch { await sleep(250); }
  }
  if (!ready) throw new Error('Isolated TLS MongoDB did not become ready.');
  try {
    docker(inside,{input:`db.createUser({user:'fixture_admin',pwd:${JSON.stringify(adminPassword)},roles:['root']});`});
  } catch { throw new Error('Isolated MongoDB user initialization failed.'); }
  const ca = docker(['exec',name,'cat','/data/configdb/ca.crt']);
  const port = Number(docker(['port',name,'27017/tcp']).split(':').at(-1));
  const options = {tls:true,ca,directConnection:true,serverSelectionTimeoutMS:4000,connectTimeoutMS:4000};
  const uri = `mongodb://localhost:${port}/`;
  const admin = new MongoClient(uri,{...options,authSource:'admin',auth:{username:'fixture_admin',password:adminPassword}});
  const db = admin.db('fixture');
  try {
    await db.command({createRole:'records_only',roles:[],privileges:[
      {resource:{db:'fixture',collection:'records'},actions:['find','listIndexes']}]});
    for (const [user,pwd,role] of [['fixture_reader',readerPassword,'records_only'],['native_reader',readerPassword,'read'],
      ['fixture_writer',writerPassword,'readWrite']]) await db.command({createUser:user,pwd,roles:[role]});
  } catch {
    await admin.close();
    throw new Error('Could not provision isolated MongoDB roles.');
  }
  const target = {id:'sandbox',workspace:'sandbox',provider:'mongodb',label:'Fixture',environment:'development',
    host:'localhost',port,database:'fixture',username:'fixture_reader',ca,objects:[{name:'records',fields:['_id','score','details','note']}]};
  return {admin,db,target,readerPassword,writerPassword,reader:() => new MongoClient(uri,{
    ...options,authSource:'fixture',auth:{username:'fixture_reader',password:readerPassword}
  })};
}

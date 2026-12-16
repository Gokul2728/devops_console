import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, verify } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { githubWorkflowAction } from '../team/github-actions.mjs';
import { createTeamHandler } from '../team/http.mjs';
import { createStore, migrate } from '../team/store.mjs';
import { loadTargetRegistry, workflowPolicy } from '../team/target-registry.mjs';
import { createVault } from '../team/vault.mjs';
import { executeWorkflowOperation, workflowExecutorBinding } from '../team/workflow-executor.mjs';
import { permitsWorkflowRequest } from '../team/workflow-policy.mjs';
import { operationsPage } from '../public/team-operations.js';

const workspace = '11111111-1111-4111-8111-111111111111';
const member = '22222222-2222-4222-8222-222222222222';
const readerKeys = generateKeyPairSync('rsa',{modulusLength:2048});
const writerKeys = generateKeyPairSync('rsa',{modulusLength:2048});
const pem = keys => keys.privateKey.export({type:'pkcs8',format:'pem'});
const image = 'sha256:' + 'c'.repeat(64);
const providerText = 'fixture-private-provider-detail';

async function keyFiles(t) {
  const directory = await mkdtemp(join(tmpdir(),'opsdeck-workflow-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const reader = join(directory,'reader.pem'), writer = join(directory,'writer.pem');
  await writeFile(reader,pem(readerKeys));
  await writeFile(writer,pem(writerKeys));
  return {reader,writer};
}
const source = (keyFile,overrides = {}) => ({id:'release-history',workspace,provider:'github',label:'Release history',
  environment:'staging',appId:100,installationId:200,repositoryId:700,repository:'example/app',privateKeyFile:keyFile,
  workflows:{'45':'Deploy app'},...overrides});
const grant = (overrides = {}) => ({workspace,source:'release-history',environment:'staging',operator:member,workflow:45,
  actions:['dispatch','cancel','rerun'],refs:['main'],inputs:{target:{values:['droplet','ec2']},image:{format:'digest'}},...overrides});
const registryText = (keyFile,grants,targets = [source(keyFile)]) => JSON.stringify({targets,workflowGrants:grants});

test('workflow grants pin a mapped workflow, exact refs and typed inputs to one member and environment',async t => {
  const {reader} = await keyFiles(t);
  const registry = await loadTargetRegistry(registryText(reader,[grant()]));
  const policy = workflowPolicy(registryText('/not/read/by/the/executor.pem',[grant()]));
  const [compiled] = registry.workflowGrants;
  assert.match(compiled.digest,/^[0-9a-f]{64}$/);
  assert.equal(policy.grants[0].digest,compiled.digest);
  assert.equal(policy.targets.get(workspace+'/release-history').digest,registry.targets.get(workspace+'/release-history').digest);
  assert.equal(policy.targets.get(workspace+'/release-history').privateKey,undefined);
  const edited = await loadTargetRegistry(registryText(reader,[grant({refs:['main','release/v1']})]));
  assert.notEqual(edited.workflowGrants[0].digest,compiled.digest);
  for (const invalid of [
    grant({source:'unregistered'}),grant({environment:'production'}),grant({workflow:46}),grant({refs:[]}),
    grant({refs:['../main']}),grant({refs:['-x']}),grant({refs:['main.lock']}),grant({actions:['cancel'],refs:['main'],inputs:{}}),
    grant({actions:['cancel'],refs:[],inputs:{target:{values:['ec2']}}}),grant({inputs:{target:{pattern:'.*'}}}),
    grant({inputs:{['__proto__']:{values:['x']}}}),grant({actions:['delete']}),grant({repository:'example/other'})
  ]) {
    await assert.rejects(loadTargetRegistry(registryText(reader,[invalid])),/Invalid OPSDECK_TARGET_REGISTRY/);
  }
  await assert.rejects(loadTargetRegistry(registryText(reader,[grant(),grant()])),/duplicate workflow grant/);
  const dispatch = {action:'dispatch',ref:'main',inputs:{target:'ec2',image}};
  assert.equal(permitsWorkflowRequest(compiled,dispatch),true);
  for (const denied of [{...dispatch,ref:'dev'},{...dispatch,inputs:{target:'gcp'}},{...dispatch,inputs:{image:'latest'}},
    {...dispatch,inputs:{debug:'true'}},{...dispatch,runId:5},{action:'cancel',ref:'main',runId:5},{action:'cancel',runId:0},
    {action:'rerun',runId:5,inputs:{target:'ec2'}}]) assert.equal(permitsWorkflowRequest(compiled,denied),false,JSON.stringify(denied));
  assert.equal(permitsWorkflowRequest(compiled,{action:'cancel',runId:12345678901}),true);
  await assert.rejects(workflowExecutorBinding({workspace,source:'release-history',appId:900,installationId:901,privateKeyFile:'writer.pem'}),
    /Invalid workflow executor binding/);
});

function github(overrides = {}) {
  const target = {id:'release-history',workspace,provider:'github',environment:'staging',appId:100,installationId:200,
    repositoryId:700,repository:'example/app',workflows:{'45':'Deploy app'},...overrides.target};
  const executor = {appId:900,installationId:901,privateKey:pem(writerKeys),...overrides.executor};
  const repo = {id:700,full_name:'example/app'};
  const calls = [];
  const state = {install:{id:901,app_id:900,suspended_at:null,repository_selection:'selected',permissions:{actions:'write',metadata:'read'}},
    run:{id:12345678901,workflow_id:45,repository:repo},respond:null};
  const fetcher = async (url,options) => {
    const call = {method:options.method,path:url.pathname,body:options.body,headers:new Headers(options.headers)};
    calls.push(call);
    const custom = state.respond?.(call);
    if (custom !== undefined) return typeof custom === 'function' ? custom() : custom;
    if (call.path === '/app/installations/901') return Response.json(state.install);
    if (call.path === '/app/installations/901/access_tokens') return Response.json({token:'fixture-write-token',
      expires_at:new Date(Date.now()+3600000).toISOString(),permissions:{actions:'write',metadata:'read'},repository_selection:'selected',
      repositories:[repo]},{status:201});
    if (call.path === '/installation/repositories') return Response.json({total_count:1,repositories:[repo]});
    if (call.path === '/repos/example/app/actions/runs/12345678901') return Response.json(state.run);
    if (call.path === '/repos/example/app/actions/workflows/45/dispatches') {
      return Response.json({workflow_run_id:23456789012,run_url:'https://api.github.com/x',html_url:'https://github.com/x'});
    }
    if (call.path.endsWith('/cancel')) return new Response(null,{status:202});
    if (call.path.endsWith('/rerun')) return new Response(null,{status:201});
    return new Response(providerText,{status:404});
  };
  const act = op => githubWorkflowAction(target,executor,op,{fetcher});
  const mutations = () => calls.filter(call => /\/(?:dispatches|cancel|rerun)$/.test(call.path));
  return {target,executor,calls,state,act,mutations};
}

test('the executor App sends each approved workflow change once with an Actions write token for one repository',async () => {
  const dispatch = {action:'dispatch',workflowId:45,ref:'main',inputs:{target:'ec2'},runId:null};
  let f = github();
  const sent = await f.act(dispatch);
  assert.deepEqual(sent,{status:'submitted',detail:'GitHub accepted the dispatch and created the run.',reference:'23456789012',runId:23456789012});
  assert.deepEqual(f.calls.map(call => [call.method,call.path]),[['GET','/app/installations/901'],
    ['POST','/app/installations/901/access_tokens'],['GET','/installation/repositories'],
    ['POST','/repos/example/app/actions/workflows/45/dispatches']]);
  const [lookup,mint,,post] = f.calls;
  const [h,p,s] = lookup.headers.get('authorization').slice(7).split('.');
  assert.equal(Number(JSON.parse(Buffer.from(p,'base64url')).iss),900);
  assert.ok(verify('RSA-SHA256',Buffer.from(h+'.'+p),writerKeys.publicKey,Buffer.from(s,'base64url')));
  assert.deepEqual(JSON.parse(mint.body),{repository_ids:[700],permissions:{actions:'write'}});
  assert.deepEqual(JSON.parse(post.body),{ref:'main',inputs:{target:'ec2'}});
  assert.equal(post.headers.get('authorization'),'Bearer fixture-write-token');

  f = github();
  assert.equal((await f.act({action:'cancel',workflowId:45,runId:12345678901,ref:null,inputs:{}})).status,'submitted');
  assert.deepEqual(f.mutations().map(call => [call.path,call.body]),[['/repos/example/app/actions/runs/12345678901/cancel',undefined]]);
  f = github();
  f.state.run.workflow_id = 99;
  assert.deepEqual(await f.act({action:'rerun',workflowId:45,runId:12345678901,ref:null,inputs:{}}),
    {status:'failed',detail:'The run does not belong to the approved repository and workflow.',reference:null,runId:null});
  assert.equal(f.mutations().length,0);

  for (const [response,status] of [[() => new Response(providerText,{status:500}),'uncertain'],
    [() => new Response(providerText,{status:422}),'failed'],[() => new Response(providerText,{status:429}),'failed'],
    [() => { throw new TypeError('socket reset'); },'uncertain']]) {
    f = github();
    f.state.respond = call => call.path.endsWith('/dispatches') ? response : undefined;
    const outcome = await f.act(dispatch);
    assert.equal(outcome.status,status);
    assert.equal(f.mutations().length,1,'never replays a workflow change');
    assert.doesNotMatch(JSON.stringify(outcome),new RegExp(providerText+'|socket reset|fixture-write-token'));
  }
  f = github();
  f.state.install.permissions.actions = 'read';
  assert.equal((await f.act(dispatch)).status,'failed');
  assert.equal(f.mutations().length,0);
  f = github({executor:{appId:100}});
  assert.match((await f.act(dispatch)).detail,/separate from the read-only source App/);
  assert.equal(f.calls.length,0);
});

test('Operations pages escape provider fields and show review controls only to approvers',() => {
  const base = {id:randomUUID(),label:'Release <history>',repository:'example/app',workflow_id:45,workflow_label:'Deploy <app>',
    action:'dispatch',ref:'main',inputs:{target:'ec2'},run_id:null,requester:member,requester_email:'operator@example.test',
    reviewer:null,status:'pending',environment:'staging',expires_at:new Date().toISOString()};
  const workflows = {operations:[base,{...base,id:randomUUID(),status:'submitted',run_id:23456789012,outcome:'GitHub accepted the dispatch.'}],
    options:[{connection:randomUUID(),label:'Release history',repository:'example/app',workflow:45,workflowLabel:'Deploy app',
      environment:'staging',actions:['dispatch','cancel'],refs:['main'],inputs:{target:{values:['droplet','ec2']},image:{format:'digest'}}}]};
  const servers = {operations:[],options:[]};
  const approver = operationsPage(servers,workflows,'approver','all');
  assert.match(approver,/Release &lt;history&gt;/);
  assert.doesNotMatch(approver,/<history>|<app>/);
  assert.match(approver,/Requested by operator@example\.test/);
  assert.equal(approver.match(/data-act="approve-workflow"/g).length,1);
  assert.match(approver,/href="https:\/\/github\.com\/example\/app\/actions\/runs\/23456789012"/);
  const operator = operationsPage(servers,workflows,'operator','all');
  assert.doesNotMatch(operator,/approve-workflow/);
  assert.match(operator,/data-workflow-request/);
  assert.match(operator,/<option>ec2<\/option>/);
  assert.match(operator,/pattern="sha256:\[0-9a-f\]\{64\}"/);
  assert.doesNotMatch(operationsPage(servers,workflows,'operator','production'),/data-workflow-request|Release/);
});

const databaseUrl = process.env.OPSDECK_TEST_DATABASE_URL;
test('workflow requests need a grant, a read grant and an independent approval, and execute once under current policy',
  {skip:!databaseUrl,timeout:30000},async t => {
    const schema = 'workflow_'+randomBytes(8).toString('hex');
    const role = schema+'_runtime';
    const root = new pg.Pool({connectionString:databaseUrl});
    const db = new pg.Pool({connectionString:databaseUrl,options:'-c search_path='+schema});
    const runtime = new pg.Pool({connectionString:databaseUrl,options:'-c search_path='+schema+' -c role='+role});
    t.after(async () => {
      await Promise.all([db.end(),runtime.end()]);
      try {
        await root.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
        await root.query('DROP ROLE IF EXISTS '+role);
      } finally { await root.end(); }
    });
    await root.query('CREATE SCHEMA '+schema);
    await root.query('CREATE ROLE '+role+' NOLOGIN');
    await root.query('GRANT USAGE ON SCHEMA '+schema+' TO '+role);
    await migrate(db,'Workflow operations');
    const grants = await readFile(new URL('../team/migrations/staging-runtime-grants.sql',import.meta.url),'utf8');
    await db.query(grants.replaceAll('opsdeck_runtime',role));
    const store = createStore(runtime);
    assert.ok(await store.ready());
    await db.query('UPDATE opsdeck_workspaces SET id=$1',[workspace]);
    const users = {};
    for (const [name,workspaceRole] of [['owner','owner'],['operator','operator'],['other','operator'],['approver','approver'],
      ['viewer','viewer'],['auditor','auditor']]) {
      const id = name === 'operator' ? member : randomUUID(), token = randomBytes(32).toString('base64url');
      await db.query('INSERT INTO opsdeck_users VALUES ($1,$2,$3,$4)',[id,'https://identity.example',name,name+'@example.test']);
      await db.query('INSERT INTO opsdeck_memberships VALUES ($1,$2,$3)',[workspace,id,workspaceRole]);
      await store.saveSession(createHash('sha256').update(token).digest('hex'),id);
      users[name] = {id,cookie:'__Host-opsdeck_session='+token};
    }
    const {reader,writer} = await keyFiles(t);
    const text = registryText(reader,[grant()]);
    const registry = await loadTargetRegistry(text);
    const origin = 'https://team.example';
    const handler = createTeamHandler({origin,store,vault:createVault({active:'k',keys:{k:randomBytes(32).toString('base64')}}),
      oidc:{},registry,sourceAdapters:{github:async () => ({verified:true})}});
    const call = async (name,path,method = 'GET',body) => {
      const response = await handler(new Request(origin+'/team/api/workspaces/'+workspace+path,{method,
        headers:{Cookie:users[name].cookie,Origin:origin,...(body ? {'Content-Type':'application/json'} : {})},
        body:body ? JSON.stringify(body) : undefined}));
      return {status:response.status,body:await response.json()};
    };
    const {body:{id:sourceId}} = await call('owner','/sources','POST',{targetId:'release-history'});
    assert.equal((await call('operator','/workflow-operations')).body.options.length,0,'a read grant is required');
    assert.equal((await call('owner','/sources/'+sourceId+'/access/'+member,'PUT',{level:'read'})).status,200);
    const {body:{options:[option]}} = await call('operator','/workflow-operations');
    assert.deepEqual([option.connection,option.workflowLabel,option.refs],[sourceId,'Deploy app',['main']]);
    assert.equal((await call('viewer','/workflow-operations')).status,403);
    assert.equal((await call('auditor','/workflow-operations')).status,200);
    const dispatch = {connection:sourceId,workflow:45,action:'dispatch',ref:'main',inputs:{target:'ec2',image}};
    assert.equal((await call('operator','/workflow-operations','POST',{...dispatch,ref:'dev'})).status,400);
    assert.equal((await call('operator','/workflow-operations','POST',{...dispatch,connection:randomUUID()})).status,403);
    assert.equal((await call('other','/workflow-operations','POST',dispatch)).status,403);
    assert.equal((await call('operator','/workflow-operations','POST',{...dispatch,repository:'example/other'})).status,400);
    const {status:created,body:{id}} = await call('operator','/workflow-operations','POST',dispatch);
    assert.equal(created,201);
    assert.equal((await call('operator','/workflow-operations/'+id+'/approved','POST')).status,403);
    assert.equal((await call('approver','/workflow-operations/'+id+'/approved','POST')).status,200);
    assert.equal((await call('approver','/workflow-operations/'+id+'/approved','POST')).status,409);

    const policy = workflowPolicy(text);
    const binding = await workflowExecutorBinding({workspace,source:'release-history',appId:900,installationId:901,privateKeyFile:writer});
    const acted = [];
    const act = async (target,executor,op) => {
      acted.push({repository:target.repository,appId:executor.appId,...op});
      return {status:'submitted',detail:'GitHub accepted the dispatch and created the run.',reference:'23456789012',runId:23456789012};
    };
    await assert.rejects(executeWorkflowOperation(runtime,id,policy,{...binding,source:'other-source'},act));
    assert.equal((await executeWorkflowOperation(runtime,id,policy,binding,act)).runId,23456789012);
    await assert.rejects(executeWorkflowOperation(runtime,id,policy,binding,act),/unavailable/);
    assert.deepEqual(acted,[{repository:'example/app',appId:900,action:'dispatch',ref:'main',inputs:{target:'ec2',image},runId:null,workflowId:45}]);
    const listed = (await call('approver','/workflow-operations')).body.operations.find(op => op.id === id);
    assert.deepEqual([listed.status,listed.run_id,listed.requester_email,listed.reviewer_email],
      ['submitted',23456789012,'operator@example.test','approver@example.test']);
    const {rows:[audited]} = await db.query("SELECT outcome,details FROM opsdeck_audit_events WHERE action='workflow.dispatch'");
    assert.deepEqual([audited.outcome,audited.details.runId,audited.details.status],['success',23456789012,'submitted']);

    // Approvals bind the exact policy. Editing the grant fails closed before GitHub is contacted.
    const cancel = (await call('operator','/workflow-operations','POST',{connection:sourceId,workflow:45,action:'cancel',runId:12345678901})).body.id;
    assert.equal((await call('approver','/workflow-operations/'+cancel+'/approved','POST')).status,200);
    await assert.rejects(executeWorkflowOperation(runtime,cancel,workflowPolicy(registryText(reader,[grant({refs:['main','release']})])),binding,act));
    assert.equal(acted.length,1);

    const revoked = (await call('operator','/workflow-operations','POST',{connection:sourceId,workflow:45,action:'rerun',runId:12345678901})).body.id;
    assert.equal((await call('owner','/sources/'+sourceId+'/access/'+member,'DELETE')).status,200);
    assert.equal((await call('approver','/workflow-operations/'+revoked+'/approved','POST')).status,409);
    assert.equal((await call('approver','/workflow-operations')).body.operations.find(op => op.id === revoked).status,'cancelled');
    await call('owner','/sources/'+sourceId+'/access/'+member,'PUT',{level:'read'});
    const demoted = (await call('operator','/workflow-operations','POST',dispatch)).body.id;
    assert.equal((await call('owner','/members/'+member,'PATCH',{role:'viewer'})).status,200);
    assert.equal((await call('auditor','/workflow-operations')).body.operations.find(op => op.id === demoted).status,'cancelled');
    assert.equal((await call('owner','/members/'+member,'PATCH',{role:'operator'})).status,200);
    await call('owner','/sources/'+sourceId+'/access/'+member,'PUT',{level:'read'});
    const orphaned = (await call('operator','/workflow-operations','POST',dispatch)).body.id;
    assert.equal((await call('owner','/sources/'+sourceId,'DELETE')).status,200);
    assert.equal((await call('auditor','/workflow-operations')).body.operations.find(op => op.id === orphaned).status,'cancelled');
  });

import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';
import { TeamError } from '../team/errors.mjs';
import { githubRead } from '../team/github-history.mjs';

const keys = generateKeyPairSync('rsa',{modulusLength:2048});
const pem = keys.privateKey.export({type:'pkcs8',format:'pem'});
const secret = 'fixture-binding-not-a-personal-access-token';
const privateText = 'fixture-private-provider-detail';
const sha = 'a4'.repeat(20);
let sequence = 0;

function fixture() {
  const n = ++sequence;
  const repository = 'Example/Selected';
  const target = {id:'sandbox',workspace:'team',provider:'github',label:'Actions',environment:'production',
    appId:100+n,installationId:1000+n,repositoryId:700,repository,privateKey:pem,workflows:{18:'Billing'}};
  const repo = {id:700,full_name:repository};
  const install = {id:target.installationId,app_id:target.appId,suspended_at:null,repository_selection:'selected',
    permissions:{actions:'read',metadata:'read'}};
  const token = {token:'fixture-installation-token',expires_at:new Date(Date.now()+3600000).toISOString(),
    repository_selection:'selected',permissions:{actions:'read',metadata:'read'},repositories:[repo]};
  const appPath = '/app/installations/'+target.installationId;
  const root = `/repos/${repository}/actions`;
  const link = `https://github.com/${repository}/actions/runs/50`;
  const run = {id:50,run_attempt:2,repository:repo,head_repository:{id:800,full_name:'Contributor/Fork'},
    workflow_id:18,name:'Deploy',head_branch:'release/ops&qa',head_sha:sha,actor:{login:'operator',email:privateText},
    event:'workflow_dispatch',run_started_at:'2026-03-19T13:40:00Z',updated_at:'2026-03-19T13:41:00Z',
    status:'completed',conclusion:'success',html_url:link,environment:'not-deployment-evidence',logs_url:privateText};
  const attempt = {...run,run_attempt:1,conclusion:'failure',html_url:link+'/attempts/1'};
  const jobs = [72,74].map(id=>({id,run_id:50,run_attempt:1,name:'Check '+id,status:'completed',conclusion:'failure',
    started_at:run.run_started_at,completed_at:run.updated_at,html_url:`${link}/job/${id}`,steps:[{name:privateText}]}));
  const calls = [];
  const f = {target,repo,install,token,appPath,root,run,attempt,jobs,calls};
  const page = (key,items,url) => {
    const size = Number(url.searchParams.get('per_page')), i = (Number(url.searchParams.get('page'))-1)*size;
    return Response.json({total_count:items.length,[key]:items.slice(i,i+size)});
  };
  const fetcher = async (url,options) => {
    const req = {path:url.pathname,url:new URL(url),...options,headers:new Headers(options.headers)};
    calls.push(req);
    const custom = f.respond?.(req);
    if (custom !== undefined) return custom;
    if (req.path === appPath) return Response.json(install);
    if (req.path === appPath+'/access_tokens') return Response.json(token,{status:201});
    if (req.path === '/installation/repositories') return Response.json({total_count:1,repositories:[repo]});
    if (req.path === root+'/runs' || req.path === root+'/workflows/18/runs') return page('workflow_runs',[run],url);
    if (req.path === root+'/runs/50/attempts/1') return Response.json(attempt);
    if (req.path === root+'/runs/50/attempts/1/jobs') return page('jobs',jobs,url);
    return new Response(privateText,{status:404});
  };
  f.read = (operation,input,opts) => githubRead(target,secret,operation,input,{fetcher,...opts});
  return f;
}

function status(code) {
  return error => {
    assert.ok(error instanceof TeamError);
    assert.equal(error.status,code);
    for (const text of [secret,privateText,'fixture-installation-token','PRIVATE KEY','https://unselected.invalid']) {
      assert.ok(!error.message.includes(text));
    }
    return true;
  };
}

test('rejects unselected repositories, destinations, credentials and invalid selectors before any request', async () => {
  const f = fixture();
  for (const [operation,input,expected] of [
    ['history',{repository:'Example/Unselected'},403],['history',{installationId:f.target.installationId},400],
    ['history',{url:'https://unselected.invalid/'},400],['test',{token:secret},400],
    ['jobs',{runId:50,attempt:'1/jobs'},400],['jobs',{runId:50},400],['rerun',{runId:50},400],
    ['history',{page:0},400],['history',{workflow:'a/b'},400],['history',{status:'unknown'},400],
    ['history',{from:'2026-02-30'},400],['history',{from:'2026-03-19',to:'2026-03-01'},400]
  ]) await assert.rejects(f.read(operation,input),status(expected));
  f.target.repository = 'Example/..';
  await assert.rejects(f.read('test',{}),status(503));
  assert.equal(f.calls.length,0);
});

test('enrollment uses a verifiable RSA App JWT, a read-only single-repo installation token and a real Actions check', async () => {
  const f = fixture();
  f.respond = req => req.path === f.root+'/runs' ? Response.json({total_count:0,workflow_runs:[]}) : undefined;
  const result = await f.read('test',{});
  assert.equal(result.verified,true);
  assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
  assert.deepEqual(f.calls.map(c=>[c.method,c.path]),[
    ['GET',f.appPath],['POST',f.appPath+'/access_tokens'],['GET','/installation/repositories'],['GET',f.root+'/runs']
  ]);
  const [lookup,mint,repos,runs] = f.calls;
  for (const call of f.calls) {
    assert.equal(call.url.origin,'https://api.github.com');
    assert.equal(call.redirect,'error');
    assert.equal(call.cache,'no-store');
    assert.ok(call.signal instanceof AbortSignal);
    assert.ok(![...call.headers.values(),call.body,call.url.href].join(' ').includes(secret));
  }
  const jwt = lookup.headers.get('authorization');
  assert.ok(jwt.startsWith('Bearer '));
  const [h,p,s] = jwt.slice(7).split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h,'base64url')),{alg:'RS256',typ:'JWT'});
  const claims = JSON.parse(Buffer.from(p,'base64url')), now = Date.now()/1000;
  assert.equal(Number(claims.iss),f.target.appId);
  assert.ok(claims.iat <= now && claims.exp > now && claims.exp <= now+600);
  assert.ok(verify('RSA-SHA256',Buffer.from(h+'.'+p),keys.publicKey,Buffer.from(s,'base64url')));
  assert.equal(mint.headers.get('authorization'),jwt);
  assert.deepEqual(JSON.parse(mint.body),{repository_ids:[700],permissions:{actions:'read'}});
  for (const call of [repos,runs]) assert.equal(call.headers.get('authorization'),'Bearer '+f.token.token);
  assert.equal(repos.url.searchParams.get('per_page'),'2');
  assert.equal(runs.url.searchParams.get('per_page'),'1');
  assert.ok(!JSON.stringify(result).includes(f.token.token));
});

test('history forwards vetted filters, pages exact run attempts, and only exposes verified evidence', async () => {
  const f = fixture();
  f.respond = ({path,url}) => {
    if (path === f.root+'/workflows/18/runs') {
      const run = url.searchParams.get('page') === '1' ? f.run : {...f.run,id:52,html_url:'https://unselected.invalid/run/52'};
      return Response.json({workflow_runs:[run],total_count:2},{headers:{Link:'<https://unselected.invalid/>; rel="next"'}});
    }
  };
  const filters = {repository:'example/SELECTED',workflow:'18',ref:'release/ops&qa',status:'success',
    from:'2026-03-18T19:00:00-05:00',to:'2026-03-19'};
  const opts = {limits:{rows:1}};
  const first = await f.read('history',filters,opts);
  assert.deepEqual(first.runs,[{id:50,attempt:2,repository:f.target.repository,workflow:'Deploy',workflowId:18,
    application:'Billing',ref:'release/ops&qa',sha,actor:'operator',event:'workflow_dispatch',
    startedAt:'2026-03-19T13:40:00Z',updatedAt:'2026-03-19T13:41:00Z',status:'completed',conclusion:'success',
    url:f.run.html_url,environment:null}]);
  assert.equal(first.hasMore,true);
  assert.deepEqual(Object.fromEntries(f.calls.at(-1).url.searchParams),{
    per_page:'1',page:'1',branch:'release/ops&qa',status:'success',created:'2026-03-19T00:00:00Z..2026-03-19T23:59:59Z'
  });
  const second = await f.read('history',{...filters,page:'2'},opts);
  assert.equal(second.runs[0].id,52);
  assert.equal(second.runs[0].url,null);
  assert.equal(second.hasMore,false);
  assert.equal(f.calls.at(-1).url.searchParams.get('page'),'2');
  assert.ok(f.calls.every(c=>c.url.origin === 'https://api.github.com'));
  f.respond = undefined;
  delete f.target.workflows;
  delete f.run.run_attempt;
  delete f.run.run_started_at;
  delete f.run.html_url;
  const unknown = (await f.read('history',{})).runs[0];
  for (const key of ['application','environment','attempt','startedAt','url']) assert.equal(unknown[key],null);
});

test('reads the selected earlier attempt and its paged jobs rather than presenting the latest rerun as that attempt', async () => {
  const f = fixture();
  f.jobs[1].html_url = `https://github.com/${f.target.repository}/actions/runs/999/job/74`;
  const input = {runId:'50',attempt:1};
  const first = await f.read('jobs',input,{limits:{rows:1}});
  assert.equal(first.run.attempt,1);
  assert.equal(first.run.conclusion,'failure');
  assert.equal(first.run.url,f.attempt.html_url);
  assert.equal(first.hasMore,true);
  assert.deepEqual(first.jobs,[{id:72,name:'Check 72',status:'completed',conclusion:'failure',
    startedAt:f.run.run_started_at,completedAt:f.run.updated_at,url:f.jobs[0].html_url}]);
  const second = await f.read('jobs',{...input,page:2},{limits:{rows:1}});
  assert.equal(second.hasMore,false);
  assert.equal(second.jobs[0].id,74);
  assert.equal(second.jobs[0].url,null);
  assert.deepEqual(f.calls.slice(-2).map(c=>c.path),[f.root+'/runs/50/attempts/1',f.root+'/runs/50/attempts/1/jobs']);
  assert.equal(f.calls.at(-1).url.searchParams.get('page'),'2');
  f.jobs[0].run_attempt = 2;
  await assert.rejects(f.read('jobs',input),status(502));
  f.attempt.run_attempt = 2;
  await assert.rejects(f.read('jobs',input),status(502));
  assert.equal(f.calls.at(-1).path,f.root+'/runs/50/attempts/1');
});

test('rechecks effective selection on each read and fails closed on revoked, replaced or extra repositories', async () => {
  const f = fixture();
  await f.read('history',{});
  for (const repositories of [[],[{...f.repo,id:499}],[{...f.repo,full_name:'Example/Renamed'}],[f.repo,{id:499,full_name:'Example/Other'}]]) {
    f.respond = ({path}) => path === '/installation/repositories' ? Response.json({total_count:repositories.length,repositories}) : undefined;
    await assert.rejects(f.read('jobs',{runId:50,attempt:1}),status(424));
    assert.deepEqual(f.calls.slice(-3).map(c=>c.path),[f.appPath,f.appPath+'/access_tokens','/installation/repositories']);
  }
  f.respond = undefined;
  f.run.repository = {...f.repo,id:499};
  await assert.rejects(f.read('history',{}),status(424));
  f.respond = ({path}) => path === f.root+'/runs' ? new Response(privateText,{status:401}) : undefined;
  await assert.rejects(f.read('history',{}),status(424));
});

test('rejects suspended installations and expired or over-broad grants before they can read data', async () => {
  for (const [where,patch] of [
    ['install',{suspended_at:'2026-03-01T10:00:00Z'}],['install',{id:99}],['install',{app_id:99}],
    ['install',{repository_selection:'all'}],['install',{permissions:{metadata:'read'}}],
    ['token',{expires_at:new Date(Date.now()-1000).toISOString()}],['token',{expires_at:'2099-01-01T00:00:00Z'}],
    ['token',{permissions:{actions:'write'}}],['token',{permissions:{actions:'read',contents:'read'}}],
    ['token',{repository_selection:'all'}],['token',{repositories:[{id:701,full_name:'Example/Unselected'}]}]
  ]) {
    const f = fixture();
    Object.assign(f[where],patch);
    await assert.rejects(f.read('history',{}),status(424));
    assert.equal(f.calls.at(-1).path,where === 'install' ? f.appPath : f.appPath+'/access_tokens');
  }
});

test('uses one bounded retry budget across installation, mint and membership; never replays an ambiguous token mint', async () => {
  const f = fixture(), seen = new Set();
  f.respond = ({path}) => {
    if (!seen.has(path)) {
      seen.add(path);
      return new Response(privateText,{status:429,headers:{'retry-after':'0'}});
    }
  };
  await assert.rejects(f.read('history',{}),status(429));
  assert.deepEqual(f.calls.map(c=>c.path),[f.appPath,f.appPath,f.appPath+'/access_tokens',f.appPath+'/access_tokens','/installation/repositories']);
  const g = fixture();
  g.respond = ({path}) => path.endsWith('/access_tokens') ? new Response(privateText,{status:503}) : undefined;
  await assert.rejects(g.read('test',{}),status(502));
  assert.deepEqual(g.calls.map(c=>c.method),['GET','POST']);
});

test('long primary, secondary and Retry-After limits suppress subsequent reads without contacting GitHub', async () => {
  for (const [code,headers,text] of [
    [403,{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(Math.ceil(Date.now()/1000)+120)},privateText],
    [403,{},'You have exceeded a secondary rate limit. '+privateText],[429,{'retry-after':'120'},privateText]
  ]) {
    const f = fixture();
    f.respond = ({path}) => path === f.root+'/runs' ? new Response(text,{status:code,headers}) : undefined;
    await assert.rejects(f.read('history',{}),status(429));
    const count = f.calls.length;
    await assert.rejects(f.read('jobs',{runId:50,attempt:1}),status(429));
    assert.equal(f.calls.length,count);
  }
});

test('rejects redirects, bounds streamed responses and cancels in-progress reads without disclosing error bodies', async () => {
  const f = fixture();
  f.respond = () => Response.redirect('https://unselected.invalid/',307);
  await assert.rejects(f.read('history',{}),status(502));
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].redirect,'error');
  let stopped = false;
  f.respond = ({path}) => path === f.root+'/runs' ? new Response(new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(4096)); }, cancel() { stopped = true; }
  })) : undefined;
  await assert.rejects(f.read('history',{},{limits:{bytes:2048}}),status(413));
  assert.equal(stopped,true);
  const controller = new AbortController();
  const {promise,resolve} = Promise.withResolvers();
  stopped = false;
  f.respond = ({path}) => path === f.root+'/runs' ? new Response(new ReadableStream({
    pull() { resolve(); }, cancel() { stopped = true; }
  })) : undefined;
  const pending = f.read('history',{},{signal:controller.signal});
  await promise;
  controller.abort(new Error(privateText));
  await assert.rejects(pending,status(409));
  assert.equal(stopped,true);
});

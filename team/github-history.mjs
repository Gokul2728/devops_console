import { createPrivateKey, sign } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { TeamError } from './errors.mjs';

const api = 'https://api.github.com';
const apiVersion = '2026-03-10';
const pageSize = 25;
const maxPage = 1000;
const ceilings = { ms:30000, bytes:5 * 1024 * 1024, rows:1000 };
const statuses = new Set(['completed','action_required','cancelled','failure','neutral','skipped','stale','success',
  'timed_out','in_progress','queued','requested','waiting','pending']);
const cooldowns = new Map();
const positive = value => Number.isSafeInteger(value) && value > 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const denied = () => new TeamError(424,'GitHub rejected the installation, selected repository, or Actions read permission.');
const malformed = () => new TeamError(502,'GitHub returned an unexpected response.');
const rateLimited = () => new TeamError(429,'GitHub rate limited this read. Try again later.');
const tooLarge = () => new TeamError(413,'GitHub history exceeds the read limit. Narrow the scope or page size.');
const invalid = () => new TeamError(400,'Invalid GitHub history filters, page, or run attempt.');
const misconfigured = () => new TeamError(503,'The registered GitHub App target is not configured correctly.');

function integer(value) {
  const n = typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) ? Number(value) : value;
  if (!positive(n)) throw invalid();
  return n;
}

function dateBound(value, end) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > 35 ||
      !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.test(value)) throw invalid();
  const day = value.slice(0,10);
  const midnight = new Date(day+'T00:00:00Z');
  if (!Number.isFinite(+midnight) || midnight.toISOString().slice(0,10) !== day) throw invalid();
  const time = value === day ? +midnight + (end ? 86399000 : 0) : Date.parse(value);
  if (!Number.isFinite(time)) throw invalid();
  // GitHub's created search and run timestamps have one-second precision.
  return new Date((end ? Math.floor : Math.ceil)(time/1000)*1000).toISOString().replace('.000Z','Z');
}

function selection(target, operation, input, size) {
  const fields = { test:[], history:['page','repository','workflow','ref','status','from','to'], jobs:['runId','attempt','page'] };
  if (!Object.hasOwn(fields,operation)) throw new TeamError(400,'Unsupported GitHub read operation.');
  if (!record(input) || ![null,Object.prototype].includes(Object.getPrototypeOf(input)) ||
      !Object.keys(input).every(key => fields[operation].includes(key))) throw invalid();
  if (input.repository !== undefined && (typeof input.repository !== 'string' ||
      input.repository.toLowerCase() !== target.repository.toLowerCase())) {
    throw new TeamError(403,'That repository is not selected for this source.');
  }
  const page = input.page === undefined ? 1 : integer(input.page);
  if (page > maxPage) throw invalid();
  const query = new URLSearchParams({ per_page:String(size),page:String(page) });
  const root = `/repos/${target.repository}/actions`;
  if (operation === 'jobs') {
    const runId = integer(input.runId), attempt = integer(input.attempt);
    const attemptPath = `${root}/runs/${runId}/attempts/${attempt}`;
    return { page,runId,attempt,attemptPath,path:attemptPath+'/jobs',query };
  }
  let path = root+'/runs', workflowId = null;
  if (input.workflow !== undefined && input.workflow !== '') {
    workflowId = integer(input.workflow);
    path = `${root}/workflows/${workflowId}/runs`;
  }
  if (input.ref !== undefined && input.ref !== '') {
    if (typeof input.ref !== 'string' || input.ref.length > 255 || /[\s\x00-\x1f\x7f]/.test(input.ref)) throw invalid();
    query.set('branch',input.ref);
  }
  if (input.status !== undefined && input.status !== '') {
    if (!statuses.has(input.status)) throw invalid();
    query.set('status',input.status);
  }
  const from = dateBound(input.from,false), to = dateBound(input.to,true);
  if (from && to && Date.parse(from) > Date.parse(to)) throw invalid();
  if (from || to) query.set('created',from && to ? `${from}..${to}` : from ? '>='+from : '<='+to);
  const cap = query.has('branch') || query.has('status') || query.has('created') ? 1000 : Infinity;
  if ((page-1)*size >= cap) throw invalid();
  return { page,path,query,workflowId,cap };
}

export function appJwt(target) {
  try {
    const key = createPrivateKey(target.privateKey);
    if (key.asymmetricKeyType !== 'rsa') throw misconfigured();
    const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const now = Math.floor(Date.now()/1000);
    const content = encode({alg:'RS256',typ:'JWT'})+'.'+encode({iat:now-60,exp:now+540,iss:String(target.appId)});
    return content+'.'+sign('RSA-SHA256',Buffer.from(content),key).toString('base64url');
  } catch { throw misconfigured(); }
}

export function matchesRepo(repo, target) {
  return repo?.id === target.repositoryId && typeof repo.full_name === 'string' &&
    repo.full_name.toLowerCase() === target.repository.toLowerCase();
}

function cooldown(scope) {
  const until = cooldowns.get(scope);
  if (until > Date.now()) throw rateLimited();
  if (until !== undefined) cooldowns.delete(scope);
}

function retryTime(headers) {
  const now = Date.now(), after = headers.get('retry-after'), reset = headers.get('x-ratelimit-reset');
  const hinted = [];
  if (after !== null) {
    const at = /^\d+$/.test(after) ? now + Number(after)*1000 : Date.parse(after);
    if (Number.isFinite(at)) hinted.push(at);
  }
  if (headers.get('x-ratelimit-remaining') === '0' && reset !== null && /^\d+$/.test(reset)) {
    const at = Number(reset)*1000;
    if (Number.isFinite(at)) hinted.push(at);
  }
  return hinted.length ? Math.max(...hinted) : null;
}

export async function bodyText(response, ctx, max = ctx.remaining) {
  const limit = Math.min(max,ctx.remaining);
  if (Number(response.headers.get('content-length')) > limit) {
    discard(response);
    throw tooLarge();
  }
  const reader = response.body?.getReader();
  if (!reader) throw malformed();
  const chunks = [];
  let length = 0, done = false;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  ctx.signal.addEventListener('abort',cancel,{once:true});
  try {
    for (;;) {
      ctx.check();
      const read = await reader.read();
      ctx.check();
      if (read.done) { done = true; break; }
      length += read.value.byteLength;
      ctx.remaining -= read.value.byteLength;
      if (length > limit) throw tooLarge();
      chunks.push(read.value);
    }
    return Buffer.concat(chunks,length).toString('utf8');
  } finally {
    ctx.signal.removeEventListener('abort',cancel);
    if (!done) cancel();
    reader.releaseLock();
  }
}

export function discard(response) {
  void response.body?.cancel().catch(() => {});
}

export function githubHeaders(token, json = false) {
  return { Accept:'application/vnd.github+json', Authorization:'Bearer '+token, 'User-Agent':'OpsDeck-team',
    'X-GitHub-Api-Version':apiVersion,...(json ? {'Content-Type':'application/json'} : {}) };
}

export function githubContext({ signal, fetcher = fetch, ms = ceilings.ms, bytes = ceilings.bytes }) {
  const deadline = Date.now()+ms;
  const timer = AbortSignal.timeout(ms);
  return { fetcher,deadline,signal:signal ? AbortSignal.any([signal,timer]) : timer,retries:0,remaining:bytes,
    check() {
      if (signal?.aborted) throw new TeamError(409,'The GitHub read was canceled or access changed.');
      if (timer.aborted || Date.now() >= deadline) throw new TeamError(504,'The GitHub read deadline expired.');
    }
  };
}

export async function request(ctx, path, auth, {query, body} = {}) {
  // Paths are built only from the registered slug, checked integers, and fixed API routes.
  const url = new URL(api+path);
  if (url.origin !== api || url.username || url.password || url.search || url.hash) throw misconfigured();
  if (query) url.search = query.toString();
  for (;;) {
    ctx.check();
    cooldown(auth.scope);
    if (auth.expires <= Date.now()) throw denied();
    let response;
    try {
      response = await ctx.fetcher(url,{ method:body ? 'POST' : 'GET', redirect:'error',cache:'no-store',
        credentials:'omit', signal:ctx.signal, headers:githubHeaders(auth.token,Boolean(body)), ...(body ? {body:JSON.stringify(body)} : {}) });
    } catch { ctx.check(); throw new TeamError(502,'GitHub could not be reached securely.'); }
    if (response.redirected || (response.url && response.url !== url.href) || (response.status >= 300 && response.status < 400)) {
      discard(response);
      throw new TeamError(502,'GitHub did not return the registered destination.');
    }
    if (response.ok) {
      const text = await bodyText(response,ctx);
      try { return JSON.parse(text); } catch { throw malformed(); }
    }
    let rate = response.status === 429 || (response.status === 403 &&
      (response.headers.has('retry-after') || response.headers.get('x-ratelimit-remaining') === '0'));
    if (!rate && response.status === 403 && response.body) {
      // Secondary throttles can lack rate headers. Never include provider text in an error.
      rate = /(?:rate limit|abuse detection)/i.test(await bodyText(response,ctx,8192));
    } else discard(response);
    const transient = !body && [502,503,504].includes(response.status);
    if (!rate && !transient) {
      if ([401,403,404,410,422].includes(response.status)) throw denied();
      throw new TeamError(502,'GitHub could not complete the read.');
    }
    const now = Date.now();
    const retryAt = Math.max(now + 100 * 2**ctx.retries, retryTime(response.headers) ?? now + (rate ? 60000 : 0));
    if (rate) {
      for (const [scope,until] of cooldowns) if (until <= now) cooldowns.delete(scope);
      cooldowns.set(auth.scope,Math.max(retryAt,cooldowns.get(auth.scope) ?? 0));
    }
    // One retry budget for authentication, membership checks and data pages. Never
    // replay a token mint on ambiguous transport/5xx failures or shorten Retry-After.
    if (ctx.retries >= 2 || retryAt-now > 1200 || retryAt >= ctx.deadline) {
      throw rate ? rateLimited() : new TeamError(503,'GitHub is temporarily unavailable.');
    }
    ctx.retries++;
    // The timer can wake before the wall-clock cooldown expires.
    for (let remaining = retryAt-Date.now(); remaining > 0; remaining = retryAt-Date.now()) {
      await sleep(remaining,undefined,{signal:ctx.signal});
    }
  }
}

export async function authorize(ctx, target, access = 'read') {
  const appScope = 'app:'+target.appId, scope = 'installation:'+target.installationId;
  cooldown(scope);
  cooldown(appScope);
  const app = {token:appJwt(target),scope:appScope};
  const path = '/app/installations/'+target.installationId;
  const install = await request(ctx,path,app);
  if (install?.id !== target.installationId || install.app_id !== target.appId || install.suspended_at !== null ||
      install.repository_selection !== 'selected' ||
      !(access === 'write' ? ['write'] : ['read','write']).includes(install.permissions?.actions)) throw denied();
  const minted = await request(ctx,path+'/access_tokens',app,{
    body:{repository_ids:[target.repositoryId],permissions:{actions:access}}
  });
  const expires = Date.parse(minted?.expires_at);
  if (typeof minted?.token !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(minted.token) ||
      !Number.isFinite(expires) || expires <= Date.now() || expires > Date.now()+65*60000 ||
      minted.permissions?.actions !== access || !Object.entries(minted.permissions).every(
        ([key,value]) => key === 'actions' ? value === access : key === 'metadata' && value === 'read') ||
      (minted.repository_selection !== undefined && minted.repository_selection !== 'selected') ||
      (minted.repositories !== undefined && !(Array.isArray(minted.repositories) && minted.repositories.length === 1 &&
        matchesRepo(minted.repositories[0],target)))) throw denied();
  const auth = {token:minted.token,expires,scope};
  // A 200 on /repos/{slug} is not evidence of installation access to a public repo.
  // Verify the effective token's complete selection by immutable ID as well as name.
  const selection = await request(ctx,'/installation/repositories',auth,{query:new URLSearchParams({per_page:'2'})});
  if (selection?.total_count !== 1 || selection.repositories?.length !== 1 ||
      !matchesRepo(selection.repositories[0],target)) throw denied();
  return auth;
}

function verifiedLink(value, repository, paths) {
  const prefix = 'https://github.com/'+repository;
  return typeof value === 'string' && value.slice(0,prefix.length).toLowerCase() === prefix.toLowerCase() &&
    paths.includes(value.slice(prefix.length)) ? value : null;
}

const label = (value, max = 256) => typeof value === 'string' ? value.slice(0,max) : null;

function runSummary(run, target, chosen) {
  if (!matchesRepo(run?.repository,target)) throw denied();
  if (!positive(run.id) || !positive(run.workflow_id) || (run.run_attempt != null && !positive(run.run_attempt)) ||
      (chosen.workflowId && run.workflow_id !== chosen.workflowId) ||
      (chosen.runId && (run.id !== chosen.runId || run.run_attempt !== chosen.attempt))) throw malformed();
  const attempt = run.run_attempt ?? null;
  const base = '/actions/runs/'+run.id;
  const paths = chosen.runId ? [] : [base];
  if (attempt !== null) paths.push(`${base}/attempts/${attempt}`);
  return { id:run.id,attempt,repository:target.repository, workflow:label(run.name),workflowId:run.workflow_id,
    application:label(target.workflows?.[run.workflow_id]),ref:label(run.head_branch,1024),sha:label(run.head_sha,64),
    actor:label(run.actor?.login),event:label(run.event),startedAt:label(run.run_started_at),updatedAt:label(run.updated_at),
    status:label(run.status),conclusion:label(run.conclusion),url:verifiedLink(run.html_url,target.repository,paths),
    environment:null };
}

function jobSummary(job, target, chosen) {
  if (!positive(job?.id) || job.run_id !== chosen.runId ||
      (job.run_attempt !== undefined && job.run_attempt !== chosen.attempt)) throw malformed();
  const base = '/actions/runs/'+chosen.runId;
  return { id:job.id,name:label(job.name),status:label(job.status),conclusion:label(job.conclusion),
    startedAt:label(job.started_at),completedAt:label(job.completed_at),
    url:verifiedLink(job.html_url,target.repository,[`${base}/job/${job.id}`,`${base}/attempts/${chosen.attempt}/job/${job.id}`]) };
}

async function read(ctx, target, operation, chosen, size) {
  const auth = await authorize(ctx,target);
  let run;
  if (operation === 'jobs') {
    run = runSummary(await request(ctx,chosen.attemptPath,auth),target,chosen);
  }
  const page = await request(ctx,chosen.path,auth,{query:chosen.query});
  const jobs = operation === 'jobs';
  const items = jobs ? page?.jobs : page?.workflow_runs;
  if (!Array.isArray(items) || items.length > size || !Number.isSafeInteger(page.total_count) || page.total_count < 0) throw malformed();
  const summaries = items.map(item => (jobs ? jobSummary : runSummary)(item,target,chosen));
  if (auth.expires <= Date.now()) throw denied();
  const checkedAt = new Date().toISOString();
  if (operation === 'test') return {verified:true,repository:target.repository,checkedAt};
  const accessible = Math.min(page.total_count,chosen.cap ?? Infinity,maxPage*size);
  const hasMore = items.length > 0 && chosen.page*size < accessible;
  return { repository:target.repository,page:chosen.page,pageSize:size,hasMore,checkedAt,
    truncated:hasMore ? 'page' : accessible < page.total_count ? 'search limit; narrow the filters' : null,
    ...(jobs ? {run,jobs:summaries} : {runs:summaries}) };
}

export async function githubRead(target, _secret, operation, input = {}, {signal,limits = {},fetcher = fetch} = {}) {
  if (target?.provider !== 'github' || ![target.appId,target.installationId,target.repositoryId].every(positive) ||
      typeof target.repository !== 'string' || !/^[a-z\d_][a-z\d_-]{0,99}\/[a-z\d_.-]{1,100}$/i.test(target.repository) ||
      ['.','..'].includes(target.repository.split('/')[1]) || typeof target.privateKey !== 'string' || target.privateKey.length > 32768) {
    throw misconfigured();
  }
  const limit = key => Math.min(positive(limits[key]) ? limits[key] : ceilings[key],ceilings[key]);
  const size = operation === 'test' ? 1 : Math.min(pageSize,limit('rows'));
  const chosen = selection(target,operation,input,size);
  const ctx = githubContext({signal,fetcher,ms:limit('ms'),bytes:limit('bytes')});
  try {
    ctx.check();
    const result = await read(ctx,target,operation,chosen,size);
    ctx.check();
    if (Buffer.byteLength(JSON.stringify(result)) > limit('bytes')) throw tooLarge();
    return result;
  } catch (error) {
    ctx.check();
    if (error instanceof TeamError) throw error;
    throw new TeamError(502,'GitHub could not complete the read.');
  }
}

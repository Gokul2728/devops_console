import { authorize, bodyText, discard, githubContext, githubHeaders, matchesRepo, request } from './github-history.mjs';

const api = 'https://api.github.com';
const result = (status, detail, reference = null, runId = null) => ({ status,detail,reference,runId });
const notPerformed = detail => result('failed',detail);
const uncertain = detail => result('uncertain',detail);
const checkRuns = ' Check the workflow runs on GitHub before requesting again.';

function rejection(response) {
  const { status, headers } = response;
  if (status === 429 || (status === 403 && (headers.has('retry-after') || headers.get('x-ratelimit-remaining') === '0'))) {
    return notPerformed('GitHub rate limited the request, so it was not performed. Request it again later.');
  }
  if (status === 409) return notPerformed('GitHub reported a conflict: the run cannot change in its current state.');
  if (status === 422) return notPerformed('GitHub rejected the ref or inputs for this workflow.');
  if (status === 404) return notPerformed('GitHub could not find the workflow, ref or run for the executor installation.');
  if (status === 401 || status === 403) return notPerformed('GitHub denied this action to the executor installation.');
  return notPerformed('GitHub rejected the request without performing it.');
}

// Performs one approved workflow change with a separate write-capable GitHub App.
// GitHub offers no idempotency key for these endpoints, so a change is sent at most once.
export async function githubWorkflowAction(target, executor, op, { fetcher = fetch, signal } = {}) {
  if (executor.appId === target.appId) {
    return notPerformed('The executor must use a GitHub App separate from the read-only source App.');
  }
  const ctx = githubContext({ signal,fetcher,bytes:1024 * 1024 });
  const identity = { ...target,appId:executor.appId,installationId:executor.installationId,privateKey:executor.privateKey };
  let auth;
  try { auth = await authorize(ctx,identity,'write'); }
  catch { return notPerformed('GitHub did not issue an Actions write token for the executor installation and repository.'); }
  const root = '/repos/' + target.repository + '/actions';
  if (op.action !== 'dispatch') {
    let run;
    try { run = await request(ctx,root + '/runs/' + op.runId,auth); }
    catch { return notPerformed('GitHub could not confirm the workflow run before the change.'); }
    if (run?.id !== op.runId || run.workflow_id !== op.workflowId || !matchesRepo(run.repository,target)) {
      return notPerformed('The run does not belong to the approved repository and workflow.');
    }
  }
  const dispatch = op.action === 'dispatch';
  const path = dispatch ? root + '/workflows/' + op.workflowId + '/dispatches' : root + '/runs/' + op.runId + '/' + op.action;
  const body = dispatch ? { ref:op.ref,...(Object.keys(op.inputs).length ? { inputs:op.inputs } : {}) } : undefined;
  try { ctx.check(); }
  catch { return notPerformed('The executor deadline expired before the change was sent.'); }
  let response;
  try {
    response = await ctx.fetcher(new URL(api + path),{ method:'POST',redirect:'error',cache:'no-store',credentials:'omit',
      signal:ctx.signal,headers:githubHeaders(auth.token,Boolean(body)),...(body ? { body:JSON.stringify(body) } : {}) });
  } catch {
    return uncertain('No response arrived after the change was sent.' + checkRuns);
  }
  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    discard(response);
    return uncertain('GitHub returned an unexpected redirect.' + checkRuns);
  }
  if (response.ok) {
    let runId = null;
    if (dispatch && response.status === 200) {
      try {
        const id = JSON.parse(await bodyText(response,ctx,65536))?.workflow_run_id;
        if (Number.isSafeInteger(id) && id > 0) runId = id;
      } catch { /* The dispatch was accepted. Only the receipt is unreadable. */ }
    } else discard(response);
    if (runId) return result('submitted','GitHub accepted the dispatch and created the run.',String(runId),runId);
    return result('submitted','GitHub accepted the ' + op.action + ' request.','accepted');
  }
  discard(response);
  if (response.status >= 500) return uncertain('GitHub returned a server error after the change was sent.' + checkRuns);
  return rejection(response);
}

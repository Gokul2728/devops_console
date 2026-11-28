import { InventoryError } from './digitalocean.mjs';

export async function listWorkflowRuns(repository, token, fetcher = fetch) {
  if (!repository || !token) {
    throw new InventoryError('Set OPSDECK_GITHUB_REPOSITORY and OPSDECK_GITHUB_TOKEN on the local server.', 503);
  }
  if (!/^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i.test(repository) ||
      ['.', '..'].includes(repository.split('/')[1])) {
    throw new InventoryError('Set OPSDECK_GITHUB_REPOSITORY in owner/repository format.', 503);
  }
  const url = new URL('/repos/' + repository + '/actions/runs?per_page=25', 'https://api.github.com');
  let response;
  try {
    response = await fetcher(url, {
      method: 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10',
        'User-Agent': 'OpsDeck-local'
      },
      redirect: 'error',
      signal: AbortSignal.timeout(12_000)
    });
  } catch {
    throw new InventoryError('GitHub Actions could not be reached.');
  }
  if (response.status === 429 || (!response.ok && response.headers.get('x-ratelimit-remaining') === '0')) {
    throw new InventoryError('GitHub rate limited workflow discovery. Try again later.', 503);
  }
  if ([401, 403, 404].includes(response.status)) {
    throw new InventoryError('GitHub rejected access. Check the repository and Actions read permission.');
  }
  if (!response.ok) throw new InventoryError('GitHub returned a workflow history error.');
  let payload;
  try { payload = await response.json(); } catch { throw new InventoryError('GitHub returned unreadable workflow history.'); }
  if (!Array.isArray(payload?.workflow_runs)) throw new InventoryError('GitHub returned an unexpected workflow history format.');
  const runs = payload.workflow_runs.filter(run => Number.isSafeInteger(run?.id) && run.id > 0).map(run => ({
    id: run.id,
    name: run.name ?? 'Workflow',
    branch: run.head_branch ?? '',
    commit: run.head_sha ?? '',
    state: run.conclusion || run.status || 'unknown',
    startedAt: run.run_started_at ?? run.created_at ?? '',
    url: 'https://github.com/' + repository + '/actions/runs/' + run.id
  }));
  return { repository, runs };
}

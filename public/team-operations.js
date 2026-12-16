import { panelHeading } from './console-ui.js';
import { button, date, esc } from './team-inventory.js';
import { inEnvironment } from './team-routes.js';

const actionLabels = { dispatch:'Dispatch workflow',cancel:'Cancel run',rerun:'Re-run' };
const notes = {
  uncertain:'Outcome uncertain. Check the workflow runs on GitHub before requesting again.',
  dispatching:'Claimed by the executor. If this persists, check GitHub before requesting again.'
};
const section = (title,description,body) => '<section class="panel team-section">' + panelHeading(title,description) +
  '<div class="team-section-body">' + body + '</div></section>';
const person = (email,id) => esc(email || id);
const reviewButtons = (role,op,prefix) => role === 'approver' && op.status === 'pending' ?
  '<div class="team-actions">' + button('approve-' + prefix,'Approve',op.id) + button('reject-' + prefix,'Reject',op.id) + '</div>' : '';
const reviewed = op => op.reviewer ? ' · Reviewed by ' + person(op.reviewer_email,op.reviewer) : '';

export function serverOperations({ operations,options },role,environment) {
  const staging = inEnvironment({ environment:'staging' },environment);
  const requests = options.flatMap(grant => grant.actions.map(action =>
    button('request-operation',action + ' · ' + grant.label + ' · ' + grant.server,[grant.connection,grant.server,action].join('/')))).join('');
  const rows = operations.map(op => '<article class="operation-row"><p>' + esc(op.label) + ' · ' + esc(op.provider) + ' · ' +
    esc(op.server_id) + ' · ' + esc(op.action) + ' · ' + esc(op.status) + (op.provider_reference ? ' · ' + esc(op.provider_reference) : '') +
    '</p><small>Request ' + esc(op.id) + ' · Requested by ' + person(op.requester_email,op.requester) + reviewed(op) +
    ' · Expires ' + esc(date(op.expires_at)) + '</small>' + reviewButtons(role,op,'operation') + '</article>').join('');
  return section('Staging server requests','Approvals expire after 15 minutes. Approved requests can be dispatched by the staging executor.',
    !staging ? '<p>No operations in this environment.</p>' :
      (requests ? '<div class="team-actions">' + requests + '</div>' : '') + (rows || '<p>No staging requests.</p>'));
}

function inputField(name,rule) {
  const field = 'input:' + name;
  if (rule.values) {
    return '<label class="team-control">' + esc(name) + '<select name="' + esc(field) + '"><option value="">Workflow default</option>' +
      rule.values.map(value => '<option>' + esc(value) + '</option>').join('') + '</select></label>';
  }
  const sha = rule.format === 'sha';
  return '<label class="team-control">' + esc(name) + '<input name="' + esc(field) + '" maxlength="71" spellcheck="false" ' +
    'pattern="' + (sha ? '[0-9a-f]{40}' : 'sha256:[0-9a-f]{64}') + '" placeholder="' + (sha ? '40-character commit SHA' : 'sha256:…') + '"></label>';
}

function requestForm(option) {
  const dispatchOnly = option.actions[0] === 'dispatch';
  const runActions = option.actions.some(action => action !== 'dispatch');
  return '<form class="team-form workflow-request" method="post" data-workflow-request data-connection="' + esc(option.connection) +
    '" data-workflow="' + esc(option.workflow) + '"><h3>' + esc(option.workflowLabel ?? 'Workflow ' + option.workflow) + '</h3>' +
    '<p>' + esc(option.repository) + ' · ' + esc(option.label) + ' · ' + esc(option.environment) + '</p>' +
    '<label class="team-control">Action<select name="action">' + option.actions.map(action =>
      '<option value="' + action + '">' + actionLabels[action] + '</option>').join('') + '</select></label>' +
    (option.actions.includes('dispatch') ? '<fieldset data-for="dispatch"' + (dispatchOnly ? '' : ' hidden') + '><legend>Dispatch</legend>' +
      '<label class="team-control">Ref<select name="ref">' + option.refs.map(ref => '<option>' + esc(ref) + '</option>').join('') +
      '</select></label>' + Object.entries(option.inputs).map(([name,rule]) => inputField(name,rule)).join('') + '</fieldset>' : '') +
    (runActions ? '<fieldset data-for="run"' + (dispatchOnly ? ' hidden' : '') + '><legend>Existing run</legend>' +
      '<label class="team-control">Run ID<input name="runId" inputmode="numeric" pattern="[1-9][0-9]{0,15}" maxlength="16"></label></fieldset>' : '') +
    '<button class="btn primary" type="submit">Request approval</button><p role="alert"></p></form>';
}

function workflowRow(op,role) {
  const subject = op.action === 'dispatch' ? 'ref ' + esc(op.ref) : 'run ' + esc(op.run_id);
  const inputs = Object.entries(op.inputs ?? {}).map(([name,value]) => esc(name) + '=' + esc(value)).join(', ');
  // The repository comes from the deployment registry and run IDs are numbers.
  const run = op.run_id ? ' · <a class="text-link" href="https://github.com/' + esc(op.repository) + '/actions/runs/' + esc(op.run_id) +
    '" target="_blank" rel="noopener noreferrer">GitHub run ' + esc(op.run_id) + '</a>' : '';
  const note = op.status === 'failed' || op.status === 'submitted' ? op.outcome : notes[op.status];
  return '<article class="operation-row"><p>' + esc(op.label) + ' · ' + esc(op.repository) + ' · ' +
    esc(op.workflow_label ?? 'Workflow ' + op.workflow_id) + ' · ' + esc(actionLabels[op.action]) + ' · ' + subject +
    (inputs ? ' · ' + inputs : '') + ' · <strong>' + esc(op.status) + '</strong>' + run + '</p>' +
    (note ? '<p class="team-source">' + esc(note) + '</p>' : '') +
    '<small>Request ' + esc(op.id) + ' · Requested by ' + person(op.requester_email,op.requester) + reviewed(op) +
    ' · Expires ' + esc(date(op.expires_at)) + '</small>' + reviewButtons(role,op,'workflow') + '</article>';
}

export function workflowOperations({ operations,options },role,environment) {
  const forms = options.filter(option => inEnvironment(option,environment)).map(requestForm).join('');
  const rows = operations.filter(op => environment === 'all' || op.environment === environment).map(op => workflowRow(op,role)).join('');
  return section('GitHub workflow requests','Dispatch, cancel or re-run allowlisted workflows. A different member must approve within 15 minutes.',
    forms + (rows || '<p>No workflow requests in this scope.</p>'));
}

export const operationsPage = (servers,workflows,role,environment) =>
  serverOperations(servers,role,environment) + workflowOperations(workflows,role,environment);

// Build the request body from the form. The server applies the same policy checks.
export function workflowRequestBody(form) {
  const data = new FormData(form);
  const action = data.get('action');
  const body = { connection:form.dataset.connection,workflow:Number(form.dataset.workflow),action };
  if (action !== 'dispatch') return { ...body,runId:Number(data.get('runId')) };
  const inputs = Object.fromEntries([...data].filter(([name,value]) => name.startsWith('input:') && value !== '')
    .map(([name,value]) => [name.slice(6),value.trim()]));
  return { ...body,ref:data.get('ref'),inputs };
}

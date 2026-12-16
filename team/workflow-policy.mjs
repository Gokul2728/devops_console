import { createHash } from 'node:crypto';

export const workflowActions = Object.freeze(['dispatch','cancel','rerun']);
const environments = ['development','staging','production'];
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const inputName = /^[A-Za-z_][A-Za-z0-9_-]{0,99}$/;
const validInputName = name => inputName.test(name) && !['__proto__','constructor','prototype'].includes(name);
const formats = Object.freeze({ sha:/^[0-9a-f]{40}$/, digest:/^sha256:[0-9a-f]{64}$/ });
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keysWithin = (value,keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const text = (value,max) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const unique = values => new Set(values).size === values.length;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Exact branch or tag names. Excludes option-like, relative and lock refs.
export const validRef = ref => text(ref,255) && /^[A-Za-z0-9._/-]+$/.test(ref) && !/^[-/.]|\/$|\.\.|\/\/|\.lock$/.test(ref);

function inputRule(rule) {
  if (keysWithin(rule,['values']) && Array.isArray(rule.values) && rule.values.length > 0 && rule.values.length <= 50 &&
      rule.values.every(value => text(value,256)) && unique(rule.values)) return { values:[...rule.values] };
  if (keysWithin(rule,['format']) && Object.hasOwn(formats,rule.format)) return { format:rule.format };
  return null;
}

// Deployment-owned allowlist. Each grant names one member, one mapped workflow and its permitted actions.
export function workflowGrantRegistry(entries = [], targets, ensure) {
  ensure(Array.isArray(entries) && entries.length <= 128,'expected up to 128 workflow grants');
  const seen = new Set();
  return entries.map(raw => {
    ensure(keysWithin(raw,['workspace','source','environment','operator','workflow','actions','refs','inputs']),'unexpected workflow grant fields');
    const { workspace,source,environment,operator,workflow,actions,refs = [],inputs = {} } = raw;
    const target = typeof workspace === 'string' && typeof source === 'string' ? targets.get(workspace+'/'+source) : undefined;
    ensure(uuid.test(workspace) && typeof operator === 'string' && uuid.test(operator) && target?.provider === 'github' &&
      environments.includes(environment) && target.environment === environment,
      'workflow grants must name a registered GitHub source in the same workspace and environment');
    ensure(positive(workflow) && Object.hasOwn(target.workflows,String(workflow)),'workflow grants must name a workflow mapped on the source');
    ensure(Array.isArray(actions) && actions.length > 0 && unique(actions) && actions.every(action => workflowActions.includes(action)),
      'invalid workflow grant actions');
    const dispatch = actions.includes('dispatch');
    ensure(Array.isArray(refs) && refs.length <= 32 && unique(refs) && refs.every(validRef) && (dispatch ? refs.length > 0 : refs.length === 0),
      'dispatch grants need 1-32 exact refs and other actions take none');
    const rules = record(inputs) ? Object.entries(inputs).map(([name,rule]) => [name,validInputName(name) ? inputRule(rule) : null]) : null;
    ensure(rules && rules.length <= 25 && (dispatch || rules.length === 0) && rules.every(([,rule]) => rule),'invalid workflow grant inputs');
    const key = JSON.stringify([workspace,source,operator,workflow]);
    ensure(!seen.has(key),'duplicate workflow grant');
    seen.add(key);
    const grant = { workspace,source,environment,operator,workflow,actions:workflowActions.filter(action => actions.includes(action)),
      refs:[...refs],inputs:Object.fromEntries(rules) };
    // Approvals bind to this digest, so any policy edit invalidates pending and approved requests.
    return { ...grant,digest:hash(grant) };
  });
}

export function permitsWorkflowRequest(grant,{ action,ref = null,inputs = {},runId = null }) {
  if (!grant.actions.includes(action) || !record(inputs)) return false;
  if (action !== 'dispatch') return ref === null && Object.keys(inputs).length === 0 && positive(runId);
  return runId === null && grant.refs.includes(ref) && Object.entries(inputs).every(([name,value]) => {
    const rule = Object.hasOwn(grant.inputs,name) ? grant.inputs[name] : null;
    return rule !== null && typeof value === 'string' && (rule.values ? rule.values.includes(value) : formats[rule.format].test(value));
  });
}

// PostgreSQL returns bigint columns as strings.
export const workflowRequestOf = row => ({ action:row.action,ref:row.ref,inputs:row.inputs,runId:row.run_id === null ? null : Number(row.run_id) });

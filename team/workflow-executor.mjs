import { createPrivateKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { audit, transaction } from './store.mjs';
import { githubWorkflowAction } from './github-actions.mjs';
import { permitsWorkflowRequest, workflowRequestOf } from './workflow-policy.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const bindingKeys = ['workspace','source','appId','installationId','privateKeyFile'];

export async function workflowExecutorBinding(raw) {
  const valid = raw !== null && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length === bindingKeys.length &&
    bindingKeys.every(key => Object.hasOwn(raw,key)) && typeof raw.workspace === 'string' && uuid.test(raw.workspace) &&
    typeof raw.source === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(raw.source) &&
    [raw.appId,raw.installationId].every(value => Number.isSafeInteger(value) && value > 0) &&
    typeof raw.privateKeyFile === 'string' && raw.privateKeyFile.length <= 512 && isAbsolute(raw.privateKeyFile) && !raw.privateKeyFile.includes('\0');
  if (!valid) throw new Error('Invalid workflow executor binding.');
  let privateKey;
  try {
    privateKey = await readFile(raw.privateKeyFile,'utf8');
    if (createPrivateKey(privateKey).asymmetricKeyType !== 'rsa') throw new Error();
  } catch { throw new Error('Workflow executor key unavailable.'); }
  return { workspace:raw.workspace,source:raw.source,appId:raw.appId,installationId:raw.installationId,privateKey };
}

export async function executeWorkflowOperation(pool, id, policy, binding, act = githubWorkflowAction) {
  const { row, target } = await transaction(pool,async db => {
    const { rows:[row] } = await db.query(`SELECT o.* FROM opsdeck_workflow_operations o
      JOIN opsdeck_connections c ON (c.workspace_id,c.id)=(o.workspace_id,o.connection_id)
      JOIN opsdeck_connection_grants g ON (g.workspace_id,g.connection_id,g.user_id)=(o.workspace_id,o.connection_id,o.requester)
      JOIN opsdeck_memberships m ON (m.workspace_id,m.user_id)=(o.workspace_id,o.requester)
      JOIN opsdeck_memberships a ON (a.workspace_id,a.user_id)=(o.workspace_id,o.reviewer)
      WHERE o.id=$1 AND o.status='approved' AND o.expires_at>clock_timestamp() AND c.provider='github'
        AND c.target_id=o.target_id AND c.target_digest=o.target_digest AND m.role='operator' AND a.role='approver'
      FOR UPDATE OF o FOR SHARE OF c,m,a`,[id]);
    const target = row && policy.targets.get(row.workspace_id + '/' + row.target_id);
    const grant = row && policy.grants.find(item => item.digest === row.policy_digest && item.workspace === row.workspace_id &&
      item.source === row.target_id && item.operator === row.requester && String(item.workflow) === row.workflow_id);
    if (!row || !target || target.digest !== row.target_digest || target.repository !== row.repository || !grant ||
        !permitsWorkflowRequest(grant,workflowRequestOf(row)) || binding.workspace !== row.workspace_id || binding.source !== row.target_id) {
      throw new Error('Approval, current access, policy or executor binding unavailable.');
    }
    await db.query("UPDATE opsdeck_workflow_operations SET status='dispatching' WHERE id=$1",[id]);
    return { row,target };
  });
  // The claim is committed before GitHub is contacted, so a lost response can never be replayed.
  let outcome;
  try { outcome = await act(target,binding,{ ...workflowRequestOf(row),workflowId:Number(row.workflow_id) }); }
  catch {
    outcome = { status:'uncertain',reference:null,runId:null,
      detail:'The executor stopped before recording a GitHub response. Check the workflow runs on GitHub before requesting again.' };
  }
  try {
    await transaction(pool,async db => {
      await db.query(`UPDATE opsdeck_workflow_operations SET status=$2,provider_reference=$3,outcome=$4,completed_at=clock_timestamp(),
        run_id=CASE WHEN action='dispatch' THEN $5::bigint ELSE run_id END WHERE id=$1 AND status='dispatching'`,
      [id,outcome.status,outcome.reference,outcome.detail,outcome.runId]);
      await audit(db,row.workspace_id,row.requester,'workflow.' + row.action,id,outcome.status === 'submitted' ? 'success' : 'failure',{
        status:outcome.status,reviewer:row.reviewer,repository:row.repository,workflowId:Number(row.workflow_id),ref:row.ref,
        runId:outcome.runId ?? workflowRequestOf(row).runId,reference:outcome.reference
      });
    });
  } catch (error) {
    // Report the provider outcome even if recording it failed, so the operator can reconcile it.
    throw Object.assign(new Error('Workflow outcome was not recorded.'),{ outcome,cause:error });
  }
  return outcome;
}

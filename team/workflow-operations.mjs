import { randomUUID } from 'node:crypto';
import { audit } from './store.mjs';
import { TeamError, requireRow } from './errors.mjs';
import { permitsWorkflowRequest, workflowActions, workflowRequestOf } from './workflow-policy.mjs';

const listRoles = ['owner','admin','approver','operator','auditor'];
const requestKeys = ['connection','workflow','action','ref','inputs','runId'];

export function workflowOperationActions(store, registry) {
  const grants = registry?.workflowGrants ?? [];
  const targets = registry?.targets ?? new Map();
  // A request needs a current registry grant, the operator role and a read grant on the enrolled source.
  async function options(db,workspace,user) {
    const mine = grants.filter(grant => grant.workspace === workspace && grant.operator === user);
    if (!mine.length) return [];
    const { rows } = await db.query(`SELECT c.id,c.label,c.target_id,c.target_digest FROM opsdeck_connections c
      JOIN opsdeck_connection_grants g ON (g.workspace_id,g.connection_id)=(c.workspace_id,c.id)
      JOIN opsdeck_memberships m ON (m.workspace_id,m.user_id)=(g.workspace_id,g.user_id)
      WHERE c.workspace_id=$1 AND g.user_id=$2 AND m.role='operator' AND c.provider='github' AND c.target_id=ANY($3::text[])
      FOR SHARE OF c,m`,[workspace,user,[...new Set(mine.map(grant => grant.source))]]);
    return mine.flatMap(grant => {
      const target = targets.get(workspace + '/' + grant.source);
      const connection = target && rows.find(row => row.target_id === grant.source && row.target_digest === target.digest);
      return connection ? [{ grant,target,connection }] : [];
    });
  }
  const optionView = ({ grant,target,connection }) => ({ connection:connection.id,label:connection.label,repository:target.repository,
    workflow:grant.workflow,workflowLabel:target.workflows[String(grant.workflow)],environment:grant.environment,
    actions:grant.actions,refs:grant.refs,inputs:grant.inputs });
  return {
    list(actor,workspace) {
      return store.within(actor,workspace,listRoles,async (db,role) => {
        const { rows } = await db.query(`SELECT o.id,o.target_id,o.label,o.repository,o.workflow_id,o.action,o.ref,o.inputs,o.run_id,
          o.requester,o.reviewer,u.email AS requester_email,r.email AS reviewer_email,o.provider_reference,o.outcome,
          o.created_at,o.expires_at,o.completed_at,
          CASE WHEN o.status IN ('approved','pending') AND o.expires_at<=now() THEN 'expired' ELSE o.status END AS status
          FROM opsdeck_workflow_operations o JOIN opsdeck_users u ON u.id=o.requester LEFT JOIN opsdeck_users r ON r.id=o.reviewer
          WHERE o.workspace_id=$1 AND ($2 OR o.requester=$3) ORDER BY o.created_at DESC LIMIT 100`,[workspace,role !== 'operator',actor]);
        return {
          operations:rows.map(({ target_id,workflow_id,run_id,...row }) => {
            const target = targets.get(workspace + '/' + target_id);
            return { ...row,workflow_id:Number(workflow_id),run_id:run_id === null ? null : Number(run_id),
              environment:target?.environment ?? null,workflow_label:target?.workflows?.[workflow_id] ?? null };
          }),
          options:role === 'operator' ? (await options(db,workspace,actor)).map(optionView) : []
        };
      });
    },
    request(actor,workspace,input) {
      if (Object.keys(input).some(key => !requestKeys.includes(key)) || typeof input.connection !== 'string' ||
          !Number.isSafeInteger(input.workflow) || !workflowActions.includes(input.action)) {
        throw new TeamError(400,'Choose an approved workflow and action.');
      }
      const proposal = { action:input.action,ref:input.ref ?? null,inputs:input.inputs ?? {},runId:input.runId ?? null };
      return store.within(actor,workspace,['operator'],async db => {
        const option = (await options(db,workspace,actor)).find(item => item.connection.id === input.connection &&
          item.grant.workflow === input.workflow);
        if (!option || !option.grant.actions.includes(proposal.action)) throw new TeamError(403,'This workflow action is unavailable.');
        if (!permitsWorkflowRequest(option.grant,proposal)) {
          throw new TeamError(400,'The ref, inputs or run are outside the approved workflow policy.');
        }
        const id = randomUUID();
        await db.query(`INSERT INTO opsdeck_workflow_operations (id,workspace_id,connection_id,target_id,target_digest,policy_digest,
          label,repository,workflow_id,action,ref,inputs,run_id,requester) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [id,workspace,option.connection.id,option.grant.source,option.target.digest,option.grant.digest,option.connection.label,
          option.target.repository,option.grant.workflow,proposal.action,proposal.ref,proposal.inputs,proposal.runId,actor]);
        await audit(db,workspace,actor,'workflow.requested',id,'success',{ action:proposal.action,workflowId:option.grant.workflow,
          ref:proposal.ref,inputs:proposal.inputs,runId:proposal.runId });
        return { id };
      });
    },
    review(actor,workspace,id,decision) {
      return store.within(actor,workspace,['approver'],async db => {
        const { rows } = await db.query('SELECT * FROM opsdeck_workflow_operations WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[workspace,id]);
        const op = requireRow(rows[0],'Workflow request not found.');
        if (op.status !== 'pending') throw new TeamError(409,'Request already reviewed or expired.');
        if (op.requester === actor) throw new TeamError(403,'A different member must review this request.');
        if (decision === 'approved') {
          const current = (await options(db,workspace,op.requester)).find(item => item.connection.id === op.connection_id &&
            item.grant.digest === op.policy_digest && item.target.digest === op.target_digest);
          if (!current || !permitsWorkflowRequest(current.grant,workflowRequestOf(op))) {
            throw new TeamError(403,'The requester access or the workflow policy changed.');
          }
        }
        const updated = await db.query(`UPDATE opsdeck_workflow_operations SET status=$1,reviewer=$2
          WHERE id=$3 AND status='pending' AND expires_at>clock_timestamp()`,[decision,actor,id]);
        if (!updated.rowCount) throw new TeamError(409,'Request already reviewed or expired.');
        await audit(db,workspace,actor,'workflow.' + decision,id);
        return { id,status:decision };
      });
    }
  };
}

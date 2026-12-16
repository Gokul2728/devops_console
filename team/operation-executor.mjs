import { transaction } from './store.mjs';
import { EC2Client, StartInstancesCommand, StopInstancesCommand, RebootInstancesCommand } from '@aws-sdk/client-ec2';
import { fromTemporaryCredentials } from '@aws-sdk/credential-providers';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { awsRole } from './target-registry.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const ec2Actions = Object.freeze({
  start:[StartInstancesCommand,'ec2:StartInstances'],
  stop:[StopInstancesCommand,'ec2:StopInstances'],
  reboot:[RebootInstancesCommand,'ec2:RebootInstances']
});
const dropletActions = Object.freeze({start:'power_on',stop:'shutdown',reboot:'reboot'});
const signedRequest = {connectionTimeout:1500,requestTimeout:5000,throwOnRequestTimeout:true};

export function executorBinding(raw) {
  const keys = raw?.provider === 'aws' ? ['workspace','connection','provider','region','roleArn'] :
    raw?.provider === 'digitalocean' ? ['workspace','connection','provider','tokenFile'] : null;
  const valid = keys && !Array.isArray(raw) && Object.keys(raw).length === keys.length && keys.every(key => Object.hasOwn(raw,key)) &&
    [raw.workspace,raw.connection].every(value => typeof value === 'string' && uuid.test(value)) &&
    (raw.provider === 'aws' ? awsRole(raw) : typeof raw.tokenFile === 'string' && raw.tokenFile.length <= 512 &&
      isAbsolute(raw.tokenFile) && !raw.tokenFile.includes('\0'));
  if (!valid) throw new Error('Invalid executor binding.');
  return {...raw};
}

export async function dropletActionToken(path) {
  let token;
  try { token = (await readFile(path,'utf8')).trim(); }
  catch { throw new Error('Executor token unavailable.'); }
  if (!/^[A-Za-z0-9_-]{20,512}$/.test(token)) throw new Error('Executor token is malformed.');
  return token;
}

// Limit each STS session to the single approved instance and action.
export function ec2ActionSession(op,binding) {
  const [,action] = ec2Actions[op.action];
  const resource = 'arn:aws:ec2:'+binding.region+':'+op.server.account+':instance/'+op.server_id;
  return {RoleArn:binding.roleArn,DurationSeconds:900,RoleSessionName:'opsdeck-staging',
    ExternalId:'opsdeck-'+op.workspace_id+'-'+op.connection_id,
    Policy:JSON.stringify({Version:'2012-10-17',Statement:[{Effect:'Allow',Action:action,Resource:resource}]})};
}

export async function executeApproved(pool,id,grants,binding,dispatch=sendAction) {
  const op = await transaction(pool,async db=>{
    const {rows:[row]}=await db.query(`SELECT o.*,r.server FROM opsdeck_operations o
      JOIN opsdeck_connections c ON (c.workspace_id,c.id,c.provider)=(o.workspace_id,o.connection_id,o.provider)
      JOIN opsdeck_connection_grants g ON (g.workspace_id,g.connection_id,g.user_id)=(o.workspace_id,o.connection_id,o.requester)
      JOIN opsdeck_memberships m ON (m.workspace_id,m.user_id)=(o.workspace_id,o.requester)
      JOIN opsdeck_memberships a ON (a.workspace_id,a.user_id)=(o.workspace_id,o.reviewer)
      CROSS JOIN LATERAL jsonb_array_elements(c.resources) r(server)
      WHERE o.id=$1 AND o.status='approved' AND o.expires_at>clock_timestamp()
        AND c.environment='staging' AND m.role='operator' AND a.role='approver' AND r.server->>'id'=o.server_id
      FOR UPDATE OF o FOR SHARE OF c,m,a`,[id]);
    if (!row || binding.workspace!==row.workspace_id || binding.connection!==row.connection_id ||
        binding.provider!==row.provider || !grants.some(g=>g.workspace===row.workspace_id && g.operator===row.requester &&
          g.connection===row.connection_id && g.server===row.server_id && g.actions.includes(row.action))) {
      throw new Error('Approval, current access or executor binding unavailable.');
    }
    if (row.provider==='aws' && (binding.region!==row.server.region ||
        !/^arn:aws:iam::[0-9]{12}:role\/[\w/+=,.@-]+$/.test(binding.roleArn) ||
        binding.roleArn.split(':')[4]!==row.server.account)) throw new Error('Inventory account or region mismatch.');
    await db.query("UPDATE opsdeck_operations SET status='dispatching' WHERE id=$1",[id]);
    return row;
  });
  // Commit the claim before contacting the provider. Never replay a lost response.
  let reference;
  try { reference=await dispatch(op,binding); }
  catch {
    await pool.query("UPDATE opsdeck_operations SET status='uncertain' WHERE id=$1 AND status='dispatching'",[id]);
    throw new Error('Provider outcome requires reconciliation.');
  }
  await pool.query("UPDATE opsdeck_operations SET status='submitted',provider_reference=$2 WHERE id=$1 AND status='dispatching'",[id,reference]);
  return reference;
}

export async function sendAction(op,binding,fetcher=fetch) {
  if (op.provider==='digitalocean') {
    const token=await dropletActionToken(binding.tokenFile);
    const response=await fetcher('https://api.digitalocean.com/v2/droplets/'+encodeURIComponent(op.server_id)+'/actions',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({type:dropletActions[op.action]})
    });
    if (!response.ok) throw new Error('Provider request failed.');
    const {action}=await response.json();
    if (!action?.id) throw new Error('Missing provider receipt.');
    return String(action.id);
  }
  const [Command]=ec2Actions[op.action];
  const {region}=binding;
  const credentials=fromTemporaryCredentials({clientConfig:{region,maxAttempts:2,requestHandler:signedRequest},
    params:ec2ActionSession(op,binding)});
  // A single attempt: never replay a state change after an ambiguous response.
  const client=new EC2Client({region,credentials,maxAttempts:1,requestHandler:signedRequest});
  try {
    const response=await client.send(new Command({InstanceIds:[op.server_id]}),{abortSignal:AbortSignal.timeout(15000)});
    if (!response.$metadata.requestId) throw new Error('Missing provider receipt.');
    return response.$metadata.requestId;
  } finally {client.destroy();}
}

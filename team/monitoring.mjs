import { randomUUID } from 'node:crypto';
import { checkEndpoint } from './endpoint-check.mjs';
import { TeamError, requireRow } from './errors.mjs';
import { audit, grantRoles, providerAdmins, transaction } from './store.mjs';
import { claimMonitor, lockMonitor, monitorKeys as targetArgs, monitorScope as targetScope, pollMonitors, scheduleMonitor } from './monitor-worker.mjs';
import { defaultAlertRule, validateAlertRule } from './monitor-config.mjs';
import { incidentAwsEvidence, latestAwsEvidence } from './aws-monitoring.mjs';
import { enqueueAlert } from './alert-delivery.mjs';

const sampleRetention = 240;
const monitorReadRoles = [...providerAdmins,...grantRoles];
const monitorResponseRoles = [...providerAdmins,'operator'];
const registered = 'unnest($2::text[], $3::text[]) AS registered(target_id,target_digest)';
const policyFor = (target,override) => ({
  ...defaultAlertRule, failureThreshold:target.failureThreshold,recoveryThreshold:target.recoveryThreshold,
  severity:target.severity,...override
});
const disposition = (result,rule) => result==='ok' ? 'pass' :
  result==='http' || rule.noData==='alert' ? 'fail' : 'missing';

const evidence = row => ({
  observedAt:row.observed_at,result:row.result,httpStatus:row.http_status,latencyMs:row.latency_ms
});

function incidentData(row,target) {
  return {
    id:row.id,label:target.label,environment:target.environment,severity:row.severity,
    firstFailedAt:row.first_failed_at,openedAt:row.opened_at,
    acknowledgedAt:row.acknowledged_at,recoveredAt:row.recovered_at,resolvedAt:row.resolved_at,
    lastFailure:{observedAt:row.last_failed_at,result:row.last_result,httpStatus:row.last_http_status,latencyMs:row.last_latency_ms}
  };
}

async function recordObservation(db,target,holder,observation) {
  const keys = targetArgs(target);
  const lease = await lockMonitor(db,target,holder);
  if (!lease) return false;
  const rule = policyFor(target,lease.alert_rule);
  const {result,httpStatus,latencyMs} = observation;
  // Recovery and observation timestamps must compare exactly after a round trip through a JavaScript Date.
  const {rows:[sample]} = await db.query(`INSERT INTO opsdeck_monitor_samples
    (workspace_id,target_id,target_digest,observed_at,result,http_status,latency_ms)
    VALUES ($1,$2,$3,date_trunc('milliseconds',clock_timestamp()),$4,$5,$6) RETURNING observed_at`,[...keys,result,httpStatus,latencyMs]);
  const observed = sample.observed_at;
  const state = disposition(result,rule);
  const healthy = state === 'pass';
  const threshold = healthy ? rule.recoveryThreshold : rule.failureThreshold;
  const duration = healthy ? 0 : rule.failureSeconds*1000;
  const lookback = duration ? sampleRetention : threshold;
  const {rows:recent} = await db.query(`SELECT observed_at,result FROM opsdeck_monitor_samples WHERE ${targetScope}
    ORDER BY observed_at DESC LIMIT $4`,[...keys,lookback]);
  let contiguous = 0;
  for (const sample of recent) {
    const newer = recent[contiguous-1];
    if (disposition(sample.result,rule)!==state || (newer && newer.observed_at-sample.observed_at>target.intervalSeconds*3000)) break;
    contiguous++;
  }
  const qualified = contiguous>=threshold && observed-recent[contiguous-1].observed_at>=duration;
  if (healthy) {
    if (qualified) {
      const {rows:[recovered]} = await db.query(`UPDATE opsdeck_incidents SET recovered_at=$4
        WHERE ${targetScope} AND recovered_at IS NULL RETURNING id`,[...keys,observed]);
      if (recovered) await enqueueAlert(db,target,rule,recovered.id,'recovered',observed);
    }
  } else if (state==='fail') {
    const {rows:[active]} = await db.query(`UPDATE opsdeck_incidents SET last_failed_at=$4,last_result=$5,last_http_status=$6,last_latency_ms=$7
      WHERE ${targetScope} AND recovered_at IS NULL RETURNING id`,[...keys,observed,result,httpStatus,latencyMs]);
    let id = active?.id;
    if (!id && qualified) {
      id = randomUUID();
      await db.query(`INSERT INTO opsdeck_incidents
        (workspace_id,target_id,target_digest,id,severity,first_failed_at,opened_at,last_failed_at,last_result,last_http_status,last_latency_ms)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10)`,
      [...keys,id,rule.severity,recent[contiguous-1].observed_at,observed,result,httpStatus,latencyMs]);
    }
    if (id) await enqueueAlert(db,target,rule,id,'opened',observed);
  }
  await db.query(`DELETE FROM opsdeck_monitor_samples WHERE ${targetScope} AND observed_at <
    (SELECT observed_at FROM opsdeck_monitor_samples WHERE ${targetScope} ORDER BY observed_at DESC OFFSET $4 LIMIT 1)`,
  [...keys,sampleRetention-1]);
  await scheduleMonitor(db,target,target.intervalSeconds*1000);
  return true;
}

export async function checkDueMonitor(pool,target,signal,probe = checkEndpoint) {
  if (signal.aborted) return false;
  const holder = await claimMonitor(pool,target,target.timeoutMs+10000);
  if (!holder || signal.aborted) return false;
  const observation = await probe(target,signal);
  if (!observation || signal.aborted) return false;
  return transaction(pool,db => recordObservation(db,target,holder,observation));
}

export function startMonitoring(pool,monitors,onError = () => {}) {
  return pollMonitors([...monitors.values()],(target,signal)=>checkDueMonitor(pool,target,signal),{concurrency:4,onError});
}

export function monitoringActions(store,monitors = new Map()) {
  const inScope = (workspace,environment) => [...monitors.values()].filter(target =>
    target.workspace === workspace && (environment === 'all' || target.environment === environment));
  const scopeArgs = (workspace,targets) => [workspace,targets.map(t=>t.id),targets.map(t=>t.digest)];
  const incidentsInScope = `SELECT i.* FROM opsdeck_incidents i JOIN ${registered} USING (target_id,target_digest)
    WHERE i.workspace_id=$1`;
  async function incident(db,workspace,targets,id,lock = '') {
    const {rows:[row]} = await db.query(incidentsInScope+` AND i.id=$4${lock}`,[...scopeArgs(workspace,targets),id]);
    return requireRow(row,'Incident not found.');
  }
  return {
    summary(actor,workspace,environment) {
      return store.within(actor,workspace,monitorReadRoles,async (db,role) => {
        const targets = inScope(workspace,environment);
        if (!targets.length) return {monitors:[],activeIncidents:0};
        const args = scopeArgs(workspace,targets);
        const {rows} = await db.query(`SELECT latest.* FROM ${registered} JOIN LATERAL (
          SELECT s.* FROM opsdeck_monitor_samples s WHERE s.workspace_id=$1
            AND s.target_id=registered.target_id AND s.target_digest=registered.target_digest
          ORDER BY s.observed_at DESC LIMIT 1
        ) latest ON true`,args);
        const {rows:[{count:activeIncidents}]} = await db.query(`SELECT count(*)::int FROM opsdeck_incidents i
          JOIN ${registered} USING (target_id,target_digest) WHERE i.workspace_id=$1 AND recovered_at IS NULL`,args);
        const samples = new Map(rows.map(row=>[row.target_id,row]));
        const aws = await latestAwsEvidence(db,workspace,targets);
        const mayEdit = providerAdmins.includes(role);
        const rules = mayEdit ? new Map((await db.query(`SELECT l.target_id,l.alert_rule FROM opsdeck_monitor_leases l
          JOIN ${registered} USING (target_id,target_digest) WHERE l.workspace_id=$1`,args)).rows.map(row=>[row.target_id,row.alert_rule])) : null;
        const now = Date.now();
        return {activeIncidents,monitors:targets.map(target => {
          const {id,label,environment,intervalSeconds} = target;
          const row = samples.get(id);
          return {
            id,label,environment,intervalSeconds,latest:row ? evidence(row) : null,
            stale:row ? now-row.observed_at > intervalSeconds*3000 : false,
            awsConfigured:!!target.aws,aws:aws.get(id)??null,
            ...(mayEdit?{rule:policyFor(target,rules.get(id)),emailConfigured:!!target.email}:{})
          };
        })};
      });
    },
    list(actor,workspace,environment) {
      return store.within(actor,workspace,monitorReadRoles,async db => {
        const targets = inScope(workspace,environment);
        if (!targets.length) return {configured:false,incidents:[]};
        const {rows} = await db.query(incidentsInScope+
          ' ORDER BY (i.recovered_at IS NULL) DESC, i.opened_at DESC LIMIT 40',scopeArgs(workspace,targets));
        return {configured:true,incidents:rows.map(row=>incidentData(row,monitors.get(workspace+'/'+row.target_id)))};
      });
    },
    detail(actor,workspace,environment,id,minutes) {
      return store.within(actor,workspace,monitorReadRoles,async (db,role) => {
        const row = await incident(db,workspace,inScope(workspace,environment),id);
        const target = monitors.get(workspace+'/'+row.target_id);
        const {rows} = await db.query(`SELECT observed_at,result,http_status,latency_ms FROM opsdeck_monitor_samples
          WHERE ${targetScope} AND observed_at >= $4::timestamptz - interval '5 minutes'
            AND observed_at BETWEEN COALESCE($5::timestamptz,clock_timestamp())-($6::int*interval '1 minute')
                AND COALESCE($5::timestamptz,clock_timestamp())
          ORDER BY observed_at DESC LIMIT 100`,[...targetArgs(target),row.first_failed_at,row.recovered_at,minutes]);
        const aws = await incidentAwsEvidence(db,target,row.first_failed_at,row.recovered_at,providerAdmins.includes(role),minutes);
        const {rows:events} = await db.query(`SELECT action,note,occurred_at AS at FROM opsdeck_incident_events
          WHERE incident_id=$1 ORDER BY occurred_at DESC,id DESC LIMIT 50`,[id]);
        const {rows:deliveries} = await db.query(`SELECT transition,status,attempts,provider_id AS "providerId",due_at AS "dueAt"
          FROM opsdeck_alert_deliveries WHERE incident_id=$1 AND destination=$2 ORDER BY queued_at`,[id,target.email?.digest??'']);
        const {rows:[assignee]} = await db.query(`SELECT u.id, u.email FROM opsdeck_memberships m JOIN opsdeck_users u ON u.id=m.user_id
          WHERE m.workspace_id=$1 AND u.id=$2`,[workspace,row.assignee_id]);
        return {incident:incidentData(row,target),checks:rows.map(evidence),aws,events,deliveries,runbook:target.runbook,
          assignee:assignee ? {label:assignee.email??assignee.id,isYou:assignee.id===actor} : null};
      });
    },
    acknowledge(actor,workspace,environment,id) {
      return store.within(actor,workspace,monitorResponseRoles,async db => {
        const row = await incident(db,workspace,inScope(workspace,environment),id,' FOR UPDATE OF i');
        if (row.acknowledged_at) return;
        if (row.recovered_at) throw new TeamError(409,'This incident has already recovered.');
        await db.query('UPDATE opsdeck_incidents SET acknowledged_at=clock_timestamp() WHERE workspace_id=$1 AND id=$2',[workspace,id]);
        await audit(db,workspace,actor,'incident.acknowledged',id);
      });
    },
    respond(actor,workspace,environment,id,action,input) {
      return store.within(actor,workspace,monitorResponseRoles,async db=>{
        const row = await incident(db,workspace,inScope(workspace,environment),id,' FOR UPDATE OF i');
        if (row.resolved_at) throw new TeamError(409,'This incident has been resolved.');
        let note = null;
        if (action==='assigned') {
          if (row.assignee_id===actor) return;
          await db.query('UPDATE opsdeck_incidents SET assignee_id=$2 WHERE id=$1',[id,actor]);
        } else if (action==='resolved') {
          if (!row.recovered_at) throw new TeamError(409,'Wait for endpoint recovery before resolving the incident.');
          await db.query('UPDATE opsdeck_incidents SET resolved_at=clock_timestamp() WHERE id=$1',[id]);
        } else {
          note = typeof input?.note==='string'?input.note.trim():'';
          if (!note || note.length>500 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(note)) throw new TeamError(400,'Write a note of 1–500 characters.');
        }
        await db.query('INSERT INTO opsdeck_incident_events (id,incident_id,actor_id,action,note) VALUES ($1,$2,$3,$4,$5)',
        [randomUUID(),id,actor,action,note]);
        await audit(db,workspace,actor,'incident.'+action,id);
      });
    },
    updateRule(actor,workspace,environment,id,input) {
      return store.within(actor,workspace,providerAdmins,async db=>{
        const target = requireRow(inScope(workspace,environment).find(item=>item.id===id),'Monitor not found.');
        const rule = validateAlertRule(input,target);
        await db.query(`INSERT INTO opsdeck_monitor_leases (workspace_id,target_id,target_digest,alert_rule) VALUES ($1,$2,$3,$4)
          ON CONFLICT (workspace_id,target_id,target_digest) DO UPDATE SET alert_rule=EXCLUDED.alert_rule`,[...targetArgs(target),rule]);
        await audit(db,workspace,actor,'monitor.rule.updated',id,'success',{silenceUntil:rule.silenceUntil,emailEnabled:rule.emailEnabled});
      });
    }
  };
}

import { randomUUID } from 'node:crypto';
import { checkEndpoint } from './endpoint-check.mjs';
import { TeamError, requireRow } from './errors.mjs';
import { audit, grantRoles, providerAdmins, transaction } from './store.mjs';

const sampleRetention = 240;
const monitorReadRoles = [...providerAdmins,...grantRoles];
const monitorResponseRoles = [...providerAdmins,'operator'];
const targetArgs = target => [target.workspace,target.id,target.digest];
const targetScope = 'workspace_id=$1 AND target_id=$2 AND target_digest=$3';
const registered = 'unnest($2::text[], $3::text[]) AS registered(target_id,target_digest)';

const evidence = row => ({
  observedAt:row.observed_at,result:row.result,httpStatus:row.http_status,latencyMs:row.latency_ms
});

function incidentData(row,target) {
  return {
    id:row.id,label:target.label,environment:target.environment,severity:row.severity,
    firstFailedAt:row.first_failed_at,openedAt:row.opened_at,
    acknowledgedAt:row.acknowledged_at,recoveredAt:row.recovered_at,
    lastFailure:{observedAt:row.last_failed_at,result:row.last_result,httpStatus:row.last_http_status,latencyMs:row.last_latency_ms}
  };
}

async function recordObservation(db,target,holder,observation,jitterMs) {
  const keys = targetArgs(target);
  const lease = await db.query(`SELECT 1 FROM opsdeck_monitor_leases WHERE ${targetScope}
    AND holder=$4 AND lease_until > clock_timestamp() FOR UPDATE`,[...keys,holder]);
  if (!lease.rowCount) return false;
  const {result,httpStatus,latencyMs} = observation;
  // Recovery and observation timestamps must compare exactly after a round trip through a JavaScript Date.
  const {rows:[sample]} = await db.query(`INSERT INTO opsdeck_monitor_samples
    (workspace_id,target_id,target_digest,observed_at,result,http_status,latency_ms)
    VALUES ($1,$2,$3,date_trunc('milliseconds',clock_timestamp()),$4,$5,$6) RETURNING observed_at`,[...keys,result,httpStatus,latencyMs]);
  const observed = sample.observed_at;
  const healthy = result === 'ok';
  const threshold = healthy ? target.recoveryThreshold : target.failureThreshold;
  const {rows:recent} = await db.query(`SELECT observed_at,result FROM opsdeck_monitor_samples WHERE ${targetScope}
    ORDER BY observed_at DESC LIMIT $4`,[...keys,threshold]);
  const qualified = recent.length === threshold && recent.every((item,index) => (item.result === 'ok') === healthy &&
    (index === 0 || recent[index-1].observed_at-item.observed_at <= target.intervalSeconds*3000));
  if (healthy) {
    if (qualified) {
      await db.query(`UPDATE opsdeck_incidents SET recovered_at=$4 WHERE ${targetScope} AND recovered_at IS NULL`,[...keys,observed]);
    }
  } else {
    const active = await db.query(`UPDATE opsdeck_incidents SET last_failed_at=$4,last_result=$5,last_http_status=$6,last_latency_ms=$7
      WHERE ${targetScope} AND recovered_at IS NULL`,[...keys,observed,result,httpStatus,latencyMs]);
    if (!active.rowCount && qualified) {
      await db.query(`INSERT INTO opsdeck_incidents
        (workspace_id,target_id,target_digest,id,severity,first_failed_at,opened_at,last_failed_at,last_result,last_http_status,last_latency_ms)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10)`,
      [...keys,randomUUID(),target.severity,recent.at(-1).observed_at,observed,result,httpStatus,latencyMs]);
    }
  }
  await db.query(`DELETE FROM opsdeck_monitor_samples WHERE ${targetScope} AND observed_at <
    (SELECT observed_at FROM opsdeck_monitor_samples WHERE ${targetScope} ORDER BY observed_at DESC OFFSET $4 LIMIT 1)`,
  [...keys,sampleRetention-1]);
  await db.query(`UPDATE opsdeck_monitor_leases SET holder=NULL,lease_until=NULL,
    next_check_at=clock_timestamp()+($4::int * interval '1 millisecond') WHERE ${targetScope}`,
  [...keys,target.intervalSeconds*1000+jitterMs]);
  return true;
}

export async function checkDueMonitor(pool,target,signal,probe = checkEndpoint) {
  if (signal.aborted) return false;
  const holder = randomUUID();
  const claim = await pool.query(`INSERT INTO opsdeck_monitor_leases (workspace_id,target_id,target_digest,holder,lease_until)
    SELECT id,$2,$3,$4,clock_timestamp()+($5::int * interval '1 millisecond') FROM opsdeck_workspaces WHERE id=$1
    ON CONFLICT (workspace_id,target_id,target_digest) DO UPDATE SET holder=EXCLUDED.holder,lease_until=EXCLUDED.lease_until
    WHERE opsdeck_monitor_leases.next_check_at <= clock_timestamp()
      AND (opsdeck_monitor_leases.lease_until IS NULL OR opsdeck_monitor_leases.lease_until <= clock_timestamp())
    RETURNING holder`,[...targetArgs(target),holder,target.timeoutMs+10000]);
  if (!claim.rowCount || signal.aborted) return false;
  const observation = await probe(target,signal);
  if (!observation || signal.aborted) return false;
  return transaction(pool,db => recordObservation(db,target,holder,observation,Math.floor(Math.random()*1000)));
}

export function startMonitoring(pool,monitors,onError = () => {}) {
  const targets = [...monitors.values()];
  const stop = new AbortController();
  let timer;
  let running;
  async function poll() {
    let index = 0;
    async function worker() {
      while (!stop.signal.aborted && index < targets.length) {
        const target = targets[index++];
        await checkDueMonitor(pool,target,stop.signal).catch(onError);
      }
    }
    await Promise.all(Array.from({length:Math.min(4,targets.length)},worker));
  }
  function tick() {
    running = poll().finally(() => {
      if (!stop.signal.aborted) timer = setTimeout(tick,2000).unref();
    });
  }
  if (targets.length) tick();
  return async () => {
    stop.abort();
    clearTimeout(timer);
    await running;
  };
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
      return store.within(actor,workspace,monitorReadRoles,async db => {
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
        const now = Date.now();
        return {activeIncidents,monitors:targets.map(({id,label,environment,intervalSeconds}) => {
          const row = samples.get(id);
          return {
            label,environment,intervalSeconds,latest:row ? evidence(row) : null,
            stale:row ? now-row.observed_at > intervalSeconds*3000 : false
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
    detail(actor,workspace,environment,id) {
      return store.within(actor,workspace,monitorReadRoles,async db => {
        const row = await incident(db,workspace,inScope(workspace,environment),id);
        const target = monitors.get(workspace+'/'+row.target_id);
        const {rows} = await db.query(`SELECT observed_at,result,http_status,latency_ms FROM opsdeck_monitor_samples
          WHERE ${targetScope} AND observed_at >= $4::timestamptz - interval '5 minutes'
            AND ($5::timestamptz IS NULL OR observed_at <= $5)
          ORDER BY observed_at DESC LIMIT 50`,[...targetArgs(target),row.first_failed_at,row.recovered_at]);
        return {incident:incidentData(row,target),checks:rows.map(evidence)};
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
    }
  };
}

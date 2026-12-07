import { randomUUID } from 'node:crypto';

export const monitorKeys = target => [target.workspace,target.id,target.digest];
export const monitorScope = 'workspace_id=$1 AND target_id=$2 AND target_digest=$3';

export async function claimMonitor(pool,target,durationMs) {
  const holder = randomUUID();
  const result = await pool.query(`INSERT INTO opsdeck_monitor_leases (workspace_id,target_id,target_digest,holder,lease_until)
    SELECT id,$2,$3,$4,clock_timestamp()+($5::int * interval '1 millisecond') FROM opsdeck_workspaces WHERE id=$1
    ON CONFLICT (workspace_id,target_id,target_digest) DO UPDATE SET holder=EXCLUDED.holder,lease_until=EXCLUDED.lease_until
    WHERE opsdeck_monitor_leases.next_check_at <= clock_timestamp()
      AND (opsdeck_monitor_leases.lease_until IS NULL OR opsdeck_monitor_leases.lease_until <= clock_timestamp())
    RETURNING holder`,[...monitorKeys(target),holder,durationMs]);
  return result.rowCount ? holder : null;
}

export async function lockMonitor(db,target,holder) {
  const {rows:[lease]} = await db.query(`SELECT alert_rule FROM opsdeck_monitor_leases WHERE ${monitorScope}
    AND holder=$4 AND lease_until > clock_timestamp() FOR UPDATE`,[...monitorKeys(target),holder]);
  return lease;
}

export function scheduleMonitor(db,target,delayMs) {
  return db.query(`UPDATE opsdeck_monitor_leases SET holder=NULL,lease_until=NULL,
    next_check_at=clock_timestamp()+($4::int * interval '1 millisecond') WHERE ${monitorScope}`,
  [...monitorKeys(target),delayMs+Math.floor(Math.random()*1000)]);
}

export function pollMonitors(targets,job,{concurrency,delayMs=2000,onError=()=>{}}) {
  const stop = new AbortController();
  let timer, running;
  async function tick() {
    let index = 0;
    const worker = async () => {
      while (!stop.signal.aborted && index < targets.length) {
        await job(targets[index++],stop.signal).catch(onError);
      }
    };
    await Promise.all(Array.from({length:Math.min(concurrency,targets.length)},worker));
    if (!stop.signal.aborted) timer = setTimeout(start,delayMs).unref();
  }
  const start = () => { running = tick(); };
  if (targets.length) start();
  return async () => {
    stop.abort();
    clearTimeout(timer);
    await running;
  };
}

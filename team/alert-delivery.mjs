import { randomUUID } from 'node:crypto';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { roleClientOptions } from './aws-monitoring.mjs';
import { monitorKeys, pollMonitors } from './monitor-worker.mjs';

export async function enqueueAlert(db,target,rule,id,transition,at) {
  if (!target.email || !rule.emailEnabled || (rule.silenceUntil && Date.parse(rule.silenceUntil)>at.getTime())) return;
  const values = [...monitorKeys(target),id,transition,target.email.digest,at,rule.cooldownSeconds];
  await db.query(`INSERT INTO opsdeck_alert_deliveries (incident_id,transition,destination)
    SELECT $4,$5,$6
    WHERE ($5='opened' AND NOT EXISTS (
      SELECT 1 FROM opsdeck_alert_deliveries d JOIN opsdeck_incidents i ON i.id=d.incident_id
      WHERE i.workspace_id=$1 AND i.target_id=$2 AND i.target_digest=$3 AND i.id<>$4
        AND d.destination=$6 AND d.transition='opened' AND d.queued_at>$7::timestamptz-($8::int * interval '1 second')
    )) OR ($5='recovered' AND EXISTS (
      SELECT 1 FROM opsdeck_alert_deliveries WHERE incident_id=$4 AND destination=$6 AND transition='opened'
    )) ON CONFLICT DO NOTHING`,values);
}

const deliveryScope = 'i.workspace_id=$1 AND i.target_id=$2 AND i.target_digest=$3 AND d.destination=$4';
async function claimDelivery(pool,target,holder) {
  const keys = [...monitorKeys(target),target.email.digest];
  await pool.query(`UPDATE opsdeck_alert_deliveries d SET status='unknown',holder=NULL,lease_until=NULL
    FROM opsdeck_incidents i WHERE d.incident_id=i.id AND ${deliveryScope} AND d.status='sending'
      AND d.lease_until <= clock_timestamp()`,keys);
  await pool.query(`UPDATE opsdeck_alert_deliveries d SET status='failed'
    FROM opsdeck_incidents i, opsdeck_monitor_leases l WHERE d.incident_id=i.id AND ${deliveryScope} AND d.status='queued'
      AND (l.workspace_id,l.target_id,l.target_digest)=(i.workspace_id,i.target_id,i.target_digest)
      AND (l.alert_rule->>'emailEnabled' IS DISTINCT FROM 'true' OR
      (d.transition='opened' AND i.recovered_at IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM opsdeck_alert_deliveries recovered WHERE recovered.incident_id=i.id
          AND recovered.destination=d.destination AND recovered.transition='recovered'
      )) OR (d.transition='recovered' AND EXISTS (
        SELECT 1 FROM opsdeck_alert_deliveries o WHERE o.incident_id=i.id AND o.destination=d.destination
          AND o.transition='opened' AND o.status IN ('failed','unknown')
      )))`,keys);
  const {rows:[delivery]} = await pool.query(`WITH next AS (
    SELECT d.incident_id,d.transition,d.destination FROM opsdeck_alert_deliveries d
    JOIN opsdeck_incidents i ON i.id=d.incident_id
    JOIN opsdeck_monitor_leases l ON (l.workspace_id,l.target_id,l.target_digest)=(i.workspace_id,i.target_id,i.target_digest)
    WHERE ${deliveryScope} AND d.status='queued' AND d.due_at<=clock_timestamp()
      AND l.alert_rule->>'emailEnabled'='true'
      AND COALESCE((l.alert_rule->>'silenceUntil')::timestamptz<=clock_timestamp(),true)
      AND (d.transition='opened' OR EXISTS (
        SELECT 1 FROM opsdeck_alert_deliveries earlier WHERE earlier.incident_id=d.incident_id
          AND earlier.destination=d.destination AND earlier.transition='opened' AND earlier.status='sent'
      ))
    ORDER BY d.due_at,d.incident_id,d.transition LIMIT 1 FOR UPDATE OF d SKIP LOCKED
  ) UPDATE opsdeck_alert_deliveries d SET status='sending',attempts=attempts+1,holder=$5,
      lease_until=clock_timestamp()+interval '25 seconds' FROM next
    WHERE (d.incident_id,d.transition,d.destination)=(next.incident_id,next.transition,next.destination) RETURNING d.*`,[...keys,holder]);
  return delivery;
}

export async function deliverAlert(pool,target,send,signal) {
  if (signal.aborted) return false;
  const holder = randomUUID();
  const row = await claimDelivery(pool,target,holder);
  if (!row || signal.aborted) return false;
  let status, provider = null;
  try {
    const result = await send(new SendEmailCommand({
      FromEmailAddress:target.email.from,Destination:{ToAddresses:[target.email.to]},
      Content:{Simple:{Subject:{Data:'OpsDeck endpoint '+row.transition},Body:{Text:{
        Data:`Endpoint: ${target.label}\nEnvironment: ${target.environment}\nIncident: ${row.incident_id}\nState: ${row.transition}`
      }}}}
    }),{abortSignal:AbortSignal.any([signal,AbortSignal.timeout(8000)])});
    if (typeof result.MessageId==='string' && /^[a-zA-Z0-9._-]{1,150}$/.test(result.MessageId)) provider=result.MessageId;
    status = provider?'sent':'unknown';
  } catch (error) {
    const code = error?.$metadata?.httpStatusCode;
    // SES has no request idempotency token. Retry explicit throttling only.
    status = code===429 ? (row.attempts<3?'queued':'failed') : code>=400 && code<500 ? 'failed' : 'unknown';
  }
  await pool.query(`UPDATE opsdeck_alert_deliveries SET status=$5,provider_id=$6,holder=NULL,lease_until=NULL,
    due_at=clock_timestamp()+($7::int * interval '1 second')
    WHERE incident_id=$1 AND transition=$2 AND destination=$3 AND holder=$4 AND status='sending'`,
  [row.incident_id,row.transition,row.destination,holder,status,provider,30*2**(row.attempts-1)]);
  return true;
}

export function startAlertDelivery(pool,monitors,onError) {
  const targets = [...monitors.values()].filter(target=>target.email);
  const clients = new Map(targets.map(target=>[target,new SESv2Client(roleClientOptions(target.email,'opsdeck-alert-delivery'))]));
  return pollMonitors(targets,(target,signal)=>deliverAlert(pool,target,clients.get(target).send.bind(clients.get(target)),signal),
    {concurrency:2,delayMs:5000,onError});
}

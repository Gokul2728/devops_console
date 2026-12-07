import { createHash } from 'node:crypto';
import { EC2Client, DescribeInstanceStatusCommand, DescribeVolumesCommand } from '@aws-sdk/client-ec2';
import { RDSClient, DescribeDBInstancesCommand } from '@aws-sdk/client-rds';
import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient, GetLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { fromTemporaryCredentials } from '@aws-sdk/credential-providers';
import { claimMonitor, lockMonitor, pollMonitors, scheduleMonitor } from './monitor-worker.mjs';
import { transaction } from './store.mjs';

const evidencePeriodMs = 60000;
const evidenceDeadlineMs = 8000;
const sampleScope = 'workspace_id=$1 AND target_id=$2 AND binding=$3';
const signedRequest = {maxAttempts:1,requestHandler:{connectionTimeout:1500,requestTimeout:5000,throwOnRequestTimeout:true}};
export function roleClientOptions({roleArn,region},session) {
  return {
    ...signedRequest,region,
    credentials:fromTemporaryCredentials({
      clientConfig:{...signedRequest,region},params:{RoleArn:roleArn,RoleSessionName:session,DurationSeconds:900}
    })
  };
}
const unavailable = error => ({state:/throttl|toomanyrequests/i.test(error?.name??'')?'throttled':'unavailable'});
const available = value => ({state:value === null?'missing':'available',value});
const word = value => typeof value==='string' && /^[a-zA-Z0-9_-]{1,45}$/.test(value) ? value : null;
const numeric = value => Number.isFinite(value) && value>=0 ? value : null;
const dateOf = value => Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : null;

const metric = (name,namespace,dimension,value,unit) => ({
  Label:name,MetricStat:{Metric:{MetricName:name,Namespace:namespace,Dimensions:[{Name:dimension,Value:value}]},
    Period:300,Stat:'Average',Unit:unit},ReturnData:true
});
function metricsFor(config) {
  const maps = [
    metric('CPUUtilization','AWS/EC2','InstanceId',config.instanceId,'Percent'),
    metric('NetworkIn','AWS/EC2','InstanceId',config.instanceId,'Bytes'),
    metric('NetworkOut','AWS/EC2','InstanceId',config.instanceId,'Bytes')
  ];
  if (config.dbInstanceIdentifier) {
    for (const [name,unit] of [['DatabaseConnections','Count'],['FreeStorageSpace','Bytes'],['ReadLatency','Seconds']])
      maps.push(metric(name,'AWS/RDS','DBInstanceIdentifier',config.dbInstanceIdentifier,unit));
  }
  for (const id of config.volumeIds) maps.push(metric('VolumeQueueLength','AWS/EBS','VolumeId',id,'Count'));
  return maps.map((query,index)=>({...query,Id:'m'+index}));
}
function newestMetric(result,query,windowStart,now) {
  const pairs = (result?.Timestamps??[]).slice(0,12).map((time,i)=>({at:new Date(time).getTime(),value:numeric(result.Values?.[i])}));
  const latest = pairs.filter(p=>p.at>=windowStart && p.at<=now && p.value!==null).sort((a,b)=>b.at-a.at)[0];
  const observed = query.MetricStat;
  return {metric:query.Label,resource:observed.Metric.Dimensions[0].Value,unit:observed.Unit,
    state:result?.StatusCode==='Complete'?'complete':result?'partial':'missing',
    value:latest?.value??null,at:latest?new Date(latest.at).toISOString():null};
}

function structuredEvents(data,start,now) {
  const events = [];
  for (const event of (data.events??[]).slice(0,25)) {
    if (!Number.isSafeInteger(event.timestamp) || event.timestamp<start || event.timestamp>=now ||
        typeof event.message!=='string' || event.message.length>4096) continue;
    try {
      const item = JSON.parse(event.message);
      if (item?.event==='opsdeck.workload' && ['healthy','unhealthy','starting','stopped','unknown'].includes(item.health)) {
        events.push({kind:'workload',at:dateOf(event.timestamp),health:item.health,restarts:numeric(item.restarts)});
      }
      if (item?.event==='opsdeck.http' && Number.isInteger(item.status) && item.status>=100 && item.status<=599) {
        events.push({kind:'http',at:dateOf(event.timestamp),status:item.status});
      }
      if (item?.event==='opsdeck.release.verified' && item.health==='healthy' &&
          typeof item.sha==='string' && /^[0-9a-f]{40}$/.test(item.sha) &&
          typeof item.digest==='string' && /^sha256:[0-9a-f]{64}$/.test(item.digest)) {
        const runId = /^[1-9][0-9]{0,18}$/.test(item.runId??'') ? String(item.runId) : null;
        const attempt = Number.isSafeInteger(item.attempt) && item.attempt>0 ? item.attempt : null;
        events.push({kind:'release',at:dateOf(event.timestamp),sha:item.sha,digest:item.digest,health:'healthy',runId,attempt});
      }
    } catch { /* Structured, allowlisted fields are the only log evidence retained. */ }
  }
  return events.sort((a,b)=>b.at.localeCompare(a.at));
}

export function awsCollector(config) {
  const opts = roleClientOptions(config,'opsdeck-observations');
  const ec2 = new EC2Client(opts), rds = new RDSClient(opts), metrics = new CloudWatchClient(opts), logs = new CloudWatchLogsClient(opts);
  return (signal,now) => collectAwsEvidence(config,{ec2,rds,metrics,logs},signal,now);
}

export async function collectAwsEvidence(config,clients,signal,now=Date.now()) {
  const request = {abortSignal:AbortSignal.any([signal,AbortSignal.timeout(evidenceDeadlineMs)])};
  const lookup = async (callback) => {
    try { return available(await callback()); }
    catch(error) { return unavailable(error); }
  };
  const readLogs = async (registration,span) => {
    if (!registration) return {state:'unconfigured'};
    return lookup(async () => {
      const start = now-span;
      const data = await clients.logs.send(new GetLogEventsCommand({
        logGroupName:registration.group,logStreamName:registration.name,startTime:start,endTime:now,limit:25,startFromHead:false,unmask:false
      }),request);
      return structuredEvents(data,start,now);
    });
  };
  const queries = metricsFor(config);
  const metricStart = now-30*60000;
  const [compute,database,storage,metrics,workloadLog,releaseLog] = await Promise.all([
    lookup(async () => {
      const result = await clients.ec2.send(new DescribeInstanceStatusCommand({InstanceIds:[config.instanceId],IncludeAllInstances:true}),request);
      const row = result.InstanceStatuses?.find(item=>item.InstanceId===config.instanceId);
      return row ? {id:config.instanceId,state:word(row.InstanceState?.Name),instance:word(row.InstanceStatus?.Status),
        system:word(row.SystemStatus?.Status)} : null;
    }),
    config.dbInstanceIdentifier ? lookup(async () => {
      const data = await clients.rds.send(new DescribeDBInstancesCommand({DBInstanceIdentifier:config.dbInstanceIdentifier}),request);
      const row = data.DBInstances?.find(item=>item.DBInstanceIdentifier===config.dbInstanceIdentifier);
      return row ? {id:config.dbInstanceIdentifier,status:word(row.DBInstanceStatus),engine:word(row.Engine)} : null;
    }) : {state:'unconfigured'},
    config.volumeIds.length ? lookup(async () => {
      const data = await clients.ec2.send(new DescribeVolumesCommand({VolumeIds:config.volumeIds}),request);
      return (data.Volumes??[]).filter(item=>config.volumeIds.includes(item.VolumeId)).map(item=>({
        id:item.VolumeId,state:word(item.State),sizeGiB:numeric(item.Size),type:word(item.VolumeType)
      }));
    }) : {state:'unconfigured'},
    lookup(async () => {
      const data = await clients.metrics.send(new GetMetricDataCommand({
        MetricDataQueries:queries,StartTime:new Date(metricStart),EndTime:new Date(now),ScanBy:'TimestampDescending',MaxDatapoints:120
      }),request);
      return queries.map(q=>newestMetric(data.MetricDataResults?.find(p=>p.Id===q.Id),q,metricStart,now));
    }),
    readLogs(config.workloadLog,15*60000),
    readLogs(config.releaseLog,7*86400000)
  ]);
  return {compute,database,storage,metrics,
    workload:{state:workloadLog.state,value:workloadLog.value?.find(event=>event.kind==='workload')??null},
    logs:{state:workloadLog.state,value:workloadLog.value?.filter(event=>event.kind!=='release').slice(0,15)??[]},
    release:{state:releaseLog.state,value:releaseLog.value?.find(event=>event.kind==='release')??null}};
}

function binding(target) {
  return createHash('sha256').update(target.digest+'\n'+target.aws.digest).digest('hex');
}
const evidenceKeys = target => [target.workspace,target.id,binding(target)];

export async function captureAwsEvidence(pool,target,collect,signal) {
  const lease = {...target,id:'aws:'+target.id,digest:binding(target)};
  if (signal.aborted) return false;
  const holder = await claimMonitor(pool,lease,20000);
  if (!holder || signal.aborted) return false;
  const observedAt = new Date();
  const data = await collect(signal,observedAt.getTime());
  if (signal.aborted) return false;
  return transaction(pool,async db=>{
    if (!await lockMonitor(db,lease,holder)) return false;
    const keys = evidenceKeys(target);
    await db.query(`INSERT INTO opsdeck_monitor_evidence VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT DO NOTHING`,[...keys,observedAt,data]);
    await db.query(`DELETE FROM opsdeck_monitor_evidence WHERE ${sampleScope} AND observed_at <
      (SELECT observed_at FROM opsdeck_monitor_evidence WHERE ${sampleScope} ORDER BY observed_at DESC OFFSET 239 LIMIT 1)`,keys);
    const throttled = Object.values(data).some(item=>item.state==='throttled');
    await scheduleMonitor(db,lease,throttled?2*evidencePeriodMs:evidencePeriodMs);
    return true;
  });
}

export function startAwsMonitoring(pool,monitors,onError) {
  const targets = [...monitors.values()].filter(target=>target.aws);
  const collectors = new Map(targets.map(target=>[target,awsCollector(target.aws)]));
  return pollMonitors(targets,(target,signal)=>captureAwsEvidence(pool,target,collectors.get(target),signal),
    {concurrency:2,onError});
}

function observation(row,mayReadLogs) {
  const {logs,...signals} = row.data;
  return {observedAt:row.observed_at,stale:Date.now()-row.observed_at>3*evidencePeriodMs,
    ...signals,...(mayReadLogs?{logs}:{})};
}

export async function latestAwsEvidence(db,workspace,targets) {
  const registered = targets.filter(target=>target.aws);
  if (!registered.length) return new Map();
  const {rows} = await db.query(`SELECT latest.* FROM unnest($2::text[],$3::text[]) AS target(id,binding) JOIN LATERAL (
    SELECT e.* FROM opsdeck_monitor_evidence e WHERE e.workspace_id=$1 AND e.target_id=target.id AND e.binding=target.binding
    ORDER BY observed_at DESC LIMIT 1) latest ON true`,[workspace,registered.map(target=>target.id),registered.map(binding)]);
  return new Map(rows.map(row=>[row.target_id,observation(row,false)]));
}

export async function incidentAwsEvidence(db,target,opened,recovered,mayReadLogs,minutes) {
  if (!target.aws) return [];
  const {rows} = await db.query(`WITH nearby AS (
    SELECT * FROM opsdeck_monitor_evidence WHERE ${sampleScope}
      AND observed_at BETWEEN $4::timestamptz - interval '5 minutes'
        AND COALESCE($5::timestamptz + interval '2 minutes',clock_timestamp())
      AND observed_at >= COALESCE($5::timestamptz,clock_timestamp())-($6::int*interval '1 minute')
  ), first AS (
    SELECT * FROM nearby ORDER BY abs(EXTRACT(EPOCH FROM observed_at-$4::timestamptz)) LIMIT 2
  ), recent AS (
    SELECT * FROM nearby ORDER BY observed_at DESC LIMIT 6
  ) SELECT * FROM first UNION SELECT * FROM recent ORDER BY observed_at DESC`,[...evidenceKeys(target),opened,recovered,minutes]);
  return rows.map(row=>observation(row,mayReadLogs));
}

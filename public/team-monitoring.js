import { icon } from './icons.js';
import { environmentNames, href, panelHeading } from './console-ui.js';
import { button, canManage, date, esc, table } from './team-inventory.js';

const resultLabel = Object.freeze({
  ok:'Healthy',http:'HTTP failure',dns:'DNS unavailable',destination:'Destination refused',
  timeout:'Check timed out',tls:'TLS check failed',connection:'Connection failed'
});
const env = value => environmentNames[value] || value;
const elapsed = check => check ? check.latencyMs+' ms' : '—';
const checkLabel = check => check?.httpStatus ? 'HTTP '+check.httpStatus : resultLabel[check?.result] || '—';
const checkState = monitor => monitor.stale ? 'Stale' : resultLabel[monitor.latest?.result] || 'Awaiting first check';
const badge = (label,color = '') => '<span class="pill '+color+'"><i></i>'+esc(label)+'</span>';
const incidentState = incident => incident.resolvedAt ? badge('Resolved','green') :
  incident.recoveredAt ? badge('Recovered','green') :
  incident.acknowledgedAt ? badge('Acknowledged','amber') : badge('Open','red');
const shortCheck = check => [checkLabel(check),elapsed(check)].join(' · ');

export function endpointRows(monitors) {
  return table(['Endpoint','Environment','State','Response','Latency','Last checked'],monitors.map(monitor =>
    [monitor.label,env(monitor.environment),checkState(monitor),
      monitor.latest?.httpStatus ?? '—',elapsed(monitor.latest),date(monitor.latest?.observedAt)]));
}

export function monitoringPage({monitors}) {
  const summary = '<section class="panel team-section">'+panelHeading('Endpoint checks','Latest observation for each enrolled service.')+
    '<div class="team-section-body">'+(monitors.length ? endpointRows(monitors) :
      '<p class="team-empty">No endpoints are configured for this scope.</p>')+'</div></section>';
  return summary+monitors.map(monitor=>{
    const aws = monitor.awsConfigured ? section(monitor.label+' · AWS',env(monitor.environment),monitor.aws ?
      awsSignals(monitor.aws) : '<p class="team-empty">Awaiting AWS observations.</p>') : '';
    return aws+(monitor.rule ? ruleEditor(monitor) : '');
  }).join('');
}

const section = (title,subtitle,body) => '<section class="panel team-section team-monitor-panel">'+panelHeading(title,subtitle)+
  '<div class="team-section-body">'+body+'</div></section>';
const option = (value,label,chosen) => '<option value="'+esc(value)+'"'+(value===chosen?' selected':'')+'>'+esc(label)+'</option>';

function ruleEditor(monitor) {
  const rule = monitor.rule;
  const number = (name,label,min,max) => '<label>'+label+' <input required name="'+name+'" type="number" min="'+min+
    '" max="'+max+'" value="'+esc(rule[name])+'"></label>';
  return section(monitor.label+' · Alert rule',env(monitor.environment),
    '<details><summary>Edit alert rule</summary><form class="team-form" method="post" data-monitor-rule data-id="'+esc(monitor.id)+'"'+
    ' data-until="'+esc(rule.silenceUntil??'')+'"><div class="team-controls">'+
    number('failureThreshold','Failed checks',1,10)+number('recoveryThreshold','Healthy checks to recover',1,10)+
    number('failureSeconds','Failure duration in seconds',0,1800)+number('cooldownSeconds','Email cooldown in seconds',0,3600)+
    '<label>Severity <select name="severity">'+option('warning','Warning',rule.severity)+option('critical','Critical',rule.severity)+'</select></label>'+
    '<label>Missing HTTP response <select name="noData">'+option('alert','Count as failure',rule.noData)+option('ignore','Skip evaluation',rule.noData)+'</select></label>'+
    '<label>Silence email <select name="silence">'+option('keep','Keep current',null)+option('clear','Clear silence',null)+
    option('15','15 minutes',null)+option('60','1 hour',null)+option('240','4 hours',null)+'</select></label></div>'+
    (rule.silenceUntil && new Date(rule.silenceUntil)>Date.now()?'<p>Silenced until '+esc(date(rule.silenceUntil))+'</p>':'')+
    (monitor.emailConfigured ? '<label><input type="checkbox" name="emailEnabled"'+(rule.emailEnabled?' checked':'')+'> Send email to the enrolled recipient</label>' :
      '<p>In-app alerts. An email route can be enrolled in the registry.</p>')+
    '<button class="btn" type="submit">Save rule</button></form></details>');
}

function awsSignals(data) {
  const unavailable = signal => signal?.state ?? 'unavailable';
  const rows = [];
  const compute = data.compute?.value, db = data.database?.value;
  rows.push(['EC2',compute?.id??'—',compute?[compute.state,compute.system,compute.instance].filter(Boolean).join(' · '):unavailable(data.compute)]);
  if (data.database?.state!=='unconfigured') rows.push(['RDS',db?.id??'—',db?.status??unavailable(data.database)]);
  const volumes = data.storage?.value??[];
  if (data.storage?.state!=='unconfigured' && !volumes.length) rows.push(['EBS','—',unavailable(data.storage)==='available'?'No volumes found':unavailable(data.storage)]);
  for (const vol of volumes) rows.push(['EBS',vol.id,[vol.state,vol.type,vol.sizeGiB===null?null:vol.sizeGiB+' GiB'].filter(Boolean).join(' · ')]);
  const measurements = data.metrics?.value??[];
  return '<p>Collected '+esc(date(data.observedAt))+(data.stale?' · Stale':'')+'</p>'+
    table(['Service','Resource','Observed state'],rows)+(measurements.length ?
      table(['Metric','Resource','Value','Sampled'],measurements.map(value=>[value.metric,value.resource,
        value.value===null?value.state:Number(value.value.toPrecision(5))+' '+value.unit+(value.state==='partial'?' (partial)':''),date(value.at)])) :
      '<p>CloudWatch metrics '+esc(unavailable(data.metrics))+'.</p>');
}

function investigation(observations) {
  if (!observations.length) return '<p>No AWS observations in this range.</p>';
  return observations.map(data=>{
    const run = data.release?.value;
    const workload = data.workload?.value;
    const release = run ? '<p>Verified running release '+esc(run.sha)+' · '+esc(run.digest)+' · '+esc(date(run.at))+
      (run.runId?' · Run '+esc(run.runId)+(run.attempt?' attempt '+esc(run.attempt):''):'')+'</p>' :
      '<p>Release evidence '+esc(data.release?.state==='available'?'missing':data.release?.state??'unavailable')+'.</p>';
    const workloadText = workload ? '<p>Workload '+esc(workload.health)+' · '+esc(workload.restarts??'—')+' restarts · '+esc(date(workload.at))+'</p>' :
      '<p>Workload evidence '+esc(data.workload?.state==='available'?'missing':data.workload?.state??'unavailable')+'.</p>';
    const events = data.logs?.value??[];
    return '<details><summary>AWS observation · '+esc(date(data.observedAt))+'</summary>'+awsSignals(data)+release+workloadText+
      (events.length?table(['Log time','Event','Result'],events.map(event=>[date(event.at),event.kind,event.status??event.health])):
        data.logs?'<p>Structured logs '+esc(data.logs.state==='available'?'empty':data.logs.state)+'.</p>':'')+'</details>';
  }).join('');
}

export function alertsPage({configured,incidents},workspace) {
  const rows = incidents.map(incident =>
    '<a class="incident-row" href="#/alerts/'+esc(workspace)+'/'+esc(incident.id)+'">'+
    '<span class="incident-symbol '+(incident.severity==='critical'?'red':'amber')+'" aria-hidden="true">'+icon('bell',16)+'</span>'+
    '<span><strong>'+esc(incident.label)+'</strong><small>'+esc(env(incident.environment))+
    ' · '+esc(checkLabel(incident.lastFailure))+' · Opened '+esc(date(incident.openedAt))+'</small></span>'+
    incidentState(incident)+'</a>').join('');
  return '<section class="panel team-section">'+panelHeading('Endpoint incidents','Open and recent recovered incidents.')+
    (rows ? '<div class="alert-page-list">'+rows+'</div>' : '<p class="team-empty">'+
      (configured?'No incidents have been recorded.':'No endpoints are configured for this scope.')+'</p>')+'</section>';
}

export function incidentPage({incident,checks,aws=[],events:responses=[],deliveries=[],assignee,runbook},role,minutes=60) {
  const responder = (canManage(role) || role==='operator') && !incident.resolvedAt;
  const actions = responder ? [
    !incident.recoveredAt && !incident.acknowledgedAt ? button('acknowledge-incident','Acknowledge',incident.id) : '',
    !assignee?.isYou ? button('assign-incident','Assign to me',incident.id) : '',
    incident.recoveredAt ? button('resolve-incident','Resolve',incident.id) : ''
  ].join('') : '';
  const events = [
    {at:incident.firstFailedAt,label:'First failed check'},
    {at:incident.openedAt,label:'Incident opened'},
    {at:incident.acknowledgedAt,label:'Acknowledged'},
    {at:incident.recoveredAt,label:'Endpoint recovered'},
    ...responses.map(event=>({at:event.at,label:({assigned:'Assigned',noted:event.note,resolved:'Resolved'})[event.action]}))
  ].filter(event=>event.at).sort((a,b)=>new Date(a.at)-new Date(b.at));
  const timeline = events.map(event=>'<div class="signal-row"><strong>'+esc(event.label)+'</strong><time datetime="'+
    esc(event.at)+'">'+esc(date(event.at))+'</time></div>').join('');
  return '<div class="back"><a class="text-link" href="'+href('alerts')+'">All alerts</a></div>'+
    '<section class="panel detail-panel">'+panelHeading(incident.label,env(incident.environment),incidentState(incident))+
    '<dl class="details"><div><dt>Severity</dt><dd>'+esc(incident.severity)+'</dd></div>'+
    '<div><dt>First failure</dt><dd>'+esc(date(incident.firstFailedAt))+'</dd></div>'+
    '<div><dt>Last failure</dt><dd>'+esc(shortCheck(incident.lastFailure))+'</dd></div>'+
    '<div><dt>Observed at</dt><dd>'+esc(date(incident.lastFailure.observedAt))+'</dd></div>'+
    '<div><dt>Assignee</dt><dd>'+esc(assignee?.label??'Unassigned')+'</dd></div></dl>'+
    (runbook?'<p><a class="text-link" href="'+esc(runbook)+'" target="_blank" rel="noopener noreferrer">Service runbook</a></p>':'')+
    (actions?'<div class="detail-actions">'+actions+'</div>':'')+'</section>'+
    '<section class="panel detail-panel">'+panelHeading('Incident timeline')+'<div class="signal-list">'+timeline+'</div></section>'+
    (responder?section('Add a note','',
      '<form class="team-form" method="post" data-incident-note data-id="'+esc(incident.id)+'"><label>Note <textarea required name="note" maxlength="500"></textarea></label>'+
      '<button class="btn" type="submit">Add note</button></form>'):'')+
    section('Investigation range','Relative to now for an open incident, or to the recovery time.',
      '<label>Time range <select data-incident-range>'+option(15,'15 minutes',minutes)+option(60,'1 hour',minutes)+option(240,'4 hours',minutes)+'</select></label>')+
    '<section class="panel team-section">'+panelHeading('Endpoint evidence','Check history around this incident.')+
    '<div class="team-section-body">'+(checks.length ?
      table(['Observed','Result','Latency'],checks.map(check=>[date(check.observedAt),checkLabel(check),elapsed(check)])) :
      '<p class="team-empty">No retained samples in this time range.</p>')+'</div></section>'+
    section('AWS and release evidence','Health and release observations near this incident.',investigation(aws))+
    (deliveries.length?section('Email delivery','',
      table(['Event','Status','Attempts','Provider reference'],deliveries.map(d=>[d.transition,d.status,d.attempts,d.providerId??'—']))):'');
}

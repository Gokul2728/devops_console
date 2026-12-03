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
const incidentState = incident => incident.recoveredAt ? badge('Recovered','green') :
  incident.acknowledgedAt ? badge('Acknowledged','amber') : badge('Open','red');
const shortCheck = check => [checkLabel(check),elapsed(check)].join(' · ');

export function endpointRows(monitors) {
  return table(['Endpoint','Environment','State','Response','Latency','Last checked'],monitors.map(monitor =>
    [monitor.label,env(monitor.environment),checkState(monitor),
      monitor.latest?.httpStatus ?? '—',elapsed(monitor.latest),date(monitor.latest?.observedAt)]));
}

export function monitoringPage({monitors}) {
  return '<section class="panel team-section">'+panelHeading('Endpoint checks','Latest observation for each enrolled service.')+
    '<div class="team-section-body">'+(monitors.length ? endpointRows(monitors) :
      '<p class="team-empty">No endpoints are configured for this scope.</p>')+'</div></section>';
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

export function incidentPage({incident,checks},role) {
  const actions = (canManage(role) || role==='operator') && !incident.recoveredAt && !incident.acknowledgedAt
    ? button('acknowledge-incident','Acknowledge',incident.id) : '';
  const events = [
    {at:incident.firstFailedAt,label:'First failed check'},
    {at:incident.openedAt,label:'Incident opened'},
    {at:incident.acknowledgedAt,label:'Acknowledged'},
    {at:incident.recoveredAt,label:'Endpoint recovered'}
  ].filter(event=>event.at).sort((a,b)=>new Date(a.at)-new Date(b.at));
  const timeline = events.map(event=>'<div class="signal-row"><strong>'+esc(event.label)+'</strong><time datetime="'+
    esc(event.at)+'">'+esc(date(event.at))+'</time></div>').join('');
  return '<div class="back"><a class="text-link" href="'+href('alerts')+'">All alerts</a></div>'+
    '<section class="panel detail-panel">'+panelHeading(incident.label,env(incident.environment),incidentState(incident))+
    '<dl class="details"><div><dt>Severity</dt><dd>'+esc(incident.severity)+'</dd></div>'+
    '<div><dt>First failure</dt><dd>'+esc(date(incident.firstFailedAt))+'</dd></div>'+
    '<div><dt>Last failure</dt><dd>'+esc(shortCheck(incident.lastFailure))+'</dd></div>'+
    '<div><dt>Observed at</dt><dd>'+esc(date(incident.lastFailure.observedAt))+'</dd></div></dl>'+
    (actions?'<div class="detail-actions">'+actions+'</div>':'')+'</section>'+
    '<section class="panel detail-panel">'+panelHeading('Incident timeline')+'<div class="signal-list">'+timeline+'</div></section>'+
    '<section class="panel team-section">'+panelHeading('Endpoint evidence','Check history around this incident.')+
    '<div class="team-section-body">'+(checks.length ?
      table(['Observed','Result','Latency'],checks.map(check=>[date(check.observedAt),checkLabel(check),elapsed(check)])) :
      '<p class="team-empty">No retained samples in this time range.</p>')+'</div></section>';
}

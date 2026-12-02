import { icon } from './icons.js';
import {
  initial, sources, defaultQuery, readSample, scoped, quickAction,
  submitOperation, finishOperation, decideOperation
} from './demo.js';
import { createRehearsals, restoreStep, maintenanceStep, restoreSource, restoreTarget, recoveryPoints } from './rehearsal.js';
import { createConnected } from './connected.js';

const storeKey = 'opsdeck.workspace.v1';
const samplePreview = location.pathname === '/demo';
if (samplePreview) document.title = 'OpsDeck · Sample preview';
const nav = [
  ['overview', 'Overview', 'grid'], ['infrastructure', 'Infrastructure', 'server'],
  ['databases', 'Databases', 'database'], ['deployments', 'Deployments', 'rocket'],
  ['storage', 'Storage', 'storage'], ['monitoring', 'Monitoring', 'pulse'],
  ['alerts', 'Alerts', 'bell'], ['operations', 'Operations', 'list'],
  ['audit', 'Audit log', 'shield'], ['settings', 'Settings', 'gear']
];
const resourceRoutes = {
  infrastructure: ['compute', 'Infrastructure', 'EC2 instances and DigitalOcean Droplets'],
  databases: ['database', 'Databases', 'PostgreSQL and MongoDB connections'],
  deployments: ['app', 'Deployments', 'Applications, releases, and deployment activity'],
  storage: ['storage', 'Storage', 'Block volumes, snapshots, and object storage']
};
const typeRoutes = { compute: 'infrastructure', database: 'databases', app: 'deployments', storage: 'storage' };
const themes = ['dark', 'light', 'system'];
const environmentNames = { all: 'All environments', production: 'Production', staging: 'Staging', development: 'Development' };
const widgetNames = { health: 'Service health', operations: 'Recent operations', inventory: 'Resource inventory' };
const $ = selector => document.querySelector(selector);
const cleanState = () => ({ ...structuredClone(initial), favorites: [], audit: [], rehearsals: createRehearsals() });
const session = { selectedSource: new Map(), editors: new Map(), operationsFilter: 'all', provider: 'all', connections: Object.create(null), rehearsalActor: 'operator' };
let state = loadState();
let activeTimer;
let lastDialogOpener;
const connectedMode = createConnected({
  escape, action, pill, panelHeading, table: connectedTable, openDialog, render,
  closeDialog: () => { if ($('#dialog').open) $('#dialog').close(); },
  active: () => route().page === 'connected'
});

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey));
    return saved ? { ...cleanState(), ...saved } : cleanState();
  } catch {
    return cleanState();
  }
}
function persist() {
  try { localStorage.setItem(storeKey, JSON.stringify(state)); } catch { /* Storage can be disabled by the browser. */ }
}
function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, mark => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[mark]));
}
function route() {
  const [page, id] = location.hash.replace(/^#\//, '').split('/');
  return { page: (!samplePreview && page === 'connected') || nav.some(item => item[0] === page) ? page : 'overview', id };
}
function href(page, id) { return '#/' + page + (id ? '/' + encodeURIComponent(id) : ''); }
function go(page, id) { location.hash = href(page, id); }
function action(name, label, glyph, options = {}) {
  const { style = '', value = '', disabled = false, title = label } = options;
  return '<button type="button" class="btn ' + style + '" data-action="' + name + '" data-value="' + escape(value) +
    '" title="' + escape(title) + '" ' + (disabled ? 'disabled' : '') + '>' + (glyph ? icon(glyph, 16) : '') +
    (label ? '<span>' + escape(label) + '</span>' : '') + '</button>';
}
function glyphButton(name, title, glyph) {
  return '<button type="button" class="icon-btn" data-action="' + name + '" aria-label="' + escape(title) +
    '" title="' + escape(title) + '">' + icon(glyph) + '</button>';
}
function link(page, label, id, glyph) {
  return '<a class="text-link" href="' + href(page, id) + '">' + escape(label) + (glyph ? icon(glyph, 14) : '') + '</a>';
}
function tone(status) {
  if (['Critical', 'Open', 'Demo offline', 'Failed', 'Access failed'].includes(status)) return 'red';
  if (['Warning', 'Awaiting approval', 'Acknowledged', 'Unknown', 'Partial'].includes(status)) return 'amber';
  if (['Healthy', 'Succeeded', 'Running', 'Attached', 'Demo connected', 'Resolved', 'Connected'].includes(status)) return 'green';
  if (status === 'Queued') return 'violet';
  return 'neutral';
}
function pill(status) {
  return '<span class="pill ' + tone(status) + '"><i></i>' + escape(status) + '</span>';
}
function envName(env) { return environmentNames[env] || env; }
function envTag(env) { return '<span class="env ' + escape(env) + '">' + escape(envName(env)) + '</span>'; }
function org() {
  return '<div class="brand"><span class="mark">' + icon('layers', 24) + '</span><div><strong>OpsDeck</strong><small>OPERATIONS CONSOLE</small></div></div>';
}
function select(id, label, options, selected) {
  return '<label class="select">' + (id === 'env-select' ? icon('layers', 16) : '') +
    '<select id="' + id + '" aria-label="' + escape(label) + '">' +
    options.map(([value, text]) => '<option value="' + escape(value) + '"' + (selected === value ? ' selected' : '') +
      '>' + escape(text) + '</option>').join('') + '</select>' + icon('chevron', 15) + '</label>';
}
function workspaceSwitch(live) {
  if (samplePreview) return '<a class="btn" href="/">Open live workspace</a>';
  return '<div class="mode-switch" aria-label="Workspace mode">' +
    [['overview','Demo',!live], ['connected','Connected',live]].map(([path, label, selected]) =>
      '<a class="' + (selected ? 'active' : '') + '" href="' + href(path) + '"' +
      (selected ? ' aria-current="true"' : '') + '>' + label + '</a>').join('') + '</div>';
}
function chrome(page) {
  const live = page === 'connected';
  const alerts = scoped(state.incidents, state.environment).filter(item => item.status === 'Open').length;
  const menu = (from, to) => nav.slice(from, to).map(([slug, label, glyph]) =>
    '<a class="nav-link ' + (page === slug ? 'selected' : '') + '" href="' + href(slug) + '"' +
    (page === slug ? ' aria-current="page"' : '') + '>' + icon(glyph, 18) + '<span>' + label + '</span>' +
    (slug === 'alerts' && alerts ? '<b class="nav-count">' + alerts + '</b>' : '') + '</a>').join('');
  $('#sidebar').innerHTML = '<a class="brand-link" href="' + href('overview') + '">' + org() + '</a>' +
    '<div class="workspace"><span class="work-icon">' + (live ? 'C' : 'D') +
    '</span><div><strong>DevOps Workspace</strong><small>' + (live ? 'Connected workspace' : samplePreview ? 'Sample preview' : 'Demo workspace') + '</small></div></div>' +
    (live ? '<div class="nav-group"><div class="nav-label">WORKSPACE</div><a class="nav-link selected" aria-current="page" href="' +
      href('connected') + '">' + icon('cloud', 18) + '<span>Cloud inventory</span></a></div>' :
    '<div class="nav-group"><div class="nav-label">WORKSPACE</div>' + menu(0, 6) + '</div>' +
    '<div class="nav-group"><div class="nav-label">MANAGEMENT</div>' + menu(6, 10) + '</div>') +
    '<div class="sidebar-footer"><span class="demo-dot"></span>' + (live ? 'Connected mode' : 'Demo mode') +
    '<span class="sidebar-version">v0.3</span></div>';
  const breadcrumb = live ? 'Cloud inventory' : nav.find(item => item[0] === page)?.[1] || 'Overview';
  $('#top').innerHTML = '<div class="topbar"><div class="crumb"><span>Workspace</span>' + icon('right', 14) +
    '<strong>' + breadcrumb + '</strong></div><a class="mobile-brand" href="' + href('overview') + '">' + org() + '</a>' +
    '<div class="toolbar">' + workspaceSwitch(live) + (live ? '' : '<button class="search-btn" data-action="search" aria-label="Search resources and pages">' +
    icon('search', 17) + '<span>Search anything...</span><kbd>Ctrl K</kbd></button>' +
    select('env-select', 'Environment', Object.entries(environmentNames), state.environment) +
    '<a class="icon-btn top-alert" href="' + href('alerts') + '" aria-label="Alerts">' + icon('bell') +
    (alerts ? '<i></i>' : '') + '</a><a class="avatar" href="' + href('settings') + '" aria-label="Workspace settings">OP</a>') + '</div></div>' +
    (samplePreview ? '<div class="offline-banner">Sample data · Preview only</div>' : '') +
    (navigator.onLine ? '' : '<div class="offline-banner">You’re offline. Operational changes are paused.</div>');
  $('#mobile-nav').hidden = live;
  $('#mobile-nav').innerHTML = live ? '' : [
    ['overview', 'Home', 'home'], ['infrastructure', 'Resources', 'server'], ['alerts', 'Alerts', 'bell'],
    ['operations', 'Operations', 'list'], ['settings', 'Settings', 'gear']
  ].map(([slug, label, glyph]) => {
    const current = page === slug || (slug === 'infrastructure' && Object.hasOwn(resourceRoutes, page));
    return '<a href="' + href(slug) + '" class="' + (current ? 'active' : '') + '"' + (current ? ' aria-current="page"' : '') +
      '>' + icon(glyph, 19) + '<span>' + label + '</span></a>';
  }).join('');
}
function title(name, description, buttons = '', kicker = '') {
  return '<div class="page-head"><div>' + (kicker ? '<p class="kicker">' + kicker + '</p>' : '') +
    '<h1>' + escape(name) + '</h1><p>' + escape(description) + '</p></div>' +
    (buttons ? '<div class="head-actions">' + buttons + '</div>' : '') + '</div>';
}
function panelHeading(name, subtitle, extra = '') {
  return '<div class="panel-head"><div><h2>' + escape(name) + '</h2>' +
    (subtitle ? '<p>' + escape(subtitle) + '</p>' : '') + '</div>' + extra + '</div>';
}
function empty(message) { return '<div class="empty">' + icon('filter', 21) + '<p>' + escape(message) + '</p></div>'; }
function listResources(type) { return scoped(state.resources, state.environment).filter(item => !type || item.type === type); }
function listOps() { return scoped(state.operations, state.environment); }
function svgChart(range) {
  const points = {
    '6h': [[88,91,87,93,95,96,93,96,95,98,97,98,97,96,98,99,99,98,99],[57,64,60,67,71,67,65,70,74,75,72,74,79,76,82,78,81,83,85]],
    '24h': [[75,78,76,83,80,86,81,87,84,92,91,87,93,90,96,95,93,97,98],[49,53,50,56,59,55,62,60,64,61,69,72,70,74,69,76,78,75,82]],
    '7d': [[70,73,82,79,87,86,80,95,94,86,91,96,88,97,94,95,96,91,98],[44,51,49,56,63,61,69,67,63,71,74,70,78,73,77,79,77,83,81]]
  };
  const marks = {
    '6h': ['04:00','05:00','06:00','07:00','08:00','09:00','10:00'],
    '24h': ['00:00','04:00','08:00','12:00','16:00','20:00','24:00'],
    '7d': ['Wed','Thu','Fri','Sat','Sun','Mon','Tue']
  };
  const series = points[range] || points['24h'];
  const seriesPath = numbers => numbers.map((value, index) => {
    const x = 48 + index * (664 / (numbers.length - 1));
    return (index === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + (192 - value * 1.68).toFixed(1);
  }).join(' ');
  const topPath = seriesPath(series[0]);
  const bottomPath = seriesPath(series[1]);
  return '<svg class="health-chart" role="img" aria-label="Demo health index trends for AWS and DigitalOcean over ' + escape(range) +
    '" viewBox="0 0 730 224"><defs><linearGradient id="violet-area" x2="0" y2="1"><stop stop-color="#a385ff" stop-opacity=".24"/><stop offset="1" stop-color="#a385ff" stop-opacity="0"/></linearGradient>' +
    '<linearGradient id="green-area" x2="0" y2="1"><stop stop-color="#39d9ad" stop-opacity=".15"/><stop offset="1" stop-color="#39d9ad" stop-opacity="0"/></linearGradient></defs>' +
    [100,75,50,25,0].map(value => {
      const y = 192 - value * 1.68;
      return '<line x1="48" x2="712" y1="' + y + '" y2="' + y + '"/><text x="2" y="' + (y + 5) + '">' + value + '</text>';
    }).join('') +
    '<path d="' + topPath + 'L712 192H48Z" fill="url(#violet-area)"/><path d="' + bottomPath + 'L712 192H48Z" fill="url(#green-area)"/>' +
    '<path class="plot violet-line" d="' + topPath + '"/><path class="plot green-line" d="' + bottomPath + '"/>' +
    (marks[range] || marks['24h']).map((mark, index) => '<text text-anchor="' + (index === 0 ? 'start' : index === 6 ? 'end' : 'middle') +
      '" x="' + (48 + index * 664 / 6) + '" y="217">' + mark + '</text>').join('') + '</svg>';
}
function healthPanel() {
  const chart = state.environment === 'all';
  return '<section class="panel health-panel">' +
    panelHeading('Service health', 'Health index across monitored services', select('range-select', 'Health time range',
      [['6h','Last 6 hours'],['24h','Last 24 hours'],['7d','Last 7 days']], state.range)) +
    (chart ? '<div class="chart-legend"><span><i></i>AWS</span><span><i></i>DigitalOcean</span></div>' +
      '<div class="chart-wrap">' + svgChart(state.range) + '</div>' : empty('The demo health series is available in All environments.')) + '</section>';
}
function incidentsPanel() {
  const items = scoped(state.incidents, state.environment).filter(item => item.status !== 'Resolved');
  return '<section class="panel incidents-panel">' + panelHeading('Active alerts', items.length + ' require attention', link('alerts', 'View all', '', 'right')) +
    (items.length ? '<div class="incident-list">' + items.slice(0, 3).map(item =>
      '<a class="incident-row" href="' + href('alerts', item.id) + '"><span class="incident-symbol ' + tone(item.severity) + '">' +
      icon('warn', 18) + '</span><div><strong>' + escape(item.name) + '</strong><small>' + escape(item.target) +
      ' <span>·</span> ' + escape(item.time) + '</small></div>' + pill(item.severity) + '</a>').join('') + '</div>' :
      empty('No active alerts for this environment.')) + '</section>';
}
function metricTile(name, value, hint, glyph, accent, page) {
  return '<a class="panel metric-card" href="' + href(page) + '"><div class="metric-top"><span>' + name +
    '</span><span class="tile-icon ' + accent + '">' + icon(glyph, 17) + '</span></div><strong>' + value +
    '</strong><div class="metric-hint">' + hint + '</div></a>';
}
function operationsTable(items) {
  if (!items.length) return empty('No operations match the current filters.');
  return '<div class="table-scroll"><table class="data"><thead><tr><th scope="col">Operation</th><th scope="col">Environment</th>' +
    '<th scope="col">Status</th><th scope="col">Time</th></tr></thead><tbody>' +
    items.map(item => '<tr><td><a class="table-lead" href="' + href('operations', item.id) + '">' +
      '<span class="op-icon">' + icon(item.icon, 16) + '</span><div><strong>' + escape(item.title) + '</strong><small>' +
      escape(item.id) + ' · ' + escape(item.actor) + '</small></div></a></td><td>' + envTag(item.env) +
      '</td><td>' + pill(item.state) + '</td><td class="nowrap">' + escape(item.time) + '</td></tr>').join('') +
    '</tbody></table></div>';
}
function resourcePanel() {
  const items = listResources();
  return '<section class="panel">' + panelHeading('Resource inventory', 'Discovered resources by provider', link('infrastructure', 'Browse', '', 'right')) +
    '<div class="provider-list">' + [['AWS', 'aws', 'ap-south-1'], ['DigitalOcean', 'do', 'BLR1 · SGP1']].map(([name, kind, region]) =>
      '<a href="' + href('infrastructure') + '" class="provider-row" data-provider-link="' + name + '"><span class="provider-logo ' + kind +
      '">' + (kind === 'aws' ? 'aws' : 'D') + '</span><div><strong>' + name + '</strong><small>' + region + '</small></div><b>' +
      items.filter(item => item.provider === name).length + '</b><span class="provider-arrow">' + icon('right', 15) + '</span></a>').join('') +
    '</div></section>';
}
function dashboard() {
  const compute = listResources('compute');
  const databases = listResources('database');
  const ops = listOps();
  const pending = scoped(state.incidents, state.environment).filter(item => item.status !== 'Resolved');
  const critical = pending.filter(item => item.severity === 'Critical').length;
  const metrics = [
    metricTile('Compute instances', compute.length, '<i class="mini-dot green"></i>' + compute.filter(item => item.state === 'Running').length +
      ' running', 'server', 'purple', 'infrastructure'),
    metricTile('Databases', databases.length, '<i class="mini-dot green"></i>' + databases.filter(item => item.state === 'Healthy').length +
      ' healthy', 'database', 'teal', 'databases'),
    metricTile('App deployments', ops.filter(item => item.icon === 'rocket').length, 'Release operations in scope', 'rocket', 'blue', 'deployments'),
    metricTile('Active alerts', pending.length, '<i class="mini-dot ' + (critical ? 'red' : 'green') + '"></i>' + critical +
      ' critical', 'bell', 'orange', 'alerts')
  ].join('');
  const widgets = {
    health: healthPanel(),
    operations: '<section class="panel">' + panelHeading('Recent operations', 'Latest changes across your workspace',
      link('operations', 'View operations', '', 'right')) + operationsTable(ops.slice(0, 4)) + '</section>',
    inventory: resourcePanel()
  };
  const widgetOrder = state.widgets.filter(widget => Object.hasOwn(widgets, widget));
  const [first, ...rest] = widgetOrder;
  const mainWidgets = first ? '<div class="overview-grid">' + widgets[first] + incidentsPanel() + '</div>' : incidentsPanel();
  return title('Workspace overview', 'Monitor infrastructure, deployments, and database health in one place.',
    action('customize', 'Customize', 'sliders') + action('connect', 'Connect resource', 'plus', {style:'primary'}),
    '<span class="mini-dot green"></span> WORKSPACE STATUS') +
    '<div class="metrics">' + metrics + '</div>' + mainWidgets +
    (rest.length ? '<div class="overview-grid lower">' + rest.map(widget => widgets[widget]).join('') + '</div>' : '') +
    '<footer class="demo-footer"><span>OpsDeck · Demo data</span><span>All times in UTC</span></footer>';
}
function resourceTabs(page) {
  return '<div class="resource-tabs" aria-label="Resource categories">' + Object.keys(resourceRoutes).map(slug =>
    '<a class="' + (slug === page ? 'selected' : '') + '" href="' + href(slug) + '">' + resourceRoutes[slug][1] + '</a>').join('') + '</div>';
}
function resourceList(page) {
  const [kind, name, description] = resourceRoutes[page];
  const resources = listResources(kind).filter(item => session.provider === 'all' || item.provider === session.provider);
  const panels = isLoopback() ? (
    page === 'infrastructure' ? ['digitalocean','aws'] : page === 'deployments' ? ['github'] : []
  ) : [];
  return title(name, description, action('connect', 'Connect resource', 'plus', {style:'primary'})) + resourceTabs(page) +
    (panels.length ? '<div class="connected-grid">' + panels.map(connectionPanel).join('') + '</div>' : '') +
    '<section class="panel">' + panelHeading(name + ' inventory', resources.length + ' demo resources in the current scope',
      select('provider-select','Provider',[['all','All providers'],['AWS','AWS'],['DigitalOcean','DigitalOcean']],session.provider)) +
    (resources.length ? '<div class="table-scroll"><table class="data"><thead><tr><th scope="col">Resource</th><th scope="col">Provider</th>' +
      '<th scope="col">Environment</th><th scope="col">Status</th><th scope="col">Region</th></tr></thead><tbody>' +
      resources.map(item => '<tr><td><a class="table-lead" href="' + href(page, item.id) + '"><span class="op-icon">' +
      icon(nav.find(entry => entry[0] === page)[2], 16) + '</span><div><strong>' + escape(item.id) + '</strong><small>' +
      escape(item.service) + '</small></div></a></td><td>' + escape(item.provider) + '</td><td>' + envTag(item.env) +
      '</td><td>' + pill(item.state) + '</td><td class="mono nowrap">' + escape(item.region) + '</td></tr>').join('') +
      '</tbody></table></div>' : empty('No resources match the current filters.')) + '</section>';
}
const connectors = {
  digitalocean: { label: 'DigitalOcean Droplets', button: 'Load Droplets', path: './api/digitalocean/droplets',
    setup: 'Configure DIGITALOCEAN_TOKEN with Droplet read access.' },
  aws: { label: 'AWS EC2 instances', button: 'Load EC2 instances', path: './api/aws/instances',
    setup: 'Sign in with AWS CLI v2 using a role with ec2:DescribeInstances. Set OPSDECK_AWS_REGIONS to the intended regions.' },
  github: { label: 'GitHub Actions runs', button: 'Load workflow runs', path: './api/github/workflows',
    setup: 'Set OPSDECK_GITHUB_REPOSITORY to owner/repo and OPSDECK_GITHUB_TOKEN with Actions read access to that repository.' }
};

function isLoopback() { return !samplePreview && ['localhost','127.0.0.1'].includes(location.hostname); }
function connectionPanel(key) {
  const config = connectors[key];
  return '<section class="panel detail-panel">' + panelHeading(config.label, 'Local read-only connection',
    action('live-inventory', config.button, 'refresh', { value:key, disabled:!navigator.onLine })) +
    '<div id="connected-' + key + '" aria-live="polite">' + connectionDetails(key) + '</div></section>';
}
function connectedTable(columns, rows) {
  return '<div class="table-scroll"><table class="data"><thead><tr>' + columns
    .map(label => '<th scope="col">' + label + '</th>').join('') + '</tr></thead><tbody>' +
    rows.map(row => '<tr>' + row.map(cell => '<td>' + cell + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>';
}
function instanceTable(label, items) {
  if (!items.length) return empty('No instances were returned.');
  return connectedTable([label,'Provider ID','Region','Status','Plan'],items.map(item => {
    const phase = String(item.state ?? 'unknown');
    const status = phase.charAt(0).toUpperCase() + phase.slice(1);
    return [escape(item.name),escape(item.id),escape(item.region),pill(status),escape(item.size)];
  }));
}
function connectionDetails(key) {
  const view = session.connections[key];
  const meta = text => '<div class="inline-links">' + escape(text) + '</div>';
  if (!view) return meta(connectors[key].setup);
  const { pending, error, result } = view;
  let output = pending ? meta('Refreshing…') : '';
  if (error) output += meta(error + (result ? ' Showing the last successful response.' : ''));
  if (!result) return output;
  output += meta('Checked at ' + result.checkedAt + ' · Account scope');
  if (key === 'digitalocean') return output + instanceTable('Droplet', result.droplets);
  if (key === 'aws') return output + result.regions.map(region =>
    '<div class="connected-region">' + meta(region.region + (region.limited ? ' · Result capped' : '')) +
    (region.error ? meta(region.error) : instanceTable('Instance',region.instances)) + '</div>').join('');
  if (!result.runs.length) return output + empty('No workflow runs were returned.');
  return output + meta(result.repository + ' · Latest 25 runs') +
    connectedTable(['Workflow','Branch / commit','Outcome','Started'], result.runs.map(item => [
      '<a class="text-link" href="' + escape(item.url) + '" rel="noopener noreferrer" target="_blank">' + escape(item.name) + '</a>',
      escape(item.branch) + ' · <span class="mono">' + escape(item.commit.slice(0,8)) + '</span>',
      escape(item.state.replaceAll('_',' ')),escape(item.startedAt)
    ]));
}
async function loadLiveInventory(key) {
  if (!Object.hasOwn(connectors,key) || session.connections[key]?.pending || !navigator.onLine || !isLoopback()) return;
  const update = () => {
    const panel = document.getElementById('connected-' + key);
    if (panel) panel.innerHTML = connectionDetails(key);
  };
  const view = session.connections[key] ??= {};
  Object.assign(view,{ pending:true, error:'' });
  update();
  try {
    const res = await fetch(connectors[key].path,{ cache:'no-store',signal:AbortSignal.timeout(105_000) });
    if (!res.headers.get('content-type')?.includes('application/json')) {
      throw new Error('Start the OpsDeck local server to use connected data.');
    }
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'The connection check failed.');
    view.result = result;
  } catch (error) {
    view.error = error.name === 'TimeoutError' ? 'Connection check timed out. Try again.' : error.message;
  } finally {
    view.pending = false;
    update();
  }
}
function connectionSetup() {
  return '<details class="connection-setup"><summary>Read-only connections for local pilots</summary>' +
    '<p>Run <code>node server/local.mjs</code> in the OpsDeck source checkout. Configure credentials on that local server.</p>' +
    '<ul>' + Object.values(connectors).map(config => '<li><strong>' + config.label + '.</strong> ' + config.setup + '</li>').join('') + '</ul></details>';
}
function detailPairs(values) {
  return '<dl class="details">' + values.map(([label, value]) => '<div><dt>' + escape(label) + '</dt><dd>' + value + '</dd></div>').join('') + '</dl>';
}
function resourceDetail(page, item) {
  if (page === 'databases') return database(item);
  const current = quickAction(item);
  const favorite = state.favorites.includes(item.id);
  const btns = action('favorite', favorite ? 'Remove favorite' : 'Favorite', 'plus', {value:item.id}) +
    (current ? action('confirm-op', item.env === 'production' ? 'Request ' + current.toLowerCase() : current, 'play',
      {value:item.id, style:'primary', disabled:!navigator.onLine}) : '');
  const operations = listOps().filter(operation => operation.target === item.id);
  const alerts = state.incidents.filter(incident => incident.target === item.id && incident.env === item.env);
  return '<div class="back">' + link(page, resourceRoutes[page][1]) + '</div>' +
    title(item.id, item.service + ' · ' + item.provider + ' · ' + item.region, btns) +
    '<section class="panel detail-panel">' + panelHeading('Overview', 'Demo resource', pill(item.state)) +
    detailPairs([['Environment', envTag(item.env)],['Provider', escape(item.provider)],['Configuration', escape(item.size)],
      [item.metric, escape(item.value)]]) + '</section>' +
    (alerts.length ? '<section class="panel detail-panel">' + panelHeading('Linked alerts', '') + '<div class="inline-links">' +
      alerts.map(incident => link('alerts', incident.name, incident.id, 'right')).join('') + '</div></section>' : '') +
    (item.service === 'S3' ? '<section class="panel detail-panel">' + panelHeading('Objects', 'Demo artifact inventory') +
      '<div class="inline-links"><span>releases/97b3c1a.tar.gz</span><span>releases/4ad9e7b.tar.gz</span><span>manifests/current.json</span></div></section>' : '') +
    '<section class="panel">' + panelHeading('Operation history','',link('operations','Operation Center','','right')) + operationsTable(operations) + '</section>';
}
function dbEditor(item, src) {
  const key = item.id + '/' + src;
  if (!session.editors.has(key)) {
    const input = defaultQuery(item.service, src);
    session.editors.set(key, { input, rows: readSample(item.service, src, input), message: '', error: false });
  }
  return session.editors.get(key);
}
function resultMarkup(editor) {
  const rows = editor.rows;
  return '<div class="result-bar"><strong>Results</strong><span>' +
    (editor.error ? 'Query rejected' : rows.length + (rows.length === 1 ? ' row' : ' rows')) + '</span></div>' +
    (editor.message ? '<p role="status" class="query-msg ' + (editor.error ? 'error' : '') + '">' + escape(editor.message) + '</p>' : '') +
    (rows.length ? '<div class="table-scroll"><table class="data results-table"><thead><tr>' +
      Object.keys(rows[0]).map(key => '<th scope="col">' + escape(key) + '</th>').join('') + '</tr></thead><tbody>' +
      rows.map(row => '<tr>' + Object.values(row).map(value => '<td>' + escape(value) + '</td>').join('') + '</tr>').join('') +
      '</tbody></table></div>' : empty(editor.error ? 'Run a supported read-only query to see results.' : 'No matching records.'));
}
function database(item) {
  const srcs = sources(item.service);
  const src = session.selectedSource.get(item.id) || srcs[0];
  const editor = dbEditor(item, src);
  return '<div class="back">' + link('databases', 'Databases') + '</div>' +
    title(item.id, item.service + ' · ' + item.provider + ' · ' + item.region, pill(item.state) + envTag(item.env)) +
    '<div class="query-layout"><section class="panel schema"><div class="panel-head"><div><h2>' +
    (item.service === 'MongoDB' ? 'Collections' : 'Tables') + '</h2><p>Sample dataset</p></div></div>' +
    srcs.map(source => '<button type="button" class="schema-item ' + (source === src ? 'selected' : '') +
      '" data-action="schema" data-value="' + source + '">' + icon('database', 15) + '<span>' + source + '</span></button>').join('') +
    '</section><section class="panel query-panel">' + panelHeading(item.service === 'MongoDB' ? 'Document query' : 'SQL editor',
      'Read-only sample data', action('run-query','Run query','play',{style:'primary', disabled:!navigator.onLine})) +
    '<label class="sr-only" for="query-input">Query</label><textarea id="query-input" spellcheck="false" rows="6">' +
    escape(editor.input) + '</textarea><div id="query-results">' + resultMarkup(editor) + '</div></section></div>';
}
function operationsPage(id) {
  if (id === 'rehearsals') return rehearsalPage();
  const operation = id && listOps().find(item => item.id === id);
  if (operation) return '<div class="back">' + link('operations','Operation Center') + '</div>' +
    title(operation.title, operation.id + ' · ' + operation.time, pill(operation.state)) +
    '<section class="panel detail-panel">' + panelHeading('Operation details','Demo operation') +
    detailPairs([['Target',escape(operation.target)],['Environment',envTag(operation.env)],['Requested by',escape(operation.actor)],
      ['Outcome',escape(operation.detail)]]) + (operation.state === 'Awaiting approval' ?
      '<div class="detail-actions">' + (operation.actor === 'You' ?
        '<p class="subtle">A separate operator must approve your production request.</p>' :
        action('decision','Reject','close',{value:'reject',disabled:!navigator.onLine}) +
        action('decision','Approve demo operation','check',{value:'approve',style:'primary',disabled:!navigator.onLine})) + '</div>' : '') + '</section>';
  const items = listOps().filter(item => session.operationsFilter === 'all' || item.state === session.operationsFilter);
  return title('Operation Center','Follow infrastructure changes, releases, and approvals.',
    link('operations','Recovery and maintenance drills','rehearsals')) +
    '<section class="panel">' + panelHeading('Operations',items.length + ' in the current scope',
      select('ops-select','Operation status',[['all','All statuses'],['Awaiting approval','Awaiting approval'],['Queued','Queued'],
        ['Succeeded','Succeeded'],['Canceled','Canceled']],session.operationsFilter)) + operationsTable(items) + '</section>';
}
function rehearsalPage() {
  const { restore, maintenance } = state.rehearsals;
  const restoreAction = {
    Ready: ['start','Restore to isolated target'],
    Restored: ['validate','Validate and check masking'],
    Validated: ['request','Request cutover'],
    'Awaiting approval': ['approve','Approve cutover'],
    Approved: ['cutover','Complete sample cutover']
  }[restore.stage];
  const actionButton = (name,label,value,style = '') =>
    action(name,label,'',{ value,style,disabled:!navigator.onLine });
  return '<div class="back">' + link('operations','Operation Center') + '</div>' +
    title('Recovery and maintenance drills','Rehearse production procedures using sample resources.') +
    '<section class="panel detail-panel">' + panelHeading('Database restore','Isolated recovery and separately approved cutover',pill(restore.stage)) +
    detailPairs([['Source',escape(restoreSource)],['Restore target',escape(restoreTarget)],
      ['Recovery point',restore.stage === 'Ready' ?
        select('restore-recovery','Recovery point',Object.entries(recoveryPoints),restore.recovery) :
        escape(recoveryPoints[restore.recovery])],
      ['Validation', ['Validated','Awaiting approval','Approved','Succeeded'].includes(restore.stage) ?
        'Integrity, application checks and masking passed' : 'Pending']]) +
    '<div class="detail-actions">' + (restore.stage === 'Awaiting approval' ?
      select('rehearsal-actor','Demo identity',[['operator','Requesting operator'],['reviewer','Independent reviewer']],session.rehearsalActor) : '') +
    (restoreAction ? actionButton('restore-step',restoreAction[1],restoreAction[0],'primary') : '') +
    (restore.stage === 'Succeeded' ? actionButton('reset-drill','Reset restore drill','restore') : '') + '</div></section>' +
    '<section class="panel detail-panel">' + panelHeading('Rolling maintenance','Restart three enrolled sandbox hosts and verify each outcome',
      maintenance.started ? actionButton('reset-drill','Reset maintenance drill','maintenance') :
        actionButton('maintenance-step','Run restart rehearsal','run','primary')) +
    '<div class="signal-list">' + maintenance.hosts.map(host =>
      '<div class="signal-row"><div><strong>' + escape(host.id) + '</strong><small>' + escape(host.detail) +
      ' · ' + host.attempts + (host.attempts === 1 ? ' attempt' : ' attempts') + '</small></div><div class="inline-actions">' +
      pill(host.status) + (host.status === 'Failed' ? actionButton('maintenance-step','Retry failure','retry:' + host.id) : '') +
      (host.status === 'Unknown' ? actionButton('maintenance-step','Reconcile status','reconcile:' + host.id) : '') + '</div></div>').join('') +
    '</div></section>';
}
function runRehearsal(key,value) {
  if (!navigator.onLine) return;
  const { restore, maintenance } = state.rehearsals;
  try {
    if (key === 'reset-drill') {
      if (!['restore','maintenance'].includes(value)) return;
      state.rehearsals[value] = createRehearsals()[value];
      persist();
      render();
      notify('Rehearsal reset.');
      return;
    }
    let summary;
    let target;
    if (key === 'restore-step') {
      summary = restoreStep(restore,value,value === 'start' ? restore.recovery : session.rehearsalActor);
      target = restoreTarget;
    } else {
      const [step,id] = value.split(':');
      summary = maintenanceStep(maintenance,step,id);
      target = id || 'sandbox host group';
    }
    auditEvent('Demo drill: ' + summary,target,'development');
    persist();
    render();
    $('#content').focus({ preventScroll:true });
    notify(summary);
  } catch (error) { notify(error.message); }
}
function alertPage(id) {
  const items = scoped(state.incidents, state.environment);
  const incident = id && items.find(item => item.id === id);
  if (!incident) return title('Alerts','Review incident signals and acknowledge issues in the current environment.') +
    '<section class="panel">' + panelHeading('Incident inbox',items.length + ' incidents') +
    (items.length ? '<div class="alert-page-list">' + items.map(item => '<a href="' + href('alerts', item.id) + '" class="incident-row">' +
      '<span class="incident-symbol ' + tone(item.severity) + '">' + icon('warn',18) + '</span><div><strong>' + escape(item.name) +
      '</strong><small>' + escape(item.id) + ' · ' + escape(envName(item.env)) + ' · ' + escape(item.time) +
      '</small></div>' + pill(item.status) + '</a>').join('') + '</div>' : empty('No alerts in this environment.')) + '</section>';
  const linkedResource = state.resources.find(item => item.id === incident.target);
  const btn = incident.status === 'Open' ? action('incident-action','Acknowledge','check',{value:'Acknowledged',style:'primary',disabled:!navigator.onLine}) :
    incident.status === 'Acknowledged' ? action('incident-action','Resolve','check',{value:'Resolved',style:'primary',disabled:!navigator.onLine}) : '';
  return '<div class="back">' + link('alerts','Alerts') + '</div>' +
    title(incident.name,incident.id + ' · ' + envName(incident.env) + ' · ' + incident.time,pill(incident.status) + btn) +
    '<div class="incident-summary">' + pill(incident.severity) + '<p>' + escape(incident.description) + '</p></div>' +
    '<section class="panel detail-panel">' + panelHeading('Diagnostic signals','Recorded demo checks',
      linkedResource ? link(typeRoutes[linkedResource.type],'Open resource',linkedResource.id,'right') : '') +
    '<div class="signal-list">' + incident.signals.map(([name,status,description]) =>
      '<div class="signal-row"><div><strong>' + escape(name) + '</strong><small>' + escape(description) + '</small></div>' +
      pill(status) + '</div>').join('') + '</div></section>' +
    '<section class="panel detail-panel">' + panelHeading('Operator runbook','Suggested checks for this demo incident') +
    '<ol class="runbook">' + (incident.id === 'INC-1042' ? '<li>Compare host and HTTPS endpoint health.</li><li>Review the latest proxy and application logs.</li>' +
      '<li>Compare when the failure began with the most recent deployment.</li><li>Follow the review process before restarting or rolling back a production service.</li>' :
      '<li>Confirm the metric source and when the alert began.</li><li>Check the linked database and recent operation history.</li>') + '</ol></section>';
}
function monitoring() {
  return title('Monitoring','Review service health and open diagnostic signals.') +
    '<div class="overview-grid">' + healthPanel() + incidentsPanel() + '</div>';
}
function integrationRows() {
  return state.integrations.map(item =>
    '<div class="signal-row"><div><strong>' + escape(item.name) + '</strong><small>' + escape(item.desc) +
      '</small></div><div class="inline-actions">' + pill(item.state) + action('test-connection','Check','refresh',{value:item.id}) + '</div></div>').join('');
}
function settings() {
  const favorites = state.favorites.map(id => state.resources.find(item => item.id === id)).filter(Boolean);
  return title('Settings','Manage demo workspace preferences and view integration readiness.') +
    '<section class="panel detail-panel">' + panelHeading('Appearance','Preferences are stored in this browser.',
      select('theme-select','Color theme',themes.map(name => [name,name.charAt(0).toUpperCase() + name.slice(1)]),state.theme)) + '</section>' +
    '<section class="panel detail-panel">' + panelHeading('Integrations','These connections use sample data.') +
    '<div class="signal-list">' + integrationRows() + '</div></section>' +
    '<section class="panel detail-panel">' + panelHeading('Favorites','Resources bookmarked in this browser') +
    (favorites.length ? '<div class="inline-links">' + favorites.map(item => link(typeRoutes[item.type],item.id,item.id,'right')).join('') +
      '</div>' : empty('Favorite a resource to see it here.')) + '</section>';
}
function audit() {
  const entries = scoped(state.audit,state.environment);
  return title('Audit log','Review actions taken in this demo workspace.') +
    '<section class="panel">' + panelHeading('Recorded activity',entries.length + ' events in the current scope') +
    (entries.length ? '<div class="signal-list">' + entries.map(item => '<div class="signal-row"><div><strong>' +
      escape(item.action) + '</strong><small>' + escape(item.target) + ' · ' + escape(envName(item.env)) +
      '</small></div><time>' + escape(item.time) + '</time></div>').join('') + '</div>' :
      empty('Activity appears here after you submit a demo operation or update an alert.')) + '</section>';
}
function render() {
  const current = route();
  chrome(current.page);
  document.documentElement.dataset.theme = state.theme;
  if (current.page === 'connected') {
    $('#content').innerHTML = title('Cloud inventory', 'Connect a sandbox account to view real instances and connection health.') +
      connectedMode.panels();
    return;
  }
  const views = { overview: dashboard, monitoring, settings, audit };
  if (Object.hasOwn(resourceRoutes, current.page)) {
    const item = listResources(resourceRoutes[current.page][0]).find(entry => entry.id === current.id);
    $('#content').innerHTML = item ? resourceDetail(current.page,item) : resourceList(current.page);
  } else {
    $('#content').innerHTML = current.page === 'operations' ? operationsPage(current.id) :
      current.page === 'alerts' ? alertPage(current.id) : views[current.page]();
  }
}
function notify(message) {
  const element = $('#toast');
  element.textContent = message;
  element.hidden = false;
  clearTimeout(activeTimer);
  activeTimer = setTimeout(() => { element.hidden = true; }, 4400);
}
function openDialog(name, body, opener) {
  const dialog = $('#dialog');
  lastDialogOpener = opener;
  dialog.innerHTML = '<header class="dialog-head"><h2 id="dialog-title">' + escape(name) + '</h2>' +
    glyphButton('close-dialog','Close','close') + '</header>' + body;
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('input')?.focus();
}
function auditEvent(actionName, target, env) {
  state.audit.unshift({ action:actionName, target, env, time:new Date().toISOString().slice(11,16) + ' UTC' });
}
function searchResults(terms) {
  const query = terms.trim().toLowerCase();
  const pages = nav.filter(entry => !query || entry[1].toLowerCase().includes(query)).slice(0,5)
    .map(([path,name,glyph]) => ({href:href(path),name,description:'Page',glyph}));
  const resources = listResources().filter(item =>
    !query || [item.id,item.provider,item.service,item.region].some(field => field.toLowerCase().includes(query))).slice(0,6)
    .map(item => ({href:href(typeRoutes[item.type],item.id),name:item.id,description:item.service,glyph:'server'}));
  const found = query ? [...resources, ...pages] : [...pages, ...resources];
  return found.length ? found.map(item => '<a href="' + item.href + '" class="search-result">' + icon(item.glyph,17) +
    '<strong>' + escape(item.name) + '</strong><small>' + escape(item.description) + '</small></a>').join('') :
    empty('No matching resources or pages.');
}
function showCustomize(opener) {
  const order = [...state.widgets, ...Object.keys(widgetNames).filter(key => !state.widgets.includes(key))];
  openDialog('Customize dashboard','<p class="dialog-copy">Choose the widgets and their display order.</p><div class="widget-list">' +
    order.map((key,index) => '<div class="widget-row"><label><input type="checkbox" name="widget" value="' + key +
      '"' + (state.widgets.includes(key) ? ' checked' : '') + '> ' + widgetNames[key] + '</label><div class="inline-actions">' +
      action('move-widget','Up','',{value:key + ':-1',disabled:index === 0}) +
      action('move-widget','Down','',{value:key + ':1',disabled:index === order.length - 1}) + '</div></div>').join('') +
    '</div><div class="dialog-actions">' + action('reset-widgets','Reset defaults') +
    action('save-widgets','Save layout','check',{style:'primary'}) + '</div>',opener);
}
function finishLater(op) {
  setTimeout(() => {
    const current = state.operations.find(item => item.id === op.id);
    if (current !== op || current.state !== 'Queued') return;
    finishOperation(state,current);
    auditEvent('Demo operation completed',current.target,current.env);
    persist();
    if ($('#dialog').open) return;
    render();
    notify('Demo operation completed.');
  },900);
}
function globalClick(event) {
  const target = event.target.closest('[data-action], a');
  if (!target) return;
  if (target.matches('a')) {
    if (target.dataset.providerLink) {
      session.provider = target.dataset.providerLink;
      if (route().page === 'infrastructure') render();
    }
    if (target.closest('#dialog')) $('#dialog').close();
    return;
  }
  const key = target.dataset.action;
  const value = target.dataset.value;
  const {page,id} = route();
  if (key === 'search') {
    openDialog('Search workspace','<input class="search-input" id="search-input" type="search" placeholder="Search by name, provider, or service" aria-label="Search workspace"><div id="search-results">' +
      searchResults('') + '</div>',target);
  } else if (key === 'close-dialog') {
    $('#dialog').close();
  } else if (key === 'connect') {
    if (samplePreview) location.assign('/');
    else if (isLoopback()) {
      openDialog('Connect resource','<p class="dialog-copy">Configure local read-only access.</p><div class="signal-list">' +
        integrationRows() + '</div>' + connectionSetup(),target);
    } else go('connected');
  } else if (page === 'connected' && key.startsWith('provider-')) {
    connectedMode.click(key,value,target);
  } else if (key === 'live-inventory') {
    void loadLiveInventory(value);
  } else if (key === 'test-connection') {
    const integration = state.integrations.find(item => item.id === value);
    if (integration) notify(integration.name + (integration.state === 'Demo offline' ? ' · Offline in this demo.' : ' · Sample connection check passed.'));
  } else if (page === 'operations' && id === 'rehearsals' &&
      ['restore-step','maintenance-step','reset-drill'].includes(key)) {
    runRehearsal(key,value);
  } else if (key === 'customize') {
    showCustomize(target);
  } else if (key === 'reset-widgets' || key === 'save-widgets' || key === 'move-widget') {
    const displayed = Array.from($('#dialog').querySelectorAll('input[name=widget]'));
    if (key === 'reset-widgets' || key === 'save-widgets') {
      state.widgets = key === 'reset-widgets' ? [...initial.widgets] : displayed.filter(input => input.checked).map(input => input.value);
      persist();
      $('#dialog').close();
      render();
      notify('Dashboard layout saved.');
    } else {
      const [name, direction] = value.split(':');
      const row = displayed.find(input => input.value === name)?.closest('.widget-row');
      const adjacent = Number(direction) < 0 ? row?.previousElementSibling : row?.nextElementSibling;
      if (row && adjacent) {
        if (Number(direction) < 0) adjacent.before(row); else adjacent.after(row);
        const rows = [...$('#dialog').querySelectorAll('.widget-row')];
        rows.forEach((element,index) => {
          const [up,down] = element.querySelectorAll('button');
          up.disabled = index === 0;
          down.disabled = index === rows.length - 1;
        });
        (target.disabled ? row.querySelector('button:not(:disabled)') : target)?.focus();
      }
    }
  } else if (key === 'favorite') {
    state.favorites = state.favorites.includes(value) ? state.favorites.filter(id => id !== value) : [...state.favorites,value];
    persist();
    render();
    notify(state.favorites.includes(value) ? 'Resource added to favorites.' : 'Resource removed from favorites.');
  } else if (key === 'confirm-op') {
    const item = listResources().find(resource => resource.id === value);
    if (!item || !navigator.onLine) return;
    const operation = quickAction(item);
    openDialog(operation + ' ' + item.id, '<p class="dialog-copy">' + (item.env === 'production' ?
      'This production demo operation requires a separate approval.' : 'This operation changes the sample workspace only.') +
      '</p>' + detailPairs([['Target',escape(item.id)],['Environment',envTag(item.env)],['Provider',escape(item.provider)],
        ['Region',escape(item.region)]]) + '<div class="dialog-actions">' + action('close-dialog','Cancel') +
      action('submit-op',item.env === 'production' ? 'Request approval' : 'Submit demo operation','check',{value:item.id,style:'primary'}) + '</div>',target);
  } else if (key === 'submit-op') {
    const item = listResources().find(resource => resource.id === value);
    if (!item || !navigator.onLine) return;
    try {
      const operation = submitOperation(state,item,quickAction(item));
      auditEvent(operation.title,operation.target,operation.env);
      persist();
      $('#dialog').close();
      go('operations',operation.id);
      if (operation.state === 'Queued') finishLater(operation);
      notify(operation.state === 'Awaiting approval' ? 'Approval requested in the demo workspace.' : 'Demo operation queued.');
    } catch (error) { notify(error.message); }
  } else if (key === 'decision') {
    if (!navigator.onLine) return;
    const operation = listOps().find(entry => entry.id === id);
    try {
      decideOperation(operation,value);
      auditEvent('Demo approval decision: ' + value,operation.target,operation.env);
      persist();
      render();
      if (operation.state === 'Queued') finishLater(operation);
      notify(value === 'approve' ? 'Demo operation approved.' : 'Demo operation rejected.');
    } catch (error) { notify(error.message); }
  } else if (key === 'incident-action') {
    if (!navigator.onLine) return;
    const item = scoped(state.incidents,state.environment).find(incident => incident.id === id);
    const nextStatus = item?.status === 'Open' ? 'Acknowledged' : item?.status === 'Acknowledged' ? 'Resolved' : '';
    if (!nextStatus || nextStatus !== value) return;
    item.status = nextStatus;
    auditEvent(nextStatus + ' ' + item.id,item.target,item.env);
    persist();
    render();
    notify('Alert ' + nextStatus.toLowerCase() + '.');
  } else if (page === 'databases' && ['schema','run-query'].includes(key)) {
    const item = listResources('database').find(db => db.id === id);
    if (!item) return;
    if (key === 'schema' && sources(item.service).includes(value)) {
      session.selectedSource.set(item.id,value);
      render();
    } else if (key === 'run-query' && navigator.onLine) {
      const src = session.selectedSource.get(item.id) || sources(item.service)[0];
      const editor = dbEditor(item,src);
      editor.input = $('#query-input').value;
      try {
        editor.rows = readSample(item.service,src,editor.input);
        editor.error = false;
        editor.message = 'Query completed against sample data.';
      } catch (error) {
        editor.rows = [];
        editor.error = true;
        editor.message = error.message;
      }
      $('#query-results').innerHTML = resultMarkup(editor);
    }
  }
}

document.addEventListener('click',globalClick);
document.addEventListener('submit',event => { void connectedMode.submit(event); });
document.addEventListener('change',event => {
  const {id,value} = event.target;
  if (id === 'env-select') {
    const current = route();
    state.environment = value;
    if (current.id && value !== 'all') go(current.page);
  } else if (id === 'restore-recovery' && Object.hasOwn(recoveryPoints,value)) state.rehearsals.restore.recovery = value;
  else if (id === 'rehearsal-actor' && ['operator','reviewer'].includes(value)) session.rehearsalActor = value;
  else if (id === 'range-select') state.range = value;
  else if (id === 'provider-select') session.provider = value;
  else if (id === 'ops-select') session.operationsFilter = value;
  else if (id === 'theme-select') state.theme = value;
  else return;
  persist();
  render();
  document.getElementById(id)?.focus();
});
document.addEventListener('input',event => {
  if (event.target.id === 'search-input') $('#search-results').innerHTML = searchResults(event.target.value);
  if (event.target.id === 'query-input') {
    const item = listResources('database').find(db => db.id === route().id);
    if (item) dbEditor(item,session.selectedSource.get(item.id) || sources(item.service)[0]).input = event.target.value;
  }
});
document.addEventListener('keydown',event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (!$('#dialog').open) $('[data-action=search]')?.click();
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && event.target.id === 'query-input') {
    event.preventDefault();
    $('[data-action=run-query]')?.click();
  }
});
$('#dialog').addEventListener('close',() => {
  if (lastDialogOpener?.isConnected) lastDialogOpener.focus();
});
window.addEventListener('hashchange',() => {
  render();
  if (route().page === 'connected') void connectedMode.enter(true);
  window.scrollTo(0,0);
  $('#content').focus({preventScroll:true});
});
window.addEventListener('online',() => { render(); if (route().page === 'connected') void connectedMode.enter(true); });
window.addEventListener('offline',render);
render();
if (route().page === 'connected') void connectedMode.enter();
for (const operation of state.operations.filter(item => item.state === 'Queued')) finishLater(operation);
if (!samplePreview && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

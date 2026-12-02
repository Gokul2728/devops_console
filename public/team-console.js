import { icon } from './icons.js';
import { canBrowse, canManage, date, esc, table } from './team-inventory.js';

export const canAudit = role => ['owner','auditor'].includes(role);
export const pages = {
  overview:{ label:'Overview', icon:'grid', description:'Review the connections and sources available in this workspace.' },
  infrastructure:{ label:'Infrastructure', icon:'server', description:'DigitalOcean Droplet inventory, grouped by environment and connection.', permits:canBrowse },
  databases:{ label:'Databases', icon:'database', description:'Explore enrolled PostgreSQL and MongoDB sources with scoped read access.', permits:canBrowse },
  deployments:{ label:'Deployments', icon:'rocket', description:'Inspect GitHub Actions runs and job attempts for enrolled repositories.', permits:canBrowse },
  storage:{ label:'Storage', icon:'storage', description:'Volume and storage snapshot operations.', unavailable:'Storage is not connected to this workspace.' },
  monitoring:{ label:'Monitoring', icon:'pulse', description:'Endpoint, host and workload health.', unavailable:'Monitoring is not connected to this workspace.' },
  alerts:{ label:'Alerts', icon:'bell', description:'Alert delivery, incident evidence and response.', unavailable:'Alert collection is not connected to this workspace.' },
  operations:{ label:'Operations', icon:'list', description:'Track approved infrastructure and deployment changes.', unavailable:'Controlled operations are not enabled for this workspace.' },
  audit:{ label:'Audit log', icon:'shield', description:'Recent changes and read evidence you are permitted to review.', permits:canAudit },
  settings:{ label:'Settings', icon:'gear', description:'Manage connections, members and workspace access.', permits:canManage }
};
export const canOpen = (page,role) => pages[page].permits?.(role) ?? true;
export const pageLink = page => '#/' + page;

export function workspaceRoute(hash) {
  const [,page,workspaceId,sourceId,...rest] = hash.split('/');
  if (!hash.startsWith('#/')) return {page:'overview'};
  if (page === 'sources' && workspaceId && sourceId && !rest.length) return {workspaceId,sourceId};
  return {page:Object.hasOwn(pages,page) && workspaceId === undefined ? page : 'overview'};
}

export function navLink(page,current) {
  const selected = page === current;
  return '<a class="nav-link'+(selected?' selected':'')+'" href="'+pageLink(page)+'"'+
    (selected?' aria-current="page"':'')+'>'+icon(pages[page].icon)+'<span>'+pages[page].label+'</span></a>';
}

const card = (page,value,hint) => '<a class="panel metric-card" href="'+pageLink(page)+'"><span class="metric-top">'+
  pages[page].label+'<span class="tile-icon">'+icon(pages[page].icon,17)+'</span></span><strong>'+esc(value)+
  '</strong><span class="metric-hint">'+esc(hint)+'</span></a>';

function sourceCard(page,sources,role) {
  if (!sources) return card(page,'—','Source list unavailable');
  const matching = sources.filter(s => (s.provider === 'github') === (page === 'deployments'));
  const visible = matching.filter(s => s.available && s.canRead);
  const attention = matching.some(s => !s.available || s.accessError);
  if (visible.length) return card(page,visible.length,attention ? 'A source needs attention' :
    page === 'deployments' ? 'GitHub Actions sources' : 'Readable database sources');
  if (attention) return card(page,'—','Source needs attention');
  if (matching.length) return card(page,'—','Read grant required');
  return card(page,'—',canManage(role) ? 'Not connected' : 'No sources shared');
}

export function workspaceOverview({connections,sources,role}) {
  const cards = canBrowse(role) ? card('infrastructure',connections?.length || '—',
    !connections ? 'Inventory unavailable' : connections.some(c => c.accessError) ? 'Provider check needs attention' :
      connections.length ? 'DigitalOcean connections' : canManage(role) ? 'Not connected' : 'No connections shared') +
    sourceCard('databases',sources,role) + sourceCard('deployments',sources,role) : '';
  const inventory = connections?.length ? '<section class="panel team-section"><div class="panel-head"><div><h2>DigitalOcean snapshots</h2>'+
    '<p>Counts and last successful provider checks per authorized connection.</p></div><a class="text-link" href="#/infrastructure">Browse</a></div>'+
    '<div class="team-section-body">'+table(['Connection','Environment','Droplets','Rows available','Last successful check','Check status'],
      connections.map(c => [c.label,c.environment,c.count,c.resources.length,date(c.checkedAt),c.accessError || 'Snapshot available']))+'</div></section>' : '';
  return '<div class="metrics" aria-label="Workspace integrations">'+cards+card('monitoring','—','Not connected')+'</div>'+inventory;
}

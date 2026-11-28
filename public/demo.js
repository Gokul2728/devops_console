export const initial = {
  environment: 'all',
  theme: 'dark',
  range: '24h',
  widgets: ['health', 'operations', 'inventory'],
  incidents: [
    { id: 'INC-1042', name: 'Gateway errors on payments-api', target: 'payments-api', env: 'production', time: '10:42 UTC', severity: 'Critical', status: 'Open', description: 'The registered HTTPS endpoint returned HTTP 502 while the DigitalOcean host remained online.',
      signals: [['DNS resolution','Healthy','payments.demo.invalid resolves in the demo'],['TLS certificate','Healthy','Certificate is valid for 27 more days'],['HTTP check','Critical','502 Bad Gateway from the edge proxy'],['Droplet status','Healthy','api-edge-01 is running'],['Last deployment','Warning','Release 97b3c1a completed 11 minutes before the alert'],['Proxy logs','Warning','Upstream service did not respond within its timeout']] },
    { id: 'INC-1041', name: 'High connection usage on orders-pg', target: 'orders-pg', env: 'production', time: '09:58 UTC', severity: 'Warning', status: 'Open', description: 'Database connection usage crossed the configured 85% threshold.',
      signals: [['Database connection','Healthy','Connection test succeeded'],['Connections','Warning','91 of 100 connections in use'],['Replication lag','Healthy','Within the configured threshold']] },
    { id: 'INC-1038', name: 'Backup window exceeded for events-db', target: 'events-db', env: 'staging', time: '08:23 UTC', severity: 'Warning', status: 'Acknowledged', description: 'The latest scheduled backup exceeded its expected runtime.',
      signals: [['Database connection','Healthy','MongoDB responds to health checks'],['Backup schedule','Warning','The latest backup run is delayed']] }
  ],
  operations: [
    { id: 'OP-0072', title: 'Deploy payments-api', actor: 'GitHub Actions', target: 'payments-api', env: 'production', time: '10:31 UTC', state: 'Succeeded', icon: 'rocket', detail: 'Release 97b3c1a · Health check passed at deployment time' },
    { id: 'OP-0071', title: 'Snapshot api-edge-01', actor: 'Mira Chen', target: 'api-edge-01', env: 'production', time: '10:18 UTC', state: 'Succeeded', icon: 'storage', detail: 'DigitalOcean · Snapshot recorded' },
    { id: 'OP-0070', title: 'Restart worker-stage-01', actor: 'Kai Rao', target: 'worker-stage-01', env: 'staging', time: '09:52 UTC', state: 'Succeeded', icon: 'refresh', detail: 'AWS EC2 · Instance is running' },
    { id: 'OP-0069', title: 'Promote event-worker', actor: 'Kai Rao', target: 'event-worker', env: 'production', time: '09:40 UTC', state: 'Awaiting approval', icon: 'rocket', detail: 'Release 4ad9e7b · Production deployment request' }
  ],
  resources: [
    { id: 'api-edge-01', type: 'compute', service: 'Droplet', provider: 'DigitalOcean', region: 'BLR1', env: 'production', state: 'Running', size: '2 vCPU / 4 GB', metric: 'CPU', value: '28%' },
    { id: 'worker-stage-01', type: 'compute', service: 'EC2', provider: 'AWS', region: 'ap-south-1', env: 'staging', state: 'Running', size: 't3.small', metric: 'CPU', value: '13%' },
    { id: 'batch-prod-01', type: 'compute', service: 'EC2', provider: 'AWS', region: 'ap-south-1', env: 'production', state: 'Running', size: 't3.medium', metric: 'CPU', value: '42%' },
    { id: 'sandbox-01', type: 'compute', service: 'Droplet', provider: 'DigitalOcean', region: 'SGP1', env: 'development', state: 'Stopped', size: '1 vCPU / 1 GB', metric: 'CPU', value: '—' },
    { id: 'orders-pg', type: 'database', service: 'PostgreSQL', provider: 'AWS', region: 'ap-south-1', env: 'production', state: 'Warning', size: 'RDS PostgreSQL', metric: 'Connections', value: '91 / 100' },
    { id: 'events-db', type: 'database', service: 'MongoDB', provider: 'DigitalOcean', region: 'BLR1', env: 'staging', state: 'Healthy', size: 'MongoDB replica set', metric: 'Connections', value: '18 / 100' },
    { id: 'orders-stage', type: 'database', service: 'PostgreSQL', provider: 'AWS', region: 'ap-south-1', env: 'staging', state: 'Healthy', size: 'RDS PostgreSQL', metric: 'Connections', value: '9 / 100' },
    { id: 'payments-api', type: 'app', service: 'GitHub Actions', provider: 'DigitalOcean', region: 'BLR1', env: 'production', state: 'Critical', size: '97b3c1a', metric: 'HTTP status', value: '502' },
    { id: 'event-worker', type: 'app', service: 'GitHub Actions', provider: 'AWS', region: 'ap-south-1', env: 'staging', state: 'Healthy', size: '4ad9e7b', metric: 'Health check', value: 'Passing' },
    { id: 'api-edge-data', type: 'storage', service: 'Volumes', provider: 'DigitalOcean', region: 'BLR1', env: 'production', state: 'Attached', size: '80 GB', metric: 'Disk utilization', value: '63%' },
    { id: 'release-artifacts', type: 'storage', service: 'S3', provider: 'AWS', region: 'ap-south-1', env: 'staging', state: 'Healthy', size: '14.2 GB', metric: 'Objects', value: '3' },
    { id: 'production-data', type: 'storage', service: 'EBS', provider: 'AWS', region: 'ap-south-1', env: 'production', state: 'Attached', size: '50 GB', metric: 'Disk utilization', value: '36%' }
  ],
  integrations: [
    { id: 'digitalocean', name: 'DigitalOcean', desc: 'Droplets, Volumes and account inventory', state: 'Demo connected' },
    { id: 'aws', name: 'Amazon Web Services', desc: 'EC2, EBS, S3 and account inventory', state: 'Demo connected' },
    { id: 'github', name: 'GitHub Actions', desc: 'Workflows and deployment activity', state: 'Demo connected' },
    { id: 'connector', name: 'Private network connector', desc: 'Health and private database routing', state: 'Demo offline' }
  ]
};

const samples = {
  orders: [
    { id: 1045, status: 'paid', total: 249.5, created_at: '2026-11-24 10:33:14' },
    { id: 1044, status: 'pending', total: 89, created_at: '2026-11-24 10:29:48' },
    { id: 1043, status: 'paid', total: 132.75, created_at: '2026-11-24 10:21:07' },
    { id: 1042, status: 'refunded', total: 46, created_at: '2026-11-24 10:09:32' },
    { id: 1041, status: 'paid', total: 320, created_at: '2026-11-24 09:57:55' },
    { id: 1040, status: 'pending', total: 74.9, created_at: '2026-11-24 09:45:19' }
  ],
  payments: [
    { id: 901, order_id: 1045, status: 'captured', total: 249.5 },
    { id: 900, order_id: 1043, status: 'captured', total: 132.75 },
    { id: 899, order_id: 1042, status: 'refunded', total: 46 }
  ],
  events: [
    { _id: 'evt_614', type: 'checkout', source: 'web', received_at: '2026-11-24 10:41:10' },
    { _id: 'evt_613', type: 'payment', source: 'mobile', received_at: '2026-11-24 10:38:00' },
    { _id: 'evt_612', type: 'checkout', source: 'mobile', received_at: '2026-11-24 10:21:14' },
    { _id: 'evt_611', type: 'signup', source: 'web', received_at: '2026-11-24 10:14:21' }
  ]
};

export function sources(service) {
  return service === 'MongoDB' ? ['events'] : ['orders', 'payments'];
}

export function defaultQuery(service, source) {
  return service === 'MongoDB' ? '{\n  "filter": {},\n  "limit": 20\n}' : 'SELECT *\nFROM ' + source + '\nLIMIT 20;';
}

export function readSample(service, source, input) {
  if (!sources(service).includes(source)) throw new Error('Choose a demo table or collection.');
  if (service === 'MongoDB') {
    const query = JSON.parse(input);
    if (!query || typeof query !== 'object' || Array.isArray(query) || Object.keys(query).some(key => !['filter', 'limit'].includes(key))) {
      throw new Error('Use a JSON object with filter and limit.');
    }
    const filter = query.filter ?? {};
    const limit = query.limit ?? 20;
    if (!filter || typeof filter !== 'object' || Array.isArray(filter) ||
        Object.entries(filter).some(([key, value]) => !Object.hasOwn(samples[source][0], key) ||
          !['string', 'number', 'boolean'].includes(typeof value))) {
      throw new Error('Use equality filters on known fields, such as {"type":"checkout"}.');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Use a limit between 1 and 100.');
    return samples[source].filter(row => Object.entries(filter).every(([key, value]) => row[key] === value)).slice(0, limit);
  }
  const match = input.trim().match(/^select\s+(\*|[a-z_]+(?:\s*,\s*[a-z_]+)*)\s+from\s+([a-z_]+)(?:\s+limit\s+(\d{1,3}))?\s*;?$/i);
  if (!match) throw new Error('The demo supports SELECT fields FROM orders or payments, optionally with LIMIT. Changes are disabled.');
  const [, selection, table, limitText] = match;
  const tableName = table.toLowerCase();
  if (!sources(service).includes(tableName)) throw new Error('Choose orders or payments.');
  const limit = Number(limitText ?? 20);
  if (!limit || limit > 100) throw new Error('Use a limit between 1 and 100.');
  const rows = samples[tableName].slice(0, limit);
  if (selection === '*') return rows;
  const fields = selection.toLowerCase().split(',').map(field => field.trim());
  if (fields.some(field => !Object.hasOwn(rows[0], field))) throw new Error('A selected field does not exist in this table.');
  return rows.map(row => Object.fromEntries(fields.map(field => [field, row[field]])));
}

export function scoped(items, environment) {
  return environment === 'all' ? items : items.filter(item => item.env === environment);
}

export function quickAction(resource) {
  if (resource.type === 'compute') return resource.state === 'Stopped' ? 'Start' : 'Restart';
  if (resource.type === 'storage') return resource.service === 'S3' ? '' : 'Snapshot';
  if (resource.type === 'app') return 'Deploy';
  return '';
}

export function submitOperation(state, resource, action, now = new Date()) {
  if (!action || quickAction(resource) !== action) throw new Error('That action is unavailable for this resource.');
  if (state.operations.some(item => item.target === resource.id && item.title === action + ' ' + resource.id &&
      ['Queued', 'Awaiting approval'].includes(item.state))) throw new Error('An equivalent operation is already pending.');
  const operation = {
    id: 'OP-' + String(Number(state.operations[0]?.id.split('-')[1] || 72) + 1).padStart(4, '0'),
    title: action + ' ' + resource.id,
    actor: 'You', target: resource.id, env: resource.env,
    time: now.toISOString().slice(11, 16) + ' UTC',
    state: resource.env === 'production' ? 'Awaiting approval' : 'Queued',
    icon: resource.type === 'app' ? 'rocket' : resource.type === 'storage' ? 'storage' : 'refresh',
    detail: resource.provider + ' · ' + resource.region + ' · Demo action'
  };
  state.operations.unshift(operation);
  return operation;
}

export function finishOperation(state, operation) {
  if (operation.state !== 'Queued') return;
  operation.state = 'Succeeded';
  const target = state.resources.find(item => item.id === operation.target);
  if (target?.type === 'compute') target.state = 'Running';
}

export function decideOperation(operation, decision) {
  if (!operation || operation.state !== 'Awaiting approval') throw new Error('This operation is no longer awaiting approval.');
  if (operation.actor === 'You') throw new Error('A separate operator must review your request.');
  if (decision !== 'approve' && decision !== 'reject') throw new Error('Choose an approval decision.');
  operation.state = decision === 'approve' ? 'Queued' : 'Canceled';
}

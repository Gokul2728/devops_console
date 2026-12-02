import { icon } from './icons.js';

export const nav = [
  ['overview', 'Overview', 'grid'], ['infrastructure', 'Infrastructure', 'server'],
  ['databases', 'Databases', 'database'], ['deployments', 'Deployments', 'rocket'],
  ['storage', 'Storage', 'storage'], ['monitoring', 'Monitoring', 'pulse'],
  ['alerts', 'Alerts', 'bell'], ['operations', 'Operations', 'list'],
  ['audit', 'Audit log', 'shield'], ['settings', 'Settings', 'gear']
];

export const environmentNames = { all: 'All environments', production: 'Production', staging: 'Staging', development: 'Development' };
export const widgetNames = { health: 'Service health', operations: 'Recent operations', inventory: 'Resource inventory' };

export function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, mark => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[mark]));
}

export function href(page, id) { return '#/' + page + (id ? '/' + encodeURIComponent(id) : ''); }

export function org() {
  return '<div class="brand"><span class="mark">' + icon('layers', 24) + '</span><div><strong>OpsDeck</strong><small>OPERATIONS CONSOLE</small></div></div>';
}
export function select(id, label, options, selected) {
  return '<label class="select">' + (id === 'env-select' ? icon('layers', 16) : '') +
    '<select id="' + id + '" aria-label="' + escape(label) + '">' +
    options.map(([value, text]) => '<option value="' + escape(value) + '"' + (selected === value ? ' selected' : '') +
      '>' + escape(text) + '</option>').join('') + '</select>' + icon('chevron', 15) + '</label>';
}

export function panelHeading(name, subtitle, extra = '') {
  return '<div class="panel-head"><div><h2>' + escape(name) + '</h2>' +
    (subtitle ? '<p>' + escape(subtitle) + '</p>' : '') + '</div>' + extra + '</div>';
}

export function metricTile(name, value, hint, glyph, accent, page) {
  return '<a class="panel metric-card" href="' + href(page) + '"><div class="metric-top"><span>' + escape(name) +
    '</span><span class="tile-icon ' + accent + '">' + icon(glyph, 17) + '</span></div><strong>' + escape(value) +
    '</strong><div class="metric-hint">' + hint + '</div></a>';
}

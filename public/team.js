import { icon } from './icons.js';
import { button, canBrowse, canManage, date, esc, inventoryOverview, table } from './team-inventory.js';
import { canOpen, navLink, pageLink, pages, workspaceOverview, workspaceRoute } from './team-console.js';
import { mountSources } from './team-sources.js';

const main = document.querySelector('#team-main');
const dialog = document.querySelector('#team-dialog');
let disposeSources;
let pageLoad;
const roles = ['admin','operator','viewer','auditor','approver'];
const state = { user:null, workspaces:[], workspace:null, page:'overview' };
const options = (values, selected) => values.map(value => '<option' + (value === selected ? ' selected' : '') + '>' + esc(value) + '</option>').join('');
const workspacePath = (suffix,workspace = state.workspace) => '/team/api/workspaces/' + workspace.id + suffix;
const connectionPath = (id, suffix = '') => workspacePath('/connections/' + id + suffix);

async function api(path, method = 'GET', values, signal) {
  const response = await fetch(path,{
    method, cache:'no-store', headers:{ Accept:'application/json', ...(values ? { 'Content-Type':'application/json' } : {}) },
    body:values ? JSON.stringify(values) : undefined,
    signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(35000)]) : AbortSignal.timeout(25000)
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw Object.assign(new Error('Unexpected server response (HTTP ' + response.status + ').'),{ status:response.status });
  }
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Request failed.'),{ status:response.status });
  return result;
}
const heading = (title, body) => '<div class="panel-head"><div><h2>' + esc(title) + '</h2>' + (body ? '<p>' + esc(body) + '</p>' : '') + '</div></div>';
const wrap = (title, description, inner) => '<section class="panel team-section">' + heading(title,description) + '<div class="team-section-body">' + inner + '</div></section>';
function memberPanels({members,invitations}) {
  const memberRows = members.map(m => '<div class="team-member"><span>' + esc(m.email || m.id) + '</span><div class="team-controls">' +
    (m.role === 'owner' ? '<span>owner</span>' : '<select class="team-select" data-role-for="' + esc(m.id) +
      '" aria-label="Role for ' + esc(m.email || m.id) + '">' + options(roles,m.role) + '</select>' +
      button('change-role','Save role',m.id) + button('remove-member','Remove',m.id)) + '</div></div>').join('');
  const pending = invitations.map(invite => '<div class="team-member"><span>' + esc(invite.email) + ' · ' +
    esc(invite.role) + ' · ' + esc(date(invite.expires_at)) + '</span>' + button('cancel-invite','Revoke invitation',invite.email) + '</div>').join('');
  return wrap('Members','Invite users by the verified email on their identity provider.',
    '<form class="team-controls" id="invite-form" method="post"><label class="team-control"><span>Verified email</span>' +
    '<input type="email" name="email" required maxlength="254"></label><label class="team-control"><span>Role</span><select name="role">' +
    options(['operator','viewer','admin','auditor','approver'],'viewer') + '</select></label><button class="btn primary">Create invitation</button></form>' +
    '<div class="team-members">' + memberRows + '</div>' + (pending ? '<h3>Pending invitations</h3><div class="team-members">' + pending + '</div>' : ''));
}
function auditPanel(events) {
  return wrap('Audit events','Most recent workspace activity.',
    events.length ? table(['Time','Actor','Action','Target','Outcome','Read evidence'], events.map(e =>
      [date(e.occurred_at),e.email || e.actor_id,e.action,e.object_id,e.outcome,
        e.details?.correlationId ? [e.details.engine,e.details.object,
          e.details.elapsedMs != null ? e.details.elapsedMs+' ms' : '',e.details.correlationId].filter(Boolean).join(' · ') : '—'])) :
    '<p>No events recorded.</p>');
}
function updateChrome() {
  const {workspace,page} = state;
  const sidebar = document.getElementById('team-sidebar');
  const crumb = document.getElementById('team-crumb');
  const scope = document.getElementById('team-scope');
  document.getElementById('application').classList.toggle('has-workspace',!!workspace);
  sidebar.hidden = crumb.hidden = scope.hidden = !workspace;
  if (!workspace) {
    document.getElementById('team-workspace').replaceChildren();
    document.getElementById('team-navigation').replaceChildren();
    crumb.replaceChildren();
    scope.replaceChildren();
    return;
  }
  const active = document.activeElement?.id;
  const visible = Object.keys(pages).filter(name => canOpen(name,workspace.role));
  document.getElementById('team-workspace').innerHTML = '<span class="work-icon">'+icon('layers')+'</span><div><strong>'+
    esc(workspace.name)+'</strong><small>Live workspace · '+esc(workspace.role)+'</small></div>';
  document.getElementById('team-navigation').innerHTML = '<div class="nav-group">'+visible.map(name => navLink(name,page)).join('')+'</div>';
  crumb.innerHTML = '<span>Workspace</span>'+icon('right',14)+'<strong>'+pages[page].label+'</strong>';
  scope.innerHTML = '<div class="team-control"><select id="workspace-select" aria-label="Workspace">'+state.workspaces.map(w =>
    '<option value="'+esc(w.id)+'"'+(w.id === workspace.id?' selected':'')+'>'+esc(w.name)+'</option>').join('')+'</select></div>'+
    '<div class="team-control team-mobile-pages"><select id="page-select" aria-label="Console page">'+visible.map(name =>
      '<option value="'+name+'"'+(name===page?' selected':'')+'>'+pages[name].label+'</option>').join('')+'</select></div>';
  if (active === 'workspace-select' || active === 'page-select') document.getElementById(active)?.focus();
}
function pageFrame(page) {
  state.page = page;
  const keepReloadFocus = document.activeElement?.dataset.act === 'reload';
  updateChrome();
  const {label,description,unavailable} = pages[page];
  const reload = button('reload',page === 'overview' ? 'Reload overview' : 'Reload');
  main.innerHTML = '<div class="page-head"><div><h1>'+label+'</h1><p>'+description+'</p></div>'+
    (unavailable ? '' : '<div class="head-actions">'+reload+'</div>')+'</div>'+
    '<p role="status" class="team-feedback" id="team-status"></p><div id="team-content"></div>';
  if (keepReloadFocus) main.querySelector('[data-act="reload"]')?.focus({preventScroll:true});
  return document.getElementById('team-content');
}
function status(message, isError = false) {
  const note = document.querySelector('#team-status');
  if (note) {
    note.classList.toggle('team-error',isError);
    note.textContent = message;
  }
}
function clearPage() {
  pageLoad?.abort();
  disposeSources?.();
  disposeSources = undefined;
  if (dialog.open) dialog.close();
  dialog.replaceChildren();
}
async function loadPage({focus = false} = {}) {
  clearPage();
  const controller = new AbortController();
  pageLoad = controller;
  const {signal} = controller;
  const route = workspaceRoute(location.hash);
  const linked = route.workspaceId && state.workspaces.find(w => w.id === route.workspaceId);
  const workspace = linked || state.workspace;
  state.workspace = workspace;
  if (!workspace) {
    updateChrome();
    main.innerHTML = '<section class="panel team-login"><h1>No workspace access</h1><p>Ask a workspace owner for an invitation.</p></section>';
    return;
  }
  const {role} = workspace;
  let page = route.page ?? 'databases';
  let content = pageFrame(page);
  if (focus) {
    window.scrollTo(0,0);
    main.focus({preventScroll:true});
  }
  if ((route.workspaceId && !linked) || !canOpen(page,role)) {
    content.innerHTML = '<p class="panel team-empty" role="alert">'+
      (route.sourceId ? 'This source is unavailable to you.' : 'Your workspace role does not include access to this page.')+'</p>';
    return;
  }
  if (pages[page].unavailable) {
    content.innerHTML = '<p class="panel team-empty">'+pages[page].unavailable+'</p>';
    return true;
  }
  content.innerHTML = '<p role="status">Loading workspace data…</p>';
  const read = path => api(workspacePath(path,workspace),'GET',undefined,signal);
  try {
    if (page === 'overview') {
      const requests = canBrowse(role) ? [read('/connections'),read('/sources')] : [];
      const [cloud,sources] = await Promise.allSettled(requests);
      if (signal.aborted) return;
      if ([cloud,sources].some(r => r?.reason?.status === 401)) return signedOut();
      content.innerHTML = workspaceOverview({role,connections:cloud?.value?.connections,sources:sources?.value?.sources});
    } else if (page === 'infrastructure') {
      const {connections} = await read('/connections');
      if (signal.aborted) return;
      content.innerHTML = inventoryOverview(connections,role);
    } else if (page === 'databases' || page === 'deployments') {
      const catalog = await read('/sources');
      if (signal.aborted) return;
      if (route.sourceId) {
        const source = catalog.sources.find(s => s.id === route.sourceId);
        if (!source) {
          content.innerHTML = '<p class="panel team-empty" role="alert">This source is unavailable to you.</p>';
          return;
        }
        const destination = source.provider === 'github' ? 'deployments' : 'databases';
        if (destination !== page) {
          page = destination;
          content = pageFrame(page);
        }
      }
      content.innerHTML = '<section id="team-sources" class="panel team-section" aria-label="'+pages[page].label+'"></section>';
      disposeSources = mountSources(content.firstElementChild,{workspace,view:page,catalog,selectedId:route.sourceId,api,onUnauthorized:signedOut});
    } else if (page === 'audit') {
      const {events} = await read('/audit');
      if (signal.aborted) return;
      content.innerHTML = auditPanel(events);
    } else if (page === 'settings') {
      const integrations = wrap('Connections','Manage provider connections and source access.',
        '<div class="team-actions"><a class="btn" href="'+pageLink('infrastructure')+'">DigitalOcean</a>'+
        '<a class="btn" href="'+pageLink('databases')+'">Database sources</a><a class="btn" href="'+pageLink('deployments')+'">GitHub sources</a></div>');
      const [people,pending] = role === 'owner' ? await Promise.all([read('/members'),read('/invitations')]) : [];
      if (signal.aborted) return;
      content.innerHTML = integrations + (people ? memberPanels({...people,...pending}) : '');
    }
    return true;
  } catch (error) {
    if (signal.aborted) return;
    if (error.status === 401) return signedOut();
    content.innerHTML = '<section role="alert" class="panel team-empty"><h2>'+pages[page].label+
      ' unavailable</h2><p>'+esc(error.message)+' Use Reload to try again.</p></section>';
  }
}
function show(title, body) {
  dialog.innerHTML = '<div class="panel-head"><h2 id="team-dialog-title">' + esc(title) + '</h2>' +
    button('close','Close') + '</div><div class="team-dialog-body">' + body + '</div>';
  if (!dialog.open) dialog.showModal();
}
function connectionForm(id) {
  show(id ? 'Replace DigitalOcean token' : 'Connect DigitalOcean',
    '<form method="post" id="connection-form" class="team-form" data-id="' + esc(id) + '">' +
    '<p>Use a dedicated DigitalOcean token with Droplet read access and its required scopes.</p>' +
    (id ? '' : '<label class="team-control"><span>Connection label</span><input name="label" required maxlength="100"></label>' +
    '<label class="team-control"><span>Environment</span><select name="environment">' + options(['development','staging','production'],'staging') + '</select></label>') +
    '<label class="team-control"><span>API token</span><input type="password" name="token" autocomplete="new-password" required minlength="16" maxlength="512"></label>' +
    '<label class="team-control"><span>Token expiry (optional)</span><input type="datetime-local" name="expiresAt"></label>' +
    '<p class="team-feedback" id="form-status" role="alert"></p><button class="btn primary">Verify and save</button></form>');
}
async function runAction(target) {
  const { act, id } = target.dataset;
  if (act === 'close') return dialog.close();
  if (!state.workspace) return;
  if (act === 'reload') return loadPage();
  if (act === 'connect' || act === 'rotate') return connectionForm(id);
  target.disabled = true;
  const {signal} = pageLoad;
  try {
    if (act === 'access') {
      const [current,{members}] = await Promise.all([
        api(connectionPath(id,'/access'),'GET',undefined,signal),
        api(workspacePath('/members'),'GET',undefined,signal)
      ]);
      if (signal.aborted) return;
      const list = members.filter(m => ['viewer','operator'].includes(m.role)).map(m => {
        const assigned = current.userIds.includes(m.id);
        return '<div class="team-member"><span>' + esc(m.email || m.id) + ' · ' + esc(m.role) + '</span>' +
          button(assigned ? 'revoke' : 'grant',assigned ? 'Revoke' : 'Grant',id + '/' + m.id) + '</div>';
      }).join('');
      show('Connection access',list || '<p>Invite a viewer or operator, then grant access here.</p>');
      return;
    }
    if (act === 'refresh') await api(connectionPath(id,'/refresh'),'POST');
    if (act === 'remove' && confirm('Remove this saved connection from OpsDeck?')) await api(connectionPath(id),'DELETE');
    if (act === 'grant' || act === 'revoke') {
      const [connection,member] = id.split('/');
      await api(connectionPath(connection,'/access/' + member),act === 'grant' ? 'PUT' : 'DELETE');
      dialog.close();
    }
    if (act === 'change-role') {
      const select = [...main.querySelectorAll('[data-role-for]')].find(el => el.dataset.roleFor === id);
      await api(workspacePath('/members/' + id),'PATCH',{ role:select.value });
    }
    if (act === 'remove-member' && confirm('Remove this member from the workspace?')) await api(workspacePath('/members/' + id),'DELETE');
    if (act === 'cancel-invite') await api(workspacePath('/invitations'),'DELETE',{ email:id });
    if (!signal.aborted) await loadPage();
  } catch (error) {
    if (signal.aborted) return;
    if (dialog.open) dialog.close();
    if (error.status === 401) signedOut();
    else {
      if (act === 'refresh' && !await loadPage()) return;
      status(error.message,true);
    }
  } finally { target.disabled = false; }
}
document.addEventListener('click',event => {
  if (event.target.closest('.skip')) {
    event.preventDefault();
    main.focus();
    return;
  }
  const button = event.target.closest('[data-act]');
  if (button) void runAction(button);
});
document.addEventListener('change',event => {
  if (event.target.id === 'page-select') location.hash = pageLink(event.target.value);
  if (event.target.id !== 'workspace-select') return;
  const workspace = state.workspaces.find(w => w.id === event.target.value);
  if (!workspace) return;
  state.workspace = workspace;
  const page = canOpen(state.page,workspace.role) ? state.page : 'overview';
  history.replaceState(null,'',pageLink(page));
  void loadPage();
});
window.addEventListener('hashchange',()=>{
  if (state.user) void loadPage({focus:true});
});
document.addEventListener('submit',async event => {
  const form = event.target;
  if (!['login-form','connection-form','invite-form'].includes(form.id)) return;
  event.preventDefault();
  const button = form.querySelector('button[type=submit],button');
  const signal = pageLoad?.signal;
  button.disabled = true;
  try {
    if (form.id === 'login-form') {
      const { location:destination } = await api(form.action,'POST');
      const authorize = new URL(destination);
      if (authorize.protocol !== 'https:') throw new Error('Invalid identity provider URL.');
      location.assign(authorize.href);
      return;
    }
    const values = Object.fromEntries(new FormData(form));
    if (form.id === 'invite-form') {
      await api(workspacePath('/invitations'),'PUT',values);
      if (!signal?.aborted && await loadPage()) status('Invitation saved. Ask the invited user to sign in with that address.');
      return;
    }
    const id = form.dataset.id;
    if (values.expiresAt) values.expiresAt = new Date(values.expiresAt).toISOString();
    const input = form.querySelector('[name=token]');
    input.value = '';
    await api(id ? connectionPath(id) : workspacePath('/connections'),id ? 'PUT' : 'POST',{ ...values, token:values.token.trim() });
    if (!signal?.aborted) await loadPage();
  } catch (error) {
    if (signal?.aborted && form.id !== 'login-form') return;
    if (form.id === 'login-form') document.querySelector('#login-message').textContent = error.message;
    else if (error.status === 401) {
      if (dialog.open) dialog.close();
      signedOut();
    } else if (form.id === 'connection-form') form.querySelector('#form-status').textContent = error.message;
    else status(error.message,true);
  } finally { button.disabled = false; }
});
function signedOut() {
  clearPage();
  Object.assign(state,{user:null,workspaces:[],workspace:null,page:'overview'});
  updateChrome();
  document.querySelector('#account').replaceChildren();
  main.replaceChildren(document.querySelector('#signed-out').content.cloneNode(true));
  const reason = new URL(location.href).searchParams.get('signIn');
  const message = {
    expired:'Sign-in expired. Please try again.',
    failed:'The identity provider could not verify this sign-in.',
    invite:'This identity has no active workspace invitation.'
  };
  if (Object.hasOwn(message,reason)) document.querySelector('#login-message').textContent = message[reason];
}
try {
  const result = await api('/team/api/me');
  state.user = result.user;
  state.workspaces = result.workspaces;
  state.workspace = state.workspaces[0] ?? null;
  document.querySelector('#account').innerHTML = '<form method="post" action="/auth/logout"><button class="btn">Sign out</button></form>';
  await loadPage();
} catch (error) {
  if (error.status === 401) signedOut();
  else main.textContent = error.message;
}

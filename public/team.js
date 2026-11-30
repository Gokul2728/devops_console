const main = document.querySelector('#team-main');
const dialog = document.querySelector('#team-dialog');
const roles = ['admin','operator','viewer','auditor','approver'];
const canManage = role => ['owner','admin'].includes(role);
const canRefresh = role => ['owner','admin','operator'].includes(role);
const canAudit = role => ['owner','auditor'].includes(role);
const state = { user:null, workspaces:[], workspace:null, requestId:0, connections:[], members:[], invitations:[], events:[] };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const button = (action,title,id = '') => '<button type="button" class="btn" data-act="' + action + '" data-id="' + esc(id) + '">' + esc(title) + '</button>';
const options = (values, selected) => values.map(value => '<option' + (value === selected ? ' selected' : '') + '>' + esc(value) + '</option>').join('');
const date = value => value ? new Date(value).toLocaleString() : '—';
const browserRole = () => state.workspace?.role;
const workspacePath = suffix => '/team/api/workspaces/' + state.workspace.id + suffix;
const connectionPath = (id, suffix = '') => workspacePath('/connections/' + id + suffix);

async function api(path, method = 'GET', values) {
  const response = await fetch(path,{
    method, cache:'no-store', headers:{ Accept:'application/json', ...(values ? { 'Content-Type':'application/json' } : {}) },
    body:values ? JSON.stringify(values) : undefined, signal:AbortSignal.timeout(25000)
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Request failed.'),{ status:response.status });
  return result;
}
const heading = (title, body) => '<div class="panel-head"><div><h2>' + esc(title) + '</h2>' + (body ? '<p>' + esc(body) + '</p>' : '') + '</div></div>';
const wrap = (title, description, inner) => '<section class="panel team-section">' + heading(title,description) + '<div class="team-section-body">' + inner + '</div></section>';
function table(headers, rows) {
  return '<div class="team-table"><table><thead><tr>' + headers.map(h => '<th scope="col">' + esc(h) + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map(row => '<tr>' + row.map(v => '<td>' + esc(v) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
}
function connectionCard(item, role) {
  const note = item.accessError ? '<p role="status">' + esc(item.accessError) + ' · Showing the last successful results.</p>' : '';
  const controls = (canRefresh(role) ? button('refresh','Refresh',item.id) : '') +
    (canManage(role) ? button('rotate','Replace token',item.id) + button('access','Member access',item.id) + button('remove','Disconnect',item.id) : '');
  return wrap(item.label, 'DigitalOcean · ' + item.environment,
    '<p>Last checked ' + esc(date(item.checkedAt)) + ' · ' + esc(item.count) + ' Droplets' +
    (item.credentialExpiresAt ? ' · Token expires ' + esc(date(item.credentialExpiresAt)) : '') + '</p>' + note +
    (controls ? '<div class="team-actions">' + controls + '</div>' : '') +
    (item.resources.length < item.count ? '<p>Showing the first ' + esc(item.resources.length) + ' Droplets.</p>' : '') +
    (item.resources.length ? table(['Droplet','ID','Region','Status','Plan'],item.resources.map(r => [r.name,r.id,r.region,r.state,r.size])) : '<p>No Droplets returned.</p>'));
}
function memberPanels() {
  const memberRows = state.members.map(m => '<div class="team-member"><span>' + esc(m.email || m.id) + '</span><div class="team-controls">' +
    (m.role === 'owner' ? '<span>owner</span>' : '<select class="team-select" data-role-for="' + esc(m.id) +
      '" aria-label="Role for ' + esc(m.email || m.id) + '">' + options(roles,m.role) + '</select>' +
      button('change-role','Save role',m.id) + button('remove-member','Remove',m.id)) + '</div></div>').join('');
  const pending = state.invitations.map(invite => '<div class="team-member"><span>' + esc(invite.email) + ' · ' +
    esc(invite.role) + ' · ' + esc(date(invite.expires_at)) + '</span>' + button('cancel-invite','Revoke invitation',invite.email) + '</div>').join('');
  return wrap('Members','Invite users by the verified email on their identity provider.',
    '<form class="team-controls" id="invite-form" method="post"><label class="team-control"><span>Verified email</span>' +
    '<input type="email" name="email" required maxlength="254"></label><label class="team-control"><span>Role</span><select name="role">' +
    options(['operator','viewer','admin','auditor','approver'],'viewer') + '</select></label><button class="btn primary">Create invitation</button></form>' +
    '<div class="team-members">' + memberRows + '</div>' + (pending ? '<h3>Pending invitations</h3><div class="team-members">' + pending + '</div>' : ''));
}
function render() {
  const workspace = state.workspace;
  if (!workspace) {
    main.innerHTML = '<section class="panel team-login"><h1>No workspace access</h1><p>Ask a workspace owner for an invitation.</p></section>';
    return;
  }
  const role = workspace.role;
  const selector = '<label class="team-control"><span>Workspace</span><select id="workspace-select">' + state.workspaces.map(w =>
    '<option value="' + esc(w.id) + '"' + (w.id === workspace.id ? ' selected' : '') + '>' + esc(w.name) + '</option>').join('') + '</select></label>';
  main.innerHTML = '<div class="team-page-head"><div><h1>' + esc(workspace.name) + '</h1><p>Team workspace · ' +
    esc(role) + '</p></div>' + selector + '</div><p role="status" class="team-feedback" id="team-status"></p>' +
    (canManage(role) ? '<div class="team-actions">' + button('connect','Connect DigitalOcean') + '</div>' : '') +
    (state.connections.length ? state.connections.map(c => connectionCard(c,role)).join('') :
      wrap('Cloud inventory','', '<p>No connections are available to this role yet.</p>')) +
    (role === 'owner' ? memberPanels() : '') +
    (canAudit(role) ? wrap('Audit events','Most recent workspace activity.',
      state.events.length ? table(['Time','Actor','Action','Target','Outcome'], state.events.map(e =>
        [date(e.occurred_at),e.email || e.actor_id,e.action,e.object_id,e.outcome])) : '<p>No events recorded.</p>') : '');
}
function status(message) {
  const note = document.querySelector('#team-status');
  if (note) note.textContent = message;
}
async function loadWorkspace() {
  const workspace = state.workspace;
  const serial = ++state.requestId;
  if (!workspace) { render(); return; }
  const role = workspace.role;
  const run = path => api('/team/api/workspaces/' + workspace.id + path);
  try {
    const [cloud, people, pending, log] = await Promise.all([
      ['owner','admin','operator','viewer'].includes(role) ? run('/connections') : { connections:[] },
      canManage(role) ? run('/members') : { members:[] },
      role === 'owner' ? run('/invitations') : { invitations:[] },
      canAudit(role) ? run('/audit') : { events:[] }
    ]);
    if (serial !== state.requestId) return;
    Object.assign(state,cloud,people,pending,log);
    render();
  } catch (error) {
    if (serial !== state.requestId) return;
    if (error.status === 401) return signedOut();
    Object.assign(state,{ connections:[],members:[],invitations:[],events:[] });
    render();
    status(error.message);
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
  if (act === 'connect' || act === 'rotate') return connectionForm(id);
  target.disabled = true;
  try {
    if (act === 'access') {
      const workspaceId = state.workspace.id;
      const current = await api(connectionPath(id,'/access'));
      if (state.workspace?.id !== workspaceId) return;
      const list = state.members.filter(m => ['viewer','operator'].includes(m.role)).map(m => {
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
    await loadWorkspace();
  } catch (error) {
    if (dialog.open) dialog.close();
    if (error.status === 401) signedOut();
    else {
      if (act === 'refresh') await loadWorkspace();
      status(error.message);
    }
  } finally { target.disabled = false; }
}
document.addEventListener('click',event => {
  const button = event.target.closest('[data-act]');
  if (button) void runAction(button);
});
document.addEventListener('change',event => {
  if (event.target.id !== 'workspace-select') return;
  state.workspace = state.workspaces.find(w => w.id === event.target.value);
  Object.assign(state,{ connections:[],members:[],invitations:[],events:[] });
  render();
  void loadWorkspace();
});
document.addEventListener('submit',async event => {
  const form = event.target;
  if (!['login-form','connection-form','invite-form'].includes(form.id)) return;
  event.preventDefault();
  const button = form.querySelector('button[type=submit],button');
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
      await loadWorkspace();
      status('Invitation saved. Ask the invited user to sign in with that address.');
      return;
    }
    const id = form.dataset.id;
    if (values.expiresAt) values.expiresAt = new Date(values.expiresAt).toISOString();
    const input = form.querySelector('[name=token]');
    input.value = '';
    await api(id ? connectionPath(id) : workspacePath('/connections'),id ? 'PUT' : 'POST',{ ...values, token:values.token.trim() });
    if (form.isConnected) dialog.close();
    await loadWorkspace();
  } catch (error) {
    if (form.id === 'login-form') document.querySelector('#login-message').textContent = error.message;
    else if (error.status === 401) {
      if (dialog.open) dialog.close();
      signedOut();
    } else if (form.id === 'connection-form') form.querySelector('#form-status').textContent = error.message;
    else status(error.message);
  } finally { button.disabled = false; }
});
function signedOut() {
  state.requestId++;
  Object.assign(state,{ user:null,workspaces:[],workspace:null,connections:[],members:[],invitations:[],events:[] });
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
  await loadWorkspace();
} catch (error) {
  if (error.status === 401) signedOut();
  else main.textContent = error.message;
}

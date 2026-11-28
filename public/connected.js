const providers = {
  digitalocean: {
    name: 'DigitalOcean', type: 'Droplets',
    hint: 'Use a custom read-only token with Droplet read access and its required read scopes.',
    fields: [['token', 'API token', 'password', 512]]
  },
  aws: {
    name: 'AWS', type: 'EC2 instances',
    hint: 'Use temporary AWS role credentials with EC2 discovery access for one commercial region.',
    fields: [['region', 'AWS region', 'text', 32], ['accessKeyId', 'Access key ID', 'password', 20],
      ['secretAccessKey', 'Secret access key', 'password', 256], ['sessionToken', 'Session token', 'password', 8192]]
  }
};

export function createConnected({ escape, action, pill, panelHeading, table, openDialog, closeDialog, render, active }) {
  const view = { loaded: false, loading: false, error: '', data: Object.create(null) };
  for (const provider of Object.keys(providers)) view.data[provider] = {};
  const draw = () => { if (active()) render(); };
  const stamp = value => new Date(value).toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
  });
  const button = (name, label, glyph, provider, style = '') =>
    action(name, label, glyph, { value: provider, style, disabled: !navigator.onLine || view.data[provider]?.pending });

  async function api(path = '', method = 'GET', values) {
    const headers = { Accept: 'application/json' };
    if (values) headers['Content-Type'] = 'application/json';
    const response = await fetch('./api/connections' + path, {
      method, headers, body: values ? JSON.stringify(values) : undefined,
      cache: 'no-store', signal: AbortSignal.timeout(25_000)
    });
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new Error(response.redirected || response.status === 401
        ? 'Sign in to the private OpsDeck site to use Connected mode.'
        : 'Open the private hosted portal to use Connected mode.');
    }
    const body = await response.json();
    if (!response.ok) throw Object.assign(new Error(body.error || 'The request could not be completed.'), { code: body.code });
    return body;
  }
  function message(error) {
    return error.name === 'TimeoutError' ? 'The request timed out. Try again.' : error.message;
  }
  async function enter(force = false) {
    if (view.loading || (!force && view.loaded) || !navigator.onLine) return;
    view.loading = true;
    draw();
    try {
      const data = await api();
      for (const entry of data.providers) {
        const item = view.data[entry.id];
        if (!item || item.pending) continue;
        Object.assign(item, entry, { error: '', errorCode: '' });
        if (!item.connected) delete item.result;
      }
      view.loaded = true;
      view.error = '';
    } catch (error) { view.error = message(error); }
    finally { view.loading = false; draw(); }
  }
  function resourceTable(item, provider) {
    if (!item.result || !navigator.onLine) return '';
    const { items, region, limited } = item.result;
    if (!items.length) return '<p class="connected-meta">No resources were returned for ' + escape(region) + '.</p>';
    return '<p class="connected-meta">' + escape(region) + ' · ' + items.length + ' visible' +
      (limited ? ' · Result capped' : '') + '</p>' +
      table([providers[provider].type, 'Provider ID', 'Region', 'Status', 'Size'], items.map(resource => {
        const status = String(resource.state ?? 'Unknown').replace(/^./, char => char.toUpperCase());
        return [escape(resource.name), '<span class="mono">' + escape(resource.id) + '</span>', escape(resource.region),
          pill(status), escape(resource.size)];
      }));
  }
  function panel(provider, config) {
    const item = view.data[provider];
    const connected = item.connected;
    const status = item.pending ? 'Checking' : item.errorCode === 'credentials' ? 'Access failed' : connected ? 'Connected' : 'Disconnected';
    const controls = connected
      ? button('provider-refresh', 'Refresh ' + config.type, 'refresh', provider) +
        button('provider-connect', 'Replace credentials', '', provider) + button('provider-disconnect', 'Disconnect', '', provider)
      : button('provider-connect', 'Connect ' + config.name, 'link', provider, 'primary');
    return '<section class="panel detail-panel connected-panel">' +
      panelHeading(config.name, config.type + ' · Read-only', pill(status)) +
      '<div class="connected-toolbar">' + controls + '</div>' +
      '<div aria-live="polite">' +
      (item.checkedAt ? '<p class="connected-meta">Last successful check ' + escape(stamp(item.checkedAt)) +
        ' · ' + escape(item.count) + ' resources' + (item.error && item.result ? ' · Showing previous results' : '') + '</p>' : '') +
      (item.pending ? '<p class="connected-meta">Contacting ' + escape(config.name) + '…</p>' : '') +
      (item.error ? '<p class="connected-meta connected-error">' + escape(item.error) + '</p>' : '') +
      resourceTable(item, provider) + '</div></section>';
  }
  function panels() {
    if (!navigator.onLine) return '<p class="panel connected-notice">Connected inventory requires a network connection.</p>';
    if (view.loading && !view.loaded) return '<p class="panel connected-notice" role="status">Checking connections…</p>';
    if (view.error) return '<div class="panel connected-notice"><p role="status">' + escape(view.error) + '</p>' +
      action('provider-status', 'Check again', 'refresh') + '</div>';
    return '<div class="connected-pilot">' + Object.entries(providers).map(([key, config]) => panel(key, config)).join('') + '</div>';
  }
  function connectForm(provider, opener) {
    const config = providers[provider];
    openDialog('Connect ' + config.name, '<form class="provider-form" method="post" aria-describedby="provider-hint" data-provider="' + provider + '" autocomplete="off">' +
      '<p id="provider-hint">' + config.hint + '</p>' + config.fields.map(([name, label, type, max]) =>
        '<label>' + label + '<input required type="' + type + '" name="' + name + '" maxlength="' + max +
        '" autocomplete="' + (type === 'password' ? 'new-password' : 'off') + '" spellcheck="false" autocapitalize="off"></label>').join('') +
      '<p class="connected-error" data-form-error role="alert"></p><div class="inline-actions">' +
      '<button type="submit" class="btn primary">Verify and connect</button>' +
      action('close-dialog', 'Cancel') + '</div></form>', opener);
  }
  function disconnectForm(provider, opener) {
    openDialog('Disconnect ' + providers[provider].name, '<p class="dialog-copy">Remove the saved connection from OpsDeck.</p>' +
      '<div class="dialog-actions">' + action('close-dialog', 'Cancel') +
      action('provider-remove', 'Disconnect', '', { value: provider, style: 'primary' }) + '</div>', opener);
  }
  async function refresh(provider) {
    const item = view.data[provider];
    if (item.pending) return;
    item.pending = true;
    item.error = '';
    draw();
    try {
      const result = await api('/' + provider + '/inventory');
      Object.assign(item, { result, checkedAt: result.checkedAt, count: result.items.length, errorCode: '' });
    } catch (error) {
      Object.assign(item, { error: message(error), errorCode: error.code });
      if (['disconnected','sign-in','credentials','conflict'].includes(error.code)) delete item.result;
      if (error.code === 'disconnected') Object.assign(item, { connected: false, checkedAt: null, count: null });
    } finally { item.pending = false; draw(); }
  }
  async function remove(provider) {
    const item = view.data[provider];
    if (item.pending) return;
    item.pending = true;
    closeDialog();
    draw();
    try {
      await api('/' + provider, 'DELETE');
      view.data[provider] = { connected: false };
    } catch (error) { item.error = message(error); }
    finally { item.pending = false; draw(); }
  }
  async function submit(event) {
    const form = event.target.closest('.provider-form');
    if (!form) return;
    event.preventDefault();
    const provider = form.dataset.provider;
    const item = view.data[provider];
    if (!item || item.pending || !navigator.onLine) return;
    const submit = form.querySelector('[type=submit]');
    const errorElement = form.querySelector('[data-form-error]');
    const values = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, value.trim()]));
    submit.disabled = true;
    submit.textContent = 'Verifying…';
    item.pending = true;
    errorElement.textContent = '';
    form.reset();
    try {
      const result = await api('/' + provider, 'PUT', values);
      Object.assign(item, { connected: true, result, checkedAt: result.checkedAt, count: result.items.length, error: '', errorCode: '' });
      if (form.isConnected) closeDialog();
    } catch (error) { errorElement.textContent = message(error); }
    finally {
      submit.disabled = false;
      submit.textContent = 'Verify and connect';
      item.pending = false;
      draw();
    }
  }
  function click(key, provider, target) {
    if (key === 'provider-status') return void enter(true);
    if (!Object.hasOwn(providers, provider) || !navigator.onLine) return;
    if (key === 'provider-connect') connectForm(provider, target);
    if (key === 'provider-disconnect') disconnectForm(provider, target);
    if (key === 'provider-remove') void remove(provider);
    if (key === 'provider-refresh') void refresh(provider);
  }
  return { enter, panels, click, submit };
}

import { api } from '../api.js';
import { html, mount, $, fmtDate, ago, label, openModal, formData, options, toast, confirmDialog, fmtNum } from '../ui.js';
import { reloadSession } from '../app.js';

let root, ctx;
const TABS = [
  ['org', 'Organization', 'viewer'], ['zones', 'Zones', 'viewer'], ['team', 'Team', 'viewer'],
  ['api', 'API keys', 'admin'], ['plan', 'Plan & usage', 'viewer'], ['audit', 'Audit log', 'admin'], ['account', 'My account', 'viewer'],
];

export async function render(el, c) {
  root = el; ctx = c;
  const tab = TABS.find((t) => t[0] === c.id && c.can(t[2])) ? c.id : 'org';
  mount(root, html`<nav class="tabs">${TABS.filter((t) => c.can(t[2])).map(([k, l]) => html`<a href="#/settings/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`)}</nav><div id="set-body"></div>`);
  await ({ org, zones, team, api: apiKeys, plan, audit, account })[tab]($('#set-body', root));
}

const card = (title, sub, body) => html`<div class="card"><div class="card-h"><h2>${title}</h2>${sub ? html`<span class="sub">${sub}</span>` : ''}</div><div class="card-b">${body}</div></div>`;

async function org(el) {
  const o = ctx.state.org;
  const admin = ctx.can('admin');
  const portal = `${location.origin}/report/${o.slug}`;
  mount(el, html`<div class="grid g-2">
    ${card('Organization profile', '', html`<form class="form" id="org-form">
      <label class="field"><span>Name</span><input name="name" value="${o.name}" ${admin ? '' : 'disabled'} maxlength="120"></label>
      <label class="field"><span>Type</span><input value="${ctx.state.meta.org_types[o.type]}" disabled></label>
      <div class="row">
        <label class="field"><span>Map centre latitude</span><input name="center_lat" type="number" step="any" value="${o.center_lat}" ${admin ? '' : 'disabled'}></label>
        <label class="field"><span>Map centre longitude</span><input name="center_lng" type="number" step="any" value="${o.center_lng}" ${admin ? '' : 'disabled'}></label>
      </div>
      <label class="check"><input type="checkbox" name="public_reporting" ${o.public_reporting ? 'checked' : ''} ${admin ? '' : 'disabled'}> Enable the public reporting portal</label>
      ${admin ? html`<div><button class="btn primary" type="submit">Save</button> <button class="btn" type="button" id="use-loc">Use my location as map centre</button></div>` : ''}
    </form>`)}
    ${card('Citizen reporting portal', 'Share this link on your website, social media, QR codes on street furniture', html`
      <p><a href="${portal}" target="_blank" rel="noopener">${portal}</a></p>
      <p class="muted">Residents can report issues with a simple form, pin the location on a map, and track progress with their reference number. Submissions land in Service requests with source "citizen".</p>
      <button class="btn" id="copy-portal">Copy link</button>`)}
  </div>`);
  $('#copy-portal', el).addEventListener('click', () => { navigator.clipboard.writeText(portal); toast('Link copied'); });
  if (!admin) return;
  $('#use-loc', el).addEventListener('click', () => navigator.geolocation.getCurrentPosition((p) => {
    $('[name=center_lat]', el).value = p.coords.latitude.toFixed(5);
    $('[name=center_lng]', el).value = p.coords.longitude.toFixed(5);
  }, () => toast('Location unavailable', 'err')));
  $('#org-form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api.patch('/api/org', formData(e.target)); await reloadSession(); toast('Saved'); location.reload(); }
    catch (err) { toast(err.message, 'err'); }
  });
}

async function zones(el) {
  const rows = await api.get('/api/org/zones');
  const admin = ctx.can('admin');
  mount(el, card('Zones', 'Districts, wards, estates or service areas used to group requests, sensors and assets', html`
    ${admin ? html`<form class="filters" id="zone-form" style="margin-bottom:14px">
      <input name="name" placeholder="Zone name" required maxlength="80">
      <input name="lat" type="number" step="any" placeholder="Latitude (optional)">
      <input name="lng" type="number" step="any" placeholder="Longitude (optional)">
      <button class="btn primary">Add zone</button></form>` : ''}
    <table><thead><tr><th>Name</th><th>Centre</th>${admin ? html`<th></th>` : ''}</tr></thead><tbody>
    ${rows.map((z) => html`<tr><td>${z.name}</td><td class="muted">${z.lat != null ? `${z.lat}, ${z.lng}` : '—'}</td>${admin ? html`<td style="text-align:right"><button class="btn sm danger" data-del="${z.id}">Remove</button></td>` : ''}</tr>`)}
    </tbody></table>`));
  if (!admin) return;
  $('#zone-form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api.post('/api/org/zones', formData(e.target)); toast('Zone added'); zones(el); } catch (err) { toast(err.message, 'err'); }
  });
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog('Remove this zone? Linked items will become unzoned.', { okLabel: 'Remove', danger: true }))) return;
    await api.del(`/api/org/zones/${b.dataset.del}`); zones(el);
  }));
}

async function team(el) {
  const rows = await api.get('/api/org/users');
  const admin = ctx.can('admin');
  const roles = ctx.state.meta.roles;
  mount(el, card('Team', `${rows.filter((u) => u.active).length} active members`, html`
    ${admin ? html`<div style="margin-bottom:14px"><button class="btn primary" id="invite">+ Add team member</button></div>` : ''}
    <div class="table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last sign-in</th>${admin ? html`<th></th>` : ''}</tr></thead><tbody>
    ${rows.map((u) => html`<tr><td><b>${u.name}</b>${u.id === ctx.state.user.id ? html` <span class="muted small">(you)</span>` : ''}</td><td>${u.email}</td>
      <td>${admin && u.id !== ctx.state.user.id ? html`<select data-role="${u.id}">${options(Object.keys(roles), u.role)}</select>` : label(u.role)}</td>
      <td>${u.active ? 'Active' : html`<span class="muted">Deactivated</span>`}</td><td class="muted">${ago(u.last_login_at)}</td>
      ${admin ? html`<td style="text-align:right;white-space:nowrap">${u.id !== ctx.state.user.id ? html`<button class="btn sm" data-reset="${u.id}">Reset password</button> <button class="btn sm ${u.active ? 'danger' : ''}" data-active="${u.id}" data-to="${u.active ? 0 : 1}">${u.active ? 'Deactivate' : 'Reactivate'}</button>` : ''}</td>` : ''}</tr>`)}
    </tbody></table></div>
    <p class="muted small" style="margin-top:12px">${Object.entries(roles).map(([, d]) => d).join(' · ')}</p>`));
  if (!admin) return;
  const showTemp = (title, pw, email) => openModal({
    title, body: html`<p>Share these sign-in details with ${email} through a secure channel. The password is shown only once; ask them to change it under Settings → My account.</p><pre>Email: ${email}\nTemporary password: ${pw}\nSign in: ${location.origin}</pre>`,
    footer: html`<button class="btn primary" data-close>Done</button>`,
  });
  $('#invite', el).addEventListener('click', () => {
    const dlg = openModal({
      title: 'Add team member',
      body: html`<form class="form" id="inv-form">
        <label class="field"><span>Full name</span><input name="name" required maxlength="120"></label>
        <label class="field"><span>Email</span><input name="email" type="email" required></label>
        <label class="field"><span>Role</span><select name="role">${options(Object.fromEntries(Object.entries(roles).map(([k, v]) => [k, v])), 'operator')}</select></label></form>`,
      footer: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="inv-save">Add member</button>`,
    });
    $('#inv-save', dlg.el).addEventListener('click', async () => {
      const f = $('#inv-form', dlg.el); if (!f.reportValidity()) return;
      const v = formData(f);
      try { const out = await api.post('/api/org/users', v); dlg.close(); team(el); showTemp('Team member added', out.temporary_password, v.email); }
      catch (err) { toast(err.message, 'err'); }
    });
  });
  el.querySelectorAll('[data-role]').forEach((s) => s.addEventListener('change', async () => {
    try { await api.patch(`/api/org/users/${s.dataset.role}`, { role: s.value }); toast('Role updated'); } catch (err) { toast(err.message, 'err'); team(el); }
  }));
  el.querySelectorAll('[data-active]').forEach((b) => b.addEventListener('click', async () => {
    try { await api.patch(`/api/org/users/${b.dataset.active}`, { active: b.dataset.to === '1' }); team(el); } catch (err) { toast(err.message, 'err'); }
  }));
  el.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', async () => {
    const u = rows.find((x) => String(x.id) === b.dataset.reset);
    if (!(await confirmDialog(`Reset the password for ${u.name}? They will be signed out everywhere.`, { okLabel: 'Reset' }))) return;
    const out = await api.post(`/api/org/users/${u.id}/reset-password`);
    showTemp('Password reset', out.temporary_password, u.email);
  }));
}

async function apiKeys(el) {
  const rows = await api.get('/api/org/api-keys');
  mount(el, card('API keys', 'For sensors, gateways and integrations (ingest API)', html`
    <form class="filters" id="key-form" style="margin-bottom:14px"><input name="name" required placeholder="Key name, e.g. LoRa gateway — North" maxlength="80" style="width:300px"><button class="btn primary">Create key</button></form>
    <table><thead><tr><th>Name</th><th>Key</th><th>Created</th><th>Last used</th><th></th></tr></thead><tbody>
    ${rows.map((k) => html`<tr><td>${k.name}</td><td><code>${k.prefix}…</code></td><td class="muted">${fmtDate(k.created_at, { time: false, year: true })}</td><td class="muted">${ago(k.last_used_at)}</td>
      <td style="text-align:right">${k.revoked ? html`<span class="muted">Revoked</span>` : html`<button class="btn sm danger" data-revoke="${k.id}">Revoke</button>`}</td></tr>`)}
    </tbody></table>
    <p class="muted small" style="margin-top:12px">See <a href="#/sensors">Sensors → Connect devices</a> for request examples.</p>`));
  $('#key-form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const out = await api.post('/api/org/api-keys', formData(e.target));
      openModal({ title: 'API key created', body: html`<p>Copy this key now. It will not be shown again.</p><pre>${out.key}</pre>`, footer: html`<button class="btn" id="copy-key">Copy</button><button class="btn primary" data-close>Done</button>` })
        .el.querySelector('#copy-key').addEventListener('click', () => { navigator.clipboard.writeText(out.key); toast('Copied'); });
      apiKeys(el);
    } catch (err) { toast(err.message, 'err'); }
  });
  el.querySelectorAll('[data-revoke]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog('Revoke this key? Devices using it will stop being accepted immediately.', { okLabel: 'Revoke', danger: true }))) return;
    await api.del(`/api/org/api-keys/${b.dataset.revoke}`); apiKeys(el);
  }));
}

async function plan(el) {
  const { usage } = await api.get('/api/org');
  const plans = ctx.state.meta.plans;
  const bar = (u) => {
    const pct = u.limit ? Math.min(100, (u.used / u.limit) * 100) : 0;
    return html`<span class="meter" style="max-width:320px"><span class="track"><span class="fill ${pct >= 90 ? 'over' : ''}" style="width:${pct}%"></span></span><span class="val" style="width:auto">${fmtNum(u.used)} / ${u.limit == null ? '∞' : fmtNum(u.limit)}</span></span>`;
  };
  mount(el, html`<div class="grid g-2">
    ${card(`${usage.label} plan`, usage.trial_ends_at ? `Trial ends ${fmtDate(usage.trial_ends_at, { time: false, year: true })}` : 'Licensed', html`
      <dl class="kv"><dt>Users</dt><dd>${bar(usage.users)}</dd><dt>Sensors</dt><dd>${bar(usage.sensors)}</dd><dt>Assets</dt><dd>${bar(usage.assets)}</dd></dl>`)}
    ${card('Licence tiers', 'Government & enterprise licensing, billed annually', html`<table><thead><tr><th>Plan</th><th class="num">Users</th><th class="num">Sensors</th><th class="num">Assets</th><th>Best for</th></tr></thead><tbody>
      ${Object.entries(plans).map(([k, p]) => html`<tr${k === usage.plan ? html` style="font-weight:600"` : ''}><td>${p.label}${k === usage.plan ? ' ✓' : ''}</td><td class="num">${p.users ?? '∞'}</td><td class="num">${fmtNum(p.sensors) === '—' ? '∞' : fmtNum(p.sensors)}</td><td class="num">${fmtNum(p.assets) === '—' ? '∞' : fmtNum(p.assets)}</td><td class="muted">${p.priceNote}</td></tr>`)}
      </tbody></table><p class="muted small" style="margin-top:10px">To change plan, contact your UrbanPulse account manager.</p>`)}
  </div>`);
}

async function audit(el) {
  const rows = await api.get('/api/org/audit');
  mount(el, card('Audit log', 'Last 200 actions', html`<div class="table-wrap"><table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Item</th></tr></thead><tbody>
    ${rows.map((a) => html`<tr><td class="muted">${fmtDate(a.created_at)}</td><td>${a.user_name || html`<span class="muted">System / API</span>`}</td><td>${label(a.action)}</td><td>${label(a.entity)} ${a.entity_id ? `#${a.entity_id}` : ''}</td></tr>`)}
  </tbody></table></div>`));
}

async function account(el) {
  mount(el, html`<div class="grid g-2">${card('My account', '', html`<dl class="kv"><dt>Name</dt><dd>${ctx.state.user.name}</dd><dt>Email</dt><dd>${ctx.state.user.email}</dd><dt>Role</dt><dd>${label(ctx.state.user.role)}</dd></dl>`)}
    ${card('Change password', '', html`<form class="form" id="pw-form">
      <label class="field"><span>Current password</span><input name="current_password" type="password" required autocomplete="current-password"></label>
      <label class="field"><span>New password (min 8 characters)</span><input name="new_password" type="password" required minlength="8" autocomplete="new-password"></label>
      <div><button class="btn primary">Update password</button></div></form>`)}</div>`);
  $('#pw-form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api.post('/api/auth/password', formData(e.target)); toast('Password updated. Other sessions were signed out.'); e.target.reset(); }
    catch (err) { toast(err.message, 'err'); }
  });
}

import { api, qs } from '../api.js';
import { html, mount, $, fmtDate, statusBadge, openModal, formData, options, toast, debounce, confirmDialog, ago } from '../ui.js';
import { hBars } from '../charts.js';

let root, ctx, zones = [], filters = {};

export async function render(el, c) {
  root = el; ctx = c;
  filters = { ...c.params };
  zones = await api.get('/api/org/zones');
  const m = c.state.meta;
  mount(root, html`
    <div class="grid g-21">
      <div class="card"><div class="card-h"><h2>Condition by asset type</h2><span class="sub">Share of assets degraded or down</span></div><div class="card-b"><div id="as-cond"></div></div></div>
      <div class="card"><div class="card-h"><h2>Inspection backlog</h2><span class="sub">Not inspected in 180+ days</span></div><div class="card-b" id="as-insp"></div></div>
    </div>
    <div class="card">
      <div class="card-h"><div class="filters">
        <input type="search" name="q" placeholder="Search assets…" value="${filters.q || ''}" aria-label="Search">
        <select name="type" aria-label="Type">${options(m.asset_types, filters.type, { blank: 'All types' })}</select>
        <select name="status" aria-label="Condition">${options(m.asset_statuses, filters.status, { blank: 'Any condition' })}</select>
        <select name="zone_id" aria-label="Zone">${options(Object.fromEntries(zones.map((z) => [z.id, z.name])), filters.zone_id, { blank: 'All zones' })}</select>
      </div><div class="right">
        <button class="btn sm" id="as-csv">CSV</button>
        ${c.can('operator') ? html`<button class="btn primary sm" id="as-new">+ Add asset</button>` : ''}</div></div>
      <div class="card-b flush" style="margin-top:12px"><div class="table-wrap" id="as-table"></div></div>
    </div>`);
  const onChange = () => { root.querySelectorAll('.filters [name]').forEach((f) => { filters[f.name] = f.value; }); load(); };
  root.querySelectorAll('.filters select').forEach((s) => s.addEventListener('change', onChange));
  root.querySelector('.filters input').addEventListener('input', debounce(onChange));
  $('#as-csv', root).addEventListener('click', () => { location.href = `/api/assets/export.csv${qs(filters)}`; });
  const nb = $('#as-new', root); if (nb) nb.addEventListener('click', () => edit());
  await load();
  if (c.id) openAsset(Number(c.id));
}

async function load() {
  const rows = await api.get(`/api/assets${qs(filters)}`);
  const all = Object.keys(filters).some((k) => filters[k]) ? await api.get('/api/assets') : rows;
  const m = ctx.state.meta;
  const byType = {};
  for (const a of all) { const t = (byType[a.type] ||= { n: 0, bad: 0 }); t.n++; if (['degraded', 'down'].includes(a.status)) t.bad++; }
  hBars($('#as-cond', root), Object.entries(byType).map(([t, v]) => ({ label: `${m.asset_types[t] || t} (${v.n})`, value: Math.round((v.bad / v.n) * 100), over: v.bad / v.n > 0.3 }))
    .sort((a, b) => b.value - a.value), { max: 100, format: (v) => `${v}%`, unitLabel: 'impaired' });
  const stale = all.filter((a) => !a.last_inspected_on || Date.now() - Date.parse(a.last_inspected_on) > 180 * 86400e3);
  mount($('#as-insp', root), html`<div class="kpi" style="padding:0"><div class="value">${stale.length}<small> / ${all.length}</small></div>
    <div class="meta">assets overdue for inspection</div></div>
    <ul style="margin:12px 0 0;padding-left:18px">${stale.slice(0, 5).map((a) => html`<li><a href="#/assets/${a.id}">${a.name}</a> <span class="muted small">${a.last_inspected_on ? `last ${fmtDate(a.last_inspected_on, { time: false, year: true })}` : 'never inspected'}</span></li>`)}</ul>`);

  mount($('#as-table', root), rows.length ? html`<table><thead><tr><th>Asset</th><th>Type</th><th>Zone</th><th>Condition</th><th class="num">Open requests</th><th class="num">Sensors</th><th>Last inspected</th></tr></thead>
    <tbody>${rows.map((a) => html`<tr class="click" data-id="${a.id}" tabindex="0"><td><b>${a.name}</b></td><td>${m.asset_types[a.type] || a.type}</td><td>${a.zone_name || '—'}</td>
      <td>${statusBadge(a.status)}</td><td class="num">${a.open_requests}</td><td class="num">${a.sensor_count}</td><td>${a.last_inspected_on ? fmtDate(a.last_inspected_on, { time: false, year: true }) : '—'}</td></tr>`)}</tbody></table>`
    : html`<div class="empty">No assets yet. Add roads, streetlights, drains and other infrastructure to track their condition.</div>`);
  root.querySelectorAll('#as-table tr[data-id]').forEach((tr) => {
    tr.addEventListener('click', () => openAsset(Number(tr.dataset.id)));
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openAsset(Number(tr.dataset.id)); });
  });
}

async function openAsset(id) {
  const a = await api.get(`/api/assets/${id}`);
  const m = ctx.state.meta;
  const dlg = openModal({
    title: a.name, drawer: true,
    body: html`<div class="grid" style="gap:18px">
      <dl class="kv">
        <dt>Type</dt><dd>${m.asset_types[a.type] || a.type}</dd>
        <dt>Condition</dt><dd>${statusBadge(a.status)}</dd>
        <dt>Zone</dt><dd>${a.zone_name || '—'}</dd>
        <dt>Location</dt><dd>${a.lat != null ? `${a.lat.toFixed(5)}, ${a.lng.toFixed(5)}` : '—'}</dd>
        <dt>Installed</dt><dd>${a.installed_on ? fmtDate(a.installed_on, { time: false, year: true }) : '—'}</dd>
        <dt>Last inspected</dt><dd>${a.last_inspected_on ? fmtDate(a.last_inspected_on, { time: false, year: true }) : '—'}</dd>
        <dt>Notes</dt><dd style="white-space:pre-wrap">${a.notes || '—'}</dd>
      </dl>
      ${ctx.can('operator') ? html`<div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" id="a-edit">Edit</button>
        <button class="btn" id="a-inspect">Mark inspected today</button>
        <a class="btn" href="#/requests" id="a-req">Raise request</a>
        ${ctx.can('admin') ? html`<button class="btn danger" id="a-del">Delete</button>` : ''}</div>` : ''}
      <div><h3 style="margin-bottom:8px">Sensors</h3>${a.sensors.length ? html`<table><tbody>${a.sensors.map((s) => html`<tr><td><a href="#/sensors/${s.id}">${s.name}</a></td><td class="num">${s.last_value ?? '—'}${s.unit}</td><td class="muted">${ago(s.last_seen_at)}</td></tr>`)}</tbody></table>` : html`<p class="muted">No sensors attached.</p>`}</div>
      <div><h3 style="margin-bottom:8px">Recent service requests</h3>${a.requests.length ? html`<table><tbody>${a.requests.map((r) => html`<tr><td><a href="#/requests/${r.id}">${r.ref}</a></td><td>${r.title}</td><td>${statusBadge(r.status)}</td></tr>`)}</tbody></table>` : html`<p class="muted">No requests linked to this asset.</p>`}</div>
    </div>`,
  });
  if (!ctx.can('operator')) return;
  $('#a-edit', dlg.el).addEventListener('click', () => { dlg.close(); edit(a); });
  $('#a-inspect', dlg.el).addEventListener('click', async () => {
    await api.patch(`/api/assets/${a.id}`, { last_inspected_on: new Date().toISOString().slice(0, 10) });
    toast('Inspection recorded'); dlg.close(); load();
  });
  $('#a-req', dlg.el).addEventListener('click', async (e) => {
    e.preventDefault();
    const cat = { road: 'pothole', bridge: 'pothole', streetlight: 'streetlight', traffic_signal: 'traffic', drainage: 'drainage', water_main: 'water', bin_site: 'waste', substation: 'power' }[a.type] || 'other';
    const out = await api.post('/api/requests', { category: cat, title: `Maintenance — ${a.name}`, priority: a.status === 'down' ? 'high' : 'medium', asset_id: a.id, zone_id: a.zone_id, lat: a.lat, lng: a.lng });
    dlg.close(); toast('Request raised'); location.hash = `#/requests/${out.id}`;
  });
  const del = $('#a-del', dlg.el);
  if (del) del.addEventListener('click', async () => {
    if (!(await confirmDialog(`Delete asset "${a.name}"?`, { okLabel: 'Delete', danger: true }))) return;
    await api.del(`/api/assets/${a.id}`); dlg.close(); toast('Asset deleted'); load();
  });
}

function edit(a = null) {
  const m = ctx.state.meta;
  const dlg = openModal({
    title: a ? `Edit ${a.name}` : 'Add asset',
    body: html`<form class="form" id="as-form">
      <label class="field"><span>Name</span><input name="name" required maxlength="160" value="${a?.name || ''}"></label>
      <div class="row">
        <label class="field"><span>Type</span><select name="type">${options(m.asset_types, a?.type || 'road')}</select></label>
        <label class="field"><span>Condition</span><select name="status">${options(m.asset_statuses, a?.status || 'operational')}</select></label>
      </div>
      <label class="field"><span>Zone</span><select name="zone_id">${options(Object.fromEntries(zones.map((z) => [z.id, z.name])), a?.zone_id, { blank: '—' })}</select></label>
      <div class="row">
        <label class="field"><span>Latitude</span><input name="lat" type="number" step="any" value="${a?.lat ?? ''}"></label>
        <label class="field"><span>Longitude</span><input name="lng" type="number" step="any" value="${a?.lng ?? ''}"></label>
      </div>
      <div class="row">
        <label class="field"><span>Installed on</span><input name="installed_on" type="date" value="${a?.installed_on || ''}"></label>
        <label class="field"><span>Last inspected</span><input name="last_inspected_on" type="date" value="${a?.last_inspected_on || ''}"></label>
      </div>
      <label class="field"><span>Notes</span><textarea name="notes" maxlength="4000">${a?.notes || ''}</textarea></label>
    </form>`,
    footer: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="as-save">${a ? 'Save' : 'Add asset'}</button>`,
  });
  $('#as-save', dlg.el).addEventListener('click', async () => {
    const f = $('#as-form', dlg.el);
    if (!f.reportValidity()) return;
    const v = formData(f);
    if (v.zone_id != null) v.zone_id = Number(v.zone_id);
    try {
      if (a) await api.patch(`/api/assets/${a.id}`, v); else await api.post('/api/assets', v);
      toast(a ? 'Asset saved' : 'Asset added'); dlg.close(); load();
    } catch (e) { toast(e.message, 'err'); }
  });
}

import { api, qs } from '../api.js';
import { html, mount, $, fmtNum, statusBadge, sevBadge, ago, openModal, formData, options, toast, debounce, confirmDialog, raw } from '../ui.js';
import { lineChart } from '../charts.js';

let root, ctx, zones = [], assets = [], filters = {};

export async function render(el, c) {
  root = el; ctx = c;
  filters = { ...c.params };
  [zones, assets] = await Promise.all([api.get('/api/org/zones'), api.get('/api/assets')]);
  const kinds = c.state.meta.sensor_kinds;
  mount(root, html`
    <div class="card">
      <div class="card-h"><div class="filters">
        <input type="search" name="q" placeholder="Search name or device ID…" value="${filters.q || ''}" aria-label="Search">
        <select name="kind" aria-label="Kind">${options(Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v.label])), filters.kind, { blank: 'All sensor types' })}</select>
        <select name="zone_id" aria-label="Zone">${options(Object.fromEntries(zones.map((z) => [z.id, z.name])), filters.zone_id, { blank: 'All zones' })}</select>
      </div><div class="right">
        <button class="btn sm" id="s-howto">Connect devices</button>
        ${c.can('operator') ? html`<button class="btn primary sm" id="s-new">+ Register sensor</button>` : ''}</div></div>
      <div class="card-b flush" style="margin-top:12px"><div class="table-wrap" id="s-table"></div></div>
    </div>`);
  const onChange = () => { root.querySelectorAll('.filters [name]').forEach((f) => { filters[f.name] = f.value; }); load(); };
  root.querySelectorAll('.filters select').forEach((s) => s.addEventListener('change', onChange));
  root.querySelector('.filters input').addEventListener('input', debounce(onChange));
  $('#s-howto', root).addEventListener('click', howTo);
  const nb = $('#s-new', root); if (nb) nb.addEventListener('click', () => edit());
  await load();
  if (c.id) openSensor(Number(c.id));
}
export const refresh = () => load();

async function load() {
  const rows = await api.get(`/api/sensors${qs(filters)}`);
  const kinds = ctx.state.meta.sensor_kinds;
  mount($('#s-table', root), rows.length ? html`<table><thead><tr><th>Sensor</th><th>Device ID</th><th>Type</th><th>Zone</th><th class="num">Latest</th><th>Threshold</th><th>Status</th><th>Alert</th><th>Last seen</th></tr></thead>
    <tbody>${rows.map((s) => html`<tr class="click" data-id="${s.id}" tabindex="0"><td><b>${s.name}</b>${s.asset_name ? html`<div class="muted small">${s.asset_name}</div>` : ''}</td>
      <td class="num">${s.external_id}</td><td>${kinds[s.kind]?.label || s.kind}</td><td>${s.zone_name || '—'}</td>
      <td class="num">${s.last_value == null ? '—' : `${fmtNum(s.last_value, 1)} ${s.unit}`}</td>
      <td class="muted small">${[s.threshold_low != null ? `< ${s.threshold_low}` : '', s.threshold_high != null ? `> ${s.threshold_high}` : ''].filter(Boolean).join(' · ') || '—'}</td>
      <td>${statusBadge(s.state)}</td><td>${sevBadge(s.alert_severity) || html`<span class="muted">—</span>`}</td><td class="muted">${ago(s.last_seen_at)}</td></tr>`)}</tbody></table>`
    : html`<div class="empty">No sensors yet. Register one, or send readings with an API key and a <code>kind</code> to auto-register devices.</div>`);
  root.querySelectorAll('#s-table tr[data-id]').forEach((tr) => {
    tr.addEventListener('click', () => openSensor(Number(tr.dataset.id)));
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openSensor(Number(tr.dataset.id)); });
  });
}

async function openSensor(id) {
  const s = await api.get(`/api/sensors/${id}`);
  const kinds = ctx.state.meta.sensor_kinds;
  const dlg = openModal({
    title: `${s.name} (${s.external_id})`, wide: true,
    body: html`<div class="grid" style="gap:16px">
      <div class="filters">${statusBadge(s.state)} ${sevBadge(s.alert_severity)}
        <span class="muted">Latest <b>${s.last_value == null ? '—' : `${fmtNum(s.last_value, 1)} ${s.unit}`}</b> · ${ago(s.last_seen_at)}</span>
        <div style="margin-left:auto" class="seg" id="sd-range"><button data-h="6">6h</button><button data-h="24" class="on">24h</button><button data-h="168">7d</button></div></div>
      <div id="sd-chart"></div>
      <dl class="kv">
        <dt>Type</dt><dd>${kinds[s.kind]?.label || s.kind}</dd>
        <dt>Zone</dt><dd>${s.zone_name || '—'}</dd>
        <dt>Asset</dt><dd>${s.asset_id ? html`<a href="#/assets/${s.asset_id}">${s.asset_name}</a>` : '—'}</dd>
        <dt>Thresholds</dt><dd>Low ${s.threshold_low ?? '—'} · High ${s.threshold_high ?? '—'} ${s.unit}</dd>
        <dt>Location</dt><dd>${s.lat != null ? `${s.lat.toFixed(5)}, ${s.lng.toFixed(5)}` : '—'}</dd>
      </dl></div>`,
    footer: ctx.can('operator') ? html`${ctx.can('admin') ? html`<button class="btn danger" id="sd-del" style="margin-right:auto">Delete</button>` : ''}<button class="btn" id="sd-edit">Edit sensor</button><button class="btn" data-close>Close</button>` : html`<button class="btn" data-close>Close</button>`,
    onClose: () => { if (location.hash.startsWith('#/sensors/')) history.replaceState(null, '', '#/sensors'); },
  });
  const draw = async (hours) => {
    const bucket = hours > 48 ? 60 : hours > 12 ? 15 : 0;
    const data = await api.get(`/api/sensors/${id}/readings?hours=${hours}&bucket=${bucket}`);
    lineChart($('#sd-chart', dlg.el), {
      series: [{ name: s.name, points: data.map((r) => [Date.parse(r.recorded_at), r.value]) }],
      yUnit: ` ${s.unit}`, yDigits: 1, height: 260, hourly: hours <= 48, ariaLabel: `${s.name} readings`,
      threshold: s.threshold_high != null ? { value: s.threshold_high, label: `Alert above ${s.threshold_high} ${s.unit}` } : null,
      yMax: s.unit === '%' ? 100 : undefined,
    });
  };
  dlg.el.querySelectorAll('#sd-range button').forEach((b) => b.addEventListener('click', () => {
    dlg.el.querySelectorAll('#sd-range button').forEach((x) => x.classList.toggle('on', x === b));
    draw(Number(b.dataset.h));
  }));
  draw(24);
  const e = $('#sd-edit', dlg.el); if (e) e.addEventListener('click', () => { dlg.close(); edit(s); });
  const d = $('#sd-del', dlg.el);
  if (d) d.addEventListener('click', async () => {
    if (!(await confirmDialog(`Delete sensor ${s.external_id} and all its readings?`, { okLabel: 'Delete', danger: true }))) return;
    await api.del(`/api/sensors/${s.id}`); dlg.close(); toast('Sensor deleted'); load();
  });
}

function edit(s = null) {
  const kinds = ctx.state.meta.sensor_kinds;
  const dlg = openModal({
    title: s ? `Edit ${s.name}` : 'Register sensor',
    body: html`<form class="form" id="s-form">
      <div class="row">
        <label class="field"><span>Device ID</span><input name="external_id" required maxlength="80" value="${s?.external_id || ''}" placeholder="e.g. TRF-101"></label>
        <label class="field"><span>Type</span><select name="kind" id="s-kind">${options(Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v.label])), s?.kind || 'traffic_flow')}</select></label>
      </div>
      <label class="field"><span>Name</span><input name="name" required maxlength="160" value="${s?.name || ''}"></label>
      <div class="row">
        <label class="field"><span>Zone</span><select name="zone_id">${options(Object.fromEntries(zones.map((z) => [z.id, z.name])), s?.zone_id, { blank: '—' })}</select></label>
        <label class="field"><span>Attached to asset</span><select name="asset_id">${options(Object.fromEntries(assets.map((a) => [a.id, a.name])), s?.asset_id, { blank: '—' })}</select></label>
      </div>
      <div class="row">
        <label class="field"><span>Alert below</span><input name="threshold_low" type="number" step="any" value="${s ? s.threshold_low ?? '' : ''}" id="s-lo"></label>
        <label class="field"><span>Alert above</span><input name="threshold_high" type="number" step="any" value="${s ? s.threshold_high ?? '' : ''}" id="s-hi"></label>
      </div>
      <div class="row">
        <label class="field"><span>Latitude</span><input name="lat" type="number" step="any" value="${s?.lat ?? ''}"></label>
        <label class="field"><span>Longitude</span><input name="lng" type="number" step="any" value="${s?.lng ?? ''}"></label>
      </div>
      <p class="muted small" id="s-hint"></p>
    </form>`,
    footer: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="s-save">${s ? 'Save' : 'Register'}</button>`,
  });
  const kindSel = $('#s-kind', dlg.el);
  const hint = () => {
    const k = kinds[kindSel.value];
    $('#s-hint', dlg.el).textContent = `Readings in ${k.unit}. Default alert thresholds: ${k.low != null ? `below ${k.low}` : ''}${k.low != null && k.high != null ? ', ' : ''}${k.high != null ? `above ${k.high}` : ''}.`;
    if (!s) { $('#s-lo', dlg.el).value = k.low ?? ''; $('#s-hi', dlg.el).value = k.high ?? ''; }
  };
  kindSel.addEventListener('change', hint); hint();
  $('#s-save', dlg.el).addEventListener('click', async () => {
    const f = $('#s-form', dlg.el);
    if (!f.reportValidity()) return;
    const v = formData(f);
    for (const k of ['zone_id', 'asset_id']) if (v[k] != null) v[k] = Number(v[k]);
    try {
      if (s) await api.patch(`/api/sensors/${s.id}`, v); else await api.post('/api/sensors', v);
      toast(s ? 'Sensor saved' : 'Sensor registered'); dlg.close(); load();
    } catch (e) { toast(e.message, 'err'); }
  });
}

function howTo() {
  const origin = location.origin;
  openModal({
    title: 'Connect sensors & gateways', wide: true,
    body: html`<div class="grid" style="gap:12px">
      <p>Devices, LoRaWAN/MQTT gateways and SCADA systems push readings over HTTPS. Create an API key in <a href="#/settings/api">Settings → API keys</a>, then send:</p>
      <pre>curl -X POST ${origin}/api/v1/ingest \\
  -H "X-API-Key: up_your_key" -H "Content-Type: application/json" \\
  -d '{"readings":[{"sensor":"TRF-001","value":72.5},{"sensor":"BIN-001","value":91,"recorded_at":"${new Date().toISOString()}"}]}'</pre>
      <p>Up to 1,000 readings per request. Readings that cross a sensor's threshold open an alert automatically; bin, drain, water and power breaches also raise a service request for the field team.</p>
      <p><b>Auto-registration:</b> include <code>"kind"</code> (one of ${raw(Object.keys(ctx.state.meta.sensor_kinds).map((k) => `<code>${k}</code>`).join(', '))}) and optional <code>"name"</code>, <code>"lat"</code>, <code>"lng"</code>. Unknown device IDs are then created on first contact.</p>
      <p><b>Push service requests</b> from a call centre, chatbot or 311 system:</p>
      <pre>curl -X POST ${origin}/api/v1/requests -H "X-API-Key: up_your_key" -H "Content-Type: application/json" \\
  -d '{"category":"pothole","title":"Pothole on Main St","address":"12 Main St","priority":"high"}'</pre>
      <p class="muted small">Try it with the bundled simulator: <code>UP_API_KEY=up_… npm run simulate</code></p>
    </div>`,
  });
}

import { api } from '../api.js';
import { html, mount, $, fmtNum, meter, ago, statusBadge, toast } from '../ui.js';
import { hBars, lineChart } from '../charts.js';

let root, ctx;

export async function render(el, c) {
  root = el; ctx = c;
  mount(root, html`
    <div class="kpis" id="w-kpis"></div>
    <div class="grid g-2">
      <div class="card"><div class="card-h"><h2>Collection run</h2><span class="sub">Bins at or above threshold, grouped by zone</span>
        <div class="right">${c.can('operator') ? html`<button class="btn primary sm" id="w-dispatch" disabled>Create collection orders</button>` : ''}</div></div>
        <div class="card-b flush"><div class="table-wrap" id="w-run"></div></div></div>
      <div class="card"><div class="card-h"><h2>Average fill by zone</h2></div><div class="card-b"><div id="w-zones"></div></div></div>
    </div>
    <div class="card"><div class="card-h"><h2>Fill level trend</h2><span class="sub">Hourly average across all smart bins · last 3 days</span></div>
      <div class="card-b"><div id="w-trend"></div></div></div>
    <div class="card"><div class="card-h"><h2>All smart bins</h2></div><div class="card-b flush"><div class="table-wrap" id="w-all"></div></div></div>`);
  await refresh();
}

export async function refresh() {
  const [bins, series] = await Promise.all([
    api.get('/api/sensors?kind=bin_fill'),
    api.get('/api/dashboard/series?kind=bin_fill&hours=72'),
  ]);
  const full = bins.filter((b) => b.last_value != null && b.threshold_high != null && b.last_value >= b.threshold_high);
  const near = bins.filter((b) => b.last_value != null && b.threshold_high != null && b.last_value >= b.threshold_high - 15 && b.last_value < b.threshold_high);
  const avg = bins.length ? bins.reduce((a, b) => a + (b.last_value || 0), 0) / bins.length : null;
  mount($('#w-kpis', root), html`
    <div class="card kpi"><div class="label">Bins needing collection</div><div class="value">${full.length}<small> / ${bins.length}</small></div><div class="meta ${full.length ? 'bad' : 'good'}">${full.length ? 'At or above fill threshold' : 'No bins full'}</div></div>
    <div class="card kpi"><div class="label">Filling up</div><div class="value">${near.length}</div><div class="meta">Within 15 points of threshold</div></div>
    <div class="card kpi"><div class="label">Average fill level</div><div class="value">${avg == null ? '—' : fmtNum(avg)}<small>${avg == null ? '' : '%'}</small></div><div class="meta">${bins.filter((b) => b.state === 'offline').length} bin sensor(s) offline</div></div>`);

  const run = [...full].sort((a, b) => (a.zone_name || '').localeCompare(b.zone_name || '') || b.last_value - a.last_value);
  mount($('#w-run', root), run.length ? html`<table><thead><tr>${ctx.can('operator') ? html`<th><input type="checkbox" id="w-all-cb" aria-label="Select all"></th>` : ''}<th>Bin</th><th>Zone</th><th>Fill</th><th>Order</th></tr></thead>
    <tbody>${run.map((b) => html`<tr>${ctx.can('operator') ? html`<td><input type="checkbox" class="w-cb" value="${b.id}" ${b.open_request_id ? '' : 'checked'} aria-label="Select ${b.name}"></td>` : ''}
      <td><b>${b.name}</b><div class="muted small">${b.external_id}</div></td><td>${b.zone_name || '—'}</td><td>${meter(b.last_value, 100, b.threshold_high)}</td>
      <td>${b.open_request_id ? html`<a href="#/requests/${b.open_request_id}">${b.open_request_ref}</a> <span class="muted small">open</span>` : html`<span class="muted small">No order yet</span>`}</td></tr>`)}</tbody></table>`
    : html`<div class="empty">No bins currently need collection.</div>`);

  const zones = new Map();
  for (const b of bins) { if (b.last_value == null) continue; const z = b.zone_name || 'Unzoned'; const e = zones.get(z) || []; e.push(b.last_value); zones.set(z, e); }
  hBars($('#w-zones', root), [...zones].map(([z, v]) => ({ label: z, value: v.reduce((a, x) => a + x, 0) / v.length, over: v.reduce((a, x) => a + x, 0) / v.length >= 80 }))
    .sort((a, b) => b.value - a.value), { max: 100, format: (v) => `${fmtNum(v)}%`, unitLabel: 'average fill' });

  const hourly = new Map();
  for (const r of series) { const t = Date.parse(r.t); const e = hourly.get(t) || []; e.push(r.value); hourly.set(t, e); }
  lineChart($('#w-trend', root), {
    series: [{ name: 'Average fill', points: [...hourly].sort((a, b) => a[0] - b[0]).map(([t, v]) => [t, Math.round((v.reduce((a, x) => a + x, 0) / v.length) * 10) / 10]) }],
    yMax: 100, yUnit: '%', height: 220, threshold: { value: 80, label: 'Collection threshold 80%' }, ariaLabel: 'Average bin fill over time',
  });

  mount($('#w-all', root), html`<table><thead><tr><th>Bin</th><th>Device ID</th><th>Zone</th><th>Fill</th><th>Status</th><th>Last reading</th></tr></thead>
    <tbody>${[...bins].sort((a, b) => (b.last_value ?? -1) - (a.last_value ?? -1)).map((b) => html`<tr class="click" data-id="${b.id}"><td><b>${b.name}</b></td><td class="num">${b.external_id}</td><td>${b.zone_name || '—'}</td>
      <td>${meter(b.last_value, 100, b.threshold_high)}</td><td>${statusBadge(b.state)}</td><td class="muted">${ago(b.last_seen_at)}</td></tr>`)}</tbody></table>`);
  root.querySelectorAll('#w-all tr[data-id]').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/sensors/${tr.dataset.id}`; }));

  const btn = $('#w-dispatch', root);
  if (btn) {
    const sync = () => { const n = root.querySelectorAll('.w-cb:checked').length; btn.disabled = !n; btn.textContent = n ? `Create ${n} collection order${n === 1 ? '' : 's'}` : 'Create collection orders'; };
    const all = $('#w-all-cb', root);
    if (all) all.addEventListener('change', () => { root.querySelectorAll('.w-cb').forEach((c) => { c.checked = all.checked; }); sync(); });
    root.querySelectorAll('.w-cb').forEach((c) => c.addEventListener('change', sync));
    sync();
    btn.onclick = async () => {
      const ids = new Set([...root.querySelectorAll('.w-cb:checked')].map((c) => Number(c.value)));
      const chosen = run.filter((b) => ids.has(b.id));
      btn.disabled = true;
      try {
        for (const b of chosen) {
          await api.post('/api/requests', {
            category: 'waste', title: `Collect bin — ${b.name}`, priority: b.last_value >= 95 ? 'high' : 'medium',
            description: `Fill level ${fmtNum(b.last_value)}% (threshold ${b.threshold_high}%). Device ${b.external_id}.`,
            zone_id: b.zone_id, asset_id: b.asset_id, sensor_id: b.id, lat: b.lat, lng: b.lng,
          });
        }
        toast(`${chosen.length} collection order${chosen.length === 1 ? '' : 's'} created`);
        location.hash = '#/requests?status=open&category=waste';
      } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
    };
  }

}

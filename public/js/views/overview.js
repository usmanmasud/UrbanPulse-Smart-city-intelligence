import { api } from '../api.js';
import { html, mount, fmtNum, fmtPct, fmtHours, label, sevBadge, ago, $, meter } from '../ui.js';
import { lineChart, hBars } from '../charts.js';
import { createMap, addOpsLayers, MAP_LEGEND } from '../map.js';

let root, ctx, map;

export async function render(el, c) {
  root = el; ctx = c;
  mount(root, html`
    <div class="kpis" id="kpis"></div>
    <div class="grid g-21">
      <div class="card map-card">
        <div class="card-h"><h2>Live city map</h2><span class="sub">Open requests, sensors and assets</span>
          <div class="right"><a class="btn sm" href="#/map">Full map</a></div></div>
        <div class="card-b" style="padding-bottom:8px"><div class="map-legend">${MAP_LEGEND}</div></div>
        <div id="ov-map" class="map"></div>
      </div>
      <div class="card">
        <div class="card-h"><h2>Active alerts</h2><div class="right"><a class="btn sm" href="#/alerts">All alerts</a></div></div>
        <div class="card-b flush" id="ov-alerts"></div>
      </div>
    </div>
    <div class="grid g-2">
      <div class="card"><div class="card-h"><h2>Service requests</h2><span class="sub">Created vs resolved per day · last 14 days</span></div>
        <div class="card-b"><div id="ov-trend"></div></div></div>
      <div class="card"><div class="card-h"><h2>Open requests by category</h2></div>
        <div class="card-b"><div id="ov-cats"></div></div></div>
    </div>
    <div class="card"><div class="card-h"><h2>Zone health</h2><span class="sub">Where attention is needed</span></div>
      <div class="card-b flush"><div class="table-wrap" id="ov-zones"></div></div></div>`);

  map = createMap($('#ov-map'), [c.state.org.center_lat, c.state.org.center_lng], { zoom: 12 });
  await refresh();
  return () => { if (map) map.remove(); map = null; layers = null; };
}

let layers;
export async function refresh() {
  const [s, m] = await Promise.all([api.get('/api/dashboard/summary'), api.get('/api/dashboard/map')]);
  const r = s.requests;
  const alertsTotal = s.alerts.critical + s.alerts.serious + s.alerts.warning;
  mount($('#kpis', root), html`
    <a class="card kpi" href="#/requests?status=open"><div class="label">Open service requests</div>
      <div class="value">${fmtNum(r.open)}</div>
      <div class="meta ${r.overdue ? 'bad' : ''}">${fmtNum(r.overdue)} past SLA · ${fmtNum(r.created_24h)} new today</div></a>
    <div class="card kpi"><div class="label">SLA compliance (30d)</div>
      <div class="value">${fmtPct(r.sla_rate)}</div>
      <div class="meta">${fmtNum(r.resolved_30d)} resolved in 30 days</div></div>
    <div class="card kpi"><div class="label">Avg. time to resolve</div>
      <div class="value">${fmtHours(r.avg_resolution_hours)}</div>
      <div class="meta">${fmtNum(r.resolved_7d)} resolved this week</div></div>
    <a class="card kpi" href="#/alerts"><div class="label">Active alerts</div>
      <div class="value">${fmtNum(alertsTotal)}</div>
      <div class="meta ${s.alerts.critical ? 'bad' : ''}">${fmtNum(s.alerts.critical)} critical · ${fmtNum(s.alerts.serious)} serious</div></a>
    <a class="card kpi" href="#/traffic"><div class="label">Traffic congestion</div>
      <div class="value">${s.traffic.congestion == null ? '—' : fmtNum(s.traffic.congestion)}<small>${s.traffic.congestion == null ? '' : '%'}</small></div>
      <div class="meta">${fmtNum(s.traffic.hotspots)} hotspot${s.traffic.hotspots === 1 ? '' : 's'} right now</div></a>
    <a class="card kpi" href="#/waste"><div class="label">Bins needing collection</div>
      <div class="value">${fmtNum(s.waste.full)}<small> / ${fmtNum(s.waste.n)}</small></div>
      <div class="meta">Average fill ${s.waste.avg_fill == null ? '—' : `${fmtNum(s.waste.avg_fill)}%`}</div></a>
    <a class="card kpi" href="#/sensors"><div class="label">Sensors online</div>
      <div class="value">${fmtNum(s.sensors.online)}<small> / ${fmtNum(s.sensors.total)}</small></div>
      <div class="meta ${s.sensors.offline ? 'bad' : 'good'}">${s.sensors.offline ? `${fmtNum(s.sensors.offline)} offline` : 'All reporting'}</div></a>`);

  const day = (d) => Date.parse(`${d}T12:00:00Z`);
  lineChart($('#ov-trend', root), {
    series: [
      { name: 'Created', points: s.trend.map((t) => [day(t.date), t.created]) },
      { name: 'Resolved', points: s.trend.map((t) => [day(t.date), t.resolved]) },
    ],
    directLabels: true, height: 230, ariaLabel: 'Requests created and resolved per day',
    xFormat: (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
    tipFormat: (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
  });

  const cats = ctx.state.meta.categories;
  hBars($('#ov-cats', root), s.by_category.map((c) => ({ label: cats[c.category] || label(c.category), value: c.n })), { unitLabel: 'open requests' });

  mount($('#ov-alerts', root), s.recent_alerts.length ? html`<table><tbody>${s.recent_alerts.map((a) => html`
      <tr><td style="width:96px">${sevBadge(a.severity)}</td><td>${a.message}<div class="muted small">${ago(a.created_at)}${a.status === 'acknowledged' ? ' · acknowledged' : ''}</div></td></tr>`)}</tbody></table>`
    : html`<div class="empty">No active alerts. All systems normal.</div>`);

  mount($('#ov-zones', root), html`<table>
    <thead><tr><th>Zone</th><th class="num">Open requests</th><th class="num">Past SLA</th><th class="num">Active alerts</th><th>Congestion</th><th>Avg. bin fill</th><th class="num">Impaired assets</th></tr></thead>
    <tbody>${s.zones.map((z) => html`<tr class="click" data-zone="${z.id}">
      <td><b>${z.name}</b></td><td class="num">${fmtNum(z.open_requests)}</td>
      <td class="num ${z.overdue ? 'overdue' : ''}">${fmtNum(z.overdue)}</td>
      <td class="num">${fmtNum(z.open_alerts)}</td>
      <td>${meter(z.congestion, 100, 85)}</td><td>${meter(z.bin_fill, 100, 80)}</td>
      <td class="num">${fmtNum(z.assets_impaired)}</td></tr>`)}</tbody></table>`);
  root.querySelectorAll('[data-zone]').forEach((tr) => tr.addEventListener('click', () => ctx.navigate(`#/requests?status=open&zone_id=${tr.dataset.zone}`)));

  if (map) {
    if (layers) Object.values(layers).forEach((l) => l.remove());
    layers = addOpsLayers(map, m);
    Object.values(layers).forEach((l) => l.addTo(map));
  }
}

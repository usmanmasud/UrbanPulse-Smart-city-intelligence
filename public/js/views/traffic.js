import { api } from '../api.js';
import { html, mount, $, fmtNum, meter, ago, sevBadge, statusBadge } from '../ui.js';
import { lineChart, hBars, SERIES } from '../charts.js';

let root, hours = 24;

export async function render(el) {
  root = el;
  mount(root, html`
    <div class="kpis" id="tr-kpis"></div>
    <div class="card">
      <div class="card-h"><h2>Congestion by zone</h2><span class="sub">Hourly average across traffic sensors (0% free-flow → 100% gridlock)</span>
        <div class="right"><div class="seg" id="tr-range">
          <button data-h="24" class="on">24 hours</button><button data-h="72">3 days</button><button data-h="168">7 days</button></div></div></div>
      <div class="card-b"><div id="tr-chart"></div></div>
    </div>
    <div class="grid g-2">
      <div class="card"><div class="card-h"><h2>Busiest corridors now</h2></div><div class="card-b"><div id="tr-top"></div></div></div>
      <div class="card"><div class="card-h"><h2>Typical daily profile</h2><span class="sub">Average congestion by hour of day, last 7 days</span></div>
        <div class="card-b"><div id="tr-profile"></div></div></div>
    </div>
    <div class="card"><div class="card-h"><h2>Traffic sensors</h2></div><div class="card-b flush"><div class="table-wrap" id="tr-table"></div></div></div>`);
  root.querySelectorAll('#tr-range button').forEach((b) => b.addEventListener('click', () => {
    hours = Number(b.dataset.h);
    root.querySelectorAll('#tr-range button').forEach((x) => x.classList.toggle('on', x === b));
    drawSeries();
  }));
  await refresh();
}

async function drawSeries() {
  const rows = await api.get(`/api/dashboard/series?kind=traffic_flow&hours=${hours}`);
  const byZone = new Map();
  for (const r of rows) {
    const z = r.zone || 'Unzoned';
    if (!byZone.has(z)) byZone.set(z, []);
    byZone.get(z).push([Date.parse(r.t), r.value]);
  }
  // Colour follows the zone (alphabetical, stable), never its rank. >5 zones fold into small groups.
  const names = [...byZone.keys()].sort();
  const series = names.slice(0, SERIES.length).map((n) => ({ name: n, points: byZone.get(n) }));
  lineChart($('#tr-chart', root), {
    series, yMax: 100, yUnit: '%', height: 280, hourly: true, ariaLabel: 'Hourly congestion by zone',
    threshold: { value: 85, label: 'Hotspot threshold 85%' }, directLabels: series.length <= 4,
  });
  if (names.length > SERIES.length) $('#tr-chart', root).insertAdjacentHTML('beforeend', `<p class="muted small">Showing ${SERIES.length} of ${names.length} zones. Use the Sensors page to filter by zone.</p>`);
}

export async function refresh() {
  const [sensors, week] = await Promise.all([
    api.get('/api/sensors?kind=traffic_flow'),
    api.get('/api/dashboard/series?kind=traffic_flow&hours=168'),
  ]);
  const live = sensors.filter((s) => s.state === 'online' && s.last_value != null);
  const avg = live.length ? live.reduce((a, s) => a + s.last_value, 0) / live.length : null;
  const hot = live.filter((s) => s.threshold_high != null && s.last_value > s.threshold_high);
  // Daily profile from the 7-day hourly series (average across zones), in the viewer's local time.
  const prof = Array.from({ length: 24 }, () => []);
  for (const r of week) prof[new Date(r.t).getHours()].push(r.value);
  const profile = prof.map((v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null));
  const peak = profile.reduce((best, v, i) => (v != null && (best < 0 || v > profile[best]) ? i : best), -1);

  mount($('#tr-kpis', root), html`
    <div class="card kpi"><div class="label">City-wide congestion now</div><div class="value">${avg == null ? '—' : fmtNum(avg)}<small>${avg == null ? '' : '%'}</small></div><div class="meta">${live.length} of ${sensors.length} sensors reporting</div></div>
    <div class="card kpi"><div class="label">Hotspots (above threshold)</div><div class="value">${hot.length}</div><div class="meta ${hot.length ? 'bad' : 'good'}">${hot.length ? hot.map((h) => h.name).slice(0, 2).join(', ') : 'Traffic flowing normally'}</div></div>
    <div class="card kpi"><div class="label">Typical peak hour</div><div class="value">${peak < 0 ? '—' : `${String(peak).padStart(2, '0')}:00`}</div><div class="meta">${peak < 0 ? '' : `≈${fmtNum(profile[peak])}% average congestion`}</div></div>`);

  hBars($('#tr-top', root), live.sort((a, b) => b.last_value - a.last_value).slice(0, 8).map((s) => ({ label: s.name, value: s.last_value, over: s.threshold_high != null && s.last_value > s.threshold_high })),
    { max: 100, format: (v) => `${fmtNum(v)}%`, unitLabel: 'congestion' });

  const today = new Date(); today.setMinutes(0, 0, 0);
  lineChart($('#tr-profile', root), {
    series: [{ name: 'Avg. congestion', points: profile.map((v, h) => [new Date(today).setHours(h), v]).filter((p) => p[1] != null) }],
    yMax: 100, yUnit: '%', height: 220, ariaLabel: 'Average congestion by hour of day',
    xFormat: (t) => `${String(new Date(t).getHours()).padStart(2, '0')}:00`,
    tipFormat: (t) => `${String(new Date(t).getHours()).padStart(2, '0')}:00 — ${String((new Date(t).getHours() + 1) % 24).padStart(2, '0')}:00`,
  });

  mount($('#tr-table', root), html`<table><thead><tr><th>Sensor</th><th>Device ID</th><th>Zone</th><th>Congestion</th><th>Status</th><th>Alert</th><th>Last reading</th></tr></thead>
    <tbody>${sensors.map((s) => html`<tr class="click" data-id="${s.id}"><td><b>${s.name}</b></td><td class="num">${s.external_id}</td><td>${s.zone_name || '—'}</td>
      <td>${meter(s.last_value, 100, s.threshold_high)}</td><td>${statusBadge(s.state)}</td><td>${sevBadge(s.alert_severity) || html`<span class="muted">—</span>`}</td><td class="muted">${ago(s.last_seen_at)}</td></tr>`)}</tbody></table>`);
  root.querySelectorAll('#tr-table tr[data-id]').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/sensors/${tr.dataset.id}`; }));
  await drawSeries();
}

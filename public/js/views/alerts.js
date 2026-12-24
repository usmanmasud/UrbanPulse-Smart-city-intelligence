import { api } from '../api.js';
import { html, mount, $, sevBadge, statusBadge, ago, fmtDate, toast, label } from '../ui.js';
import { refreshBadges } from '../app.js';

let root, ctx, status = 'active';

export async function render(el, c) {
  root = el; ctx = c;
  status = c.params.status || 'active';
  mount(root, html`<div class="card">
    <div class="card-h"><div class="seg" id="al-tabs">
      ${[['active', 'Active'], ['open', 'Unacknowledged'], ['acknowledged', 'Acknowledged'], ['resolved', 'Resolved']].map(([k, l]) => html`<button data-s="${k}" class="${k === status ? 'on' : ''}">${l}</button>`)}
    </div><span class="sub">Threshold breaches and offline devices. Alerts clear automatically when readings recover.</span></div>
    <div class="card-b flush" style="margin-top:12px"><div class="table-wrap" id="al-table"></div></div></div>`);
  root.querySelectorAll('#al-tabs button').forEach((b) => b.addEventListener('click', () => {
    status = b.dataset.s;
    root.querySelectorAll('#al-tabs button').forEach((x) => x.classList.toggle('on', x === b));
    load();
  }));
  await load();
}
export const refresh = () => load();

async function load() {
  const rows = await api.get(`/api/alerts?status=${status}`);
  const op = ctx.can('operator');
  mount($('#al-table', root), rows.length ? html`<table><thead><tr><th>Severity</th><th>Alert</th><th>Type</th><th>Zone</th><th>Status</th><th>Raised</th><th>Follow-up</th>${op ? html`<th></th>` : ''}</tr></thead>
    <tbody>${rows.map((a) => html`<tr>
      <td>${sevBadge(a.severity)}</td>
      <td>${a.message}${a.sensor_id ? html`<div class="small"><a href="#/sensors/${a.sensor_id}">${a.external_id}</a></div>` : ''}</td>
      <td>${label(a.kind)}</td><td>${a.zone_name || '—'}</td>
      <td>${statusBadge(a.status)}${a.acknowledged_by_name ? html`<div class="muted small">${a.acknowledged_by_name}</div>` : ''}</td>
      <td title="${fmtDate(a.created_at)}">${ago(a.created_at)}</td>
      <td>${a.request_id ? html`<a href="#/requests/${a.request_id}">View request</a>` : html`<span class="muted">—</span>`}</td>
      ${op ? html`<td style="white-space:nowrap;text-align:right">${a.status === 'open' ? html`<button class="btn sm" data-ack="${a.id}">Acknowledge</button> ` : ''}${a.status !== 'resolved' ? html`<button class="btn sm" data-res="${a.id}">Resolve</button>` : ''}</td>` : ''}
    </tr>`)}</tbody></table>` : html`<div class="empty">No ${status === 'active' ? 'active ' : status === 'open' ? 'unacknowledged ' : `${status} `}alerts.</div>`);
  const act = async (id, s) => {
    try { await api.patch(`/api/alerts/${id}`, { status: s }); toast(s === 'resolved' ? 'Alert resolved' : 'Alert acknowledged'); load(); refreshBadges(); }
    catch (e) { toast(e.message, 'err'); }
  };
  root.querySelectorAll('[data-ack]').forEach((b) => b.addEventListener('click', () => act(b.dataset.ack, 'acknowledged')));
  root.querySelectorAll('[data-res]').forEach((b) => b.addEventListener('click', () => act(b.dataset.res, 'resolved')));
}

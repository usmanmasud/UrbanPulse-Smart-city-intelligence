import { api, qs } from '../api.js';
import { html, mount, $, fmtDate, ago, label, statusBadge, openModal, formData, options, toast, debounce, confirmDialog, raw } from '../ui.js';

const PAGE = 50;
let root, ctx, filters, zones = [], users = [];

export async function render(el, c) {
  root = el; ctx = c;
  filters = { status: 'open', sort: 'newest', offset: 0, ...c.params };
  [zones, users] = await Promise.all([api.get('/api/org/zones'), api.get('/api/org/users')]);
  const m = c.state.meta;
  mount(root, html`
    <div class="card">
      <div class="card-h">
        <div class="filters">
          <input type="search" name="q" placeholder="Search ref, title, address…" value="${filters.q || ''}" aria-label="Search">
          <select name="status" aria-label="Status">${options({ open: 'All open', '': 'Any status', ...Object.fromEntries(m.statuses.map((s) => [s, label(s)])) }, filters.status)}</select>
          <select name="category" aria-label="Category">${options(m.categories, filters.category, { blank: 'All categories' })}</select>
          <select name="priority" aria-label="Priority">${options(m.priorities, filters.priority, { blank: 'Any priority' })}</select>
          <select name="zone_id" aria-label="Zone">${options(Object.fromEntries(zones.map((z) => [z.id, z.name])), filters.zone_id, { blank: 'All zones' })}</select>
          <select name="assignee_id" aria-label="Assignee">${options({ me: 'Assigned to me', none: 'Unassigned', ...Object.fromEntries(users.map((u) => [u.id, u.name])) }, filters.assignee_id, { blank: 'Anyone' })}</select>
          <select name="source" aria-label="Source">${options({ citizen: 'Citizen portal', staff: 'Staff', sensor: 'Sensor', api: 'Integration' }, filters.source, { blank: 'Any source' })}</select>
          <label class="check small"><input type="checkbox" name="overdue" ${filters.overdue === 'true' ? 'checked' : ''}> Past SLA only</label>
          <select name="sort" aria-label="Sort">${options({ newest: 'Newest first', oldest: 'Oldest first', due: 'SLA due soonest', priority: 'Priority' }, filters.sort)}</select>
        </div>
        <div class="right">
          <a class="btn sm" id="export" href="#">${raw('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>')} CSV</a>
          ${c.can('operator') ? html`<button class="btn primary sm" id="new-req">+ New request</button>` : ''}
        </div>
      </div>
      <div class="card-b flush" style="margin-top:12px"><div class="table-wrap" id="req-table"></div><div class="pager" id="req-pager"></div></div>
    </div>`);

  const onChange = () => {
    root.querySelectorAll('.filters [name]').forEach((f) => {
      filters[f.name] = f.type === 'checkbox' ? (f.checked ? 'true' : '') : f.value;
    });
    filters.offset = 0;
    history.replaceState(null, '', `#/requests${qs({ ...filters, offset: undefined, sort: filters.sort === 'newest' ? undefined : filters.sort })}`);
    load();
  };
  root.querySelectorAll('.filters select, .filters input[type=checkbox]').forEach((f) => f.addEventListener('change', onChange));
  root.querySelector('.filters input[type=search]').addEventListener('input', debounce(onChange, 300));
  $('#export', root).addEventListener('click', (e) => { e.preventDefault(); location.href = `/api/requests/export.csv${qs({ ...filters, offset: undefined })}`; });
  const nb = $('#new-req', root);
  if (nb) nb.addEventListener('click', () => editRequest());
  await load();
  if (c.id) openRequest(Number(c.id));
}
export const refresh = () => load();

async function load() {
  const data = await api.get(`/api/requests${qs({ ...filters, limit: PAGE })}`);
  const cats = ctx.state.meta.categories;
  mount($('#req-table', root), data.rows.length ? html`<table>
    <thead><tr><th>Ref</th><th>Request</th><th>Category</th><th>Priority</th><th>Status</th><th>Zone</th><th>Assignee</th><th>SLA due</th><th>Reported</th></tr></thead>
    <tbody>${data.rows.map((r) => html`<tr class="click" data-id="${r.id}" tabindex="0">
      <td class="num"><b>${r.ref}</b></td>
      <td>${r.title}<div class="muted small">${label(r.source)}${r.address ? ` · ${r.address}` : ''}</div></td>
      <td>${cats[r.category] || r.category}</td>
      <td class="pri-${r.priority}">${label(r.priority)}</td>
      <td>${statusBadge(r.status)}</td>
      <td>${r.zone_name || '—'}</td>
      <td>${r.assignee_name || html`<span class="muted">Unassigned</span>`}</td>
      <td class="${r.overdue ? 'overdue' : ''}">${['resolved', 'closed'].includes(r.status) ? html`<span class="muted">—</span>` : html`${r.overdue ? 'Overdue · ' : ''}${ago(r.sla_due_at)}`}</td>
      <td class="muted">${ago(r.created_at)}</td></tr>`)}</tbody></table>`
    : html`<div class="empty">No requests match these filters.</div>`);
  root.querySelectorAll('#req-table tr[data-id]').forEach((tr) => {
    const open = () => openRequest(Number(tr.dataset.id));
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  });
  const from = data.total ? filters.offset + 1 : 0;
  const to = Math.min(filters.offset + PAGE, data.total);
  mount($('#req-pager', root), html`<span>${from}–${to} of ${data.total}</span>
    <button class="btn sm" data-p="-1" ${filters.offset <= 0 ? raw('disabled') : ''}>Previous</button>
    <button class="btn sm" data-p="1" ${to >= data.total ? raw('disabled') : ''}>Next</button>`);
  root.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => { filters.offset = Math.max(0, filters.offset + Number(b.dataset.p) * PAGE); load(); }));
}

async function openRequest(id) {
  const r = await api.get(`/api/requests/${id}`);
  const m = ctx.state.meta;
  const editable = ctx.can('operator');
  const dlg = openModal({
    title: `${r.ref} · ${r.title}`,
    drawer: true,
    onClose: () => { if (location.hash.startsWith('#/requests/')) history.replaceState(null, '', '#/requests'); },
    body: html`
      <div class="grid" style="gap:18px">
        ${editable ? html`<form id="req-quick" class="form">
          <div class="row">
            <label class="field"><span>Status</span><select name="status">${options(m.statuses, r.status)}</select></label>
            <label class="field"><span>Priority</span><select name="priority">${options(m.priorities, r.priority)}</select></label>
          </div>
          <div class="row">
            <label class="field"><span>Assignee</span><select name="assignee_id">${options(Object.fromEntries(users.filter((u) => u.active).map((u) => [u.id, u.name])), r.assignee_id, { blank: 'Unassigned' })}</select></label>
            <label class="field"><span>Zone</span><select name="zone_id">${options(Object.fromEntries(zones.map((z) => [z.id, z.name])), r.zone_id, { blank: '—' })}</select></label>
          </div>
          <label class="field"><span>Add an update (visible to staff)</span><textarea name="note" placeholder="e.g. Crew dispatched, ETA 2 hours"></textarea></label>
          <div style="display:flex;gap:8px;justify-content:flex-end">
            ${ctx.can('admin') ? html`<button type="button" class="btn danger sm" id="del-req">Delete</button>` : ''}
            <button class="btn" type="button" id="edit-req">Edit details</button>
            <button class="btn primary" type="submit">Save update</button>
          </div>
        </form>` : ''}
        <dl class="kv">
          <dt>Status</dt><dd>${statusBadge(r.status)}${r.overdue ? html` <span class="overdue">· past SLA</span>` : ''}</dd>
          <dt>Category</dt><dd>${m.categories[r.category] || r.category}</dd>
          <dt>Priority</dt><dd class="pri-${r.priority}">${label(r.priority)} (SLA ${m.sla_hours[r.priority]}h)</dd>
          <dt>SLA due</dt><dd>${fmtDate(r.sla_due_at)}</dd>
          <dt>Source</dt><dd>${label(r.source)}</dd>
          <dt>Zone</dt><dd>${r.zone_name || '—'}</dd>
          <dt>Address</dt><dd>${r.address || '—'}${r.lat != null ? html` <span class="muted small">(${r.lat.toFixed(5)}, ${r.lng.toFixed(5)})</span>` : ''}</dd>
          <dt>Asset</dt><dd>${r.asset_id ? html`<a href="#/assets/${r.asset_id}">${r.asset_name}</a>` : '—'}</dd>
          <dt>Reporter</dt><dd>${r.reporter_name || '—'}${r.reporter_contact ? ` · ${r.reporter_contact}` : ''}</dd>
          <dt>Created</dt><dd>${fmtDate(r.created_at)}</dd>
          ${r.resolved_at ? html`<dt>Resolved</dt><dd>${fmtDate(r.resolved_at)}</dd>` : ''}
        </dl>
        ${r.description ? html`<div><h3>Description</h3><p style="white-space:pre-wrap">${r.description}</p></div>` : ''}
        <div><h3 style="margin-bottom:10px">Activity</h3>
          <ul class="timeline">${r.events.slice().reverse().map((e) => html`<li class="${e.type === 'comment' ? 'comment' : ''}"><div>
            <div>${e.type === 'comment' ? html`<b>${e.user_name || 'Staff'}:</b> ` : ''}<span style="white-space:pre-wrap">${e.body}</span></div>
            <div class="when">${fmtDate(e.created_at)}${e.type !== 'comment' && e.user_name ? ` · ${e.user_name}` : ''}</div></div></li>`)}</ul></div>
      </div>`,
  });
  if (!location.hash.startsWith(`#/requests/${id}`)) history.replaceState(null, '', `#/requests/${id}`);
  const form = $('#req-quick', dlg.el);
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = formData(form);
    try {
      await api.patch(`/api/requests/${id}`, v);
      toast('Request updated');
      dlg.close();
      await load();
      openRequest(id);
    } catch (err) { toast(err.message, 'err'); }
  });
  $('#edit-req', dlg.el).addEventListener('click', () => { dlg.close(); editRequest(r); });
  const del = $('#del-req', dlg.el);
  if (del) del.addEventListener('click', async () => {
    if (!(await confirmDialog(`Delete ${r.ref}? This cannot be undone.`, { okLabel: 'Delete', danger: true }))) return;
    await api.del(`/api/requests/${id}`);
    dlg.close(); toast('Request deleted'); load();
  });
}

function editRequest(r = null) {
  const m = ctx.state.meta;
  const dlg = openModal({
    title: r ? `Edit ${r.ref}` : 'New service request',
    body: html`<form class="form" id="req-form">
      <label class="field"><span>Title</span><input name="title" required maxlength="160" value="${r?.title || ''}"></label>
      <div class="row">
        <label class="field"><span>Category</span><select name="category" required>${options(m.categories, r?.category || 'pothole')}</select></label>
        <label class="field"><span>Priority</span><select name="priority">${options(m.priorities, r?.priority || 'medium')}</select></label>
      </div>
      <label class="field"><span>Description</span><textarea name="description" maxlength="4000">${r?.description || ''}</textarea></label>
      <div class="row">
        <label class="field"><span>Zone</span><select name="zone_id">${options(Object.fromEntries(zones.map((z) => [z.id, z.name])), r?.zone_id, { blank: '—' })}</select></label>
        <label class="field"><span>Assignee</span><select name="assignee_id">${options(Object.fromEntries(users.filter((u) => u.active).map((u) => [u.id, u.name])), r?.assignee_id, { blank: 'Unassigned' })}</select></label>
      </div>
      <label class="field"><span>Address / landmark</span><input name="address" maxlength="200" value="${r?.address || ''}"></label>
      <div class="row">
        <label class="field"><span>Latitude</span><input name="lat" type="number" step="any" value="${r?.lat ?? ''}"></label>
        <label class="field"><span>Longitude</span><input name="lng" type="number" step="any" value="${r?.lng ?? ''}"></label>
      </div>
      <div class="row">
        <label class="field"><span>Reporter name</span><input name="reporter_name" maxlength="120" value="${r?.reporter_name || ''}"></label>
        <label class="field"><span>Reporter phone / email</span><input name="reporter_contact" maxlength="120" value="${r?.reporter_contact || ''}"></label>
      </div>
    </form>`,
    footer: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="save-req">${r ? 'Save changes' : 'Create request'}</button>`,
  });
  $('#save-req', dlg.el).addEventListener('click', async () => {
    const form = $('#req-form', dlg.el);
    if (!form.reportValidity()) return;
    const v = formData(form);
    for (const k of ['zone_id', 'assignee_id']) if (v[k] != null) v[k] = Number(v[k]);
    try {
      if (r) { await api.patch(`/api/requests/${r.id}`, v); toast('Saved'); dlg.close(); await load(); openRequest(r.id); }
      else { const out = await api.post('/api/requests', v); toast('Request created'); dlg.close(); await load(); openRequest(out.id); }
    } catch (err) { toast(err.message, 'err'); }
  });
}

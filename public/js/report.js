// Public citizen reporting portal: /report/:slug
/* global L */
import { api } from './api.js';
import { html, mount, $, formData, options, fmtDate, label, icon } from './ui.js';

const slug = decodeURIComponent(location.pathname.split('/').filter(Boolean)[1] || '');
const app = $('#app');
document.documentElement.dataset.theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

async function init() {
  let portal;
  try { portal = await api.get(`/api/public/${encodeURIComponent(slug)}`); }
  catch { mount(app, html`<div class="card"><div class="card-b"><h1>Portal not found</h1><p class="muted">This reporting link is not active.</p></div></div>`); return; }
  document.title = `Report an issue · ${portal.name}`;
  mount(app, html`
    <header style="display:flex;align-items:center;gap:12px"><span class="brand-mark" style="width:36px;height:36px;border-radius:10px;display:grid;place-items:center;color:#fff">${icon('pulse')}</span>
      <div><h1>${portal.name}</h1><div class="muted">Report a problem in your area · powered by UrbanPulse</div></div></header>
    <div class="card"><div class="card-h"><h2>Report an issue</h2></div><div class="card-b">
      <form class="form" id="rep" novalidate>
        <label class="field"><span>What kind of problem?</span><select name="category" required>${options(portal.categories, 'pothole')}</select></label>
        <label class="field"><span>Short summary</span><input name="title" required minlength="4" maxlength="160" placeholder="e.g. Deep pothole outside the market"></label>
        <label class="field"><span>Details (optional)</span><textarea name="description" maxlength="2000" placeholder="When did you notice it? How big is it?"></textarea></label>
        <div class="row">
          <label class="field"><span>Area</span><select name="zone_id">${options(Object.fromEntries(portal.zones.map((z) => [z.id, z.name])), '', { blank: 'Not sure' })}</select></label>
          <label class="field"><span>Street address or landmark</span><input name="address" maxlength="200"></label>
        </div>
        <div class="field"><span>Pin the exact location (tap the map) <button type="button" class="btn sm" id="locate" style="margin-left:8px">Use my location</button></span>
          <div id="rep-map" class="map" style="height:260px;border-radius:8px"></div></div>
        <input type="hidden" name="lat"><input type="hidden" name="lng">
        <div class="row">
          <label class="field"><span>Your name (optional)</span><input name="reporter_name" maxlength="120" autocomplete="name"></label>
          <label class="field"><span>Phone or email for updates (optional)</span><input name="reporter_contact" maxlength="120"></label>
        </div>
        <input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
        <div class="err-msg" id="rep-err" role="alert"></div>
        <div><button class="btn primary" type="submit">Submit report</button></div>
      </form></div></div>
    <div class="card"><div class="card-h"><h2>Track a report</h2></div><div class="card-b">
      <form class="filters" id="track"><input name="ref" placeholder="Reference, e.g. SR-00123" required aria-label="Reference number"><button class="btn">Check status</button></form>
      <div id="track-out" style="margin-top:12px"></div></div></div>`);

  let marker;
  const map = typeof L !== 'undefined' ? L.map('rep-map').setView(portal.center, 13) : null;
  const setPin = (lat, lng) => {
    $('[name=lat]').value = lat.toFixed(6); $('[name=lng]').value = lng.toFixed(6);
    if (!map) return;
    if (marker) marker.setLatLng([lat, lng]); else marker = L.marker([lat, lng], { icon: L.divIcon({ className: '', iconSize: [16, 16], html: '<div class="pin" style="background:#dc3c3d;width:16px;height:16px"></div>' }) }).addTo(map);
  };
  if (map) {
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    map.on('click', (e) => setPin(e.latlng.lat, e.latlng.lng));
  }
  $('#locate').addEventListener('click', () => navigator.geolocation.getCurrentPosition((p) => {
    setPin(p.coords.latitude, p.coords.longitude);
    if (map) map.setView([p.coords.latitude, p.coords.longitude], 16);
  }, () => { $('#rep-err').textContent = 'Could not get your location. Tap the map instead.'; }));

  $('#rep').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    if (!f.reportValidity()) return;
    const v = formData(f);
    for (const k of ['lat', 'lng', 'zone_id']) if (v[k] != null) v[k] = Number(v[k]);
    if (!v.website) delete v.website;
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const out = await api.post(`/api/public/${encodeURIComponent(slug)}/requests`, v);
      mount(f.parentElement, html`<h2>Thank you, your report has been received.</h2>
        <p>Your reference number is <b style="font-size:18px">${out.ref}</b>. Keep it to track progress below.</p>
        <button class="btn" id="again">Report another issue</button>`);
      $('#again').addEventListener('click', () => location.reload());
      $('#track [name=ref]').value = out.ref;
    } catch (err) {
      $('#rep-err').textContent = err.message;
      btn.disabled = false;
    }
  });

  $('#track').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ref = e.target.ref.value.trim();
    const out = $('#track-out');
    try {
      const r = await api.get(`/api/public/${encodeURIComponent(slug)}/requests/${encodeURIComponent(ref)}`);
      mount(out, html`<dl class="kv"><dt>Reference</dt><dd><b>${r.ref}</b></dd><dt>Issue</dt><dd>${r.title}</dd><dt>Category</dt><dd>${portal.categories[r.category] || r.category}</dd>
        <dt>Status</dt><dd><b>${label(r.status)}</b></dd><dt>Reported</dt><dd>${fmtDate(r.created_at)}</dd>${r.resolved_at ? html`<dt>Resolved</dt><dd>${fmtDate(r.resolved_at)}</dd>` : ''}</dl>
        <ul class="timeline" style="margin-top:12px">${r.updates.map((u) => html`<li><div><div>${u.body}</div><div class="when">${fmtDate(u.created_at)}</div></div></li>`)}</ul>`);
    } catch { mount(out, html`<p class="muted">No report found with that reference.</p>`); }
  });
}
init();

// Leaflet operations map. Leaflet is served locally from /vendor/leaflet; tiles from OpenStreetMap.
/* global L */
import { html, label, fmtNum } from './ui.js';

const SEV_COLOR = { critical: '#dc3c3d', serious: '#f18a59', warning: '#fbb315' };
const ASSET_COLOR = { operational: '#0aac23', degraded: '#fbb315', maintenance: '#8a8a8a', down: '#dc3c3d' };
const PRI_COLOR = { urgent: '#dc3c3d', high: '#f18a59', medium: '#257de0', low: '#84b9f3' };

const pin = (color, shape = '') => L.divIcon({
  className: '', iconSize: [14, 14], iconAnchor: [7, 7],
  html: `<div class="pin ${shape}" style="background:${color}"></div>`,
});

export function createMap(el, center, { zoom = 13 } = {}) {
  if (typeof L === 'undefined') { el.innerHTML = '<div class="empty">Map library failed to load.</div>'; return null; }
  const map = L.map(el, { zoomControl: true, attributionControl: true }).setView(center, zoom);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
  return map;
}

/** Adds the three operational layers and returns them keyed by name. */
export function addOpsLayers(map, data, { onRequest } = {}) {
  const layers = {
    requests: L.layerGroup(), sensors: L.layerGroup(), assets: L.layerGroup(),
  };
  for (const r of data.requests || []) {
    const overdue = Date.parse(r.sla_due_at) < Date.now();
    const m = L.marker([r.lat, r.lng], { icon: pin(PRI_COLOR[r.priority] || '#257de0'), title: r.title, keyboard: true })
      .bindPopup(String(html`<b>${r.ref}</b> · ${label(r.priority)}${overdue ? ' · overdue' : ''}<br>${r.title}<br><span style="color:#666">${label(r.status)}</span><br><a href="#/requests/${r.id}">Open request →</a>`));
    if (onRequest) m.on('dblclick', () => onRequest(r.id));
    layers.requests.addLayer(m);
  }
  for (const s of data.sensors || []) {
    const color = s.alert_severity ? SEV_COLOR[s.alert_severity] : s.state === 'offline' ? '#8a8a8a' : '#00b894';
    layers.sensors.addLayer(L.marker([s.lat, s.lng], { icon: pin(color, 'sq'), title: s.name })
      .bindPopup(String(html`<b>${s.name}</b><br>${label(s.kind)}: ${s.last_value == null ? '—' : fmtNum(s.last_value, 1)}${s.unit}<br>${label(s.state)}${s.alert_severity ? ` · ${label(s.alert_severity)} alert` : ''}<br><a href="#/sensors/${s.id}">Sensor detail →</a>`)));
  }
  for (const a of data.assets || []) {
    layers.assets.addLayer(L.marker([a.lat, a.lng], { icon: pin(ASSET_COLOR[a.status] || '#666', 'tri'), title: a.name })
      .bindPopup(String(html`<b>${a.name}</b><br>${label(a.type)} · ${label(a.status)}<br><a href="#/assets/${a.id}">Asset detail →</a>`)));
  }
  return layers;
}

export const MAP_LEGEND = html`
  <span><span class="pin" style="background:#257de0;display:inline-block"></span> Request (by priority)</span>
  <span><span class="pin sq" style="background:#00b894;display:inline-block"></span> Sensor (red/amber = alert, grey = offline)</span>
  <span><span class="pin tri" style="background:#0aac23;display:inline-block"></span> Asset (by condition)</span>`;

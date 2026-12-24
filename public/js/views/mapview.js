import { api } from '../api.js';
import { html, mount, $ } from '../ui.js';
import { createMap, addOpsLayers, MAP_LEGEND } from '../map.js';

let map, layers, root;
const visible = { requests: true, sensors: true, assets: true };

export async function render(el, ctx) {
  root = el;
  mount(root, html`
    <div class="card">
      <div class="card-h"><h2>City operations map</h2>
        <div class="right filters">
          ${Object.keys(visible).map((k) => html`<label class="check"><input type="checkbox" data-layer="${k}" ${visible[k] ? 'checked' : ''}> ${k[0].toUpperCase() + k.slice(1)}</label>`)}
        </div></div>
      <div class="card-b" style="padding-bottom:8px"><div class="map-legend">${MAP_LEGEND}</div></div>
      <div id="full-map" class="map tall"></div>
    </div>`);
  map = createMap($('#full-map', root), [ctx.state.org.center_lat, ctx.state.org.center_lng], { zoom: 13 });
  root.querySelectorAll('[data-layer]').forEach((cb) => cb.addEventListener('change', () => {
    visible[cb.dataset.layer] = cb.checked;
    apply();
  }));
  await refresh();
  return () => { if (map) map.remove(); map = null; layers = null; };
}

function apply() {
  if (!map || !layers) return;
  for (const [k, l] of Object.entries(layers)) { if (visible[k]) l.addTo(map); else l.remove(); }
}

export async function refresh() {
  if (!map) return;
  const data = await api.get('/api/dashboard/map');
  if (layers) Object.values(layers).forEach((l) => l.remove());
  layers = addOpsLayers(map, data);
  apply();
}

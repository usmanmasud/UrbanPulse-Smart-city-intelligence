// UrbanPulse SPA — shell, router and session.
import { api } from './api.js';
import { html, mount, icon, $, toast, formData, options } from './ui.js';
import { hideTip } from './charts.js';
import * as overview from './views/overview.js';
import * as requests from './views/requests.js';
import * as traffic from './views/traffic.js';
import * as waste from './views/waste.js';
import * as assets from './views/assets.js';
import * as sensors from './views/sensors.js';
import * as alerts from './views/alerts.js';
import * as settings from './views/settings.js';
import * as mapView from './views/mapview.js';

export const state = { user: null, org: null, usage: null, meta: null };
export const can = (role) => ({ viewer: 1, operator: 2, admin: 3 }[state.user?.role] >= { viewer: 1, operator: 2, admin: 3 }[role]);

const ROUTES = {
  overview: { view: overview, title: 'Operations overview', icon: 'overview', label: 'Overview' },
  map: { view: mapView, title: 'City map', icon: 'map', label: 'City map' },
  requests: { view: requests, title: 'Service requests', icon: 'requests', label: 'Service requests' },
  alerts: { view: alerts, title: 'Alerts', icon: 'alerts', label: 'Alerts' },
  traffic: { view: traffic, title: 'Traffic', icon: 'traffic', label: 'Traffic', group: 'Modules' },
  waste: { view: waste, title: 'Waste management', icon: 'waste', label: 'Waste' },
  assets: { view: assets, title: 'Infrastructure assets', icon: 'assets', label: 'Infrastructure' },
  sensors: { view: sensors, title: 'Sensors & devices', icon: 'sensors', label: 'Sensors' },
  settings: { view: settings, title: 'Settings', icon: 'settings', label: 'Settings', group: 'Admin' },
};

// ---------- theme
const savedTheme = localStorage.getItem('up-theme');
const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
document.documentElement.dataset.theme = savedTheme || (prefersDark ? 'dark' : 'light');
function toggleTheme() {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('up-theme', t);
  route();
}

// ---------- router
function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = h.split('?');
  const [name, ...rest] = path.split('/');
  return { name: name || 'overview', id: rest[0], params: Object.fromEntries(new URLSearchParams(query)) };
}
export function navigate(hash) { if (location.hash === hash) route(); else location.hash = hash; }

let cleanup = null;
let refreshTimer = null;
async function route() {
  hideTip();
  document.querySelectorAll('.overlay').forEach((o) => o.remove());
  if (!state.user) return;
  const { name, id, params } = parseHash();
  const r = ROUTES[name] || ROUTES.overview;
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  clearInterval(refreshTimer);
  renderShell(name in ROUTES ? name : 'overview', r.title);
  const content = $('#content');
  content.innerHTML = '<div class="muted">Loading…</div>';
  try {
    cleanup = (await r.view.render(content, { id, params, state, can, navigate })) || null;
    // Live dashboards refresh every 60s.
    if (r.view.refresh) refreshTimer = setInterval(() => { if (!document.hidden && !document.querySelector('.overlay')) r.view.refresh(); }, 60e3);
  } catch (e) {
    if (e.status === 401) return;
    mount(content, html`<div class="card"><div class="card-b"><b>Could not load this page.</b><p class="muted">${e.message}</p></div></div>`);
  }
}

async function refreshBadges() {
  try {
    const s = await api.get('/api/alerts?status=open');
    const n = s.length;
    const b = $('#nav-alerts-count');
    if (b) { b.textContent = n > 99 ? '99+' : String(n); b.classList.toggle('hidden', !n); }
  } catch { /* ignore */ }
}

function renderShell(active, title) {
  let shell = $('.shell');
  if (!shell) {
    let group = null;
    mount(document.body, html`
      <div class="shell">
        <aside class="side">
          <div class="brand"><span class="brand-mark">${icon('pulse')}</span>UrbanPulse</div>
          <nav class="nav" aria-label="Main">
            ${Object.entries(ROUTES).map(([k, r]) => {
              const head = r.group && r.group !== group ? html`<div class="nav-label">${(group = r.group)}</div>` : '';
              return html`${head}<a href="#/${k}" data-route="${k}">${icon(r.icon)}<span>${r.label}</span>${k === 'alerts' ? html`<span class="count hidden" id="nav-alerts-count"></span>` : ''}</a>`;
            })}
          </nav>
          <div class="side-foot">
            <div class="org">${state.org.name}</div>
            <div>${state.user.name} · ${state.user.role}</div>
            <div style="margin-top:6px"><button id="logout">Sign out</button></div>
          </div>
        </aside>
        <main class="main">
          <div class="topbar"><h1 id="page-title"></h1><div class="spacer"></div>
            <span class="badge" title="Licence">${state.usage.label} plan</span>
            <button class="btn sm" id="theme" aria-label="Toggle dark mode">${icon('moon')}</button>
          </div>
          <div class="content" id="content"></div>
        </main>
      </div>`);
    $('#logout').addEventListener('click', async () => { await api.post('/api/auth/logout'); location.href = '/'; });
    $('#theme').addEventListener('click', toggleTheme);
    refreshBadges();
    setInterval(refreshBadges, 60e3);
    shell = $('.shell');
  }
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === active));
  $('#page-title').textContent = title;
  document.title = `${title} · UrbanPulse`;
}
export { refreshBadges };

// ---------- auth screens
let publicConfig = { signup: true, demo: false };
function renderAuth(mode = 'login') {
  const isLogin = mode === 'login';
  mount(document.body, html`
    <div class="auth">
      <section class="auth-hero">
        <a href="/" class="brand" style="padding:0;text-decoration:none"><span class="brand-mark">${icon('pulse')}</span>UrbanPulse</a>
        <h1>One operations picture for your city.</h1>
        <p>Traffic, waste, public infrastructure and service delivery, from sensors and citizen reports, in a single live dashboard.</p>
        <ul>
          <li>Sensor ingest API with automatic threshold alerts</li>
          <li>Service-request workflow with SLA tracking</li>
          <li>Infrastructure asset registry and condition map</li>
          <li>Public reporting portal for residents</li>
        </ul>
      </section>
      <section class="auth-panel">
        <form class="auth-box" id="auth-form" novalidate>
          <div><h1>${isLogin ? 'Sign in' : 'Start your free trial'}</h1>
            <p class="muted">${isLogin ? 'Welcome back.' : 'Set up your organization in under a minute.'}</p></div>
          ${isLogin ? '' : html`
            <label class="field"><span>Organization name</span><input name="org_name" required maxlength="120" placeholder="e.g. Kano State Urban Development Board"></label>
            <label class="field"><span>Organization type</span><select name="org_type">${options({ city: 'City authority', estate: 'Estate developer', operator: 'Infrastructure operator' }, 'city')}</select></label>
            <label class="field"><span>Your name</span><input name="name" required maxlength="120" autocomplete="name"></label>`}
          <label class="field"><span>Work email</span><input name="email" type="email" required autocomplete="email"></label>
          <label class="field"><span>Password</span><input name="password" type="password" required minlength="${isLogin ? 1 : 8}" autocomplete="${isLogin ? 'current-password' : 'new-password'}"></label>
          <div class="err-msg" id="auth-err" role="alert"></div>
          <button class="btn primary" type="submit">${isLogin ? 'Sign in' : 'Create account'}</button>
          ${publicConfig.signup || !isLogin ? html`<p class="muted small">${isLogin
            ? html`New to UrbanPulse? <a href="#" id="swap">Start a free trial</a>`
            : html`Already have an account? <a href="#" id="swap">Sign in</a>`}</p>` : ''}
          ${isLogin && publicConfig.demo ? html`<p class="muted small">Try the demo city: <code>demo@urbanpulse.local</code> / <code>demo1234</code></p>` : ''}
        </form>
      </section>
    </div>`);
  const swap = $('#swap');
  if (swap) swap.addEventListener('click', (e) => { e.preventDefault(); renderAuth(isLogin ? 'signup' : 'login'); });
  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    $('#auth-err').textContent = '';
    try {
      await api.post(isLogin ? '/api/auth/login' : '/api/auth/signup', formData(e.target));
      await boot();
    } catch (err) {
      $('#auth-err').textContent = err.message;
      btn.disabled = false;
    }
  });
}

export async function reloadSession() {
  const me = await api.get('/api/auth/me');
  Object.assign(state, { user: me.user, org: me.org, usage: me.usage });
}

async function boot() {
  try {
    await reloadSession();
    state.meta = await api.get('/api/meta');
  } catch {
    state.user = null;
    try { publicConfig = await api.get('/api/config'); } catch { /* keep defaults */ }
    renderAuth(location.hash === '#signup' && publicConfig.signup ? 'signup' : 'login');
    return;
  }
  document.body.innerHTML = '';
  route();
  const u = state.usage;
  if (u.trial_ends_at) {
    const days = Math.ceil((Date.parse(u.trial_ends_at) - Date.now()) / 86400e3);
    if (days <= 7) toast(days > 0 ? `Trial ends in ${days} day${days === 1 ? '' : 's'}. Contact sales to licence UrbanPulse.` : 'Your trial has ended. You can keep working, but adding users, sensors or assets needs a licence.', days > 0 ? 'ok' : 'err');
  }
}

window.addEventListener('hashchange', route);
window.addEventListener('up:unauthorized', () => { if (state.user) { state.user = null; renderAuth('login'); } });
boot();

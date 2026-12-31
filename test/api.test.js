'use strict';
process.env.DB_FILE = ':memory:';
process.env.ALLOW_SIGNUP = 'true';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../server/db');
const { createApp } = require('../server/app');

let server, base;

before(async () => {
  await db.open(':memory:');
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); db.close(); });

/** Minimal cookie-keeping client. */
function client() {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json, headers: res.headers };
  };
  return {
    get: (p, h) => call('GET', p, undefined, h), post: (p, b, h) => call('POST', p, b || {}, h),
    patch: (p, b) => call('PATCH', p, b), del: (p) => call('DELETE', p),
  };
}

async function signup(name, email) {
  const c = client();
  const r = await c.post('/api/auth/signup', { org_name: name, name: 'Admin', email, password: 'password123' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return c;
}

let alpha, beta;

test('signup creates an org with an admin session and default zones', async () => {
  alpha = await signup('Alpha City', 'admin@alpha.test');
  beta = await signup('Beta Estates', 'admin@beta.test');
  const me = await alpha.get('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.role, 'admin');
  assert.equal(me.body.org.plan, 'trial');
  const zones = await alpha.get('/api/org/zones');
  assert.equal(zones.body.length, 5);
});

test('duplicate email and bad credentials are rejected', async () => {
  const c = client();
  assert.equal((await c.post('/api/auth/signup', { org_name: 'X', name: 'X', email: 'admin@alpha.test', password: 'password123' })).status, 409);
  assert.equal((await c.post('/api/auth/login', { email: 'admin@alpha.test', password: 'wrong' })).status, 401);
  assert.equal((await c.get('/api/dashboard/summary')).status, 401);
});

test('validation errors return 400 with a field message', async () => {
  const r = await alpha.post('/api/requests', { title: 'No category' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /category/);
});

let reqId;
test('service request lifecycle: create, assign, resolve, timeline', async () => {
  const zone = (await alpha.get('/api/org/zones')).body[0];
  const c = await alpha.post('/api/requests', { category: 'pothole', title: 'Pothole on Main St', priority: 'urgent', zone_id: zone.id });
  assert.equal(c.status, 201);
  reqId = c.body.id;
  const r = await alpha.get(`/api/requests/${reqId}`);
  assert.equal(r.body.ref, 'SR-00001');
  // urgent = 6h SLA
  assert.ok(Math.abs(Date.parse(r.body.sla_due_at) - Date.parse(r.body.created_at) - 6 * 3600e3) < 1000);
  const me = (await alpha.get('/api/auth/me')).body.user;
  assert.equal((await alpha.patch(`/api/requests/${reqId}`, { assignee_id: me.id, status: 'in_progress', note: 'Crew on site' })).status, 200);
  assert.equal((await alpha.patch(`/api/requests/${reqId}`, { status: 'resolved' })).status, 200);
  const done = await alpha.get(`/api/requests/${reqId}`);
  assert.equal(done.body.status, 'resolved');
  assert.ok(done.body.resolved_at);
  const types = done.body.events.map((e) => e.type);
  assert.deepEqual(types, ['created', 'assigned', 'status', 'comment', 'status']);
});

test('tenants are isolated from each other', async () => {
  assert.equal((await beta.get(`/api/requests/${reqId}`)).status, 404);
  assert.equal((await beta.patch(`/api/requests/${reqId}`, { status: 'closed' })).status, 404);
  assert.equal((await beta.get('/api/requests')).body.total, 0);
  // Cannot link another tenant's zone
  const alphaZone = (await alpha.get('/api/org/zones')).body[0];
  const r = await beta.post('/api/requests', { category: 'waste', title: 'Cross-tenant', zone_id: alphaZone.id });
  assert.equal(r.status, 400);
});

test('roles: viewers are read-only, operators cannot manage users', async () => {
  const inv = await alpha.post('/api/org/users', { name: 'Vee', email: 'viewer@alpha.test', role: 'viewer' });
  assert.equal(inv.status, 201);
  assert.ok(inv.body.temporary_password);
  const viewer = client();
  assert.equal((await viewer.post('/api/auth/login', { email: 'viewer@alpha.test', password: inv.body.temporary_password })).status, 200);
  assert.equal((await viewer.get('/api/requests')).status, 200);
  assert.equal((await viewer.post('/api/requests', { category: 'other', title: 'nope' })).status, 403);
  const op = await alpha.post('/api/org/users', { name: 'Op', email: 'op@alpha.test', role: 'operator' });
  const operator = client();
  await operator.post('/api/auth/login', { email: 'op@alpha.test', password: op.body.temporary_password });
  assert.equal((await operator.post('/api/requests', { category: 'other', title: 'Operator can create' })).status, 201);
  assert.equal((await operator.post('/api/org/users', { name: 'Z', email: 'z@alpha.test' })).status, 403);
  assert.equal((await operator.get('/api/org/api-keys')).status, 403);
});

test('sensor ingest: auth, auto-register, threshold alert, auto request, auto-resolve', async () => {
  const noKey = await client().post('/api/v1/ingest', { sensor: 'BIN-1', value: 10 });
  assert.equal(noKey.status, 401);
  const key = (await alpha.post('/api/org/api-keys', { name: 'gateway' })).body.key;
  const H = { 'x-api-key': key };
  const dev = client();

  const unknown = await dev.post('/api/v1/ingest', { sensor: 'BIN-1', value: 10 }, H);
  assert.equal(unknown.status, 400);

  const reg = await dev.post('/api/v1/ingest', { readings: [{ sensor: 'BIN-1', kind: 'bin_fill', value: 40, lat: 1, lng: 2 }] }, H);
  assert.equal(reg.status, 202);
  assert.equal(reg.body.accepted, 1);

  const breach = await dev.post('/api/v1/ingest', { sensor: 'BIN-1', value: 97 }, H);
  assert.equal(breach.body.results[0].alert, 'opened');
  assert.equal(breach.body.results[0].severity, 'critical');
  const alerts = (await alpha.get('/api/alerts')).body;
  assert.equal(alerts.length, 1);
  assert.ok(alerts[0].request_id, 'bin breach should auto-raise a waste request');
  const sensors = (await alpha.get('/api/sensors?kind=bin_fill')).body;
  assert.equal(sensors[0].open_request_id, alerts[0].request_id);

  // Still high: no duplicate alert
  const again = await dev.post('/api/v1/ingest', { sensor: 'BIN-1', value: 96 }, H);
  assert.equal(again.body.results[0].alert, null);
  assert.equal((await alpha.get('/api/alerts')).body.length, 1);

  const ok = await dev.post('/api/v1/ingest', { sensor: 'BIN-1', value: 5 }, H);
  assert.equal(ok.body.results[0].alert, 'resolved');
  assert.equal((await alpha.get('/api/alerts')).body.length, 0);

  // Another tenant's key cannot write to this sensor
  const betaKey = (await beta.post('/api/org/api-keys', { name: 'b' })).body.key;
  const cross = await dev.post('/api/v1/ingest', { sensor: 'BIN-1', value: 99 }, { 'x-api-key': betaKey });
  assert.equal(cross.body.accepted, 0);

  // Revoked keys stop working
  const keys = (await alpha.get('/api/org/api-keys')).body;
  await alpha.del(`/api/org/api-keys/${keys[0].id}`);
  assert.equal((await dev.post('/api/v1/ingest', { sensor: 'BIN-1', value: 1 }, H)).status, 401);
});

test('readings endpoint returns raw and bucketed series', async () => {
  const s = (await alpha.get('/api/sensors')).body[0];
  const raw = await alpha.get(`/api/sensors/${s.id}/readings?hours=1`);
  assert.equal(raw.body.length, 4);
  const bucketed = await alpha.get(`/api/sensors/${s.id}/readings?hours=1&bucket=60`);
  assert.ok(bucketed.body.length >= 1 && bucketed.body.length <= 2);
  assert.ok('max' in bucketed.body[0]);
});

test('public portal: submit and track without exposing personal data', async () => {
  const slug = (await alpha.get('/api/auth/me')).body.org.slug;
  const pub = client();
  const info = await pub.get(`/api/public/${slug}`);
  assert.equal(info.status, 200);
  const sub = await pub.post(`/api/public/${slug}/requests`, { category: 'streetlight', title: 'Light out on 5th', reporter_name: 'Jane', reporter_contact: '0800000000' });
  assert.equal(sub.status, 201);
  const track = await pub.get(`/api/public/${slug}/requests/${sub.body.ref.toLowerCase()}`);
  assert.equal(track.status, 200);
  assert.equal(track.body.status, 'new');
  assert.equal(track.body.reporter_contact, undefined);
  assert.equal(track.body.reporter_name, undefined);
  // honeypot
  assert.equal((await pub.post(`/api/public/${slug}/requests`, { category: 'other', title: 'spam spam', website: 'x' })).status, 400);
  // disabled portal
  await alpha.patch('/api/org', { public_reporting: false });
  assert.equal((await pub.get(`/api/public/${slug}`)).status, 404);
  await alpha.patch('/api/org', { public_reporting: true });
});

test('dashboard summary aggregates', async () => {
  const s = await alpha.get('/api/dashboard/summary');
  assert.equal(s.status, 200);
  assert.equal(s.body.trend.length, 14);
  assert.ok(s.body.requests.open >= 2);
  assert.equal(s.body.zones.length, 5);
  const m = await alpha.get('/api/dashboard/map');
  assert.ok(Array.isArray(m.body.sensors));
});

test('plan limits are enforced', async () => {
  // Trial allows 5 users; alpha has 3.
  await alpha.post('/api/org/users', { name: 'U4', email: 'u4@alpha.test' });
  await alpha.post('/api/org/users', { name: 'U5', email: 'u5@alpha.test' });
  const over = await alpha.post('/api/org/users', { name: 'U6', email: 'u6@alpha.test' });
  assert.equal(over.status, 402);
});

test('CSV export neutralises formula injection', async () => {
  await alpha.post('/api/requests', { category: 'other', title: '=HYPERLINK("http://evil")' });
  const r = await alpha.get('/api/requests/export.csv?status=');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.ok(r.body.includes(`"'=HYPERLINK(""http://evil"")"`));
});

test('cross-origin state-changing requests are blocked', async () => {
  const r = await alpha.post('/api/requests', { category: 'other', title: 'csrf' }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});

test('security headers are set', async () => {
  const r = await client().get('/healthz');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
});

test('password change signs out other sessions', async () => {
  const other = client();
  await other.post('/api/auth/login', { email: 'admin@beta.test', password: 'password123' });
  const r = await beta.post('/api/auth/password', { current_password: 'password123', new_password: 'newpassword456' });
  assert.equal(r.status, 200);
  assert.equal((await other.get('/api/auth/me')).status, 401);
  assert.equal((await beta.get('/api/auth/me')).status, 200);
});

test('seeder builds the demo city; public-demo mode protects it', async () => {
  const config = require('../server/config');
  const { seed } = require('../server/seed');
  await seed({ quiet: true });
  const demo = client();
  assert.equal((await demo.post('/api/auth/login', { email: 'demo@urbanpulse.local', password: 'demo1234' })).status, 200);
  const summary = await demo.get('/api/dashboard/summary');
  assert.ok(summary.body.requests.open > 0);
  assert.equal(summary.body.sensors.total, 55);
  assert.equal((await client().get('/api/config')).body.demo, true);

  config.seedDemo = true;
  try {
    assert.equal((await demo.post('/api/auth/password', { current_password: 'demo1234', new_password: 'hijacked123' })).status, 403);
    assert.equal((await demo.post('/api/org/users', { name: 'X', email: 'x@demo.test' })).status, 403);
    assert.equal((await demo.patch('/api/org', { name: 'Defaced' })).status, 403);
    const anyReq = (await demo.get('/api/requests?limit=1')).body.rows[0];
    assert.equal((await demo.del(`/api/requests/${anyReq.id}`)).status, 403);
    // Normal work is still allowed in the demo
    assert.equal((await demo.patch(`/api/requests/${anyReq.id}`, { note: 'Visitor comment' })).status, 200);
    // Other tenants are unaffected
    assert.equal((await alpha.patch('/api/org', { name: 'Alpha City' })).status, 200);
  } finally {
    config.seedDemo = false;
  }
});

test('landing page at /, app at /app, config exposes CTA flags', async () => {
  const landing = await fetch(base + '/');
  assert.equal(landing.status, 200);
  assert.match(await landing.text(), /See your whole city/);
  const app = await fetch(base + '/app');
  assert.equal(app.status, 200);
  assert.match(await app.text(), /js\/app\.js/);
  const cfg = (await client().get('/api/config')).body;
  assert.equal(cfg.signedIn, false);
  assert.ok('contact' in cfg);
  assert.equal((await alpha.get('/api/config')).body.signedIn, true);
});

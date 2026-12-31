'use strict';
/**
 * Creates (or recreates) a fully-populated demo organization for sales demos and evaluation.
 *   npm run seed
 * Only the "demo-city" org is touched; other customers' data is left alone.
 * Bulk inserts are batched so seeding a remote (Turso) database takes seconds, not minutes.
 */
const db = require('./db');
const { hashPassword, randomToken, sha256 } = require('./lib/security');
const { ingestReading } = require('./lib/services');
const { SENSOR_KINDS, REQUEST_CATEGORIES, SLA_HOURS } = require('./lib/domain');

const SLUG = 'demo-city';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'demo1234';

// Deterministic PRNG so demos look the same every time.
let rs = 42;
const rnd = () => ((rs = (rs * 16807) % 2147483647) - 1) / 2147483646;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const jitter = (n) => (rnd() - 0.5) * n;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const ZONES = [
  { name: 'Central Business District', lat: 9.0579, lng: 7.4951 },
  { name: 'Garki', lat: 9.0333, lng: 7.4833 },
  { name: 'Wuse', lat: 9.0700, lng: 7.4750 },
  { name: 'Maitama', lat: 9.0880, lng: 7.4960 },
  { name: 'Gwarinpa', lat: 9.1100, lng: 7.4100 },
];

const ROADS = ['Ahmadu Bello Way', 'Shehu Shagari Way', 'Herbert Macaulay Way', 'Independence Avenue', 'Ladoke Akintola Blvd', 'Aminu Kano Crescent', 'Constitution Avenue', 'Gimbiya Street'];

function trafficAt(date, zoneBias) {
  const h = date.getUTCHours() + 1 + date.getUTCMinutes() / 60; // WAT = UTC+1
  const weekend = [0, 6].includes(date.getUTCDay());
  const peak = (c, w) => Math.exp(-((h - c) ** 2) / (2 * w * w));
  const base = 18 + (weekend ? 20 * peak(13, 3) : 62 * peak(8, 1.3) + 55 * peak(17.5, 1.6) + 20 * peak(13, 2));
  return clamp(Math.round((base + zoneBias + jitter(10)) * 10) / 10, 2, 100);
}

/** Run statements in batches of `size` (each batch is one atomic round trip). */
async function batched(stmts, size = 40) {
  for (let i = 0; i < stmts.length; i += size) await db.batch(stmts.slice(i, i + size));
}

/** Multi-row INSERT statements: rows → [[sql, ...args], ...] with `per` rows each. */
function multiInsert(head, cols, rows, per = 200) {
  const out = [];
  const ph = `(${cols.map(() => '?').join(',')})`;
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    out.push([`${head} VALUES ${chunk.map(() => ph).join(',')}`, ...chunk.flat()]);
  }
  return out;
}

async function seed({ quiet = false } = {}) {
  rs = 42;
  const existing = await db.get('SELECT id FROM organizations WHERE slug = ?', SLUG);
  if (existing) {
    await db.batch([
      ['DELETE FROM readings WHERE org_id = ?', existing.id],
      ['DELETE FROM audit_log WHERE org_id = ?', existing.id],
      ['DELETE FROM organizations WHERE id = ?', existing.id],
    ]);
  }

  const now = Date.now();
  const iso = (t) => new Date(t).toISOString();

  const orgId = (await db.run(`INSERT INTO organizations (name, slug, type, plan, center_lat, center_lng)
    VALUES (?,?,?,?,?,?)`, 'Demo City Authority', SLUG, 'city', 'growth', 9.0765, 7.4686)).lastInsertRowid;

  // ---- Users, API key, zones
  const pw = hashPassword(DEMO_PASSWORD);
  const people = [
    ['Amina Bello', 'demo@urbanpulse.local', 'admin'],
    ['Chidi Okafor', 'operator@urbanpulse.local', 'operator'],
    ['Tunde Adeyemi', 'field@urbanpulse.local', 'operator'],
    ['Grace Musa', 'viewer@urbanpulse.local', 'viewer'],
  ];
  await db.batch(people.flatMap(([name, email, role]) => [
    ['DELETE FROM users WHERE email = ?', email],
    ['INSERT INTO users (org_id, email, name, password_hash, role) VALUES (?,?,?,?,?)', orgId, email, name, pw, role],
  ]));
  const users = (await db.all('SELECT id FROM users WHERE org_id = ? ORDER BY id', orgId)).map((u) => u.id);
  const operators = users.slice(0, 3);

  const apiKey = `up_${randomToken(24)}`;
  await db.run('INSERT INTO api_keys (org_id, name, prefix, key_hash) VALUES (?,?,?,?)',
    orgId, 'Demo sensor gateway', apiKey.slice(0, 10), sha256(apiKey));

  await db.batch(ZONES.map((z) => ['INSERT INTO zones (org_id, name, lat, lng) VALUES (?,?,?,?)', orgId, z.name, z.lat, z.lng]));
  const zoneIds = new Map((await db.all('SELECT id, name FROM zones WHERE org_id = ?', orgId)).map((z) => [z.name, z.id]));
  const zones = ZONES.map((z) => ({ ...z, id: zoneIds.get(z.name) }));
  const near = (z, spread = 0.018) => [z.lat + jitter(spread), z.lng + jitter(spread)];

  // ---- Assets (generated in memory, inserted in bulk, ids read back by name)
  const assetRows = [];
  const plan = [['road', 3], ['streetlight', 4], ['traffic_signal', 2], ['drainage', 2], ['bin_site', 2], ['water_main', 1], ['substation', 1], ['bridge', 0.4], ['building', 1]];
  for (const z of zones) {
    const short = z.name.split(' ')[0];
    for (const [type, n] of plan) {
      const count = n < 1 ? (rnd() < n ? 1 : 0) : n;
      for (let i = 0; i < count; i++) {
        const status = rnd() < 0.78 ? 'operational' : pick(['degraded', 'degraded', 'down', 'maintenance']);
        const label = {
          road: `${pick(ROADS)} segment ${i + 1} (${short})`, streetlight: `Streetlight cluster ${short}-${i + 1}`,
          traffic_signal: `Junction signal ${short} #${i + 1}`, drainage: `Storm drain ${short}-${i + 1}`,
          bin_site: `Bin site ${short} ${String.fromCharCode(65 + i)}`, water_main: `Water main ${z.name}`,
          substation: `Substation ${z.name}`, bridge: `${z.name} overpass`, building: `${z.name} civic centre`,
        }[type];
        const [lat, lng] = near(z);
        const installed = iso(now - (2 + rnd() * 18) * 365 * 86400e3).slice(0, 10);
        const inspected = iso(now - rnd() * 300 * 86400e3).slice(0, 10);
        assetRows.push([orgId, z.id, label, type, status, lat, lng, installed, inspected]);
      }
    }
  }
  await batched(multiInsert('INSERT INTO assets (org_id, zone_id, name, type, status, lat, lng, installed_on, last_inspected_on)',
    Array(9).fill(0), assetRows, 100));
  const assetList = await db.all('SELECT id, zone_id, type, lat, lng FROM assets WHERE org_id = ? ORDER BY id', orgId);
  const assets = assetList.map((a) => ({ ...a, zone: zones.find((z) => z.id === a.zone_id) }));

  // ---- Sensors + 7 days of readings at 15-minute intervals
  const layout = { traffic_flow: 3, bin_fill: 4, air_quality: 1, water_pressure: 1, water_level: 1, power_load: 1 };
  const prefix = { traffic_flow: 'TRF', bin_fill: 'BIN', air_quality: 'AIR', water_pressure: 'WPR', water_level: 'DRN', power_load: 'PWR' };
  const assetFor = { traffic_flow: 'traffic_signal', bin_fill: 'bin_site', water_pressure: 'water_main', water_level: 'drainage', power_load: 'substation' };
  const counters = {};
  const STEP = 15 * 60e3;
  const start = now - 7 * 86400e3;
  const sensorDefs = [];

  zones.forEach((z, zi) => {
    const zoneBias = [12, 4, 8, -6, -2][zi];
    for (const [kind, n] of Object.entries(layout)) {
      for (let i = 0; i < n; i++) {
        counters[kind] = (counters[kind] || 0) + 1;
        const ext = `${prefix[kind]}-${String(counters[kind]).padStart(3, '0')}`;
        const k = SENSOR_KINDS[kind];
        const linked = assets.filter((a) => a.zone_id === z.id && a.type === assetFor[kind]);
        const asset = linked.length ? linked[i % linked.length] : null;
        const [lat, lng] = asset ? [asset.lat + jitter(0.002), asset.lng + jitter(0.002)] : near(z);
        const name = {
          traffic_flow: `${pick(ROADS)} — ${z.name.split(' ')[0]}`, bin_fill: `Smart bin ${z.name.split(' ')[0]} ${i + 1}`,
          air_quality: `Air monitor ${z.name}`, water_pressure: `Pressure node ${z.name}`,
          water_level: `Drain level ${z.name}`, power_load: `Feeder load ${z.name}`,
        }[kind];
        // A couple of sensors go quiet so the "offline" state is visible.
        const offline = (kind === 'air_quality' && zi === 4) || (kind === 'bin_fill' && zi === 2 && i === 3);
        const end = offline ? now - 5 * 3600e3 : now - STEP;
        let fill = rnd() * 40;
        const fillRate = 0.35 + rnd() * 0.6;
        const values = [];
        for (let t = start; t <= end; t += STEP) {
          const dt = new Date(t);
          let v;
          switch (kind) {
            case 'traffic_flow': v = trafficAt(dt, zoneBias + i * 3); break;
            case 'bin_fill':
              fill += fillRate * (1 + jitter(0.6));
              if (fill > 92 || (dt.getUTCHours() === 6 && dt.getUTCMinutes() === 0 && fill > 55 && rnd() < 0.7)) fill = rnd() * 6;
              v = Math.round(clamp(fill, 0, 100) * 10) / 10; break;
            case 'air_quality': v = Math.round(clamp(60 + trafficAt(dt, zoneBias) * 0.7 + jitter(20), 15, 300)); break;
            case 'water_pressure': v = Math.round(clamp(3.4 + Math.sin(t / 86400e3 * 2 * Math.PI) * 0.8 + jitter(0.4), 0.5, 7) * 100) / 100; break;
            case 'water_level': v = Math.round(clamp(22 + jitter(12) + (zi === 1 ? 25 : 0), 0, 120)); break;
            default: v = Math.round(clamp(55 + trafficAt(dt, 0) * 0.35 + jitter(8), 10, 100));
          }
          values.push([v, iso(t)]);
        }
        const last = values[values.length - 1];
        sensorDefs.push({ ext, kind, zi, zone: z, values,
          row: [orgId, z.id, asset ? asset.id : null, ext, name, kind, k.unit, lat, lng, k.low, k.high, last[0], last[1]] });
      }
    }
  });

  await batched(multiInsert(`INSERT INTO sensors (org_id, zone_id, asset_id, external_id, name, kind, unit, lat, lng,
    threshold_low, threshold_high, last_value, last_seen_at)`, Array(13).fill(0), sensorDefs.map((s) => s.row), 60));
  const sensorIds = new Map((await db.all('SELECT id, external_id FROM sensors WHERE org_id = ?', orgId)).map((s) => [s.external_id, s.id]));
  const readingRows = sensorDefs.flatMap((s) => s.values.map(([v, t]) => [orgId, sensorIds.get(s.ext), v, t]));
  await batched(multiInsert('INSERT INTO readings (org_id, sensor_id, value, recorded_at)', [0, 0, 0, 0], readingRows, 500), 10);

  // Push one "current" reading through the alert engine for live alerts and auto-requests.
  const sensors = await db.all('SELECT * FROM sensors WHERE org_id = ? ORDER BY id', orgId);
  for (const s of sensors) {
    if (s.last_seen_at < iso(now - 3600e3)) continue;
    let v = s.last_value;
    if (s.kind === 'bin_fill' && rnd() < 0.3) v = 84 + Math.round(rnd() * 14);
    if (s.kind === 'traffic_flow' && rnd() < 0.2) v = 88 + Math.round(rnd() * 10);
    if (s.kind === 'water_level' && s.zone_id === zones[1].id) v = 82;
    await ingestReading(s, v, iso(now - 60e3));
  }
  await db.run(`INSERT INTO alerts (org_id, sensor_id, kind, severity, message, created_at)
    SELECT org_id, id, 'offline', 'warning', name || ' (' || external_id || ') has stopped reporting', ?
    FROM sensors WHERE org_id = ? AND last_seen_at < ?`, iso(now - 4 * 3600e3), orgId, iso(now - 3600e3));

  // ---- 30 days of service requests (refs continue after any sensor-raised ones)
  const titles = {
    pothole: ['Large pothole near junction', 'Road surface collapsed', 'Cracked asphalt causing slowdowns'],
    waste: ['Overflowing refuse bin', 'Missed collection on street', 'Illegal dumping at roadside'],
    streetlight: ['Streetlights out along road', 'Flickering streetlight', 'Damaged lamp post'],
    drainage: ['Blocked gutter — flooding after rain', 'Open drain cover', 'Stagnant water in drainage'],
    water: ['No water supply since morning', 'Burst pipe leaking on road', 'Low water pressure'],
    traffic: ['Traffic light not working', 'Severe congestion at roundabout', 'Faded road markings'],
    power: ['Power outage on street', 'Exposed cables at transformer'],
    other: ['Fallen tree blocking walkway', 'Damaged signage'],
  };
  const weights = { pothole: 5, waste: 6, streetlight: 4, drainage: 3, water: 3, traffic: 3, power: 2, other: 1 };
  const bag = Object.keys(REQUEST_CATEGORIES).flatMap((c) => Array(weights[c]).fill(c));
  const names = ['Ibrahim S.', 'Ngozi E.', 'Kemi A.', 'Musa D.', 'Fatima Y.', 'Emeka N.', 'Bola O.', null];
  const assetTypeFor = { streetlight: 'streetlight', pothole: 'road', drainage: 'drainage', water: 'water_main', traffic: 'traffic_signal', waste: 'bin_site', power: 'substation' };
  let n = (await db.get('SELECT COUNT(*) AS n FROM service_requests WHERE org_id = ?', orgId)).n;
  const reqRows = [];
  const events = [];
  for (let i = 0; i < 180; i++) {
    const created = now - Math.pow(rnd(), 1.3) * 30 * 86400e3;
    const cat = pick(bag);
    const z = pick(zones);
    const [lat, lng] = near(z);
    const priority = pick(['low', 'medium', 'medium', 'medium', 'high', 'high', 'urgent']);
    const source = pick(['citizen', 'citizen', 'citizen', 'staff', 'staff', 'api']);
    const related = assets.filter((a) => a.zone_id === z.id && assetTypeFor[cat] === a.type);
    const ref = `SR-${String(++n).padStart(5, '0')}`;
    const sla = SLA_HOURS[priority] * 3600e3;
    const resolveIn = sla * (rnd() < 0.82 ? 0.15 + rnd() * 0.8 : 1.1 + rnd() * 1.5);
    const assignee = pick(operators);
    const staffUser = source === 'staff' ? pick(operators) : null;
    let status, assigneeId = null, resolvedAt = null, updated = iso(created);
    events.push([ref, staffUser, 'created', `Request created via ${source}`, iso(created)]);
    if (created + resolveIn < now && rnd() < 0.93) {
      resolvedAt = updated = iso(created + resolveIn);
      status = rnd() < 0.6 ? 'closed' : 'resolved';
      assigneeId = assignee;
      events.push([ref, assignee, 'assigned', 'Assigned to field team', iso(created + resolveIn * 0.2)]);
      events.push([ref, assignee, 'status', 'Status changed from new to in progress', iso(created + resolveIn * 0.3)]);
      events.push([ref, assignee, 'status', 'Status changed from in progress to resolved', resolvedAt]);
    } else {
      status = pick(['new', 'triaged', 'in_progress', 'in_progress']);
      if (status !== 'new') {
        assigneeId = assignee;
        events.push([ref, assignee, 'status', `Status changed from new to ${status.replace('_', ' ')}`, iso(created + 3600e3)]);
      }
    }
    reqRows.push([orgId, ref, cat, pick(titles[cat]), 'Reported issue requires inspection and repair.', priority, status, source,
      z.id, related.length ? pick(related).id : null, lat, lng, `${pick(ROADS)}, ${z.name}`,
      source === 'citizen' ? pick(names) : null, assigneeId, iso(created + sla), iso(created), updated, resolvedAt]);
  }
  await batched(multiInsert(`INSERT INTO service_requests (org_id, ref, category, title, description, priority, status, source,
    zone_id, asset_id, lat, lng, address, reporter_name, assignee_id, sla_due_at, created_at, updated_at, resolved_at)`,
  Array(19).fill(0), reqRows, 50));
  const reqIds = new Map((await db.all('SELECT id, ref FROM service_requests WHERE org_id = ?', orgId)).map((r) => [r.ref, r.id]));
  await batched(multiInsert('INSERT INTO request_events (request_id, user_id, type, body, created_at)', Array(5).fill(0),
    events.map(([ref, ...rest]) => [reqIds.get(ref), ...rest]), 150));

  if (!quiet) {
    const { s } = await db.get('SELECT COUNT(*) AS s FROM sensors WHERE org_id = ?', orgId);
    console.log(`
Demo organization ready: "Demo City Authority" (${s} sensors, ${readingRows.length.toLocaleString()} readings)

  Sign in:   demo@urbanpulse.local / ${DEMO_PASSWORD}   (admin)
             operator@urbanpulse.local / ${DEMO_PASSWORD} (operator)
             viewer@urbanpulse.local / ${DEMO_PASSWORD}   (viewer)
  Citizen portal:  /report/${SLUG}
  Gateway API key: ${apiKey}

  Stream live data:  UP_API_KEY=${apiKey} npm run simulate
`);
  }
  return { apiKey };
}

if (require.main === module) {
  db.open().then(() => seed()).then(() => db.close()).catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { seed };

'use strict';
/**
 * Creates (or recreates) a fully-populated demo organization for sales demos and evaluation.
 *   npm run seed
 * Only the "demo-city" org is touched; other customers' data is left alone.
 */
const db = require('./db');
const { hashPassword, randomToken, sha256 } = require('./lib/security');
const { createRequest, ingestReading } = require('./lib/services');
const { SENSOR_KINDS, REQUEST_CATEGORIES, PRIORITIES, SLA_HOURS } = require('./lib/domain');

const SLUG = 'demo-city';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'demo1234';

// Deterministic PRNG so demos look the same every time.
let seed = 42;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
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

function run() {
  db.open();
  const d = db.get();
  const existing = d.prepare('SELECT id FROM organizations WHERE slug = ?').get(SLUG);
  if (existing) {
    d.prepare('DELETE FROM readings WHERE org_id = ?').run(existing.id);
    d.prepare('DELETE FROM audit_log WHERE org_id = ?').run(existing.id);
    d.prepare('DELETE FROM organizations WHERE id = ?').run(existing.id);
  }

  const now = Date.now();
  const iso = (t) => new Date(t).toISOString();
  let apiKey;

  db.tx(() => {
    const orgId = Number(d.prepare(`INSERT INTO organizations (name, slug, type, plan, center_lat, center_lng)
      VALUES (?,?,?,?,?,?)`).run('Demo City Authority', SLUG, 'city', 'growth', 9.0765, 7.4686).lastInsertRowid);

    const users = [
      ['Amina Bello', 'demo@urbanpulse.local', 'admin'],
      ['Chidi Okafor', 'operator@urbanpulse.local', 'operator'],
      ['Tunde Adeyemi', 'field@urbanpulse.local', 'operator'],
      ['Grace Musa', 'viewer@urbanpulse.local', 'viewer'],
    ].map(([name, email, role]) => {
      d.prepare('DELETE FROM users WHERE email = ?').run(email);
      return Number(d.prepare('INSERT INTO users (org_id, email, name, password_hash, role) VALUES (?,?,?,?,?)')
        .run(orgId, email, name, hashPassword(DEMO_PASSWORD), role).lastInsertRowid);
    });
    const operators = users.slice(0, 3);

    apiKey = `up_${randomToken(24)}`;
    d.prepare('INSERT INTO api_keys (org_id, name, prefix, key_hash) VALUES (?,?,?,?)')
      .run(orgId, 'Demo sensor gateway', apiKey.slice(0, 10), sha256(apiKey));

    const zones = ZONES.map((z) => ({ ...z, id: Number(d.prepare('INSERT INTO zones (org_id, name, lat, lng) VALUES (?,?,?,?)')
      .run(orgId, z.name, z.lat, z.lng).lastInsertRowid) }));
    const near = (z, spread = 0.018) => [z.lat + jitter(spread), z.lng + jitter(spread)];

    // ---- Assets
    const assetIns = d.prepare(`INSERT INTO assets (org_id, zone_id, name, type, status, lat, lng, installed_on, last_inspected_on)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    const assets = [];
    const plan = [['road', 3], ['streetlight', 4], ['traffic_signal', 2], ['drainage', 2], ['bin_site', 2], ['water_main', 1], ['substation', 1], ['bridge', 0.4], ['building', 1]];
    for (const z of zones) {
      for (const [type, n] of plan) {
        const count = n < 1 ? (rnd() < n ? 1 : 0) : n;
        for (let i = 0; i < count; i++) {
          const status = rnd() < 0.78 ? 'operational' : pick(['degraded', 'degraded', 'down', 'maintenance']);
          const label = {
            road: `${pick(ROADS)} segment ${i + 1}`, streetlight: `Streetlight cluster ${z.name.split(' ')[0]}-${i + 1}`,
            traffic_signal: `Junction signal ${z.name.split(' ')[0]} #${i + 1}`, drainage: `Storm drain ${z.name.split(' ')[0]}-${i + 1}`,
            bin_site: `Bin site ${z.name.split(' ')[0]} ${String.fromCharCode(65 + i)}`, water_main: `Water main ${z.name}`,
            substation: `Substation ${z.name}`, bridge: `${z.name} overpass`, building: `${z.name} civic centre`,
          }[type];
          const [lat, lng] = near(z);
          const installed = iso(now - (2 + rnd() * 18) * 365 * 86400e3).slice(0, 10);
          const inspected = iso(now - rnd() * 300 * 86400e3).slice(0, 10);
          const id = Number(assetIns.run(orgId, z.id, label, type, status, lat, lng, installed, inspected).lastInsertRowid);
          assets.push({ id, type, zone: z, lat, lng });
        }
      }
    }

    // ---- Sensors + 7 days of readings (15-minute interval)
    const sensorIns = d.prepare(`INSERT INTO sensors (org_id, zone_id, asset_id, external_id, name, kind, unit, lat, lng, threshold_low, threshold_high)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    const readIns = d.prepare('INSERT INTO readings (org_id, sensor_id, value, recorded_at) VALUES (?,?,?,?)');
    const layout = { traffic_flow: 3, bin_fill: 4, air_quality: 1, water_pressure: 1, water_level: 1, power_load: 1 };
    const prefix = { traffic_flow: 'TRF', bin_fill: 'BIN', air_quality: 'AIR', water_pressure: 'WPR', water_level: 'DRN', power_load: 'PWR' };
    const assetFor = { traffic_flow: 'traffic_signal', bin_fill: 'bin_site', water_pressure: 'water_main', water_level: 'drainage', power_load: 'substation' };
    const counters = {};
    const STEP = 15 * 60e3;
    const start = now - 7 * 86400e3;
    const sensors = [];

    zones.forEach((z, zi) => {
      const zoneBias = [12, 4, 8, -6, -2][zi];
      for (const [kind, n] of Object.entries(layout)) {
        for (let i = 0; i < n; i++) {
          counters[kind] = (counters[kind] || 0) + 1;
          const ext = `${prefix[kind]}-${String(counters[kind]).padStart(3, '0')}`;
          const k = SENSOR_KINDS[kind];
          const linked = assets.filter((a) => a.zone.id === z.id && a.type === assetFor[kind]);
          const asset = linked.length ? linked[i % linked.length] : null;
          const [lat, lng] = asset ? [asset.lat + jitter(0.002), asset.lng + jitter(0.002)] : near(z);
          const name = {
            traffic_flow: `${pick(ROADS)} — ${z.name.split(' ')[0]}`, bin_fill: `Smart bin ${z.name.split(' ')[0]} ${i + 1}`,
            air_quality: `Air monitor ${z.name}`, water_pressure: `Pressure node ${z.name}`,
            water_level: `Drain level ${z.name}`, power_load: `Feeder load ${z.name}`,
          }[kind];
          const id = Number(sensorIns.run(orgId, z.id, asset ? asset.id : null, ext, name, kind, k.unit, lat, lng, k.low, k.high).lastInsertRowid);
          // A couple of sensors go quiet so the "offline" state is visible.
          const offline = (kind === 'air_quality' && zi === 4) || (kind === 'bin_fill' && zi === 2 && i === 3);
          const end = offline ? now - 5 * 3600e3 : now - STEP;
          let fill = rnd() * 40;
          const fillRate = 0.35 + rnd() * 0.6;
          let last;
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
              case 'power_load': v = Math.round(clamp(55 + trafficAt(dt, 0) * 0.35 + jitter(8), 10, 100)); break;
            }
            readIns.run(orgId, id, v, iso(t));
            last = { v, t };
          }
          d.prepare('UPDATE sensors SET last_value = ?, last_seen_at = ? WHERE id = ?').run(last.v, iso(last.t), id);
          sensors.push(d.prepare('SELECT * FROM sensors WHERE id = ?').get(id));
        }
      }
    });

    // Push one "current" reading through the alert engine for live alerts and auto-requests.
    for (const s of sensors) {
      if (s.last_seen_at < iso(now - 3600e3)) continue;
      let v = s.last_value;
      if (s.kind === 'bin_fill' && rnd() < 0.3) v = 84 + Math.round(rnd() * 14);
      if (s.kind === 'traffic_flow' && rnd() < 0.2) v = 88 + Math.round(rnd() * 10);
      if (s.kind === 'water_level' && s.zone_id === zones[1].id) v = 82;
      ingestReading(s, v, iso(now - 60e3));
    }
    d.prepare("INSERT INTO alerts (org_id, sensor_id, kind, severity, message, created_at) SELECT org_id, id, 'offline', 'warning', name || ' (' || external_id || ') has stopped reporting', ? FROM sensors WHERE org_id = ? AND last_seen_at < ?")
      .run(iso(now - 4 * 3600e3), orgId, iso(now - 3600e3));

    // ---- 30 days of service requests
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
    const cats = Object.keys(REQUEST_CATEGORIES);
    const weights = { pothole: 5, waste: 6, streetlight: 4, drainage: 3, water: 3, traffic: 3, power: 2, other: 1 };
    const bag = cats.flatMap((c) => Array(weights[c]).fill(c));
    const names = ['Ibrahim S.', 'Ngozi E.', 'Kemi A.', 'Musa D.', 'Fatima Y.', 'Emeka N.', 'Bola O.', null];
    const upd = d.prepare('UPDATE service_requests SET status = ?, assignee_id = ?, resolved_at = ?, updated_at = ? WHERE id = ?');
    const ev = d.prepare('INSERT INTO request_events (request_id, user_id, type, body, created_at) VALUES (?,?,?,?,?)');

    for (let i = 0; i < 180; i++) {
      const age = Math.pow(rnd(), 1.3) * 30 * 86400e3;
      const created = now - age;
      const cat = pick(bag);
      const z = pick(zones);
      const [lat, lng] = near(z);
      const priority = pick(['low', 'medium', 'medium', 'medium', 'high', 'high', 'urgent']);
      const source = pick(['citizen', 'citizen', 'citizen', 'staff', 'staff', 'api']);
      const relatedAsset = assets.filter((a) => a.zone.id === z.id && { streetlight: 'streetlight', pothole: 'road', drainage: 'drainage', water: 'water_main', traffic: 'traffic_signal', waste: 'bin_site', power: 'substation' }[cat] === a.type);
      const id = createRequest(orgId, {
        category: cat, title: `${pick(titles[cat])}`, description: 'Reported issue requires inspection and repair.',
        priority, zone_id: z.id, asset_id: relatedAsset.length ? pick(relatedAsset).id : null,
        lat, lng, address: `${pick(ROADS)}, ${z.name}`,
        reporter_name: source === 'citizen' ? pick(names) : null,
      }, { source, createdAt: iso(created), userId: source === 'staff' ? pick(operators) : null });

      // Lifecycle: older requests are more likely to be resolved; most beat SLA.
      const sla = SLA_HOURS[priority] * 3600e3;
      const resolveIn = sla * (rnd() < 0.82 ? 0.15 + rnd() * 0.8 : 1.1 + rnd() * 1.5);
      const assignee = pick(operators);
      if (created + resolveIn < now && rnd() < 0.93) {
        const at = iso(created + resolveIn);
        upd.run(rnd() < 0.6 ? 'closed' : 'resolved', assignee, at, at, id);
        ev.run(id, assignee, 'assigned', 'Assigned to field team', iso(created + resolveIn * 0.2));
        ev.run(id, assignee, 'status', 'Status changed from new to in progress', iso(created + resolveIn * 0.3));
        ev.run(id, assignee, 'status', 'Status changed from in progress to resolved', at);
      } else {
        const st = pick(['new', 'triaged', 'in_progress', 'in_progress']);
        upd.run(st, st === 'new' ? null : assignee, null, iso(created), id);
        if (st !== 'new') ev.run(id, assignee, 'status', `Status changed from new to ${st.replace('_', ' ')}`, iso(created + 3600e3));
      }
    }
    void PRIORITIES;
  });

  const sensorsN = d.prepare('SELECT COUNT(*) n FROM sensors s JOIN organizations o ON o.id = s.org_id WHERE o.slug = ?').get(SLUG).n;
  const readingsN = d.prepare('SELECT COUNT(*) n FROM readings r JOIN organizations o ON o.id = r.org_id WHERE o.slug = ?').get(SLUG).n;
  console.log(`
Demo organization ready: "Demo City Authority" (${sensorsN} sensors, ${readingsN.toLocaleString()} readings)

  Sign in:   demo@urbanpulse.local / ${DEMO_PASSWORD}   (admin)
             operator@urbanpulse.local / ${DEMO_PASSWORD} (operator)
             viewer@urbanpulse.local / ${DEMO_PASSWORD}   (viewer)
  Citizen portal:  /report/${SLUG}
  Gateway API key: ${apiKey}

  Stream live data:  UP_API_KEY=${apiKey} npm run simulate
`);
  db.close();
}

if (require.main === module) run();
module.exports = { run };

'use strict';
/** Core business operations shared by routes, the ingest API, the seeder and background jobs. */
const db = require('../db');
const config = require('../config');
const { PLANS, SLA_HOURS, SENSOR_KINDS, AUTO_REQUEST, REQUEST_CATEGORIES, OPEN_STATUSES } = require('./domain');
const { HttpError, nowIso } = require('./http');

/** `q` is the db module or a transaction handle from db.tx(). */
async function audit(orgId, userId, action, entity, entityId, meta, q = db) {
  await q.run(
    'INSERT INTO audit_log (org_id, user_id, action, entity, entity_id, meta) VALUES (?,?,?,?,?,?)',
    orgId, userId ?? null, action, entity, entityId ?? null, meta ? JSON.stringify(meta) : null,
  );
}

/** Throws 402 when an org is at its plan limit for a resource. */
async function assertWithinPlan(org, resource) {
  const plan = PLANS[org.plan] || PLANS.trial;
  const limit = plan[resource];
  if (org.plan === 'trial' && org.trial_ends_at && Date.parse(org.trial_ends_at) < Date.now()) {
    throw new HttpError(402, 'Your trial has ended. Upgrade your licence to keep adding data.');
  }
  if (limit == null) return;
  const table = { users: 'users', sensors: 'sensors', assets: 'assets' }[resource];
  const { n } = await db.get(`SELECT COUNT(*) AS n FROM ${table} WHERE org_id = ?`, org.id);
  if (n >= limit) {
    throw new HttpError(402, `Your ${plan.label} plan allows ${limit} ${resource}. Upgrade to add more.`);
  }
}

async function usage(org) {
  const row = await db.get(`SELECT
      (SELECT COUNT(*) FROM users WHERE org_id = ?) AS users,
      (SELECT COUNT(*) FROM sensors WHERE org_id = ?) AS sensors,
      (SELECT COUNT(*) FROM assets WHERE org_id = ?) AS assets`, org.id, org.id, org.id);
  const plan = PLANS[org.plan] || PLANS.trial;
  return {
    plan: org.plan,
    label: plan.label,
    trial_ends_at: org.plan === 'trial' ? org.trial_ends_at : null,
    users: { used: row.users, limit: plan.users },
    sensors: { used: row.sensors, limit: plan.sensors },
    assets: { used: row.assets, limit: plan.assets },
  };
}

/**
 * Create a service request. `data` is already validated. Runs in its own write transaction
 * unless a transaction handle is passed as `q`. Returns { id, ref }.
 */
async function createRequest(orgId, data, { userId = null, source = 'staff', createdAt, q } = {}) {
  if (!q) return db.tx((t) => createRequest(orgId, data, { userId, source, createdAt, q: t }));
  const created = createdAt || nowIso();
  const priority = data.priority || 'medium';
  const sla = new Date(Date.parse(created) + SLA_HOURS[priority] * 3600e3).toISOString();
  const row = await q.get("SELECT MAX(CAST(substr(ref, 4) AS INTEGER)) AS n FROM service_requests WHERE org_id = ?", orgId);
  const ref = `SR-${String((row.n || 0) + 1).padStart(5, '0')}`;
  const r = await q.run(`
    INSERT INTO service_requests
      (org_id, ref, category, title, description, priority, status, source, zone_id, asset_id, alert_id, sensor_id,
       lat, lng, address, reporter_name, reporter_contact, assignee_id, sla_due_at, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  orgId, ref, data.category, data.title, data.description || '', priority, 'new', source,
  data.zone_id ?? null, data.asset_id ?? null, data.alert_id ?? null, data.sensor_id ?? null,
  data.lat ?? null, data.lng ?? null, data.address ?? null,
  data.reporter_name ?? null, data.reporter_contact ?? null, data.assignee_id ?? null,
  sla, created, created);
  const id = r.lastInsertRowid;
  await q.run('INSERT INTO request_events (request_id, user_id, type, body, created_at) VALUES (?,?,?,?,?)',
    id, userId, 'created', `Request created via ${source}`, created);
  await audit(orgId, userId, 'create', 'service_request', id, { ref, source }, q);
  return { id, ref };
}

function severityFor(value, sensor) {
  const hi = sensor.threshold_high;
  const lo = sensor.threshold_low;
  if (hi != null && value > hi) {
    const over = (value - hi) / Math.max(Math.abs(hi), 1);
    return over > 0.15 ? 'critical' : over > 0.05 ? 'serious' : 'warning';
  }
  if (lo != null && value < lo) {
    const under = (lo - value) / Math.max(Math.abs(lo), 1);
    return under > 0.3 ? 'critical' : under > 0.1 ? 'serious' : 'warning';
  }
  return null;
}
const rank = (s) => ({ warning: 1, serious: 2, critical: 3 }[s] || 0);

/**
 * Store one reading and evaluate thresholds. Opens an alert on breach (one open alert per
 * sensor at a time), auto-raises a service request where configured, and auto-resolves the
 * alert once the value returns within range.
 */
async function ingestReading(sensor, value, recordedAt) {
  const at = recordedAt || nowIso();
  // Store the reading and move "last" forward in time (backfills must not overwrite newer state).
  const [, , openRs] = await db.batch([
    ['INSERT INTO readings (org_id, sensor_id, value, recorded_at) VALUES (?,?,?,?)', sensor.org_id, sensor.id, value, at],
    [`UPDATE sensors SET last_value = ?, last_seen_at = ?
      WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at <= ?)`, value, at, sensor.id, at],
    ["SELECT id, severity FROM alerts WHERE sensor_id = ? AND status != 'resolved' AND kind = 'threshold' ORDER BY id DESC LIMIT 1", sensor.id],
  ]);
  const open = openRs && openRs.rows && openRs.rows[0]
    ? { id: Number(openRs.rows[0][0]), severity: openRs.rows[0][1] } : null;
  const severity = severityFor(value, sensor);
  const meta = SENSOR_KINDS[sensor.kind] || { label: sensor.kind, unit: sensor.unit };

  if (severity && !open) {
    const dir = sensor.threshold_high != null && value > sensor.threshold_high ? 'above' : 'below';
    const limit = dir === 'above' ? sensor.threshold_high : sensor.threshold_low;
    const msg = `${sensor.name}: ${meta.label} ${value}${sensor.unit} is ${dir} the ${limit}${sensor.unit} threshold`;
    await db.tx(async (t) => {
      const a = await t.run(
        'INSERT INTO alerts (org_id, sensor_id, asset_id, kind, severity, message, created_at) VALUES (?,?,?,?,?,?,?)',
        sensor.org_id, sensor.id, sensor.asset_id, 'threshold', severity, msg, at);
      const category = AUTO_REQUEST[sensor.kind];
      if (category) {
        await createRequest(sensor.org_id, {
          category,
          title: `${REQUEST_CATEGORIES[category]} — ${sensor.name}`,
          description: `Raised automatically from sensor ${sensor.external_id}. ${msg}.`,
          priority: severity === 'critical' ? 'high' : 'medium',
          zone_id: sensor.zone_id, asset_id: sensor.asset_id, alert_id: a.lastInsertRowid, sensor_id: sensor.id,
          lat: sensor.lat, lng: sensor.lng,
        }, { source: 'sensor', createdAt: at, q: t });
      }
    });
    return { alert: 'opened', severity };
  }
  if (severity && open && rank(severity) > rank(open.severity)) {
    await db.run('UPDATE alerts SET severity = ? WHERE id = ?', severity, open.id);
    return { alert: 'escalated', severity };
  }
  if (!severity && open) {
    await db.run("UPDATE alerts SET status = 'resolved', resolved_at = ? WHERE id = ?", at, open.id);
    return { alert: 'resolved' };
  }
  return { alert: null };
}

/** Raise an "offline" alert for sensors that have stopped reporting; clear it when they return. */
async function checkOfflineSensors() {
  const cutoff = new Date(Date.now() - config.sensorOfflineMinutes * 60e3).toISOString();
  const stale = await db.all(`
    SELECT s.* FROM sensors s
    WHERE s.last_seen_at IS NOT NULL AND s.last_seen_at < ?
      AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.sensor_id = s.id AND a.kind = 'offline' AND a.status != 'resolved')`, cutoff);
  const stmts = stale.map((s) => [
    'INSERT INTO alerts (org_id, sensor_id, asset_id, kind, severity, message) VALUES (?,?,?,?,?,?)',
    s.org_id, s.id, s.asset_id, 'offline', 'warning', `${s.name} (${s.external_id}) has stopped reporting`]);
  stmts.push([`
    UPDATE alerts SET status = 'resolved', resolved_at = ?
    WHERE kind = 'offline' AND status != 'resolved'
      AND sensor_id IN (SELECT id FROM sensors WHERE last_seen_at >= ?)`, nowIso(), cutoff]);
  await db.batch(stmts);
  return stale.length;
}

async function pruneReadings() {
  const cutoff = new Date(Date.now() - config.readingRetentionDays * 86400e3).toISOString();
  return (await db.run('DELETE FROM readings WHERE recorded_at < ?', cutoff)).changes;
}

module.exports = {
  audit, assertWithinPlan, usage, createRequest, ingestReading, checkOfflineSensors, pruneReadings,
  OPEN_STATUSES,
};

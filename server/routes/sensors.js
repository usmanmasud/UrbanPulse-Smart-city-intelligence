'use strict';
const express = require('express');
const db = require('../db');
const config = require('../config');
const { requireRole, requireApiKey } = require('../lib/auth');
const { validate, h, notFound, bad, HttpError } = require('../lib/http');
const { audit, assertWithinPlan, ingestReading } = require('../lib/services');
const { SENSOR_KINDS } = require('../lib/domain');
const { rateLimit } = require('../lib/security');

const router = express.Router();

const offlineCutoff = () => new Date(Date.now() - config.sensorOfflineMinutes * 60e3).toISOString();

const BASE = `
  SELECT s.*, z.name AS zone_name, a.name AS asset_name,
    CASE WHEN s.last_seen_at IS NULL THEN 'pending' WHEN s.last_seen_at < ? THEN 'offline' ELSE 'online' END AS state,
    (SELECT severity FROM alerts al WHERE al.sensor_id = s.id AND al.status != 'resolved' ORDER BY al.id DESC LIMIT 1) AS alert_severity,
    (SELECT r.id FROM service_requests r WHERE r.sensor_id = s.id AND r.status IN ('new','triaged','in_progress') ORDER BY r.id DESC LIMIT 1) AS open_request_id,
    (SELECT r.ref FROM service_requests r WHERE r.sensor_id = s.id AND r.status IN ('new','triaged','in_progress') ORDER BY r.id DESC LIMIT 1) AS open_request_ref
  FROM sensors s LEFT JOIN zones z ON z.id = s.zone_id LEFT JOIN assets a ON a.id = s.asset_id`;

router.get('/', requireRole('viewer'), (req, res) => {
  const where = ['s.org_id = ?'];
  const args = [offlineCutoff(), req.org.id];
  if (req.query.kind) { where.push('s.kind = ?'); args.push(String(req.query.kind)); }
  if (req.query.zone_id) { where.push('s.zone_id = ?'); args.push(Number(req.query.zone_id)); }
  if (req.query.q) { where.push('(s.name LIKE ? OR s.external_id LIKE ?)'); const l = `%${String(req.query.q).slice(0, 100)}%`; args.push(l, l); }
  res.json(db.get().prepare(`${BASE} WHERE ${where.join(' AND ')} ORDER BY s.kind, s.name LIMIT 5000`).all(...args));
});

router.get('/:id', requireRole('viewer'), h((req, res) => {
  const s = db.get().prepare(`${BASE} WHERE s.id = ? AND s.org_id = ?`).get(offlineCutoff(), req.params.id, req.org.id);
  if (!s) throw notFound('Sensor');
  res.json(s);
}));

/** Readings, optionally bucketed: ?hours=24&bucket=60 (minutes). */
router.get('/:id/readings', requireRole('viewer'), h((req, res) => {
  const s = db.get().prepare('SELECT id FROM sensors WHERE id = ? AND org_id = ?').get(req.params.id, req.org.id);
  if (!s) throw notFound('Sensor');
  const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 24 * 90);
  const bucket = Math.min(Math.max(Number(req.query.bucket) || 0, 0), 1440);
  const since = new Date(Date.now() - hours * 3600e3).toISOString();
  if (!bucket) {
    return res.json(db.get().prepare(
      'SELECT value, recorded_at FROM readings WHERE sensor_id = ? AND recorded_at >= ? ORDER BY recorded_at LIMIT 10000'
    ).all(s.id, since));
  }
  const secs = bucket * 60;
  res.json(db.get().prepare(`
    SELECT ROUND(AVG(value), 2) AS value, MIN(value) AS min, MAX(value) AS max,
      strftime('%Y-%m-%dT%H:%M:%SZ', (CAST(strftime('%s', recorded_at) AS INTEGER) / ${secs}) * ${secs}, 'unixepoch') AS recorded_at
    FROM readings WHERE sensor_id = ? AND recorded_at >= ?
    GROUP BY 4 ORDER BY 4`).all(s.id, since));
}));

const SPEC = {
  external_id: { type: 'string', required: true, max: 80 },
  name: { type: 'string', required: true, max: 160 },
  kind: { type: 'string', required: true, enum: Object.keys(SENSOR_KINDS) },
  unit: { type: 'string', max: 16 },
  zone_id: { type: 'int' },
  asset_id: { type: 'int' },
  lat: { type: 'number', min: -90, max: 90 },
  lng: { type: 'number', min: -180, max: 180 },
  threshold_low: { type: 'number' },
  threshold_high: { type: 'number' },
};

function checkRefs(orgId, v) {
  const d = db.get();
  if (v.zone_id && !d.prepare('SELECT 1 FROM zones WHERE id = ? AND org_id = ?').get(v.zone_id, orgId)) throw bad('Unknown zone');
  if (v.asset_id && !d.prepare('SELECT 1 FROM assets WHERE id = ? AND org_id = ?').get(v.asset_id, orgId)) throw bad('Unknown asset');
}

router.post('/', requireRole('operator'), h((req, res) => {
  const v = validate(req.body, SPEC);
  checkRefs(req.org.id, v);
  assertWithinPlan(req.org, 'sensors');
  const k = SENSOR_KINDS[v.kind];
  // Thresholds: use the kind's defaults unless the caller set them explicitly (null clears).
  const lo = 'threshold_low' in (req.body || {}) ? v.threshold_low : k.low;
  const hi = 'threshold_high' in (req.body || {}) ? v.threshold_high : k.high;
  try {
    const r = db.get().prepare(`INSERT INTO sensors (org_id, zone_id, asset_id, external_id, name, kind, unit, lat, lng, threshold_low, threshold_high)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(req.org.id, v.zone_id ?? null, v.asset_id ?? null, v.external_id, v.name, v.kind,
      v.unit || k.unit, v.lat ?? null, v.lng ?? null, lo ?? null, hi ?? null);
    audit(req.org.id, req.user.id, 'create', 'sensor', Number(r.lastInsertRowid));
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'A sensor with that device ID already exists');
    throw e;
  }
}));

router.patch('/:id', requireRole('operator'), h((req, res) => {
  const v = validate(req.body, SPEC, { partial: true });
  checkRefs(req.org.id, v);
  const keys = Object.keys(v).filter((k) => !(v[k] === null && ['external_id', 'name', 'kind', 'unit'].includes(k)));
  if (!keys.length) return res.json({ ok: true });
  const r = db.get().prepare(`UPDATE sensors SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND org_id = ?`)
    .run(...keys.map((k) => v[k]), req.params.id, req.org.id);
  if (!r.changes) throw notFound('Sensor');
  audit(req.org.id, req.user.id, 'update', 'sensor', Number(req.params.id), v);
  res.json({ ok: true });
}));

router.delete('/:id', requireRole('admin'), h((req, res) => {
  const r = db.get().prepare('DELETE FROM sensors WHERE id = ? AND org_id = ?').run(req.params.id, req.org.id);
  if (!r.changes) throw notFound('Sensor');
  audit(req.org.id, req.user.id, 'delete', 'sensor', Number(req.params.id));
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Device ingest API — authenticated with an org API key (X-API-Key header).
//
// POST /api/v1/ingest
//   { "readings": [ { "sensor": "TRF-001", "value": 72.5, "recorded_at": "2026-01-01T10:00:00Z" }, ... ] }
//   or a single reading: { "sensor": "TRF-001", "value": 72.5 }
//
// Unknown device IDs can auto-register when "kind" (and optionally "name", "lat", "lng") is sent.
// ---------------------------------------------------------------------------
const ingest = express.Router();
ingest.use(rateLimit({ windowMs: 60e3, max: 600, key: (req) => req.get('x-api-key') || req.ip }));

ingest.post('/ingest', requireApiKey, h((req, res) => {
  const body = req.body || {};
  const list = Array.isArray(body.readings) ? body.readings : [body];
  if (!list.length || list.length > 1000) throw bad('Send between 1 and 1000 readings per request');
  const d = db.get();
  const results = [];
  db.tx(() => {
    for (const [i, r] of list.entries()) {
      const ext = r && String(r.sensor ?? r.sensor_id ?? r.external_id ?? '').trim();
      const value = Number(r && r.value);
      if (!ext || !Number.isFinite(value)) { results.push({ index: i, ok: false, error: 'sensor and numeric value are required' }); continue; }
      let at;
      if (r.recorded_at) {
        const t = Date.parse(r.recorded_at);
        if (Number.isNaN(t) || t > Date.now() + 5 * 60e3) { results.push({ index: i, ok: false, error: 'invalid recorded_at' }); continue; }
        at = new Date(t).toISOString();
      }
      let sensor = d.prepare('SELECT * FROM sensors WHERE org_id = ? AND external_id = ?').get(req.org.id, ext);
      if (!sensor && r.kind && SENSOR_KINDS[r.kind]) {
        try { assertWithinPlan(req.org, 'sensors'); } catch (e) { results.push({ index: i, ok: false, error: e.message }); continue; }
        const k = SENSOR_KINDS[r.kind];
        const lat = Number.isFinite(Number(r.lat)) ? Number(r.lat) : null;
        const lng = Number.isFinite(Number(r.lng)) ? Number(r.lng) : null;
        const ins = d.prepare(`INSERT INTO sensors (org_id, external_id, name, kind, unit, lat, lng, threshold_low, threshold_high)
          VALUES (?,?,?,?,?,?,?,?,?)`).run(req.org.id, ext, String(r.name || ext).slice(0, 160), r.kind, k.unit, lat, lng, k.low, k.high);
        sensor = d.prepare('SELECT * FROM sensors WHERE id = ?').get(Number(ins.lastInsertRowid));
      }
      if (!sensor) { results.push({ index: i, ok: false, error: `unknown sensor ${ext} (send "kind" to auto-register)` }); continue; }
      const out = ingestReading(sensor, value, at);
      results.push({ index: i, ok: true, sensor: ext, ...out });
    }
  });
  const accepted = results.filter((r) => r.ok).length;
  res.status(accepted ? 202 : 400).json({ accepted, rejected: results.length - accepted, results });
}));

/** Integrations can push service requests too (e.g. from a 311 call centre or chatbot). */
ingest.post('/requests', requireApiKey, h((req, res) => {
  const { SPEC: RSPEC } = require('./requests');
  const { createRequest } = require('../lib/services');
  // Integrations cannot reference internal ids; they send location/address instead.
  const spec = Object.fromEntries(Object.entries(RSPEC).filter(([k]) => !['assignee_id', 'asset_id', 'zone_id', 'sensor_id'].includes(k)));
  const v = validate(req.body, spec);
  const id = db.tx(() => createRequest(req.org.id, v, { source: 'api' }));
  const ref = db.get().prepare('SELECT ref FROM service_requests WHERE id = ?').get(id).ref;
  res.status(201).json({ id, ref });
}));

module.exports = { router, ingest };

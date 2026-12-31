'use strict';
const express = require('express');
const db = require('../db');
const { requireRole, blockInDemo } = require('../lib/auth');
const { validate, h, notFound, bad, nowIso, toCsv } = require('../lib/http');
const { audit, assertWithinPlan } = require('../lib/services');
const { ASSET_TYPES, ASSET_STATUSES } = require('../lib/domain');

const router = express.Router();

const SPEC = {
  name: { type: 'string', required: true, max: 160 },
  type: { type: 'string', required: true, enum: Object.keys(ASSET_TYPES) },
  status: { type: 'string', enum: ASSET_STATUSES, default: 'operational' },
  zone_id: { type: 'int' },
  lat: { type: 'number', min: -90, max: 90 },
  lng: { type: 'number', min: -180, max: 180 },
  installed_on: { type: 'iso' },
  last_inspected_on: { type: 'iso' },
  notes: { type: 'string', max: 4000 },
};

const BASE = `
  SELECT a.*, z.name AS zone_name,
    (SELECT COUNT(*) FROM service_requests r WHERE r.asset_id = a.id AND r.status IN ('new','triaged','in_progress')) AS open_requests,
    (SELECT COUNT(*) FROM sensors s WHERE s.asset_id = a.id) AS sensor_count
  FROM assets a LEFT JOIN zones z ON z.id = a.zone_id`;

function filter(req) {
  const where = ['a.org_id = ?'];
  const args = [req.org.id];
  if (req.query.type) { where.push('a.type = ?'); args.push(String(req.query.type)); }
  if (req.query.status) { where.push('a.status = ?'); args.push(String(req.query.status)); }
  if (req.query.zone_id) { where.push('a.zone_id = ?'); args.push(Number(req.query.zone_id)); }
  if (req.query.q) { where.push('a.name LIKE ?'); args.push(`%${String(req.query.q).slice(0, 100)}%`); }
  return { sql: where.join(' AND '), args };
}

router.get('/', requireRole('viewer'), h(async (req, res) => {
  const { sql, args } = filter(req);
  res.json(await db.all(`${BASE} WHERE ${sql} ORDER BY a.name LIMIT 5000`, ...args));
}));

router.get('/export.csv', requireRole('viewer'), h(async (req, res) => {
  const { sql, args } = filter(req);
  const rows = await db.all(`${BASE} WHERE ${sql} ORDER BY a.name`, ...args);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="assets.csv"');
  res.send(toCsv(rows, ['id', 'name', 'type', 'status', 'zone_name', 'lat', 'lng', 'installed_on', 'last_inspected_on', 'open_requests', 'sensor_count', 'notes']));
}));

router.get('/:id', requireRole('viewer'), h(async (req, res) => {
  const a = await db.get(`${BASE} WHERE a.id = ? AND a.org_id = ?`, req.params.id, req.org.id);
  if (!a) throw notFound('Asset');
  [a.requests, a.sensors] = await Promise.all([
    db.all('SELECT id, ref, title, status, priority, created_at FROM service_requests WHERE asset_id = ? ORDER BY id DESC LIMIT 20', a.id),
    db.all('SELECT id, name, kind, unit, last_value, last_seen_at FROM sensors WHERE asset_id = ?', a.id),
  ]);
  res.json(a);
}));

async function checkZone(orgId, zoneId) {
  if (zoneId && !(await db.get('SELECT 1 AS x FROM zones WHERE id = ? AND org_id = ?', zoneId, orgId))) throw bad('Unknown zone');
}

router.post('/', requireRole('operator'), h(async (req, res) => {
  const v = validate(req.body, SPEC);
  await checkZone(req.org.id, v.zone_id);
  await assertWithinPlan(req.org, 'assets');
  const r = await db.run(`INSERT INTO assets (org_id, zone_id, name, type, status, lat, lng, installed_on, last_inspected_on, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, req.org.id, v.zone_id ?? null, v.name, v.type, v.status, v.lat ?? null, v.lng ?? null,
  v.installed_on ?? null, v.last_inspected_on ?? null, v.notes ?? null);
  await audit(req.org.id, req.user.id, 'create', 'asset', r.lastInsertRowid);
  res.status(201).json({ id: r.lastInsertRowid });
}));

router.patch('/:id', requireRole('operator'), h(async (req, res) => {
  const v = validate(req.body, SPEC, { partial: true });
  await checkZone(req.org.id, v.zone_id);
  const keys = Object.keys(v).filter((k) => !(v[k] === null && ['name', 'type', 'status'].includes(k)));
  if (!keys.length) return res.json({ ok: true });
  const r = await db.run(`UPDATE assets SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND org_id = ?`,
    ...keys.map((k) => v[k]), nowIso(), req.params.id, req.org.id);
  if (!r.changes) throw notFound('Asset');
  await audit(req.org.id, req.user.id, 'update', 'asset', Number(req.params.id), v);
  res.json({ ok: true });
}));

router.delete('/:id', requireRole('admin'), blockInDemo, h(async (req, res) => {
  const r = await db.run('DELETE FROM assets WHERE id = ? AND org_id = ?', req.params.id, req.org.id);
  if (!r.changes) throw notFound('Asset');
  await audit(req.org.id, req.user.id, 'delete', 'asset', Number(req.params.id));
  res.json({ ok: true });
}));

module.exports = router;

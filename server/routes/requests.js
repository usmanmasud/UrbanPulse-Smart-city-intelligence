'use strict';
const express = require('express');
const db = require('../db');
const { requireRole, blockInDemo } = require('../lib/auth');
const { validate, h, notFound, bad, nowIso, toCsv } = require('../lib/http');
const { audit, createRequest } = require('../lib/services');
const { REQUEST_CATEGORIES, PRIORITIES, REQUEST_STATUSES, OPEN_STATUSES, SLA_HOURS } = require('../lib/domain');

const router = express.Router();

const BASE = `
  SELECT r.*, z.name AS zone_name, u.name AS assignee_name, a.name AS asset_name
  FROM service_requests r
  LEFT JOIN zones z ON z.id = r.zone_id
  LEFT JOIN users u ON u.id = r.assignee_id
  LEFT JOIN assets a ON a.id = r.asset_id`;

function decorate(r) {
  const open = OPEN_STATUSES.includes(r.status);
  r.overdue = open && Date.parse(r.sla_due_at) < Date.now();
  return r;
}

function buildFilter(req) {
  const where = ['r.org_id = ?'];
  const args = [req.org.id];
  const q = req.query;
  if (q.status === 'open') { where.push(`r.status IN (${OPEN_STATUSES.map(() => '?').join(',')})`); args.push(...OPEN_STATUSES); }
  else if (q.status && REQUEST_STATUSES.includes(q.status)) { where.push('r.status = ?'); args.push(q.status); }
  if (q.category && REQUEST_CATEGORIES[q.category]) { where.push('r.category = ?'); args.push(q.category); }
  if (q.priority && PRIORITIES.includes(q.priority)) { where.push('r.priority = ?'); args.push(q.priority); }
  if (q.source) { where.push('r.source = ?'); args.push(String(q.source)); }
  if (q.zone_id) { where.push('r.zone_id = ?'); args.push(Number(q.zone_id)); }
  if (q.assignee_id === 'me') { where.push('r.assignee_id = ?'); args.push(req.user.id); }
  else if (q.assignee_id === 'none') where.push('r.assignee_id IS NULL');
  else if (q.assignee_id) { where.push('r.assignee_id = ?'); args.push(Number(q.assignee_id)); }
  if (q.overdue === 'true') {
    where.push(`r.status IN (${OPEN_STATUSES.map(() => '?').join(',')}) AND r.sla_due_at < ?`);
    args.push(...OPEN_STATUSES, nowIso());
  }
  if (q.q) {
    where.push('(r.title LIKE ? OR r.ref LIKE ? OR r.description LIKE ? OR r.address LIKE ?)');
    const like = `%${String(q.q).slice(0, 100)}%`;
    args.push(like, like, like, like);
  }
  return { sql: where.join(' AND '), args };
}

router.get('/', requireRole('viewer'), h(async (req, res) => {
  const { sql, args } = buildFilter(req);
  const limit = Math.min(Number(req.query.limit) || 50, 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const sort = { newest: 'r.created_at DESC', oldest: 'r.created_at ASC', due: 'r.sla_due_at ASC', priority:
    "CASE r.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, r.sla_due_at ASC" }[req.query.sort] || 'r.created_at DESC';
  const [count, rows] = await Promise.all([
    db.get(`SELECT COUNT(*) AS n FROM service_requests r WHERE ${sql}`, ...args),
    db.all(`${BASE} WHERE ${sql} ORDER BY ${sort} LIMIT ? OFFSET ?`, ...args, limit, offset),
  ]);
  res.json({ total: count.n, rows: rows.map(decorate) });
}));

router.get('/export.csv', requireRole('viewer'), h(async (req, res) => {
  const { sql, args } = buildFilter(req);
  const rows = (await db.all(`${BASE} WHERE ${sql} ORDER BY r.created_at DESC LIMIT 50000`, ...args)).map(decorate);
  const cols = ['ref', 'title', 'category', 'priority', 'status', 'source', 'zone_name', 'asset_name', 'address',
    'assignee_name', 'reporter_name', 'created_at', 'sla_due_at', 'resolved_at', 'overdue', 'lat', 'lng'];
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="service-requests-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(toCsv(rows, cols));
}));

router.get('/:id', requireRole('viewer'), h(async (req, res) => {
  const r = await db.get(`${BASE} WHERE r.id = ? AND r.org_id = ?`, req.params.id, req.org.id);
  if (!r) throw notFound('Request');
  const events = await db.all(`
    SELECT e.*, u.name AS user_name FROM request_events e LEFT JOIN users u ON u.id = e.user_id
    WHERE e.request_id = ? ORDER BY e.id ASC`, r.id);
  res.json({ ...decorate(r), events });
}));

const SPEC = {
  category: { type: 'string', required: true, enum: Object.keys(REQUEST_CATEGORIES) },
  title: { type: 'string', required: true, max: 160 },
  description: { type: 'string', max: 4000 },
  priority: { type: 'string', enum: PRIORITIES, default: 'medium' },
  zone_id: { type: 'int' },
  asset_id: { type: 'int' },
  sensor_id: { type: 'int' },
  assignee_id: { type: 'int' },
  lat: { type: 'number', min: -90, max: 90 },
  lng: { type: 'number', min: -180, max: 180 },
  address: { type: 'string', max: 200 },
  reporter_name: { type: 'string', max: 120 },
  reporter_contact: { type: 'string', max: 120 },
};

/** Ensure referenced ids belong to this org (prevents cross-tenant linking). */
async function checkRefs(orgId, v) {
  const has = (sql, id) => db.get(sql, id, orgId);
  if (v.zone_id && !(await has('SELECT 1 AS x FROM zones WHERE id = ? AND org_id = ?', v.zone_id))) throw bad('Unknown zone');
  if (v.asset_id && !(await has('SELECT 1 AS x FROM assets WHERE id = ? AND org_id = ?', v.asset_id))) throw bad('Unknown asset');
  if (v.sensor_id && !(await has('SELECT 1 AS x FROM sensors WHERE id = ? AND org_id = ?', v.sensor_id))) throw bad('Unknown sensor');
  if (v.assignee_id && !(await has('SELECT 1 AS x FROM users WHERE id = ? AND org_id = ? AND active = 1', v.assignee_id))) throw bad('Unknown assignee');
}

router.post('/', requireRole('operator'), h(async (req, res) => {
  const v = validate(req.body, SPEC);
  await checkRefs(req.org.id, v);
  const { id, ref } = await createRequest(req.org.id, v, { userId: req.user.id, source: 'staff' });
  res.status(201).json({ id, ref });
}));

router.patch('/:id', requireRole('operator'), h(async (req, res) => {
  const cur = await db.get('SELECT * FROM service_requests WHERE id = ? AND org_id = ?', req.params.id, req.org.id);
  if (!cur) throw notFound('Request');
  const v = validate(req.body, {
    ...SPEC,
    category: { type: 'string', enum: Object.keys(REQUEST_CATEGORIES) },
    title: { type: 'string', max: 160 },
    priority: { type: 'string', enum: PRIORITIES },
    status: { type: 'string', enum: REQUEST_STATUSES },
    note: { type: 'string', max: 4000 },
  }, { partial: true });
  await checkRefs(req.org.id, v);
  const note = v.note; delete v.note;

  const users = new Map((await db.all('SELECT id, name FROM users WHERE org_id = ?', req.org.id)).map((u) => [u.id, u.name]));
  const changes = [];
  const set = {};
  for (const [k, val] of Object.entries(v)) {
    if (val === cur[k] || (val === null && (k === 'title' || k === 'category' || k === 'priority' || k === 'status'))) continue;
    set[k] = val;
    if (k === 'status') changes.push(['status', `Status changed from ${cur.status.replace('_', ' ')} to ${val.replace('_', ' ')}`]);
    else if (k === 'assignee_id') changes.push(['assigned', val ? `Assigned to ${users.get(val)}` : 'Unassigned']);
    else if (k === 'priority') changes.push(['priority', `Priority changed from ${cur.priority} to ${val}`]);
  }
  const now = nowIso();
  if (set.status) {
    if (['resolved', 'closed'].includes(set.status) && !cur.resolved_at) set.resolved_at = now;
    if (OPEN_STATUSES.includes(set.status)) set.resolved_at = null;
  }
  if (set.priority) {
    set.sla_due_at = new Date(Date.parse(cur.created_at) + SLA_HOURS[set.priority] * 3600e3).toISOString();
  }
  // One atomic round trip: field changes, timeline events, linked alert, audit entry.
  const stmts = [];
  const keys = Object.keys(set);
  if (keys.length) {
    stmts.push([`UPDATE service_requests SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      ...keys.map((k) => set[k]), now, cur.id]);
  }
  const ev = 'INSERT INTO request_events (request_id, user_id, type, body) VALUES (?,?,?,?)';
  for (const [type, body] of changes) stmts.push([ev, cur.id, req.user.id, type, body]);
  if (note) stmts.push([ev, cur.id, req.user.id, 'comment', note]);
  // Resolving a sensor-raised request also resolves its alert.
  if (set.status && ['resolved', 'closed'].includes(set.status) && cur.alert_id) {
    stmts.push(["UPDATE alerts SET status = 'resolved', resolved_at = ? WHERE id = ? AND status != 'resolved'", now, cur.alert_id]);
  }
  stmts.push(['INSERT INTO audit_log (org_id, user_id, action, entity, entity_id, meta) VALUES (?,?,?,?,?,?)',
    req.org.id, req.user.id, 'update', 'service_request', cur.id, JSON.stringify({ ...set, note: note ? true : undefined })]);
  await db.batch(stmts);
  res.json({ ok: true });
}));

router.delete('/:id', requireRole('admin'), blockInDemo, h(async (req, res) => {
  const r = await db.run('DELETE FROM service_requests WHERE id = ? AND org_id = ?', req.params.id, req.org.id);
  if (!r.changes) throw notFound('Request');
  await audit(req.org.id, req.user.id, 'delete', 'service_request', Number(req.params.id));
  res.json({ ok: true });
}));

module.exports = { router, SPEC };

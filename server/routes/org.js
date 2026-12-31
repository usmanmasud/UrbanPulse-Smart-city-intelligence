'use strict';
const express = require('express');
const db = require('../db');
const { hashPassword, randomToken, sha256 } = require('../lib/security');
const { requireRole, blockInDemo } = require('../lib/auth');
const { validate, h, HttpError, notFound } = require('../lib/http');
const { audit, assertWithinPlan, usage } = require('../lib/services');
const { publicOrg } = require('./auth');

const router = express.Router();
// Settings, team and API keys are read-only in the public demo.
router.use((req, res, next) => (req.method === 'GET' ? next() : blockInDemo(req, res, next)));

// ---- Organization settings
router.get('/', requireRole('viewer'), h(async (req, res) => res.json({ org: publicOrg(req.org), usage: await usage(req.org) })));

router.patch('/', requireRole('admin'), h(async (req, res) => {
  const v = validate(req.body, {
    name: { type: 'string', max: 120, min: 2 },
    center_lat: { type: 'number', min: -90, max: 90 },
    center_lng: { type: 'number', min: -180, max: 180 },
    public_reporting: { type: 'bool' },
  }, { partial: true });
  const fields = Object.keys(v).filter((k) => v[k] !== null);
  if (fields.length) {
    await db.run(`UPDATE organizations SET ${fields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`,
      ...fields.map((k) => v[k]), req.org.id);
    await audit(req.org.id, req.user.id, 'update', 'organization', req.org.id, v);
  }
  const org = await db.get('SELECT * FROM organizations WHERE id = ?', req.org.id);
  res.json({ org: publicOrg(org) });
}));

// ---- Zones (districts / estates / service areas)
router.get('/zones', requireRole('viewer'), h(async (req, res) => {
  res.json(await db.all('SELECT * FROM zones WHERE org_id = ? ORDER BY name', req.org.id));
}));

router.post('/zones', requireRole('admin'), h(async (req, res) => {
  const v = validate(req.body, {
    name: { type: 'string', required: true, max: 80 },
    lat: { type: 'number', min: -90, max: 90 },
    lng: { type: 'number', min: -180, max: 180 },
  });
  try {
    const r = await db.run('INSERT INTO zones (org_id, name, lat, lng) VALUES (?,?,?,?)', req.org.id, v.name, v.lat ?? null, v.lng ?? null);
    await audit(req.org.id, req.user.id, 'create', 'zone', r.lastInsertRowid);
    res.status(201).json({ id: r.lastInsertRowid });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'A zone with that name already exists');
    throw e;
  }
}));

router.delete('/zones/:id', requireRole('admin'), h(async (req, res) => {
  const r = await db.run('DELETE FROM zones WHERE id = ? AND org_id = ?', req.params.id, req.org.id);
  if (!r.changes) throw notFound('Zone');
  await audit(req.org.id, req.user.id, 'delete', 'zone', Number(req.params.id));
  res.json({ ok: true });
}));

// ---- Team
router.get('/users', requireRole('viewer'), h(async (req, res) => {
  res.json(await db.all(
    'SELECT id, email, name, role, active, created_at, last_login_at FROM users WHERE org_id = ? ORDER BY name', req.org.id));
}));

router.post('/users', requireRole('admin'), h(async (req, res) => {
  const v = validate(req.body, {
    name: { type: 'string', required: true, max: 120 },
    email: { type: 'email', required: true, max: 200 },
    role: { type: 'string', enum: ['admin', 'operator', 'viewer'], default: 'operator' },
  });
  await assertWithinPlan(req.org, 'users');
  if (await db.get('SELECT 1 AS x FROM users WHERE email = ?', v.email)) {
    throw new HttpError(409, 'A user with that email already exists');
  }
  // One-time temporary password; the admin shares it and the user changes it in Settings.
  const temp = randomToken(9);
  const r = await db.run('INSERT INTO users (org_id, email, name, password_hash, role) VALUES (?,?,?,?,?)',
    req.org.id, v.email, v.name, hashPassword(temp), v.role);
  await audit(req.org.id, req.user.id, 'invite', 'user', r.lastInsertRowid, { email: v.email, role: v.role });
  res.status(201).json({ id: r.lastInsertRowid, temporary_password: temp });
}));

router.patch('/users/:id', requireRole('admin'), h(async (req, res) => {
  const v = validate(req.body, {
    role: { type: 'string', enum: ['admin', 'operator', 'viewer'] },
    active: { type: 'bool' },
  }, { partial: true });
  const id = Number(req.params.id);
  const target = await db.get('SELECT * FROM users WHERE id = ? AND org_id = ?', id, req.org.id);
  if (!target) throw notFound('User');
  if (id === req.user.id && (v.active === false || (v.role && v.role !== 'admin'))) {
    throw new HttpError(400, 'You cannot demote or deactivate yourself');
  }
  const stmts = [];
  if (v.role) stmts.push(['UPDATE users SET role = ? WHERE id = ?', v.role, id]);
  if (v.active !== undefined && v.active !== null) {
    stmts.push(['UPDATE users SET active = ? WHERE id = ?', Number(v.active), id]);
    if (!v.active) stmts.push(['DELETE FROM sessions WHERE user_id = ?', id]);
  }
  if (stmts.length) await db.batch(stmts);
  await audit(req.org.id, req.user.id, 'update', 'user', id, v);
  res.json({ ok: true });
}));

router.post('/users/:id/reset-password', requireRole('admin'), h(async (req, res) => {
  const id = Number(req.params.id);
  const target = await db.get('SELECT id FROM users WHERE id = ? AND org_id = ?', id, req.org.id);
  if (!target) throw notFound('User');
  const temp = randomToken(9);
  await db.batch([
    ['UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(temp), id],
    ['DELETE FROM sessions WHERE user_id = ?', id],
  ]);
  await audit(req.org.id, req.user.id, 'reset_password', 'user', id);
  res.json({ temporary_password: temp });
}));

// ---- API keys (for sensors, gateways and integrations)
router.get('/api-keys', requireRole('admin'), h(async (req, res) => {
  res.json(await db.all(
    'SELECT id, name, prefix, revoked, last_used_at, created_at FROM api_keys WHERE org_id = ? ORDER BY id DESC', req.org.id));
}));

router.post('/api-keys', requireRole('admin'), h(async (req, res) => {
  const v = validate(req.body, { name: { type: 'string', required: true, max: 80 } });
  const key = `up_${randomToken(24)}`;
  const r = await db.run('INSERT INTO api_keys (org_id, name, prefix, key_hash) VALUES (?,?,?,?)',
    req.org.id, v.name, key.slice(0, 10), sha256(key));
  await audit(req.org.id, req.user.id, 'create', 'api_key', r.lastInsertRowid, { name: v.name });
  res.status(201).json({ id: r.lastInsertRowid, key }); // shown once
}));

router.delete('/api-keys/:id', requireRole('admin'), h(async (req, res) => {
  const r = await db.run('UPDATE api_keys SET revoked = 1 WHERE id = ? AND org_id = ?', req.params.id, req.org.id);
  if (!r.changes) throw notFound('API key');
  await audit(req.org.id, req.user.id, 'revoke', 'api_key', Number(req.params.id));
  res.json({ ok: true });
}));

// ---- Audit trail
router.get('/audit', requireRole('admin'), h(async (req, res) => {
  res.json(await db.all(`
    SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.org_id = ? ORDER BY a.id DESC LIMIT 200`, req.org.id));
}));

module.exports = router;

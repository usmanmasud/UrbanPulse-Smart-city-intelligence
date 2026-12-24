'use strict';
const express = require('express');
const db = require('../db');
const { hashPassword, randomToken, sha256 } = require('../lib/security');
const { requireRole } = require('../lib/auth');
const { validate, h, HttpError, notFound } = require('../lib/http');
const { audit, assertWithinPlan, usage } = require('../lib/services');
const { publicOrg } = require('./auth');

const router = express.Router();

// ---- Organization settings
router.get('/', requireRole('viewer'), (req, res) => res.json({ org: publicOrg(req.org), usage: usage(req.org) }));

router.patch('/', requireRole('admin'), h((req, res) => {
  const v = validate(req.body, {
    name: { type: 'string', max: 120, min: 2 },
    center_lat: { type: 'number', min: -90, max: 90 },
    center_lng: { type: 'number', min: -180, max: 180 },
    public_reporting: { type: 'bool' },
  }, { partial: true });
  const fields = Object.keys(v).filter((k) => v[k] !== null);
  if (fields.length) {
    const vals = fields.map((k) => (typeof v[k] === 'boolean' ? Number(v[k]) : v[k]));
    db.get().prepare(`UPDATE organizations SET ${fields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`)
      .run(...vals, req.org.id);
    audit(req.org.id, req.user.id, 'update', 'organization', req.org.id, v);
  }
  const org = db.get().prepare('SELECT * FROM organizations WHERE id = ?').get(req.org.id);
  res.json({ org: publicOrg(org) });
}));

// ---- Zones (districts / estates / service areas)
router.get('/zones', requireRole('viewer'), (req, res) => {
  res.json(db.get().prepare('SELECT * FROM zones WHERE org_id = ? ORDER BY name').all(req.org.id));
});

router.post('/zones', requireRole('admin'), h((req, res) => {
  const v = validate(req.body, {
    name: { type: 'string', required: true, max: 80 },
    lat: { type: 'number', min: -90, max: 90 },
    lng: { type: 'number', min: -180, max: 180 },
  });
  try {
    const r = db.get().prepare('INSERT INTO zones (org_id, name, lat, lng) VALUES (?,?,?,?)')
      .run(req.org.id, v.name, v.lat ?? null, v.lng ?? null);
    audit(req.org.id, req.user.id, 'create', 'zone', Number(r.lastInsertRowid));
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'A zone with that name already exists');
    throw e;
  }
}));

router.delete('/zones/:id', requireRole('admin'), h((req, res) => {
  const r = db.get().prepare('DELETE FROM zones WHERE id = ? AND org_id = ?').run(req.params.id, req.org.id);
  if (!r.changes) throw notFound('Zone');
  audit(req.org.id, req.user.id, 'delete', 'zone', Number(req.params.id));
  res.json({ ok: true });
}));

// ---- Team
router.get('/users', requireRole('viewer'), (req, res) => {
  res.json(db.get().prepare(
    'SELECT id, email, name, role, active, created_at, last_login_at FROM users WHERE org_id = ? ORDER BY name'
  ).all(req.org.id));
});

router.post('/users', requireRole('admin'), h((req, res) => {
  const v = validate(req.body, {
    name: { type: 'string', required: true, max: 120 },
    email: { type: 'email', required: true, max: 200 },
    role: { type: 'string', enum: ['admin', 'operator', 'viewer'], default: 'operator' },
  });
  assertWithinPlan(req.org, 'users');
  if (db.get().prepare('SELECT 1 FROM users WHERE email = ?').get(v.email)) {
    throw new HttpError(409, 'A user with that email already exists');
  }
  // One-time temporary password; the admin shares it and the user changes it in Settings.
  const temp = randomToken(9);
  const r = db.get().prepare('INSERT INTO users (org_id, email, name, password_hash, role) VALUES (?,?,?,?,?)')
    .run(req.org.id, v.email, v.name, hashPassword(temp), v.role);
  audit(req.org.id, req.user.id, 'invite', 'user', Number(r.lastInsertRowid), { email: v.email, role: v.role });
  res.status(201).json({ id: Number(r.lastInsertRowid), temporary_password: temp });
}));

router.patch('/users/:id', requireRole('admin'), h((req, res) => {
  const v = validate(req.body, {
    role: { type: 'string', enum: ['admin', 'operator', 'viewer'] },
    active: { type: 'bool' },
  }, { partial: true });
  const id = Number(req.params.id);
  const target = db.get().prepare('SELECT * FROM users WHERE id = ? AND org_id = ?').get(id, req.org.id);
  if (!target) throw notFound('User');
  if (id === req.user.id && (v.active === false || (v.role && v.role !== 'admin'))) {
    throw new HttpError(400, 'You cannot demote or deactivate yourself');
  }
  if (v.role) db.get().prepare('UPDATE users SET role = ? WHERE id = ?').run(v.role, id);
  if (v.active !== undefined && v.active !== null) {
    db.get().prepare('UPDATE users SET active = ? WHERE id = ?').run(Number(v.active), id);
    if (!v.active) db.get().prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  }
  audit(req.org.id, req.user.id, 'update', 'user', id, v);
  res.json({ ok: true });
}));

router.post('/users/:id/reset-password', requireRole('admin'), h((req, res) => {
  const id = Number(req.params.id);
  const target = db.get().prepare('SELECT id FROM users WHERE id = ? AND org_id = ?').get(id, req.org.id);
  if (!target) throw notFound('User');
  const temp = randomToken(9);
  db.get().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(temp), id);
  db.get().prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  audit(req.org.id, req.user.id, 'reset_password', 'user', id);
  res.json({ temporary_password: temp });
}));

// ---- API keys (for sensors, gateways and integrations)
router.get('/api-keys', requireRole('admin'), (req, res) => {
  res.json(db.get().prepare(
    'SELECT id, name, prefix, revoked, last_used_at, created_at FROM api_keys WHERE org_id = ? ORDER BY id DESC'
  ).all(req.org.id));
});

router.post('/api-keys', requireRole('admin'), h((req, res) => {
  const v = validate(req.body, { name: { type: 'string', required: true, max: 80 } });
  const key = `up_${randomToken(24)}`;
  const r = db.get().prepare('INSERT INTO api_keys (org_id, name, prefix, key_hash) VALUES (?,?,?,?)')
    .run(req.org.id, v.name, key.slice(0, 10), sha256(key));
  audit(req.org.id, req.user.id, 'create', 'api_key', Number(r.lastInsertRowid), { name: v.name });
  res.status(201).json({ id: Number(r.lastInsertRowid), key }); // shown once
}));

router.delete('/api-keys/:id', requireRole('admin'), h((req, res) => {
  const r = db.get().prepare('UPDATE api_keys SET revoked = 1 WHERE id = ? AND org_id = ?').run(req.params.id, req.org.id);
  if (!r.changes) throw notFound('API key');
  audit(req.org.id, req.user.id, 'revoke', 'api_key', Number(req.params.id));
  res.json({ ok: true });
}));

// ---- Audit trail
router.get('/audit', requireRole('admin'), (req, res) => {
  res.json(db.get().prepare(`
    SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.org_id = ? ORDER BY a.id DESC LIMIT 200`).all(req.org.id));
});

module.exports = router;

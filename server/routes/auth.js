'use strict';
const express = require('express');
const db = require('../db');
const config = require('../config');
const { hashPassword, verifyPassword, rateLimit } = require('../lib/security');
const { createSession, destroySession, requireRole } = require('../lib/auth');
const { validate, h, HttpError } = require('../lib/http');
const { audit, usage } = require('../lib/services');
const { ORG_TYPES } = require('../lib/domain');

const router = express.Router();
const limiter = rateLimit({ windowMs: 15 * 60e3, max: 20 });

function slugify(s) {
  return s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').slice(0, 40) || 'org';
}

function uniqueSlug(base) {
  const d = db.get();
  let slug = base, i = 1;
  while (d.prepare('SELECT 1 FROM organizations WHERE slug = ?').get(slug)) slug = `${base}-${++i}`;
  return slug;
}

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });
const publicOrg = (o) => ({
  id: o.id, name: o.name, slug: o.slug, type: o.type, plan: o.plan, trial_ends_at: o.trial_ends_at,
  center_lat: o.center_lat, center_lng: o.center_lng, public_reporting: !!o.public_reporting,
});

router.post('/signup', limiter, h((req, res) => {
  if (!config.allowSignup) throw new HttpError(403, 'Self-service sign-up is disabled. Contact sales.');
  const v = validate(req.body, {
    org_name: { type: 'string', required: true, max: 120 },
    org_type: { type: 'string', enum: Object.keys(ORG_TYPES), default: 'city' },
    name: { type: 'string', required: true, max: 120 },
    email: { type: 'email', required: true, max: 200 },
    password: { type: 'string', required: true, min: 8, max: 200 },
    center_lat: { type: 'number', min: -90, max: 90 },
    center_lng: { type: 'number', min: -180, max: 180 },
  });
  const d = db.get();
  if (d.prepare('SELECT 1 FROM users WHERE email = ?').get(v.email)) {
    throw new HttpError(409, 'An account with that email already exists');
  }
  const trialEnds = new Date(Date.now() + config.trialDays * 86400e3).toISOString();
  const userId = db.tx(() => {
    const o = d.prepare(`INSERT INTO organizations (name, slug, type, plan, trial_ends_at, center_lat, center_lng)
      VALUES (?,?,?,?,?,?,?)`).run(v.org_name, uniqueSlug(slugify(v.org_name)), v.org_type, 'trial', trialEnds,
      v.center_lat ?? 6.5244, v.center_lng ?? 3.3792);
    const orgId = Number(o.lastInsertRowid);
    const u = d.prepare('INSERT INTO users (org_id, email, name, password_hash, role) VALUES (?,?,?,?,?)')
      .run(orgId, v.email, v.name, hashPassword(v.password), 'admin');
    const uid = Number(u.lastInsertRowid);
    for (const z of ['Central', 'North', 'South', 'East', 'West']) {
      d.prepare('INSERT INTO zones (org_id, name) VALUES (?,?)').run(orgId, z);
    }
    audit(orgId, uid, 'signup', 'organization', orgId);
    return uid;
  });
  createSession(res, userId);
  res.status(201).json({ ok: true });
}));

router.post('/login', limiter, h((req, res) => {
  const v = validate(req.body, {
    email: { type: 'email', required: true },
    password: { type: 'string', required: true },
  });
  const user = db.get().prepare('SELECT * FROM users WHERE email = ? AND active = 1').get(v.email);
  if (!user || !verifyPassword(v.password, user.password_hash)) {
    throw new HttpError(401, 'Email or password is incorrect');
  }
  createSession(res, user.id);
  audit(user.org_id, user.id, 'login', 'user', user.id);
  res.json({ ok: true });
}));

router.post('/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

router.get('/me', requireRole('viewer'), (req, res) => {
  res.json({ user: publicUser(req.user), org: publicOrg(req.org), usage: usage(req.org) });
});

router.post('/password', requireRole('viewer'), h((req, res) => {
  const v = validate(req.body, {
    current_password: { type: 'string', required: true },
    new_password: { type: 'string', required: true, min: 8, max: 200 },
  });
  const row = db.get().prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(v.current_password, row.password_hash)) throw new HttpError(400, 'Current password is incorrect');
  db.get().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(v.new_password), req.user.id);
  // Sign out other sessions.
  db.get().prepare('DELETE FROM sessions WHERE user_id = ?').run(req.user.id);
  createSession(res, req.user.id);
  audit(req.org.id, req.user.id, 'change_password', 'user', req.user.id);
  res.json({ ok: true });
}));

module.exports = { router, publicOrg, publicUser };

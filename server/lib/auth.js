'use strict';
const db = require('../db');
const config = require('../config');
const { sha256, randomToken } = require('./security');
const { HttpError } = require('./http');

const COOKIE = 'up_session';

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

async function createSession(res, userId) {
  const token = randomToken();
  const expires = new Date(Date.now() + config.sessionDays * 86400e3);
  await db.batch([
    ['INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)', sha256(token), userId, expires.toISOString()],
    ['UPDATE users SET last_login_at = ? WHERE id = ?', new Date().toISOString(), userId],
  ]);
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, expires, path: '/',
  });
  return token;
}

async function destroySession(req, res) {
  const token = readToken(req);
  if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  res.clearCookie(COOKIE, { path: '/' });
}

function readToken(req) {
  const auth = req.get('authorization');
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return parseCookies(req.get('cookie'))[COOKIE];
}

/** Attaches req.user and req.org when a valid session exists. */
async function loadUser(req, _res, next) {
  try {
    const token = readToken(req);
    if (!token) return next();
    const row = await db.get(`
      SELECT u.id, u.org_id, u.email, u.name, u.role, s.expires_at,
        o.id AS o_id, o.name AS o_name, o.slug AS o_slug, o.type AS o_type, o.plan AS o_plan,
        o.trial_ends_at AS o_trial_ends_at, o.center_lat AS o_center_lat, o.center_lng AS o_center_lng,
        o.public_reporting AS o_public_reporting, o.created_at AS o_created_at
      FROM sessions s JOIN users u ON u.id = s.user_id JOIN organizations o ON o.id = u.org_id
      WHERE s.token_hash = ? AND u.active = 1`, sha256(token));
    if (row && Date.parse(row.expires_at) > Date.now()) {
      req.user = { id: row.id, org_id: row.org_id, email: row.email, name: row.name, role: row.role };
      req.org = Object.fromEntries(Object.entries(row).filter(([k]) => k.startsWith('o_')).map(([k, v]) => [k.slice(2), v]));
    }
    next();
  } catch (e) { next(e); }
}

const ROLE_RANK = { viewer: 1, operator: 2, admin: 3 };

/** requireRole('operator') allows operator and admin. */
const requireRole = (min = 'viewer') => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  if (ROLE_RANK[req.user.role] < ROLE_RANK[min]) return next(new HttpError(403, `Requires ${min} role`));
  next();
};

/** Authenticates device/integration calls with an X-API-Key header. Sets req.org. */
async function requireApiKey(req, _res, next) {
  try {
    const key = req.get('x-api-key') || (req.get('authorization') || '').replace(/^ApiKey\s+/i, '');
    if (!key) return next(new HttpError(401, 'Missing X-API-Key header'));
    const row = await db.get('SELECT * FROM api_keys WHERE key_hash = ? AND revoked = 0', sha256(key));
    if (!row) return next(new HttpError(401, 'Invalid API key'));
    const [, org] = await Promise.all([
      db.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', new Date().toISOString(), row.id),
      db.get('SELECT * FROM organizations WHERE id = ?', row.org_id),
    ]);
    req.org = org;
    req.apiKey = { id: row.id, name: row.name };
    next();
  } catch (e) { next(e); }
}

/**
 * In public-demo mode (SEED_DEMO=true) everyone shares the demo logins, so actions that would
 * lock others out or wreck the showcase are refused for the demo organization only.
 */
function blockInDemo(req, _res, next) {
  if (config.seedDemo && req.org && req.org.slug === 'demo-city') {
    return next(new HttpError(403, 'This action is disabled in the public demo. Start a free trial to get your own workspace.'));
  }
  next();
}

async function purgeExpiredSessions() {
  await db.run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString());
}

module.exports = { createSession, destroySession, loadUser, requireRole, requireApiKey, blockInDemo, purgeExpiredSessions, COOKIE };

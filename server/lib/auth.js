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

function createSession(res, userId) {
  const token = randomToken();
  const expires = new Date(Date.now() + config.sessionDays * 86400e3);
  db.get().prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)')
    .run(sha256(token), userId, expires.toISOString());
  db.get().prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(new Date().toISOString(), userId);
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, expires, path: '/',
  });
  return token;
}

function destroySession(req, res) {
  const token = readToken(req);
  if (token) db.get().prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  res.clearCookie(COOKIE, { path: '/' });
}

function readToken(req) {
  const auth = req.get('authorization');
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return parseCookies(req.get('cookie'))[COOKIE];
}

/** Attaches req.user and req.org when a valid session exists. */
function loadUser(req, _res, next) {
  const token = readToken(req);
  if (!token) return next();
  const row = db.get().prepare(`
    SELECT u.id, u.org_id, u.email, u.name, u.role, s.expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND u.active = 1`).get(sha256(token));
  if (row && Date.parse(row.expires_at) > Date.now()) {
    req.user = { id: row.id, org_id: row.org_id, email: row.email, name: row.name, role: row.role };
    req.org = db.get().prepare('SELECT * FROM organizations WHERE id = ?').get(row.org_id);
  }
  next();
}

const ROLE_RANK = { viewer: 1, operator: 2, admin: 3 };

/** requireRole('operator') allows operator and admin. */
const requireRole = (min = 'viewer') => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  if (ROLE_RANK[req.user.role] < ROLE_RANK[min]) return next(new HttpError(403, `Requires ${min} role`));
  next();
};

/** Authenticates device/integration calls with an X-API-Key header. Sets req.org. */
function requireApiKey(req, _res, next) {
  const key = req.get('x-api-key') || (req.get('authorization') || '').replace(/^ApiKey\s+/i, '');
  if (!key) return next(new HttpError(401, 'Missing X-API-Key header'));
  const row = db.get().prepare('SELECT * FROM api_keys WHERE key_hash = ? AND revoked = 0').get(sha256(key));
  if (!row) return next(new HttpError(401, 'Invalid API key'));
  db.get().prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
  req.org = db.get().prepare('SELECT * FROM organizations WHERE id = ?').get(row.org_id);
  req.apiKey = { id: row.id, name: row.name };
  next();
}

function purgeExpiredSessions() {
  db.get().prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
}

module.exports = { createSession, destroySession, loadUser, requireRole, requireApiKey, purgeExpiredSessions, COOKIE };

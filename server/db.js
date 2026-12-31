'use strict';
/**
 * Database access. Uses libSQL, which talks to a local SQLite file (development, tests)
 * or to a hosted Turso database (production) with the same API.
 *
 *   DATABASE_URL=file:./data/urbanpulse.db        (default)
 *   DATABASE_URL=libsql://<db>-<org>.turso.io   DATABASE_AUTH_TOKEN=...
 */
const path = require('node:path');
const fs = require('node:fs');
const { createClient } = require('@libsql/client');
const config = require('./config');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS organizations (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL DEFAULT 'city' CHECK (type IN ('city','estate','operator')),
  plan TEXT NOT NULL DEFAULT 'trial',
  trial_ends_at TEXT,
  center_lat REAL NOT NULL DEFAULT 6.5244,
  center_lng REAL NOT NULL DEFAULT 3.3792,
  public_reporting INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator' CHECK (role IN ('admin','operator','viewer')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  revoked INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zones (
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  lat REAL, lng REAL,
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'operational' CHECK (status IN ('operational','degraded','down','maintenance')),
  lat REAL, lng REAL,
  installed_on TEXT,
  last_inspected_on TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_assets_org ON assets(org_id, status);

CREATE TABLE IF NOT EXISTS sensors (
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL,
  asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  lat REAL, lng REAL,
  threshold_low REAL,
  threshold_high REAL,
  last_value REAL,
  last_seen_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (org_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_sensors_org ON sensors(org_id, kind);

CREATE TABLE IF NOT EXISTS readings (
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL,
  sensor_id INTEGER NOT NULL REFERENCES sensors(id) ON DELETE CASCADE,
  value REAL NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_readings_sensor ON readings(sensor_id, recorded_at);
CREATE INDEX IF NOT EXISTS idx_readings_org ON readings(org_id, recorded_at);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sensor_id INTEGER REFERENCES sensors(id) ON DELETE CASCADE,
  asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('warning','serious','critical')),
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  acknowledged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_alerts_org ON alerts(org_id, status);

CREATE TABLE IF NOT EXISTS service_requests (
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','triaged','in_progress','resolved','closed')),
  source TEXT NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','citizen','sensor','api')),
  zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL,
  asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
  alert_id INTEGER REFERENCES alerts(id) ON DELETE SET NULL,
  sensor_id INTEGER REFERENCES sensors(id) ON DELETE SET NULL,
  lat REAL, lng REAL,
  address TEXT,
  reporter_name TEXT,
  reporter_contact TEXT,
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  sla_due_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT,
  UNIQUE (org_id, ref)
);
CREATE INDEX IF NOT EXISTS idx_requests_org ON service_requests(org_id, status, created_at);

CREATE TABLE IF NOT EXISTS request_events (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES service_requests(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_events_request ON request_events(request_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL,
  user_id INTEGER,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  meta TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_org ON audit_log(org_id, created_at);
`;

let client;

function plain(rs) {
  return rs.rows.map((row) => {
    const o = {};
    rs.columns.forEach((c, i) => { o[c] = row[i]; });
    return o;
  });
}
const norm = (args) => args.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));

/** Query helpers bound to a client or a transaction. All return plain objects. */
function bind(conn) {
  const exec = (sql, args) => conn.execute({ sql, args: norm(args) });
  return {
    all: async (sql, ...args) => plain(await exec(sql, args)),
    get: async (sql, ...args) => plain(await exec(sql, args))[0],
    run: async (sql, ...args) => {
      const r = await exec(sql, args);
      return { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid == null ? null : Number(r.lastInsertRowid) };
    },
    /** Many statements in one round trip, atomically. stmts: [[sql, ...args], ...] */
    batch: async (stmts) => (conn.batch
      ? conn.batch(stmts.map(([sql, ...args]) => ({ sql, args: norm(args) })), 'write')
      : Promise.all(stmts.map(([sql, ...args]) => exec(sql, args)))),
  };
}

const q = {
  all: (...a) => api().all(...a),
  get: (...a) => api().get(...a),
  run: (...a) => api().run(...a),
  batch: (...a) => api().batch(...a),
  /** Run fn(tx) inside a write transaction; rolls back on throw. tx has all/get/run. */
  async tx(fn) {
    const t = await conn().transaction('write');
    try {
      const out = await fn(bind(t));
      await t.commit();
      return out;
    } catch (e) {
      await t.rollback().catch(() => {});
      throw e;
    } finally {
      t.close();
    }
  },
};

let bound;
function conn() {
  if (!client) throw new Error('Database not opened; call db.open() first');
  return client;
}
function api() { return bound || (bound = bind(conn())); }

async function open(url = config.dbUrl, authToken = config.dbAuthToken) {
  if (url.startsWith('file:')) fs.mkdirSync(path.dirname(path.resolve(url.slice(5))), { recursive: true });
  client = createClient({ url, authToken: authToken || undefined, intMode: 'number' });
  bound = undefined;
  const local = url.startsWith('file:') || url === ':memory:';
  if (local) await client.execute('PRAGMA busy_timeout = 5000');
  if (url.startsWith('file:')) await client.execute('PRAGMA journal_mode = WAL');
  await client.execute('PRAGMA foreign_keys = ON');
  await client.executeMultiple(SCHEMA);
  await migrate();
  return q;
}

/** Additive migrations for databases created by older versions. */
async function migrate() {
  const cols = async (t) => (await q.all(`PRAGMA table_info(${t})`)).map((c) => c.name);
  if (!(await cols('service_requests')).includes('sensor_id')) {
    await q.run('ALTER TABLE service_requests ADD COLUMN sensor_id INTEGER REFERENCES sensors(id) ON DELETE SET NULL');
  }
}

function close() {
  if (client) { client.close(); client = undefined; bound = undefined; }
}

module.exports = { open, close, ...q, tx: q.tx };

'use strict';
const path = require('node:path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const { loadUser, requireRole } = require('./lib/auth');
const { HttpError } = require('./lib/http');
const domain = require('./lib/domain');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  // Security headers. Tiles come from OpenStreetMap; everything else is same-origin.
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(self)',
      'Content-Security-Policy': [
        "default-src 'self'",
        "img-src 'self' data: https://*.tile.openstreetmap.org",
        "style-src 'self' 'unsafe-inline'",
        "script-src 'self'",
        "connect-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join('; '),
    });
    if (config.cookieSecure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  // CSRF defence in depth: browser state-changing calls must come from our own origin.
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (origin) {
      const host = req.get('host');
      try {
        if (new URL(origin).host !== host) return next(new HttpError(403, 'Cross-origin request blocked'));
      } catch { return next(new HttpError(403, 'Bad origin')); }
    }
    next();
  });

  app.get('/healthz', async (_req, res) => {
    try {
      await db.get('SELECT 1 AS ok');
      res.json({ ok: true, time: new Date().toISOString() });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  // Public, unauthenticated flags the login page needs.
  app.get('/api/config', loadUser, async (req, res, next) => {
    try {
      const demo = !!(await db.get("SELECT 1 AS x FROM organizations WHERE slug = 'demo-city'"));
      res.json({ signup: config.allowSignup, demo, contact: config.contactEmail || null, signedIn: !!req.user });
    } catch (e) { next(e); }
  });

  // Device & integration API (API key auth) — mounted before session auth.
  const sensors = require('./routes/sensors');
  app.use('/api/v1', sensors.ingest);
  app.use('/api/public', require('./routes/public'));

  app.use('/api', loadUser);
  app.use('/api/auth', require('./routes/auth').router);
  app.get('/api/meta', requireRole('viewer'), (_req, res) => res.json({
    plans: domain.PLANS, org_types: domain.ORG_TYPES, roles: domain.ROLES, categories: domain.REQUEST_CATEGORIES,
    priorities: domain.PRIORITIES, sla_hours: domain.SLA_HOURS, statuses: domain.REQUEST_STATUSES,
    asset_types: domain.ASSET_TYPES, asset_statuses: domain.ASSET_STATUSES, sensor_kinds: domain.SENSOR_KINDS,
  }));
  app.use('/api/org', require('./routes/org'));
  app.use('/api/requests', require('./routes/requests').router);
  app.use('/api/assets', require('./routes/assets'));
  app.use('/api/sensors', sensors.router);
  app.use('/api', require('./routes/dashboard'));

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  // Static front-end
  const pub = path.join(__dirname, '..', 'public');
  app.use('/vendor/leaflet', express.static(path.join(__dirname, '..', 'node_modules', 'leaflet', 'dist'), { maxAge: '7d' }));
  app.use(express.static(pub, { index: false, maxAge: config.production ? '1h' : 0 }));
  app.get('/report/:slug', (_req, res) => res.sendFile(path.join(pub, 'report.html')));
  app.get('/app', (_req, res) => res.sendFile(path.join(pub, 'index.html')));
  app.get('/', (_req, res) => res.sendFile(path.join(pub, 'landing.html')));

  // Errors
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    const status = err.status || 500;
    if (status >= 500) console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`, err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message, details: err.details });
  });

  return app;
}

module.exports = { createApp };

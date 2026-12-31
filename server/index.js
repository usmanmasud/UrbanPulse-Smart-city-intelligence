'use strict';
const config = require('./config');
const db = require('./db');
const { createApp } = require('./app');
const { checkOfflineSensors, pruneReadings } = require('./lib/services');
const { purgeExpiredSessions } = require('./lib/auth');

let server;

async function start() {
  await db.open();
  console.log(`Database: ${config.dbUrl.startsWith('libsql:') || config.dbUrl.startsWith('https:') ? 'Turso (remote)' : config.dbUrl}`);
  if (config.seedDemo && !(await db.get("SELECT 1 AS x FROM organizations WHERE slug = 'demo-city'"))) {
    console.log('SEED_DEMO=true and no demo organization yet: seeding…');
    await require('./seed').seed();
  }
  const app = createApp();
  server = app.listen(config.port, config.host, () => {
    console.log(`UrbanPulse running at http://localhost:${config.port}`);
  });

  // Background jobs. On hosts that sleep when idle these run whenever the app is awake.
  const every = (ms, fn) => setInterval(() => { Promise.resolve().then(fn).catch((e) => console.error('job failed', e)); }, ms).unref();
  every(60e3, checkOfflineSensors);
  every(6 * 3600e3, async () => { await pruneReadings(); await purgeExpiredSessions(); });
  // Public demo: rebuild the demo city once it is a day old, so visitors always find it fresh.
  if (config.seedDemo) {
    every(15 * 60e3, async () => {
      const demo = await db.get("SELECT created_at FROM organizations WHERE slug = 'demo-city'");
      if (!demo || Date.now() - Date.parse(demo.created_at) > 24 * 3600e3) {
        await require('./seed').seed({ quiet: true });
        console.log('Demo organization refreshed');
      }
    });
  }
}

start().catch((e) => { console.error('Failed to start:', e); process.exit(1); });

function shutdown() {
  if (!server) process.exit(0);
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

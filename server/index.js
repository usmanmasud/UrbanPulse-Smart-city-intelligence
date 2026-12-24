'use strict';
const config = require('./config');
const db = require('./db');
const { createApp } = require('./app');
const { checkOfflineSensors, pruneReadings } = require('./lib/services');
const { purgeExpiredSessions } = require('./lib/auth');

db.open();
const app = createApp();

const server = app.listen(config.port, config.host, () => {
  console.log(`UrbanPulse running at http://localhost:${config.port}`);
});

// Background jobs
const every = (ms, fn) => setInterval(() => { try { fn(); } catch (e) { console.error('job failed', e); } }, ms).unref();
every(60e3, checkOfflineSensors);
every(6 * 3600e3, () => { pruneReadings(); purgeExpiredSessions(); });

function shutdown() {
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

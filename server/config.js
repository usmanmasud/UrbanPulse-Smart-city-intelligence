'use strict';
const path = require('node:path');
const fs = require('node:fs');

// Minimal .env loader (no dependency). Real environment variables win.
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const env = process.env;

module.exports = {
  port: Number(env.PORT) || 3000,
  host: env.HOST || '0.0.0.0',
  dbFile: env.DB_FILE || path.join(__dirname, '..', 'data', 'urbanpulse.db'),
  production: env.NODE_ENV === 'production',
  // Set COOKIE_SECURE=true when serving over HTTPS (recommended in production).
  cookieSecure: env.COOKIE_SECURE === 'true',
  sessionDays: Number(env.SESSION_DAYS) || 14,
  allowSignup: env.ALLOW_SIGNUP !== 'false',
  trialDays: Number(env.TRIAL_DAYS) || 30,
  // A sensor with no reading for this long is counted as offline.
  sensorOfflineMinutes: Number(env.SENSOR_OFFLINE_MINUTES) || 60,
  // Days of raw sensor readings kept before pruning.
  readingRetentionDays: Number(env.READING_RETENTION_DAYS) || 90,
  trustProxy: env.TRUST_PROXY === 'true',
};

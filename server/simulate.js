'use strict';
/**
 * Live sensor simulator — behaves like an IoT gateway pushing readings to the ingest API.
 * Doubles as a reference client for hardware partners.
 *
 *   UP_API_KEY=up_xxx npm run simulate
 *   UP_URL=https://your-host UP_API_KEY=up_xxx UP_INTERVAL=10 npm run simulate
 */
require('./config'); // loads .env
const URL_BASE = process.env.UP_URL || `http://localhost:${process.env.PORT || 3000}`;
const KEY = process.env.UP_API_KEY;
const INTERVAL = (Number(process.env.UP_INTERVAL) || 15) * 1000;

if (!KEY) {
  console.error('Set UP_API_KEY to an API key from Settings → API keys (npm run seed prints a demo key).');
  process.exit(1);
}

const state = new Map();

function nextValue(id) {
  const kind = id.split('-')[0];
  const prev = state.get(id);
  const h = (new Date().getUTCHours() + 1) % 24;
  const rush = Math.exp(-((h - 8) ** 2) / 3) * 60 + Math.exp(-((h - 17.5) ** 2) / 4) * 55;
  let v;
  switch (kind) {
    case 'TRF': v = Math.min(100, Math.max(3, 20 + rush + (Math.random() - 0.5) * 18)); break;
    case 'BIN': v = prev == null ? 40 + Math.random() * 55 : prev >= 99 ? Math.random() * 5 : prev + Math.random() * 1.5; break; // bins only fill until emptied
    case 'AIR': v = 70 + rush * 0.8 + (Math.random() - 0.5) * 30; break;
    case 'WPR': v = 3.4 + (Math.random() - 0.5) * 1.2 - (Math.random() < 0.02 ? 2.5 : 0); break;
    case 'DRN': v = (prev ?? 25) + (Math.random() - 0.55) * 6; v = Math.max(5, Math.min(110, v)); break;
    case 'PWR': v = 55 + rush * 0.35 + (Math.random() - 0.5) * 10; break;
    default: v = Math.random() * 100;
  }
  v = Math.round(v * 10) / 10;
  state.set(id, v);
  return v;
}

const IDS = [
  ...Array.from({ length: 15 }, (_, i) => `TRF-${String(i + 1).padStart(3, '0')}`),
  ...Array.from({ length: 20 }, (_, i) => `BIN-${String(i + 1).padStart(3, '0')}`).filter((id) => id !== 'BIN-012'), // BIN-012 stays offline in the demo
  ...Array.from({ length: 4 }, (_, i) => `AIR-${String(i + 1).padStart(3, '0')}`),
  ...['WPR', 'DRN', 'PWR'].flatMap((p) => Array.from({ length: 5 }, (_, i) => `${p}-${String(i + 1).padStart(3, '0')}`)),
];

async function tick() {
  const readings = IDS.map((sensor) => ({ sensor, value: nextValue(sensor) }));
  try {
    const res = await fetch(`${URL_BASE}/api/v1/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': KEY },
      body: JSON.stringify({ readings }),
    });
    const body = await res.json();
    const events = (body.results || []).filter((r) => r.alert).map((r) => `${r.sensor}:${r.alert}`);
    console.log(`${new Date().toLocaleTimeString()}  ${res.status}  accepted=${body.accepted} rejected=${body.rejected}${events.length ? '  ' + events.join(' ') : ''}${body.error ? '  ' + body.error : ''}`);
  } catch (e) {
    console.error(`${new Date().toLocaleTimeString()}  could not reach ${URL_BASE}: ${e.message}`);
  }
}

console.log(`Streaming ${IDS.length} sensors to ${URL_BASE} every ${INTERVAL / 1000}s — Ctrl+C to stop`);
tick();
setInterval(tick, INTERVAL);

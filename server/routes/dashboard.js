'use strict';
const express = require('express');
const db = require('../db');
const config = require('../config');
const { requireRole } = require('../lib/auth');
const { h, notFound, validate, nowIso } = require('../lib/http');
const { audit } = require('../lib/services');
const { OPEN_STATUSES } = require('../lib/domain');

const router = express.Router();
const OPEN = `('${OPEN_STATUSES.join("','")}')`;
const offlineCutoff = () => new Date(Date.now() - config.sensorOfflineMinutes * 60e3).toISOString();

// ---------------------------------------------------------------- summary
router.get('/dashboard/summary', requireRole('viewer'), h(async (req, res) => {
  const org = req.org.id;
  const now = nowIso();
  const day = (n) => new Date(Date.now() - n * 86400e3).toISOString();
  // All queries are started at once and awaited together (one network round trip of latency).
  const one = (sql, ...a) => db.get(sql, ...a);
  const all = (sql, ...a) => db.all(sql, ...a);

  const p_requests = one(`
    SELECT
      SUM(status IN ${OPEN}) AS open,
      SUM(status IN ${OPEN} AND sla_due_at < ?) AS overdue,
      SUM(created_at >= ?) AS created_24h,
      SUM(resolved_at >= ?) AS resolved_7d,
      SUM(status IN ${OPEN} AND priority = 'urgent') AS urgent_open
    FROM service_requests WHERE org_id = ?`, now, day(1), day(7), org);
  const p_perf = one(`
    SELECT COUNT(*) AS n,
      AVG((julianday(resolved_at) - julianday(created_at)) * 24) AS avg_hours,
      AVG(CASE WHEN resolved_at <= sla_due_at THEN 1.0 ELSE 0 END) AS sla_rate
    FROM service_requests WHERE org_id = ? AND resolved_at >= ?`, org, day(30));

  // 14-day trend, zero-filled.
  const p_createdRows = all(`SELECT substr(created_at,1,10) AS d, COUNT(*) AS n FROM service_requests
    WHERE org_id = ? AND created_at >= ? GROUP BY 1`, org, day(14));
  const p_resolvedRows = all(`SELECT substr(resolved_at,1,10) AS d, COUNT(*) AS n FROM service_requests
    WHERE org_id = ? AND resolved_at >= ? GROUP BY 1`, org, day(14));
  const p_byCategory = all(`SELECT category, COUNT(*) AS n FROM service_requests
    WHERE org_id = ? AND status IN ${OPEN} GROUP BY category ORDER BY n DESC`, org);

  const p_sensors = one(`SELECT COUNT(*) AS total,
      SUM(last_seen_at >= ?) AS online,
      SUM(last_seen_at < ?) AS offline,
      SUM(last_seen_at IS NULL) AS pending
    FROM sensors WHERE org_id = ?`, offlineCutoff(), offlineCutoff(), org);

  const p_alerts = one(`SELECT
      SUM(severity = 'critical') AS critical, SUM(severity = 'serious') AS serious, SUM(severity = 'warning') AS warning
    FROM alerts WHERE org_id = ? AND status != 'resolved'`, org);

  const p_assets = all('SELECT status, COUNT(*) AS n FROM assets WHERE org_id = ? GROUP BY status', org);

  const p_traffic = one(`SELECT ROUND(AVG(last_value),1) AS congestion, COUNT(*) AS n,
      SUM(last_value > threshold_high) AS hotspots
    FROM sensors WHERE org_id = ? AND kind = 'traffic_flow' AND last_seen_at >= ?`, org, offlineCutoff());
  const p_waste = one(`SELECT ROUND(AVG(last_value),1) AS avg_fill, COUNT(*) AS n,
      SUM(last_value >= threshold_high) AS full
    FROM sensors WHERE org_id = ? AND kind = 'bin_fill'`, org);

  const p_zones = all(`
    SELECT z.id, z.name,
      (SELECT COUNT(*) FROM service_requests r WHERE r.zone_id = z.id AND r.status IN ${OPEN}) AS open_requests,
      (SELECT COUNT(*) FROM service_requests r WHERE r.zone_id = z.id AND r.status IN ${OPEN} AND r.sla_due_at < ?) AS overdue,
      (SELECT COUNT(*) FROM alerts a JOIN sensors s ON s.id = a.sensor_id WHERE s.zone_id = z.id AND a.status != 'resolved') AS open_alerts,
      (SELECT ROUND(AVG(s.last_value),1) FROM sensors s WHERE s.zone_id = z.id AND s.kind = 'traffic_flow' AND s.last_seen_at >= ?) AS congestion,
      (SELECT ROUND(AVG(s.last_value),1) FROM sensors s WHERE s.zone_id = z.id AND s.kind = 'bin_fill') AS bin_fill,
      (SELECT COUNT(*) FROM assets a WHERE a.zone_id = z.id AND a.status IN ('degraded','down')) AS assets_impaired
    FROM zones z WHERE z.org_id = ? ORDER BY z.name`, now, offlineCutoff(), org);

  const p_recentAlerts = all(`SELECT a.id, a.severity, a.message, a.created_at, a.status FROM alerts a
    WHERE a.org_id = ? AND a.status != 'resolved' ORDER BY
    CASE a.severity WHEN 'critical' THEN 0 WHEN 'serious' THEN 1 ELSE 2 END, a.id DESC LIMIT 8`, org);

  const [requests, perf, createdRows, resolvedRows, byCategory, sensors, alerts, assets, traffic, waste, zones, recentAlerts] =
    await Promise.all([p_requests, p_perf, p_createdRows, p_resolvedRows, p_byCategory, p_sensors, p_alerts, p_assets,
      p_traffic, p_waste, p_zones, p_recentAlerts]);
  const cMap = Object.fromEntries(createdRows.map((r) => [r.d, r.n]));
  const rMap = Object.fromEntries(resolvedRows.map((r) => [r.d, r.n]));
  const trend = [];
  for (let i = 13; i >= 0; i--) {
    const k = day(i).slice(0, 10);
    trend.push({ date: k, created: cMap[k] || 0, resolved: rMap[k] || 0 });
  }

  res.json({
    requests: { ...nullsToZero(requests), avg_resolution_hours: perf.avg_hours, sla_rate: perf.sla_rate, resolved_30d: perf.n },
    trend, by_category: byCategory, sensors: nullsToZero(sensors), alerts: nullsToZero(alerts),
    assets, traffic, waste, zones, recent_alerts: recentAlerts,
  });
}));

function nullsToZero(o) {
  return Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, v ?? 0]));
}

/** Hourly average per sensor kind over the last N hours (traffic, waste, etc.). */
router.get('/dashboard/series', requireRole('viewer'), h(async (req, res) => {
  const kind = String(req.query.kind || 'traffic_flow');
  const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 24 * 30);
  const since = new Date(Date.now() - hours * 3600e3).toISOString();
  const zone = req.query.zone_id ? Number(req.query.zone_id) : null;
  const rows = await db.all(`
    SELECT substr(r.recorded_at, 1, 13) || ':00:00Z' AS t, ROUND(AVG(r.value), 1) AS value, z.name AS zone
    FROM readings r JOIN sensors s ON s.id = r.sensor_id LEFT JOIN zones z ON z.id = s.zone_id
    WHERE r.org_id = ? AND s.kind = ? AND r.recorded_at >= ? ${zone ? 'AND s.zone_id = ?' : ''}
    GROUP BY 1, 3 ORDER BY 1`, req.org.id, kind, since, ...(zone ? [zone] : []));
  res.json(rows);
}));

/** All geolocated things for the operations map. */
router.get('/dashboard/map', requireRole('viewer'), h(async (req, res) => {
  const org = req.org.id;
  const [assets, sensors, requests] = await Promise.all([
    db.all('SELECT id, name, type, status, lat, lng FROM assets WHERE org_id = ? AND lat IS NOT NULL', org),
    db.all(`SELECT s.id, s.name, s.kind, s.unit, s.last_value, s.lat, s.lng, s.threshold_high,
        CASE WHEN s.last_seen_at IS NULL THEN 'pending' WHEN s.last_seen_at < ? THEN 'offline' ELSE 'online' END AS state,
        (SELECT severity FROM alerts a WHERE a.sensor_id = s.id AND a.status != 'resolved' ORDER BY a.id DESC LIMIT 1) AS alert_severity
      FROM sensors s WHERE s.org_id = ? AND s.lat IS NOT NULL`, offlineCutoff(), org),
    db.all(`SELECT id, ref, title, category, priority, status, lat, lng, sla_due_at FROM service_requests
      WHERE org_id = ? AND lat IS NOT NULL AND status IN ${OPEN}`, org),
  ]);
  res.json({ center: [req.org.center_lat, req.org.center_lng], assets, sensors, requests });
}));

// ---------------------------------------------------------------- alerts
router.get('/alerts', requireRole('viewer'), h(async (req, res) => {
  const status = ['open', 'acknowledged', 'resolved', 'active'].includes(req.query.status) ? req.query.status : 'active';
  const cond = status === 'active' ? "a.status != 'resolved'" : 'a.status = ?';
  const args = status === 'active' ? [req.org.id] : [req.org.id, status];
  res.json(await db.all(`
    SELECT a.*, s.name AS sensor_name, s.external_id, s.kind AS sensor_kind, z.name AS zone_name, u.name AS acknowledged_by_name,
      (SELECT r.id FROM service_requests r WHERE r.alert_id = a.id LIMIT 1) AS request_id
    FROM alerts a
    LEFT JOIN sensors s ON s.id = a.sensor_id
    LEFT JOIN zones z ON z.id = s.zone_id
    LEFT JOIN users u ON u.id = a.acknowledged_by
    WHERE a.org_id = ? AND ${cond}
    ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'serious' THEN 1 ELSE 2 END, a.id DESC LIMIT 500`, ...args));
}));

router.patch('/alerts/:id', requireRole('operator'), h(async (req, res) => {
  const v = validate(req.body, { status: { type: 'string', required: true, enum: ['acknowledged', 'resolved'] } });
  const a = await db.get('SELECT * FROM alerts WHERE id = ? AND org_id = ?', req.params.id, req.org.id);
  if (!a) throw notFound('Alert');
  if (v.status === 'acknowledged') {
    await db.run("UPDATE alerts SET status = 'acknowledged', acknowledged_by = ? WHERE id = ?", req.user.id, a.id);
  } else {
    await db.run("UPDATE alerts SET status = 'resolved', resolved_at = ?, acknowledged_by = COALESCE(acknowledged_by, ?) WHERE id = ?",
      nowIso(), req.user.id, a.id);
  }
  await audit(req.org.id, req.user.id, v.status === 'resolved' ? 'resolve' : 'acknowledge', 'alert', a.id);
  res.json({ ok: true });
}));

module.exports = router;

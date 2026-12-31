'use strict';
/** Unauthenticated citizen-facing endpoints: report an issue, track a reference. */
const express = require('express');
const db = require('../db');
const { validate, h, notFound, HttpError } = require('../lib/http');
const { rateLimit } = require('../lib/security');
const { createRequest } = require('../lib/services');
const { REQUEST_CATEGORIES } = require('../lib/domain');

const router = express.Router();
const submitLimiter = rateLimit({ windowMs: 60 * 60e3, max: 10 });

async function orgBySlug(slug) {
  const org = await db.get('SELECT * FROM organizations WHERE slug = ?', String(slug));
  if (!org || !org.public_reporting) throw notFound('Reporting portal');
  return org;
}

router.get('/:slug', h(async (req, res) => {
  const org = await orgBySlug(req.params.slug);
  res.json({
    name: org.name, center: [org.center_lat, org.center_lng], categories: REQUEST_CATEGORIES,
    zones: await db.all('SELECT id, name FROM zones WHERE org_id = ? ORDER BY name', org.id),
  });
}));

router.post('/:slug/requests', submitLimiter, h(async (req, res) => {
  const org = await orgBySlug(req.params.slug);
  // Honeypot field: bots fill it, humans never see it.
  if (req.body && req.body.website) throw new HttpError(400, 'Rejected');
  const v = validate(req.body, {
    category: { type: 'string', required: true, enum: Object.keys(REQUEST_CATEGORIES) },
    title: { type: 'string', required: true, max: 160, min: 4 },
    description: { type: 'string', max: 2000 },
    zone_id: { type: 'int' },
    address: { type: 'string', max: 200 },
    lat: { type: 'number', min: -90, max: 90 },
    lng: { type: 'number', min: -180, max: 180 },
    reporter_name: { type: 'string', max: 120 },
    reporter_contact: { type: 'string', max: 120 },
  });
  if (v.zone_id && !(await db.get('SELECT 1 AS x FROM zones WHERE id = ? AND org_id = ?', v.zone_id, org.id))) v.zone_id = null;
  const { ref } = await createRequest(org.id, { ...v, priority: 'medium' }, { source: 'citizen' });
  res.status(201).json({ ref });
}));

/** Status lookup by reference — returns no personal data. */
router.get('/:slug/requests/:ref', h(async (req, res) => {
  const org = await orgBySlug(req.params.slug);
  const r = await db.get(`SELECT id, ref, title, category, status, created_at, updated_at, resolved_at
    FROM service_requests WHERE org_id = ? AND ref = ?`, org.id, String(req.params.ref).toUpperCase());
  if (!r) throw notFound('Request');
  const updates = await db.all(`SELECT type, body, created_at FROM request_events
    WHERE request_id = ? AND type IN ('created','status') ORDER BY id`, r.id);
  delete r.id;
  res.json({ ...r, updates });
}));

module.exports = router;

'use strict';
/**
 * Domain constants and business rules shared by the API, seeder and UI (served at /api/meta).
 * Edit here to adapt UrbanPulse to a customer's taxonomy.
 */

// Licensing tiers. null = unlimited.
const PLANS = {
  trial:      { label: 'Trial',      users: 5,    sensors: 100,  assets: 500,   priceNote: 'Free for evaluation' },
  starter:    { label: 'Starter',    users: 10,   sensors: 250,  assets: 2000,  priceNote: 'Estates & small operators' },
  growth:     { label: 'Growth',     users: 50,   sensors: 5000, assets: 50000, priceNote: 'Municipal departments' },
  enterprise: { label: 'Enterprise', users: null, sensors: null, assets: null,  priceNote: 'City-wide & multi-agency' },
};

const ORG_TYPES = { city: 'City authority', estate: 'Estate developer', operator: 'Infrastructure operator' };

const ROLES = {
  admin: 'Admin — full access, users, billing, API keys',
  operator: 'Operator — manage requests, assets, sensors, alerts',
  viewer: 'Viewer — read-only dashboards',
};

const REQUEST_CATEGORIES = {
  pothole: 'Road damage / pothole',
  waste: 'Waste collection',
  streetlight: 'Streetlight fault',
  drainage: 'Drainage / flooding',
  water: 'Water supply',
  traffic: 'Traffic signal / congestion',
  power: 'Power outage',
  other: 'Other',
};

const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
// Resolution target in hours per priority.
const SLA_HOURS = { low: 168, medium: 72, high: 24, urgent: 6 };
const REQUEST_STATUSES = ['new', 'triaged', 'in_progress', 'resolved', 'closed'];
const OPEN_STATUSES = ['new', 'triaged', 'in_progress'];

const ASSET_TYPES = {
  road: 'Road segment',
  bridge: 'Bridge',
  streetlight: 'Streetlight',
  traffic_signal: 'Traffic signal',
  drainage: 'Drainage channel',
  water_main: 'Water main',
  bin_site: 'Waste bin site',
  substation: 'Power substation',
  building: 'Public building',
};
const ASSET_STATUSES = ['operational', 'degraded', 'down', 'maintenance'];

// Sensor kinds with sensible default thresholds. Units are what devices should send.
const SENSOR_KINDS = {
  traffic_flow:   { label: 'Traffic congestion', unit: '%',    low: null, high: 85, module: 'traffic' },
  bin_fill:       { label: 'Bin fill level',     unit: '%',    low: null, high: 80, module: 'waste' },
  air_quality:    { label: 'Air quality (AQI)',  unit: 'AQI',  low: null, high: 150, module: 'environment' },
  water_pressure: { label: 'Water pressure',     unit: 'bar',  low: 1.5, high: 6,   module: 'utilities' },
  water_level:    { label: 'Drain water level',  unit: 'cm',   low: null, high: 70, module: 'utilities' },
  power_load:     { label: 'Power load',         unit: '%',    low: null, high: 90, module: 'utilities' },
};

// When a sensor breaches, which service-request category to auto-raise (null = alert only).
const AUTO_REQUEST = {
  bin_fill: 'waste',
  water_level: 'drainage',
  water_pressure: 'water',
  traffic_flow: null,
  air_quality: null,
  power_load: 'power',
};

module.exports = {
  PLANS, ORG_TYPES, ROLES, REQUEST_CATEGORIES, PRIORITIES, SLA_HOURS, REQUEST_STATUSES,
  OPEN_STATUSES, ASSET_TYPES, ASSET_STATUSES, SENSOR_KINDS, AUTO_REQUEST,
};

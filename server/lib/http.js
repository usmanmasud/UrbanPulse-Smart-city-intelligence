'use strict';

class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const bad = (msg, details) => new HttpError(400, msg, details);
const notFound = (what = 'Resource') => new HttpError(404, `${what} not found`);
const forbidden = (msg = 'You do not have permission to do that') => new HttpError(403, msg);

/**
 * Tiny schema validator. Spec: { field: { type, required, max, min, enum, default } }
 * Types: string, number, int, bool, email, iso (date/datetime string).
 * Returns only declared fields. With partial=true, missing fields are skipped (for PATCH).
 */
function validate(body, spec, { partial = false } = {}) {
  const src = body && typeof body === 'object' ? body : {};
  const out = {};
  const errors = {};
  for (const [field, rule] of Object.entries(spec)) {
    let v = src[field];
    const missing = v === undefined || v === null || v === '';
    if (missing) {
      if (partial && v === undefined) continue;
      if (rule.required && !partial) { errors[field] = 'is required'; continue; }
      if (rule.default !== undefined && !partial) out[field] = rule.default;
      else if (src[field] !== undefined) out[field] = null;
      continue;
    }
    switch (rule.type) {
      case 'string':
      case 'email':
        v = String(v).trim();
        if (rule.max && v.length > rule.max) errors[field] = `must be at most ${rule.max} characters`;
        if (rule.min && v.length < rule.min) errors[field] = `must be at least ${rule.min} characters`;
        if (rule.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) errors[field] = 'must be a valid email';
        if (rule.type === 'email') v = v.toLowerCase();
        break;
      case 'number':
      case 'int':
        v = Number(v);
        if (!Number.isFinite(v)) { errors[field] = 'must be a number'; break; }
        if (rule.type === 'int' && !Number.isInteger(v)) errors[field] = 'must be a whole number';
        if (rule.min !== undefined && v < rule.min) errors[field] = `must be ≥ ${rule.min}`;
        if (rule.max !== undefined && v > rule.max) errors[field] = `must be ≤ ${rule.max}`;
        break;
      case 'bool':
        v = v === true || v === 'true' || v === 1 || v === '1' || v === 'on';
        break;
      case 'iso':
        if (Number.isNaN(Date.parse(v))) errors[field] = 'must be a valid date';
        else v = String(v);
        break;
      default:
        throw new Error(`Unknown type ${rule.type}`);
    }
    if (rule.enum && !rule.enum.includes(v)) errors[field] = `must be one of: ${rule.enum.join(', ')}`;
    out[field] = v;
  }
  if (Object.keys(errors).length) {
    const first = Object.entries(errors)[0];
    throw bad(`${first[0]} ${first[1]}`, errors);
  }
  return out;
}

/** Wrap a sync or async route handler so thrown errors reach the error middleware. */
const h = (fn) => (req, res, next) => {
  try {
    const r = fn(req, res, next);
    if (r && typeof r.catch === 'function') r.catch(next);
  } catch (e) { next(e); }
};

const nowIso = () => new Date().toISOString();

function toCsv(rows, columns) {
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    // Neutralize spreadsheet formula injection.
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.join(',')];
  for (const r of rows) lines.push(columns.map((c) => cell(r[c])).join(','));
  return lines.join('\r\n');
}

module.exports = { HttpError, bad, notFound, forbidden, validate, h, nowIso, toCsv };

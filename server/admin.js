'use strict';
/**
 * Platform-operator CLI (for the UrbanPulse team, not customers).
 *
 *   npm run admin -- orgs                      List customer organizations and usage
 *   npm run admin -- set-plan <slug> <plan>    Change licence: trial | starter | growth | enterprise
 *   npm run admin -- extend-trial <slug> <days>
 *   npm run admin -- backup [file]             Consistent online backup of the database
 */
const path = require('node:path');
const db = require('./db');
const { PLANS } = require('./lib/domain');

const [cmd, ...args] = process.argv.slice(2);
db.open();
const d = db.get();

function org(slug) {
  const o = d.prepare('SELECT * FROM organizations WHERE slug = ?').get(slug);
  if (!o) { console.error(`No organization with slug "${slug}"`); process.exit(1); }
  return o;
}

switch (cmd) {
  case 'orgs': {
    const rows = d.prepare(`SELECT o.slug, o.name, o.type, o.plan, substr(o.trial_ends_at,1,10) AS trial_ends,
      (SELECT COUNT(*) FROM users u WHERE u.org_id = o.id) AS users,
      (SELECT COUNT(*) FROM sensors s WHERE s.org_id = o.id) AS sensors,
      (SELECT COUNT(*) FROM service_requests r WHERE r.org_id = o.id) AS requests,
      substr(o.created_at,1,10) AS created FROM organizations o ORDER BY o.id`).all();
    console.table(rows);
    break;
  }
  case 'set-plan': {
    const [slug, plan] = args;
    if (!PLANS[plan]) { console.error(`Plan must be one of: ${Object.keys(PLANS).join(', ')}`); process.exit(1); }
    const o = org(slug);
    d.prepare('UPDATE organizations SET plan = ?, trial_ends_at = CASE WHEN ? = \'trial\' THEN trial_ends_at ELSE NULL END WHERE id = ?').run(plan, plan, o.id);
    console.log(`${o.name}: ${o.plan} → ${plan}`);
    break;
  }
  case 'extend-trial': {
    const [slug, days] = args;
    const o = org(slug);
    const base = Math.max(Date.now(), Date.parse(o.trial_ends_at || 0) || 0);
    const until = new Date(base + Number(days || 14) * 86400e3).toISOString();
    d.prepare("UPDATE organizations SET plan = 'trial', trial_ends_at = ? WHERE id = ?").run(until, o.id);
    console.log(`${o.name}: trial extended to ${until.slice(0, 10)}`);
    break;
  }
  case 'backup': {
    const file = path.resolve(args[0] || `backup-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
    d.prepare('VACUUM INTO ?').run(file);
    console.log(`Backup written to ${file}`);
    break;
  }
  default:
    console.log('Commands: orgs | set-plan <slug> <plan> | extend-trial <slug> <days> | backup [file]');
}
db.close();

# UrbanPulse — Smart city intelligence

A city operations platform that pulls **sensor data, infrastructure records and service requests** into one live dashboard. It is built for city authorities, estate developers and infrastructure operators, and sold as a government or enterprise licence.

| | |
|---|---|
| **Problem** | Urban authorities lack integrated information about traffic, waste, public infrastructure and service delivery. |
| **Solution** | One multi-tenant platform: IoT ingest → automatic alerts → service-request workflow with SLAs → live dashboards and a citizen portal. |
| **Customers** | City authorities, estate developers, infrastructure operators. |
| **Revenue** | Licence tiers (Trial → Starter → Growth → Enterprise), enforced in the product. |

---

## Quick start (2 minutes)

Requirements: **Node.js 20 or newer**. Nothing else is needed: locally the database is a SQLite file. In production it can be a hosted [Turso](https://turso.tech) database (SQLite-compatible) with no code changes.

```bash
npm install
npm run seed      # creates a fully populated demo city (prints logins + an API key)
npm start         # http://localhost:3000
```

The marketing landing page is at **http://localhost:3000** and the app at **http://localhost:3000/app**. Sign in with **demo@urbanpulse.local / demo1234**. Other demo logins: `operator@…` (operator) and `viewer@…` (read-only).

To watch live data flow in, run the bundled sensor simulator in a second terminal. Use the API key that `npm run seed` printed:

```bash
# macOS/Linux
UP_API_KEY=up_xxx npm run simulate
# Windows PowerShell
$env:UP_API_KEY="up_xxx"; npm run simulate
```

The citizen reporting portal for the demo is at **http://localhost:3000/report/demo-city**.

---

## What's in the product

| Module | What it does |
|---|---|
| **Operations overview** | KPIs (open requests, SLA compliance, time to resolve, alerts, congestion, bins to collect, sensor health), a live map, request trends, a category breakdown and a zone health table. Refreshes every 60 seconds. |
| **City map** | Requests (by priority), sensors (by alert or offline state) and assets (by condition) on OpenStreetMap, with toggleable layers. |
| **Service requests** | Full ticket workflow: new → triaged → in progress → resolved → closed. Covers assignment, priorities with SLA targets (urgent 6h, high 24h, medium 72h, low 7d), overdue tracking, a staff activity timeline, filters, search and CSV export. |
| **Alerts** | Threshold breaches (graded warning / serious / critical) and offline-device alerts. Staff can acknowledge or resolve them; alerts clear automatically when readings recover. |
| **Traffic** | City-wide congestion, hotspots, per-zone hourly trends (24h / 3d / 7d), the typical daily profile, the busiest corridors and a sensor table. |
| **Waste** | Bins needing collection, a collection-run list grouped by zone that skips bins which already have an open order, one-click collection orders, fill trends and averages by zone. |
| **Infrastructure** | An asset registry (roads, bridges, streetlights, signals, drains, water mains, substations, buildings) with condition, inspection backlog, linked sensors and requests, and CSV export. |
| **Sensors** | Device registry with thresholds, live status, history charts (6h / 24h / 7d) and integration docs. |
| **Citizen portal** | A public `/report/<org>` page. Residents report an issue, pin it on a map and track it by reference number. No personal data is exposed when tracking. |
| **Settings** | Organization profile and map centre, zones, team and roles, API keys, plan usage, audit log and password change. |

### How the parts connect
1. A device posts a reading to `/api/v1/ingest` using an org API key.
2. If the reading crosses the sensor's threshold, an **alert** opens. One alert is kept per sensor, and it escalates if the value worsens.
3. For bin, drain, water and power sensors, a **service request** is raised automatically and linked to the sensor and asset.
4. When the field team resolves the request, its alert resolves too. If the readings recover first, the alert clears on its own.
5. A sensor that stops reporting for `SENSOR_OFFLINE_MINUTES` raises an offline alert. The alert clears when the sensor reports again.

### Multi-tenancy, roles and licensing
- Each customer is an **organization**. Every query is scoped to the org, and cross-tenant references are rejected (this is covered by tests).
- Roles: **admin** (everything, including users, API keys and settings), **operator** (requests, assets, sensors, alerts) and **viewer** (read-only).
- Plan limits on users, sensors and assets are enforced by the API (HTTP 402) and shown under Settings → Plan & usage. Edit the tiers in [server/lib/domain.js](server/lib/domain.js).
- Self-service sign-up creates a 30-day trial. Your team manages licences with the admin CLI:

```bash
npm run admin -- orgs                          # customers + usage
npm run admin -- set-plan <slug> growth        # trial | starter | growth | enterprise
npm run admin -- extend-trial <slug> 14
npm run admin -- backup ./backups/today.db     # local SQLite backup (Turso has its own backups)
```

---

## Integrating devices and systems

Create a key in **Settings → API keys** and send readings:

```bash
curl -X POST https://your-host/api/v1/ingest \
  -H "X-API-Key: up_xxx" -H "Content-Type: application/json" \
  -d '{"readings":[{"sensor":"TRF-001","value":72.5},{"sensor":"BIN-001","value":91,"recorded_at":"2026-01-01T10:00:00Z"}]}'
```

- You can send up to 1,000 readings per request. The response lists the result for each reading, including any alert opened or resolved.
- **Auto-registration:** add `"kind"` (`traffic_flow`, `bin_fill`, `air_quality`, `water_pressure`, `water_level`, `power_load`) and optionally `"name"`, `"lat"` and `"lng"`. Unknown device IDs are then created on first contact with default thresholds.
- **Push service requests** from call centres, chatbots or 311 systems:

```bash
curl -X POST https://your-host/api/v1/requests -H "X-API-Key: up_xxx" -H "Content-Type: application/json" \
  -d '{"category":"pothole","title":"Pothole on Main St","address":"12 Main St","priority":"high"}'
```

[server/simulate.js](server/simulate.js) is a working reference client to give hardware partners.

### Internal REST API (used by the web app; session cookie auth)
| Area | Endpoints |
|---|---|
| Auth | `POST /api/auth/signup`, `/login`, `/logout`, `/password` · `GET /api/auth/me` |
| Requests | `GET/POST /api/requests` · `GET/PATCH/DELETE /api/requests/:id` · `GET /api/requests/export.csv` |
| Assets | `GET/POST /api/assets` · `GET/PATCH/DELETE /api/assets/:id` · `GET /api/assets/export.csv` |
| Sensors | `GET/POST /api/sensors` · `GET/PATCH/DELETE /api/sensors/:id` · `GET /api/sensors/:id/readings?hours=&bucket=` |
| Dashboards | `GET /api/dashboard/summary`, `/api/dashboard/map`, `/api/dashboard/series?kind=&hours=&zone_id=` |
| Alerts | `GET /api/alerts?status=` · `PATCH /api/alerts/:id` |
| Org | `GET/PATCH /api/org` · zones, users, api-keys, audit under `/api/org/*` |
| Public | `GET /api/public/:slug` · `POST /api/public/:slug/requests` · `GET /api/public/:slug/requests/:ref` |

---

## Deploying

### Free: Render + Turso (no card)
Render runs the app on its free tier, and Turso stores the data on its free tier. Render's free disk is wiped on every restart, so the database must live in Turso.

1. **Turso:** sign up at [turso.tech](https://turso.tech) and create a database, choosing a region near your users. Copy its **URL** (`libsql://…`) and create an **auth token**.
2. **Render:** sign up at [render.com](https://render.com) with GitHub. Choose **New → Blueprint**, pick this repository, and paste the Turso URL and token into `DATABASE_URL` and `DATABASE_AUTH_TOKEN`. [render.yaml](render.yaml) sets everything else.
3. Open the `https://<name>.onrender.com` URL Render gives you. The tables are created on first start. With `SEED_DEMO=true`, the demo city is created as well.

Free-tier trade-offs: the app sleeps after 15 minutes without visitors, and the first visit after that takes about a minute. Background checks (offline sensors) run only while the app is awake. Every push to `main` redeploys automatically.

**Public demo mode** (`SEED_DEMO=true`): visitors can sign in to the demo city with the shared logins. For that org only, settings, team, API keys, password changes and deletes are locked, and it rebuilds itself every 24 hours. Customers' own organizations are unaffected. Set `SEED_DEMO=false` to turn this off.

### Docker (any host with persistent storage)
```bash
docker compose up -d --build
docker compose exec urbanpulse node server/seed.js   # optional demo data
```
Data lives in the `urbanpulse-data` volume (`/data/urbanpulse.db`).

### Any Node host (VM, Render, Railway, Fly.io…)
```bash
npm ci --omit=dev
cp .env.example .env      # adjust
npm start
```
Put it behind HTTPS (a reverse proxy, or the platform's TLS), then set `COOKIE_SECURE=true` and `TRUST_PROXY=true`. Mount persistent storage at the `DB_FILE` path. Health check: `GET /healthz`.

### Configuration
See [.env.example](.env.example). The main settings are `PORT`, `DB_FILE`, `CONTACT_EMAIL` (the landing page's "Talk to sales" address), `COOKIE_SECURE`, `TRUST_PROXY`, `ALLOW_SIGNUP`, `TRIAL_DAYS`, `SENSOR_OFFLINE_MINUTES` and `READING_RETENTION_DAYS`.

---

## Architecture

```
server/
  index.js          HTTP server + background jobs (offline detection, retention, session cleanup)
  app.js            Express app, security headers, routing
  db.js             Schema + migrations; libSQL client (local SQLite file or Turso)
  lib/domain.js     Plans, categories, SLAs, asset types, sensor kinds: edit to fit a customer
  lib/services.js   Business rules: request creation, ingest + alert engine, plan limits, audit
  lib/auth.js       Sessions (HttpOnly cookie), roles, API-key auth
  routes/           auth, org, requests, assets, sensors (+ ingest), dashboard (+ alerts), public
  seed.js           Demo city generator · simulate.js device simulator · admin.js operator CLI
public/             landing.html (marketing site at /) · index.html (app at /app) · report.html (citizen portal);
                    no-build vanilla-JS single-page app; charts are dependency-free SVG; maps use Leaflet
test/               API test suite (node:test): npm test
```

**Dependencies:** `express`, `leaflet` and `@libsql/client` only.

**Security:** scrypt password hashing; sessions stored as hashed tokens; SameSite=Strict HttpOnly cookies plus an Origin check on writes; API keys stored as hashes and shown once; strict CSP; per-tenant scoping on every query; rate limits on login, sign-up, the public portal and ingest; a honeypot on the public form; CSV formula-injection protection; an audit log of changes.

---

## Known limits and next steps

These are deliberate scope cuts for a first release. Plan them in as customers grow:

- **Scale:** in-memory rate limiting is designed for a **single instance**. That comfortably handles a city's worth of sensors at minute-level cadence. For multi-instance or very high-frequency ingest, move to PostgreSQL/TimescaleDB and a shared rate-limit store. All SQL lives in `server/routes` and `server/lib`.
- **No email or SMS yet:** new users and password resets get a one-time temporary password for the admin to pass on. Add an email or SMS provider (and citizen status notifications) when you choose one.
- **No photo uploads** on requests or the citizen portal yet.
- **No SSO/SAML**, which many government buyers will ask for. **No billing integration**: licences are set with the admin CLI.
- Map tiles come from the public OpenStreetMap servers. For production traffic, use a commercial tile provider or self-host tiles, in line with OSM's tile usage policy.

## Development
```bash
npm run dev    # auto-restart on change
npm test       # API test suite (in-memory DB)
```

# UDP Sanity Dashboard

A configurable Oracle-driven sanity dashboard for UDP. Widgets (Unbarring Trend, Barring Trend,
Notification Trend, Event Trend, Unbarring/Barring/Resumption Pendency, …) are fully managed from
the GUI: add / edit / delete, tweak the Oracle SQL, chart type, colour, refresh rate, warning /
critical thresholds. Multiple Oracle connections are supported with a test-connection button and
an in-header active-DB switcher.

## Stack

- **Backend**: Node.js + Express, [`oracledb`](https://oracle.github.io/node-oracledb/) driver
  (thin mode by default), [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3) for
  local config storage, JWT auth, bcrypt.
- **Frontend**: React 18 + TypeScript, Vite, TailwindCSS, Recharts, Framer Motion,
  Lucide icons, React Router, react-hot-toast.
- **Storage**: SQLite file at `backend/data/app.db` (users, DB connections, scenarios,
  theme, curl endpoints, LOBs & actions).

## Quick start (Windows / PowerShell)

```powershell
# 1. Install everything (backend + frontend)
npm run install:all

# 2. (Optional) copy env template
Copy-Item backend\.env.example backend\.env

# 3. Start both services with hot reload
npm run dev
# Backend:  http://localhost:4000
# Frontend: http://localhost:5173  (proxies /api to the backend)
```

For a **production build** (single node process serving the SPA):

```powershell
npm run build:frontend
npm run start:backend
# → open http://localhost:4000
```

## Default credentials

```
username: admin
password: admin123
```

Change them from **Settings → Users** (or add more users).

## Oracle client (thin vs thick)

`node-oracledb` v6+ runs in **thin mode** out of the box (no Instant Client required) and works
with Oracle DB 12.1+.

If your Oracle version is older or you need Kerberos / advanced network features, install the
[Oracle Instant Client](https://www.oracle.com/database/technologies/instant-client/downloads.html)
and point the backend at it:

```powershell
# In backend/.env
ORACLE_CLIENT_DIR=C:\oracle\instantclient_21_15
```

## What you can do

### Dashboard
- Auto-refreshing widgets (per-scenario refresh interval).
- Category filter chips (Trend / Pendency / KPI / whatever categories you invent).
- Warning / Critical badges based on thresholds.
- Multiple chart types: **line, bar, area, pie, KPI, gauge, table**.

### Settings → Oracle DB
- Add / edit / delete Oracle connections (name, host, port, service, user, password).
- **Test Connection** (form-level or per-row).
- **Set Active** — the header pill and dashboard widgets execute against the active DB.

### Settings → Query Scenarios
- CRUD for every widget.
- Full SQL editor with **Run Preview** against the active DB.
- Fields: label field, value field, refresh seconds, thresholds & direction, colour, unit,
  grid width, chart type, enable/disable.
- Grouped by category, per-row toggle to hide/show on the dashboard.
- **Duplicate** scenarios for quick variants.

### Settings → Curl Endpoints
- Manage reusable HTTP endpoints (bulk repush APIs, health checks, hooks…).

### Settings → LOBs & Actions
- Configure the Lines-Of-Business and available actions used by the Bulk Repush flow.

### Settings → Users
- Add / edit / delete users, assign `admin` or `user` role.

### Settings → Theme & App
- Change the app title, primary/accent colours, and header gradient — applied live.

## Directory layout

```
UDP_Sanity_dashboard/
├─ backend/
│  ├─ src/
│  │  ├─ db/store.js         # sqlite schema + seed defaults
│  │  ├─ services/oracle.js  # oracledb wrapper + test connection
│  │  ├─ middleware/auth.js  # JWT
│  │  ├─ routes/
│  │  │  ├─ auth.js
│  │  │  ├─ connections.js
│  │  │  ├─ scenarios.js
│  │  │  └─ settings.js
│  │  └─ server.js
│  ├─ data/                  # sqlite db (auto-created)
│  └─ package.json
├─ frontend/
│  ├─ src/
│  │  ├─ components/         # Header, Widget, Modal, ...
│  │  ├─ context/            # Auth / Theme / Connections
│  │  ├─ pages/
│  │  │  ├─ Login.tsx
│  │  │  ├─ Dashboard.tsx
│  │  │  ├─ Settings.tsx
│  │  │  └─ settings/…       # OracleSettings, ScenariosSettings, ...
│  │  └─ lib/                # api client + types
│  ├─ public/assets/         # brand images (amdocs, airtel, login-bg)
│  └─ package.json
├─ package.json              # concurrent dev runner
└─ README.md
```

## API surface (all under `/api`, JWT-auth except `/auth/login` & `/health`)

| Method | Path                                    | Purpose |
| ------ | --------------------------------------- | ------- |
| POST   | `/auth/login`                           | Get JWT |
| GET    | `/auth/me`                              | Current user |
| GET/POST/PUT/DELETE | `/connections`             | Oracle connection CRUD |
| POST   | `/connections/test`                     | Test an ad-hoc config |
| POST   | `/connections/:id/test`                 | Test saved connection |
| POST   | `/connections/:id/activate`             | Mark as active |
| GET/POST/PUT/DELETE | `/scenarios`               | Scenario CRUD |
| POST   | `/scenarios/:id/run`                    | Run a scenario against active DB |
| POST   | `/scenarios/run-adhoc`                  | Run any SQL against active DB (used by editor preview) |
| GET/PUT | `/settings/theme`                      | Theme JSON |
| GET/POST/PUT/DELETE | `/settings/curls`          | Curl endpoints |
| GET/POST/PUT/DELETE | `/settings/lobs`           | LOBs & actions |
| GET/POST/PUT/DELETE | `/settings/users`          | Users (admin) |

## Notes

- Widgets ship with harmless **`DBMS_RANDOM`** sample queries so the UI works before you point
  it at your real UDP schema. Replace the SQL in **Settings → Query Scenarios** to reflect your
  actual Oracle tables.
- The header, background gradient, and login art match the reference "UDP REPUSH CONSOLE"
  screenshot; branding assets are in `frontend/public/assets/`.

const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const initSqlJs = require('sql.js');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const dbFile = path.join(DATA_DIR, 'app.db');

function uid() {
  return crypto.randomBytes(9).toString('hex');
}

// sql.js is async to initialize. We block the module load with a
// synchronous-looking init that resolves quickly. Requiring this module
// gives back a promise-of-store; the server.js awaits it before listening.

let sqlDb;
let saveTimer = null;
let saving = false;
let saveAgain = false;
let readers = 0;
let saveHeld = false;

function holdSave() {
  readers += 1;
}

function releaseSave() {
  readers = Math.max(0, readers - 1);
  if (readers === 0 && saveHeld) {
    saveHeld = false;
    setImmediate(saveNow);
  }
}

function saveNow() {
  if (!sqlDb) return;
  if (readers > 0) {
    saveHeld = true;
    return;
  }
  if (saving) {
    saveAgain = true;
    return;
  }
  saving = true;
  let data;
  try {
    data = sqlDb.export();
  } catch (e) {
    saving = false;
    console.error('[store] export failed:', e.message);
    return;
  }
  fs.writeFile(dbFile, Buffer.from(data), (err) => {
    saving = false;
    if (err) console.error('[store] save failed:', err.message);
    if (saveAgain) {
      saveAgain = false;
      scheduleSave();
    }
  });
}
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    setImmediate(saveNow);
  }, 20000);
}

function buildParams(args) {
  // Emulate better-sqlite3 behaviour:
  //   .run('a', 'b')                -> positional [a, b]
  //   .run(['a', 'b'])              -> positional [a, b]
  //   .run({ id, name })            -> named object (SQL uses @id, @name)
  if (args.length === 0) return undefined;
  if (args.length === 1) {
    const v = args[0];
    if (v === null || v === undefined) return undefined;
    if (Array.isArray(v)) return v;
    if (typeof v === 'object' && !(v instanceof Buffer)) {
      // Convert @name / :name / $name style — sql.js expects `:name`
      const named = {};
      for (const k of Object.keys(v)) named[':' + k] = v[k];
      return named;
    }
    return [v];
  }
  return args;
}

// Convert @name references in SQL to :name (sql.js supports :name, @name, $name)
// so both forms work. sql.js actually supports all three, but to be safe we
// translate incoming SQL @name -> :name when we detect named params.
function normalizeSql(sql, params) {
  if (params && !Array.isArray(params) && typeof params === 'object') {
    // Any @word in SQL becomes :word for sql.js
    return sql.replace(/@([A-Za-z_][A-Za-z0-9_]*)/g, ':$1');
  }
  return sql;
}

function makeStatement(sql) {
  return {
    run(...args) {
      const params = buildParams(args);
      const s = normalizeSql(sql, params);
      const stmt = sqlDb.prepare(s);
      try {
        if (params) stmt.bind(params);
        stmt.step();
        const changes = sqlDb.getRowsModified();
        // lastInsertRowid via last_insert_rowid()
        const lastRow = sqlDb.exec('SELECT last_insert_rowid() AS id');
        const lastInsertRowid = lastRow[0]?.values?.[0]?.[0] ?? 0;
        scheduleSave();
        return { changes, lastInsertRowid };
      } finally {
        stmt.free();
      }
    },
    get(...args) {
      const params = buildParams(args);
      const s = normalizeSql(sql, params);
      const stmt = sqlDb.prepare(s);
      try {
        if (params) stmt.bind(params);
        if (stmt.step()) return stmt.getAsObject();
        return undefined;
      } finally {
        stmt.free();
      }
    },
    all(...args) {
      const params = buildParams(args);
      const s = normalizeSql(sql, params);
      const stmt = sqlDb.prepare(s);
      const rows = [];
      try {
        if (params) stmt.bind(params);
        while (stmt.step()) rows.push(stmt.getAsObject());
      } finally {
        stmt.free();
      }
      return rows;
    },
  };
}

const db = {
  prepare(sql) {
    return makeStatement(sql);
  },
  exec(sql) {
    sqlDb.exec(sql);
    scheduleSave();
  },
  pragma() {
    /* no-op — sql.js has no journal_mode/WAL support */
  },
  transaction(fn) {
    return (...args) => {
      sqlDb.exec('BEGIN');
      try {
        const r = fn(...args);
        sqlDb.exec('COMMIT');
        scheduleSave();
        return r;
      } catch (e) {
        try {
          sqlDb.exec('ROLLBACK');
        } catch (_) {}
        throw e;
      }
    };
  },
};

async function initStore() {
  const SQL = await initSqlJs({
    // resolve WASM file location from the installed package
    locateFile: (file) => require.resolve(`sql.js/dist/${file}`),
  });

  if (fs.existsSync(dbFile)) {
    const buf = fs.readFileSync(dbFile);
    sqlDb = new SQL.Database(buf);
  } else {
    sqlDb = new SQL.Database();
  }

  db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  full_name TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS db_connections (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 1521,
  service_name TEXT NOT NULL,
  username TEXT NOT NULL,
  password TEXT NOT NULL,
  is_active INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS scenarios (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT DEFAULT 'General',
  description TEXT,
  query TEXT NOT NULL,
  chart_type TEXT DEFAULT 'line',
  value_field TEXT,
  label_field TEXT,
  refresh_seconds INTEGER DEFAULT 60,
  threshold_warning REAL,
  threshold_critical REAL,
  threshold_direction TEXT DEFAULT 'above',
  alert_popup_enabled INTEGER DEFAULT 0,
  alert_popup_ignore_minutes INTEGER DEFAULT 60,
  alert_desktop_enabled INTEGER DEFAULT 0,
  alert_desktop_cooldown_seconds INTEGER DEFAULT 60,
  alert_sound_enabled INTEGER DEFAULT 0,
  alert_on_warning INTEGER DEFAULT 0,
  alert_on_critical INTEGER DEFAULT 0,
  alert_sound_preset TEXT DEFAULT 'alarm',
  alert_sound_cooldown_seconds INTEGER DEFAULT 60,
  alert_sound_volume REAL DEFAULT 0.5,
  color TEXT DEFAULT '#e60023',
  unit TEXT,
  enabled INTEGER DEFAULT 1,
  position INTEGER DEFAULT 0,
  width INTEGER DEFAULT 6,
  table_config TEXT,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS curl_endpoints (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  method TEXT DEFAULT 'GET',
  url TEXT NOT NULL,
  headers TEXT,
  body TEXT,
  description TEXT,
  scenario_id TEXT,
  enabled INTEGER DEFAULT 1,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS repush_scenarios (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  query_sql TEXT NOT NULL,
  bind_names TEXT,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS repush_lobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  flow_code TEXT,
  position INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS repush_actions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  url_segment TEXT,
  steps TEXT,
  requires_step INTEGER DEFAULT 0,
  procedure_id TEXT,
  position INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS repush_procedures (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  timeout_sec INTEGER DEFAULT 60,
  enabled INTEGER DEFAULT 1,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS repush_action_steps (
  id TEXT PRIMARY KEY,
  action_id TEXT NOT NULL,
  name TEXT NOT NULL,
  position INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS repush_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT,
  finished_at TEXT,
  status TEXT DEFAULT 'running',
  lob_name TEXT,
  action_name TEXT,
  flow_name TEXT,
  scenario_name TEXT,
  mode TEXT,
  notes TEXT,
  total INTEGER DEFAULT 0,
  ok_count INTEGER DEFAULT 0,
  fail_count INTEGER DEFAULT 0,
  triggered_by TEXT
);

CREATE TABLE IF NOT EXISTS repush_results (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  order_id TEXT,
  status TEXT,
  http_status INTEGER,
  detail TEXT,
  elapsed_ms INTEGER,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS lobs_actions (
  id TEXT PRIMARY KEY,
  lob TEXT NOT NULL,
  action TEXT NOT NULL,
  description TEXT,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS clearance_jobs (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  connection_id TEXT NOT NULL,
  target_system TEXT NOT NULL,
  select_query TEXT NOT NULL,
  required_field TEXT,
  endpoint_url TEXT NOT NULL,
  http_method TEXT DEFAULT 'POST',
  skip_http INTEGER DEFAULT 0,
  headers TEXT,
  request_body_template TEXT,
  route_column TEXT,
  endpoint_routes TEXT,
  pre_sql TEXT,
  post_success_sql TEXT,
  before_count_query TEXT,
  after_count_query TEXT,
  heal_rules TEXT,
  enabled INTEGER DEFAULT 1,
  section TEXT DEFAULT 'reco',
  schedule_type TEXT DEFAULT 'manual',
  schedule_interval_minutes INTEGER DEFAULT 15,
  schedule_cron TEXT,
  max_rows INTEGER DEFAULT 100,
  last_run_at TEXT,
  last_run_status TEXT,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS clearance_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  started_at TEXT DEFAULT CURRENT_TIMESTAMP,
  finished_at TEXT,
  status TEXT DEFAULT 'running',
  triggered_by TEXT,
  rows_total INTEGER DEFAULT 0,
  rows_processed INTEGER DEFAULT 0,
  rows_success INTEGER DEFAULT 0,
  rows_failed INTEGER DEFAULT 0,
  rows_skipped INTEGER DEFAULT 0,
  log TEXT,
  error TEXT
);

CREATE TABLE IF NOT EXISTS sanity_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT,
  finished_at TEXT,
  status TEXT,
  triggered_by TEXT,
  connection_name TEXT,
  window_minutes INTEGER,
  query_count INTEGER DEFAULT 0,
  ok_count INTEGER DEFAULT 0,
  warn_count INTEGER DEFAULT 0,
  crit_count INTEGER DEFAULT 0,
  fail_count INTEGER DEFAULT 0,
  summary TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sanity_queries (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  query_sql TEXT NOT NULL,
  enabled INTEGER DEFAULT 1,
  position INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`);

  // Lightweight migration for older DBs that were seeded before
  // the table_config column existed.
  try {
    db.exec("ALTER TABLE scenarios ADD COLUMN table_config TEXT");
  } catch (_) {
    /* column already exists */
  }
  // Migrations for clearance_jobs count columns
  try { db.exec("ALTER TABLE clearance_jobs ADD COLUMN before_count_query TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE clearance_jobs ADD COLUMN after_count_query TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE clearance_jobs ADD COLUMN schedule_cron TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE clearance_jobs ADD COLUMN route_column TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE clearance_jobs ADD COLUMN endpoint_routes TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE clearance_jobs ADD COLUMN section TEXT DEFAULT 'reco'"); } catch (_) {}
  try { db.exec("ALTER TABLE clearance_jobs ADD COLUMN skip_http INTEGER DEFAULT 0"); } catch (_) {}
  try { db.exec("ALTER TABLE clearance_jobs ADD COLUMN run_inputs TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE clearance_jobs ADD COLUMN heal_rules TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN alert_popup_enabled INTEGER DEFAULT 0"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN alert_popup_ignore_minutes INTEGER DEFAULT 60"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN alert_desktop_enabled INTEGER DEFAULT 0"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN alert_desktop_cooldown_seconds INTEGER DEFAULT 60"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN alert_sound_enabled INTEGER DEFAULT 0"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN alert_on_warning INTEGER DEFAULT 0"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN alert_on_critical INTEGER DEFAULT 0"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN alert_sound_preset TEXT DEFAULT 'alarm'"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN alert_sound_cooldown_seconds INTEGER DEFAULT 60"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN alert_sound_volume REAL DEFAULT 0.5"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN detail_query TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN chart_layout TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN status_row TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN lob TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN kpi_row INTEGER"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN kpi_slot INTEGER"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN teams_alert TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN teams_last_sent_at TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN email_on_warning INTEGER DEFAULT 0"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN email_on_critical INTEGER DEFAULT 0"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN email_subject TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN email_body TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN webhook_on_warning INTEGER DEFAULT 0"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN webhook_on_critical INTEGER DEFAULT 0"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN webhook_last_sent_at TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN webhook_subject TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN webhook_body TEXT"); } catch (_) {}
  db.exec(`CREATE TABLE IF NOT EXISTS webhook_outbox (
    id TEXT PRIMARY KEY,
    alert_id TEXT,
    card TEXT,
    state TEXT,
    detail TEXT,
    created_at TEXT,
    updated_at TEXT
  )`);
  try { db.exec("ALTER TABLE scenarios ADD COLUMN check_heading TEXT"); } catch (_) {}
  try {
    const assignHeading = db.prepare(
      `UPDATE scenarios SET check_heading = ?
       WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))
         AND (check_heading IS NULL OR TRIM(check_heading) = '')`
    );
    const knownHeadings = [
      ['Payment received order not created', ['Barring BLACK', 'Barring Mobility', 'Barring Telemedia', 'Resumption BLACK', 'Resumption Mobility', 'Resumption Telemedia', 'Unbarring BLACK', 'Unbarring Mobility', 'Unbarring Telemedia']],
      ['Provisioning in progress (PIP)', ['Mobility PIP (BARRING)', 'Mobility PIP (UNBARRING)', 'Mobility PIP (RESUMPTION)', 'Telemedia PIP (BARRING)', 'Telemedia PIP (RESUMPTION)', 'Telemedia PIP (UNBARRING)']],
      ['RETRIABLE ERROR', ['M2M RETRIABLE ERROR LOG']],
    ];
    knownHeadings.forEach(([heading, names]) => {
      names.forEach((name) => assignHeading.run(heading, name));
    });
  } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN graph_query TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN graph_type TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN graph_label_field TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN graph_value_field TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN kpi_left_label TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN kpi_left_query TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN kpi_right_label TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE scenarios ADD COLUMN kpi_right_query TEXT"); } catch (_) {}
  db.exec(`CREATE TABLE IF NOT EXISTS alert_history (
    id TEXT PRIMARY KEY,
    created_at TEXT,
    scenario_id TEXT,
    scenario_name TEXT,
    category TEXT,
    level TEXT,
    channel TEXT,
    status TEXT,
    subject TEXT,
    body TEXT,
    recipients TEXT,
    detail TEXT,
    value TEXT,
    payload TEXT
  )`);
  try { db.exec('ALTER TABLE alert_history ADD COLUMN acknowledged_by TEXT'); } catch (_) {}
  try { db.exec('ALTER TABLE alert_history ADD COLUMN acknowledged_at TEXT'); } catch (_) {}
  try { db.exec('ALTER TABLE alert_history ADD COLUMN resolved_at TEXT'); } catch (_) {}
  try {
    const copied = db.prepare('SELECT value FROM settings WHERE key = ?').get('email_criteria_copied');
    if (!copied) {
      db.prepare(
        'UPDATE scenarios SET email_on_warning = COALESCE(alert_on_warning, 0), email_on_critical = COALESCE(alert_on_critical, 0)'
      ).run();
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('email_criteria_copied', '1');
    }
  } catch (_) {}
  try { db.exec("ALTER TABLE sanity_runs ADD COLUMN window_minutes INTEGER"); } catch (_) {}
  try { db.exec("ALTER TABLE curl_endpoints ADD COLUMN scenario_id TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE curl_endpoints ADD COLUMN enabled INTEGER DEFAULT 1"); } catch (_) {}
  try { db.exec("ALTER TABLE repush_actions ADD COLUMN requires_step INTEGER DEFAULT 0"); } catch (_) {}
  try { db.exec("ALTER TABLE repush_actions ADD COLUMN procedure_id TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE repush_scenarios ADD COLUMN bind_names TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE repush_results ADD COLUMN request_json TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN areas TEXT"); } catch (_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0"); } catch (_) {}
  try { db.prepare("UPDATE users SET role = 'view' WHERE role = 'user'").run(); } catch (_) {}
  try { db.prepare('UPDATE users SET must_change_password = 0').run(); } catch (_) {}

  seed();
  try {
    ensureSanityTab();
  } catch (err) {
    console.error('[store] Sanity tab setup failed:', err.message);
  }
  pruneRunHistory();
  setTimeout(() => {
    try {
      saveSync();
    } catch (err) {
      console.error('[store] startup save failed:', err.message);
    }
  }, 8000);

  const flush = () => {
    try {
      saveSync();
    } catch (_) {}
  };
  process.on('SIGINT', () => {
    flush();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    flush();
    process.exit(0);
  });
  process.on('exit', flush);

  return { db, uid };
}

function saveSync() {
  if (!sqlDb) return;
  fs.writeFileSync(dbFile, Buffer.from(sqlDb.export()));
}

// ─── "Sanity" dashboard tab ────────────────────────────────────────────────
// One check per LOB (BLACK, MOBILITY, TELEMEDIA) running the UNBARRING / RESUMPTION
// status-count alert query. Created once (flag in settings), so deleting or editing
// them later from Settings → Query Scenarios sticks. The tab is then placed directly
// below "WF Sitting Transaction" in the category order (also once).
const SANITY_CATEGORY = 'Sanity';

const SANITY_LOBS = [
  { lobId: 1, label: 'BLACK', lob: 'BLACK' },
  { lobId: 4, label: 'MOBILITY', lob: 'Mobility' },
  { lobId: 3, label: 'TELEMEDIA', lob: 'Telemedia' },
];

function sanityLobQuery(lobId) {
  return `SELECT
    DECODE(b.LOB_ID,
           1, 'BLACK',
           3, 'TELEMEDIA',
           4, 'MOBILITY',
           'OTHER') AS LOB,
    a.ACTION_NAME,
    a.STATUS,
    COUNT(*) AS TOTAL_COUNT
FROM UDP_USER.order_details@udprpt a
JOIN UDP_USER.DUNNING_profile_details@udprpt b
    ON a.DUNNING_PROFILE_ID = b.DUNNING_PROFILE_ID
WHERE a.START_DATE BETWEEN TRUNC(SYSDATE) AND SYSDATE
  AND a.ACTION_NAME IN ('UNBARRING', 'RESUMPTION')
  AND b.LOB_ID = ${Number(lobId)}
GROUP BY
    b.LOB_ID,
    a.ACTION_NAME,
    a.STATUS
ORDER BY a.ACTION_NAME, a.STATUS`;
}

// Alert rules on the TOTAL_COUNT column, picked by the STATUS of each row.
//   Failed                  -> critical as soon as one order fails
//   Initiated / Soft Success -> warning once 100 or more pile up
function sanityTableConfig() {
  return {
    theme: 'striped',
    density: 'compact',
    fitToWindow: true,
    showTotalRow: true,
    totalRowLabel: 'Total',
    totalColumns: ['TOTAL_COUNT'],
    columnThresholds: [
      {
        columns: ['TOTAL_COUNT'],
        filterColumn: 'STATUS',
        filterOperator: 'equals',
        filterValue: 'Failed',
        label: 'Failed orders',
        direction: 'above',
        critical: 1,
        criticalOperator: '>=',
      },
      {
        columns: ['TOTAL_COUNT'],
        filterColumn: 'STATUS',
        filterOperator: 'in',
        filterValue: 'Initiated,Soft Success',
        label: 'Initiated / Soft Success piling up',
        direction: 'above',
        warning: 100,
        warningOperator: '>=',
      },
    ],
  };
}

function ensureSanityScenarios() {
  const done = db.prepare('SELECT value FROM settings WHERE key = ?').get('sanity_tab_scenarios_v1');
  if (done) return;
  const maxPos = db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM scenarios').get().p || 0;
  const cols = [
    'id', 'name', 'category', 'status_row', 'lob', 'description', 'query', 'detail_query',
    'chart_type', 'refresh_seconds', 'alert_popup_enabled', 'alert_on_warning', 'alert_on_critical',
    'color', 'enabled', 'position', 'width', 'table_config',
  ];
  const insert = db.prepare(
    `INSERT INTO scenarios (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
  );
  SANITY_LOBS.forEach((entry, index) => {
    const name = `Sanity Unbarring/Resumption - ${entry.label}`;
    if (db.prepare('SELECT id FROM scenarios WHERE name = ?').get(name)) return;
    const sql = sanityLobQuery(entry.lobId);
    insert.run([
      uid(),
      name,
      SANITY_CATEGORY,
      'Unbarring / Resumption',
      entry.lob,
      `${entry.label}: today's UNBARRING and RESUMPTION orders by status`,
      sql,
      sql,
      'table',
      300,
      1,
      1,
      1,
      '#e60023',
      1,
      maxPos + index + 1,
      12,
      JSON.stringify(sanityTableConfig()),
    ]);
  });
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('sanity_tab_scenarios_v1', '1');
}

// The first version of these checks read the local tables. Point them at the
// reporting database (@udprpt). A check someone already edited to use @udprpt is left alone.
function ensureSanityQueryLink() {
  const done = db.prepare('SELECT value FROM settings WHERE key = ?').get('sanity_tab_query_link_v2');
  if (done) return;
  SANITY_LOBS.forEach((entry) => {
    const name = `Sanity Unbarring/Resumption - ${entry.label}`;
    const row = db.prepare('SELECT id, query FROM scenarios WHERE name = ?').get(name);
    if (!row || /@udprpt/i.test(String(row.query || ''))) return;
    const sql = sanityLobQuery(entry.lobId);
    db.prepare('UPDATE scenarios SET query = ?, detail_query = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(
      sql,
      sql,
      row.id
    );
  });
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('sanity_tab_query_link_v2', '1');
}

function ensureSanityTabOrder() {
  const done = db.prepare('SELECT value FROM settings WHERE key = ?').get('sanity_tab_order_v1');
  if (done) return;
  const names = Array.from(
    new Set(db.prepare('SELECT category FROM scenarios').all().map((row) => row.category || 'General'))
  );
  if (!names.includes(SANITY_CATEGORY)) return;
  let saved = {};
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'category_order'").get();
    const parsed = row && row.value ? JSON.parse(row.value) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed;
  } catch (_) {
    saved = {};
  }
  // Same ordering the dashboard uses: saved rank first, unranked after, then A–Z.
  const rank = (name) => {
    const index = Number(saved[name]);
    return Number.isFinite(index) && index > 0 ? index : 1000;
  };
  const ordered = names.filter((name) => name !== SANITY_CATEGORY).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const sitting = ordered.findIndex((name) => /wf\s*sitting/i.test(name));
  if (sitting < 0) return; // WF Sitting Transaction not there yet; try again on the next start
  ordered.splice(sitting + 1, 0, SANITY_CATEGORY);
  const next = {};
  ordered.forEach((name, index) => {
    next[name] = Math.min(999, index + 1);
  });
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('category_order', JSON.stringify(next));
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('sanity_tab_order_v1', '1');
}

function pipSpec(name) {
  const key = String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!key.includes('pip')) return null;
  const lob = key.includes('telemedia') ? 'Telemedia' : key.includes('mobility') ? 'Mobility' : '';
  if (!lob) return null;
  let action = '';
  if (key.includes('unbarring')) action = 'UNBARRING';
  else if (key.includes('resumption')) action = 'RESUMPTION';
  else if (key.includes('barring')) action = 'BARRING';
  if (!action) return null;
  return { action, lob };
}

function pipRecordQuery(action, lob) {
  return (
    'select DUNNING_PROFILE_ID, ORDER_NUMBER, ACTION_NAME, START_DATE, END_DATE, MILESTONE, ATOM_ORD, ATOMSTATUS, ATOM_LASTUPDATE, ATOM_TSKSTATUS, ATOM_TASK, REMARKS ' +
    'from UDP_ATOM_MILST_TRANS@telsky ' +
    `where ACTION_NAME='${action}' and LOB_NAME='${lob}' ` +
    'order by LOB_NAME, REMARKS desc'
  );
}

function pipRemarksQuery(action, lob) {
  return (
    'select REMARKS, SUM(Count) Count from (' +
    'select TRUNC(START_DATE) AS "DATE", REMARKS, COUNT(*) Count ' +
    'from UDP_ATOM_MILST_TRANS@telsky ' +
    `where ACTION_NAME='${action}' and LOB_NAME='${lob}' ` +
    'GROUP BY TRUNC(START_DATE), LOB_NAME, ACTION_NAME, REMARKS' +
    ') group by REMARKS order by REMARKS desc'
  );
}

function pipCountQuery(action, lob) {
  return `select COUNT(*) AS COUNT from UDP_ATOM_MILST_TRANS@telsky where ACTION_NAME='${action}' and LOB_NAME='${lob}'`;
}

// PIP checks: the records list is every milestone row, the records count is that total,
// and the health bar is one segment per REMARKS. Applied once so later edits in Settings stick.
function ensurePipQueries() {
  const done = db.prepare('SELECT value FROM settings WHERE key = ?').get('pip_record_remarks_v1');
  if (done) return;
  const rows = db.prepare('SELECT id, name FROM scenarios').all();
  const update = db.prepare(
    'UPDATE scenarios SET query = ?, detail_query = ?, graph_query = ?, graph_label_field = ?, graph_value_field = ?, value_field = ?, chart_type = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  );
  let changed = 0;
  rows.forEach((row) => {
    const spec = pipSpec(row.name);
    if (!spec) return;
    update.run(
      pipCountQuery(spec.action, spec.lob),
      pipRecordQuery(spec.action, spec.lob),
      pipRemarksQuery(spec.action, spec.lob),
      'REMARKS',
      'COUNT',
      'COUNT',
      'kpi',
      row.id
    );
    changed += 1;
  });
  if (!changed) return;
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('pip_record_remarks_v1', '1');
}

// ─── Sanity checks, one per LOB and action ────────────────────────────────
// UNBARRING / RESUMPTION x BLACK / MOBILITY / TELEMEDIA = 6 checks. Each query returns ONE row
// with the four status counts from the reporting DB. COUNT(CASE ...) gives 0 (never NULL) when a
// status has no orders, and an aggregate without GROUP BY still returns a row when nothing matches.
// The dashboard draws the row as one segmented bar and adds the four counts up for the total.
const SANITY_ACTIONS = ['UNBARRING', 'RESUMPTION'];

function sanityStatusQuery(lobId, lobLabel, action) {
  return `SELECT
    '${lobLabel}' AS LOB,
    '${action}' AS ACTION_NAME,
    COUNT(CASE WHEN UPPER(TRIM(a.STATUS)) = 'COMPLETED' THEN 1 END) AS COMPLETED,
    COUNT(CASE WHEN UPPER(TRIM(a.STATUS)) = 'SOFT SUCCESS' THEN 1 END) AS SOFT_SUCCESS,
    COUNT(CASE WHEN UPPER(TRIM(a.STATUS)) = 'FAILED' THEN 1 END) AS FAILED,
    COUNT(CASE WHEN UPPER(TRIM(a.STATUS)) = 'INITIATED' THEN 1 END) AS INITIATED
FROM UDP_USER.order_details@udprpt a
JOIN UDP_USER.DUNNING_profile_details@udprpt b
    ON a.DUNNING_PROFILE_ID = b.DUNNING_PROFILE_ID
WHERE a.START_DATE BETWEEN TRUNC(SYSDATE) AND SYSDATE
  AND a.ACTION_NAME = '${action}'
  AND b.LOB_ID = ${Number(lobId)}`;
}

// Opened from the bar: the same orders grouped by status, for this LOB and action only.
function sanityStatusDetailQuery(lobId, lobLabel, action) {
  return `SELECT
    '${lobLabel}' AS LOB,
    a.ACTION_NAME,
    a.STATUS,
    COUNT(*) AS TOTAL_COUNT
FROM UDP_USER.order_details@udprpt a
JOIN UDP_USER.DUNNING_profile_details@udprpt b
    ON a.DUNNING_PROFILE_ID = b.DUNNING_PROFILE_ID
WHERE a.START_DATE BETWEEN TRUNC(SYSDATE) AND SYSDATE
  AND a.ACTION_NAME = '${action}'
  AND b.LOB_ID = ${Number(lobId)}
GROUP BY
    a.ACTION_NAME,
    a.STATUS
ORDER BY a.STATUS`;
}

// Severity: Healthy until a Failed order exists, then Critical.
function sanityStatusTableConfig() {
  return {
    theme: 'striped',
    density: 'compact',
    fitToWindow: true,
    columnThresholds: [
      {
        columns: ['FAILED'],
        label: 'Failed orders',
        direction: 'above',
        critical: 1,
        criticalOperator: '>=',
      },
    ],
  };
}

function ensureSanityStatusChecks() {
  const done = db.prepare('SELECT value FROM settings WHERE key = ?').get('sanity_status_checks_v3');
  if (done) return;

  // The first three checks (one per LOB, both actions together) are replaced by the six below.
  // Remove one only if nobody edited it; otherwise just hide it.
  SANITY_LOBS.forEach((entry) => {
    const row = db
      .prepare('SELECT id, query FROM scenarios WHERE name = ?')
      .get(`Sanity Unbarring/Resumption - ${entry.label}`);
    if (!row) return;
    const original = sanityLobQuery(entry.lobId);
    const text = String(row.query || '');
    if (text === original || text === original.replace(/@udprpt/g, '')) {
      db.prepare('DELETE FROM scenarios WHERE id = ?').run(row.id);
    } else {
      db.prepare('UPDATE scenarios SET enabled = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(row.id);
    }
  });

  const maxPos = db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM scenarios').get().p || 0;
  const cols = [
    'id', 'name', 'category', 'status_row', 'lob', 'description', 'query', 'detail_query',
    'chart_type', 'refresh_seconds', 'alert_popup_enabled', 'alert_on_warning', 'alert_on_critical',
    'color', 'enabled', 'position', 'width', 'table_config',
  ];
  const insert = db.prepare(
    `INSERT INTO scenarios (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
  );
  let slot = 0;
  SANITY_LOBS.forEach((entry) => {
    SANITY_ACTIONS.forEach((action) => {
      slot += 1;
      const name = `${action} - ${entry.label}`;
      if (db.prepare('SELECT id FROM scenarios WHERE name = ? AND category = ?').get(name, SANITY_CATEGORY)) return;
      insert.run([
        uid(),
        name,
        SANITY_CATEGORY,
        action.charAt(0) + action.slice(1).toLowerCase(),
        entry.lob,
        `${entry.label}: today's ${action} orders by status`,
        sanityStatusQuery(entry.lobId, entry.label, action),
        sanityStatusDetailQuery(entry.lobId, entry.label, action),
        'table',
        60,
        1,
        1,
        1,
        '#10B981',
        1,
        maxPos + slot,
        12,
        JSON.stringify(sanityStatusTableConfig()),
      ]);
    });
  });
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('sanity_status_checks_v3', '1');
}

function ensureSanityTab() {
  ensureSanityScenarios();
  ensureSanityQueryLink();
  ensureSanityTabOrder();
  ensureSanityStatusChecks();
  ensurePipQueries();
}

function pruneRunHistory() {
  let jobs = [];
  try {
    jobs = db.prepare('SELECT DISTINCT job_id FROM clearance_runs').all();
  } catch (_) {
    return;
  }
  for (const job of jobs) {
    const rows = db
      .prepare(
        "SELECT id, length(COALESCE(log, '')) AS n FROM clearance_runs WHERE job_id = ? ORDER BY started_at DESC, rowid DESC"
      )
      .all(job.job_id);
    const extra = rows.slice(5);
    for (let i = 0; i < extra.length; i += 80) {
      const ids = extra.slice(i, i + 80).map((row) => row.id);
      db.prepare(
        `DELETE FROM clearance_runs WHERE id IN (${ids.map(() => '?').join(',')})`
      ).run(...ids);
    }
    rows.slice(0, 5).forEach((row, index) => {
      if (index > 0 && Number(row.n) > 4000) {
        const full = db.prepare('SELECT log FROM clearance_runs WHERE id = ?').get(row.id);
        if (full && full.log) {
          db.prepare('UPDATE clearance_runs SET log = ? WHERE id = ?').run(String(full.log).slice(-4000), row.id);
        }
      }
    });
  }
}

function seed() {
  const userCount = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
  if (userCount === 0) {
    const hash = bcrypt.hashSync('admin123', 10);
    db.prepare(
      'INSERT INTO users (username, password_hash, role, full_name, must_change_password) VALUES (?,?,?,?,0)'
    ).run('admin', hash, 'admin', 'Administrator');
  }

  const settingsCount = db
    .prepare("SELECT COUNT(*) as c FROM settings WHERE key='theme'")
    .get().c;
  if (settingsCount === 0) {
    db.prepare('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)').run(
      'theme',
      JSON.stringify({
        primary: '#e60023',
        accent: '#ff6f00',
        headerFrom: '#1a0b2e',
        headerTo: '#2b1055',
        appName: 'UDP PLATFORM',
        tenant: 'airtel',
      })
    );
  }

  const scenarioCount = db.prepare('SELECT COUNT(*) as c FROM scenarios').get().c;
  if (scenarioCount === 0) {
    const defaults = [
      {
        name: 'Unbarring Trend',
        category: 'Trend',
        description: 'Hourly count of successful unbarring events',
        chart_type: 'line',
        query:
          "SELECT TO_CHAR(SYSDATE - (LEVEL-1)/24, 'HH24:MI') AS LABEL, ROUND(DBMS_RANDOM.VALUE(50, 500)) AS VALUE FROM DUAL CONNECT BY LEVEL <= 12 ORDER BY 1",
        value_field: 'VALUE',
        label_field: 'LABEL',
        threshold_warning: 100,
        threshold_critical: 50,
        threshold_direction: 'below',
        color: '#22c55e',
        unit: 'events',
        width: 6,
        position: 1,
      },
      {
        name: 'Barring Trend',
        category: 'Trend',
        description: 'Hourly count of barring events',
        chart_type: 'line',
        query:
          "SELECT TO_CHAR(SYSDATE - (LEVEL-1)/24, 'HH24:MI') AS LABEL, ROUND(DBMS_RANDOM.VALUE(20, 300)) AS VALUE FROM DUAL CONNECT BY LEVEL <= 12 ORDER BY 1",
        value_field: 'VALUE',
        label_field: 'LABEL',
        threshold_warning: 200,
        threshold_critical: 400,
        threshold_direction: 'above',
        color: '#ef4444',
        unit: 'events',
        width: 6,
        position: 2,
      },
      {
        name: 'Notification Trend',
        category: 'Trend',
        description: 'Notifications pushed per hour',
        chart_type: 'bar',
        query:
          "SELECT TO_CHAR(SYSDATE - (LEVEL-1)/24, 'HH24:MI') AS LABEL, ROUND(DBMS_RANDOM.VALUE(100, 900)) AS VALUE FROM DUAL CONNECT BY LEVEL <= 12 ORDER BY 1",
        value_field: 'VALUE',
        label_field: 'LABEL',
        threshold_warning: 500,
        threshold_critical: 200,
        threshold_direction: 'below',
        color: '#3b82f6',
        unit: 'notifications',
        width: 6,
        position: 3,
      },
      {
        name: 'Event Trend',
        category: 'Trend',
        description: 'All events aggregated per hour',
        chart_type: 'area',
        query:
          "SELECT TO_CHAR(SYSDATE - (LEVEL-1)/24, 'HH24:MI') AS LABEL, ROUND(DBMS_RANDOM.VALUE(500, 2000)) AS VALUE FROM DUAL CONNECT BY LEVEL <= 12 ORDER BY 1",
        value_field: 'VALUE',
        label_field: 'LABEL',
        threshold_warning: 1500,
        threshold_critical: 1800,
        threshold_direction: 'above',
        color: '#a855f7',
        unit: 'events',
        width: 6,
        position: 4,
      },
      {
        name: 'Unbarring Pendency',
        category: 'Pendency',
        description: 'Requests awaiting unbarring',
        chart_type: 'kpi',
        query: 'SELECT ROUND(DBMS_RANDOM.VALUE(0, 250)) AS VALUE FROM DUAL',
        value_field: 'VALUE',
        threshold_warning: 100,
        threshold_critical: 200,
        threshold_direction: 'above',
        color: '#f59e0b',
        unit: 'pending',
        width: 4,
        position: 5,
      },
      {
        name: 'Barring Pendency',
        category: 'Pendency',
        description: 'Requests awaiting barring',
        chart_type: 'kpi',
        query: 'SELECT ROUND(DBMS_RANDOM.VALUE(0, 250)) AS VALUE FROM DUAL',
        value_field: 'VALUE',
        threshold_warning: 100,
        threshold_critical: 200,
        threshold_direction: 'above',
        color: '#ef4444',
        unit: 'pending',
        width: 4,
        position: 6,
      },
      {
        name: 'Resumption Pendency',
        category: 'Pendency',
        description: 'Resumptions pending processing',
        chart_type: 'kpi',
        query: 'SELECT ROUND(DBMS_RANDOM.VALUE(0, 150)) AS VALUE FROM DUAL',
        value_field: 'VALUE',
        threshold_warning: 50,
        threshold_critical: 100,
        threshold_direction: 'above',
        color: '#06b6d4',
        unit: 'pending',
        width: 4,
        position: 7,
      },
    ];

    const withDefaults = (s) => ({
      id: uid(),
      label_field: null,
      value_field: null,
      threshold_warning: null,
      threshold_critical: null,
      threshold_direction: 'above',
      color: '#e60023',
      unit: null,
      width: 6,
      position: 0,
      description: null,
      category: 'General',
      chart_type: 'line',
      ...s,
    });

    // Use positional params to avoid any named-param translation quirks
    const cols = [
      'id',
      'name',
      'category',
      'description',
      'query',
      'chart_type',
      'value_field',
      'label_field',
      'threshold_warning',
      'threshold_critical',
      'threshold_direction',
      'color',
      'unit',
      'width',
      'position',
    ];
    const placeholders = cols.map(() => '?').join(',');
    const stmt = db.prepare(
      `INSERT INTO scenarios (${cols.join(',')}) VALUES (${placeholders})`
    );
    for (const s of defaults) {
      const row = withDefaults(s);
      stmt.run(cols.map((c) => row[c]));
    }
  }

  const fx = db.prepare("SELECT id FROM repush_procedures WHERE UPPER(name) = 'FX_UDP_PROFILE_REPUSH'").get();
  if (!fx) {
    const procId = uid();
    db.prepare(
      'INSERT INTO repush_procedures (id, name, body, timeout_sec, enabled) VALUES (?,?,?,?,1)'
    ).run(procId, 'FX_UDP_PROFILE_REPUSH', 'BEGIN FX2UDP_PROFILE_REPUSH_PROC (:order_id); END;', 60);
    db.prepare(
      `UPDATE repush_actions
       SET procedure_id = ?
       WHERE procedure_id IS NULL
         AND (
           UPPER(REPLACE(REPLACE(IFNULL(value, ''), ' ', ''), '_', '')) LIKE '%FXTOUDP%'
           OR UPPER(REPLACE(REPLACE(IFNULL(name, ''), ' ', ''), '_', '')) LIKE '%FXTOUDP%'
         )`
    ).run(procId);
  }
}

module.exports = { db, uid, initStore, holdSave, releaseSave };

const express = require('express');
const oracledb = require('oracledb');
const { db, uid } = require('../db/store');
const { authRequired, requireClearance } = require('../middleware/auth');
const clearance = require('../services/clearance');
const { cleanHealRules } = clearance;
const cron = require('../services/cron');

const router = express.Router();
router.use(authRequired);

const FIELDS = [
  'id',
  'name',
  'description',
  'connection_id',
  'target_system',
  'select_query',
  'required_field',
  'endpoint_url',
  'http_method',
  'skip_http',
  'headers',
  'request_body_template',
  'route_column',
  'endpoint_routes',
  'pre_sql',
  'post_success_sql',
  'before_count_query',
  'after_count_query',
  'enabled',
  'section',
  'schedule_type',
  'schedule_interval_minutes',
  'schedule_cron',
  'max_rows',
  'last_run_at',
  'last_run_status',
  'updated_at',
  'created_at',
];

function jobSection(value) {
  const text = String(value || '').trim();
  if (text === 'automation' || text === 'heal') return text;
  return 'reco';
}

function normalize(row) {
  if (!row) return null;
  const out = { ...row };
  out.enabled = !!out.enabled;
  out.skip_http = !!out.skip_http;
  out.section = jobSection(out.section);
  for (const k of ['headers', 'pre_sql', 'post_success_sql', 'endpoint_routes', 'run_inputs', 'heal_rules']) {
    if (typeof out[k] === 'string' && out[k]) {
      try {
        out[k] = JSON.parse(out[k]);
      } catch {}
    }
  }
  if (!out.run_inputs || typeof out.run_inputs !== 'object' || Array.isArray(out.run_inputs)) out.run_inputs = {};
  return out;
}

function cleanInputs(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.entries(raw).forEach(([key, value]) => {
    const name = String(key || '').trim();
    if (!/^[A-Za-z][A-Za-z0-9_$#]*$/.test(name)) return;
    out[name] = value == null ? '' : String(value).trim();
  });
  return out;
}

function saveRunInputs(id, inputs) {
  db.prepare('UPDATE clearance_jobs SET run_inputs = ? WHERE id = ?').run(JSON.stringify(inputs), id);
}

function serialize(input) {
  const out = { ...input };
  for (const k of ['headers', 'pre_sql', 'post_success_sql', 'endpoint_routes', 'heal_rules']) {
    if (out[k] !== undefined && typeof out[k] !== 'string') {
      out[k] = out[k] === null ? null : JSON.stringify(out[k]);
    }
  }
  if (out.enabled !== undefined) out.enabled = out.enabled ? 1 : 0;
  if (out.skip_http !== undefined) out.skip_http = out.skip_http ? 1 : 0;
  return out;
}

// ─── list / read ────────────────────────────────────────────────────────────

const LIST_SQL = `id, name, description, connection_id, target_system, enabled, section, skip_http,
  schedule_type, schedule_interval_minutes, schedule_cron, max_rows,
  last_run_at, last_run_status, run_inputs, select_query, before_count_query, after_count_query`;

function inputNames(row) {
  const names = [];
  const seen = new Set();
  for (const sql of [row.select_query, row.before_count_query, row.after_count_query]) {
    for (const name of clearance.sqlBindNames(sql || '')) {
      const key = name.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(name);
    }
  }
  return names;
}

function parseInputs(raw) {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function summarize(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    connection_id: row.connection_id,
    target_system: row.target_system,
    enabled: !!row.enabled,
    section: jobSection(row.section),
    skip_http: !!row.skip_http,
    schedule_type: row.schedule_type,
    schedule_interval_minutes: row.schedule_interval_minutes,
    schedule_cron: row.schedule_cron,
    max_rows: row.max_rows,
    last_run_at: row.last_run_at,
    last_run_status: row.last_run_status,
    run_inputs: parseInputs(row.run_inputs),
    input_names: inputNames(row),
    running: clearance.isRunning(row.id),
    summary: true,
  };
}

function statusRow(row) {
  return {
    id: row.id,
    enabled: !!row.enabled,
    last_run_at: row.last_run_at,
    last_run_status: row.last_run_status,
    running: clearance.isRunning(row.id),
  };
}

router.get('/', (req, res) => {
  const section = String(req.query.section || '').trim();
  const view = String(req.query.view || '').trim();
  const scoped = section === 'automation' || section === 'reco' || section === 'heal';
  const where = scoped ? `WHERE COALESCE(section, 'reco') = ?` : '';
  const args = scoped ? [section] : [];
  if (view === 'status') {
    const rows = db
      .prepare(`SELECT id, enabled, last_run_at, last_run_status FROM clearance_jobs ${where} ORDER BY name`)
      .all(...args);
    return res.json(rows.map(statusRow));
  }
  if (view === 'summary') {
    const rows = db.prepare(`SELECT ${LIST_SQL} FROM clearance_jobs ${where} ORDER BY name`).all(...args);
    return res.json(rows.map(summarize));
  }
  const rows = db.prepare(`SELECT * FROM clearance_jobs ${where} ORDER BY name`).all(...args);
  res.json(rows.map((row) => ({ ...normalize(row), running: clearance.isRunning(row.id) })));
});

router.get('/:id', (req, res) => {
  const row = db
    .prepare('SELECT * FROM clearance_jobs WHERE id = ?')
    .get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json(normalize(row));
});

// ─── create ─────────────────────────────────────────────────────────────────

function rulesForSave(raw, existing) {
  const source = raw || {};
  const section = jobSection(source.section != null ? source.section : existing && existing.section);
  if (section !== 'heal') return null;
  if (source.heal_rules === undefined) return existing ? existing.heal_rules : null;
  return cleanHealRules(source.heal_rules);
}

function storedRules(value) {
  if (value == null || value === '') return null;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function rulesSkipDefaultHttp(value) {
  const rules = !value ? null : typeof value === 'string' ? cleanHealRules(value) : value;
  return !!(rules && rules.else_action === 'skip' && rules.branches && rules.branches.length);
}

router.post('/', requireClearance, (req, res) => {
  const raw = req.body || {};
  let healRules;
  try {
    healRules = rulesForSave(raw, null);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  const body = serialize(raw);
  const skipHttp = !!body.skip_http || rulesSkipDefaultHttp(healRules);
  const missing = [
    'name',
    'connection_id',
    'target_system',
    'select_query',
    ...(skipHttp ? [] : ['endpoint_url']),
  ].filter((f) => !body[f]);
  if (missing.length)
    return res
      .status(400)
      .json({ error: `Missing required field(s): ${missing.join(', ')}` });

  const id = uid();
  const cols = [
    'id',
    'name',
    'description',
    'connection_id',
    'target_system',
    'select_query',
    'required_field',
    'endpoint_url',
    'http_method',
    'skip_http',
    'headers',
    'request_body_template',
    'route_column',
    'endpoint_routes',
    'pre_sql',
    'post_success_sql',
    'before_count_query',
    'after_count_query',
    'heal_rules',
    'enabled',
    'section',
    'schedule_type',
    'schedule_interval_minutes',
    'schedule_cron',
    'max_rows',
  ];
  const values = [
    id,
    body.name,
    body.description || null,
    body.connection_id,
    body.target_system,
    body.select_query,
    body.required_field || null,
    body.endpoint_url || '',
    body.http_method || 'POST',
    body.skip_http ? 1 : 0,
    body.headers || null,
    body.request_body_template || null,
    body.route_column || null,
    body.endpoint_routes || null,
    body.pre_sql || null,
    body.post_success_sql || null,
    body.before_count_query || null,
    body.after_count_query || null,
    storedRules(healRules),
    body.enabled != null ? body.enabled : 1,
    jobSection(body.section),
    body.schedule_type || 'manual',
    body.schedule_interval_minutes || 15,
    body.schedule_cron || null,
    body.max_rows || 100,
  ];
  const placeholders = cols.map(() => '?').join(',');
  try {
    db.prepare(
      `INSERT INTO clearance_jobs (${cols.join(',')}) VALUES (${placeholders})`
    ).run(values);
    res.json(
      normalize(
        db.prepare('SELECT * FROM clearance_jobs WHERE id = ?').get(id)
      )
    );
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ─── update ─────────────────────────────────────────────────────────────────

router.put('/:id', requireClearance, (req, res) => {
  const existing = db
    .prepare('SELECT * FROM clearance_jobs WHERE id = ?')
    .get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });

  const raw = req.body || {};
  let healRules;
  try {
    healRules = rulesForSave(raw, existing);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  const body = serialize(raw);
  const merged = { ...existing, ...body, heal_rules: storedRules(healRules) };
  merged.section = jobSection(merged.section);
  merged.skip_http = merged.skip_http ? 1 : 0;
  if (!merged.skip_http && !rulesSkipDefaultHttp(healRules) && !merged.endpoint_url) {
    return res.status(400).json({ error: 'Endpoint URL is required unless the HTTP call is skipped' });
  }
  const cols = [
    'name',
    'description',
    'connection_id',
    'target_system',
    'select_query',
    'required_field',
    'endpoint_url',
    'http_method',
    'skip_http',
    'headers',
    'request_body_template',
    'route_column',
    'endpoint_routes',
    'pre_sql',
    'post_success_sql',
    'before_count_query',
    'after_count_query',
    'heal_rules',
    'enabled',
    'section',
    'schedule_type',
    'schedule_interval_minutes',
    'schedule_cron',
    'max_rows',
  ];
  const sets = cols.map((c) => `${c} = ?`).join(', ');
  const values = cols.map((c) => merged[c]);
  values.push(req.params.id);
  db.prepare(
    `UPDATE clearance_jobs SET ${sets}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).run(values);
  res.json(
    normalize(
      db
        .prepare('SELECT * FROM clearance_jobs WHERE id = ?')
        .get(req.params.id)
    )
  );
});

// ─── delete ─────────────────────────────────────────────────────────────────

router.delete('/:id', requireClearance, (req, res) => {
  const existing = db
    .prepare('SELECT * FROM clearance_jobs WHERE id = ?')
    .get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  db.prepare('DELETE FROM clearance_jobs WHERE id = ?').run(req.params.id);
  db.prepare('DELETE FROM clearance_runs WHERE job_id = ?').run(req.params.id);
  res.json({ ok: true });
});

// ─── manual run ─────────────────────────────────────────────────────────────

router.put('/:id/run-inputs', requireClearance, (req, res) => {
  const existing = db.prepare('SELECT * FROM clearance_jobs WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const inputs = { ...clearance.runInputMap(existing), ...cleanInputs(req.body && req.body.inputs) };
  saveRunInputs(req.params.id, inputs);
  res.json({ ok: true, run_inputs: inputs });
});

router.post('/:id/run', requireClearance, async (req, res) => {
  const job = db
    .prepare('SELECT * FROM clearance_jobs WHERE id = ?')
    .get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Not found' });

  if (clearance.isRunning(req.params.id)) {
    return res
      .status(409)
      .json({ error: 'Job is already running — try again once it finishes.' });
  }

  const inputs = { ...clearance.runInputMap(job), ...cleanInputs(req.body && req.body.inputs) };
  const missing = clearance.sqlBindNames(job.select_query).filter((name) => !String(clearance.inputValue(inputs, name) || '').trim());
  if (missing.length) {
    return res.status(400).json({ error: `Enter a value for ${missing.map((name) => `:${name}`).join(', ')}` });
  }
  if (clearance.sqlBindNames(job.select_query).length) saveRunInputs(req.params.id, inputs);

  // Fire-and-forget; return the run id immediately so the UI can poll.
  const p = clearance.runJob(req.params.id, 'manual', { inputs });
  // Wait a tick so createRun has inserted the row
  await new Promise((r) => setTimeout(r, 50));
  const latest = db
    .prepare(
      'SELECT id, status FROM clearance_runs WHERE job_id = ? ORDER BY started_at DESC LIMIT 1'
    )
    .get(req.params.id);
  // Attach a catch so unhandled rejections don't crash the process
  p.catch((e) => console.error('[clearance] runJob rejected:', e.message));
  res.json({ ok: true, runId: latest ? latest.id : null });
});

router.post('/:id/stop', requireClearance, (req, res) => {
  const job = db
    .prepare('SELECT id FROM clearance_jobs WHERE id = ?')
    .get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Not found' });
  if (!clearance.requestStop(req.params.id)) {
    return res.status(409).json({ error: 'Job is not running' });
  }
  res.json({ ok: true });
});

// ─── cron helper: validate an expression + preview next runs ────────────────
router.get('/cron/validate', (req, res) => {
  const expr = String(req.query.expr || '').trim();
  if (!expr) return res.json({ ok: false, error: 'expression is empty' });
  const parsed = cron.safeParse(expr);
  if (!parsed.ok) return res.json({ ok: false, error: parsed.error });
  const runs = [];
  let after = new Date();
  for (let i = 0; i < 5; i++) {
    const nxt = cron.nextRun(parsed.parsed, after);
    if (!nxt) break;
    runs.push(nxt.toISOString());
    after = nxt;
  }
  res.json({ ok: true, nextRuns: runs });
});

// ─── order counts (before / after) ──────────────────────────────────────────
//
// GET /api/clearance-jobs/:id/count?kind=before|after
// - "before" = pending orders that would be processed by the next run.
//   Uses `before_count_query` if set, otherwise wraps the select_query as
//   SELECT COUNT(*) FROM (<select_query>).
// - "after"  = cleared orders. Uses `after_count_query` if set, otherwise
//   returns a helpful "not configured" hint.

async function runCount(conn, sql, binds) {
  const cfg = {
    user: conn.username,
    password: conn.password,
    connectString: `${conn.host}:${conn.port || 1521}/${conn.service_name}`,
  };
  let oraConn;
  try {
    oraConn = await oracledb.getConnection(cfg);
    oraConn.callTimeout = 180000;
    const res = await oraConn.execute(sql, binds || {}, {
      outFormat: oracledb.OUT_FORMAT_ARRAY,
      maxRows: 1,
    });
    const row = res.rows && res.rows[0];
    const val = row && row.length ? row[0] : 0;
    return typeof val === 'number' ? val : parseInt(val, 10) || 0;
  } finally {
    if (oraConn) {
      try { await oraConn.close(); } catch {}
    }
  }
}

const countCache = new Map();
const countInflight = new Set();
const countQueue = [];
let countActive = 0;

function countKey(jobId, kind, binds) {
  return `${jobId}\n${kind}\n${JSON.stringify(binds || {})}`;
}

function pumpCounts() {
  while (countActive < 3 && countQueue.length) {
    const task = countQueue.shift();
    countActive += 1;
    const started = Date.now();
    runCount(task.conn, task.sql, task.binds)
      .then((count) => {
        countCache.set(task.key, {
          at: Date.now(),
          payload: { ok: true, configured: true, kind: task.kind, count, elapsedMs: Date.now() - started },
        });
      })
      .catch((err) => {
        const message = err.message || String(err);
        console.error('[count] failed', task.kind, message);
        countCache.set(task.key, {
          at: Date.now(),
          payload: { ok: false, configured: true, error: message, elapsedMs: Date.now() - started },
        });
      })
      .finally(() => {
        countActive -= 1;
        countInflight.delete(task.key);
        pumpCounts();
      });
  }
}

function enqueueCount(key, conn, sql, binds, kind) {
  if (countInflight.has(key)) return;
  countInflight.add(key);
  countQueue.push({ key, conn, sql, binds, kind });
  pumpCounts();
}

router.get('/:id/count', async (req, res) => {
  const kind = String(req.query.kind || 'before').toLowerCase();
  if (kind !== 'before' && kind !== 'after') {
    return res.status(400).json({ error: "kind must be 'before' or 'after'" });
  }
  const job = db
    .prepare('SELECT * FROM clearance_jobs WHERE id = ?')
    .get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Not found' });

  const conn = db
    .prepare('SELECT * FROM db_connections WHERE id = ?')
    .get(job.connection_id);
  if (!conn) {
    return res.status(400).json({ error: 'Job has no valid Oracle connection' });
  }

  // Build SQL
  let sql;
  if (kind === 'before') {
    sql = (job.before_count_query || '').trim();
    if (!sql && job.select_query) {
      // Auto-wrap the select query
      const inner = job.select_query.trim().replace(/;+\s*$/, '');
      sql = `SELECT COUNT(*) FROM (${inner})`;
    }
  } else {
    sql = (job.after_count_query || '').trim();
  }

  if (!sql) {
    return res.json({
      ok: false,
      configured: false,
      message: `No ${kind} count query configured for this job`,
    });
  }

  let posted = {};
  if (req.query.inputs) {
    try {
      posted = JSON.parse(String(req.query.inputs));
    } catch {
      posted = {};
    }
  }
  const inputs = { ...clearance.runInputMap(job), ...cleanInputs(posted) };
  const binds = {};
  try {
    clearance.applyRunInputs(sql, inputs, binds, null, 'COUNT');
  } catch (err) {
    return res.status(400).json({ ok: false, configured: true, error: err.message });
  }

  const started = Date.now();
  const key = countKey(job.id, kind, binds);
  const cached = countCache.get(key);
  const fresh = cached && cached.payload && cached.payload.ok && Date.now() - cached.at < 60000;
  if (fresh) return res.json({ ...cached.payload, cached: true, at: cached.at });
  if (cached && cached.payload && cached.payload.ok === false && Date.now() - cached.at < 20000) {
    return res.json(cached.payload);
  }
  enqueueCount(key, conn, sql, binds, kind);
  if (cached && cached.payload && cached.payload.ok) {
    return res.json({ ...cached.payload, cached: true, stale: true, at: cached.at });
  }
  return res.json({ ok: true, configured: true, pending: true, kind, elapsedMs: Date.now() - started });
});

// ─── runs history & log ─────────────────────────────────────────────────────

router.get('/:id/runs', (req, res) => {
  const rows = db
    .prepare(
      'SELECT id, started_at, finished_at, status, triggered_by, rows_total, rows_processed, rows_success, rows_failed, rows_skipped FROM clearance_runs WHERE job_id = ? ORDER BY started_at DESC LIMIT 50'
    )
    .all(req.params.id);
  res.json(rows);
});

router.get('/runs/:runId', (req, res) => {
  const row = db
    .prepare('SELECT * FROM clearance_runs WHERE id = ?')
    .get(req.params.runId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  row.log = clearance.logText(row.id, row.log);
  res.json(row);
});

module.exports = router;

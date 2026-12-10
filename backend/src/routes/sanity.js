const express = require('express');
const { db, uid } = require('../db/store');
const { authRequired, requireArea } = require('../middleware/auth');
const { runQuery, formatIst } = require('../services/oracle');
const { buildSanityPdf } = require('../services/simplePdf');

const router = express.Router();
router.use(authRequired);

function minuteLiteral(value) {
  const minutes = Math.trunc(Number(value));
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080) return null;
  return String(minutes);
}

const FLOW_SQL_KEY = 'sanity_lob_flow_sql';
const DEFAULT_FLOW_SQL = `SELECT
    LOB,
    ACTION_NAME,
    LOB_NAME,
    COUNT(CASE WHEN UPPER(TRIM(STATUS)) = 'COMPLETED' THEN 1 END) AS COMPLETED,
    COUNT(CASE WHEN UPPER(TRIM(STATUS)) = 'SOFT SUCCESS' THEN 1 END) AS SOFT_SUCCESS,
    COUNT(CASE WHEN UPPER(TRIM(STATUS)) = 'FAILED' THEN 1 END) AS FAILED,
    COUNT(CASE WHEN UPPER(TRIM(STATUS)) = 'INITIATED' THEN 1 END) AS INITIATED,
    SUM(NVL(PROFILE_ACTIVE, 0)) AS PROFILE_ACTIVE,
    SUM(NVL(PROFILE_CLOSE, 0)) AS PROFILE_CLOSE,
    SUM(NVL(PTP_BULK, 0)) AS PTP_BULK
FROM ALL_LOB_UNBARRING_RESUMPTION
WHERE START_DATE >= SYSDATE - INTERVAL '{from_mins}' MINUTE
  AND START_DATE <= SYSDATE - INTERVAL '{to_mins}' MINUTE
GROUP BY LOB, ACTION_NAME, LOB_NAME
ORDER BY LOB, ACTION_NAME, LOB_NAME`;

function flowSqlTemplate() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(FLOW_SQL_KEY);
  const saved = row && String(row.value || '').trim();
  if (saved && /^select\b/i.test(saved) && saved.includes('{from_mins}') && saved.includes('{to_mins}')) return saved;
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(FLOW_SQL_KEY, DEFAULT_FLOW_SQL);
  return DEFAULT_FLOW_SQL;
}

function flowSql(fromMins, toMins) {
  const from = minuteLiteral(fromMins);
  const to = minuteLiteral(toMins);
  if (!from || to == null || Number(from) < 1 || Number(to) >= Number(from)) return null;
  return flowSqlTemplate().split('{from_mins}').join(from).split('{to_mins}').join(to);
}

function fieldOf(row, name) {
  if (!row || typeof row !== 'object') return undefined;
  if (row[name] != null) return row[name];
  const key = Object.keys(row).find((item) => item.toLowerCase() === name.toLowerCase());
  return key ? row[key] : undefined;
}

function asCount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function lobFlowRow(row) {
  return {
    lob: String(fieldOf(row, 'LOB') || '').trim(),
    action: String(fieldOf(row, 'ACTION_NAME') || '').trim(),
    lobName: String(fieldOf(row, 'LOB_NAME') || '').trim(),
    completed: asCount(fieldOf(row, 'COMPLETED')),
    softSuccess: asCount(fieldOf(row, 'SOFT_SUCCESS')),
    failed: asCount(fieldOf(row, 'FAILED')),
    initiated: asCount(fieldOf(row, 'INITIATED')),
    profileActive: asCount(fieldOf(row, 'PROFILE_ACTIVE')),
    profileClose: asCount(fieldOf(row, 'PROFILE_CLOSE')),
    ptpBulk: asCount(fieldOf(row, 'PTP_BULK')),
  };
}

function oracleText(err) {
  const text = String((err && (err.message || err)) || '').replace(/\s+/g, ' ').trim();
  return text || 'Could not read the sanity window';
}

router.get('/lob-flow', async (req, res) => {
  const fromMins = Math.trunc(Number(req.query.fromMinutes));
  const toMins = Math.trunc(Number(req.query.toMinutes || 0));
  const sql = flowSql(fromMins, toMins);
  if (!sql) {
    return res.status(400).json({ error: 'Choose a window from 1 minute up to 7 days, with the start before the end.', rows: [] });
  }
  const conn = db.prepare('SELECT * FROM db_connections WHERE is_active = 1 LIMIT 1').get();
  if (!conn) return res.status(400).json({ error: 'No active DB connection configured', rows: [] });
  try {
    const viewed = await runQuery(conn, sql, {}, { maxRows: 500, callTimeout: 50000, interactive: true });
    return res.json({ fromMinutes: fromMins, toMinutes: toMins, rows: (viewed || []).map(lobFlowRow) });
  } catch (err) {
    console.warn('[sanity] ALL_LOB_UNBARRING_RESUMPTION:', oracleText(err));
    return res.status(502).json({ error: oracleText(err), rows: [] });
  }
});

const MAX_ROWS = 30;
const MAX_COLS = 12;
const MAX_CELL = 80;
const MAX_HISTORY = 50;

function cellText(value) {
  if (value == null) return '';
  if (value instanceof Date) return formatIst(value);
  if (typeof value === 'object') {
    if (typeof value.toString === 'function' && value.toString !== Object.prototype.toString) {
      const s = String(value);
      if (s && s !== '[object Object]') return s;
    }
    try {
      return JSON.stringify(value);
    } catch (_) {
      return String(value);
    }
  }
  return String(value);
}

function slimResult(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const columns = [];
  const seen = new Set();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    for (const key of Object.keys(row)) {
      if (seen.has(key)) continue;
      seen.add(key);
      columns.push(key);
      if (columns.length >= MAX_COLS) break;
    }
    if (columns.length >= MAX_COLS) break;
  }
  const kept = list.slice(0, MAX_ROWS).map((row) => {
    const out = {};
    for (const col of columns) out[col] = cellText(row[col]).slice(0, MAX_CELL);
    return out;
  });
  const extraCols = list[0] ? Math.max(0, Object.keys(list[0]).length - columns.length) : 0;
  return {
    columns,
    rows: kept,
    total: list.length,
    truncated: list.length > MAX_ROWS || extraCols > 0,
  };
}

function readSuite() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'sanity_suite'").get();
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch (_) {
    return [];
  }
}

function writeSuite(ids) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
    'sanity_suite',
    JSON.stringify(ids)
  );
}

function parseSummary(raw) {
  if (!raw) return { queries: [] };
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return { queries: [] };
  }
}

function publicRun(row, withSummary) {
  if (!row) return null;
  const out = {
    id: row.id,
    started_at: row.started_at,
    finished_at: row.finished_at,
    status: row.status,
    triggered_by: row.triggered_by,
    connection_name: row.connection_name,
    window_minutes: row.window_minutes,
    query_count: row.query_count,
    ok_count: row.ok_count,
    warn_count: row.warn_count,
    crit_count: row.crit_count,
    fail_count: row.fail_count,
  };
  if (withSummary) out.summary = parseSummary(row.summary);
  return out;
}

router.get('/suite', (req, res) => {
  res.json({ scenarioIds: readSuite() });
});

router.put('/suite', requireArea('sanity'), (req, res) => {
  const ids = Array.isArray(req.body?.scenarioIds) ? req.body.scenarioIds.map(String) : [];
  writeSuite(ids);
  res.json({ scenarioIds: ids });
});

function normalizeQuery(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    sql: row.query_sql,
    enabled: !!row.enabled,
    position: row.position,
  };
}

function clampMinutes(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(n, 10080);
}

function readWindow() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'sanity_window'").get();
  return clampMinutes(row?.value) || 30;
}

function writeWindow(minutes) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
    'sanity_window',
    String(minutes)
  );
}

function usesMins(sql) {
  return /:mins\b/i.test(String(sql || ''));
}

router.get('/queries', (req, res) => {
  const rows = db.prepare('SELECT * FROM sanity_queries ORDER BY position ASC, name ASC').all();
  res.json({ queries: rows.map(normalizeQuery), minutes: readWindow() });
});

router.post('/queries', requireArea('sanity'), (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const sql = String(req.body?.sql || '').trim();
  if (!name || !sql) return res.status(400).json({ error: 'Name and SQL are required' });
  const id = uid();
  const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM sanity_queries').get().p;
  db.prepare(
    'INSERT INTO sanity_queries (id, name, query_sql, enabled, position) VALUES (?,?,?,?,?)'
  ).run(id, name, sql, 1, pos);
  res.json(normalizeQuery(db.prepare('SELECT * FROM sanity_queries WHERE id = ?').get(id)));
});

router.put('/queries/:id', requireArea('sanity'), (req, res) => {
  const existing = db.prepare('SELECT * FROM sanity_queries WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const name =
    req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 80) : existing.name;
  const sql = req.body?.sql !== undefined ? String(req.body.sql).trim() : existing.query_sql;
  if (!name || !sql) return res.status(400).json({ error: 'Name and SQL are required' });
  const enabled =
    req.body?.enabled !== undefined ? (req.body.enabled ? 1 : 0) : existing.enabled;
  db.prepare(
    'UPDATE sanity_queries SET name = ?, query_sql = ?, enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  ).run(name, sql, enabled, req.params.id);
  res.json(normalizeQuery(db.prepare('SELECT * FROM sanity_queries WHERE id = ?').get(req.params.id)));
});

router.delete('/queries/:id', requireArea('sanity'), (req, res) => {
  db.prepare('DELETE FROM sanity_queries WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

router.put('/window', requireArea('sanity'), (req, res) => {
  const minutes = clampMinutes(req.body?.minutes);
  if (!minutes) return res.status(400).json({ error: 'Enter a window between 1 and 10080 minutes' });
  writeWindow(minutes);
  res.json({ minutes });
});

router.get('/runs', (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, started_at, finished_at, status, triggered_by, connection_name, window_minutes,
              query_count, ok_count, warn_count, crit_count, fail_count
       FROM sanity_runs ORDER BY started_at DESC LIMIT 50`
    )
    .all();
  res.json(rows);
});

router.get('/runs/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM sanity_runs WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json(publicRun(row, true));
});

router.get('/runs/:id/pdf', (req, res) => {
  const row = db.prepare('SELECT * FROM sanity_runs WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  const run = publicRun(row, true);
  const pdf = buildSanityPdf(run);
  const stamp = String(run.started_at || '').replace(/[:T]/g, '-').slice(0, 19);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="udp-sanity-${stamp || run.id}.pdf"`);
  res.send(pdf);
});

router.delete('/runs/:id', requireArea('sanity'), (req, res) => {
  db.prepare('DELETE FROM sanity_runs WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

router.post('/run', requireArea('sanity'), async (req, res) => {
  const requested = Array.isArray(req.body?.queryIds) ? req.body.queryIds.map(String) : [];
  const minutes = clampMinutes(req.body?.minutes) || readWindow();
  writeWindow(minutes);

  const all = db.prepare('SELECT * FROM sanity_queries ORDER BY position ASC, name ASC').all();
  const wanted = new Set(requested);
  const chosen = all.filter((q) => wanted.has(q.id));
  if (!chosen.length) {
    return res.status(400).json({ error: 'Select at least one sanity query' });
  }
  const setEnabled = db.prepare('UPDATE sanity_queries SET enabled = ? WHERE id = ?');
  for (const q of all) setEnabled.run(wanted.has(q.id) ? 1 : 0, q.id);

  const conn = db.prepare('SELECT * FROM db_connections WHERE is_active = 1 LIMIT 1').get();
  if (!conn) return res.status(400).json({ error: 'No active DB connection configured' });

  const started = new Date().toISOString();
  const queries = [];
  for (const query of chosen) {
    const t0 = Date.now();
    const base = {
      scenarioId: query.id,
      name: query.name,
      category: 'Sanity',
      status_row: '',
      lob: '',
      chartType: '',
    };
    try {
      const sql = usesMins(query.query_sql)
        ? query.query_sql.replace(/:mins\b/gi, ':mins')
        : query.query_sql;
      const binds = usesMins(sql) ? { mins: minutes } : {};
      const rows = await runQuery(conn, sql, binds);
      const slim = slimResult(rows);
      queries.push({
        ...base,
        level: 'ok',
        error: null,
        rowCount: slim.total,
        columns: slim.columns,
        rows: slim.rows,
        truncated: slim.truncated,
        elapsedMs: Date.now() - t0,
      });
    } catch (err) {
      queries.push({
        ...base,
        level: 'failed',
        error: err.message || String(err),
        rowCount: 0,
        columns: [],
        rows: [],
        truncated: false,
        elapsedMs: Date.now() - t0,
      });
    }
  }

  const okCount = queries.filter((q) => q.level === 'ok').length;
  const warnCount = queries.filter((q) => q.level === 'warning').length;
  const critCount = queries.filter((q) => q.level === 'critical').length;
  const failCount = queries.filter((q) => q.level === 'failed').length;
  let status = 'success';
  if (failCount === queries.length) status = 'failed';
  else if (failCount || warnCount || critCount) status = 'partial';

  const id = uid();
  const finished = new Date().toISOString();
  db.prepare(
    `INSERT INTO sanity_runs
      (id, started_at, finished_at, status, triggered_by, connection_name, window_minutes,
       query_count, ok_count, warn_count, crit_count, fail_count, summary)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    started,
    finished,
    status,
    req.user?.username || null,
    conn.name,
    minutes,
    queries.length,
    okCount,
    warnCount,
    critCount,
    failCount,
    JSON.stringify({ queries })
  );
  try {
    db.prepare(
      `DELETE FROM sanity_runs WHERE id NOT IN (
         SELECT id FROM sanity_runs ORDER BY started_at DESC LIMIT ?
       )`
    ).run(MAX_HISTORY);
  } catch (e) {
    console.warn('[sanity] history prune skipped:', e.message);
  }

  const saved = db.prepare('SELECT * FROM sanity_runs WHERE id = ?').get(id);
  res.json(publicRun(saved, true));
});

module.exports = router;

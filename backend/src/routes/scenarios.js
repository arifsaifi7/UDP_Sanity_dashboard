const express = require('express');
const fs = require('fs');
const path = require('path');
const { db, uid } = require('../db/store');
const { authRequired, requireArea } = require('../middleware/auth');
const { runQuery } = require('../services/oracle');
const { maybeNotifyEmail } = require('../services/emailAlert');
const { maybeNotifyWebhook } = require('../services/teamsWebhook');

const router = express.Router();
router.use(authRequired);

function toBool(v) {
  return !!v;
}

function normalize(row) {
  if (!row) return null;
  let tableConfig = null;
  if (row.table_config) {
    try {
      tableConfig = typeof row.table_config === 'string' ? JSON.parse(row.table_config) : row.table_config;
    } catch (_) {
      tableConfig = null;
    }
  }
  let teamsAlert = null;
  if (row.teams_alert) {
    try {
      teamsAlert = typeof row.teams_alert === 'string' ? JSON.parse(row.teams_alert) : row.teams_alert;
    } catch (_) {
      teamsAlert = null;
    }
  }
  return {
    ...row,
    enabled: toBool(row.enabled),
    alert_popup_enabled: toBool(row.alert_popup_enabled),
    alert_desktop_enabled: toBool(row.alert_desktop_enabled),
    alert_sound_enabled: toBool(row.alert_sound_enabled),
    alert_on_warning: toBool(row.alert_on_warning),
    alert_on_critical: toBool(row.alert_on_critical),
    email_on_warning: toBool(row.email_on_warning),
    email_on_critical: toBool(row.email_on_critical),
    webhook_on_warning: toBool(row.webhook_on_warning),
    webhook_on_critical: toBool(row.webhook_on_critical),
    table_config: tableConfig,
    teams_alert: teamsAlert,
  };
}

function coerceTableConfig(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string') return v; // assume already JSON
  try {
    return JSON.stringify(v);
  } catch (_) {
    return null;
  }
}

const resultCache = new Map();
const refreshInflight = new Map();
const chartQueue = [];
let chartActive = 0;
const CHART_SLOTS = 16;
const cacheFile = path.join(__dirname, '..', '..', 'data', 'scenario-cache.json');
let cacheTimer = null;
const detailCache = new Map();
const detailQueue = [];
const detailRunning = new Set();
let detailActive = 0;
const DETAIL_SLOTS = 2;
const detailFile = path.join(__dirname, '..', '..', 'data', 'detail-cache.json');
let detailTimer = null;

function loadResultCache() {
  try {
    const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    Object.entries(saved || {}).forEach(([key, hit]) => {
      if (hit && hit.payload && hit.payload.ok) resultCache.set(key, hit);
    });
  } catch (_) {
    /* the first successful query creates the file */
  }
}

function persistResultCache() {
  if (cacheTimer) return;
  cacheTimer = setTimeout(() => {
    cacheTimer = null;
    const saved = {};
    resultCache.forEach((hit, key) => {
      if (hit && hit.payload && hit.payload.ok) {
        saved[key] = {
          at: hit.at,
          payload: {
            ...hit.payload,
            rows: (hit.payload.rows || []).slice(0, 40),
            graphRows: (hit.payload.graphRows || []).slice(0, 40),
          },
        };
      }
    });
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFile(cacheFile, JSON.stringify(saved), () => {});
    } catch (err) {
      console.error('[scenario] cache save failed', err.message || err);
    }
  }, 1000);
}

loadResultCache();
loadDetailCache();

function detailKey(scenario) {
  return `${scenario.id}\n${String(scenario.detail_query || '').trim()}`;
}

function loadDetailCache() {
  try {
    const saved = JSON.parse(fs.readFileSync(detailFile, 'utf8'));
    Object.entries(saved || {}).forEach(([key, hit]) => {
      if (hit && hit.payload && hit.payload.ok && Array.isArray(hit.payload.rows)) detailCache.set(key, hit);
    });
  } catch (_) {
    /* the first records fetch creates the file */
  }
}

function persistDetailCache() {
  if (detailTimer) return;
  detailTimer = setTimeout(() => {
    detailTimer = null;
    const saved = {};
    detailCache.forEach((hit, key) => {
      if (!hit || !hit.payload || !hit.payload.ok) return;
      saved[key] = {
        at: hit.at,
        payload: {
          ...hit.payload,
          rows: (hit.payload.rows || []).slice(0, 500),
        },
      };
    });
    try {
      fs.mkdirSync(path.dirname(detailFile), { recursive: true });
      fs.writeFile(detailFile, JSON.stringify(saved), () => {});
    } catch (err) {
      console.error('[scenario] record cache save failed', err.message || err);
    }
  }, 1000);
}

function pumpDetails() {
  while (detailActive < DETAIL_SLOTS && detailQueue.length) {
    const task = detailQueue.shift();
    detailActive += 1;
    detailRunning.add(task.key);
    runQuery(task.conn, String(task.scenario.detail_query || ''), {}, { maxRows: 400, callTimeout: 15000, fastRows: true })
      .then((rows) => {
        const kept = rows.slice(0, 400);
        detailCache.set(task.key, {
          at: Date.now(),
          payload: {
            ok: true,
            scenarioId: task.scenario.id,
            connectionName: task.conn.name,
            rows: kept,
            total: kept.length,
            limited: rows.length >= 400,
            fetchedAt: new Date().toISOString(),
          },
        });
        persistDetailCache();
      })
      .catch((err) => {
        console.error('[scenario] record refresh failed', task.scenario.id, err.message || err);
      })
      .finally(() => {
        detailActive -= 1;
        detailRunning.delete(task.key);
        pumpDetails();
      });
  }
}

function enqueueDetail(scenario, conn) {
  const sql = String(scenario.detail_query || '').trim();
  if (!sql || !conn) return;
  const key = detailKey(scenario);
  if (detailRunning.has(key) || detailQueue.some((task) => task.key === key)) return;
  detailQueue.push({ key, scenario, conn });
  pumpDetails();
}

function isTransientOracleError(message) {
  return /NJS-123|call timeout|Oracle is busy|Oracle query timed out|NJS-500|ORA-01013|ORA-03113|ORA-03114/i.test(message);
}

function isBrokenOracleObject(message) {
  return /ORA-04063|ORA-04045|ORA-00942|ORA-00904|ORA-01031/i.test(message);
}

function oracleErrorText(message) {
  const view = /view "([^"]+)"/i.exec(message);
  if (view) return `Oracle view ${view[1]} is invalid. Compile that view, then refresh this chart.`;
  const named = /ORA-\d+:\s*([^:]+)/i.exec(message);
  if (isBrokenOracleObject(message) && named) return `Oracle object ${named[1].trim()} needs to be compiled before this chart can load.`;
  return message;
}

function queueAhead(key) {
  const index = chartQueue.findIndex((task) => task.key === key);
  return index < 0 ? 0 : index;
}

function pumpCharts() {
  while (chartActive < CHART_SLOTS && chartQueue.length) {
    const task = chartQueue.shift();
    chartActive += 1;
    const started = Date.now();
    const current = refreshInflight.get(task.key);
    if (current) current.started = started;
    let slotHeld = true;
    const releaseSlot = () => {
      if (!slotHeld) return;
      slotHeld = false;
      chartActive -= 1;
      pumpCharts();
    };
    runQuery(task.conn, task.scenario.query, {}, { maxRows: 200, callTimeout: 20000, fastRows: true })
      .then(async (rows) => {
        const early = {
          ok: true,
          partial: true,
          scenarioId: task.scenario.id,
          connectionName: task.conn.name,
          rows,
          graphRows: [],
          fetchedAt: new Date().toISOString(),
        };
        resultCache.set(task.key, { at: Date.now(), payload: early });
        releaseSlot();
        let graphRows = [];
        let graphError;
        const graphSql = String(task.scenario.graph_query || '').trim();
        if (graphSql) {
          try {
            graphRows = await runQuery(task.conn, graphSql, {}, { maxRows: 200, callTimeout: 15000, fastRows: true });
          } catch (graphErr) {
            graphError = oracleErrorText(graphErr.message || String(graphErr));
          }
        }
        const side = async (sql) => {
          const text = String(sql || '').trim();
          if (!text) return { value: null };
          try {
            const sideRows = await runQuery(task.conn, text, {}, { maxRows: 5, callTimeout: 12000 });
            return { value: firstNumber(sideRows) };
          } catch (sideErr) {
            return { value: null, error: oracleErrorText(sideErr.message || String(sideErr)) };
          }
        };
        const left = await side(task.scenario.kpi_left_query);
        const right = await side(task.scenario.kpi_right_query);
        const payload = {
          ok: true,
          scenarioId: task.scenario.id,
          connectionName: task.conn.name,
          rows,
          graphRows,
          graphError,
          kpiLeft: left.value,
          kpiLeftError: left.error,
          kpiRight: right.value,
          kpiRightError: right.error,
          fetchedAt: new Date().toISOString(),
        };
        resultCache.set(task.key, { at: Date.now(), payload });
        persistResultCache();
        enqueueDetail(task.scenario, task.conn);
        if (task.pageUrl) {
          maybeNotifyEmail(task.scenario, rows, task.pageUrl).catch((mailErr) => {
            console.error('[email]', mailErr.message || mailErr);
          });
          maybeNotifyWebhook(task.scenario, rows, task.pageUrl).catch((hookErr) => {
            console.error('[teams]', hookErr.message || hookErr);
          });
        }
        return payload;
      })
      .catch((err) => {
        const message = err.message || String(err);
        console.error('[scenario] refresh failed', task.scenario.id, message);
        const existing = resultCache.get(task.key);
        if (isTransientOracleError(message)) {
          return { ok: false, error: message, rows: [] };
        }
        const text = oracleErrorText(message);
        if (existing && existing.payload && existing.payload.ok) {
          existing.refreshError = text;
          return { ok: false, error: text, rows: [] };
        }
        const payload = { ok: false, error: text, rows: [], broken: isBrokenOracleObject(message) };
        resultCache.set(task.key, {
          at: Date.now(),
          holdMs: payload.broken ? 10 * 60 * 1000 : 60000,
          payload,
        });
        return payload;
      })
      .finally(() => {
        releaseSlot();
        const latest = refreshInflight.get(task.key);
        if (latest && latest.started === started) refreshInflight.delete(task.key);
      });
  }
}

function enqueueChart(scenario, conn, pageUrl) {
  const key = cacheKey(scenario);
  if (refreshInflight.has(key)) return refreshInflight.get(key);
  const entry = { started: Date.now(), queued: true };
  refreshInflight.set(key, entry);
  chartQueue.push({ key, scenario, conn, pageUrl });
  pumpCharts();
  return entry;
}

function cacheKey(scenario) {
  return `${scenario.id}\n${scenario.query || ''}\n${scenario.graph_query || ''}\n${scenario.kpi_left_query || ''}\n${scenario.kpi_right_query || ''}`;
}

function firstNumber(rows) {
  const row = rows && rows[0];
  if (!row) return null;
  for (const key of Object.keys(row)) {
    const raw = row[key];
    if (raw == null || raw === '' || typeof raw === 'boolean') continue;
    const amount = Number(raw);
    if (Number.isFinite(amount)) return amount;
  }
  return null;
}

function pipHealth(scenario, rows, graphRows) {
  if (!/pip/i.test(String(scenario.name || ''))) return undefined;
  const warn = scenario.threshold_warning;
  const crit = scenario.threshold_critical;
  const threshold = warn != null && warn !== '' && Number.isFinite(Number(warn))
    ? Number(warn)
    : crit != null && crit !== '' && Number.isFinite(Number(crit))
      ? Number(crit)
      : null;
  const criticalAt = threshold == null
    ? null
    : warn != null && warn !== '' && crit != null && crit !== '' && Number.isFinite(Number(crit))
      ? Number(crit)
      : threshold * 1.25;
  const list = Array.isArray(graphRows) ? graphRows : [];
  const keys = list[0] ? Object.keys(list[0]) : [];
  const labelKey = keys.find((key) => /remark/i.test(key)) || keys.find((key) => typeof list[0][key] === 'string') || '';
  const valueKey = keys.find((key) => key !== labelKey && typeof list[0][key] === 'number') || '';
  const remarks = [];
  list.forEach((row) => {
    const remark = labelKey ? String(row[labelKey] ?? '').trim() : '';
    const count = valueKey ? Number(row[valueKey]) : NaN;
    if (!remark || !Number.isFinite(count) || /^total$/i.test(remark)) return;
    remarks.push({ remark, count });
  });
  const fromRows = Array.isArray(rows) && rows[0] ? Number(rows[0].VALUE ?? rows[0].value ?? rows[0].COUNT ?? rows[0].count) : NaN;
  const total = Number.isFinite(fromRows) ? fromRows : remarks.reduce((sum, item) => sum + item.count, 0);
  let severity = 'Not graded';
  if (threshold != null && Number.isFinite(total)) {
    if (total <= threshold) severity = 'Healthy';
    else if (total <= Math.max(criticalAt, threshold)) severity = 'Warning';
    else severity = 'Critical';
  }
  return {
    check_name: scenario.name,
    threshold,
    total_count: Number.isFinite(total) ? total : 0,
    severity,
    remarks,
  };
}

function remembered(scenario) {
  const hit = resultCache.get(cacheKey(scenario));
  if (!hit) return null;
  return hit.payload;
}

router.get('/', (req, res) => {
  const card = req.query.view === 'card';
  const rows = db.prepare('SELECT * FROM scenarios ORDER BY position ASC, name ASC').all();
  res.json(
    rows.map((row) => {
      const scenario = normalize(row);
      const payload = remembered(row);
      if (card) {
        scenario.detail_query = scenario.detail_query ? '1' : '';
        scenario.query = '';
        scenario.graph_query = '';
        scenario.kpi_left_query = '';
        scenario.kpi_right_query = '';
        scenario.email_body = '';
        scenario.email_subject = '';
        scenario.webhook_body = '';
        scenario.webhook_subject = '';
        scenario.teams_alert = null;
      }
      const health = pipHealth(scenario, payload && payload.ok ? payload.rows : [], payload && payload.ok ? payload.graphRows : []);
      if (health) scenario.health = health;
      if (payload && payload.ok) {
        scenario.snapshot = {
          rows: (payload.rows || []).slice(0, 40),
          graphRows: (payload.graphRows || []).slice(0, 40),
          kpiLeft: payload.kpiLeft,
          kpiRight: payload.kpiRight,
          fetchedAt: payload.fetchedAt,
          connectionName: payload.connectionName,
        };
      }
      return scenario;
    })
  );
});

router.get('/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM scenarios WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json(normalize(row));
});

const FIELDS = [
  'name',
  'category',
  'check_heading',
  'status_row',
  'lob',
  'description',
  'query',
  'detail_query',
  'graph_query',
  'graph_type',
  'graph_label_field',
  'graph_value_field',
  'kpi_left_label',
  'kpi_left_query',
  'kpi_right_label',
  'kpi_right_query',
  'chart_type',
  'chart_layout',
  'value_field',
  'label_field',
  'refresh_seconds',
  'threshold_warning',
  'threshold_critical',
  'threshold_direction',
  'alert_popup_enabled',
  'alert_popup_ignore_minutes',
  'alert_desktop_enabled',
  'alert_desktop_cooldown_seconds',
  'alert_sound_enabled',
  'alert_on_warning',
  'alert_on_critical',
  'email_on_warning',
  'email_on_critical',
  'email_subject',
  'email_body',
  'webhook_on_warning',
  'webhook_on_critical',
  'webhook_subject',
  'webhook_body',
  'alert_sound_preset',
  'alert_sound_cooldown_seconds',
  'alert_sound_volume',
  'color',
  'unit',
  'enabled',
  'position',
  'kpi_row',
  'kpi_slot',
  'width',
  'table_config',
  'teams_alert',
];

function serializeForStore(f, v) {
  if (f === 'enabled') return v ? 1 : 0;
  if (
    f === 'alert_popup_enabled' ||
    f === 'alert_desktop_enabled' ||
    f === 'alert_sound_enabled' ||
    f === 'alert_on_warning' ||
    f === 'alert_on_critical' ||
    f === 'email_on_warning' ||
    f === 'email_on_critical' ||
    f === 'webhook_on_warning' ||
    f === 'webhook_on_critical'
  ) {
    return v ? 1 : 0;
  }
  if (f === 'table_config' || f === 'teams_alert') return coerceTableConfig(v);
  return v ?? null;
}

router.post('/', requireArea('scenarios'), (req, res) => {
  const body = req.body || {};
  if (!body.name || !body.query) return res.status(400).json({ error: 'name and query required' });
  const id = uid();
  const values = FIELDS.map((f) =>
    f === 'enabled'
      ? (body[f] === undefined ? 1 : body[f] ? 1 : 0)
      : serializeForStore(f, body[f])
  );
  const placeholders = FIELDS.map(() => '?').join(',');
  db.prepare(`INSERT INTO scenarios (id, ${FIELDS.join(',')}) VALUES (?, ${placeholders})`).run(id, ...values);
  res.json(normalize(db.prepare('SELECT * FROM scenarios WHERE id = ?').get(id)));
});

router.put('/:id', requireArea('scenarios'), (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM scenarios WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const body = req.body || {};
  const merged = {};
  for (const f of FIELDS) merged[f] = body[f] !== undefined ? body[f] : existing[f];
  const setClause = FIELDS.map((f) => `${f} = ?`).join(', ');
  db.prepare(`UPDATE scenarios SET ${setClause}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(
    ...FIELDS.map((f) => serializeForStore(f, merged[f])),
    id
  );
  res.json(normalize(db.prepare('SELECT * FROM scenarios WHERE id = ?').get(id)));
});

router.delete('/:id', requireArea('scenarios'), (req, res) => {
  db.prepare('DELETE FROM scenarios WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

router.post('/reorder', requireArea('scenarios'), (req, res) => {
  const list = req.body?.items || [];
  const upd = db.prepare('UPDATE scenarios SET position = ? WHERE id = ?');
  const tx = db.transaction((items) => {
    items.forEach((it, i) => upd.run(it.position ?? i, it.id));
  });
  tx(list);
  res.json({ ok: true });
});

router.post('/:id/records', async (req, res) => {
  const scenario = db.prepare('SELECT * FROM scenarios WHERE id = ?').get(req.params.id);
  if (!scenario) return res.status(404).json({ error: 'Scenario not found' });
  const sql = String(scenario.detail_query || '').trim();
  if (!sql) return res.status(400).json({ error: 'No records query is saved for this scenario' });

  const connId = req.query.conn || req.body?.connectionId;
  let conn;
  if (connId) conn = db.prepare('SELECT * FROM db_connections WHERE id = ?').get(connId);
  else conn = db.prepare('SELECT * FROM db_connections WHERE is_active = 1 LIMIT 1').get();
  if (!conn) return res.status(400).json({ error: 'No active DB connection configured' });

  const key = detailKey(scenario);
  const hit = detailCache.get(key);
  const ttl = Math.max(15, Number(scenario.refresh_seconds) || 60) * 1000;
  if (hit && hit.payload && hit.payload.ok && Array.isArray(hit.payload.rows)) {
    if (Date.now() - hit.at > ttl) enqueueDetail(scenario, conn);
    return res.json({ ...hit.payload, cached: true, stale: Date.now() - hit.at > ttl });
  }

  try {
    const rows = await runQuery(conn, sql, {}, { maxRows: 400, callTimeout: 18000, fastRows: true, interactive: true });
    const kept = rows.slice(0, 400);
    const payload = {
      ok: true,
      scenarioId: scenario.id,
      connectionName: conn.name,
      rows: kept,
      total: kept.length,
      limited: rows.length >= 400,
      fetchedAt: new Date().toISOString(),
    };
    detailCache.set(key, { at: Date.now(), payload });
    persistDetailCache();
    res.json(payload);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

router.post('/:id/run', async (req, res) => {
  const scenario = db.prepare('SELECT * FROM scenarios WHERE id = ?').get(req.params.id);
  if (!scenario) return res.status(404).json({ error: 'Scenario not found' });

  const connId = req.query.conn || req.body?.connectionId;
  let conn;
  if (connId) conn = db.prepare('SELECT * FROM db_connections WHERE id = ?').get(connId);
  else conn = db.prepare('SELECT * FROM db_connections WHERE is_active = 1 LIMIT 1').get();
  if (!conn) return res.status(400).json({ error: 'No active DB connection configured' });

  const ttl = Math.max(15, Number(scenario.refresh_seconds) || 60) * 1000;
  const cached = resultCache.get(cacheKey(scenario));
  const pageUrl = `${req.protocol}://${req.get('host')}/dashboard?focus=${encodeURIComponent(scenario.id)}&category=${encodeURIComponent(scenario.category || 'General')}`;
  const force = req.query.force === '1';
  const watch = req.query.watch === '1';
  const fresh =
    !force && cached && cached.payload && cached.payload.ok && Date.now() - cached.at < Math.max(8000, ttl - 10000);
  if (watch) {
    if (cached && cached.payload) return res.json({ ...cached.payload, cached: true });
    return res.json({ ok: true, pending: true, scenarioId: scenario.id, rows: [] });
  }
  if (fresh) return res.json({ ...cached.payload, cached: true });
  if (!force && cached && cached.payload && cached.payload.ok === false && Date.now() - cached.at < (cached.holdMs || 60000)) {
    return res.json(cached.payload);
  }

  enqueueChart(scenario, conn, pageUrl);
  const ahead = queueAhead(cacheKey(scenario));
  if (cached && cached.payload && cached.payload.ok) {
    return res.json({
      ...cached.payload,
      cached: true,
      stale: true,
      queued: true,
      queueAhead: ahead,
      refreshError: cached.refreshError || undefined,
    });
  }
  return res.json({
    ok: true,
    pending: true,
    queued: true,
    queueAhead: ahead,
    scenarioId: scenario.id,
    rows: [],
    waitingSince: Date.now(),
  });
});

router.post('/run-adhoc', requireArea('scenarios'), async (req, res) => {
  const { query, connectionId } = req.body || {};
  if (!query) return res.status(400).json({ error: 'query required' });
  let conn;
  if (connectionId) conn = db.prepare('SELECT * FROM db_connections WHERE id = ?').get(connectionId);
  else conn = db.prepare('SELECT * FROM db_connections WHERE is_active = 1 LIMIT 1').get();
  if (!conn) return res.status(400).json({ error: 'No active DB connection configured' });
  try {
    const rows = await runQuery(conn, query);
    res.json({ ok: true, rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message || String(e) });
  }
});

module.exports = router;

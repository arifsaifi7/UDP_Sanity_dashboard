const express = require('express');
const { db, uid } = require('../db/store');
const { authRequired, requireArea } = require('../middleware/auth');
const { idsFromText, idsFromUpload } = require('../services/sheetIds');
const repush = require('../services/repush');

const router = express.Router();
router.use(authRequired);

function cleanIds(list) {
  const out = [];
  const seen = new Set();
  const source = Array.isArray(list) ? list : idsFromText(String(list || ''));
  for (const item of source) {
    const id = String(item || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= repush.MAX_IDS) break;
  }
  return out;
}

function isFxUdp(action) {
  const key = String(action?.value || action?.name || '')
    .replace(/[\s_]+/g, '')
    .toUpperCase();
  return key.includes('FXTOUDP');
}

function asProcedure(row) {
  if (!row) return null;
  return { ...row, kind: 'proc', name: row.name, body: row.body, timeout_sec: row.timeout_sec };
}

function matchProcedure(action) {
  if (!action) return null;
  if (action.procedure_id) {
    const bound = db
      .prepare('SELECT * FROM repush_procedures WHERE id = ? AND (enabled IS NULL OR enabled = 1)')
      .get(action.procedure_id);
    if (bound) return asProcedure(bound);
  }
  if (!isFxUdp(action)) return null;
  const named = db
    .prepare(
      `SELECT * FROM repush_procedures
       WHERE (enabled IS NULL OR enabled = 1)
         AND UPPER(REPLACE(name, ' ', '')) LIKE '%FX_UDP_PROFILE_REPUSH%'
       ORDER BY name LIMIT 1`
    )
    .get();
  return asProcedure(named);
}

function loadContext(body) {
  const lob = body.lobId
    ? db.prepare('SELECT * FROM repush_lobs WHERE id = ?').get(body.lobId)
    : null;
  const action = body.actionId
    ? db.prepare('SELECT * FROM repush_actions WHERE id = ?').get(body.actionId)
    : null;
  const flows = db.prepare('SELECT * FROM curl_endpoints WHERE enabled IS NULL OR enabled = 1 ORDER BY name').all();
  let flow = null;
  if (body.flowId) {
    flow = asProcedure(db.prepare('SELECT * FROM repush_procedures WHERE id = ?').get(body.flowId));
    if (!flow) {
      const curl = flows.find((item) => item.id === body.flowId);
      if (curl) flow = { ...curl, kind: 'curl' };
    }
  }
  if (!flow) {
    flow = matchProcedure(action);
    if (!flow) {
      const curl = repush.matchFlow(flows, lob, action);
      if (curl) flow = { ...curl, kind: 'curl' };
    }
  }
  let scenario = null;
  const scenarioId = body.scenarioId || flow?.scenario_id;
  if (scenarioId) {
    const row = db.prepare('SELECT * FROM repush_scenarios WHERE id = ?').get(scenarioId);
    if (row) scenario = { ...row, query: row.query_sql, bind_names: row.bind_names || '' };
  }
  return { lob, action, flow, scenario };
}

function bindNames(sql) {
  const names = [];
  const seen = new Set();
  const stripped = String(sql || '').replace(/'([^']|'')*'/g, "''");
  const re = /:([A-Za-z_][A-Za-z0-9_]*)/g;
  let match;
  while ((match = re.exec(stripped))) {
    const key = match[1].toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(match[1]);
  }
  return names;
}

function cleanBindNames(raw) {
  return String(raw || '')
    .split(',')
    .map((name) => name.trim().replace(/^:/, ''))
    .filter(Boolean)
    .join(', ');
}

function publicScenario(row) {
  if (!row) return null;
  const declared = cleanBindNames(row.bind_names);
  const binds = declared ? declared.split(', ') : bindNames(row.query_sql);
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    sql: row.query_sql,
    bind_names: declared,
    binds,
    updated_at: row.updated_at,
    created_at: row.created_at,
  };
}

router.get('/catalog', (req, res) => {
  const steps = db.prepare('SELECT * FROM repush_action_steps ORDER BY position, name').all();
  const byAction = {};
  for (const step of steps) {
    if (!byAction[step.action_id]) byAction[step.action_id] = [];
    byAction[step.action_id].push(step);
  }
  const actions = db
    .prepare('SELECT * FROM repush_actions ORDER BY position, name')
    .all()
    .map((action) => ({
      ...action,
      requires_step: !!action.requires_step,
      step_names: byAction[action.id] || [],
    }));
  const procedures = db.prepare('SELECT * FROM repush_procedures ORDER BY name').all().map((row) => ({
    ...row,
    kind: 'proc',
  }));
  const curls = db.prepare('SELECT * FROM curl_endpoints ORDER BY name').all().map((row) => ({
    ...row,
    kind: 'curl',
  }));
  res.json({
    lobs: db.prepare('SELECT * FROM repush_lobs ORDER BY position, name').all(),
    actions,
    procedures,
    flows: [...procedures, ...curls],
    scenarios: db
      .prepare('SELECT * FROM repush_scenarios ORDER BY name')
      .all()
      .map(publicScenario),
  });
});

router.get('/scenarios', (req, res) => {
  res.json(db.prepare('SELECT * FROM repush_scenarios ORDER BY name').all().map(publicScenario));
});

router.post('/scenarios/test', requireArea('repush'), async (req, res) => {
  const sql = String(req.body?.sql || '').trim();
  if (!sql) return res.status(400).json({ error: 'SQL is required' });
  const conn = repush.connectionById(req.body?.connectionId) || repush.activeConnection();
  if (!conn) return res.status(400).json({ error: 'No active DB connection configured' });
  const binds = req.body?.binds && typeof req.body.binds === 'object' ? req.body.binds : {};
  try {
    const rows = await repush.runScenarioQuery(conn, sql, binds);
    const columns = rows[0] ? Object.keys(rows[0]) : [];
    res.json({ columns, rows: rows.slice(0, 20), total: rows.length });
  } catch (err) {
    res.status(500).json({ error: err.message || String(err) });
  }
});

router.post('/scenarios', requireArea('repush'), (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const sql = String(req.body?.sql || '').trim();
  if (!name || !sql) return res.status(400).json({ error: 'Name and SQL are required' });
  const id = uid();
  db.prepare('INSERT INTO repush_scenarios (id, name, description, query_sql, bind_names) VALUES (?,?,?,?,?)').run(
    id,
    name,
    String(req.body?.description || '').trim() || null,
    sql,
    cleanBindNames(req.body?.bind_names) || null
  );
  res.json(publicScenario(db.prepare('SELECT * FROM repush_scenarios WHERE id = ?').get(id)));
});

router.put('/scenarios/:id', requireArea('repush'), (req, res) => {
  const cur = db.prepare('SELECT * FROM repush_scenarios WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 80) : cur.name;
  const sql = req.body?.sql !== undefined ? String(req.body.sql).trim() : cur.query_sql;
  if (!name || !sql) return res.status(400).json({ error: 'Name and SQL are required' });
  const description = req.body?.description !== undefined ? String(req.body.description).trim() || null : cur.description;
  const bindNamesValue = req.body?.bind_names !== undefined ? cleanBindNames(req.body.bind_names) || null : cur.bind_names;
  db.prepare(
    'UPDATE repush_scenarios SET name=?, description=?, query_sql=?, bind_names=?, updated_at=CURRENT_TIMESTAMP WHERE id=?'
  ).run(name, description, sql, bindNamesValue, cur.id);
  res.json(publicScenario(db.prepare('SELECT * FROM repush_scenarios WHERE id = ?').get(cur.id)));
});

router.delete('/scenarios/:id', requireArea('repush'), (req, res) => {
  db.prepare('DELETE FROM repush_scenarios WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

router.post('/lobs', requireArea('repush'), (req, res) => {
  const name = String(req.body?.name || '').trim();
  const value = String(req.body?.value || '').trim();
  if (!name || !value) return res.status(400).json({ error: 'Name and value are required' });
  const id = uid();
  const position = Number(req.body?.position) || 0;
  db.prepare(
    'INSERT INTO repush_lobs (id, name, value, flow_code, position) VALUES (?,?,?,?,?)'
  ).run(id, name, value, req.body?.flow_code || null, position);
  res.json(db.prepare('SELECT * FROM repush_lobs WHERE id = ?').get(id));
});

router.put('/lobs/:id', requireArea('repush'), (req, res) => {
  const cur = db.prepare('SELECT * FROM repush_lobs WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  db.prepare(
    'UPDATE repush_lobs SET name=?, value=?, flow_code=?, position=?, updated_at=CURRENT_TIMESTAMP WHERE id=?'
  ).run(b.name ?? cur.name, b.value ?? cur.value, b.flow_code ?? cur.flow_code, b.position ?? cur.position, cur.id);
  res.json(db.prepare('SELECT * FROM repush_lobs WHERE id = ?').get(cur.id));
});

router.delete('/lobs/:id', requireArea('repush'), (req, res) => {
  db.prepare('DELETE FROM repush_lobs WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

router.post('/actions', requireArea('repush'), (req, res) => {
  const name = String(req.body?.name || '').trim();
  const value = String(req.body?.value || '').trim();
  if (!name || !value) return res.status(400).json({ error: 'Name and value are required' });
  const id = uid();
  const segment = String(req.body?.url_segment || '').trim() || value.toLowerCase();
  const procedureId = String(req.body?.procedure_id || '').trim() || null;
  db.prepare(
    'INSERT INTO repush_actions (id, name, value, url_segment, requires_step, procedure_id, position) VALUES (?,?,?,?,?,?,?)'
  ).run(id, name, value, segment, req.body?.requires_step ? 1 : 0, procedureId, Number(req.body?.position) || 0);
  res.json({ ...db.prepare('SELECT * FROM repush_actions WHERE id = ?').get(id), requires_step: !!req.body?.requires_step, step_names: [] });
});

router.put('/actions/:id', requireArea('repush'), (req, res) => {
  const cur = db.prepare('SELECT * FROM repush_actions WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  const value = b.value ?? cur.value;
  const segment = String(b.url_segment ?? cur.url_segment ?? '').trim() || String(value || '').toLowerCase();
  const requires = b.requires_step !== undefined ? (b.requires_step ? 1 : 0) : cur.requires_step ? 1 : 0;
  const procedureId = b.procedure_id !== undefined ? (String(b.procedure_id || '').trim() || null) : cur.procedure_id;
  db.prepare(
    `UPDATE repush_actions
     SET name=?, value=?, url_segment=?, requires_step=?, procedure_id=?, position=?, updated_at=CURRENT_TIMESTAMP
     WHERE id=?`
  ).run(b.name ?? cur.name, value, segment, requires, procedureId, b.position ?? cur.position, cur.id);
  const saved = db.prepare('SELECT * FROM repush_actions WHERE id = ?').get(cur.id);
  const stepNames = db.prepare('SELECT * FROM repush_action_steps WHERE action_id = ? ORDER BY position, name').all(cur.id);
  res.json({ ...saved, requires_step: !!saved.requires_step, step_names: stepNames });
});

router.delete('/actions/:id', requireArea('repush'), (req, res) => {
  db.prepare('DELETE FROM repush_action_steps WHERE action_id = ?').run(req.params.id);
  db.prepare('DELETE FROM repush_actions WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

router.post('/actions/:id/steps', requireArea('repush'), (req, res) => {
  const action = db.prepare('SELECT id FROM repush_actions WHERE id = ?').get(req.params.id);
  if (!action) return res.status(404).json({ error: 'Action not found' });
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Step name is required' });
  const id = uid();
  db.prepare('INSERT INTO repush_action_steps (id, action_id, name, position) VALUES (?,?,?,?)').run(
    id,
    req.params.id,
    name,
    Number(req.body?.position) || 0
  );
  res.json(db.prepare('SELECT * FROM repush_action_steps WHERE id = ?').get(id));
});

router.delete('/actions/:id/steps/:stepId', requireArea('repush'), (req, res) => {
  db.prepare('DELETE FROM repush_action_steps WHERE id = ? AND action_id = ?').run(req.params.stepId, req.params.id);
  res.json({ ok: true });
});

router.post('/fetch-ids', requireArea('repush'), async (req, res) => {
  const sql = String(req.body?.sql || '').trim();
  if (!sql) return res.status(400).json({ error: 'SQL is required' });
  const conn = repush.connectionById(req.body?.connectionId);
  if (!conn) return res.status(400).json({ error: 'Select a database for Transaction repush' });
  try {
    const rows = await repush.runScenarioQuery(conn, sql, {});
    const ids = [];
    const seen = new Set();
    for (const row of rows) {
      const value = row && typeof row === 'object' ? Object.values(row)[0] : row;
      const id = value == null ? '' : String(value).trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= repush.MAX_IDS) break;
    }
    res.json({ ids, total: ids.length });
  } catch (err) {
    res.status(500).json({ error: err.message || String(err) });
  }
});

router.post('/parse-file', requireArea('repush'), (req, res) => {
  const name = String(req.body?.filename || '');
  const raw = String(req.body?.contentBase64 || '');
  if (!raw) return res.status(400).json({ error: 'File content is required' });
  try {
    const ids = cleanIds(idsFromUpload(name, Buffer.from(raw, 'base64')));
    res.json({ ids, total: ids.length });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not read that file. Save it as CSV and try again.' });
  }
});

router.post('/preview', requireArea('repush'), async (req, res) => {
  const ids = cleanIds(req.body?.ids);
  if (!ids.length) return res.status(400).json({ error: 'Load at least one order id' });
  const ctx = loadContext(req.body || {});
  if (!ctx.flow) return res.status(400).json({ error: 'Pick a flow, or add a curl named FLOWCODE_ACTION' });
  const conn = repush.connectionById(req.body?.connectionId);
  if (!conn) return res.status(400).json({ error: 'Select a database for Transaction repush' });
  try {
    const preview = await repush.previewOne({
      orderId: ids[0],
      flow: ctx.flow,
      scenario: ctx.scenario,
      lob: ctx.lob,
      action: ctx.action,
      conn,
      stepName: req.body?.stepName,
    });
    res.json(preview);
  } catch (err) {
    res.status(500).json({ error: err.message || String(err) });
  }
});

router.post('/runs', requireArea('repush'), (req, res) => {
  const ids = cleanIds(req.body?.ids);
  if (!ids.length) return res.status(400).json({ error: 'Load at least one order id' });
  const ctx = loadContext(req.body || {});
  if (!ctx.lob || !ctx.action) return res.status(400).json({ error: 'LOB and action are required' });
  if (!ctx.flow) return res.status(400).json({ error: 'Pick a flow, or add a curl named FLOWCODE_ACTION' });
  if (ctx.flow.enabled === 0) return res.status(400).json({ error: 'That flow is disabled' });
  const conn = repush.connectionById(req.body?.connectionId);
  if (!conn) return res.status(400).json({ error: 'Select a database for Transaction repush' });
  const id = uid();
  const mode = ctx.flow.kind === 'proc' ? 'proc' : req.body?.mode === 'jmeter' ? 'jmeter' : 'curl';
  db.prepare(
    `INSERT INTO repush_runs
      (id, started_at, status, lob_name, action_name, flow_name, scenario_name, mode, notes, total, triggered_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    new Date().toISOString(),
    'running',
    ctx.lob.name,
    ctx.action.name,
    ctx.flow.name,
    ctx.scenario?.name || null,
    mode,
    req.body?.notes || null,
    ids.length,
    req.user?.username || null
  );
  const runCtx = {
    ...ctx,
    conn,
    mode,
    stepName: req.body?.stepName || '',
    threads: req.body?.threads,
    rampUp: req.body?.rampUp,
  };
  repush.executeRun(id, ids, runCtx);
  res.json({ id });
});

router.post('/runs/:id/stop', requireArea('repush'), (req, res) => {
  repush.requestStop(req.params.id);
  res.json({ ok: true });
});

router.get('/runs', (req, res) => {
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();
  const q = String(req.query.q || '').trim().toLowerCase();
  let rows = db.prepare('SELECT * FROM repush_runs ORDER BY started_at DESC LIMIT 500').all();
  if (from) rows = rows.filter((row) => String(row.started_at || '') >= from);
  if (to) rows = rows.filter((row) => String(row.started_at || '').slice(0, 10) <= to);
  if (q) {
    rows = rows.filter((row) =>
      `${row.id} ${row.flow_name} ${row.mode} ${row.status} ${row.lob_name} ${row.action_name} ${row.triggered_by || ''} ${row.notes || ''}`
        .toLowerCase()
        .includes(q)
    );
  }
  res.json(rows);
});

router.get('/runs/:id', (req, res) => {
  const run = db.prepare('SELECT * FROM repush_runs WHERE id = ?').get(req.params.id);
  if (!run) return res.status(404).json({ error: 'Not found' });
  const full = req.query.detail === '1';
  const results = db
    .prepare('SELECT * FROM repush_results WHERE run_id = ? ORDER BY created_at ASC LIMIT 2000')
    .all(req.params.id)
    .map((row) => {
      let request = null;
      if (full && row.request_json) {
        try {
          request = JSON.parse(row.request_json);
        } catch (_) {
          request = null;
        }
      }
      const { request_json, ...rest } = row;
      return full ? { ...rest, request } : rest;
    });
  res.json({ ...run, results });
});

module.exports = router;

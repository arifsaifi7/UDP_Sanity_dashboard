const http = require('http');
const https = require('https');
const oracledb = require('oracledb');
const { db, uid } = require('../db/store');
const { runQuery, runStatement, withDedicatedConnection, queryOn } = require('./oracle');

const jobs = new Map();
const MAX_IDS = 5000;
const DEFAULT_THREADS = 10;
const CURL_THREADS = 8;
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: CURL_THREADS });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: CURL_THREADS, rejectUnauthorized: false });

function applyPlaceholders(template, vars) {
  const fill = (key) => {
    const found = Object.keys(vars).find((k) => k.toLowerCase() === key.toLowerCase());
    if (found == null || vars[found] == null) return null;
    return String(vars[found]);
  };
  return String(template == null ? '' : template)
    .replace(/\$\{\s*([A-Za-z0-9_]+)\s*\}/g, (match, key) => fill(key) ?? match)
    .replace(/\{([A-Za-z0-9_]+)\}/g, (match, key) => fill(key) ?? match);
}

function sqlBindNames(sql) {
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

function bindsFor(sql, orderId, declared) {
  const names = sqlBindNames(sql);
  const listed = String(declared || '')
    .split(',')
    .map((name) => name.trim().replace(/^:/, ''))
    .filter(Boolean);
  const first = listed[0] || names[0];
  if (!first) return {};
  const actual = names.find((name) => name.toLowerCase() === first.toLowerCase()) || first;
  return { [actual]: orderId };
}

function invalidNumber(err) {
  return err?.errorNum === 1722 || /ORA-01722/i.test(String(err?.message || err || ''));
}

function asNumberBind(value) {
  if (value == null || (typeof value === 'object' && value.type)) return null;
  let text = String(value).trim().replace(/[\u00A0\u200B]/g, '').replace(/,/g, '');
  if (/^-?\d+\.0+$/.test(text)) text = text.replace(/\.0+$/, '');
  if (!/^-?\d+$/.test(text)) return null;
  return { val: text, type: oracledb.DB_TYPE_NUMBER };
}

function numberBinds(binds) {
  const next = {};
  let changed = false;
  for (const [key, value] of Object.entries(binds || {})) {
    const typed = asNumberBind(value);
    if (typed) {
      next[key] = typed;
      changed = true;
    } else {
      next[key] = value;
    }
  }
  return changed ? next : null;
}

async function runScenarioQuery(conn, sql, binds = {}) {
  try {
    return await runQuery(conn, sql, binds);
  } catch (err) {
    const retry = numberBinds(binds);
    if (!retry || !invalidNumber(err)) throw err;
    return runQuery(conn, sql, retry);
  }
}

function placeholderBag(orderId, lob, action, row, stepName) {
  const step = String(stepName || '');
  const bag = {
    order_id: orderId,
    ORDER_ID: orderId,
    LOB: lob?.value || '',
    LOB_LOWER: String(lob?.value || '').toLowerCase(),
    LOB_UPPER: String(lob?.value || '').toUpperCase(),
    ACTION: action?.value || '',
    ACTION_LOWER: String(action?.value || '').toLowerCase(),
    ACTION_UPPER: String(action?.value || '').toUpperCase(),
    ACTION_URL: action?.url_segment || String(action?.value || '').toLowerCase(),
    ACTION_URL_LOWER: String(action?.url_segment || action?.value || '').toLowerCase(),
    ACTION_URL_UPPER: String(action?.url_segment || action?.value || '').toUpperCase(),
    STEP_NAME: step,
  };
  if (row && typeof row === 'object') {
    for (const [key, value] of Object.entries(row)) {
      bag[key] = value == null ? '' : value;
    }
  }
  return bag;
}

function parseHeaders(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return { ...raw };
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function buildRequest(flow, bag) {
  const headers = {};
  for (const [key, value] of Object.entries(parseHeaders(flow.headers))) {
    headers[key] = applyPlaceholders(value, bag);
  }
  return {
    method: (flow.method || 'POST').toUpperCase(),
    url: applyPlaceholders(flow.url, bag),
    headers,
    body: applyPlaceholders(flow.body || '', bag),
  };
}

function httpCall(spec, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(spec.url);
    } catch (e) {
      reject(new Error(`Bad URL: ${spec.url}`));
      return;
    }
    const secure = url.protocol === 'https:';
    const lib = secure ? https : http;
    const headers = { ...spec.headers };
    const body = spec.body && !['GET', 'HEAD'].includes(spec.method) ? spec.body : '';
    if (body && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    let settled = false;
    const req = lib.request(
      {
        method: spec.method,
        hostname: url.hostname,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        headers,
        timeout: timeoutMs,
        family: 4,
        autoSelectFamily: false,
        rejectUnauthorized: false,
        agent: secure ? httpsAgent : httpAgent,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        const expected = Number(res.headers['content-length']);
        const hasLength = Number.isFinite(expected) && expected >= 0;
        let idle;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(idle);
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks).toString('utf8').slice(0, 500),
          });
          res.destroy();
          req.destroy();
        };
        const armIdle = () => {
          clearTimeout(idle);
          idle = setTimeout(finish, 400);
        };
        res.on('data', (chunk) => {
          if (size < 4000) chunks.push(chunk);
          size += chunk.length;
          if (hasLength && size >= expected) {
            finish();
            return;
          }
          if (!hasLength) armIdle();
        });
        res.on('end', finish);
        res.on('aborted', finish);
        res.on('error', finish);
        if (!hasLength || expected === 0) armIdle();
      }
    );
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    req.on('timeout', () => {
      if (settled) return;
      req.destroy(new Error('Request timed out'));
    });
    if (body) req.write(body);
    req.end();
  });
}

async function rowsForScenario(runner, scenario, orderId) {
  if (!scenario) return {};
  const binds = bindsFor(scenario.query, orderId, scenario.bind_names);
  let rows;
  try {
    rows = await runner(scenario.query, binds);
  } catch (err) {
    const retry = numberBinds(binds);
    if (!retry || !invalidNumber(err)) throw err;
    rows = await runner(scenario.query, retry);
  }
  if (!rows.length) {
    const err = new Error('Query returned no row for this id');
    err.code = 'NO_ROW';
    throw err;
  }
  return rows[0];
}

async function rowForOrder(conn, scenario, orderId) {
  return rowsForScenario((sql, binds) => runScenarioQuery(conn, sql, binds), scenario, orderId);
}

async function rowOnConnection(connection, scenario, orderId) {
  return rowsForScenario((sql, binds) => queryOn(connection, sql, binds), scenario, orderId);
}

function flowKey(value) {
  return String(value || '').replace(/\s+/g, '').toUpperCase();
}

const FLOW_ALIASES = {
  TELEMEDIA: ['TELE'],
};

function lobFlowCodes(lob) {
  const primary = [lob.flow_code, lob.value, lob.name]
    .map(flowKey)
    .filter((code, index, all) => code && all.indexOf(code) === index);
  const aliases = [];
  for (const code of primary) {
    for (const alias of FLOW_ALIASES[code] || []) {
      if (!primary.includes(alias) && !aliases.includes(alias)) aliases.push(alias);
    }
  }
  return { primary, aliases };
}

function pickFlow(named, codes, act) {
  for (const code of codes) {
    const exact = named.find((item) => item.name === `${code}_${act}`);
    if (exact) return exact.flow;
  }
  for (const code of codes) {
    const universal = named.find((item) => item.name.startsWith(`${code}_`) && item.name.includes('UNIVERSAL'));
    if (universal) return universal.flow;
  }
  for (const code of codes) {
    const prefixed = named.filter((item) => item.name.startsWith(`${code}_`));
    if (prefixed.length === 1) return prefixed[0].flow;
  }
  return null;
}

function matchFlow(flows, lob, action) {
  if (!lob || !action) return null;
  const { primary, aliases } = lobFlowCodes(lob);
  const act = flowKey(action.value || action.name);
  const named = (flows || []).map((flow) => ({ flow, name: flowKey(flow.name) }));
  return pickFlow(named, primary, act) || pickFlow(named, aliases, act);
}

async function previewOne({ orderId, flow, scenario, lob, action, conn, stepName }) {
  const row = await rowForOrder(conn, scenario, orderId);
  const bag = placeholderBag(orderId, lob, action, row, stepName);
  if (flow.kind === 'proc') {
    return {
      orderId,
      row,
      request: {
        method: 'PROC',
        url: flow.name,
        headers: {},
        body: applyPlaceholders(flow.body || '', bag),
      },
    };
  }
  const request = buildRequest(flow, bag);
  return { orderId, row, request };
}

function insertResult(runId, orderId, status, httpStatus, detail, elapsed, request) {
  const saved = request
    ? JSON.stringify({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: request.body,
      }).slice(0, 20000)
    : null;
  db.prepare(
    `INSERT INTO repush_results (id, run_id, order_id, status, http_status, detail, elapsed_ms, request_json)
     VALUES (?,?,?,?,?,?,?,?)`
  ).run(uid(), runId, orderId, status, httpStatus, String(detail || '').slice(0, 2000), elapsed, saved);
  if (status === 'ok') {
    db.prepare('UPDATE repush_runs SET ok_count = ok_count + 1 WHERE id = ?').run(runId);
  } else {
    db.prepare('UPDATE repush_runs SET fail_count = fail_count + 1 WHERE id = ?').run(runId);
  }
}

async function processId(runId, orderId, ctx) {
  const started = Date.now();
  try {
    const row = await rowForOrder(ctx.conn, ctx.scenario, orderId);
    const bag = placeholderBag(orderId, ctx.lob, ctx.action, row, ctx.stepName);
    if (ctx.flow.kind === 'proc') {
      const sql = applyPlaceholders(ctx.flow.body || '', bag).trim();
      if (!sql) throw new Error('Procedure body is empty');
      const timeout = Math.max(5, Math.min(600, Number(ctx.flow.timeout_sec) || 60)) * 1000;
      await runStatement(ctx.conn, sql, { order_id: String(orderId) }, { callTimeout: timeout });
      insertResult(
        runId,
        orderId,
        'ok',
        0,
        'Procedure completed',
        Date.now() - started,
        { method: 'PROC', url: ctx.flow.name, headers: {}, body: sql }
      );
      return;
    }
    const request = buildRequest(ctx.flow, bag);
    const response = await httpCall(request);
    const ok = response.status >= 200 && response.status < 300;
    insertResult(
      runId,
      orderId,
      ok ? 'ok' : 'fail',
      response.status,
      response.body || `HTTP ${response.status}`,
      Date.now() - started,
      request
    );
  } catch (err) {
    insertResult(runId, orderId, 'fail', 0, err.message || String(err), Date.now() - started, null);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function threadPlan(ctx) {
  const threads = Math.max(1, Math.min(50, parseInt(ctx.threads, 10) || DEFAULT_THREADS));
  const rampUp = Math.max(0, Math.min(3600, Number(ctx.rampUp) || 0));
  return { threads, rampUp };
}

async function prepareCurl(connection, runId, ids, ctx) {
  const ready = [];
  for (const orderId of ids) {
    if (jobs.get(runId)?.stop) break;
    const started = Date.now();
    try {
      const row = connection
        ? await rowOnConnection(connection, ctx.scenario, orderId)
        : await rowForOrder(ctx.conn, ctx.scenario, orderId);
      const bag = placeholderBag(orderId, ctx.lob, ctx.action, row, ctx.stepName);
      ready.push({ orderId, request: buildRequest(ctx.flow, bag), prep: Date.now() - started });
    } catch (err) {
      insertResult(runId, orderId, 'fail', 0, err.message || String(err), Date.now() - started, null);
    }
  }
  return ready;
}

async function sendCurlBatch(runId, prepared) {
  let cursor = 0;
  const pool = Math.min(CURL_THREADS, Math.max(prepared.length, 1));
  const worker = async () => {
    while (!jobs.get(runId)?.stop) {
      const index = cursor;
      cursor += 1;
      if (index >= prepared.length) return;
      const item = prepared[index];
      const started = Date.now();
      try {
        const response = await httpCall(item.request);
        const ok = response.status >= 200 && response.status < 300;
        insertResult(
          runId,
          item.orderId,
          ok ? 'ok' : 'fail',
          response.status,
          response.body || `HTTP ${response.status}`,
          Date.now() - started + item.prep,
          item.request
        );
      } catch (err) {
        insertResult(runId, item.orderId, 'fail', 0, err.message || String(err), Date.now() - started + item.prep, item.request);
      }
    }
  };
  await Promise.all(Array.from({ length: pool }, () => worker()));
}

async function executeRun(runId, ids, ctx) {
  jobs.set(runId, { stop: false });
  const worker = async () => {
    if (ctx.mode === 'curl') {
      const prepared = ctx.conn
        ? await withDedicatedConnection(ctx.conn, (connection) => prepareCurl(connection, runId, ids, ctx))
        : await prepareCurl(null, runId, ids, ctx);
      await sendCurlBatch(runId, prepared);
      return;
    }
    let cursor = 0;
    const plan = ctx.mode === 'jmeter' ? threadPlan(ctx) : { threads: 1, rampUp: 0 };
    const pool = Math.min(plan.threads, Math.max(ids.length, 1));
    const gap = pool > 1 ? (plan.rampUp * 1000) / pool : 0;
    const runSlot = async (slot) => {
      const wait = gap * slot;
      let waited = 0;
      while (waited < wait) {
        if (jobs.get(runId)?.stop) return;
        const slice = Math.min(200, wait - waited);
        await sleep(slice);
        waited += slice;
      }
      while (!jobs.get(runId)?.stop) {
        const index = cursor;
        cursor += 1;
        if (index >= ids.length) return;
        await processId(runId, ids[index], ctx);
      }
    };
    await Promise.all(Array.from({ length: Math.min(pool, ids.length) }, (_, slot) => runSlot(slot)));
  };
  try {
    await worker();
    const stopped = !!jobs.get(runId)?.stop;
    const row = db.prepare('SELECT ok_count, fail_count, total FROM repush_runs WHERE id = ?').get(runId);
    let status = 'success';
    if (stopped) status = 'stopped';
    else if (row.fail_count && row.ok_count) status = 'partial';
    else if (row.fail_count && !row.ok_count) status = 'failed';
    db.prepare(
      'UPDATE repush_runs SET status = ?, finished_at = ? WHERE id = ?'
    ).run(status, new Date().toISOString(), runId);
  } catch (err) {
    db.prepare(
      'UPDATE repush_runs SET status = ?, finished_at = ? WHERE id = ?'
    ).run('failed', new Date().toISOString(), runId);
    console.error('[repush]', err.message || err);
  } finally {
    jobs.delete(runId);
  }
}

function requestStop(runId) {
  const job = jobs.get(runId);
  if (job) job.stop = true;
  db.prepare(
    "UPDATE repush_runs SET status = 'stopping' WHERE id = ? AND status = 'running'"
  ).run(runId);
}

function activeConnection() {
  return db.prepare('SELECT * FROM db_connections WHERE is_active = 1 LIMIT 1').get();
}

function connectionById(id) {
  const wanted = String(id || '').trim();
  if (!wanted) return null;
  return db.prepare('SELECT * FROM db_connections WHERE id = ?').get(wanted) || null;
}

module.exports = {
  MAX_IDS,
  applyPlaceholders,
  bindsFor,
  runScenarioQuery,
  matchFlow,
  previewOne,
  executeRun,
  requestStop,
  activeConnection,
  connectionById,
};

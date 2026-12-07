/**
 * Order Clearance execution engine.
 *
 * Executes a configurable job that mimics the BLACK_PARTIAL_UNBARRING /
 * BLACK_PARTIAL_UNBARRINF_STATUS_2 Python scripts:
 *
 *   1. Open Oracle connection using the referenced DB connection.
 *   2. Run the SELECT query.
 *   3. For each row:
 *        a. Skip if `required_field` is null.
 *        b. Run every `pre_sql` step (bound with row values), commit, and
 *           close any database link so the HTTP service can see status 6.
 *        c. Substitute placeholders in `request_body_template` and POST to
 *           `endpoint_url`.
 *        d. On HTTP 2xx: run every `post_success_sql` step and commit.
 *        e. Otherwise: log the failure and continue (no rollback of pre_sql
 *           — matches the Python behaviour where the Status=6 update stays).
 *   4. Persist run stats and log.
 *
 * Concurrency: one running instance per job at a time. In-memory Map guards
 * this.
 */

const oracledb = require('oracledb');
const { db, uid } = require('../db/store');

const MAX_LOG_CHARS = 48_000;
const inFlight = new Map();
const stopFlags = new Set(); // jobId -> runId
const JOB_SLOTS = 2;
let jobsActive = 0;
const jobWaiters = [];

function takeJobSlot(jobId) {
  if (stopFlags.has(jobId)) return Promise.resolve(false);
  if (jobsActive < JOB_SLOTS) {
    jobsActive += 1;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    jobWaiters.push({ jobId, resolve });
  });
}

function releaseJobSlot() {
  while (jobWaiters.length) {
    const next = jobWaiters.shift();
    if (stopFlags.has(next.jobId)) {
      next.resolve(false);
      continue;
    }
    next.resolve(true);
    return;
  }
  jobsActive = Math.max(0, jobsActive - 1);
}

function cancelQueuedJob(jobId) {
  const index = jobWaiters.findIndex((waiter) => waiter.jobId === jobId);
  if (index < 0) return false;
  const [waiter] = jobWaiters.splice(index, 1);
  waiter.resolve(false);
  return true;
}

// ─── helpers ────────────────────────────────────────────────────────────────

function parseJsonSafe(text, fallback = null) {
  if (text == null || text === '') return fallback;
  if (typeof text === 'object') return text;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

// Named Oracle binds in a query, such as :account or :dpd. Skips text
// inside strings and comments. These are values typed on the job, not
// columns from a selected row.
function sqlBindNames(sql) {
  const names = [];
  const seen = new Set();
  const text = String(sql || '');
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'" && text[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (text[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '-' && text[i + 1] === '-') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === ':' && /[A-Za-z]/.test(text[i + 1] || '')) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_$#]/.test(text[j])) j += 1;
      const name = text.slice(i + 1, j);
      const key = name.toUpperCase();
      if (!seen.has(key)) {
        seen.add(key);
        names.push(name);
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return names;
}

function inputValue(inputs, name) {
  if (!inputs || typeof inputs !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(inputs, name)) return inputs[name];
  const target = String(name || '').toUpperCase();
  for (const key of Object.keys(inputs)) {
    if (key.toUpperCase() === target) return inputs[key];
  }
  return undefined;
}

function runInputMap(job) {
  const raw = job && job.run_inputs;
  const stored = typeof raw === 'string' ? parseJsonSafe(raw, {}) : raw;
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
}

function applyRunInputs(sql, inputs, binds, logLines, label) {
  const names = sqlBindNames(sql);
  const missing = [];
  names.forEach((name) => {
    const value = inputValue(inputs, name);
    const text = value == null ? '' : String(value).trim();
    if (!text) missing.push(name);
    else binds[name] = text;
  });
  if (missing.length) {
    const error = new Error(`Enter a value for ${missing.map((name) => `:${name}`).join(', ')}`);
    error.status = 400;
    throw error;
  }
  if (names.length && logLines) {
    const line = `[${label}] ${names.map((name) => `:${name}=${binds[name]}`).join(', ')}`;
    if (typeof logLines === 'function') logLines(line);
    else logLines.push(line);
  }
  return binds;
}

function getRowValue(row, colName) {
  if (!colName) return undefined;
  if (row[colName] !== undefined) return row[colName];
  const up = colName.toUpperCase();
  for (const k of Object.keys(row)) {
    if (k.toUpperCase() === up) return row[k];
  }
  return undefined;
}

/**
 * Substitute placeholders inside a plain string. Recognises 6 patterns so
 * users can copy-paste from Postman / their browser without worrying about
 * URL-encoding:
 *   1. ${VAR}          – canonical
 *   2. {{VAR}}         – Postman-style
 *   3. {VAR}           – naked braces (VAR must be UPPER_SNAKE to avoid
 *                        collisions with legit text)
 *   4. %24%7BVAR%7D    – URL-encoded of (1)
 *   5. %7B%7BVAR%7D%7D – URL-encoded of (2)
 *   6. %7BVAR%7D       – URL-encoded of (3) (UPPER_SNAKE only)
 *
 * If the referenced column is not found:
 *   - patterns (1), (2), (4), (5) resolve to the empty string
 *   - patterns (3), (6) are LEFT UNCHANGED to avoid mangling literal braces
 */
function substituteFlex(str, row) {
  if (typeof str !== 'string' || !str) return str;
  const dollarBrace = (name) => {
    const v = getRowValue(row, name);
    return v === null || v === undefined ? '' : String(v);
  };
  const nakedBrace = (m, name) => {
    const v = getRowValue(row, name);
    return v === null || v === undefined ? m : String(v);
  };
  return str
    // URL-encoded first (before their raw forms are considered)
    .replace(/%24%7B\s*([A-Za-z0-9_]+)\s*%7D/gi, (_, n) => dollarBrace(n))
    .replace(/%7B%7B\s*([A-Za-z0-9_]+)\s*%7D%7D/gi, (_, n) => dollarBrace(n))
    .replace(/%7B([A-Z_][A-Z0-9_]*)%7D/gi, (m, n) => nakedBrace(m, n))
    // Raw forms
    .replace(/\$\{\s*([A-Za-z0-9_]+)\s*\}/g, (_, n) => dollarBrace(n))
    .replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, n) => dollarBrace(n))
    .replace(/\{([A-Z_][A-Z0-9_]*)\}/g, (m, n) => nakedBrace(m, n));
}

// Replace ${COL_NAME} placeholders. Numbers stay numbers when they replace
// a whole JSON string literal wrapped in the placeholder. For safety we
// walk the JSON tree after parsing so we don't break with special chars.
function substituteInJsonTree(node, row) {
  if (node == null) return node;
  if (Array.isArray(node)) return node.map((n) => substituteInJsonTree(n, row));
  if (typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = substituteInJsonTree(v, row);
    }
    return out;
  }
  if (typeof node === 'string') {
    // Exactly one placeholder that fills the whole string → substitute with
    // the raw typed value (number stays number, null stays null). Also
    // accept {{VAR}} and {VAR} (UPPER_SNAKE only) for convenience.
    const full =
      /^\$\{\s*([A-Za-z0-9_]+)\s*\}$/.exec(node) ||
      /^\{\{\s*([A-Za-z0-9_]+)\s*\}\}$/.exec(node) ||
      /^\{([A-Z_][A-Z0-9_]*)\}$/.exec(node);
    if (full) {
      const val = getRowValue(row, full[1]);
      return val === undefined ? null : val;
    }
    // Otherwise do string interpolation with all supported patterns.
    return substituteFlex(node, row);
  }
  return node;
}

function buildRequestBody(template, row) {
  if (!template || !template.trim()) return null;
  // Try JSON-aware substitution first.
  try {
    const parsed = JSON.parse(template);
    return substituteInJsonTree(parsed, row);
  } catch {
    // Fall back to plain string interpolation (all supported patterns).
    const substituted = substituteFlex(template, row);
    try {
      return JSON.parse(substituted);
    } catch {
      return substituted;
    }
  }
}

function buildBinds(step, row, sql, logLines) {
  const binds = step.binds;
  if (!binds) return {};
  if (Array.isArray(binds)) {
    // Positional: each entry is a column name whose row value is bound
    // to :1, :2, ... in that order.
    const out = {};
    binds.forEach((colName, idx) => {
      const key = String(idx + 1);
      out[key] = bindValue(sql, key, colName, row, logLines);
    });
    return out;
  }
  // Named: { bindName: 'ROW_COL_NAME' }.
  // If the column-name mapping is blank, fall back to using the bind
  // name itself as the column name (very common case where they match,
  // e.g. `:BILLABLE_ACCOUNT_ID` bound to the BILLABLE_ACCOUNT_ID column).
  const out = {};
  for (const [bindName, colName] of Object.entries(binds)) {
    const col =
      typeof colName === 'string' && colName.trim()
        ? colName.trim()
        : bindName;
    out[bindName] = bindValue(sql, bindName, col, row, logLines);
  }
  return out;
}

// `WHERE dunning_profile_id = :1` must use the profile id. A saved mapping
// of that placeholder to DUNNING_STATUS_ID updates no row, so the HTTP
// service answers "Customer Profile not found".
function bindValue(sql, bindName, colName, row, logLines) {
  let column = String(colName || '').trim();
  const predicate = new RegExp(`dunning_profile_id\\s*=\\s*:${bindName}\\b`, 'i');
  if (
    predicate.test(String(sql || '')) &&
    column.toUpperCase() === 'DUNNING_STATUS_ID' &&
    getRowValue(row, 'DUNNING_PROFILE_ID') !== undefined
  ) {
    if (logLines) {
      logLines.push(
        `    [SQL] :${bindName} compares dunning_profile_id, using DUNNING_PROFILE_ID`
      );
    }
    column = 'DUNNING_PROFILE_ID';
  }
  const value = getRowValue(row, column);
  return value === undefined ? null : value;
}

function databaseLinksIn(steps) {
  const names = [];
  const seen = new Set();
  const re = /@\s*([A-Za-z][A-Za-z0-9_$#]*)/g;
  for (const step of steps || []) {
    const sql = String((step && step.sql) || '');
    let match;
    while ((match = re.exec(sql))) {
      const name = match[1];
      const key = name.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(name);
    }
  }
  return names;
}

async function commitForHttp(oraConn, steps, logLines, label) {
  await oraConn.commit();
  const links = databaseLinksIn(steps);
  logLines.push(
    links.length
      ? `  [${label}] committed before the next step (${links.join(', ')})`
      : `  [${label}] committed before the next step`
  );
}

// Split a SQL string into multiple statements, respecting single-quoted
// string literals, dash-dash line comments, and slash-star block comments.
//
// Special case: if the SQL is a PL/SQL anonymous block (starts with BEGIN
// or DECLARE) we send it verbatim as one call — semicolons inside the
// block are part of the block, not statement separators.
function splitStatements(sql) {
  if (!sql || !sql.trim()) return [];
  const trimmedAll = sql.trim();
  if (/^(BEGIN|DECLARE)\b/i.test(trimmedAll)) {
    // Preserve PL/SQL block verbatim. Strip only a lone trailing "/" if any.
    return [trimmedAll.replace(/\s*\/\s*$/, '')];
  }
  const out = [];
  let cur = '';
  let inSingle = false;
  let inLineCmt = false;
  let inBlockCmt = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const n = sql[i + 1];
    if (inLineCmt) {
      cur += c;
      if (c === '\n') inLineCmt = false;
      continue;
    }
    if (inBlockCmt) {
      cur += c;
      if (c === '*' && n === '/') {
        cur += n;
        i++;
        inBlockCmt = false;
      }
      continue;
    }
    if (inSingle) {
      cur += c;
      if (c === "'") {
        if (n === "'") {
          cur += n;
          i++;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    // Not in quote/comment
    if (c === "'") {
      inSingle = true;
      cur += c;
      continue;
    }
    if (c === '-' && n === '-') {
      inLineCmt = true;
      cur += c;
      continue;
    }
    if (c === '/' && n === '*') {
      inBlockCmt = true;
      cur += c;
      continue;
    }
    if (c === ';') {
      const t = cur.trim();
      if (t) out.push(t);
      cur = '';
      continue;
    }
    cur += c;
  }
  const rest = cur.trim();
  if (rest) out.push(rest);
  // Oracle rejects a trailing ; on plain SQL, so strip any lingering one
  return out.map((s) => s.replace(/;\s*$/, '').trim()).filter(Boolean);
}

async function executeSteps(oraConn, steps, row, logLines) {
  const list = Array.isArray(steps) ? steps : [];
  for (const step of list) {
    if (!step || !step.sql || !step.sql.trim()) continue;
    const statements = splitStatements(step.sql);
    if (statements.length === 0) continue;
    if (statements.length > 1) {
      logLines.push(
        `    [SQL BLOCK] ${statements.length} statements share the same binds`
      );
    }
    for (let s = 0; s < statements.length; s++) {
      const sql = statements[s];
      const binds = buildBinds(step, row, sql, logLines);
      const prefix =
        statements.length > 1 ? `  [${s + 1}/${statements.length}]` : '';
      try {
        const res = await oraConn.execute(sql, binds, { autoCommit: false });
        logLines.push(
          `    [SQL]${prefix} rows=${res.rowsAffected ?? 0}  ${firstLine(sql)}`
        );
      } catch (e) {
        logLines.push(
          `    [SQL ERROR]${prefix} ${firstLine(sql)} :: ${e.message}`
        );
        throw e;
      }
    }
  }
}

function firstLine(s) {
  const t = String(s || '').trim().split('\n')[0];
  return t.length > 120 ? t.slice(0, 117) + '...' : t;
}

// ─── HTTP call (built-in fetch in Node 18+) ────────────────────────────────

/**
 * Substitute placeholders in every header value using the same rules as
 * substituteFlex above. Returns a new headers object.
 */
function substituteHeaders(rawHeaders, row) {
  const src =
    rawHeaders && typeof rawHeaders === 'object'
      ? rawHeaders
      : { 'Content-Type': 'application/json' };
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    out[k] = typeof v === 'string' ? substituteFlex(v, row) : v;
  }
  return out;
}

/**
 * Pick the effective endpoint URL for a row.
 *  - If job.route_column + job.endpoint_routes are set, look up the row's value
 *    in that column and match it against the routes table.
 *  - If a matching route is found, its `url` is used.
 *  - Otherwise the job's default `endpoint_url` is used as a fallback.
 * The returned URL is then passed through `substituteFlex` so ${VAR}/{{VAR}}/{VAR}
 * placeholders still resolve against the row.
 */
function pickEndpointUrl(job, row) {
  const routes = parseJsonSafe(job.endpoint_routes, []);
  const col = (job.route_column || '').trim();
  if (col && Array.isArray(routes) && routes.length) {
    // Case-insensitive column lookup
    const rowKey = Object.keys(row || {}).find(
      (k) => k && k.toLowerCase() === col.toLowerCase()
    );
    const rowVal = rowKey != null ? row[rowKey] : undefined;
    if (rowVal !== undefined && rowVal !== null) {
      const asStr = String(rowVal).trim();
      const hit = routes.find(
        (r) => r && r.url && String(r.value ?? '').trim() === asStr
      );
      if (hit) return { url: hit.url, matchedRoute: hit, rowVal: asStr };
    }
    return {
      url: job.endpoint_url,
      matchedRoute: null,
      rowVal: rowVal == null ? '' : String(rowVal),
      fallback: true,
    };
  }
  return { url: job.endpoint_url, matchedRoute: null };
}

async function httpCall(job, body, row) {
  const rawHeaders = parseJsonSafe(job.headers, {
    'Content-Type': 'application/json',
  });
  const headers = substituteHeaders(rawHeaders, row);
  const picked = pickEndpointUrl(job, row);
  const url = substituteFlex(picked.url, row);
  const method = (job.http_method || 'POST').toUpperCase();
  const opts = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') {
    opts.body =
      body === null || body === undefined
        ? undefined
        : typeof body === 'string'
        ? body
        : JSON.stringify(body);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  opts.signal = controller.signal;
  try {
    const resp = await fetch(url, opts);
    const text = await resp.text();
    return {
      status: resp.status,
      ok: resp.ok,
      text,
      sentUrl: url,
      routedBy: picked.matchedRoute
        ? `${job.route_column}=${picked.rowVal ?? ''}`
        : picked.fallback
        ? `no route matched for ${job.route_column}=${picked.rowVal ?? ''}, used default`
        : null,
    };
  } finally {
    clearTimeout(timeout);
  }
}

// ─── run persistence ───────────────────────────────────────────────────────

function createRun(jobId, triggeredBy) {
  const runId = uid();
  db.prepare(
    `INSERT INTO clearance_runs (id, job_id, status, triggered_by, log)
     VALUES (?,?,?,?,?)`
  ).run(runId, jobId, 'queued', triggeredBy, '');
  return runId;
}

const liveLogs = new Map();
let logTimer = null;
const pendingProgress = new Map();
const progressTimers = new Map();

function rememberLog(runId, text) {
  let next = text;
  if (next.length > MAX_LOG_CHARS) {
    next =
      '... [log truncated — showing tail only] ...\n' +
      next.slice(next.length - MAX_LOG_CHARS + 80);
  }
  liveLogs.set(runId, next);
  if (!logTimer) {
    logTimer = setTimeout(() => {
      logTimer = null;
      for (const [id, value] of liveLogs) {
        try {
          db.prepare('UPDATE clearance_runs SET log = ? WHERE id = ?').run(value, id);
        } catch (_) {}
      }
    }, 4000);
  }
}

function appendLog(runId, ...lines) {
  if (!liveLogs.has(runId)) {
    const row = db.prepare('SELECT log FROM clearance_runs WHERE id = ?').get(runId);
    liveLogs.set(runId, (row && row.log) || '');
  }
  rememberLog(runId, `${liveLogs.get(runId)}${lines.join('\n')}\n`);
}

function releaseLiveLog(runId) {
  const text = liveLogs.get(runId);
  if (text == null) return;
  liveLogs.delete(runId);
  db.prepare('UPDATE clearance_runs SET log = ? WHERE id = ?').run(text, runId);
}

function logText(runId, stored) {
  return liveLogs.has(runId) ? liveLogs.get(runId) : stored || '';
}

function writeProgress(runId, patch) {
  const fields = Object.keys(patch);
  if (!fields.length) return;
  const sets = fields.map((field) => `${field} = ?`).join(', ');
  const values = fields.map((field) => patch[field]);
  values.push(runId);
  db.prepare(`UPDATE clearance_runs SET ${sets} WHERE id = ?`).run(values);
}

function updateRunProgress(runId, patch) {
  const terminal = patch.status != null || patch.finished_at != null || patch.error != null;
  if (terminal) {
    const timer = progressTimers.get(runId);
    if (timer) clearTimeout(timer);
    progressTimers.delete(runId);
    const merged = { ...(pendingProgress.get(runId) || {}), ...patch };
    pendingProgress.delete(runId);
    writeProgress(runId, merged);
    return;
  }
  pendingProgress.set(runId, { ...(pendingProgress.get(runId) || {}), ...patch });
  if (progressTimers.has(runId)) return;
  progressTimers.set(
    runId,
    setTimeout(() => {
      progressTimers.delete(runId);
      const next = pendingProgress.get(runId);
      pendingProgress.delete(runId);
      if (next) writeProgress(runId, next);
    }, 2500)
  );
}

// ─── Heal SOP if / else ─────────────────────────────────────────────────────

const HEAL_HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

function assertConditionSelect(sql) {
  const text = String(sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--.*$/gm, ' ')
    .trim()
    .replace(/;+\s*$/, '');
  if (!text) {
    const error = new Error('Each validation query needs a SELECT');
    error.status = 400;
    throw error;
  }
  if (text.includes(';')) {
    const error = new Error('A validation query must be a single SELECT');
    error.status = 400;
    throw error;
  }
  if (!/^(select|with)\b/i.test(text)) {
    const error = new Error('A validation query must be a SELECT');
    error.status = 400;
    throw error;
  }
  if (/\b(insert|update|delete|merge|drop|alter|truncate|grant|revoke|create|begin|declare|call|execute)\b/i.test(text)) {
    const error = new Error('A validation query must be a SELECT. Put updates in the pre-flight or post-success steps.');
    error.status = 400;
    throw error;
  }
  return text;
}

function cleanHealStep(step) {
  if (!step || typeof step !== 'object') return null;
  const sql = String(step.sql || '').trim();
  if (!sql) return null;
  let binds = step.binds;
  if (Array.isArray(binds)) {
    binds = binds
      .map((item) => String(item || '').trim())
      .filter(Boolean)
      .slice(0, 40);
  } else if (binds && typeof binds === 'object') {
    const out = {};
    Object.entries(binds)
      .slice(0, 40)
      .forEach(([key, value]) => {
        const name = String(key || '').trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return;
        out[name] = value == null ? '' : String(value).trim().slice(0, 80);
      });
    binds = out;
  } else {
    binds = {};
  }
  return {
    sql: sql.slice(0, 20000),
    binds,
    description: String(step.description || '').trim().slice(0, 200),
  };
}

function cleanHealHeaders(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { 'Content-Type': 'application/json' };
  }
  const out = {};
  Object.entries(raw)
    .slice(0, 30)
    .forEach(([key, value]) => {
      const name = String(key || '').trim();
      if (!name) return;
      out[name] = value == null ? '' : String(value).slice(0, 2000);
    });
  return out;
}

function cleanHealRules(raw) {
  let value = raw;
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      const error = new Error('Heal validation rules are not valid');
      error.status = 400;
      throw error;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const incoming = Array.isArray(value.branches) ? value.branches : [];
  const branches = [];
  for (const item of incoming.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue;
    const conditions = (Array.isArray(item.conditions) ? item.conditions : [])
      .slice(0, 6)
      .map((step) => {
        const cleaned = cleanHealStep(step);
        if (!cleaned) return null;
        cleaned.sql = assertConditionSelect(cleaned.sql);
        return cleaned;
      })
      .filter(Boolean);
    if (!conditions.length) continue;
    const skipHttp = !!item.skip_http;
    const endpoint = String(item.endpoint_url || '').trim().slice(0, 2000);
    const label = String(item.label || '').trim().slice(0, 80);
    if (!skipHttp && !endpoint) {
      const error = new Error(
        `"${label || `If ${branches.length + 1}`}" needs an HTTPS address, or tick Skip this HTTP call`
      );
      error.status = 400;
      throw error;
    }
    const method = String(item.http_method || 'POST').trim().toUpperCase();
    const routes = (Array.isArray(item.endpoint_routes) ? item.endpoint_routes : [])
      .slice(0, 20)
      .map((route) => {
        if (!route || typeof route !== 'object') return null;
        const url = String(route.url || '').trim().slice(0, 2000);
        if (!url) return null;
        return {
          value: String(route.value ?? '').trim().slice(0, 80),
          url,
          label: String(route.label || '').trim().slice(0, 80),
        };
      })
      .filter(Boolean);
    branches.push({
      label,
      match: item.match === 'any' ? 'any' : 'all',
      conditions,
      pre_sql: (Array.isArray(item.pre_sql) ? item.pre_sql : [])
        .slice(0, 20)
        .map(cleanHealStep)
        .filter(Boolean),
      skip_http: skipHttp,
      http_method: HEAL_HTTP_METHODS.has(method) ? method : 'POST',
      endpoint_url: endpoint,
      headers: cleanHealHeaders(item.headers),
      request_body_template: String(item.request_body_template || '').slice(0, 100000),
      route_column: String(item.route_column || '').trim().slice(0, 80),
      endpoint_routes: routes,
      post_success_sql: (Array.isArray(item.post_success_sql) ? item.post_success_sql : [])
        .slice(0, 20)
        .map(cleanHealStep)
        .filter(Boolean),
    });
  }
  const serviceCheck = cleanServiceCheck(value.service_check);
  if (!branches.length && !serviceCheck) return null;
  return {
    branches,
    else_action: value.else_action === 'skip' ? 'skip' : 'default',
    service_check: serviceCheck,
  };
}

const SERVICE_ID_SQL =
  'select SERVICE_ID from UDP_USER.service_details where DUNNING_PROFILE_ID=:DPD';

function cleanServiceCheck(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.enabled) return null;
  const sqlText = String(raw.sql || '').trim();
  if (sqlText || raw.sql === undefined) {
    const step = cleanHealStep({
      sql: sqlText || SERVICE_ID_SQL,
      binds: raw.binds && (Array.isArray(raw.binds) || Object.keys(raw.binds).length)
        ? raw.binds
        : { DPD: 'DUNNING_PROFILE_ID' },
    });
    if (!step) {
      const error = new Error('Service validation needs a SELECT that returns SERVICE_ID');
      error.status = 400;
      throw error;
    }
    step.sql = assertConditionSelect(step.sql);
    return { enabled: true, sql: step.sql, binds: step.binds };
  }
  const column = String(raw.column || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_$#]{0,79}$/.test(column)) {
    const error = new Error('Service validation needs a SELECT that returns SERVICE_ID');
    error.status = 400;
    throw error;
  }
  return { enabled: true, column };
}

async function conditionMatches(oraConn, condition, row, logLines) {
  const sql = assertConditionSelect(condition.sql);
  const binds = buildBinds(condition, row, sql, logLines);
  const result = await oraConn.execute(sql, binds, {
    outFormat: oracledb.OUT_FORMAT_OBJECT,
    maxRows: 2,
  });
  const found = result.rows || [];
  if (!found.length) return false;
  if (/count\s*\(/i.test(sql) && found.length === 1) {
    const cols = Object.keys(found[0]);
    if (cols.length === 1) {
      const value = Number(found[0][cols[0]]);
      if (Number.isFinite(value)) return value > 0;
    }
  }
  return true;
}

async function branchMatches(oraConn, branch, row, logLines, push) {
  const conditions = (branch.conditions || []).filter((item) => item && String(item.sql || '').trim());
  const mode = branch.match === 'any' ? 'any' : 'all';
  let any = false;
  for (let i = 0; i < conditions.length; i++) {
    const yes = await conditionMatches(oraConn, conditions[i], row, logLines);
    push(
      `    [IF QUERY ${i + 1}/${conditions.length}] ${yes ? 'matched' : 'no row'}  ${firstLine(conditions[i].sql)}`
    );
    if (yes) any = true;
    if (yes && mode === 'any') return true;
    if (!yes && mode === 'all') return false;
  }
  return mode === 'any' ? any : conditions.length > 0;
}

const SERVICE_GAPS = [
  ['CHK_PROFILE', 'profile'],
  ['CHK_ACCOUNT', 'account'],
  ['CHK_CU', 'cu'],
  ['CHK_HOMES_TAG', 'homes tag'],
  ['CHK_BDP', 'profile create'],
  ['CHK_BDER', 'bder'],
  ['CHK_SIEBEL', 'siebel'],
  ['CHK_DUNNING_STATUS', 'dunning status'],
  ['CHK_EXCLUSION', 'exclusion'],
  ['CHK_OVERDUE', 'overdue'],
  ['CHK_WORKFLOW', 'workflow'],
  ['CHK_SERVICE_ON_PROFILE', 'service on profile'],
];

const SERVICE_RESULT_RANK = { FAIL: 4, GAP: 3, REVIEW: 2, OK: 1 };

async function serviceIdsForRow(oraConn, check, row, logLines, push) {
  if (!check.sql) {
    const column = check.column || 'SERVICE_ID';
    const raw = getRowValue(row, column);
    if (raw == null || String(raw).trim() === '') {
      push(`  [SERVICE] ${column} is empty — validation table was not loaded`);
      return [];
    }
    return [String(raw).trim().slice(0, 64)];
  }
  const sql = assertConditionSelect(check.sql);
  const binds = buildBinds({ binds: check.binds }, row, sql, logLines);
  const found = await oraConn.execute(sql, binds, {
    outFormat: oracledb.OUT_FORMAT_OBJECT,
    maxRows: 50,
  });
  const ids = [];
  const seen = new Set();
  for (const item of found.rows || []) {
    const value = getRowValue(item, 'SERVICE_ID');
    if (value == null || String(value).trim() === '') continue;
    const sid = String(value).trim().slice(0, 64);
    if (seen.has(sid)) continue;
    seen.add(sid);
    ids.push(sid);
  }
  if ((found.rows || []).length >= 50) {
    push('  [SERVICE] lookup returned 50 rows — only those service IDs were loaded');
  }
  if (!ids.length) {
    push('  [SERVICE] query returned no SERVICE_ID — validation table was not loaded');
  }
  return ids;
}

async function readServiceValidation(oraConn, sid) {
  try {
    await oraConn.execute('BEGIN RECO4_SVC_VALID_PROC(:sid); END;', { sid });
  } catch (err) {
    const missing = err && (err.errorNum === 6550 || /PLS-00201/i.test(err.message || ''));
    if (missing) {
      throw new Error('RECO4_SVC_VALID_PROC is not on this connection. Compile RECO4_SVC_VALID.sql first.');
    }
    throw err;
  }
  let loaded;
  try {
    loaded = await oraConn.execute(
      'SELECT * FROM RECO4_SVC_VALID WHERE service_id_in = :sid',
      { sid },
      { outFormat: oracledb.OUT_FORMAT_OBJECT, maxRows: 1 }
    );
  } catch (err) {
    if (err && err.errorNum === 942) {
      throw new Error('RECO4_SVC_VALID is not on this connection. Compile RECO4_SVC_VALID.sql first.');
    }
    throw err;
  }
  const fact = loaded.rows && loaded.rows[0];
  if (!fact) throw new Error(`RECO4_SVC_VALID has no row for ${sid}`);
  return fact;
}

function logServiceFact(sid, fact, push) {
  const result = getRowValue(fact, 'VALID_RESULT') || 'unknown';
  const remarks = getRowValue(fact, 'OPS_REMARKS');
  push(`  [SERVICE] ${sid} result=${result}${remarks ? ` — ${remarks}` : ''}`);
  const gaps = SERVICE_GAPS.filter(([key]) => {
    const flag = String(getRowValue(fact, key) ?? '').trim().toUpperCase();
    return flag === 'N' || flag === 'U';
  }).map(([, label]) => label);
  if (gaps.length) push(`  [SERVICE] ${sid} check not met: ${gaps.join(', ')}`);
  const stepError = getRowValue(fact, 'STEP_ERROR');
  if (stepError) push(`  [SERVICE] ${sid} lookup note: ${String(stepError).slice(0, 500)}`);
}

async function loadServiceValidation(oraConn, check, row, logLines, push) {
  const ids = await serviceIdsForRow(oraConn, check, row, logLines, push);
  let chosen = null;
  let chosenRank = -1;
  for (const sid of ids) {
    const fact = await readServiceValidation(oraConn, sid);
    logServiceFact(sid, fact, push);
    const rank = SERVICE_RESULT_RANK[String(getRowValue(fact, 'VALID_RESULT') || '').toUpperCase()] || 0;
    if (!chosen || rank > chosenRank) {
      chosen = fact;
      chosenRank = rank;
    }
  }
  if (!chosen) return;
  Object.entries(chosen).forEach(([key, value]) => {
    if (getRowValue(row, key) === undefined) row[key] = value;
  });
}

async function applyPath(oraConn, path, row, logLines, push) {
  const preSql = path.preSql || [];
  const postSql = path.postSql || [];
  const tag = path.tag ? ` ${path.tag}` : '';
  if (preSql.length) {
    push(`  [PRE-SQL]${tag} running ${preSql.length} step(s)`);
    await executeSteps(oraConn, preSql, row, logLines);
    await commitForHttp(oraConn, preSql, logLines, 'PRE-SQL');
  }
  let httpOk = true;
  if (path.skipHttp) {
    push(`  [HTTP]${tag} skipped`);
  } else {
    const body = buildRequestBody(path.httpSource.request_body_template, row);
    let resp;
    try {
      resp = await httpCall(path.httpSource, body, row);
    } catch (httpErr) {
      throw new Error(`HTTP call failed: ${httpErr.message}`);
    }
    push(
      `  [HTTP]${tag} ${path.httpSource.http_method || 'POST'} ${resp.sentUrl}` +
        (resp.routedBy ? `  (route: ${resp.routedBy})` : '')
    );
    const preview =
      typeof resp.text === 'string' && resp.text.length > 400
        ? resp.text.slice(0, 400) + '...'
        : resp.text;
    push(`  [HTTP]${tag} status=${resp.status} ${resp.ok ? 'OK' : 'FAIL'} :: ${preview}`);
    httpOk = !!resp.ok;
  }
  if (!httpOk) {
    push('  [FAIL] Non-2xx response — post-success SQL skipped');
    return false;
  }
  if (postSql.length) {
    push(`  [POST-SQL]${tag} running ${postSql.length} step(s)`);
    await executeSteps(oraConn, postSql, row, logLines);
    await commitForHttp(oraConn, postSql, logLines, 'POST-SQL');
  }
  return true;
}

// ─── main runner ────────────────────────────────────────────────────────────

async function runJob(jobId, triggeredBy = 'manual', options = {}) {
  const job = db
    .prepare('SELECT * FROM clearance_jobs WHERE id = ?')
    .get(jobId);
  if (!job) throw new Error('Job not found');

  if (inFlight.has(jobId)) {
    throw new Error('Job is already running');
  }

  const conn = db
    .prepare('SELECT * FROM db_connections WHERE id = ?')
    .get(job.connection_id);
  if (!conn) throw new Error('Referenced Oracle connection not found');

  const runId = createRun(jobId, triggeredBy);
  inFlight.set(jobId, runId);

  const logLines = [];
  const push = (line) => {
    logLines.push(line);
    if (logLines.length >= 20) {
      appendLog(runId, ...logLines.splice(0));
    }
  };
  const flushLog = () => {
    if (logLines.length) appendLog(runId, ...logLines.splice(0));
  };

  const startTs = Date.now();
  push(
    `[${new Date().toISOString()}] Starting job "${job.name}" (triggered=${triggeredBy})`
  );
  push(`Target system: ${job.target_system}`);
  const skipHttp = job.skip_http === 1 || job.skip_http === true || job.skip_http === '1';
  {
    const routes = parseJsonSafe(job.endpoint_routes, []);
    const routeCol = (job.route_column || '').trim();
    if (skipHttp) {
      push('Endpoint: skipped — pre-flight SQL then post-success SQL');
    } else if (routeCol && Array.isArray(routes) && routes.length) {
      push(
        `Endpoint: ${job.http_method || 'POST'} — routed by column "${routeCol}" (${routes.length} route(s), default = ${job.endpoint_url})`
      );
      routes.forEach((r, i) => {
        push(`  route[${i + 1}]  ${routeCol} = ${r.value}  →  ${r.url}`);
      });
    } else {
      push(`Endpoint: ${job.http_method || 'POST'} ${job.endpoint_url}`);
    }
  }

  let oraConn;
  let stopped = false;
  let slotHeld = false;
  let stats = { total: 0, processed: 0, success: 0, failed: 0, skipped: 0 };

  try {
    const waiting = jobsActive >= JOB_SLOTS;
    if (waiting) {
      push(`[QUEUE] Waiting for a free job slot. ${JOB_SLOTS} jobs run at a time.`);
      flushLog();
    }
    const granted = await takeJobSlot(jobId);
    if (!granted) {
      push('[STOP] Stopped while waiting in the job queue');
      flushLog();
      updateRunProgress(runId, {
        status: 'stopped',
        finished_at: new Date().toISOString(),
      });
      db.prepare(
        "UPDATE clearance_jobs SET last_run_at = CURRENT_TIMESTAMP, last_run_status = 'stopped' WHERE id = ?"
      ).run(jobId);
      return { runId, status: 'stopped', stats };
    }
    slotHeld = true;
    updateRunProgress(runId, { status: 'running' });
    oraConn = await oracledb.getConnection({
      user: conn.username,
      password: conn.password,
      connectString: `${conn.host}:${conn.port || 1521}/${conn.service_name}`,
    });
    oraConn.callTimeout = 0;
    push('[DB] Connected to Oracle');

    const preSql = parseJsonSafe(job.pre_sql, []) || [];
    const postSql = parseJsonSafe(job.post_success_sql, []) || [];
    let healRules = null;
    if (String(job.section || '') === 'heal' && job.heal_rules) {
      try {
        healRules = cleanHealRules(job.heal_rules);
        if (healRules) {
          if (healRules.service_check && healRules.service_check.enabled) {
            push(
              healRules.service_check.sql
                ? `[SERVICE] Each order loads SERVICE_ID with: ${firstLine(healRules.service_check.sql)}`
                : `[SERVICE] Each order loads RECO4_SVC_VALID from column ${healRules.service_check.column}`
            );
          }
          if (healRules.branches.length) {
            push(
              `[IF] ${healRules.branches.length} validation branch(es). When none match, ${
                healRules.else_action === 'skip' ? 'the order is skipped' : 'the default steps run'
              }.`
            );
          }
        }
      } catch (err) {
        push(`[IF] validation rules were ignored: ${err.message}`);
      }
    }

    // Fetch rows (limit to max_rows for safety). A pendency click can limit
    // this run to the clicked row when the select returns those columns.
    let selectSql = String(job.select_query || '').trim().replace(/;+\s*$/, '');
    const selectBinds = {};
    const match = options && options.match && typeof options.match === 'object' ? options.match : null;
    if (match) {
      const keys = Object.keys(match).filter((key) => /^[A-Za-z][A-Za-z0-9_$#]*$/.test(key));
      if (keys.length) {
        const clauses = keys.map(
          (key, i) => `(${key} = :p${i} OR (${key} IS NULL AND :p${i} IS NULL))`
        );
        keys.forEach((key, i) => {
          const value = match[key];
          selectBinds[`p${i}`] =
            value == null || value === '' ? { val: null, type: oracledb.DB_TYPE_VARCHAR } : value;
        });
        selectSql = `SELECT * FROM (${selectSql}) pendency_match WHERE ${clauses.join(' AND ')}`;
        push(
          `[SELECT] This run is limited to ${keys
            .map((key) => `${key}=${match[key] == null || match[key] === '' ? '(null)' : match[key]}`)
            .join(', ')}`
        );
      }
    }
    const storedInputs = runInputMap(job);
    const runInputs =
      options && options.inputs && typeof options.inputs === 'object'
        ? { ...storedInputs, ...options.inputs }
        : storedInputs;
    applyRunInputs(selectSql, runInputs, selectBinds, push, 'SELECT');
    push('[SELECT] Running the order query');
    flushLog();
    const selRes = await oraConn.execute(selectSql, selectBinds, {
      outFormat: oracledb.OUT_FORMAT_OBJECT,
      maxRows: Math.max(1, job.max_rows || 100),
    });
    const rows = selRes.rows || [];
    stats.total = rows.length;
    updateRunProgress(runId, { rows_total: rows.length });
    push(`[SELECT] Fetched ${rows.length} row(s)`);
    if (rows.length === 0) {
      push('[DONE] No rows to process');
    }

    for (let i = 0; i < rows.length; i++) {
      if (stopFlags.has(jobId)) {
        stopped = true;
        push('[STOP] Stop requested — remaining rows were not processed');
        break;
      }
      const row = rows[i];
      const rowStart = Date.now();
      // Try common id columns for log clarity
      const rowKey =
        getRowValue(row, 'DUNNING_PROFILE_ID') ??
        getRowValue(row, 'ID') ??
        `row-${i + 1}`;

      push(`--- [${i + 1}/${rows.length}] key=${rowKey} ---`);

      // Validation
      if (job.required_field) {
        const v = getRowValue(row, job.required_field);
        if (v === null || v === undefined || v === '') {
          push(
            `  [SKIP] ${job.required_field} is null — skipping this row`
          );
          stats.skipped += 1;
          stats.processed += 1;
          updateRunProgress(runId, {
            rows_processed: stats.processed,
            rows_skipped: stats.skipped,
          });
          continue;
        }
      }

      try {
        if (healRules && healRules.service_check && healRules.service_check.enabled) {
          await loadServiceValidation(oraConn, healRules.service_check, row, logLines, push);
        }
        let path = {
          preSql,
          postSql,
          skipHttp,
          httpSource: job,
          tag: '',
        };
        if (healRules && healRules.branches.length) {
          let matched = null;
          let matchedAt = -1;
          for (let b = 0; b < healRules.branches.length; b++) {
            const branch = healRules.branches[b];
            const name = branch.label || `If ${b + 1}`;
            const yes = await branchMatches(oraConn, branch, row, logLines, push);
            push(
              `  [IF] ${name}: ${yes ? 'matched' : 'not matched'} (${
                branch.match === 'any' ? 'any query' : 'all queries'
              })`
            );
            if (yes) {
              matched = branch;
              matchedAt = b;
              break;
            }
          }
          if (!matched && healRules.else_action === 'skip') {
            push('  [ELSE] no condition matched — skipping this order');
            stats.skipped += 1;
            continue;
          }
          if (matched) {
            const name = matched.label || `If ${matchedAt + 1}`;
            push(`  [THEN] ${name}: pre-flight SQL, HTTPS call, post-success SQL`);
            path = {
              preSql: matched.pre_sql || [],
              postSql: matched.post_success_sql || [],
              skipHttp: !!matched.skip_http,
              httpSource: {
                http_method: matched.http_method || 'POST',
                endpoint_url: matched.endpoint_url || '',
                headers: matched.headers,
                request_body_template: matched.request_body_template || '',
                route_column: matched.route_column || '',
                endpoint_routes: matched.endpoint_routes || [],
              },
              tag: `(${name})`,
            };
          } else {
            push('  [ELSE] no condition matched — running the default steps');
          }
        }

        const httpOk = await applyPath(oraConn, path, row, logLines, push);
        if (!httpOk) {
          stats.failed += 1;
        } else {
          stats.success += 1;
          push(`  [OK] Row cleared in ${((Date.now() - rowStart) / 1000).toFixed(2)}s`);
        }
      } catch (rowErr) {
        stats.failed += 1;
        push(`  [ROW ERROR] ${rowErr.message}`);
        try {
          await oraConn.rollback();
        } catch {}
      } finally {
        stats.processed += 1;
        updateRunProgress(runId, {
          rows_processed: stats.processed,
          rows_success: stats.success,
          rows_failed: stats.failed,
          rows_skipped: stats.skipped,
        });
      }
    }

    const finalStatus = stopped ? 'stopped' : stats.failed > 0 ? 'partial' : 'success';
    updateRunProgress(runId, {
      status: finalStatus,
      finished_at: new Date().toISOString(),
    });
    db.prepare(
      "UPDATE clearance_jobs SET last_run_at = CURRENT_TIMESTAMP, last_run_status = ? WHERE id = ?"
    ).run(finalStatus, jobId);

    const elapsed = ((Date.now() - startTs) / 1000).toFixed(2);
    push(
      `\n[SUMMARY] status=${finalStatus} total=${stats.total} success=${stats.success} failed=${stats.failed} skipped=${stats.skipped} elapsed=${elapsed}s`
    );
    flushLog();
    return { runId, status: finalStatus, stats };
  } catch (err) {
    push(`[FATAL] ${err.message}`);
    flushLog();
    updateRunProgress(runId, {
      status: 'failed',
      error: err.message,
      finished_at: new Date().toISOString(),
    });
    db.prepare(
      "UPDATE clearance_jobs SET last_run_at = CURRENT_TIMESTAMP, last_run_status = 'failed' WHERE id = ?"
    ).run(jobId);
    return { runId, status: 'failed', error: err.message, stats };
  } finally {
    if (slotHeld) {
      slotHeld = false;
      releaseJobSlot();
    }
    if (oraConn) {
      try {
        await oraConn.close();
      } catch {}
    }
    inFlight.delete(jobId);
    releaseLiveLog(runId);
    stopFlags.delete(jobId);
  }
}

function isRunning(jobId) {
  return inFlight.has(jobId);
}

function requestStop(jobId) {
  if (!inFlight.has(jobId)) return false;
  stopFlags.add(jobId);
  cancelQueuedJob(jobId);
  return true;
}

module.exports = {
  runJob,
  isRunning,
  requestStop,
  sqlBindNames,
  inputValue,
  runInputMap,
  applyRunInputs,
  cleanHealRules,
  logText,
};

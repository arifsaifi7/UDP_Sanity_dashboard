const { db, uid } = require('../db/store');

const SETTINGS_KEY = 'udp_pendency';

const DEFAULT_SQL = `SELECT REMARKS, OWNER, COUNT(*) AS CNT
FROM UDP_ORDER_WF_STUCK
GROUP BY REMARKS, OWNER
ORDER BY CNT DESC`;

function defaultReport() {
  return {
    id: 'wf-stuck',
    name: 'WF Stuck',
    sql: DEFAULT_SQL,
    buttonLabel: 'Heal',
    jobId: '',
    scopeToRow: true,
    rowActions: {},
    enabled: true,
    refreshSeconds: 0,
  };
}

function defaultDetail() {
  return {
    name: 'Order detail',
    sql: '',
    enabled: true,
    refreshSeconds: 0,
  };
}

function defaultPresets() {
  return [
    {
      id: 'SMART',
      label: 'SMART',
      columns: [
        'ACTION_NAME',
        'ORDER_NUMBER',
        'DUNNING_STATUS_ID_DPD',
        'DUNNING_PROFILE_ID',
        'REMARKS',
        'ERROR',
        'START_DATE',
      ],
    },
    {
      id: 'BDER',
      label: 'BDER',
      columns: [
        'ACTION_NAME',
        'ORDER_NUMBER',
        'LOB_NAME',
        'DUNNING_STATUS_ID',
        'DUNNING_STATUS_ID_DPD',
        'DUNNING_PROFILE_ID',
        'REMARKS',
        'ERROR',
        'START_DATE',
      ],
    },
    {
      id: 'SIEBEL',
      label: 'SIEBEL',
      columns: [
        'ACTION_NAME',
        'ORDER_NUMBER',
        'LOB_NAME',
        'STATUS',
        'DUNNING_PROFILE_ID',
        'REMARKS',
        'ERROR',
        'START_DATE',
        'TRIG_TYPE',
      ],
    },
    {
      id: 'FX',
      label: 'FX',
      columns: [
        'ACTION_NAME',
        'ORDER_NUMBER',
        'LOB_NAME',
        'POLICY_ID',
        'OVERDUE',
        'DUNNING_PROFILE_ID',
        'REMARKS',
        'ERROR',
        'START_DATE',
      ],
    },
    {
      id: 'ERROR',
      label: 'ERROR',
      columns: ['ORDER_NUMBER', 'DUNNING_PROFILE_ID', 'REMARKS', 'ERROR', 'START_DATE'],
    },
  ];
}

function cleanColumnName(name) {
  const text = String(name || '').trim().toUpperCase();
  return /^[A-Z][A-Z0-9_$#]{0,80}$/.test(text) ? text : '';
}

function cleanPresets(input) {
  if (!Array.isArray(input)) return defaultPresets();
  const seen = new Set();
  const cleaned = input
    .map((item) => {
      const source = item && typeof item === 'object' ? item : {};
      let id = String(source.id || source.label || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_]/g, '')
        .slice(0, 20);
      if (!id || id === 'ALL') return null;
      if (seen.has(id)) {
        let n = 2;
        while (seen.has(`${id.slice(0, 17)}${n}`)) n += 1;
        id = `${id.slice(0, 17)}${n}`;
      }
      seen.add(id);
      const rawColumns = Array.isArray(source.columns)
        ? source.columns
        : String(source.columns || '').split(/[\s,]+/);
      const columns = [];
      rawColumns.forEach((name) => {
        const column = cleanColumnName(name);
        if (column && !columns.includes(column)) columns.push(column);
      });
      if (!columns.length) return null;
      return {
        id,
        label: String(source.label || id).trim().slice(0, 40) || id,
        columns: columns.slice(0, 40),
      };
    })
    .filter(Boolean)
    .slice(0, 12);
  return cleaned;
}

function refreshSeconds(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.min(Math.round(seconds), 86400);
}

function isCountColumn(name) {
  const text = String(name || '').trim();
  return /^(cnt|count|count\(\*\))$/i.test(text) || /^count\s*\(/i.test(text);
}

function safeIdent(name) {
  return /^[A-Za-z][A-Za-z0-9_$#]*$/.test(String(name || ''));
}

function actionValues(row) {
  const out = {};
  Object.keys(row || {}).forEach((key) => {
    if (!safeIdent(key) || isCountColumn(key)) return;
    const value = row[key];
    out[key.toUpperCase()] = value == null || value === '' ? null : value;
  });
  return out;
}

function rowKey(values) {
  return Object.keys(values)
    .sort()
    .map((key) => `${key}=${values[key] == null ? '' : String(values[key])}`)
    .join('|');
}

function assertReadQuery(sql) {
  const text = String(sql || '').trim().replace(/;+\s*$/, '');
  if (!text) {
    const error = new Error('SQL is required');
    error.status = 400;
    throw error;
  }
  if (text.includes(';')) {
    const error = new Error('Use a single SELECT. Do not chain statements.');
    error.status = 400;
    throw error;
  }
  if (!/^(select|with)\b/i.test(text)) {
    const error = new Error('Only a SELECT query is allowed on UDP Pendency.');
    error.status = 400;
    throw error;
  }
  if (/\b(insert|update|delete|merge|drop|alter|truncate|grant|revoke|create|begin|declare|call|execute)\b/i.test(text)) {
    const error = new Error('Only a SELECT query is allowed on UDP Pendency.');
    error.status = 400;
    throw error;
  }
  return text;
}

function cleanReport(item, index) {
  const name = String((item && item.name) || '').trim().slice(0, 80);
  const sql = String((item && item.sql) || '').trim();
  if (!name || !sql) return null;
  const rowActions = {};
  const rawActions = item && item.rowActions && typeof item.rowActions === 'object' ? item.rowActions : {};
  Object.keys(rawActions).slice(0, 200).forEach((key) => {
    const jobId = String(rawActions[key] || '').trim();
    if (!key || key.length > 500 || !jobId) return;
    rowActions[key] = jobId.slice(0, 40);
  });
  return {
    id: String((item && item.id) || uid()).slice(0, 40),
    name,
    sql,
    buttonLabel: String((item && item.buttonLabel) || 'Heal').trim().slice(0, 40) || 'Heal',
    jobId: String((item && item.jobId) || '').trim().slice(0, 40),
    scopeToRow: item && item.scopeToRow === false ? false : true,
    rowActions,
    enabled: item && item.enabled === false ? false : true,
    refreshSeconds: refreshSeconds(item && item.refreshSeconds),
    position: index,
  };
}

function cleanDetail(input) {
  const item = input && typeof input === 'object' ? input : {};
  const sql = String(item.sql || '').trim();
  if (sql) assertReadQuery(sql);
  const name = String(item.name || 'Order detail').trim().slice(0, 80) || 'Order detail';
  return {
    name,
    sql,
    enabled: item.enabled === false ? false : true,
    refreshSeconds: refreshSeconds(item.refreshSeconds),
  };
}

function readConfig() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTINGS_KEY);
  if (!row || !row.value) return { reports: [defaultReport()], detail: defaultDetail(), presets: defaultPresets() };
  try {
    const parsed = JSON.parse(row.value);
    const raw = Array.isArray(parsed) ? parsed : parsed.reports;
    const reports = (Array.isArray(raw) ? raw : [])
      .map(cleanReport)
      .filter(Boolean)
      .slice(0, 20);
    return {
      reports: reports.length ? reports : [defaultReport()],
      detail: cleanDetail(parsed && parsed.detail),
      presets: cleanPresets(parsed && parsed.presets),
    };
  } catch (err) {
    return { reports: [defaultReport()], detail: defaultDetail(), presets: defaultPresets() };
  }
}

function saveConfig(input) {
  const raw = Array.isArray(input) ? input : input && input.reports;
  const reports = (Array.isArray(raw) ? raw : [])
    .map(cleanReport)
    .filter(Boolean)
    .slice(0, 20);
  const next = {
    reports: reports.length ? reports : [defaultReport()],
    detail: cleanDetail(input && input.detail),
    presets: cleanPresets(input && input.presets),
  };
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
    SETTINGS_KEY,
    JSON.stringify(next)
  );
  return next;
}

function reportById(id) {
  return readConfig().reports.find((item) => item.id === id) || null;
}

function setRowAction(reportId, values, jobId) {
  const config = readConfig();
  const report = config.reports.find((item) => item.id === reportId);
  if (!report) {
    const error = new Error('Pendency report not found');
    error.status = 404;
    throw error;
  }
  const key = rowKey(actionValues(values));
  if (!key) {
    const error = new Error('This row has no columns to attach an action to.');
    error.status = 400;
    throw error;
  }
  const nextJob = String(jobId || '').trim();
  if (!nextJob || nextJob === report.jobId) delete report.rowActions[key];
  else report.rowActions[key] = nextJob.slice(0, 40);
  return saveConfig(config);
}

function topLevelIndex(sql, keyword, startAt = 0) {
  const target = keyword.toUpperCase();
  let depth = 0;
  let inSingle = false;
  let inLine = false;
  let inBlock = false;
  for (let i = startAt; i < sql.length; i++) {
    const c = sql[i];
    const n = sql[i + 1];
    if (inLine) {
      if (c === '\n') inLine = false;
      continue;
    }
    if (inBlock) {
      if (c === '*' && n === '/') {
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (c === "'" && n === "'") {
        i += 1;
        continue;
      }
      if (c === "'") inSingle = false;
      continue;
    }
    if (c === '-' && n === '-') {
      inLine = true;
      i += 1;
      continue;
    }
    if (c === '/' && n === '*') {
      inBlock = true;
      i += 1;
      continue;
    }
    if (c === "'") {
      inSingle = true;
      continue;
    }
    if (c === '(') {
      depth += 1;
      continue;
    }
    if (c === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0) continue;
    if (sql.slice(i, i + target.length).toUpperCase() !== target) continue;
    const before = i === 0 ? ' ' : sql[i - 1];
    const after = sql[i + target.length] || ' ';
    if (/[A-Za-z0-9_$#]/.test(before) || /[A-Za-z0-9_$#]/.test(after)) continue;
    return i;
  }
  return -1;
}

function followedBy(sql, index, keyword, next) {
  const rest = sql.slice(index + keyword.length);
  return new RegExp(`^\\s+${next}\\b`, 'i').test(rest);
}

function sourceClause(sql, fromAt) {
  let end = sql.length;
  const markers = [
    ['GROUP', 'BY'],
    ['ORDER', 'BY'],
    ['HAVING', null],
    ['FETCH', null],
    ['OFFSET', null],
  ];
  markers.forEach(([keyword, next]) => {
    let search = fromAt;
    while (search < end) {
      const at = topLevelIndex(sql, keyword, search);
      if (at < 0 || at >= end) return;
      if (next && !followedBy(sql, at, keyword, next)) {
        search = at + keyword.length;
        continue;
      }
      end = at;
      return;
    }
  });
  return sql.slice(fromAt, end).trim().replace(/;+\s*$/, '');
}

function objectLabel(source) {
  const named = source.match(
    /^from\s+((?:"[^"]+"|[A-Za-z][A-Za-z0-9_$#]*)(?:\.(?:"[^"]+"|[A-Za-z][A-Za-z0-9_$#]*)){0,2}(?:@[A-Za-z][A-Za-z0-9_$#.]+)?)/i
  );
  return named ? named[1] : 'orders';
}

function fromObject(source) {
  const named = source.match(
    /^from\s+([A-Za-z][A-Za-z0-9_$#]*)(?:\.([A-Za-z][A-Za-z0-9_$#]*))?(?:@([A-Za-z][A-Za-z0-9_$#.]+))?/i
  );
  if (!named) return null;
  if (named[2]) return { owner: named[1], name: named[2], dblink: named[3] || null };
  return { owner: null, name: named[1], dblink: named[3] || null };
}

function ownerFilter(owner) {
  if (owner == null || owner === '' || String(owner).toUpperCase() === 'ALL') return { clause: '', binds: {} };
  if (owner === '(null)') return { clause: 'OWNER IS NULL', binds: {} };
  return { clause: 'OWNER = :owner', binds: { owner: String(owner).slice(0, 400) } };
}

function withOwner(detail, owner) {
  const extra = ownerFilter(owner);
  if (!extra.clause) return detail;
  return {
    ...detail,
    sql: `SELECT * FROM (${detail.sql}) pendency_owner WHERE ${extra.clause}`,
    binds: { ...(detail.binds || {}), ...extra.binds },
  };
}

// Pages a detail SELECT. The summary GROUP BY is never wrapped: a row limit
// there would not make the aggregation faster and would drop counts.
function isLobType(type) {
  return /^(CLOB|NCLOB|BLOB|LONG|LONG RAW)$/i.test(String(type || ''));
}

function remoteProjection(columns) {
  return (Array.isArray(columns) ? columns : [])
    .map((column) => {
      const name = String((column && (column.name || column.COLUMN_NAME)) || '').trim();
      if (!/^[A-Za-z][A-Za-z0-9_$#]+$/.test(name)) return '';
      const type = String((column && (column.type || column.DATA_TYPE)) || '').toUpperCase();
      if (type === 'CLOB' || type === 'NCLOB') return `DBMS_LOB.SUBSTR(${name}, 4000, 1) AS ${name}`;
      if (type === 'LONG') return `SUBSTR(${name}, 1, 4000) AS ${name}`;
      if (type === 'BLOB' || type === 'LONG RAW') return `RAWTOHEX(DBMS_LOB.SUBSTR(${name}, 2000, 1)) AS ${name}`;
      return name;
    })
    .filter(Boolean)
    .join(', ');
}

// A local wrapper around a remote LOB locator raises ORA-65505. Convert the
// LOB on the database link, in the same SELECT as the remote table, before paging.
function materializeRemoteLobs(sql, object, columns) {
  const text = String(sql || '');
  if (!object || !object.dblink || !object.name || !Array.isArray(columns) || !columns.length) return text;
  if (!columns.some((column) => isLobType(column && (column.type || column.DATA_TYPE)))) return text;
  const projection = remoteProjection(columns);
  if (!projection) return text;
  const escape = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const owner = object.owner ? `${escape(object.owner)}\\.` : '(?:[A-Za-z][A-Za-z0-9_$#]*\\.)?';
  const re = new RegExp(`SELECT\\s+\\*\\s+(FROM\\s+${owner}${escape(object.name)}\\s*@${escape(object.dblink)})`, 'i');
  if (!re.test(text)) return text;
  return text.replace(re, `SELECT ${projection} $1`);
}

function pageDetailSql(sql, offset, limit) {
  const text = String(sql || '').trim().replace(/;+\s*$/, '');
  const start = Math.max(0, Math.trunc(Number(offset) || 0));
  const size = Math.max(1, Math.trunc(Number(limit) || 1));
  if (/\bgroup\s+by\b/i.test(text)) return { sql: text, paged: false };
  const end = start + size;
  return {
    paged: true,
    sql: `SELECT /*+ FIRST_ROWS(${size}) */ * FROM (SELECT pendency_src.*, ROWNUM AS pendency_rn FROM (${text}) pendency_src WHERE ROWNUM <= ${end}) WHERE pendency_rn > ${start}`,
  };
}

function detailQuery(reportSql, column, value, configuredSql, owner) {
  const text = assertReadQuery(reportSql);
  const col = String(column || '').trim();
  if (!safeIdent(col) || col.toUpperCase() !== 'REMARKS') {
    const error = new Error('Click a remark to list the orders.');
    error.status = 400;
    throw error;
  }
  if (value != null && value !== '' && typeof value !== 'string' && typeof value !== 'number') {
    const error = new Error('Remark value must be text.');
    error.status = 400;
    throw error;
  }
  const predicate = value == null || value === '' ? 'REMARKS IS NULL' : 'REMARKS = :remark';
  const binds = predicate.includes(':remark') ? { remark: String(value).slice(0, 4000) } : {};
  const custom = String(configuredSql || '').trim();
  if (custom) {
    const saved = assertReadQuery(custom);
    if (/:remark\b/i.test(saved)) {
      const sql =
        binds.remark == null ? saved.replace(/remarks\s*=\s*:remark\b/i, 'REMARKS IS NULL') : saved;
      const fromAt = topLevelIndex(saved, 'FROM', 0);
      const source = fromAt < 0 ? '' : sourceClause(saved, fromAt);
      return withOwner(
        {
          sql,
          binds: binds.remark == null ? {} : binds,
          table: source ? objectLabel(source) : 'orders',
          object: source ? fromObject(source) : null,
          column: 'REMARKS',
        },
        owner
      );
    }
    return withOwner(
      {
        sql: `SELECT * FROM (${saved}) pendency_detail WHERE ${predicate}`,
        binds,
        table: 'orders',
        object: null,
        column: 'REMARKS',
      },
      owner
    );
  }
  if (!/\bremarks\b/i.test(text)) {
    const error = new Error('This pendency query has no REMARKS column.');
    error.status = 400;
    throw error;
  }
  const fromAt = topLevelIndex(text, 'FROM', 0);
  const source = fromAt < 0 ? '' : sourceClause(text, fromAt);
  if (!/^from\b/i.test(source)) {
    const error = new Error('The pendency query needs a FROM clause so a remark can be opened.');
    error.status = 400;
    throw error;
  }
  const hasWhere = topLevelIndex(source, 'WHERE', 0) >= 0;
  const sql = hasWhere
    ? `SELECT * ${source} AND (${predicate})`
    : `SELECT * ${source} WHERE ${predicate}`;
  return withOwner(
    {
      sql,
      binds: predicate.includes(':remark') ? { remark: String(value).slice(0, 4000) } : {},
      table: objectLabel(source),
      object: fromObject(source),
      column: 'REMARKS',
    },
    owner
  );
}

function jobChoices() {
  return db
    .prepare(
      `SELECT id, name, section, max_rows, enabled
       FROM clearance_jobs
       WHERE section = 'heal' AND enabled = 1
       ORDER BY name`
    )
    .all()
    .map((job) => ({
      id: job.id,
      name: job.name,
      section: 'heal',
      maxRows: Number(job.max_rows) || 100,
      enabled: true,
    }));
}

module.exports = {
  readConfig,
  saveConfig,
  reportById,
  setRowAction,
  jobChoices,
  assertReadQuery,
  detailQuery,
  pageDetailSql,
  materializeRemoteLobs,
  remoteProjection,
  actionValues,
  rowKey,
  isCountColumn,
};

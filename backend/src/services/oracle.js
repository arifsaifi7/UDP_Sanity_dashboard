const oracledb = require('oracledb');

let clientInitialized = false;
function tryInitClient() {
  if (clientInitialized) return;
  if (process.env.ORACLE_CLIENT_DIR) {
    try {
      oracledb.initOracleClient({ libDir: process.env.ORACLE_CLIENT_DIR });
      clientInitialized = true;
      console.log('[oracle] Thick client initialized from', process.env.ORACLE_CLIENT_DIR);
    } catch (e) {
      console.warn('[oracle] Could not initialize thick client, falling back to thin:', e.message);
    }
  }
}
tryInitClient();

oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
oracledb.fetchAsString = [oracledb.CLOB];
oracledb.fetchArraySize = 500;

const IST = 'Asia/Kolkata';

function formatIst(value) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return value;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: IST,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).formatToParts(value);
  const pick = (type) => {
    const found = parts.find((part) => part.type === type);
    return found ? found.value : '';
  };
  const ms = String(value.getUTCMilliseconds()).padStart(3, '0');
  const hour = pick('hour').padStart(2, '0');
  return `${pick('day')}-${pick('month').toUpperCase()}-${pick('year').slice(-2)} ${hour}.${pick('minute')}.${pick('second')}.${ms} ${pick('dayPeriod').toUpperCase()}`;
}

function stampValue(value) {
  return value instanceof Date ? formatIst(value) : value;
}

function stampRows(rows) {
  if (!Array.isArray(rows)) return rows;
  return rows.map((row) => {
    if (row instanceof Date) return formatIst(row);
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
    const out = {};
    for (const key of Object.keys(row)) out[key] = stampValue(row[key]);
    return out;
  });
}

function buildConnectString(conn) {
  return `${conn.host}:${conn.port || 1521}/${conn.service_name}`;
}

const pools = new Map();
const poolKeyById = new Map();
let oracleActive = 0;
const oracleWaiters = [];
const ORACLE_SLOTS = 16;
const BACKGROUND_SLOTS = 6;

function takeOracleSlot(interactive) {
  const limit = interactive ? ORACLE_SLOTS : BACKGROUND_SLOTS;
  if (oracleActive < limit) {
    oracleActive += 1;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const waiter = {
      interactive: !!interactive,
      resolve: () => {
        clearTimeout(waiter.timer);
        resolve();
      },
      timer: null,
    };
    waiter.timer = setTimeout(() => {
      const index = oracleWaiters.indexOf(waiter);
      if (index >= 0) oracleWaiters.splice(index, 1);
      reject(new Error('Oracle is busy. The chart will retry.'));
    }, interactive ? 20000 : 25000);
    if (interactive) oracleWaiters.unshift(waiter);
    else oracleWaiters.push(waiter);
  });
}

function releaseOracleSlot() {
  const index = oracleWaiters.findIndex((waiter) => waiter.interactive);
  const next = index >= 0 ? oracleWaiters.splice(index, 1)[0] : oracleWaiters.shift();
  if (next) next.resolve();
  else oracleActive = Math.max(0, oracleActive - 1);
}

function cappedSelect(sql, limit) {
  const text = String(sql || '').trim().replace(/;+\s*$/, '');
  const rows = Math.trunc(Number(limit));
  if (!Number.isInteger(rows) || rows < 1) return text;
  if (!/^select\b/i.test(text)) return text;
  if (/\bgroup\s+by\b/i.test(text)) return text;
  if (/\brownum\b/i.test(text) || /\bfetch\s+first\b/i.test(text)) return text;
  return `SELECT * FROM (\n${text}\n) WHERE ROWNUM <= ${rows}`;
}

function brokenConnection(err) {
  const message = String(err && err.message ? err.message : err);
  return /ORA-02396|ORA-02068|ORA-03113|ORA-03114|ORA-03135|NJS-500|NJS-003|DPI-1010/.test(message);
}

function poolKey(conn) {
  return `${conn.username}\n${conn.password}\n${buildConnectString(conn)}`;
}

function getPool(conn) {
  const key = poolKey(conn);
  if (conn.id) {
    const previous = poolKeyById.get(conn.id);
    if (previous && previous !== key) {
      const stale = pools.get(previous);
      pools.delete(previous);
      if (stale) stale.then((pool) => pool.close(0)).catch(() => {});
    }
    poolKeyById.set(conn.id, key);
  }
  if (!pools.has(key)) {
    const created = oracledb
      .createPool({
        user: conn.username,
        password: conn.password,
        connectString: buildConnectString(conn),
        poolMin: 2,
        poolMax: 20,
        poolIncrement: 4,
        poolTimeout: 60,
        queueTimeout: 30000,
        connectTimeout: 12,
      })
      .catch((err) => {
        pools.delete(key);
        throw err;
      });
    pools.set(key, created);
  }
  return pools.get(key);
}

async function withConnection(conn, fn, options = {}) {
  const callTimeout = options.callTimeout == null ? 20000 : Number(options.callTimeout);
  await takeOracleSlot(!!options.interactive);
  let connection;
  let timer;
  let broken = false;
  try {
    try {
      const pool = await getPool(conn);
      connection = await pool.getConnection();
      if (callTimeout > 0) connection.callTimeout = callTimeout;
    } catch (poolErr) {
      console.warn('[oracle] pool connect failed, opening a direct session:', poolErr.message || poolErr);
      connection = await oracledb.getConnection({
        user: conn.username,
        password: conn.password,
        connectString: buildConnectString(conn),
      });
      if (callTimeout > 0) connection.callTimeout = callTimeout;
    }
    const run = async () => {
      try {
        return await fn(connection);
      } catch (err) {
        broken = brokenConnection(err);
        throw err;
      }
    };
    if (!(callTimeout > 0)) return await run();
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        broken = true;
        if (connection && typeof connection.break === 'function') connection.break().catch(() => {});
        reject(new Error('Oracle query timed out'));
      }, callTimeout + 5000);
      run().then(resolve, reject);
    });
  } catch (err) {
    broken = broken || brokenConnection(err);
    throw err;
  } finally {
    clearTimeout(timer);
    if (connection) {
      try {
        await connection.close(broken ? { drop: true } : undefined);
      } catch (_) {}
    }
    releaseOracleSlot();
  }
}

async function testConnection(conn) {
  const start = Date.now();
  try {
    const result = await withConnection(conn, async (c) => {
      return await c.execute(
        "SELECT 'OK' AS STATUS, SYS_CONTEXT('USERENV','DB_NAME') AS DB_NAME, USER AS USR FROM DUAL"
      );
    });
    return {
      ok: true,
      elapsedMs: Date.now() - start,
      info: result.rows && result.rows[0] ? result.rows[0] : null,
    };
  } catch (err) {
    return {
      ok: false,
      elapsedMs: Date.now() - start,
      error: err.message || String(err),
    };
  }
}

async function runQuery(conn, sql, binds = {}, options = {}) {
  const maxRows = Number(options.maxRows) > 0 ? Number(options.maxRows) : 500;
  const text = options.fastRows ? cappedSelect(sql, maxRows) : sql;
  return withConnection(
    conn,
    async (c) => {
      const result = await c.execute(text, binds, { maxRows, fetchArraySize: Math.min(Math.max(maxRows, 1), 500) });
      return stampRows(result.rows || []);
    },
    options
  );
}

async function runQueryCapped(conn, sql, binds = {}, maxRows = 20000, options = {}) {
  const limit = Math.min(Math.max(Number(maxRows) || 20000, 1), 20000);
  return withConnection(conn, async (c) => {
    const result = await c.execute(sql, binds || {}, { resultSet: true });
    const rs = result.resultSet;
    const rows = [];
    let truncated = false;
    try {
      while (rows.length < limit) {
        const batch = await rs.getRows(Math.min(500, limit - rows.length));
        if (!batch || batch.length === 0) break;
        rows.push(...batch);
      }
      if (rows.length >= limit) {
        const extra = await rs.getRow();
        truncated = extra != null;
      }
    } finally {
      if (rs) await rs.close();
    }
    return { rows: stampRows(rows), truncated };
  }, options);
}

async function runStatement(conn, sql, binds = {}, options = {}) {
  return withConnection(
    conn,
    async (c) => {
      await c.execute(sql, binds || {}, { autoCommit: true });
    },
    options
  );
}

async function runSession(conn, fn, options = {}) {
  return withConnection(conn, fn, options);
}

async function withDedicatedConnection(conn, fn) {
  tryInitClient();
  const connection = await oracledb.getConnection({
    user: conn.username,
    password: conn.password,
    connectString: buildConnectString(conn),
  });
  try {
    return await fn(connection);
  } finally {
    try {
      await connection.close();
    } catch (_) {}
  }
}

async function queryOn(connection, sql, binds = {}, options = {}) {
  const maxRows = Number(options.maxRows) > 0 ? Number(options.maxRows) : 5000;
  const result = await connection.execute(sql, binds || {}, { maxRows });
  return stampRows(result.rows || []);
}

module.exports = {
  testConnection,
  runQuery,
  runQueryCapped,
  runStatement,
  runSession,
  withDedicatedConnection,
  queryOn,
  formatIst,
};

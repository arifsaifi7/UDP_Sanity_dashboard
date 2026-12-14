const express = require('express');
const { db } = require('../db/store');
const { authRequired, requireArea } = require('../middleware/auth');
const { runQuery, runQueryCapped } = require('../services/oracle');
const clearance = require('../services/clearance');
const pendency = require('../services/pendency');

const router = express.Router();
router.use(authRequired);

const summaryCache = new Map();
const summaryFlight = new Map();
const detailCache = new Map();
const detailFlight = new Map();
const remoteColumnCache = new Map();
const SUMMARY_TTL_MS = 30000;
const REMOTE_COLUMN_TTL_MS = 300000;
const DETAIL_PAGE_SIZE = 100;

function pageDetailSql(sql, offset, limit) {
  if (typeof pendency.pageDetailSql === 'function') return pendency.pageDetailSql(sql, offset, limit);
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

function safeLink(link) {
  return /^[A-Za-z][A-Za-z0-9_$#.]+$/.test(String(link || '')) ? String(link) : '';
}

function columnPair(row) {
  return {
    name: row.COLUMN_NAME || row.column_name || '',
    type: row.DATA_TYPE || row.data_type || '',
  };
}

async function remoteColumns(conn, object, depth = 0) {
  const link = safeLink(object && object.dblink);
  const name = String((object && object.name) || '').toUpperCase();
  if (!link || !name || depth > 2) return [];
  const owner = object.owner ? String(object.owner).toUpperCase() : '';
  const key = `${owner}.${name}@${link.toUpperCase()}`;
  const hit = remoteColumnCache.get(key);
  if (hit && Date.now() - hit.at < REMOTE_COLUMN_TTL_MS) return hit.columns;
  let columns = [];
  try {
    const rows = owner
      ? await runQuery(
          conn,
          `SELECT column_name, data_type FROM all_tab_columns@${link} WHERE table_name = :table_name AND owner = :owner ORDER BY column_id`,
          { table_name: name, owner },
          { maxRows: 300, interactive: true, callTimeout: 8000 }
        )
      : await runQuery(
          conn,
          `SELECT column_name, data_type FROM all_tab_columns@${link} WHERE table_name = :table_name AND owner = USER ORDER BY column_id`,
          { table_name: name },
          { maxRows: 300, interactive: true, callTimeout: 8000 }
        );
    columns = rows.map(columnPair).filter((column) => column.name);
    if (!columns.length && !owner) {
      const synonyms = await runQuery(
        conn,
        `SELECT table_owner, table_name, db_link FROM all_synonyms@${link} WHERE synonym_name = :synonym_name AND owner IN (USER, 'PUBLIC')`,
        { synonym_name: name },
        { maxRows: 5, interactive: true, callTimeout: 8000 }
      );
      const synonym = synonyms[0];
      if (synonym) {
        columns = await remoteColumns(
          conn,
          {
            owner: synonym.TABLE_OWNER || synonym.table_owner,
            name: synonym.TABLE_NAME || synonym.table_name,
            dblink: synonym.DB_LINK || synonym.db_link || link,
          },
          depth + 1
        );
      }
    }
  } catch (err) {
    console.error('[pendency] remote column lookup failed:', err.message);
    columns = [];
  }
  remoteColumnCache.set(key, { at: Date.now(), columns });
  return columns;
}

function logTiming(kind, started, fields) {
  const extra = Object.keys(fields)
    .map((key) => `${key}=${fields[key]}`)
    .join(' ');
  console.log(`[pendency] ${kind} ${extra} ms=${Date.now() - started}`);
}

function freshCache(store, key) {
  const hit = store.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at >= SUMMARY_TTL_MS) {
    store.delete(key);
    return null;
  }
  return hit;
}

function remember(store, key, payload) {
  if (store.size > 40) {
    const oldest = store.keys().next().value;
    if (oldest != null) store.delete(oldest);
  }
  store.set(key, { at: Date.now(), payload });
}

function stripPageColumn(rows) {
  return rows.map((row) => {
    const out = {};
    Object.keys(row || {}).forEach((key) => {
      if (String(key).toLowerCase() !== 'pendency_rn') out[key] = row[key];
    });
    return out;
  });
}

function summaryKey(conn, reportId, sql) {
  return `${conn.id || conn.name}\n${reportId}\n${sql}`;
}

function activeConnection() {
  return db.prepare('SELECT * FROM db_connections WHERE is_active = 1 LIMIT 1').get();
}

function sendError(res, err) {
  const message = err.message || 'Pendency request failed';
  const timedOut = /timed out|timeout/i.test(message);
  const status = timedOut ? 504 : err.status || 500;
  res.status(status).json({ error: timedOut ? 'The pendency query timed out. Retry.' : message });
}

router.get('/', (req, res) => {
  res.json({ ...pendency.readConfig(), jobs: pendency.jobChoices() });
});

router.put('/', requireArea('pendency'), (req, res) => {
  try {
    const saved = pendency.saveConfig(req.body || {});
    res.json({ ...saved, jobs: pendency.jobChoices() });
  } catch (err) {
    sendError(res, err);
  }
});

router.put('/action', requireArea('pendency'), (req, res) => {
  try {
    const body = req.body || {};
    const saved = pendency.setRowAction(body.reportId, body.values || {}, body.jobId);
    res.json({ ...saved, jobs: pendency.jobChoices() });
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/query', async (req, res) => {
  const started = Date.now();
  try {
    const body = req.body || {};
    const report = pendency.reportById(String(body.reportId || ''));
    if (!report) return res.status(404).json({ error: 'Pendency report not found' });
    if (report.enabled === false) return res.status(400).json({ error: 'This pendency query is turned off' });
    const sql = pendency.assertReadQuery(report.sql);
    const conn = activeConnection();
    if (!conn) return res.status(400).json({ error: 'Select a database first' });
    const key = summaryKey(conn, report.id, sql);
    const refresh = body.refresh === true;
    if (!refresh) {
      const hit = freshCache(summaryCache, key);
      if (hit) {
        logTiming('summary', started, { report: report.id, rows: hit.payload.rows.length, cached: true });
        return res.json({ ...hit.payload, cached: true });
      }
    }
    let job = summaryFlight.get(key);
    if (!job) {
      job = runQuery(conn, sql, {}, { maxRows: 500, callTimeout: 35000, interactive: true })
        .then((rows) => {
          const columns = rows[0] ? Object.keys(rows[0]) : [];
          const payload = {
            reportId: report.id,
            columns,
            rows,
            fetchedAt: new Date().toISOString(),
            connectionName: conn.name,
          };
          remember(summaryCache, key, payload);
          logTiming('summary', started, { report: report.id, rows: rows.length, cached: false });
          return payload;
        })
        .finally(() => {
          summaryFlight.delete(key);
        });
      summaryFlight.set(key, job);
    }
    res.json(await job);
  } catch (err) {
    logTiming('summary', started, { error: String(err.message || err).slice(0, 120) });
    sendError(res, err);
  }
});

router.post('/detail', async (req, res) => {
  const started = Date.now();
  try {
    const body = req.body || {};
    const report = pendency.reportById(String(body.reportId || ''));
    if (!report) return res.status(404).json({ error: 'Pendency report not found' });
    const stored = pendency.readConfig().detail || {};
    if (stored.enabled === false) {
      return res.status(400).json({ error: 'The order detail query is turned off in Settings' });
    }
    const owner = body.owner == null || body.owner === '' ? 'ALL' : String(body.owner).slice(0, 400);
    const built = pendency.detailQuery(report.sql, body.column, body.value, stored.sql, owner);
    const conn = activeConnection();
    if (!conn) return res.status(400).json({ error: 'Select a database first' });
    let detailSql = built.sql;
    if (built.object && built.object.dblink && typeof pendency.materializeRemoteLobs === 'function') {
      const columns = await remoteColumns(conn, built.object);
      detailSql = pendency.materializeRemoteLobs(detailSql, built.object, columns);
    }
    const all = body.all === true;
    const pageSize = all ? 20000 : DETAIL_PAGE_SIZE;
    const page = all ? 1 : Math.min(500, Math.max(1, Math.trunc(Number(body.page) || 1)));
    const offset = (page - 1) * DETAIL_PAGE_SIZE;
    const windowed = all ? { sql: detailSql, paged: false } : pageDetailSql(detailSql, offset, pageSize);
    const key = `${conn.id || conn.name}\n${report.id}\n${windowed.sql}\n${JSON.stringify(built.binds || {})}`;
    const refresh = body.refresh === true;
    if (!refresh) {
      const hit = freshCache(detailCache, key);
      if (hit) {
        logTiming('detail', started, { report: report.id, page, rows: hit.payload.rows.length, cached: true });
        return res.json({ ...hit.payload, cached: true });
      }
    }
    let job = detailFlight.get(key);
    if (!job) {
      job = (async () => {
        let rows = [];
        let truncated = false;
        try {
          if (windowed.paged) {
            rows = stripPageColumn(
              await runQuery(conn, windowed.sql, built.binds, {
                maxRows: pageSize,
                interactive: true,
                callTimeout: 20000,
              })
            );
          } else {
            const capped = await runQueryCapped(conn, windowed.sql, built.binds, pageSize, {
              interactive: true,
              callTimeout: 45000,
            });
            rows = capped.rows;
            truncated = capped.truncated;
          }
        } catch (err) {
          console.error('[pendency] detail query failed:', windowed.sql);
          if (err && /ORA-00942/.test(String(err.message || ''))) {
            err.message =
              'Oracle says this table or view does not exist (ORA-00942). The count still works because it only reads REMARKS and OWNER. This login cannot open the full row. Check the FROM name in Settings → UDP Pendency, including a schema or @database link.';
          }
          if (err && /ORA-65505|ORA-22992/.test(String(err.message || ''))) {
            err.message =
              'This remark list reads a remote LOB over a database link (ORA-65505). The text columns are converted on the remote database before they are returned. Retry the remark. If it still fails, the detail query in Settings must use DBMS_LOB.SUBSTR for each remote CLOB.';
          }
          throw err;
        }
        const columns = rows[0] ? Object.keys(rows[0]) : [];
        const payload = {
          reportId: report.id,
          table: built.table,
          column: built.column,
          value: body.value == null || body.value === '' ? null : String(body.value).slice(0, 4000),
          owner: owner === 'ALL' ? null : owner,
          columns,
          rows,
          truncated,
          limit: pageSize,
          page,
          pageSize: all ? rows.length : DETAIL_PAGE_SIZE,
          fetchedAt: new Date().toISOString(),
          connectionName: conn.name,
        };
        remember(detailCache, key, payload);
        logTiming('detail', started, { report: report.id, page, rows: rows.length, cached: false, all });
        return payload;
      })().finally(() => {
        detailFlight.delete(key);
      });
      detailFlight.set(key, job);
    }
    res.json(await job);
  } catch (err) {
    logTiming('detail', started, { error: String(err.message || err).slice(0, 120) });
    sendError(res, err);
  }
});

router.post('/act', requireArea('pendency'), async (req, res) => {
  try {
    const body = req.body || {};
    const report = pendency.reportById(String(body.reportId || ''));
    if (!report) return res.status(404).json({ error: 'Pendency report not found' });
    const values = pendency.actionValues(body.values || {});
    const key = pendency.rowKey(values);
    const jobId = (key && report.rowActions[key]) || report.jobId;
    if (!jobId) {
      return res.status(400).json({ error: 'Choose a healing job for this row first' });
    }
    const job = db.prepare('SELECT id, name, section, max_rows FROM clearance_jobs WHERE id = ?').get(jobId);
    if (!job) return res.status(404).json({ error: 'The linked healing job no longer exists' });
    if (job.section !== 'heal') {
      return res.status(400).json({ error: 'Choose a Heal SOP job for this row' });
    }
    if (clearance.isRunning(jobId)) {
      return res.status(409).json({ error: 'That healing job is already running' });
    }
    const match = report.scopeToRow === false ? null : values;
    if (report.scopeToRow !== false && !Object.keys(values).length) {
      return res.status(400).json({ error: 'This row has no columns to limit the healing to' });
    }
    const started = clearance.runJob(jobId, 'pendency', match ? { match } : {});
    started.catch((err) => console.error('[pendency] healing run failed:', err.message));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const latest = db
      .prepare('SELECT id, status FROM clearance_runs WHERE job_id = ? ORDER BY started_at DESC LIMIT 1')
      .get(jobId);
    res.json({
      ok: true,
      runId: latest ? latest.id : null,
      jobId,
      jobName: job.name,
      section: 'heal',
      maxRows: Number(job.max_rows) || 100,
      scoped: report.scopeToRow !== false,
    });
  } catch (err) {
    sendError(res, err);
  }
});

module.exports = router;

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
const SUMMARY_TTL_MS = 30000;

function summaryKey(conn, reportId, sql) {
  return `${conn.id || conn.name}\n${reportId}\n${sql}`;
}

function activeConnection() {
  return db.prepare('SELECT * FROM db_connections WHERE is_active = 1 LIMIT 1').get();
}

function sendError(res, err) {
  const status = err.status || 500;
  res.status(status).json({ error: err.message || 'Pendency request failed' });
}

function columnName(row) {
  if (!row) return '';
  return row.COLUMN_NAME || row.column_name || '';
}

function ownerName(row) {
  if (!row) return '';
  return row.OWNER || row.owner || '';
}

function dictName(view, dblink) {
  if (!dblink) return view;
  if (!/^[A-Za-z][A-Za-z0-9_$#.]+$/.test(dblink)) {
    const error = new Error('The database link in this pendency query is not a plain name.');
    error.status = 400;
    throw error;
  }
  return `${view}@${dblink}`;
}

async function columnsFor(conn, owner, name, dblink, depth = 0) {
  if (!name || depth > 2) return [];
  const tableName = String(name).toUpperCase();
  const dict = dictName('all_tab_columns', dblink);
  try {
    const owned = owner
      ? await runQuery(
          conn,
          `SELECT column_name FROM ${dict} WHERE table_name = :table_name AND owner = :owner ORDER BY column_id`,
          { table_name: tableName, owner: String(owner).toUpperCase() },
          { maxRows: 300, interactive: true, callTimeout: 12000 }
        )
      : await runQuery(
          conn,
          `SELECT column_name FROM ${dict} WHERE table_name = :table_name AND owner = USER ORDER BY column_id`,
          { table_name: tableName },
          { maxRows: 300, interactive: true, callTimeout: 12000 }
        );
    const direct = owned.map(columnName).filter((item) => /^[A-Za-z][A-Za-z0-9_$#]*$/.test(item));
    if (direct.length) return direct;

    if (!owner) {
      const synonyms = await runQuery(
        conn,
        `SELECT owner, table_owner, table_name, db_link
         FROM ${dictName('all_synonyms', dblink)}
         WHERE synonym_name = :synonym_name AND owner IN (USER, 'PUBLIC')`,
        { synonym_name: tableName },
        { maxRows: 10, interactive: true, callTimeout: 12000 }
      );
      const synonym = synonyms.sort((a, b) => {
        const rank = (row) => (String(ownerName(row)).toUpperCase() === 'PUBLIC' ? 1 : 0);
        return rank(a) - rank(b);
      })[0];
      if (synonym) {
        const nextLink = synonym.DB_LINK || synonym.db_link || null;
        const nextOwner = synonym.TABLE_OWNER || synonym.table_owner;
        const nextName = synonym.TABLE_NAME || synonym.table_name;
        return columnsFor(conn, nextOwner, nextName, nextLink || dblink, depth + 1);
      }
    }

    const anyOwner = await runQuery(
      conn,
      `SELECT owner, column_name FROM ${dict} WHERE table_name = :table_name ORDER BY owner, column_id`,
      { table_name: tableName },
      { maxRows: 300, interactive: true, callTimeout: 12000 }
    );
    const firstOwner = ownerName(anyOwner[0]);
    return anyOwner
      .filter((row) => ownerName(row) === firstOwner)
      .map(columnName)
      .filter((item) => /^[A-Za-z][A-Za-z0-9_$#]*$/.test(item));
  } catch (err) {
    console.error('[pendency] could not list columns:', err.message);
    return [];
  }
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
  try {
    const report = pendency.reportById(String((req.body || {}).reportId || ''));
    if (!report) return res.status(404).json({ error: 'Pendency report not found' });
    if (report.enabled === false) return res.status(400).json({ error: 'This pendency query is turned off' });
    const sql = pendency.assertReadQuery(report.sql);
    const conn = activeConnection();
    if (!conn) return res.status(400).json({ error: 'Select a database first' });
    const key = summaryKey(conn, report.id, sql);
    const hit = summaryCache.get(key);
    if (hit && Date.now() - hit.at < SUMMARY_TTL_MS) {
      return res.json({ ...hit.payload, cached: true });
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
          summaryCache.set(key, { at: Date.now(), payload });
          return payload;
        })
        .finally(() => {
          summaryFlight.delete(key);
        });
      summaryFlight.set(key, job);
    }
    res.json(await job);
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/detail', async (req, res) => {
  try {
    const body = req.body || {};
    const report = pendency.reportById(String(body.reportId || ''));
    if (!report) return res.status(404).json({ error: 'Pendency report not found' });
    const stored = pendency.readConfig().detail || {};
    if (stored.enabled === false) {
      return res.status(400).json({ error: 'The order detail query is turned off in Settings' });
    }
    const built = pendency.detailQuery(report.sql, body.column, body.value, stored.sql);
    const conn = activeConnection();
    if (!conn) return res.status(400).json({ error: 'Select a database first' });
    const limit = 20000;
    let sql = built.sql;
    if (built.object) {
      const columns = await columnsFor(conn, built.object.owner, built.object.name, built.object.dblink);
      if (columns.length) sql = sql.replace(/^SELECT \* /, `SELECT ${columns.join(', ')} `);
    }
    let rows;
    let truncated;
    try {
      ({ rows, truncated } = await runQueryCapped(conn, sql, built.binds, limit, {
        interactive: true,
        callTimeout: 45000,
      }));
    } catch (err) {
      console.error('[pendency] detail query failed:', sql);
      if (err && /ORA-00942/.test(String(err.message || ''))) {
        err.message =
          'Oracle says this table or view does not exist (ORA-00942). The count still works because it only reads REMARKS and OWNER. This login cannot open the full row. Check the FROM name in Settings → UDP Pendency, including a schema or @database link.';
      }
      throw err;
    }
    const columns = rows[0] ? Object.keys(rows[0]) : [];
    res.json({
      reportId: report.id,
      table: built.table,
      column: built.column,
      value: body.value == null || body.value === '' ? null : String(body.value).slice(0, 4000),
      columns,
      rows,
      truncated,
      limit,
      fetchedAt: new Date().toISOString(),
      connectionName: conn.name,
    });
  } catch (err) {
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

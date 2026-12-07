const express = require('express');
const { db } = require('../db/store');
const { authRequired, requireArea } = require('../middleware/auth');
const { runQueryCapped } = require('../services/oracle');
const lookup = require('../services/orderLookup');
const clearance = require('../services/clearance');
const fxStatus = require('../services/fxStatusLookup');

const router = express.Router();
router.use(authRequired);

function activeConnection() {
  return db.prepare('SELECT * FROM db_connections WHERE is_active = 1 LIMIT 1').get();
}

function sendError(res, err) {
  res.status(err.status || 500).json({ error: err.message || 'Order lookup failed' });
}

router.get('/', (req, res) => {
  try {
    const config = lookup.presentConfig(lookup.readConfig());
    res.json({
      ...config,
      sections: lookup.publicSections(),
      fields: Object.keys(lookup.SECTIONS.order.fields),
    });
  } catch (err) {
    sendError(res, err);
  }
});

router.put('/', requireArea('settings'), (req, res) => {
  try {
    const saved = lookup.saveConfig(req.body || {});
    res.json({ ...saved, sections: lookup.publicSections(), fields: Object.keys(lookup.SECTIONS.order.fields) });
  } catch (err) {
    sendError(res, err);
  }
});

function sopInputs(sql, field, value) {
  const inputs = {
    lookup_value: value,
    service_id: value,
    dpo: value,
    dpd: value,
    billable_id: value,
    dpid: value,
    dunning_profile_id: value,
  };
  if (field) inputs[field] = value;
  clearance.sqlBindNames(sql).forEach((name) => {
    inputs[name] = value;
  });
  return inputs;
}

router.post('/run', async (req, res) => {
  try {
    const body = req.body || {};
    const field = String(body.field || '').trim().toUpperCase();
    const rawValue = String(body.value || '').trim();
    const section = String(body.section || '').trim();
    if (!rawValue) return res.status(400).json({ error: 'Enter a value to look up.' });
    if (section === 'fx') {
      const spec = lookup.SECTIONS.fx.fields[field];
      if (!spec) return res.status(400).json({ error: 'Choose billable ID or Service ID.' });
      const connections = db.prepare('SELECT * FROM db_connections').all();
      const target = await fxStatus.resolveConnection(connections);
      const found = await fxStatus.lookupRows(target.conn, rawValue, {
        callTimeout: 110000,
        owner: target.owner,
        field,
      });
      return res.json({
        id: 'fx-action',
        name: 'Siebel / FX status',
        field,
        value: found.ids.join(', '),
        columns: found.columns,
        rows: found.rows,
        connectionName: target.conn.name || '',
      });
    }
    const value = rawValue.slice(0, 80);
    if (section === 'udp') {
      const udpField = field === 'DPO' ? 'DPD' : field;
      const spec = lookup.SECTIONS.udp.fields[udpField];
      if (!spec) return res.status(400).json({ error: 'Choose DPD, Billable ID, or Service ID.' });
      const config = lookup.readConfig();
      const jobId = config.udp.jobs[udpField] || '';
      const job = jobId
        ? db.prepare("SELECT * FROM clearance_jobs WHERE id = ? AND COALESCE(section, 'reco') = 'automation'").get(jobId)
        : null;
      if (!job) {
        return res.status(400).json({ error: `Assign an Automation SOP for ${spec.label} under Settings → Order Lookup.` });
      }
      const outcome = await clearance.runJob(job.id, req.user?.username || 'lookup', {
        inputs: sopInputs(job.select_query, udpField, value),
      });
      const stats = outcome.stats || {};
      const detail = outcome.error
        ? outcome.error
        : `SOP ${outcome.status || 'finished'}. ${stats.success || 0} succeeded, ${stats.failed || 0} failed, ${stats.skipped || 0} skipped.`;
      return res.json({
        id: 'udp-action',
        name: job.name,
        field: udpField,
        value,
        columns: ['SOP', 'Result'],
        rows: [{ SOP: job.name, Result: detail }],
      });
    }
    const query = lookup.queryById(String(body.id || ''));
    if (!query) return res.status(404).json({ error: 'Lookup query not found' });
    const requested = String(body.section || '').trim();
    const querySection = lookup.SECTIONS[requested] ? requested : query.section || 'order';
    if ((query.section || 'order') !== querySection) {
      return res.status(400).json({ error: 'That query belongs to a different lookup.' });
    }
    const conn = activeConnection();
    if (!conn) return res.status(400).json({ error: 'Select a database first' });
    const sql = lookup.applyLookup(query.sql, field, query.section || 'order');
    const result = await runQueryCapped(conn, sql, { lookup_value: value }, 1000);
    const rows = result.rows || [];
    const columns = rows.length ? Object.keys(rows[0]) : [];
    res.json({
      id: query.id,
      name: query.name,
      field,
      value,
      columns,
      rows,
      truncated: !!result.truncated,
      connectionName: conn.name || '',
    });
  } catch (err) {
    sendError(res, err);
  }
});

module.exports = router;

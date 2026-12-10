const http = require('http');
const https = require('https');
const express = require('express');
const { authRequired } = require('../middleware/auth');

const router = express.Router();
router.use(authRequired);

function monitorBase() {
  return String(process.env.ORACLE_DB_MONITOR_URL || 'http://127.0.0.1:4041').trim().replace(/\/+$/, '');
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { timeout: 12000, headers: { Accept: 'application/json' } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = JSON.parse(text); } catch (err) { body = null; }
        if (res.statusCode >= 400) {
          reject(Object.assign(new Error((body && (body.detail || body.error)) || `DB monitor returned ${res.statusCode}`), { status: res.statusCode }));
          return;
        }
        if (!body) {
          reject(new Error('DB monitor response was not JSON'));
          return;
        }
        resolve(body);
      });
    });
    req.on('error', (err) => {
      if (err && (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND')) {
        reject(new Error('The Oracle DB monitor is not running on this server at port 4041.'));
        return;
      }
      reject(err);
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('The Oracle DB monitor did not answer in time.'));
    });
  });
}

function cleanAlias(value) {
  const alias = String(value || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,40}$/.test(alias)) return '';
  return alias;
}

router.get('/', async (req, res) => {
  try {
    res.json(await getJson(`${monitorBase()}/api/fleet`));
  } catch (err) {
    res.status(502).json({ error: err.message || 'Could not read DB health', databases: [], counts: null });
  }
});

router.get('/:alias', async (req, res) => {
  const alias = cleanAlias(req.params.alias);
  if (!alias) return res.status(400).json({ error: 'Database alias is not valid' });
  try {
    res.json(await getJson(`${monitorBase()}/api/db/${encodeURIComponent(alias)}`));
  } catch (err) {
    const status = err && err.status === 404 ? 404 : 502;
    res.status(status).json({ error: err.message || 'Could not read this database' });
  }
});

module.exports = router;

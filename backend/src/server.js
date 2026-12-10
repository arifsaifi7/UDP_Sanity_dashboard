require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');

const { initStore, holdSave, releaseSave } = require('./db/store');

const PORT = process.env.PORT || 4000;
const staticDir = path.join(__dirname, '..', '..', 'frontend', 'dist');
const indexFile = path.join(staticDir, 'index.html');

const app = express();
const apiRouter = express.Router();
let ready = false;

app.use(cors());
app.use(express.json({ limit: '8mb' }));
app.use((req, res, next) => {
  holdSave();
  let released = false;
  const done = () => {
    if (released) return;
    released = true;
    releaseSave();
  };
  res.on('finish', done);
  res.on('close', done);
  next();
});

app.use('/api', apiRouter);
apiRouter.use((req, res, next) => {
  if (!ready && req.path !== '/health') {
    return res.status(503).json({ error: 'Server is starting. Retry in a few seconds.' });
  }
  next();
});
apiRouter.get('/health', (req, res) => {
  res.json({ ok: ready, service: 'udp-sanity-dashboard', ts: new Date().toISOString() });
});

app.use(express.static(staticDir, { index: false, maxAge: '1h' }));
app.use((req, res) => {
  if (req.path.startsWith('/assets') || req.path.startsWith('/api')) {
    return res.status(404).type('text').send('Not found');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(404).end();
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(indexFile, (err) => {
    if (err && !res.headersSent) res.status(404).type('text').send('Dashboard page is missing');
  });
});

app.use((err, req, res, next) => {
  console.error(err);
  if (!res.headersSent) res.status(500).json({ error: err.message || 'Internal server error' });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`[udp-sanity] listening on http://0.0.0.0:${PORT}`);
});
server.requestTimeout = 120000;
server.headersTimeout = 20000;
server.on('error', (err) => {
  console.error('[udp-sanity] cannot listen:', err.message);
  if (err.code === 'EADDRINUSE') {
    console.error(`[udp-sanity] port ${PORT} is already in use. Stop that process, then start again.`);
    console.error(`[udp-sanity] ss -lptn 'sport = :${PORT}'`);
  }
  process.exit(1);
});

initStore()
  .then(() => {
    apiRouter.use('/auth', require('./routes/auth'));
    apiRouter.use('/connections', require('./routes/connections'));
    apiRouter.use('/scenarios', require('./routes/scenarios'));
    apiRouter.use('/settings', require('./routes/settings'));
    apiRouter.use('/clearance-jobs', require('./routes/clearance'));
    apiRouter.use('/email', require('./routes/email'));
    apiRouter.use('/alerts', require('./routes/alerts'));
    apiRouter.use('/sanity', require('./routes/sanity'));
    apiRouter.use('/repush', require('./routes/repush'));
    apiRouter.use('/solace', require('./routes/solace'));
    apiRouter.use('/ocp', require('./routes/ocp'));
    apiRouter.use('/db-health', require('./routes/dbHealth'));
    apiRouter.use('/pendency', require('./routes/pendency'));
    apiRouter.use('/bill-feed', require('./routes/billFeed'));
    apiRouter.use('/order-lookup', require('./routes/orderLookup'));
    ready = true;
    console.log('[udp-sanity] api ready');
    const pumpTeams = () => {
      require('./services/teamsWebhook').pumpQueued().catch((err) => {
        console.error('[teams] pump', err && err.message ? err.message : err);
      });
    };
    pumpTeams();
    setInterval(pumpTeams, 5000);
    setTimeout(() => {
      require('./services/solace').queueDirectory().catch(() => {});
    }, 1500);
    // Let the first page load use Oracle before scheduled jobs start.
    setTimeout(() => {
      require('./services/scheduler').start();
    }, 120000);
  })
  .catch((err) => {
    console.error('[udp-sanity] fatal startup error:', err);
    process.exit(1);
  });

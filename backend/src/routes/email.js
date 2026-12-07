const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { authRequired, requireArea } = require('../middleware/auth');
const emailAlert = require('../services/emailAlert');
const teamsWebhook = require('../services/teamsWebhook');

const router = express.Router();

function relayKey() {
  const fromEnv = String(process.env.UDP_RELAY_KEY || '').trim();
  if (fromEnv) return fromEnv;
  try {
    return fs.readFileSync(path.join(__dirname, '..', '..', 'data', 'relay-key'), 'utf8').trim();
  } catch (_) {
    return '';
  }
}

function relayKeyOk(req) {
  const expected = relayKey();
  const given = String(req.get('x-relay-key') || '');
  if (!expected || !given || expected.length !== given.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

router.get('/webhook-relay/next', (req, res) => {
  if (!relayKeyOk(req)) return res.status(404).json({ error: 'Not found' });
  res.json(teamsWebhook.claimWebhookTest());
});

router.post('/webhook-relay/result', (req, res) => {
  if (!relayKeyOk(req)) return res.status(404).json({ error: 'Not found' });
  res.json(teamsWebhook.finishWebhookTest(req.body || {}));
});

router.use(authRequired);

router.get('/webhook-dispatch/next', (req, res) => {
  try {
    res.json(teamsWebhook.claimWebhookTest());
  } catch (err) {
    res.status(500).json({ error: err.message || 'Could not claim the alert' });
  }
});

router.post('/webhook-dispatch/result', (req, res) => {
  try {
    res.json(teamsWebhook.finishWebhookTest(req.body || {}));
  } catch (err) {
    res.status(500).json({ error: err.message || 'Could not record the alert result' });
  }
});

router.get('/status', (req, res) => {
  res.json(emailAlert.publicStatus());
});

router.put('/config', requireArea('settings'), (req, res) => {
  try {
    res.json(emailAlert.saveConfig(req.body || {}));
  } catch (e) {
    res.status(400).json({ error: e.message || 'Save failed' });
  }
});

router.post('/test', requireArea('settings'), async (req, res) => {
  try {
    res.json(await emailAlert.sendTest());
  } catch (e) {
    res.status(400).json({ error: e.message || 'Test failed' });
  }
});

router.post('/webhook-test', requireArea('settings'), async (req, res) => {
  try {
    res.json(await teamsWebhook.queueWebhookTest());
  } catch (e) {
    res.status(400).json({ error: e.message || 'Webhook test failed' });
  }
});

router.get('/webhook-test/status', requireArea('settings'), (req, res) => {
  res.json(teamsWebhook.publicJob(teamsWebhook.loadJob()));
});

module.exports = router;

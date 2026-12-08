const express = require('express');
const { authRequired } = require('../middleware/auth');
const { listAlerts, getAlert, recordAlert, acknowledgeAlert, resolveAlert } = require('../services/alertHistory');
const { publicStatus, sendStoredMail } = require('../services/emailAlert');
const { retryAlertDelivery } = require('../services/teamsWebhook');

const router = express.Router();
router.use(authRequired);

router.get('/', (req, res) => {
  res.json(listAlerts());
});

router.post('/:id/retry', (req, res) => {
  const row = getAlert(req.params.id);
  if (!row) return res.status(404).json({ error: 'That alert is not in the history' });
  try {
    res.json(retryAlertDelivery(row));
  } catch (e) {
    res.status(400).json({ error: e.message || 'Could not queue the alert' });
  }
});

function actorName(user) {
  return (user && (user.full_name || user.username)) || 'operator';
}

router.post('/:id/acknowledge', (req, res) => {
  const row = getAlert(req.params.id);
  if (!row) return res.status(404).json({ error: 'That alert is not in the history' });
  res.json(acknowledgeAlert(row.id, actorName(req.user)));
});

router.post('/:id/resolve', (req, res) => {
  const row = getAlert(req.params.id);
  if (!row) return res.status(404).json({ error: 'That alert is not in the history' });
  res.json(resolveAlert(row.id));
});

router.post('/:id/email', async (req, res) => {
  const row = getAlert(req.params.id);
  if (!row) return res.status(404).json({ error: 'That alert is not in the history' });
  let saved = null;
  try {
    saved = row.payload ? JSON.parse(row.payload) : null;
  } catch (_) {
    saved = null;
  }
  if (!saved || !saved.subject) {
    return res.status(400).json({ error: 'This alert has no message to send' });
  }
  try {
    const cfg = publicStatus();
    const result = await sendStoredMail(saved);
    recordAlert({
      scenarioId: row.scenario_id,
      scenarioName: row.scenario_name,
      category: row.category,
      level: row.level,
      channel: 'email',
      status: 'sent',
      subject: saved.subject,
      body: saved.body_template || row.body,
      recipients: cfg.mailTo,
      detail: 'Sent again from Alert History',
      value: row.value,
      payload: { ...saved, to: cfg.mailTo, cc: cfg.mailCc || '', bcc: cfg.mailBcc || '', from_addr: cfg.mailFrom },
    });
    res.json({ ok: true, sent: result.sent, detail: result.detail || '' });
  } catch (e) {
    res.status(400).json({ error: e.message || 'Could not send the email' });
  }
});

module.exports = router;

const { db } = require('../db/store');

function startOfTodayIst() {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return new Date(`${day}T00:00:00+05:30`).toISOString();
}

function pruneOldAlerts() {
  db.prepare('DELETE FROM alert_history WHERE created_at < ?').run(startOfTodayIst());
}

function recordAlert(entry) {
  pruneOldAlerts();
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const payload = entry.payload ? JSON.stringify(entry.payload) : '';
  db.prepare(
    `INSERT INTO alert_history (
      id, created_at, scenario_id, scenario_name, category, level, channel, status,
      subject, body, recipients, detail, value, payload
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    new Date().toISOString(),
    entry.scenarioId || '',
    entry.scenarioName || '',
    entry.category || '',
    entry.level || '',
    entry.channel || '',
    entry.status || '',
    String(entry.subject || '').slice(0, 180),
    String(entry.body || '').slice(0, 4000),
    String(entry.recipients || '').slice(0, 500),
    String(entry.detail || '').replace(/https:\/\/\S+/gi, 'the Teams address').slice(0, 500),
    String(entry.value || '').slice(0, 80),
    payload
  );
  return id;
}

function listAlerts(limit = 300) {
  pruneOldAlerts();
  const size = Math.min(500, Math.max(1, Number(limit) || 300));
  return db.prepare(
    `SELECT id, created_at, scenario_id, scenario_name, category, level, channel, status,
            subject, body, recipients, detail, value, acknowledged_by, acknowledged_at, resolved_at
     FROM alert_history
     WHERE created_at >= ?
     ORDER BY created_at DESC
     LIMIT ?`
  ).all(startOfTodayIst(), size);
}

function getAlert(id) {
  return db.prepare('SELECT * FROM alert_history WHERE id = ?').get(id);
}

function updateAlert(id, status, detail) {
  db.prepare('UPDATE alert_history SET status = ?, detail = ? WHERE id = ?').run(
    status,
    String(detail || '').replace(/https:\/\/\S+/gi, 'the Teams address').replace(/sig=[^&\s]+/gi, 'sig=[redacted]').slice(0, 500),
    id
  );
}

function acknowledgeAlert(id, actor) {
  const now = new Date().toISOString();
  const name = String(actor || 'operator').slice(0, 80);
  db.prepare('UPDATE alert_history SET acknowledged_by = ?, acknowledged_at = ? WHERE id = ?').run(name, now, id);
  return getAlert(id);
}

function resolveAlert(id) {
  const now = new Date().toISOString();
  db.prepare('UPDATE alert_history SET resolved_at = ? WHERE id = ?').run(now, id);
  return getAlert(id);
}

module.exports = { recordAlert, listAlerts, getAlert, updateAlert, acknowledgeAlert, resolveAlert };

const { db } = require('../db/store');

function recordAlert(entry) {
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
  const size = Math.min(500, Math.max(1, Number(limit) || 300));
  return db.prepare(
    `SELECT id, created_at, scenario_id, scenario_name, category, level, channel, status,
            subject, body, recipients, detail, value
     FROM alert_history
     ORDER BY created_at DESC
     LIMIT ?`
  ).all(size);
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

module.exports = { recordAlert, listAlerts, getAlert, updateAlert };

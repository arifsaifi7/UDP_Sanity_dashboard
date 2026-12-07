const express = require('express');
const { db, uid } = require('../db/store');
const { authRequired, requireArea } = require('../middleware/auth');
const { testConnection } = require('../services/oracle');

const router = express.Router();
router.use(authRequired);

function publicView(row) {
  if (!row) return null;
  const { password, ...rest } = row;
  return { ...rest, is_active: !!row.is_active };
}

router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM db_connections ORDER BY name').all();
  res.json(rows.map(publicView));
});

router.get('/active', (req, res) => {
  const row = db.prepare('SELECT * FROM db_connections WHERE is_active = 1 LIMIT 1').get();
  res.json(publicView(row));
});

router.post('/', requireArea('settings'), (req, res) => {
  const { name, host, port, service_name, username, password } = req.body || {};
  if (!name || !host || !service_name || !username || !password)
    return res.status(400).json({ error: 'Missing required fields' });
  const id = uid();
  try {
    db.prepare(
      `INSERT INTO db_connections (id, name, host, port, service_name, username, password)
       VALUES (?,?,?,?,?,?,?)`
    ).run(id, name, host, port || 1521, service_name, username, password);
    const activeCount = db.prepare('SELECT COUNT(*) as c FROM db_connections WHERE is_active=1').get().c;
    if (activeCount === 0) {
      db.prepare('UPDATE db_connections SET is_active = 1 WHERE id = ?').run(id);
    }
    res.json(publicView(db.prepare('SELECT * FROM db_connections WHERE id = ?').get(id)));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.put('/:id', requireArea('settings'), (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM db_connections WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const {
    name = existing.name,
    host = existing.host,
    port = existing.port,
    service_name = existing.service_name,
    username = existing.username,
    password = existing.password,
  } = req.body || {};
  db.prepare(
    `UPDATE db_connections SET name=?, host=?, port=?, service_name=?, username=?, password=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`
  ).run(name, host, port, service_name, username, password, id);
  res.json(publicView(db.prepare('SELECT * FROM db_connections WHERE id = ?').get(id)));
});

router.delete('/:id', requireArea('settings'), (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM db_connections WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  db.prepare('DELETE FROM db_connections WHERE id = ?').run(id);
  if (existing.is_active) {
    const other = db.prepare('SELECT id FROM db_connections LIMIT 1').get();
    if (other) db.prepare('UPDATE db_connections SET is_active = 1 WHERE id = ?').run(other.id);
  }
  res.json({ ok: true });
});

router.post('/:id/activate', requireArea('settings'), (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM db_connections WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  db.prepare('UPDATE db_connections SET is_active = 0').run();
  db.prepare('UPDATE db_connections SET is_active = 1 WHERE id = ?').run(id);
  res.json({ ok: true });
});

router.post('/test', requireArea('settings'), async (req, res) => {
  const cfg = req.body || {};
  if (!cfg.host || !cfg.service_name || !cfg.username || !cfg.password)
    return res.status(400).json({ ok: false, error: 'Missing required fields' });
  const result = await testConnection(cfg);
  res.json(result);
});

router.post('/:id/test', requireArea('settings'), async (req, res) => {
  const { id } = req.params;
  const conn = db.prepare('SELECT * FROM db_connections WHERE id = ?').get(id);
  if (!conn) return res.status(404).json({ ok: false, error: 'Connection not found' });
  const result = await testConnection(conn);
  res.json(result);
});

module.exports = router;

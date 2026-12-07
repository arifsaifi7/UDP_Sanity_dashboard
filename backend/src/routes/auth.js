const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../db/store');
const { sign, authRequired } = require('../middleware/auth');
const { presentUser } = require('../access');

const router = express.Router();

router.post('/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Missing credentials' });
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });
  const ok = bcrypt.compareSync(password, user.password_hash);
  if (!ok) return res.status(401).json({ error: 'Invalid credentials' });
  const presented = presentUser(user);
  const token = sign(presented);
  res.json({ token, user: presented });
});

router.get('/me', authRequired, (req, res) => {
  res.json({ user: req.user });
});

router.post('/change-password', authRequired, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!newPassword || newPassword.length < 6)
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(currentPassword || '', user.password_hash))
    return res.status(401).json({ error: 'Current password is wrong' });
  if (newPassword === currentPassword)
    return res.status(400).json({ error: 'Choose a different password' });
  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hash, user.id);
  const fresh = presentUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id));
  res.json({ ok: true, token: sign(fresh), user: fresh });
});

module.exports = router;

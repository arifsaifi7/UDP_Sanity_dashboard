const jwt = require('jsonwebtoken');
const { db } = require('../db/store');
const { canChange, presentUser } = require('../access');

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

function sign(user) {
  return jwt.sign(
    { id: user.id, username: user.username, role: user.role, full_name: user.full_name },
    SECRET,
    { expiresIn: '12h' }
  );
}

function authRequired(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'No token provided' });
  try {
    const decoded = jwt.verify(token, SECRET);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(decoded.id);
    if (!row) return res.status(401).json({ error: 'Invalid or expired token' });
    req.user = presentUser(row);
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function adminOnly(req, res, next) {
  if (req.user && req.user.role === 'admin') return next();
  return res.status(403).json({ error: 'Admin access required' });
}

function requireArea(area) {
  return (req, res, next) => {
    if (canChange(req.user, area)) return next();
    return res.status(403).json({ error: 'You do not have access to change this' });
  };
}

function requireClearance(req, res, next) {
  let section = req.body && req.body.section;
  if (!section && req.params && req.params.id) {
    const job = db.prepare('SELECT section FROM clearance_jobs WHERE id = ?').get(req.params.id);
    section = job && job.section;
  }
  const area = section === 'automation' ? 'automation' : 'reco';
  if (canChange(req.user, area)) return next();
  return res.status(403).json({ error: 'You do not have access to change this' });
}

module.exports = { sign, authRequired, adminOnly, requireArea, requireClearance, SECRET };

const express = require('express');
const jwt = require('jsonwebtoken');
const { db, uid } = require('../db/store');
const { authRequired, adminOnly, requireArea, SECRET } = require('../middleware/auth');
const { presentUser, cleanRole, cleanAreas } = require('../access');
const solace = require('../services/solace');
const screensaver = require('../services/screensaver');
const bcrypt = require('bcryptjs');

const router = express.Router();

router.get('/tour/screensaver', (req, res) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : String(req.query.token || '');
  if (!token) return res.status(401).json({ error: 'No token provided' });
  try {
    jwt.verify(token, SECRET);
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  const file = screensaver.mediaPath();
  if (!file) return res.status(404).json({ error: 'Screensaver video is missing' });
  res.setHeader('Cache-Control', 'no-cache');
  res.type('mp4');
  res.sendFile(file);
});

router.use(authRequired);

router.get('/theme', (req, res) => {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'theme'").get();
  const theme = row && row.value ? JSON.parse(row.value) : {};
  if (!theme.appName || String(theme.appName).trim() === 'UDP SANITY DASHBOARD') {
    theme.appName = 'UDP PLATFORM';
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('theme', JSON.stringify(theme));
  }
  res.json(theme);
});

router.put('/theme', requireArea('settings'), (req, res) => {
  const theme = req.body || {};
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('theme', JSON.stringify(theme));
  res.json(theme);
});

function readCategoryOrder() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'category_order'").get();
  try {
    const parsed = row && row.value ? JSON.parse(row.value) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

router.get('/category-order', (req, res) => {
  res.json(readCategoryOrder());
});

router.put('/category-order', requireArea('scenarios'), (req, res) => {
  const raw = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const order = {};
  for (const [key, value] of Object.entries(raw)) {
    const name = String(key || '').trim();
    const index = Number(value);
    if (!name || !Number.isFinite(index)) continue;
    order[name] = Math.max(1, Math.min(999, Math.round(index)));
  }
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('category_order', JSON.stringify(order));
  res.json(order);
});

function normalizeLinkUrl(raw) {
  let url = String(raw || '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch (_) {
    return '';
  }
}

const LINK_COLORS = ['#e60023', '#ff6f00', '#0f766e', '#2563eb', '#7c3aed', '#db2777', '#15803d', '#b45309'];

function cleanLinks(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const label = String(item?.label || '').trim().slice(0, 40);
    const url = normalizeLinkUrl(item?.url);
    if (!label || !url) continue;
    const rawColor = String(item?.color || '');
    const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : LINK_COLORS[out.length % LINK_COLORS.length];
    out.push({ id: String(item.id || uid()), label, url, color });
    if (out.length >= 8) break;
  }
  return out;
}

router.get('/solace', (req, res) => {
  res.json(solace.portalConfig());
});

router.put('/solace', requireArea('settings'), (req, res) => {
  const saved = solace.savePortalConfig(req.body || {});
  solace.clearSession();
  res.json(saved);
});

router.get('/solace-queues', (req, res) => {
  res.json(solace.watchConfig());
});

router.put('/solace-queues', requireArea('settings'), (req, res) => {
  const saved = solace.saveWatchConfig(req.body || {});
  solace.clearSession();
  res.json(saved);
});

router.get('/links', (req, res) => {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'quick_links'").get();
  let links = [];
  try {
    links = row ? JSON.parse(row.value) : [];
  } catch (_) {
    links = [];
  }
  res.json(cleanLinks(links));
});

router.put('/links', requireArea('settings'), (req, res) => {
  const links = cleanLinks(req.body?.links || req.body);
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
    'quick_links',
    JSON.stringify(links)
  );
  res.json(links);
});

router.get('/curls', (req, res) => {
  res.json(db.prepare('SELECT * FROM curl_endpoints ORDER BY name').all());
});
router.post('/curls', requireArea('settings'), (req, res) => {
  const { name, method = 'GET', url, headers, body, description, scenario_id } = req.body || {};
  if (!name || !url) return res.status(400).json({ error: 'name and url required' });
  const id = uid();
  const enabled = req.body?.enabled === undefined ? 1 : req.body.enabled ? 1 : 0;
  db.prepare(
    'INSERT INTO curl_endpoints (id,name,method,url,headers,body,description,scenario_id,enabled) VALUES (?,?,?,?,?,?,?,?,?)'
  ).run(id, name, method, url, headers || null, body || null, description || null, scenario_id || null, enabled);
  res.json(db.prepare('SELECT * FROM curl_endpoints WHERE id = ?').get(id));
});
router.put('/curls/:id', requireArea('settings'), (req, res) => {
  const cur = db.prepare('SELECT * FROM curl_endpoints WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  db.prepare(
    `UPDATE curl_endpoints
     SET name=?, method=?, url=?, headers=?, body=?, description=?, scenario_id=?, enabled=?, updated_at=CURRENT_TIMESTAMP
     WHERE id=?`
  ).run(
    b.name ?? cur.name,
    b.method ?? cur.method,
    b.url ?? cur.url,
    b.headers ?? cur.headers,
    b.body ?? cur.body,
    b.description ?? cur.description,
    b.scenario_id !== undefined ? b.scenario_id || null : cur.scenario_id,
    b.enabled !== undefined ? (b.enabled ? 1 : 0) : cur.enabled == null ? 1 : cur.enabled,
    cur.id
  );
  res.json(db.prepare('SELECT * FROM curl_endpoints WHERE id = ?').get(cur.id));
});
router.post('/curls/:id/duplicate', requireArea('settings'), (req, res) => {
  const cur = db.prepare('SELECT * FROM curl_endpoints WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const id = uid();
  db.prepare(
    'INSERT INTO curl_endpoints (id,name,method,url,headers,body,description,scenario_id,enabled) VALUES (?,?,?,?,?,?,?,?,?)'
  ).run(
    id,
    `${cur.name} copy`,
    cur.method,
    cur.url,
    cur.headers,
    cur.body,
    cur.description,
    cur.scenario_id,
    cur.enabled == null ? 1 : cur.enabled
  );
  res.json(db.prepare('SELECT * FROM curl_endpoints WHERE id = ?').get(id));
});
router.delete('/curls/:id', requireArea('settings'), (req, res) => {
  db.prepare('DELETE FROM curl_endpoints WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

router.get('/procedures', (req, res) => {
  res.json(db.prepare('SELECT * FROM repush_procedures ORDER BY name').all());
});
router.post('/procedures', requireArea('settings'), (req, res) => {
  const name = String(req.body?.name || '').trim();
  const bodySql = String(req.body?.body || '').trim();
  if (!name || !bodySql) return res.status(400).json({ error: 'Name and body are required' });
  const id = uid();
  const timeout = Math.max(5, Math.min(600, Number(req.body?.timeout_sec) || 60));
  const enabled = req.body?.enabled === undefined ? 1 : req.body.enabled ? 1 : 0;
  db.prepare(
    'INSERT INTO repush_procedures (id, name, body, timeout_sec, enabled) VALUES (?,?,?,?,?)'
  ).run(id, name, bodySql, timeout, enabled);
  res.json(db.prepare('SELECT * FROM repush_procedures WHERE id = ?').get(id));
});
router.put('/procedures/:id', requireArea('settings'), (req, res) => {
  const cur = db.prepare('SELECT * FROM repush_procedures WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  const timeout = b.timeout_sec === undefined ? cur.timeout_sec : Math.max(5, Math.min(600, Number(b.timeout_sec) || 60));
  const enabled = b.enabled === undefined ? cur.enabled : b.enabled ? 1 : 0;
  db.prepare(
    `UPDATE repush_procedures
     SET name=?, body=?, timeout_sec=?, enabled=?, updated_at=CURRENT_TIMESTAMP
     WHERE id=?`
  ).run(String(b.name || cur.name).trim(), String(b.body ?? cur.body).trim(), timeout, enabled, cur.id);
  res.json(db.prepare('SELECT * FROM repush_procedures WHERE id = ?').get(cur.id));
});
router.delete('/procedures/:id', requireArea('settings'), (req, res) => {
  db.prepare('UPDATE repush_actions SET procedure_id = NULL WHERE procedure_id = ?').run(req.params.id);
  db.prepare('DELETE FROM repush_procedures WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

router.get('/lobs', (req, res) => {
  res.json(db.prepare('SELECT * FROM lobs_actions ORDER BY lob, action').all());
});
router.post('/lobs', requireArea('settings'), (req, res) => {
  const { lob, action, description } = req.body || {};
  if (!lob || !action) return res.status(400).json({ error: 'lob and action required' });
  const id = uid();
  db.prepare('INSERT INTO lobs_actions (id,lob,action,description) VALUES (?,?,?,?)').run(
    id,
    lob,
    action,
    description || null
  );
  res.json(db.prepare('SELECT * FROM lobs_actions WHERE id = ?').get(id));
});
router.put('/lobs/:id', requireArea('settings'), (req, res) => {
  const cur = db.prepare('SELECT * FROM lobs_actions WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  db.prepare(
    'UPDATE lobs_actions SET lob=?, action=?, description=?, updated_at=CURRENT_TIMESTAMP WHERE id=?'
  ).run(b.lob ?? cur.lob, b.action ?? cur.action, b.description ?? cur.description, cur.id);
  res.json(db.prepare('SELECT * FROM lobs_actions WHERE id = ?').get(cur.id));
});
router.delete('/lobs/:id', requireArea('settings'), (req, res) => {
  db.prepare('DELETE FROM lobs_actions WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

function userById(id) {
  return presentUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
}

router.get('/users', adminOnly, (req, res) => {
  res.json(
    db.prepare('SELECT * FROM users ORDER BY id').all().map(presentUser)
  );
});

function adminCount() {
  return db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get().c;
}

router.post('/users', adminOnly, (req, res) => {
  const { username, password, role = 'view', full_name, areas } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });
  if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  const nextRole = cleanRole(role);
  try {
    const hash = bcrypt.hashSync(password, 10);
    const info = db
      .prepare(
        'INSERT INTO users (username,password_hash,role,full_name,areas,must_change_password) VALUES (?,?,?,?,?,0)'
      )
      .run(username, hash, nextRole, full_name || null, JSON.stringify(cleanAreas(nextRole, areas)));
    res.json(userById(info.lastInsertRowid));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
router.put('/users/:id', adminOnly, (req, res) => {
  const id = Number(req.params.id);
  const cur = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  const nextRole = b.role == null ? cleanRole(cur.role) : cleanRole(b.role);
  if (cur.role === 'admin' && nextRole !== 'admin' && adminCount() <= 1) {
    return res.status(400).json({ error: 'Keep at least one admin' });
  }
  if (b.password && String(b.password).length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }
  const hash = b.password ? bcrypt.hashSync(b.password, 10) : cur.password_hash;
  const areas = b.areas == null && b.role == null ? cur.areas || '[]' : JSON.stringify(cleanAreas(nextRole, b.areas));
  db.prepare(
    'UPDATE users SET username=?, password_hash=?, role=?, full_name=?, areas=?, must_change_password=0 WHERE id=?'
  ).run(
    b.username ?? cur.username,
    hash,
    nextRole,
    b.full_name ?? cur.full_name,
    areas,
    id
  );
  res.json(userById(id));
});
router.delete('/users/:id', adminOnly, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'Cannot delete yourself' });
  const target = db.prepare('SELECT role FROM users WHERE id = ?').get(id);
  if (target && target.role === 'admin' && adminCount() <= 1) {
    return res.status(400).json({ error: 'Keep at least one admin' });
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  res.json({ ok: true });
});

const TOUR_KEY = 'dashboard_tour';

function blankPerson() {
  return { name: '', title: '', contribution: '', comment: '', image: '' };
}

function defaultTour() {
  const authors = [
    {
      name: 'Mohd Arif',
      title: 'Dashboard Creator',
      contribution:
        'Created the UDP Sanity Dashboard so operations can see a breach and act on it from one screen: live sanity widgets, threshold colours and email, Reco and Healing, transaction repush, automation jobs, SANITY runs, Solace health across Message VPNs, and UDP Pendency.',
      comment:
        'The dashboard follows the UDP job order. Read the rows, run the pre-flight SQL, call the endpoint when the flow needs it, then run the post-success SQL.',
      image: '/tour/mohd-arif.jpg',
    },
    {
      name: 'Manoj Kumar Sharma',
      title: 'Dashboard Creator',
      contribution:
        'Co-created the dashboard with Mohd Arif. Shaped the healing, automation, and pendency flows Amdocs UDP Operations runs, and works those jobs with the team.',
      comment:
        'A creator of the dashboard and a member of Amdocs UDP Operations.',
      image: '',
    },
  ];
  return {
    enabled: true,
    showEveryLogin: true,
    author: authors[0],
    authors,
    mentor: {
      name: 'Bijender Singh',
      title: 'Manager',
      contribution:
        'Mentored the dashboard from an operations requirement into a screen the UDP team can run and extend. Set the expectation that sanity, healing, and queue health belong in one place.',
      comment: 'Mentor for the UDP Sanity Dashboard.',
      image: '',
    },
    guidance: {
      name: 'Jhalak Goswami',
      title: 'Team Lead',
      contribution:
        'Guided the team on the UDP flows the dashboard had to carry: order healing, automation, pendency follow-up, and queue health. The screens follow the way the team already works.',
      comment: 'Guidance for the UDP Sanity Dashboard.',
      image: '',
    },
    team: {
      name: 'Amdocs UDP Operations',
      contribution:
        'Runs UDP sanity, healing, transaction repush, automation, Solace health, and pendency on this dashboard.',
      comment:
        'The operations team that owns the daily UDP checks this dashboard was built to support.',
      image: '',
    },
    members: [
      {
        name: 'Ruchi Sharma',
        title: 'Team member',
        contribution:
          'Member of Amdocs UDP Operations. Supports the team on the live sanity watch and on the orders those checks bring forward.',
        comment: '',
        image: '',
      },
      {
        name: 'Manoj Kumar Sharma',
        title: 'Team member',
        contribution:
          'Co-creator of the dashboard, and a member of the team that runs Reco and Healing and automation.',
        comment: '',
        image: '',
      },
      {
        name: 'Rupam Chakraborty',
        title: 'Team member',
        contribution:
          'Member of Amdocs UDP Operations. Supports the team on Reco and Healing and on the pendency those jobs clear.',
        comment: '',
        image: '',
      },
      {
        name: 'Yuvraj Singh Rathore',
        title: 'Team member',
        contribution:
          'Member of Amdocs UDP Operations. Supports the team on AUTOMATION runs and on the job log when a step needs a second look.',
        comment: '',
        image: '',
      },
      {
        name: 'Koteshwer Namami',
        title: 'Team member',
        contribution:
          'Member of Amdocs UDP Operations. Supports the team on Solace queue health and on UDP pendency.',
        comment: '',
        image: '',
      },
    ],
    screensaver: screensaver.defaultScreensaver(),
    steps: [
      {
        title: 'Dashboard',
        body: 'The home view is Live Sanity. Each widget runs its Oracle query and colours the count when a warning or critical threshold is crossed. Email goes out when that threshold fires.',
        image: '',
      },
      {
        title: 'Reco and Healing',
        body: 'A job reads the affected rows, runs pre-flight SQL, calls the HTTP endpoint once per row, then runs post-success SQL. Tick “Skip this HTTP call” when a flow only needs the SQL steps.',
        image: '',
      },
      {
        title: 'Transaction repush',
        body: 'Load order ids from a file, from Oracle, or by pasting them, then repush each order. On this page the Repush DB pill selects the database for that run.',
        image: '',
      },
      {
        title: 'AUTOMATION',
        body: 'The same job runner, for work that should keep running. Start, stop, or hold a job, and read the run log for each SQL and HTTP step.',
        image: '',
      },
      {
        title: 'SANITY',
        body: 'Scheduled sanity queries check UDP health on an interval. Open a run to see OK, warning, or critical, and download the PDF when you need a record.',
        image: '',
      },
      {
        title: 'Solace Health',
        body: 'Queue health is read from each queue’s own Message VPN. The chips along the top are the VPNs. The table is the watched queues.',
        image: '',
      },
      {
        title: 'UDP Pendency',
        body: 'Open a pendency report, filter by column, and start the linked healing job for the row you select.',
        image: '',
      },
    ],
  };
}

function cleanText(value, max) {
  return String(value || '').replace(/\u0000/g, '').trim().slice(0, max);
}

function cleanImage(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^\/tour\/[A-Za-z0-9._-]+$/.test(text)) return text;
  if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(text)) {
    throw new Error('Images must be PNG, JPEG, WEBP, or GIF uploads');
  }
  if (text.length > 400000) throw new Error('One image is too large. Use a smaller photo.');
  return text;
}

function isBlankPerson(person) {
  if (!person || typeof person !== 'object') return true;
  return (
    !cleanText(person.name, 80) &&
    !cleanText(person.contribution, 40) &&
    !cleanText(person.comment, 40) &&
    !String(person.image || '').trim()
  );
}

function cleanPerson(input) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    name: cleanText(src.name, 80),
    title: cleanText(src.title, 80),
    contribution: cleanText(src.contribution, 700),
    comment: cleanText(src.comment, 800),
    image: cleanImage(src.image),
  };
}

function cleanPeople(list, limit) {
  const people = [];
  const source = Array.isArray(list) ? list : [];
  for (const item of source) {
    const person = cleanPerson(item);
    if (!person.name && !person.title && !person.contribution && !person.comment && !person.image) continue;
    people.push(person);
    if (people.length >= limit) break;
  }
  return people;
}

function cleanTour(input) {
  const src = input && typeof input === 'object' ? input : {};
  const base = defaultTour();
  const savedScreen = screensaver.cleanScreensaver(src.screensaver);
  const noPeople =
    isBlankPerson(src.author) &&
    (!Array.isArray(src.authors) || src.authors.every(isBlankPerson)) &&
    isBlankPerson(src.mentor) &&
    isBlankPerson(src.guidance) &&
    isBlankPerson(src.team) &&
    (!Array.isArray(src.members) || src.members.every(isBlankPerson));
  if (noPeople) return { ...base, screensaver: savedScreen };

  const stepsIn = Array.isArray(src.steps) ? src.steps : base.steps;
  const steps = [];
  for (const step of stepsIn) {
    const title = cleanText(step && step.title, 80);
    const body = cleanText(step && step.body, 800);
    const image = cleanImage(step && step.image);
    if (!title && !body && !image) continue;
    steps.push({ title: title || 'Step', body, image });
    if (steps.length >= 20) break;
  }
  const authorsIn = Array.isArray(src.authors) && src.authors.length ? src.authors : [src.author];
  const authors = cleanPeople(authorsIn, 6);
  const members = cleanPeople(src.members, 30);
  return {
    enabled: src.enabled !== false,
    showEveryLogin: src.showEveryLogin !== false,
    author: authors[0] || blankPerson(),
    authors: authors.length ? authors : [blankPerson()],
    mentor: cleanPerson(src.mentor),
    guidance: cleanPerson(src.guidance),
    team: {
      name: cleanText(src.team && src.team.name, 80),
      contribution: cleanText(src.team && src.team.contribution, 700),
      comment: cleanText(src.team && src.team.comment, 800),
      image: cleanImage(src.team && src.team.image),
    },
    members,
    steps: steps.length ? steps : base.steps,
    screensaver: savedScreen,
  };
}

function loadTour() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(TOUR_KEY);
  if (!row || !row.value) return defaultTour();
  try {
    return cleanTour(JSON.parse(row.value));
  } catch (err) {
    return defaultTour();
  }
}

router.get('/tour', (req, res) => {
  res.json(loadTour());
});

router.put('/tour', adminOnly, (req, res) => {
  try {
    const next = cleanTour(req.body || {});
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(TOUR_KEY, JSON.stringify(next));
    res.json(next);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not save the tour' });
  }
});

router.post('/tour/screensaver', adminOnly, async (req, res) => {
  try {
    const body = await screensaver.readBody(req);
    const file = screensaver.fileFromMultipart(body, req.headers['content-type']);
    const video = screensaver.extractVideo(file.data);
    const mp4 = await screensaver.convertToMp4(video);
    screensaver.saveCustom(mp4);
    const tour = loadTour();
    tour.screensaver = { name: file.filename, custom: true, updatedAt: Date.now() };
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(TOUR_KEY, JSON.stringify(tour));
    res.json(tour);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Could not save the screensaver' });
  }
});

module.exports = router;

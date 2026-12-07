const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { db } = require('../db/store');
const { recordAlert } = require('./alertHistory');
const {
  evaluateScenarioThresholdLevel,
  alertSummary,
  cellDecoration,
  parseTableConfig,
} = require('./thresholdLevel');

const KEY = 'email_alert';
const DEFAULT_MAIL_DIR = '/home/brp_user/auto_scripts/utils';
const DEFAULT_SUBJECT = 'UDP Sanity {level}: {query}';
const DEFAULT_BODY = [
  'Date: {timestamp}',
  'Severity: {severity}',
  'Current value: {value}',
].join('\n');
const PREVIOUS_BODY = [
  'Query: {query}',
  'Level: {level}',
  'Current value: {value}{unit}',
  'Warning threshold: {warning}',
  'Critical threshold: {critical}',
  'Direction: {direction}',
  '{summary}',
  '{url}',
].join('\n');

function loadConfig() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY);
  if (!row || !row.value) return {};
  try {
    return JSON.parse(row.value);
  } catch (_) {
    return {};
  }
}

function saveRaw(next) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(KEY, JSON.stringify(next));
}

function emailOk(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

function addressList(raw) {
  return String(raw || '')
    .split(/[,;]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function listOk(raw, required) {
  const list = addressList(raw);
  if (!list.length) return !required;
  return list.every(emailOk);
}

function publicStatus() {
  const cfg = loadConfig();
  const mailTo = String(cfg.mailTo || '');
  const mailFrom = String(cfg.mailFrom || '');
  return {
    configured: listOk(mailTo, true) && listOk(mailFrom, true),
    smtpHost: String(cfg.smtpHost || process.env.ALERT_SMTP_HOST || 'localhost'),
    smtpPort: Number(cfg.smtpPort || process.env.ALERT_SMTP_PORT || 25) || 25,
    mailScriptPath: String(cfg.mailScriptPath || process.env.MAIL_SCRIPT_PATH || DEFAULT_MAIL_DIR),
    mailFrom,
    mailTo,
    mailCc: String(cfg.mailCc || ''),
    mailBcc: String(cfg.mailBcc || ''),
    subject: String(cfg.subject || DEFAULT_SUBJECT),
    body: String(cfg.body || DEFAULT_BODY),
    repeatSeconds: Math.max(60, Number(cfg.repeatSeconds) || 300),
    webhookChat: String(cfg.webhookChat || ''),
    webhookUrl: String(cfg.webhookUrl || ''),
    webhookConfigured: webhookOk(cfg.webhookUrl),
  };
}

function cleanWebhookUrl(value) {
  return String(value || '').replace(/\s+/g, '');
}

function webhookOk(value) {
  const text = cleanWebhookUrl(value);
  if (!text) return false;
  try {
    const url = new URL(text);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || !host) return false;
    if (host.endsWith('.environment')) return false;
    return host.endsWith('.powerplatform.com') || host.endsWith('.logic.azure.com') || host.endsWith('.webhook.office.com');
  } catch (_) {
    return false;
  }
}

function saveConfig(body) {
  const cur = loadConfig();
  const next = {
    smtpHost: String(body.smtpHost ?? cur.smtpHost ?? 'localhost').trim() || 'localhost',
    smtpPort: Math.min(65535, Math.max(1, Number(body.smtpPort || cur.smtpPort || 25) || 25)),
    mailScriptPath: String(body.mailScriptPath ?? cur.mailScriptPath ?? DEFAULT_MAIL_DIR).trim() || DEFAULT_MAIL_DIR,
    mailFrom: String(body.mailFrom ?? cur.mailFrom ?? '').trim(),
    mailTo: String(body.mailTo ?? cur.mailTo ?? '').trim(),
    mailCc: String(body.mailCc ?? cur.mailCc ?? '').trim(),
    mailBcc: String(body.mailBcc ?? cur.mailBcc ?? '').trim(),
    subject: String(body.subject ?? cur.subject ?? DEFAULT_SUBJECT),
    body: String(body.body ?? cur.body ?? DEFAULT_BODY),
    repeatSeconds: Math.max(60, Number(body.repeatSeconds ?? cur.repeatSeconds ?? 300) || 300),
    webhookChat: String(body.webhookChat ?? cur.webhookChat ?? '').trim(),
    webhookUrl: cleanWebhookUrl(body.webhookUrl ?? cur.webhookUrl ?? ''),
  };
  if (next.webhookUrl && !webhookOk(next.webhookUrl)) {
    throw new Error('The webhook address is incomplete. In Teams, copy the whole https address. It must continue past .environment and include .api.powerplatform.com and the sig.');
  }
  if (next.mailFrom && !listOk(next.mailFrom, true)) throw new Error('From address is not a valid email');
  if (next.mailTo && !listOk(next.mailTo, true)) throw new Error('Your email address is not valid');
  if (next.mailCc && !listOk(next.mailCc, true)) throw new Error('Cc address is not a valid email');
  if (next.mailBcc && !listOk(next.mailBcc, true)) throw new Error('Bcc address is not a valid email');
  saveRaw(next);
  return publicStatus();
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function fill(template, vars) {
  return String(template || '').replace(/\{([A-Za-z0-9_]+)\}/g, (match, key) => {
    const found = Object.keys(vars).find((name) => name.toLowerCase() === String(key).toLowerCase());
    if (!found || vars[found] == null) return match;
    return String(vars[found]);
  });
}

function currentValue(scenario, rows) {
  if (!rows || !rows.length) return '';
  const row = rows[0];
  const keys = Object.keys(row);
  const named = keys.find((key) => /count/i.test(key));
  const field =
    scenario.value_field ||
    named ||
    keys.find((key) => typeof row[key] === 'number' || Number.isFinite(Number(row[key]))) ||
    keys[keys.length - 1];
  if (!field || row[field] == null) return '';
  return String(row[field]);
}

function severityLabel(level) {
  const name = String(level || '').toLowerCase();
  if (name === 'critical') return 'critical';
  if (name === 'warning') return 'medium';
  return 'low';
}

function drivingCount(scenario, rows, level) {
  const rules = (parseTableConfig(scenario && scenario.table_config).columnThresholds) || [];
  const want = String(level || '').toLowerCase();
  let best = null;
  const higher = (scenario && scenario.threshold_direction) !== 'below';
  for (const row of rows || []) {
    for (const col of Object.keys(row)) {
      const deco = rules.length ? cellDecoration(col, row[col], row, rules) : null;
      if (!deco || deco.level !== want) continue;
      const n = Number(String(row[col]).replace(/,/g, ''));
      if (!Number.isFinite(n)) continue;
      if (best == null || (higher ? n > best : n < best)) best = n;
    }
  }
  if (best != null) return String(best);
  return currentValue(scenario, rows);
}

function messageVars(scenario, rows, level, pageUrl) {
  const stamp = new Date().toLocaleString('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).replace(',', '');
  return {
    query: scenario.name || '',
    name: scenario.name || '',
    level: String(level || '').toUpperCase(),
    severity: severityLabel(level),
    value: drivingCount(scenario, rows, level),
    unit: scenario.unit ? ` ${scenario.unit}` : '',
    warning: scenario.threshold_warning == null ? '' : String(scenario.threshold_warning),
    critical: scenario.threshold_critical == null ? '' : String(scenario.threshold_critical),
    direction: scenario.threshold_direction === 'below' ? 'below' : 'above',
    summary: alertSummary(scenario, level),
    url: pageUrl || '',
    count: rows ? String(rows.length) : '0',
    timestamp: stamp,
    date: stamp,
  };
}

function alertTableHtml(scenario, rows) {
  if (!rows || !rows.length) return '';
  const cfg = parseTableConfig(scenario && scenario.table_config);
  const rules = cfg.columnThresholds || [];
  const headerBg = cfg.headerBg || '#e60023';
  const headerColor = cfg.headerColor || '#ffffff';
  const headers = Object.keys(rows[0]);
  const head = headers
    .map((name) => `<th style="background:${esc(headerBg)};color:${esc(headerColor)};padding:8px 12px;border:1px solid #d1d5db;text-align:left;font-size:13px;font-weight:700;">${esc(name)}</th>`)
    .join('');
  const body = rows.slice(0, 200).map((row) => {
    const cells = headers.map((name) => {
      const deco = rules.length ? cellDecoration(name, row[name], row, rules) : null;
      const bg = deco ? `background:${deco.bg};color:${deco.color};font-weight:700;` : 'background:#fff;color:#111827;';
      return `<td style="padding:6px 12px;border:1px solid #e5e7eb;font-size:13px;${bg}">${esc(row[name])}</td>`;
    }).join('');
    return `<tr>${cells}</tr>`;
  }).join('');
  const more = rows.length > 200
    ? `<tr><td colspan="${headers.length}" style="padding:6px 12px;text-align:center;color:#6b7280;">… ${rows.length - 200} more rows</td></tr>`
    : '';
  return `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:14px;"><tr>${head}</tr>${body}${more}</table>`;
}

function dataTable(rows) {
  if (!rows || !rows.length) return '';
  const headers = Object.keys(rows[0]);
  const head = headers.map((name) => `<th style="background:#0d4f8b;color:#fff;padding:6px 10px;text-align:left;font-size:13px;">${esc(name)}</th>`).join('');
  const body = rows.slice(0, 100).map((row, index) => {
    const bg = index % 2 ? 'background:#f7f9fc;' : '';
    const cells = headers
      .map((name) => `<td style="padding:5px 10px;border-bottom:1px solid #e0e0e0;font-size:13px;${bg}">${esc(row[name])}</td>`)
      .join('');
    return `<tr>${cells}</tr>`;
  }).join('');
  const more = rows.length > 100
    ? `<tr><td colspan="${headers.length}" style="text-align:center;color:#888;">… ${rows.length - 100} more rows</td></tr>`
    : '';
  return `<table style="border-collapse:collapse;width:100%;margin-top:8px;"><tr>${head}</tr>${body}${more}</table>`;
}

function buildHtml(cfg, vars, rows, level) {
  const intro = esc(fill(cfg.body, vars)).replace(/\n/g, '<br>\n');
  const tone = String(level).toLowerCase() === 'critical'
    ? 'background:#f8d7da;color:#721c24;'
    : 'background:#fff3cd;color:#856404;';
  const banner = `<div style="padding:12px 18px;border-radius:6px;font-size:16px;font-weight:bold;display:inline-block;margin:14px 0;${tone}">${esc(vars.level)} — value ${esc(vars.value)}${esc(vars.unit)}</div>`;
  const facts = `<table style="border-collapse:collapse;margin-top:8px;border:1px solid #333;">
    <tr><th style="background:#0d4f8b;color:#fff;padding:6px 10px;border:1px solid #333;">Warning</th><td style="padding:6px 10px;border:1px solid #333;">${esc(vars.warning)}</td></tr>
    <tr><th style="background:#0d4f8b;color:#fff;padding:6px 10px;border:1px solid #333;">Critical</th><td style="padding:6px 10px;border:1px solid #333;">${esc(vars.critical)}</td></tr>
    <tr><th style="background:#0d4f8b;color:#fff;padding:6px 10px;border:1px solid #333;">Direction</th><td style="padding:6px 10px;border:1px solid #333;">${esc(vars.direction)}</td></tr>
  </table>`;
  return `<div style="font-family:Segoe UI,Tahoma,sans-serif;font-size:14px;color:#222;">
    <div>${intro}</div>
    ${banner}<br>
    ${facts}
    ${dataTable(rows)}
    <p style="margin-top:18px;color:#888;font-size:12px;">Sent by UDP Sanity Dashboard</p>
  </div>`;
}

let cachedMailScript = '';

function folderNote(dir) {
  try {
    if (!fs.existsSync(dir)) return `${dir} does not exist`;
    const names = fs.readdirSync(dir);
    const interesting = names.filter((name) => /mail|\.py$/i.test(name)).slice(0, 12);
    if (interesting.length) return `${dir} contains ${interesting.join(', ')}`;
    return `${dir} exists and has no mail script`;
  } catch (err) {
    return `${dir} could not be read (${err.code || err.message})`;
  }
}

function locateMailScript(preferredRaw) {
  if (cachedMailScript && fs.existsSync(cachedMailScript)) return { script: cachedMailScript, note: '' };
  const preferred = String(preferredRaw || DEFAULT_MAIL_DIR).trim() || DEFAULT_MAIL_DIR;
  const names = ['t_mailO.py', 't_mailo.py'];
  const direct = [];
  if (preferred.toLowerCase().endsWith('.py')) direct.push(preferred);
  direct.push(...names.map((name) => path.join(preferred, name)));
  direct.push(
    path.join(DEFAULT_MAIL_DIR, 't_mailO.py'),
    '/home/brp_user/auto_scripts/t_mailO.py',
    '/home/brp_user/utils/t_mailO.py',
    '/home/brp_user/bin/t_mailO.py'
  );
  for (const full of direct) {
    if (full && fs.existsSync(full)) {
      cachedMailScript = full;
      return { script: full, note: '' };
    }
  }
  for (const root of ['/home/brp_user', '/arbordata']) {
    if (!fs.existsSync(root)) continue;
    const found = spawnSync(
      'find',
      [root, '-maxdepth', '6', '-type', 'f', '(', '-name', 't_mailO.py', '-o', '-name', 't_mailo.py', ')'],
      { encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024 }
    );
    const hit = String(found.stdout || '')
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line && fs.existsSync(line));
    if (hit) {
      cachedMailScript = hit;
      return { script: hit, note: '' };
    }
  }
  const parent = path.dirname(preferred);
  return {
    script: '',
    note: `${folderNote(preferred)}. ${folderNote(parent)}`,
  };
}

function pythonBins() {
  const candidates = [
    '/usr/bin/python',
    '/usr/bin/python2',
    '/usr/bin/python2.7',
    '/bin/python',
    '/usr/bin/python3',
    '/bin/python3',
    'python',
    'python3',
  ];
  return candidates.filter((bin, index) => {
    if (candidates.indexOf(bin) !== index) return false;
    return bin.includes('/') ? fs.existsSync(bin) : true;
  });
}

function runPython(bin, script, args) {
  return new Promise((resolve) => {
    let settled = false;
    let output = '';
    let spawnErr = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const proc = spawn(bin, [script, ...args], {
      windowsHide: true,
      env: {
        ...process.env,
        PATH: ['/usr/local/bin', '/usr/bin', '/bin', process.env.PATH || ''].filter(Boolean).join(':'),
        HOME: process.env.HOME || '/home/brp_user',
      },
    });
    const take = (chunk) => {
      output += chunk.toString();
      if (output.length > 4000) output = output.slice(-4000);
    };
    proc.stdout.on('data', take);
    proc.stderr.on('data', take);
    proc.on('error', (err) => {
      spawnErr = err;
      finish({ ok: false, missing: true, error: err.message || '' });
    });
    proc.on('close', (code) => {
      if (spawnErr) {
        finish({ ok: false, missing: true, error: spawnErr.message || '' });
        return;
      }
      finish({ ok: code === 0, missing: false, error: output.trim() });
    });
  });
}

async function sendViaTmail(cfg, subject, html) {
  const located = locateMailScript(cfg.mailScriptPath);
  const script = located.script;
  if (!script) {
    return { ok: false, reason: `t_mailO.py was not found under ${cfg.mailScriptPath || DEFAULT_MAIL_DIR}. ${located.note}` };
  }
  const args = ['-s', subject, '-t', cfg.mailTo, '-b', html, '-f', cfg.mailFrom, '-c', cfg.mailCc || '', '-e', cfg.mailBcc || ''];
  const bins = pythonBins();
  if (!bins.length) return { ok: false, reason: `t_mailO.py is at ${script}, but python was not found` };
  let lastError = '';
  for (const bin of bins) {
    const result = await runPython(bin, script, args);
    if (result.ok) {
      console.log(`[email] t_mailO accepted: ${bin} ${script}`);
      return { ok: true, detail: script };
    }
    if (result.missing) {
      lastError = result.error || `${bin} was not found`;
      continue;
    }
    const detail = (result.error || `exit from ${bin}`).slice(0, 500);
    console.warn('[email] t_mailO failed:', detail);
    return { ok: false, reason: `t_mailO.py failed: ${detail}` };
  }
  return { ok: false, reason: `t_mailO.py did not run. ${lastError}`.trim() };
}

function smtpLineReader(socket) {
  let buf = '';
  const pending = [];
  const waiters = [];
  socket.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (/^\d{3}-/.test(line)) continue;
      if (waiters.length) waiters.shift()(line);
      else pending.push(line);
    }
  });
  return () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Mail server timed out')), 20000);
      const take = (line) => {
        clearTimeout(timer);
        resolve(line);
      };
      if (pending.length) take(pending.shift());
      else waiters.push(take);
    });
}

function sendViaSmtp(cfg, subject, html) {
  const recipients = addressList([cfg.mailTo, cfg.mailCc, cfg.mailBcc].join(','));
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: cfg.smtpHost, port: cfg.smtpPort, family: 4 });
    const next = smtpLineReader(socket);
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };
    socket.on('error', (err) => done(new Error(`Could not reach mail server ${cfg.smtpHost}:${cfg.smtpPort}. ${err.message}`)));
    socket.on('connect', async () => {
      const expect = async (codes) => {
        const line = await next();
        if (!codes.includes(line.slice(0, 3))) throw new Error(`Mail server said: ${line}`);
      };
      try {
        await expect(['220']);
        socket.write('EHLO udp-sanity\r\n');
        await expect(['250']);
        socket.write(`MAIL FROM:<${cfg.mailFrom}>\r\n`);
        await expect(['250']);
        for (const rcpt of recipients) {
          socket.write(`RCPT TO:<${rcpt}>\r\n`);
          await expect(['250', '251']);
        }
        socket.write('DATA\r\n');
        await expect(['354']);
        const safeSubject = String(subject || 'UDP Sanity alert').replace(/[\r\n]/g, ' ').slice(0, 180);
        const cc = cfg.mailCc ? `Cc: ${cfg.mailCc}\r\n` : '';
        const stuffed = String(html || '').replace(/^\./gm, '..');
        socket.write(
          `From: ${cfg.mailFrom}\r\nTo: ${cfg.mailTo}\r\n${cc}Subject: ${safeSubject}\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${stuffed}\r\n.\r\n`
        );
        await expect(['250']);
        socket.write('QUIT\r\n');
        socket.end();
        done();
      } catch (err) {
        done(err);
      }
    });
  });
}

function sendmailBin() {
  return ['/usr/sbin/sendmail', '/usr/lib/sendmail', '/usr/bin/sendmail'].find((bin) => fs.existsSync(bin)) || '';
}

function cleanHost(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const portMatch = text.match(/:(\d+)\s*$/);
  const host = text.replace(/^\[/, '').replace(/\](?::\d+)?\s*$/, '').replace(/:\d+\s*$/, '').trim();
  if (!host || host === 'localhost' || host === '127.0.0.1') return null;
  return { host, port: portMatch ? Number(portMatch[1]) : 25 };
}

function pushMatch(found, file, pattern) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const match = text.match(pattern);
    if (match) found.push(match[1]);
  } catch (_) {}
}

function readRelayHost() {
  const found = [];
  pushMatch(found, '/etc/postfix/main.cf', /^\s*relayhost\s*=\s*(\S+)/m);
  pushMatch(found, '/etc/mail/sendmail.cf', /^DS(\S+)/m);
  pushMatch(found, '/etc/ssmtp/ssmtp.conf', /^\s*mailhub\s*=\s*(\S+)/m);
  pushMatch(found, '/etc/msmtprc', /^\s*host\s+(\S+)/m);
  pushMatch(found, '/home/brp_user/.msmtprc', /^\s*host\s+(\S+)/m);
  pushMatch(found, '/home/brp_user/.mailrc', /^\s*set\s+smtp\s*=\s*smtp:\/\/(\S+)/m);
  const postconf = spawnSync('postconf', ['-h', 'relayhost'], { encoding: 'utf8', timeout: 5000 });
  if (postconf.status === 0 && String(postconf.stdout || '').trim()) found.push(postconf.stdout.trim());
  return found.map(cleanHost).find(Boolean) || null;
}

function relayAccepted(output) {
  const text = String(output || '');
  if (/deferred|connection refused|service unavailable|host not found|name server|relay access denied|550 |553 |554 /i.test(text)) {
    return false;
  }
  return /\b250[\s-]|message accepted|stat=Sent/i.test(text);
}

function sendViaSendmail(cfg, subject, html) {
  const bin = sendmailBin();
  if (!bin) return Promise.resolve({ ok: false, reason: 'sendmail is not installed' });
  const recipients = addressList([cfg.mailTo, cfg.mailCc, cfg.mailBcc].join(','));
  const safeSubject = String(subject || 'UDP Sanity alert').replace(/[\r\n]/g, ' ').slice(0, 180);
  const cc = cfg.mailCc ? `Cc: ${cfg.mailCc}\n` : '';
  const message = `From: ${cfg.mailFrom}\nTo: ${cfg.mailTo}\n${cc}Subject: ${safeSubject}\nMIME-Version: 1.0\nContent-Type: text/html; charset=utf-8\n\n${html}\n`;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const proc = spawn(bin, ['-v', '-oi', '-t', '-f', cfg.mailFrom, ...recipients], { windowsHide: true });
    let output = '';
    const take = (chunk) => {
      output += chunk.toString();
      if (output.length > 4000) output = output.slice(-4000);
    };
    proc.stdout.on('data', take);
    proc.stderr.on('data', take);
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      finish({ ok: false, reason: 'sendmail timed out before a mail server accepted the message' });
    }, 30000);
    proc.on('error', (err) => {
      clearTimeout(timer);
      finish({ ok: false, reason: err.message || 'sendmail failed' });
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      const detail = output.trim().replace(/\s+/g, ' ').slice(0, 400);
      console.log(`[email] sendmail exit ${code}: ${detail}`);
      if (relayAccepted(output)) finish({ ok: true, detail });
      else finish({ ok: false, reason: `Local mail accepted nothing for delivery. ${detail || `sendmail exit ${code}`}` });
    });
    proc.stdin.write(message);
    proc.stdin.end();
  });
}

function mailerBins() {
  const names = [
    '/usr/bin/python3.11',
    '/usr/bin/python3.10',
    '/usr/bin/python3.9',
    '/usr/bin/python3.8',
    '/usr/bin/python3.7',
    '/usr/local/bin/python3.11',
    '/usr/local/bin/python3.9',
    '/usr/local/bin/python3.8',
    '/usr/bin/python3',
    '/bin/python3',
    'python3',
    '/usr/bin/python',
    'python',
  ];
  return names.filter((bin, index) => names.indexOf(bin) === index && (bin.includes('/') ? fs.existsSync(bin) : true));
}

function templateText(raw) {
  const body = String(raw || '').replace(/\r\n/g, '\n').trim();
  if (!body || body === PREVIOUS_BODY) return DEFAULT_BODY;
  if (/^Query:\s*\{query\}/i.test(body) && /Level:\s*\{level\}/i.test(body) && !/Severity:/i.test(body)) {
    return DEFAULT_BODY;
  }
  return body;
}

function mailerPayload(cfg, scenario, rows, level, pageUrl) {
  const vars = messageVars(scenario, rows, level, pageUrl);
  const template = templateText((scenario && scenario.email_body) || cfg.body || '');
  const subjectTemplate = String((scenario && scenario.email_subject) || cfg.subject || '');
  const headers = rows && rows.length ? Object.keys(rows[0]) : [];
  const data = (rows || []).slice(0, 500).map((row) => headers.map((name) => (row[name] == null ? '' : row[name])));
  return {
    workflow_name: vars.query || 'UDP Sanity',
    subject: fill(subjectTemplate, vars).replace(/[\r\n]/g, ' ').slice(0, 180),
    to: cfg.mailTo,
    cc: cfg.mailCc || '',
    bcc: cfg.mailBcc || '',
    from_addr: cfg.mailFrom,
    style: 'table',
    headers,
    data,
    run_ts: vars.timestamp,
    attach_csv: data.length > 0,
    body_template: fill(template, vars),
    summary_columns: [],
    summary_table_position: 'after_body',
    alert_table_html: alertTableHtml(scenario, rows),
  };
}

function runMailerPy(cfg, payload) {
  const runner = path.join(__dirname, 'send_via_mailer.py');
  const bins = mailerBins();
  if (!bins.length) return Promise.reject(new Error('python3 was not found, so mailer.py could not run'));
  const env = {
    ...process.env,
    MAIL_SCRIPT_PATH: cfg.mailScriptPath || DEFAULT_MAIL_DIR,
    ALERT_SMTP_HOST: cfg.smtpHost || process.env.ALERT_SMTP_HOST || 'localhost',
    ALERT_SMTP_PORT: String(cfg.smtpPort || process.env.ALERT_SMTP_PORT || 25),
    PATH: ['/usr/local/bin', '/usr/bin', '/bin', process.env.PATH || ''].filter(Boolean).join(':'),
    HOME: process.env.HOME || '/home/brp_user',
  };
  const tryBin = (index) =>
    new Promise((resolve, reject) => {
      const bin = bins[index];
      const proc = spawn(bin, [runner], { windowsHide: true, env });
      let out = '';
      let err = '';
      proc.stdout.on('data', (chunk) => {
        out += chunk.toString();
      });
      proc.stderr.on('data', (chunk) => {
        err += chunk.toString();
      });
      proc.on('error', () => {
        if (index + 1 < bins.length) tryBin(index + 1).then(resolve, reject);
        else reject(new Error('python3 was not found, so mailer.py could not run'));
      });
      proc.on('close', (code) => {
        if (code !== 0 && /SyntaxError|invalid syntax/.test(err) && index + 1 < bins.length) {
          tryBin(index + 1).then(resolve, reject);
          return;
        }
        let parsed = null;
        try {
          parsed = JSON.parse(out);
        } catch (_) {
          parsed = null;
        }
        if (!parsed) {
          reject(new Error((err || out || `mailer.py exit ${code}`).trim().slice(0, 500)));
          return;
        }
        resolve(parsed);
      });
      proc.stdin.write(JSON.stringify(payload));
      proc.stdin.end();
    });
  return tryBin(0);
}

async function deliverMail(cfg, scenario, rows, level, pageUrl) {
  if (!cfg.configured) throw new Error('Set the from address and your email in Settings → Email');
  const payload = mailerPayload(cfg, scenario, rows, level, pageUrl);
  const result = await runMailerPy(cfg, payload);
  if (!result || !result.ok) {
    const detail = (result && result.error) || 'mailer.py could not send the message';
    throw new Error(detail);
  }
  console.log(`[email] mailer.py sent via ${result.sent_via}`);
  return { sent: [result.sent_via || 'mailer.py'], detail: result.sent_via || '' };
}

function wantsScenarioEmail(level, scenario) {
  if (level === 'critical' && scenario.email_on_critical) return true;
  if (level === 'warning' && scenario.email_on_warning) return true;
  return false;
}

function historyFrom(scenario, level, payload, channel, status, recipients, detail) {
  recordAlert({
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    category: scenario.category,
    level,
    channel,
    status,
    subject: payload.subject,
    body: payload.body_template,
    recipients,
    detail,
    value: payload.value || '',
    payload,
  });
}

async function maybeNotifyEmail(scenario, rows, pageUrl) {
  const level = evaluateScenarioThresholdLevel(scenario, rows);
  if (!wantsScenarioEmail(level, scenario)) return null;
  const cfg = publicStatus();
  if (!cfg.configured) return null;
  const last = scenario.teams_last_sent_at ? Date.parse(scenario.teams_last_sent_at) : 0;
  if (last && Date.now() - last < cfg.repeatSeconds * 1000) return { skipped: 'cooldown', level };
  const payload = mailerPayload(cfg, scenario, rows, level, pageUrl);
  payload.value = messageVars(scenario, rows, level, pageUrl).value;
  try {
    const result = await runMailerPy(cfg, payload);
    if (!result || !result.ok) {
      const detail = (result && result.error) || 'mailer.py could not send the message';
      throw new Error(detail);
    }
    db.prepare('UPDATE scenarios SET teams_last_sent_at = ? WHERE id = ?').run(new Date().toISOString(), scenario.id);
    console.log(`[email] ${scenario.name}: sent ${level} via ${result.sent_via || 'mailer.py'}`);
    historyFrom(scenario, level, payload, 'email', 'sent', cfg.mailTo, result.sent_via || 'mailer.py');
    return { level, sent: [result.sent_via || 'mailer.py'], detail: result.sent_via || '' };
  } catch (error) {
    historyFrom(scenario, level, payload, 'email', 'failed', cfg.mailTo, error.message || 'Email failed');
    throw error;
  }
}

async function sendStoredMail(saved) {
  const cfg = publicStatus();
  if (!cfg.configured) throw new Error('Set the from address and your email in Settings → Email');
  const payload = {
    ...saved,
    to: cfg.mailTo,
    cc: cfg.mailCc || '',
    bcc: cfg.mailBcc || '',
    from_addr: cfg.mailFrom,
  };
  const result = await runMailerPy(cfg, payload);
  if (!result || !result.ok) {
    throw new Error((result && result.error) || 'mailer.py could not send the message');
  }
  return { sent: [result.sent_via || 'mailer.py'], detail: result.sent_via || '' };
}

async function sendTest() {
  const cfg = publicStatus();
  const scenario = {
    name: 'Sample query',
    threshold_warning: 100,
    threshold_critical: 200,
    threshold_direction: 'above',
    unit: '',
    email_subject: cfg.subject,
    email_body: cfg.body,
  };
  return deliverMail(cfg, scenario, [{ VALUE: 120 }], 'warning', '');
}

module.exports = {
  publicStatus,
  saveConfig,
  maybeNotifyEmail,
  sendTest,
  sendStoredMail,
  mailerPayload,
  messageVars,
  fill,
  webhookOk,
  cleanWebhookUrl,
};

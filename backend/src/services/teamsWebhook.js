const dns = require('dns');
const fs = require('fs');
const https = require('https');
const path = require('path');
const { spawn } = require('child_process');
const { db } = require('../db/store');
const { publicStatus, messageVars, fill, cleanWebhookUrl, mailerPayload } = require('./emailAlert');
const { recordAlert, updateAlert } = require('./alertHistory');

function wantsWebhook(level, scenario) {
  if (level === 'critical' && scenario.webhook_on_critical) return true;
  if (level === 'warning' && scenario.webhook_on_warning) return true;
  return false;
}

const alertStateFile = path.join(__dirname, '..', '..', 'data', 'teams-alert-state.json');

function loadAlertState() {
  try {
    const data = JSON.parse(fs.readFileSync(alertStateFile, 'utf8'));
    if (!data || typeof data !== 'object' || !data.alerts || typeof data.alerts !== 'object') return { alerts: {} };
    return data;
  } catch (_) {
    return { alerts: {} };
  }
}

function saveAlertState(data) {
  const dir = path.dirname(alertStateFile);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${alertStateFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, alertStateFile);
}

function noteClear(id) {
  if (!id) return;
  const state = loadAlertState();
  const row = state.alerts[id];
  if (!row) return;
  row.clear = Number(row.clear || 0) + 1;
  if (row.clear >= 3) delete state.alerts[id];
  else state.alerts[id] = row;
  saveAlertState(state);
}

function needsSend(id, level, count) {
  if (!id) return true;
  const state = loadAlertState();
  const row = state.alerts[id] || {};
  row.clear = 0;
  row.seen = Date.now();
  const amount = Number.isFinite(count) ? count : Number(row.count) || 0;
  const fresh = !row.posted;
  const rose = row.posted && level === 'critical' && row.severity !== 'critical';
  const was = Number(row.count) || 0;
  const doubled = row.posted && was > 0 && amount >= was * 2;
  row.severity = level;
  row.count = amount;
  state.alerts[id] = row;
  saveAlertState(state);
  return fresh || rose || doubled;
}

function markPosted(alertId) {
  let alert;
  try {
    alert = db.prepare('SELECT scenario_id, level, value FROM alert_history WHERE id = ?').get(alertId);
  } catch (_) {
    return;
  }
  if (!alert || !alert.scenario_id) return;
  const state = loadAlertState();
  const row = state.alerts[alert.scenario_id] || {};
  row.posted = true;
  row.severity = String(alert.level || row.severity || '').toLowerCase();
  const amount = Number(String(alert.value || '').replace(/,/g, ''));
  if (Number.isFinite(amount)) row.count = amount;
  row.postedAt = Date.now();
  state.alerts[alert.scenario_id] = row;
  saveAlertState(state);
}

function plainTable(rows) {
  if (!rows || !rows.length) return '';
  const headers = Object.keys(rows[0]).slice(0, 6);
  const lines = [headers.join(' | ')];
  rows.slice(0, 10).forEach((row) => {
    lines.push(headers.map((name) => String(row[name] == null ? '' : row[name])).join(' | '));
  });
  if (rows.length > 10) lines.push(`… ${rows.length - 10} more rows`);
  return lines.join('\n');
}

function clip(value, limit) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 1))}…`;
}

function messageCard(title, color, blocks, pageUrl) {
  const content = {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: '1.4',
    msteams: { width: 'Full' },
    body: [
      {
        type: 'TextBlock',
        text: title,
        weight: 'Bolder',
        size: 'Medium',
        wrap: true,
        color,
      },
      ...blocks,
    ],
  };
  const link = String(pageUrl || '').trim();
  if (/^https?:\/\//i.test(link)) {
    content.actions = [{ type: 'Action.OpenUrl', title: 'Open dashboard', url: link }];
  }
  const text = clip(title, 300);
  return {
    type: 'message',
    text,
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content,
      },
    ],
  };
}

function cardBody(title, text, rows, level, scenario, pageUrl) {
  const color = level === 'critical' ? 'Attention' : level === 'ok' ? 'Good' : 'Warning';
  const head = level === 'ok' ? 'RESOLVED' : String(level || 'warning').toUpperCase();
  const name = (scenario && scenario.name) || title || 'Alert';
  const lob = (scenario && (scenario.lob || scenario.category)) || '';
  const count = rows && rows.length ? String(rows.length) : '';
  const reason = clip(text, 300);
  const action = clip(scenario && scenario.description, 300);
  const detail = [lob, count, reason].filter(Boolean).join(' · ');
  const items = [
    { type: 'TextBlock', text: `${head} · ${clip(name, 220)}`, weight: 'Bolder', wrap: true, color },
  ];
  if (detail) items.push({ type: 'TextBlock', text: clip(detail, 500), wrap: true });
  if (action) items.push({ type: 'TextBlock', text: action, wrap: true, isSubtle: true });
  const table = plainTable(rows);
  if (table) items.push({ type: 'TextBlock', text: clip(table, 300), wrap: true, fontType: 'Monospace' });
  const heading = level === 'ok' ? 'UDP Sanity · resolved' : 'UDP Sanity · 1 new alert';
  return messageCard(heading, color, [
    { type: 'TextBlock', text: level === 'ok' ? 'Resolved' : '1 new alert', wrap: true, isSubtle: true, spacing: 'None' },
    {
      type: 'Container',
      separator: true,
      spacing: 'Medium',
      items,
    },
  ], pageUrl);
}

function within(ms, work) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('dns timeout')), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function systemLookup(hostname) {
  return within(
    2500,
    new Promise((resolve, reject) => {
      dns.lookup(hostname, { family: 4 }, (err, address) => {
        if (err || !address) reject(err || new Error('no address'));
        else resolve(address);
      });
    })
  );
}

function resolve4(hostname, servers) {
  return within(
    3000,
    new Promise((resolve, reject) => {
      const resolver = new dns.Resolver();
      if (servers) resolver.setServers(servers);
      resolver.resolve4(hostname, (err, addresses) => {
        if (err || !addresses || !addresses.length) reject(err || new Error('no address'));
        else resolve(addresses[0]);
      });
    })
  );
}

function httpsJson(ip, servername, path) {
  return within(
    8000,
    new Promise((resolve, reject) => {
      const req = https.request(
        {
          host: ip,
          servername,
          port: 443,
          path,
          method: 'GET',
          headers: { Host: servername, Accept: 'application/dns-json' },
          timeout: 8000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch (err) {
              reject(err);
            }
          });
        }
      );
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('dns timeout'));
      });
      req.on('error', reject);
      req.end();
    })
  );
}

function addressFromDnsJson(json) {
  const answers = [].concat((json && json.Answer) || []);
  const match = answers.find((row) => Number(row.type) === 1 && /^\d+\.\d+\.\d+\.\d+$/.test(String(row.data || '')));
  if (!match) throw new Error('no address');
  return match.data;
}

function dohLookup(hostname) {
  const name = encodeURIComponent(hostname);
  const tries = [
    ['8.8.8.8', 'dns.google', `/resolve?name=${name}&type=A`],
    ['1.1.1.1', 'cloudflare-dns.com', `/dns-query?name=${name}&type=A`],
  ];
  let chain = Promise.reject(new Error('no address'));
  tries.forEach(([ip, servername, path]) => {
    chain = chain.catch(() => httpsJson(ip, servername, path).then(addressFromDnsJson));
  });
  return chain;
}

const hintedIps = new Map();

function publicIpv4(value) {
  const ip = String(value || '').trim();
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return '';
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.some((part) => part > 255)) return '';
  const a = parts[0];
  const b = parts[1];
  if (a === 0 || a === 10 || a === 127) return '';
  if (a === 169 && b === 254) return '';
  if (a === 172 && b >= 16 && b <= 31) return '';
  if (a === 192 && b === 168) return '';
  if (a >= 224) return '';
  return ip;
}

function rememberedIp(hostname) {
  const row = hintedIps.get(hostname);
  if (!row || row.expires < Date.now()) return '';
  return row.ip;
}

const gatewayFallback = {
  'default62b68197d09d449c8371cb98bba2b4.01.environment.api.powerplatform.com': '4.213.80.132',
};

function lookupHost(hostname, hintedIp) {
  const hinted = publicIpv4(hintedIp);
  if (hinted) {
    hintedIps.set(hostname, { ip: hinted, expires: Date.now() + 120000 });
    return Promise.resolve(hinted);
  }
  return systemLookup(hostname)
    .catch(() => resolve4(hostname, ['8.8.8.8', '1.1.1.1']))
    .catch(() => dohLookup(hostname))
    .catch(() => {
      const cached = rememberedIp(hostname) || gatewayFallback[String(hostname || '').toLowerCase()] || '';
      if (cached) return cached;
      throw new Error('no address');
    });
}

function proxyFromFile() {
  try {
    const text = fs.readFileSync(path.join(__dirname, '..', '..', 'data', 'teams-proxy'), 'utf8');
    const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part && !part.startsWith('#'));
    return line || '';
  } catch (_) {
    return '';
  }
}

const AIRTEL_PROXY = 'http://appproxy.airtel.com:4145';

function proxyFromEnv() {
  const fromEnv = String(
    process.env.https_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.http_proxy ||
    process.env.HTTP_PROXY ||
    ''
  ).trim();
  return fromEnv || proxyFromFile() || AIRTEL_PROXY;
}

function runCurl(url, body, hostname, route) {
  const args = [
    '--silent',
    '--show-error',
    '--http1.1',
    '--max-time', '25',
    '--connect-timeout', '12',
    '-X', 'POST',
    '-H', 'Content-Type: application/json',
    '--data-binary', '@-',
    '-o', process.platform === 'win32' ? 'NUL' : '/dev/null',
    '-w', '%{http_code}',
  ];
  if (route && route.proxy) args.push('-x', route.proxy);
  else args.push('--ipv4');
  if (route && route.direct) args.push('--noproxy', '*');
  if (route && route.resolve) args.push('--resolve', route.resolve);
  args.push('--url', url);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn('curl', args, { windowsHide: true });
    } catch (err) {
      reject(err);
      return;
    }
    let out = '';
    let errText = '';
    const timer = setTimeout(() => {
      child.kill();
      const error = new Error('The dashboard server could not open a connection to Teams. Outbound HTTPS from this server is blocked.');
      error.blocked = true;
      reject(error);
    }, 25000);
    child.on('error', (error) => {
      clearTimeout(timer);
      if (error && error.code === 'ENOENT') {
        const missing = new Error('no curl');
        missing.code = 'ENOENT';
        reject(missing);
        return;
      }
      reject(error);
    });
    child.stdout.on('data', (chunk) => {
      if (out.length < 20) out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      if (errText.length < 400) errText += chunk;
    });
    child.on('close', () => {
      clearTimeout(timer);
      const status = Number(String(out).trim());
      if (status >= 200 && status < 300) {
        resolve({ status });
        return;
      }
      const detail = errText.replace(url, 'the Teams address');
      if (status >= 500) {
        const error = new Error(`Teams webhook returned HTTP ${status}`);
        error.status = status;
        reject(error);
        return;
      }
      if (status === 407) {
        const error = new Error('Teams webhook proxy asked for authentication');
        error.status = 407;
        reject(error);
        return;
      }
      if (status === 403 && route && route.proxy) {
        const error = new Error('The Airtel proxy refused the Teams connection (HTTP 403).');
        error.status = 403;
        error.proxyDenied = true;
        reject(error);
        return;
      }
      if (status === 401 || status === 403) {
        const error = new Error(`Teams rejected this webhook (HTTP ${status}). Open the flow, set Who can trigger the flow to Anyone, save, then use Copy webhook link and paste that full address.`);
        error.status = status;
        reject(error);
        return;
      }
      if (!status || /timed out|Timeout|Resolving timed out|Connection timed out|exit code 28/i.test(detail)) {
        const error = new Error('The dashboard server could not open a connection to Teams. Outbound HTTPS from this server is blocked.');
        error.blocked = true;
        reject(error);
        return;
      }
      if (/Could not resolve host|Could not resolve/i.test(detail)) {
        const error = new Error(`The dashboard server cannot resolve ${hostname}.`);
        error.blocked = true;
        reject(error);
        return;
      }
      const error = new Error(status ? `Teams webhook returned HTTP ${status}` : detail || 'Teams webhook failed');
      if (status) error.status = status;
      reject(error);
    });
    if (child.stdin) {
      child.stdin.write(body);
      child.stdin.end();
    }
  });
}

function postViaCurl(url, body) {
  const parsed = new URL(url);
  const hostname = parsed.hostname;
  const proxy = String(proxyFromEnv() || '').trim();
  const routes = proxy ? [{ proxy }, { direct: true }] : [{}];
  console.log(`[teams] delivery ${proxy ? 'proxy then direct' : 'direct'}`);
  let index = 0;
  const next = (last) => {
    if (index >= routes.length) return Promise.reject(last || new Error('Teams webhook failed'));
    const route = routes[index];
    index += 1;
    return runCurl(url, body, hostname, route).catch((err) => {
      if (!err || err.code === 'ENOENT') throw err;
      const status = Number(err.status) || 0;
      if (status >= 400 && status < 500 && status !== 407 && !(err && err.proxyDenied)) throw err;
      return next(err);
    });
  };
  return next();
}

function relayEnvPath() {
  const configured = String(process.env.UDP_TEAMS_RELAY_ENV || '').trim();
  if (configured) return configured;
  return path.join(__dirname, '..', '..', '..', 'github_relay.env');
}

function cleanRelayValue(value) {
  let text = String(value || '').trim().replace(/[\u200b\ufeff]/g, '');
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

function cleanGithubToken(value) {
  let token = cleanRelayValue(value);
  if (/^bearer\s+/i.test(token)) token = token.replace(/^bearer\s+/i, '').trim();
  return token;
}

function githubTokenKind(token) {
  if (/^github_pat_[A-Za-z0-9_]{20,}$/.test(token)) return 'fine-grained';
  if (/^ghp_[A-Za-z0-9_]{20,}$/.test(token)) return 'classic';
  if (/^gho_[A-Za-z0-9_]{20,}$/.test(token)) return 'oauth';
  if (/^ghu_[A-Za-z0-9_]{20,}$/.test(token)) return 'user';
  if (/^ghs_[A-Za-z0-9_]{20,}$/.test(token)) return 'server';
  if (/^ghr_[A-Za-z0-9_]{20,}$/.test(token)) return 'refresh';
  return 'unrecognized';
}

function readRelayEnv() {
  const text = fs.readFileSync(relayEnvPath(), 'utf8').replace(/^\uFEFF/, '');
  const env = {};
  text.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const eq = trimmed.indexOf('=');
    if (eq < 1) return;
    let key = trimmed.slice(0, eq).trim();
    if (/^export\s+/i.test(key)) key = key.replace(/^export\s+/i, '').trim();
    let value = trimmed.slice(eq + 1).trim();
    if (!value.startsWith('"') && !value.startsWith("'")) value = value.replace(/\s+#.*$/, '').trim();
    env[key] = value;
  });
  return env;
}

function relayAlertName(payload, options) {
  const named = options && options.alert;
  const text = named || (payload && payload.text) || 'UDP Sanity alert';
  return String(text).replace(/[\r\n"]/g, ' ').trim().slice(0, 80) || 'UDP Sanity alert';
}

let relayAuthBlocked = false;
let relayAuthReason = '';
let relayTokenLogged = false;
let relayScratch = 0;

function tokenRejectedMessage() {
  return 'GitHub rejected the token in github_relay.env (HTTP 401). Create a fine-grained token for arifsaifi7, repository udp-teams-relay only, permission Actions: Read and write. Replace GITHUB_TOKEN, chmod 600, and restart.';
}

function blockRelayAuth(reason) {
  relayAuthBlocked = true;
  relayAuthReason = reason;
}

function logRelayTokenOnce() {
  if (relayTokenLogged) return;
  relayTokenLogged = true;
  try {
    const saved = readRelayEnv();
    const token = cleanGithubToken(saved.GITHUB_TOKEN);
    const kind = githubTokenKind(token);
    const owner = cleanRelayValue(saved.GITHUB_OWNER);
    const repo = cleanRelayValue(saved.GITHUB_REPO || 'udp-teams-relay');
    const ownerLabel = /github_pat_|ghp_|gho_|ghu_|ghs_|ghr_/.test(owner) ? 'redacted' : (owner || 'missing').slice(0, 40);
    const repoLabel = /github_pat_|ghp_|gho_|ghu_|ghs_|ghr_/.test(repo) ? 'redacted' : (repo || 'missing').slice(0, 40);
    console.log(`[teams] relay token ${kind} length ${token.length} owner ${ownerLabel} repo ${repoLabel}`);
  } catch (_) {
    console.log('[teams] relay env file missing');
  }
}

function githubSaid(body) {
  try {
    const message = String(JSON.parse(body).message || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (/^[A-Za-z0-9 .,:'()/_-]{1,120}$/.test(message)) return message;
  } catch (_) { /* response was not JSON */ }
  return '';
}

function readSmall(file) {
  try {
    return fs.readFileSync(file, 'utf8').slice(0, 500);
  } catch (_) {
    return '';
  }
}

function unlinkQuiet(file) {
  try { fs.unlinkSync(file); } catch (_) { /* already removed */ }
}

function postViaGithub(payload, options) {
  if (relayAuthBlocked) return Promise.reject(new Error(relayAuthReason || tokenRejectedMessage()));
  let saved;
  try {
    saved = readRelayEnv();
  } catch (_) {
    return Promise.reject(new Error('GitHub relay env file is missing'));
  }
  const token = cleanGithubToken(saved.GITHUB_TOKEN);
  const owner = cleanRelayValue(saved.GITHUB_OWNER);
  const repo = cleanRelayValue(saved.GITHUB_REPO || 'udp-teams-relay');
  const branch = cleanRelayValue(saved.GITHUB_BRANCH || 'main') || 'main';
  logRelayTokenOnce();
  if (!token || !owner || !repo) return Promise.reject(new Error('GitHub relay env is incomplete'));
  if (githubTokenKind(token) === 'unrecognized') {
    const reason = tokenRejectedMessage();
    blockRelayAuth(reason);
    return Promise.reject(new Error(reason));
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    return Promise.reject(new Error('GitHub relay owner or repo is invalid'));
  }
  if (!/^[A-Za-z0-9_./-]+$/.test(branch)) {
    return Promise.reject(new Error('GitHub relay branch is invalid'));
  }
  const cardB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  const body = JSON.stringify({
    ref: branch,
    inputs: { card_b64: cardB64, alert: relayAlertName(payload, options) },
  });
  const endpoint = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/udp-teams-webhook.yml/dispatches`;
  const proxy = 'http://appproxy.airtel.com:4145';
  const scratch = path.join(path.dirname(relayEnvPath()), `.github-relay-hdr-${process.pid}-${Date.now()}-${relayScratch++}`);
  const configFile = `${scratch}.cfg`;
  const bodyFile = `${scratch}.out`;
  fs.writeFileSync(configFile, `header = "Authorization: Bearer ${token}"\n`, { mode: 0o600 });
  try { fs.chmodSync(configFile, 0o600); } catch (_) { /* mode already set */ }
  const args = [
    '--config', configFile,
    '--silent',
    '--show-error',
    '--http1.1',
    '--max-time', '25',
    '--connect-timeout', '12',
    '-x', proxy,
    '-X', 'POST',
    '-H', 'Accept: application/vnd.github+json',
    '-H', 'Content-Type: application/json',
    '-H', 'X-GitHub-Api-Version: 2022-11-28',
    '-H', 'User-Agent: udp-sanity-dashboard',
    '--data-binary', '@-',
    '-o', bodyFile,
    '-w', '%{http_code}',
    '--url', endpoint,
  ];
  return new Promise((resolve, reject) => {
    let child;
    let settled = false;
    let timer;
    const cleanup = () => {
      unlinkQuiet(configFile);
      unlinkQuiet(bodyFile);
    };
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      if (error) reject(error);
      else resolve(value);
    };
    try {
      child = spawn('curl', args, {
        windowsHide: true,
        env: {
          ...process.env,
          http_proxy: proxy,
          https_proxy: proxy,
          HTTP_PROXY: proxy,
          HTTPS_PROXY: proxy,
        },
      });
    } catch (err) {
      cleanup();
      reject(err);
      return;
    }
    let out = '';
    let errText = '';
    timer = setTimeout(() => {
      child.kill();
      finish(new Error('GitHub relay timed out'));
    }, 25000);
    child.on('error', (error) => {
      if (error && error.code === 'ENOENT') {
        const missing = new Error('no curl');
        missing.code = 'ENOENT';
        finish(missing);
        return;
      }
      finish(error);
    });
    child.stdout.on('data', (chunk) => {
      if (out.length < 20) out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      if (errText.length < 300) errText += chunk;
    });
    child.on('close', () => {
      const status = Number(String(out).trim());
      const said = githubSaid(readSmall(bodyFile));
      if (said) console.log(`[teams] github relay HTTP ${status} (${said})`);
      if (status === 204) {
        finish(null, { status: 204, via: 'github' });
        return;
      }
      if (status === 401 || status === 403) {
        const reason = status === 403
          ? 'GitHub refused the dispatch (HTTP 403). The token needs Actions: Read and write on udp-teams-relay only. Update the token, chmod 600, and restart.'
          : tokenRejectedMessage();
        blockRelayAuth(reason);
        finish(new Error(reason));
        return;
      }
      const leaked = /bearer|ghp_|github_pat_/i.test(errText);
      const fallback = status
        ? `GitHub relay returned HTTP ${status}`
        : (leaked ? 'GitHub relay failed' : (String(errText).replace(/bearer\s+\S+/gi, 'bearer [redacted]').trim() || 'GitHub relay failed'));
      finish(new Error(fallback));
    });
    if (child.stdin) {
      child.stdin.write(body);
      child.stdin.end();
    }
  });
}

function relayFileReady() {
  try {
    fs.accessSync(relayEnvPath(), fs.constants.R_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function useGithubRelay() {
  return String(process.env.UDP_TEAMS_VIA_GITHUB || '').trim() !== '0';
}

console.log('[teams] relay build ready');
console.log('[teams] relay auth uses curl config');
logRelayTokenOnce();

function postWebhook(url, payload, options) {
  if (useGithubRelay()) {
    console.log('[teams] delivery github relay');
    return postViaGithub(payload, options);
  }
  const clean = cleanWebhookUrl(url);
  const body = JSON.stringify(payload);
  return postViaCurl(clean, body).catch((err) => {
    if (!err || err.code !== 'ENOENT') throw err;
    return postViaNode(clean, body, options);
  });
}

function postViaNode(url, body, options) {
  const parsed = new URL(cleanWebhookUrl(url));
  const hostname = parsed.hostname;
  const port = Number(parsed.port) || 443;
  const path = `${parsed.pathname}${parsed.search}`;
  return lookupHost(hostname, options && options.ip).then(
    (ip) =>
      new Promise((resolve, reject) => {
        const req = https.request(
          {
            host: ip,
            servername: hostname,
            port,
            path,
            method: 'POST',
            family: 4,
            headers: {
              Host: hostname,
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body),
            },
            timeout: 20000,
          },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const status = res.statusCode || 0;
          if (status >= 200 && status < 300) {
            resolve({ status });
            return;
          }
          if (status === 401 || status === 403) {
            reject(new Error(`Teams rejected this webhook (HTTP ${status}). Open the flow, set Who can trigger the flow to Anyone, save, then use Copy webhook link and paste that full address.`));
            return;
          }
          reject(new Error(`Teams webhook returned HTTP ${status}`));
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Teams webhook timed out'));
    });
        req.on('error', (err) => {
          const message = String(err && err.message ? err.message : err);
          if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH/.test(message)) {
            reject(new Error(`The dashboard server cannot reach ${hostname}. Outbound HTTPS to Teams is blocked on this machine.`));
            return;
          }
          reject(new Error(message || 'Teams webhook failed'));
        });
        req.write(body);
        req.end();
      }),
    () => {
      throw new Error(`The dashboard server cannot resolve ${hostname}.`);
    }
  );
}

async function deliverWebhook(cfg, scenario, rows, level, pageUrl, options) {
  if (!cfg.webhookConfigured) throw new Error('Paste the Teams webhook URL in Settings → Email');
  const vars = messageVars(scenario, rows, level, pageUrl);
  const title = fill(scenario.webhook_subject || scenario.email_subject || cfg.subject, vars);
  const text = fill(scenario.webhook_body || scenario.email_body || cfg.body, vars);
  await postWebhook(cfg.webhookUrl, cardBody(title, text, rows, level, scenario, pageUrl), options);
  return { sent: true, chat: cfg.webhookChat || '' };
}

async function maybeNotifyWebhook(scenario, rows, pageUrl) {
  const { evaluateScenarioThresholdLevel } = require('./thresholdLevel');
  const level = evaluateScenarioThresholdLevel(scenario, rows);
  if (!wantsWebhook(level, scenario)) {
    noteClear(scenario && scenario.id);
    return null;
  }
  const cfg = publicStatus();
  if (!cfg.webhookConfigured) return null;
  const last = scenario.webhook_last_sent_at ? Date.parse(scenario.webhook_last_sent_at) : 0;
  if (last && Date.now() - last < cfg.repeatSeconds * 1000) return { skipped: 'cooldown', level };
  const vars = messageVars(scenario, rows, level, pageUrl);
  const count = Number(String(vars.value || '').replace(/,/g, ''));
  if (!needsSend(scenario && scenario.id, level, count)) return { skipped: 'already-sent', level };
  const title = fill(scenario.webhook_subject || scenario.email_subject || cfg.subject, vars);
  const text = fill(scenario.webhook_body || scenario.email_body || cfg.body, vars);
  const card = cardBody(title, text, rows, level, scenario, pageUrl);
  const payload = mailerPayload(cfg, scenario, rows, level, pageUrl);
  payload.subject = title;
  payload.body_template = text;
  payload.value = vars.value;
  payload.card = card;
  const alertId = recordAlert({
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    category: scenario.category,
    level,
    channel: 'webhook',
    status: 'queued',
    subject: title,
    body: text,
    recipients: cfg.webhookChat || 'Teams',
    detail: 'Queued. The dashboard server will post this to Teams.',
    value: vars.value,
    payload,
  });
  queueOutbox(alertId, card);
  db.prepare('UPDATE scenarios SET webhook_last_sent_at = ? WHERE id = ?').run(new Date().toISOString(), scenario.id);
  console.log(`[teams] ${scenario.name}: queued ${level} for server send`);
  setImmediate(() => {
    pumpQueued().catch((err) => console.log(`[teams] pump error: ${safeDetail(err)}`));
  });
  return { level, queued: true, chat: cfg.webhookChat || '' };
}

async function sendTest(options) {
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
  return deliverWebhook(cfg, scenario, [{ VALUE: 120 }], 'warning', '', options || {});
}

const JOB_KEY = 'webhook_test_job';

function loadJob() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(JOB_KEY);
  if (!row || !row.value) return null;
  try {
    return JSON.parse(row.value);
  } catch (_) {
    return null;
  }
}

function saveJob(job) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(JOB_KEY, JSON.stringify(job));
}

function publicJob(job) {
  if (!job) return { state: 'idle', httpStatus: null, message: '', chat: '', updatedAt: '' };
  const age = Date.now() - Date.parse(job.updatedAt || job.requestedAt || 0);
  const waiting = job.state === 'queued' || job.state === 'sending';
  if (waiting && Number.isFinite(age) && age > 90000) {
    return {
      state: 'failed',
      httpStatus: null,
      message: 'The background sender on this PC did not pick up the test.',
      chat: job.chat || '',
      updatedAt: job.updatedAt || '',
    };
  }
  return {
    state: job.state || 'idle',
    httpStatus: job.httpStatus || null,
    message: job.message || '',
    chat: job.chat || '',
    updatedAt: job.updatedAt || '',
  };
}

function clickTime(iso) {
  const parsed = iso ? new Date(iso) : new Date();
  const value = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  return value.toLocaleString('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).replace(',', '');
}

function testCard(cfg, when) {
  return messageCard('UDP Sanity · webhook test', 'Good', [
    {
      type: 'Container',
      items: [
        { type: 'TextBlock', text: 'Test alert. Nothing is wrong.', weight: 'Bolder', wrap: true, color: 'Good' },
        {
          type: 'FactSet',
          facts: [
            { title: 'Sent at', value: when || clickTime() },
            { title: 'Sent by', value: 'UDP Sanity' },
          ],
        },
      ],
    },
  ], '');
}

async function queueWebhookTest() {
  const cfg = publicStatus();
  if (!cfg.webhookConfigured) throw new Error('Paste the Teams webhook URL first');
  const now = new Date().toISOString();
  const job = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    state: 'sending',
    httpStatus: null,
    message: 'Posting the test card to the chat.',
    chat: cfg.webhookChat || '',
    requestedAt: now,
    updatedAt: now,
  };
  saveJob(job);
  try {
    const result = await postWebhook(cfg.webhookUrl, testCard(cfg, clickTime(now)));
    job.state = 'accepted';
    job.httpStatus = result.status;
    job.message = result && result.via === 'github'
      ? 'GitHub accepted the card (HTTP 204). It posts into UDP ALERT GROUP from the relay run.'
      : `Teams accepted the test (HTTP ${result.status}).${job.chat ? ` Check ${job.chat}.` : ' Check the chat.'}`;
    job.updatedAt = new Date().toISOString();
    saveJob(job);
    console.log(`[teams-test] accepted HTTP ${result.status}`);
    return publicJob(job);
  } catch (err) {
    const message = safeDetail(err);
    const blocked = !!(err && err.blocked) || /could not open a connection|Outbound HTTPS|blocked|cannot reach|cannot resolve/i.test(message);
    job.state = blocked ? 'queued' : 'failed';
    job.httpStatus = Number(err && err.status) || null;
    job.message = blocked
      ? 'This server cannot open a direct connection to Teams. Add github_relay.env (chmod 600) with the GitHub token, deploy the relay build, and restart.'
      : message;
    job.updatedAt = new Date().toISOString();
    saveJob(job);
    console.log(`[teams-test] ${job.state}`);
    return publicJob(job);
  }
}

function queueOutbox(alertId, card) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE webhook_outbox SET state = 'failed', detail = 'Replaced by a newer send.', updated_at = ?
     WHERE alert_id = ? AND state IN ('queued', 'sending')`
  ).run(now, alertId);
  db.prepare(
    `INSERT INTO webhook_outbox (id, alert_id, card, state, detail, created_at, updated_at)
     VALUES (?, ?, ?, 'queued', '', ?, ?)`
  ).run(id, alertId, JSON.stringify(card), now, now);
  return id;
}

function claimOutbox() {
  const stale = new Date(Date.now() - 60000).toISOString();
  const row = db.prepare(
    `SELECT * FROM webhook_outbox
     WHERE state = 'queued' OR (state = 'sending' AND updated_at < ?)
     ORDER BY created_at ASC LIMIT 1`
  ).get(stale);
  if (!row) return null;
  const cfg = publicStatus();
  const now = new Date().toISOString();
  if (!cfg.webhookConfigured) {
    db.prepare(`UPDATE webhook_outbox SET state = 'failed', detail = ?, updated_at = ? WHERE id = ?`).run(
      'Paste the Teams webhook URL first',
      now,
      row.id
    );
    updateAlert(row.alert_id, 'failed', 'Paste the Teams webhook URL first');
    return null;
  }
  let card = {};
  try {
    card = JSON.parse(row.card || '{}');
  } catch (_) {
    card = {};
  }
  db.prepare(`UPDATE webhook_outbox SET state = 'sending', updated_at = ? WHERE id = ?`).run(now, row.id);
  updateAlert(row.alert_id, 'sending', 'Sending in the background from this PC.');
  return { id: row.id, url: cfg.webhookUrl, body: card };
}

function finishOutbox(body) {
  if (!body || !body.id) return false;
  const row = db.prepare('SELECT * FROM webhook_outbox WHERE id = ?').get(body.id);
  if (!row) return false;
  const status = Number(body.status) || 0;
  const ok = !!body.ok && status >= 200 && status < 300;
  const detail = ok
    ? `Teams accepted the alert (HTTP ${status}).`
    : String(body.error || (status ? `Teams returned HTTP ${status}` : 'The background sender could not reach Teams'))
        .replace(/https:\/\/\S+/gi, 'the Teams address')
        .replace(/sig=[^&\s]+/gi, 'sig=[redacted]')
        .slice(0, 300);
  const now = new Date().toISOString();
  db.prepare(`UPDATE webhook_outbox SET state = ?, detail = ?, updated_at = ? WHERE id = ?`).run(
    ok ? 'sent' : 'failed',
    detail,
    now,
    row.id
  );
  if (ok) markPosted(row.alert_id);
  updateAlert(row.alert_id, ok ? 'sent' : 'failed', detail);
  console.log(`[teams] background alert ${ok ? 'sent' : 'failed'}${status ? ` HTTP ${status}` : ''}`);
  return true;
}

function retryAlertDelivery(row) {
  const cfg = publicStatus();
  if (!cfg.webhookConfigured) throw new Error('Paste the Teams webhook URL in Settings → Email');
  let saved = {};
  try {
    saved = row.payload ? JSON.parse(row.payload) : {};
  } catch (_) {
    saved = {};
  }
  const scenario = row.scenario_id
    ? db.prepare('SELECT * FROM scenarios WHERE id = ?').get(row.scenario_id)
    : null;
  let card = saved.card;
  if (scenario) {
    const levelName = String(row.level || '').toLowerCase();
    const vars = {
      query: scenario.name || row.scenario_name || '',
      name: scenario.name || row.scenario_name || '',
      level: String(row.level || '').toUpperCase(),
      severity: levelName === 'critical' ? 'critical' : levelName === 'warning' ? 'medium' : 'low',
      value: row.value || saved.value || '',
      unit: scenario.unit ? ` ${scenario.unit}` : '',
      warning: scenario.threshold_warning == null ? '' : String(scenario.threshold_warning),
      critical: scenario.threshold_critical == null ? '' : String(scenario.threshold_critical),
      direction: scenario.threshold_direction === 'below' ? 'below' : 'above',
      summary: '',
      url: '',
      count: '',
      timestamp: new Date().toLocaleString('en-GB', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).replace(',', ''),
    };
    vars.date = vars.timestamp;
    const title = fill(scenario.webhook_subject || scenario.email_subject || cfg.subject, vars);
    const text = fill(scenario.webhook_body || scenario.email_body || cfg.body, vars);
    card = cardBody(title, text, null, row.level, scenario, '');
  }
  if (!card) {
    card = cardBody(
      saved.subject || row.subject || 'UDP Sanity alert',
      saved.body_template || row.body || '',
      null,
      row.level,
      null,
      ''
    );
  }
  updateAlert(row.id, 'queued', 'Queued again. The dashboard server will post this template.');
  queueOutbox(row.id, card);
  setImmediate(() => {
    pumpQueued().catch((err) => console.log(`[teams] pump error: ${safeDetail(err)}`));
  });
  return { ok: true, state: 'queued' };
}

function claimWebhookTest() {
  const alert = claimOutbox();
  if (alert && alert.id) return alert;
  const job = loadJob();
  if (!job || (job.state !== 'queued' && job.state !== 'sending')) return { empty: true };
  if (job.state === 'sending' && Date.now() - Date.parse(job.updatedAt || 0) < 20000) return { empty: true };
  const cfg = publicStatus();
  if (!cfg.webhookConfigured) {
    job.state = 'failed';
    job.message = 'Paste the Teams webhook URL first';
    job.updatedAt = new Date().toISOString();
    saveJob(job);
    return { empty: true };
  }
  job.state = 'sending';
  job.message = 'Sending in the background from this PC.';
  job.updatedAt = new Date().toISOString();
  saveJob(job);
  return { id: job.id, url: cfg.webhookUrl, body: testCard(cfg, clickTime(job.requestedAt)) };
}

function finishWebhookTest(body) {
  if (finishOutbox(body)) return { ok: true };
  const job = loadJob();
  if (!job || !body || body.id !== job.id) return publicJob(job);
  const status = Number(body.status) || 0;
  const ok = !!body.ok && status >= 200 && status < 300;
  job.httpStatus = status || null;
  job.updatedAt = new Date().toISOString();
  if (ok) {
    job.state = 'accepted';
    job.message = `Teams accepted the test (HTTP ${status}).${job.chat ? ` Check ${job.chat}.` : ' Check the chat.'}`;
  } else if (status === 401 || status === 403) {
    job.state = 'rejected';
    job.message = `Teams rejected the webhook (HTTP ${status}). Set Who can trigger the flow to Anyone, then paste the address from Copy webhook link.`;
  } else {
    job.state = 'failed';
    job.message = String(body.error || (status ? `Teams returned HTTP ${status}` : 'The background sender could not reach Teams'))
      .replace(/https:\/\/\S+/gi, 'the Teams address')
      .replace(/sig=[^&\s]+/gi, 'sig=[redacted]')
      .slice(0, 300);
  }
  saveJob(job);
  console.log(`[teams-test] ${job.state}${status ? ` HTTP ${status}` : ''}`);
  return publicJob(job);
}

function safeDetail(err) {
  return String(err && err.message ? err.message : err || 'Teams post failed')
    .replace(/https:\/\/\S+/gi, 'the Teams address')
    .replace(/sig=[^&\s]+/gi, 'sig=[redacted]')
    .slice(0, 300);
}

function takeServerJob() {
  const retryAfter = new Date(Date.now() - 45000).toISOString();
  const staleSend = new Date(Date.now() - 60000).toISOString();
  const row = db.prepare(
    `SELECT * FROM webhook_outbox
     WHERE (state = 'queued' AND (detail = '' OR detail IS NULL OR updated_at < ?))
        OR (state = 'sending' AND updated_at < ?)
     ORDER BY created_at ASC LIMIT 1`
  ).get(retryAfter, staleSend);
  const cfg = publicStatus();
  if (row) {
    const now = new Date().toISOString();
    if (!cfg.webhookConfigured) {
      db.prepare(`UPDATE webhook_outbox SET state = 'failed', detail = ?, updated_at = ? WHERE id = ?`).run(
        'Paste the Teams webhook URL first',
        now,
        row.id
      );
      updateAlert(row.alert_id, 'failed', 'Paste the Teams webhook URL first');
      return null;
    }
    let card = {};
    try {
      card = JSON.parse(row.card || '{}');
    } catch (_) {
      card = {};
    }
    db.prepare(`UPDATE webhook_outbox SET state = 'sending', updated_at = ? WHERE id = ?`).run(now, row.id);
    updateAlert(row.alert_id, 'sending', 'Sending from the dashboard server.');
    return { kind: 'alert', id: row.id, alertId: row.alert_id, url: cfg.webhookUrl, body: card };
  }
  return null;
}

function failOpenRelayJobs(message) {
  const now = new Date().toISOString();
  const rows = db.prepare(
    `SELECT id, alert_id FROM webhook_outbox WHERE state IN ('queued', 'sending')`
  ).all();
  rows.forEach((row) => {
    db.prepare(`UPDATE webhook_outbox SET state = 'failed', detail = ?, updated_at = ? WHERE id = ?`).run(message, now, row.id);
    updateAlert(row.alert_id, 'failed', message);
  });
  if (rows.length) console.log(`[teams] github auth failed; stopped ${rows.length} queued alert(s)`);
}

let pumping = false;

async function pumpQueued() {
  if (pumping) return;
  pumping = true;
  try {
    const job = takeServerJob();
    if (!job) return;
    try {
      const result = await postWebhook(job.url, job.body);
      const done = { id: job.id, ok: true, status: result.status };
      if (job.kind === 'test') finishWebhookTest(done);
      else finishOutbox(done);
    } catch (err) {
      const message = safeDetail(err);
      const stillOurs = db.prepare('SELECT state FROM webhook_outbox WHERE id = ?').get(job.id);
      if (job.kind === 'alert' && (!stillOurs || stillOurs.state !== 'sending')) return;
      const rejected = /HTTP 401|HTTP 403/.test(message);
      if (rejected) {
        failOpenRelayJobs(message);
        return;
      }
      const now = new Date().toISOString();
      db.prepare(`UPDATE webhook_outbox SET state = 'queued', detail = ?, updated_at = ? WHERE id = ?`).run(
        message,
        now,
        job.id
      );
      updateAlert(job.alertId, 'queued', message);
      console.log(`[teams] server post failed, retrying shortly: ${message}`);
    }
  } catch (err) {
    console.log(`[teams] pump error: ${safeDetail(err)}`);
  } finally {
    pumping = false;
  }
}

module.exports = {
  maybeNotifyWebhook,
  sendTest,
  queueWebhookTest,
  claimWebhookTest,
  finishWebhookTest,
  retryAlertDelivery,
  publicJob,
  loadJob,
  pumpQueued,
};

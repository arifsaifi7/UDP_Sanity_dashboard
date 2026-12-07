const http = require('http');
const https = require('https');
const { db } = require('../db/store');

const SETTINGS_KEY = 'solace_portal';
const WATCH_KEY = 'solace_queues';

const DEFAULT_WATCH = {
  vpn: 'commhubVPN',
  queues: [
    {
      name: 'CLMNrtReqBilSolValSuccQ',
      label: 'Non Instant KCI Request',
      group: 'Non Instant KCI Request',
      lob: 'Common (Mobility + Telemedia)',
      tone: '',
      oldGroup: 'Request Queue',
    },
    {
      name: 'CLMNrtReqBilThortldSolValSuccQ',
      label: 'Instant KCI Request',
      group: 'Instant KCI Request',
      lob: 'Common (Mobility + Telemedia)',
      tone: '',
      oldGroup: 'Request Queue',
    },
    {
      name: 'FX6_ClmNonInstantMOBQ',
      label: 'Mobility Queue',
      group: 'Non Instant KCI Response',
      lob: 'Mobility',
      tone: 'lilac',
      oldGroup: 'NON Instant KCI Response',
    },
    {
      name: 'FX6_ClmInstantMOBQ',
      label: 'Mobility Queue',
      group: 'Instant KCI Response',
      lob: 'Mobility',
      tone: 'peach',
      oldGroup: 'Instant KCI Response',
    },
    {
      name: 'FX6_ClmNonInstantTMQ',
      label: 'Telemedia Queue',
      group: 'Non Instant KCI Response',
      lob: 'Telemedia',
      tone: 'lilac',
      oldGroup: 'NON Instant KCI Response',
    },
    {
      name: 'FX6_ClmInstantTMQ',
      label: 'Telemedia Queue',
      group: 'Instant KCI Response',
      lob: 'Telemedia',
      tone: 'peach',
      oldGroup: 'Instant KCI Response',
    },
    {
      name: 'BbNrtReqUdpSmsSol02Q',
      label: 'UDP request',
      group: 'UDP request',
      lob: 'UDP',
      tone: 'lilac',
      oldGroup: 'UDP',
    },
    {
      name: 'BbNrtResDuSmsSolQ',
      label: 'UDP response',
      group: 'UDP response',
      lob: 'UDP',
      tone: 'peach',
      oldGroup: 'UDP',
    },
  ],
};

const TONES = new Set(['', 'lilac', 'peach']);

function sheetPreset(name) {
  return DEFAULT_WATCH.queues.find((item) => item.name === name) || null;
}

function decorateQueue(item, fallbackVpn) {
  const preset = sheetPreset(item.name);
  let group = item.group;
  let lob = item.lob;
  const givenTone = TONES.has(item.tone) ? item.tone : '';
  let tone = item.toneSet ? givenTone : givenTone || (preset ? preset.tone : '');
  let label = item.label;
  if (preset) {
    if (!lob) lob = preset.lob;
    if (!label) label = preset.label;
    if (!group || group === preset.oldGroup) group = preset.group;
  }
  const vpn = String(item.vpn || fallbackVpn || DEFAULT_WATCH.vpn).trim() || DEFAULT_WATCH.vpn;
  return { name: item.name, label, group, lob, tone, vpn };
}

const SHEET_QUEUES = [
  { name: 'prepaidFnFntSrCreationQ', label: 'prepaidFnFntSrCreationT', group: 'prepaidFnFntSrCreationT', lob: 'Prepaid Dunning', vpn: 'PrepaidDunningVPN' },
  { name: 'prepaidFnFntNotificationReqQ', label: 'prepaidFnFntNotificationReqT', group: 'prepaidFnFntNotificationReqT', lob: 'Prepaid Dunning', vpn: 'PrepaidDunningVPN' },
  { name: 'prepaidFnFntDisconnectionQ', label: 'prepaidFnFntDisconnectionT', group: 'prepaidFnFntDisconnectionT', lob: 'Prepaid Dunning', vpn: 'PrepaidDunningVPN' },
  { name: 'prepaidFnFntSrClosureQ', label: 'prepaidFnFntSrClosureT', group: 'prepaidFnFntSrClosureT', lob: 'Prepaid Dunning', vpn: 'PrepaidDunningVPN' },
  { name: 'prepaidFnFntProfileClosureQ', label: 'prepaidFnFntProfileClosureT', group: 'prepaidFnFntProfileClosureT', lob: 'Prepaid Dunning', vpn: 'PrepaidDunningVPN' },
  { name: 'prepaidFnFntRetryQ', label: 'prepaidFnFntRetryT', group: 'prepaidFnFntRetryT', lob: 'Prepaid Dunning', vpn: 'PrepaidDunningVPN' },
  { name: 'fnFntDunningProfileCreationQ', label: 'airtel/ucm/FNFNTT', group: 'airtel/ucm/FNFNTT', lob: 'DM', vpn: 'dmVPN' },
  { name: 'prepaidFnFntClmNotificationResQ', label: 'BbNrtResDuSmsSolT', group: 'BbNrtResDuSmsSolT', lob: 'Common', vpn: 'commhubVPN' },
  { name: 'prepaidcaseudpQueue', label: 'prepaidcaseudpTopic', group: 'prepaidcaseudpTopic', lob: 'Case', vpn: 'caseVPN' },
  { name: 'fnFntComOrderMilestoneQ', label: 'OrderMilestoneT', group: 'OrderMilestoneT', lob: 'Ecom', vpn: 'ecomVPN' },
  { name: 'fnFntDunningProfileAcknowledgementQ', label: 'fnFntDunningProfileAcknowledgementT', group: 'fnFntDunningProfileAcknowledgementT', lob: 'Prepaid Dunning', vpn: 'PrepaidDunningVPN' },
];

function cleanWatch(input) {
  const source = input && typeof input === 'object' ? input : {};
  const vpn = String(source.vpn || DEFAULT_WATCH.vpn).trim() || DEFAULT_WATCH.vpn;
  const raw = Array.isArray(source.queues) ? source.queues : [];
  const queues = [];
  for (const item of raw) {
    const name = String((item && item.name) || '').trim();
    if (!name) continue;
    queues.push(
      decorateQueue(
        {
          name,
          label: String((item && item.label) || '').trim(),
          group: String((item && item.group) || '').trim(),
          lob: String((item && item.lob) || '').trim(),
          tone: String((item && item.tone) || '').trim(),
          toneSet: !!(item && Object.prototype.hasOwnProperty.call(item, 'tone')),
          vpn: String((item && item.vpn) || '').trim(),
        },
        vpn
      )
    );
    if (queues.length >= 200) break;
  }
  const ready = queues.length ? queues : DEFAULT_WATCH.queues.map((item) => decorateQueue(item, vpn));
  const defaults = DEFAULT_WATCH.queues.map((item) => item.name);
  const sameSet = ready.length === defaults.length && defaults.every((name) => ready.some((item) => item.name === name));
  const ordered = sameSet ? defaults.map((name) => ready.find((item) => item.name === name)) : ready;
  return { vpn, multiVpn: !!source.multiVpn, queues: ordered };
}

function withSheetQueues(watch) {
  if (watch.multiVpn) return watch;
  const names = new Set(watch.queues.map((item) => item.name));
  const queues = watch.queues.slice();
  for (const item of SHEET_QUEUES) {
    if (names.has(item.name)) continue;
    queues.push(decorateQueue(item, item.vpn));
  }
  return { vpn: watch.vpn, multiVpn: true, queues };
}

function watchConfig() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(WATCH_KEY);
  let parsed = DEFAULT_WATCH;
  if (row && row.value) {
    try {
      parsed = JSON.parse(row.value);
    } catch (err) {
      parsed = DEFAULT_WATCH;
    }
  }
  const next = withSheetQueues(cleanWatch(parsed));
  if (!parsed.multiVpn) {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(WATCH_KEY, JSON.stringify(next));
  }
  return next;
}

function saveWatchConfig(input) {
  const next = cleanWatch(input);
  next.multiVpn = true;
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(WATCH_KEY, JSON.stringify(next));
  cache = { at: 0, ok: false, data: null, error: '' };
  return next;
}

function portalConfig() {
  const defaults = {
    url: process.env.SOLACE_MANAGER_URL || 'http://10.5.151.135/#/login',
    username: process.env.SOLACE_USER || 'monitor',
    password: process.env.SOLACE_PASSWORD || '',
  };
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTINGS_KEY);
  if (!row || !row.value) return defaults;
  try {
    const saved = JSON.parse(row.value);
    return {
      url: String(saved.url || defaults.url).trim() || defaults.url,
      username: String(saved.username || defaults.username).trim() || defaults.username,
      password: saved.password != null && String(saved.password) !== '' ? String(saved.password) : defaults.password,
    };
  } catch (err) {
    return defaults;
  }
}

function savePortalConfig(input) {
  const current = portalConfig();
  const next = {
    url: String((input && input.url) || current.url).trim() || current.url,
    username: String((input && input.username) || current.username).trim() || current.username,
    password:
      input && input.password != null && String(input.password) !== ''
        ? String(input.password)
        : current.password,
  };
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

function clearSession() {
  session = null;
  signing = null;
  cache = { at: 0, ok: false, data: cache.data, error: '' };
  inflight = null;
}

const CACHE_MS = 30_000;
const FAIL_CACHE_MS = 15_000;
const SNAPSHOT_KEY = 'solace_snapshot';
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 8 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 8 });

let cache = { at: 0, ok: false, data: null, error: '' };
let inflight = null;
let session = null;
let signing = null;

function managerOrigin(raw) {
  const cleaned = String(raw || '').replace(/#.*$/, '').trim() || 'http://10.5.151.135/';
  const withProto = /^https?:\/\//i.test(cleaned) ? cleaned : `http://${cleaned}`;
  const url = new URL(withProto);
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return {
    protocol: url.protocol,
    hostname: url.hostname,
    port,
    label: `${url.protocol}//${url.hostname}${port === '80' || port === '443' ? '' : `:${port}`}`,
  };
}

function basicAuth(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

function cookieHeader(cookies) {
  return (cookies || []).map((item) => String(item).split(';')[0]).filter(Boolean).join('; ');
}

function rawRequest(target, { method, path, headers, body, timeout }) {
  return new Promise((resolve, reject) => {
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: Number(target.port),
        method: method || 'GET',
        path,
        headers: headers || {},
        timeout: timeout || 8000,
        agent: target.protocol === 'https:' ? httpsAgent : httpAgent,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            text: Buffer.concat(chunks).toString('utf8'),
            cookies: res.headers['set-cookie'] || [],
          });
        });
      }
    );
    req.on('error', (err) => {
      if (err.code === 'ECONNREFUSED') {
        reject(new Error(`Nothing is listening on ${target.label}.`));
        return;
      }
      reject(err);
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timed out connecting to ${target.label}`));
    });
    if (body) req.write(body);
    req.end();
  });
}

function asSemp(json) {
  if (!json) return { data: [] };
  if (Array.isArray(json)) return { data: json };
  if (Array.isArray(json.data)) return json;
  for (const key of ['msgVpns', 'queues', 'items', 'result']) {
    if (Array.isArray(json[key])) return { data: json[key], meta: json.meta };
  }
  return { data: [], meta: json.meta };
}

async function postJson(target, path, payload, extraHeaders, timeout) {
  const body = JSON.stringify(payload);
  return rawRequest(target, {
    method: 'POST',
    path,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Content-Length': Buffer.byteLength(body),
      ...(extraHeaders || {}),
    },
    body,
    timeout,
  });
}

async function signIn(config) {
  const target = managerOrigin(config.url);
  const basic = basicAuth(config.username, config.password);
  const headers = { Authorization: basic, Accept: 'application/json' };
  const about = await rawRequest(target, {
    method: 'GET',
    path: '/SEMP/v2/monitor/about/api',
    headers,
  });
  if (about.status >= 200 && about.status < 300 && parseJson(about.text)) {
    return { target, headers, prefix: '/SEMP/v2/monitor' };
  }

  let token = '';
  let cookie = cookieHeader(about.cookies);
  const payload = { username: config.username, password: config.password };
  const loginPaths = ['/api/v2/auth/login', '/api/auth/login', '/api/tokens', '/api/login'];
  const attempts = await Promise.all(
    loginPaths.map((path) => postJson(target, path, payload, { Authorization: basic }, 5000).catch(() => null))
  );
  for (const res of attempts) {
    if (!res) continue;
    cookie = cookieHeader(res.cookies) || cookie;
    const parsed = parseJson(res.text) || {};
    token = parsed.access_token || parsed.accessToken || parsed.token || parsed.id_token || token;
    if (res.status >= 200 && res.status < 300 && (token || cookie)) break;
  }

  if (!token) {
    const form = `grant_type=password&username=${encodeURIComponent(config.username)}&password=${encodeURIComponent(config.password)}`;
    const res = await rawRequest(target, {
      method: 'POST',
      path: '/oauth/token',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        Authorization: basic,
        'Content-Length': Buffer.byteLength(form),
      },
      body: form,
    });
    const parsed = parseJson(res.text) || {};
    token = parsed.access_token || parsed.accessToken || token;
    cookie = cookieHeader(res.cookies) || cookie;
  }

  const authed = { Accept: 'application/json' };
  if (token) authed.Authorization = `Bearer ${token}`;
  else if (cookie) authed.Cookie = cookie;
  else authed.Authorization = basic;

  const probes = [
    ['/SEMP/v2/monitor', '/msgVpns?count=1'],
    ['/semp/v2/monitor', '/msgVpns?count=1'],
    ['/api/v2/monitor', '/msgVpns?count=1'],
    ['/api', '/msgVpns?count=1'],
  ];
  const found = await Promise.all(
    probes.map(async ([prefix, path]) => {
      try {
        const res = await rawRequest(target, {
          method: 'GET',
          path: `${prefix}${path}`,
          headers: authed,
          timeout: 5000,
        });
        const json = parseJson(res.text);
        if (res.status >= 200 && res.status < 300 && json) return { target, headers: authed, prefix };
      } catch (err) {
        return null;
      }
      return null;
    })
  );
  const match = found.find(Boolean);
  if (match) return match;
  throw new Error(`Could not sign in to ${target.label} (HTTP ${about.status || 'no response'}).`);
}

async function ensureSession() {
  if (session) return session;
  if (!signing) {
    signing = signIn(portalConfig())
      .then((next) => {
        session = next;
        return next;
      })
      .finally(() => {
        signing = null;
      });
  }
  return signing;
}

async function sempGet(pathAndQuery) {
  await ensureSession();
  const res = await rawRequest(session.target, {
    method: 'GET',
    path: `${session.prefix}${pathAndQuery}`,
    headers: session.headers,
  });
  if (res.status === 401 || res.status === 403) {
    session = null;
    throw new Error(`Solace rejected the monitor login (HTTP ${res.status}).`);
  }
  const json = parseJson(res.text);
  if (!json) {
    throw new Error(`Solace at ${session.target.label} did not return queue data (HTTP ${res.status}).`);
  }
  return asSemp(json);
}

async function listPaged(path, limit) {
  const rows = [];
  let cursor = '';
  while (rows.length < limit) {
    const query = cursor
      ? `?count=100&cursor=${encodeURIComponent(cursor)}`
      : '?count=100';
    const body = await sempGet(`${path}${query}`);
    const page = Array.isArray(body && body.data) ? body.data : [];
    rows.push(...page);
    const next = body && body.meta && body.meta.paging && body.meta.paging.cursorQuery;
    const match = next && /(?:^|[?&])cursor=([^&]+)/.exec(String(next));
    if (!match || !page.length) break;
    const decoded = decodeURIComponent(match[1]);
    if (decoded === cursor) break;
    cursor = decoded;
  }
  return rows.slice(0, limit);
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function exactNumber(source, keys) {
  if (!source || typeof source !== 'object') return null;
  for (const key of keys) {
    if (source[key] == null || source[key] === '') continue;
    const n = Number(source[key]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function quotaPct(usedBytes, quotaMb) {
  if (usedBytes == null || quotaMb == null) return null;
  const used = num(usedBytes);
  let quota = num(quotaMb);
  if (quota > 10000000) quota = quota / (1024 * 1024);
  const quotaBytes = quota * 1024 * 1024;
  return quotaBytes > 0 ? (used / quotaBytes) * 100 : 0;
}

function spoolStats(queue) {
  const usedBytes = exactNumber(queue, ['msgSpoolUsage', 'currentMsgSpoolUsage']);
  let quotaMb = exactNumber(queue, ['maxMsgSpoolUsage']);
  if (quotaMb != null && quotaMb > 10000000) quotaMb = quotaMb / (1024 * 1024);
  const pct = quotaPct(usedBytes, quotaMb);
  const peakBytes = exactNumber(queue, [
    'msgSpoolUsagePeak',
    'highestMsgSpoolUsage',
    'maxMsgSpoolUsagePeak',
    'spoolUsagePeak',
    'msgSpoolPeakUsage',
  ]);
  return { usedBytes, quotaMb, pct, peakBytes };
}

function shortName(name) {
  const text = String(name || '');
  if (/butterfly/i.test(text)) return 'BTFLY';
  if (/humming/i.test(text)) return 'HB';
  const letters = text.replace(/[^A-Za-z]/g, '');
  return (letters || text).slice(0, 6).toUpperCase();
}

function vpnState(vpn) {
  const raw = [vpn.replicationActiveState, vpn.redundancyStatus, vpn.operationalState, vpn.localStatus]
    .find((value) => typeof value === 'string' && value.trim());
  if (raw) return String(raw).toLowerCase();
  return vpn.enabled === false ? 'down' : 'up';
}

function firstNumber(queue, keys) {
  for (const key of keys) {
    if (queue[key] != null && queue[key] !== '') return num(queue[key]);
  }
  return null;
}

function describeQueue(queue, live = {}) {
  const ingressOn = queue.ingressEnabled !== false;
  const egressOn = queue.egressEnabled !== false;
  const spool = spoolStats(queue);
  let health = 'healthy';
  let note = '';
  if (!ingressOn || !egressOn) {
    health = 'warning';
    note = 'Ingress or egress disabled';
  } else if (spool.pct != null && spool.pct >= 80) {
    health = 'warning';
    note = 'Spool is high';
  }
  const consumers = live.consumers != null ? live.consumers : firstNumber(queue, ['bindCount', 'consumerCount']);
  const messages = live.messages != null ? live.messages : firstNumber(queue, ['numMessagesSpooled']);
  const inMsg = firstNumber(queue, ['rxMsgRate', 'averageRxMsgRate']);
  const outMsg = firstNumber(queue, ['txMsgRate', 'averageTxMsgRate']);
  const inByte = firstNumber(queue, ['rxByteRate', 'averageRxByteRate']);
  const outByte = firstNumber(queue, ['txByteRate', 'averageTxByteRate']);
  return {
    vpn: queue.msgVpnName || '',
    name: queue.queueName || '',
    messages,
    consumers,
    consumerLimit: firstNumber(queue, ['maxBindCount']),
    spoolBytes: spool.usedBytes,
    quotaMb: spool.quotaMb,
    spoolPct: spool.pct,
    highWaterBytes: spool.peakBytes,
    inMsg,
    inByte,
    outMsg,
    outByte,
    in: inMsg || 0,
    out: outMsg || 0,
    health,
    note,
  };
}

function missingQueue(vpn, item, note) {
  return {
    vpn,
    name: item.name,
    label: item.label,
    group: item.group,
    lob: item.lob,
    tone: item.tone,
    messages: 0,
    consumers: null,
    consumerLimit: null,
    spoolBytes: 0,
    quotaMb: 0,
    spoolPct: 0,
    highWaterBytes: null,
    inMsg: null,
    inByte: null,
    outMsg: null,
    outByte: null,
    in: 0,
    out: 0,
    health: 'warning',
    note,
  };
}

function oneRecord(json) {
  if (!json || typeof json !== 'object') return null;
  if (json.data && !Array.isArray(json.data) && typeof json.data === 'object') return json.data;
  if (json.queueName || json.msgVpnName) return json;
  return null;
}

function collectionCount(collections, name) {
  if (!collections) return null;
  const list = Array.isArray(collections) ? collections : [collections];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const bucket = item[name];
    if (bucket && typeof bucket === 'object' && bucket.count != null && bucket.count !== '') {
      const n = Number(bucket.count);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function metaCount(found) {
  const meta = found && found.meta;
  if (!meta || meta.count == null || meta.count === '') return null;
  const n = Number(meta.count);
  return Number.isFinite(n) ? n : null;
}

async function readOne(path) {
  await ensureSession();
  const res = await rawRequest(session.target, {
    method: 'GET',
    path: `${session.prefix}${path}`,
    headers: session.headers,
  });
  if (res.status === 401 || res.status === 403) {
    session = null;
    throw new Error(`Solace rejected the monitor login (HTTP ${res.status}).`);
  }
  const json = parseJson(res.text);
  if (res.status === 404) return { status: res.status, data: null };
  if (!json) {
    throw new Error(`Solace at ${session.target.label} did not return queue data (HTTP ${res.status}).`);
  }
  if (res.status < 200 || res.status >= 300) {
    const missing = res.status === 400 && json.meta && json.meta.error;
    if (missing) return { status: res.status, data: null };
    throw new Error(`Solace queue lookup failed (HTTP ${res.status}).`);
  }
  return {
    status: res.status,
    data: oneRecord(json),
    collections: json.collections || [],
    meta: json.meta || {},
  };
}

async function liveQueueCounts(path, found) {
  let messages = collectionCount(found && found.collections, 'msgs');
  let consumers = collectionCount(found && found.collections, 'txFlows');
  if (messages != null && consumers != null) return { messages, consumers };
  try {
    const selected = await readOne(`${path}?select=${encodeURIComponent('msgs.count,txFlows.count')}`);
    if (messages == null) messages = collectionCount(selected.collections, 'msgs');
    if (consumers == null) consumers = collectionCount(selected.collections, 'txFlows');
  } catch (_) {
    /* the queue object may already be the only source */
  }
  if (messages != null && consumers != null) return { messages, consumers };
  const [msgPage, flowPage] = await Promise.all([
    messages == null ? readOne(`${path}/msgs?count=1`).catch(() => null) : null,
    consumers == null ? readOne(`${path}/txFlows?count=1`).catch(() => null) : null,
  ]);
  if (messages == null) messages = metaCount(msgPage);
  if (consumers == null) consumers = metaCount(flowPage);
  return { messages, consumers };
}

async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function loadDirectory() {
  const watch = watchConfig();
  const vpnNames = [];
  for (const item of watch.queues) {
    const name = item.vpn || watch.vpn;
    if (name && !vpnNames.includes(name)) vpnNames.push(name);
  }
  const [vpnPairs, queues] = await Promise.all([
    mapPool(vpnNames, 4, async (vpnName) => {
      try {
        const vpnRes = await readOne(`/msgVpns/${encodeURIComponent(vpnName)}`);
        return [vpnName, vpnRes.status >= 200 && vpnRes.status < 300 ? vpnRes.data : null];
      } catch (err) {
        if (!session) throw err;
        return [vpnName, null];
      }
    }),
    mapPool(watch.queues, 8, async (item) => {
      const vpnName = item.vpn || watch.vpn;
      const path = `/msgVpns/${encodeURIComponent(vpnName)}/queues/${encodeURIComponent(item.name)}`;
      const found = await readOne(path);
      if (!found.data || !found.data.queueName) return missingQueue(vpnName, item, `Not found on ${vpnName}`);
      const live = await liveQueueCounts(path, found);
      return {
        ...describeQueue({ ...found.data, msgVpnName: vpnName, queueName: item.name }, live),
        label: item.label,
        group: item.group,
        lob: item.lob,
        tone: item.tone,
      };
    }),
  ]);
  const vpnInfo = Object.fromEntries(vpnPairs);
  return {
    managerUrl: portalConfig().url,
    fetchedAt: new Date().toISOString(),
    vpns: vpnNames.map((vpnName) => {
      const vpnRow = vpnInfo[vpnName];
      const messages = queues
        .filter((queue) => queue.vpn === vpnName)
        .reduce((sum, queue) => sum + (queue.messages || 0), 0);
      return {
        name: vpnName,
        label: vpnName,
        short: shortName(vpnName),
        state: vpnRow ? vpnState(vpnRow) : 'unknown',
        messages,
        spoolPct: vpnRow ? quotaPct(vpnRow.msgSpoolUsage, vpnRow.maxMsgSpoolUsage) : 0,
      };
    }),
    attention: queues.filter((queue) => queue.health !== 'healthy').length,
    queues,
  };
}

let snapshotSavedAt = 0;

function remember(data) {
  const clean = { ...data };
  delete clean.stale;
  cache = { at: Date.now(), ok: true, data: clean, error: '' };
  if (Date.now() - snapshotSavedAt < 5 * 60 * 1000) return clean;
  snapshotSavedAt = Date.now();
  try {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(SNAPSHOT_KEY, JSON.stringify(clean));
  } catch (err) {
    /* the live response still returns */
  }
  return clean;
}

function storedSnapshot() {
  if (cache.data) return cache.data;
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SNAPSHOT_KEY);
    if (!row || !row.value) return null;
    const parsed = JSON.parse(row.value);
    if (!parsed || !Array.isArray(parsed.queues)) return null;
    cache = { at: 0, ok: true, data: parsed, error: '' };
    return parsed;
  } catch (err) {
    return null;
  }
}

function startRefresh() {
  if (inflight) return inflight;
  inflight = loadDirectory()
    .then((data) => remember(data))
    .catch((err) => {
      cache = { at: Date.now(), ok: false, data: cache.data, error: err.message || 'Solace is unavailable' };
      throw err;
    })
    .finally(() => {
      inflight = null;
    });
  inflight.catch(() => {});
  return inflight;
}

async function queueDirectory(options = {}) {
  const now = Date.now();
  if (!options.fresh && cache.ok && cache.data && now - cache.at < CACHE_MS) return cache.data;
  if (!options.fresh && !cache.ok && cache.error && now - cache.at < FAIL_CACHE_MS && !cache.data) {
    throw new Error(cache.error || 'Solace is unavailable');
  }
  const known = storedSnapshot();
  const pending = startRefresh();
  if (!options.fresh && known) return { ...known, stale: true };
  return pending;
}

module.exports = {
  queueDirectory,
  portalConfig,
  savePortalConfig,
  watchConfig,
  saveWatchConfig,
  clearSession,
};

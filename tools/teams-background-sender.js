'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const DASHBOARD = process.env.UDP_DASHBOARD || 'http://10.14.59.132:4000';
const KEY_FILE = path.join(__dirname, '..', 'backend', 'data', 'relay-key');
const LOG_FILE = path.join(__dirname, 'teams-sender.log');
const ALLOWED_SUFFIXES = ['.powerplatform.com', '.logic.azure.com', '.webhook.office.com'];
let lastNote = '';
let sawIdle = false;
let busy = false;

function note(line) {
  const text = `[teams-sender] ${line}`;
  if (text === lastNote) return;
  lastNote = text;
  console.log(text);
  try {
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${text}\n`);
  } catch (_) {}
}

function relayKey() {
  return fs.readFileSync(KEY_FILE, 'utf8').trim();
}

function allowedUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw || ''));
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null;
  return parsed.toString();
}

function request(method, pathname, body) {
  const target = new URL(pathname, DASHBOARD);
  const payload = body ? JSON.stringify(body) : '';
  return new Promise((resolve, reject) => {
    const req = http.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method,
      headers: {
        'X-Relay-Key': relayKey(),
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
      timeout: 20000,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = {};
        try {
          parsed = text ? JSON.parse(text) : {};
        } catch {
          parsed = {};
        }
        resolve({ status: res.statusCode || 0, body: parsed });
      });
    });
    req.on('timeout', () => req.destroy(new Error('dashboard timeout')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function postCurl(url, payload) {
  return new Promise((resolve, reject) => {
    const child = spawn('curl.exe', [
      '--silent',
      '--show-error',
      '--ipv4',
      '--max-time', '25',
      '--connect-timeout', '12',
      '-X', 'POST',
      '-H', 'Content-Type: application/json',
      '--data-binary', '@-',
      '-o', 'NUL',
      '-w', '%{http_code}',
      '--url', url,
    ], { windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Teams connection timed out'));
    }, 30000);
    child.stdout.on('data', (chunk) => {
      if (out.length < 40) out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      if (err.length < 300) err += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', () => {
      clearTimeout(timer);
      const status = Number(String(out).trim());
      if (!status) {
        reject(new Error('Could not reach Teams over IPv4'));
        return;
      }
      resolve({ status, detail: err.replace(/https:\/\/\S+/gi, 'the Teams address').slice(0, 180) });
    });
    child.stdin.write(payload);
    child.stdin.end();
  });
}

async function sendOnce(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.unlinkSync(file);
  const url = allowedUrl(raw.url);
  if (!url) {
    console.log('STATUS=0');
    process.exit(1);
  }
  try {
    const result = await postCurl(url, typeof raw.body === 'string' ? raw.body : JSON.stringify(raw.body || {}));
    console.log(`STATUS=${result.status}`);
  } catch (error) {
    console.log(`STATUS=0 ${error.message || 'failed'}`);
    process.exit(1);
  }
}

async function tick() {
  if (busy) return;
  busy = true;
  let next;
  try {
    next = await request('GET', '/api/email/webhook-relay/next');
  } catch {
    sawIdle = false;
    note('dashboard unreachable');
    busy = false;
    return;
  }
  if (next.status === 404) {
    sawIdle = false;
    note('relay key was not accepted');
    busy = false;
    return;
  }
  if (next.status >= 400) {
    sawIdle = false;
    note(`dashboard returned HTTP ${next.status}`);
    busy = false;
    return;
  }
  if (next.body.empty || !next.body.id) {
    if (!sawIdle) {
      sawIdle = true;
      note('connected, inbox empty');
    }
    busy = false;
    return;
  }
  sawIdle = false;
  const url = allowedUrl(next.body.url);
  if (!url) {
    note('saved webhook address was rejected');
    await request('POST', '/api/email/webhook-relay/result', {
      id: next.body.id,
      ok: false,
      status: 0,
      error: 'The saved webhook address is not a Teams address',
    }).catch(() => {});
    busy = false;
    return;
  }
  try {
    const result = await postCurl(url, JSON.stringify(next.body.body || {}));
    const ok = result.status >= 200 && result.status < 300;
    note(`Teams HTTP ${result.status}`);
    await request('POST', '/api/email/webhook-relay/result', {
      id: next.body.id,
      ok,
      status: result.status,
      error: ok ? '' : (result.detail || `Teams returned HTTP ${result.status}`),
    });
  } catch (error) {
    note(error.message || 'send failed');
    await request('POST', '/api/email/webhook-relay/result', {
      id: next.body.id,
      ok: false,
      status: 0,
      error: error.message || 'Could not reach Teams',
    }).catch(() => {});
  } finally {
    busy = false;
  }
}

if (process.argv[2] === '--once') {
  sendOnce(process.argv[3]).catch((error) => {
    console.log(`STATUS=0 ${error.message || 'failed'}`);
    process.exit(1);
  });
} else {
  note('watching the dashboard for a queued alert');
  setInterval(() => {
    tick().catch(() => {});
  }, 2000);
  tick().catch(() => {});
}

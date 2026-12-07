'use strict';

const http = require('http');
const { spawn } = require('child_process');

const PORT = 17321;
const DASHBOARD = process.env.UDP_DASHBOARD || 'http://10.14.59.132:4000';
const ALLOWED_SUFFIXES = ['.powerplatform.com', '.logic.azure.com', '.webhook.office.com'];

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

function redact(text) {
  return String(text || '')
    .replace(/https:\/\/\S+/gi, '[webhook]')
    .replace(/sig=[^&\s]+/gi, 'sig=[redacted]')
    .slice(0, 300);
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Private-Network': 'true',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

function sendJson(res, code, obj, origin) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    ...corsHeaders(origin),
  });
  res.end(body);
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
      '-w', '\n%{http_code}',
      url,
    ], { windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Teams connection timed out'));
    }, 30000);
    child.stdout.on('data', (chunk) => {
      if (out.length < 8000) out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      if (err.length < 2000) err += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', () => {
      clearTimeout(timer);
      const lines = out.replace(/\r/g, '').split('\n');
      const status = Number(lines.pop());
      if (!status) {
        reject(new Error(redact(err) || 'Could not reach Teams over IPv4'));
        return;
      }
      resolve({ status });
    });
    child.stdin.write(payload);
    child.stdin.end();
  });
}

function proxyDashboard(req, res) {
  let target;
  try {
    target = new URL(req.url, DASHBOARD);
  } catch {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }
  const headers = { ...req.headers, host: target.host };
  const upstream = http.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port,
    path: `${target.pathname}${target.search}`,
    method: req.method,
    headers,
    timeout: 120000,
  }, (upstreamRes) => {
    res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
    upstreamRes.pipe(res);
  });
  upstream.on('timeout', () => upstream.destroy());
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end('Dashboard server unreachable');
  });
  req.pipe(upstream);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 300000) {
        reject(new Error('Payload is too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '*';
  const path = (req.url || '/').split('?')[0];

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      ...corsHeaders(origin),
      'Access-Control-Max-Age': '600',
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && path === '/teams-relay-health') {
    sendJson(res, 200, { ok: true }, origin);
    return;
  }

  if (req.method === 'POST' && path === '/teams-relay') {
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { ok: false, error: 'Expected JSON' }, origin);
      return;
    }
    const url = allowedUrl(parsed.url);
    if (!url) {
      sendJson(res, 400, {
        ok: false,
        error: 'Webhook URL must be https and end with powerplatform.com, logic.azure.com, or webhook.office.com',
      }, origin);
      return;
    }
    const payload = typeof parsed.body === 'string' ? parsed.body : JSON.stringify(parsed.body || {});
    try {
      const result = await postCurl(url, payload);
      if (result.status >= 200 && result.status < 300) {
        console.log(`[teams-relay] Teams accepted the post with HTTP ${result.status}`);
        sendJson(res, 200, { ok: true, status: result.status }, origin);
        return;
      }
      const error = result.status === 401 || result.status === 403
        ? 'Teams rejected the webhook. In the flow trigger, set Who can trigger the flow to Anyone, then paste the address from Copy webhook link, including sig= at the end.'
        : `Teams returned HTTP ${result.status}`;
      console.log(`[teams-relay] Teams returned HTTP ${result.status}`);
      sendJson(res, 502, { ok: false, status: result.status, error }, origin);
    } catch (error) {
      console.log(`[teams-relay] ${error.message || 'send failed'}`);
      sendJson(res, 502, { ok: false, error: error.message || 'Could not reach Teams' }, origin);
    }
    return;
  }

  proxyDashboard(req, res);
});

server.requestTimeout = 0;
server.listen(PORT, '127.0.0.1', () => {
  console.log(`[teams-relay] listening on http://127.0.0.1:${PORT}`);
});

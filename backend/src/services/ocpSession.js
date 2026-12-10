const fs = require('fs');
const https = require('https');
const path = require('path');

const SESSION_PATH = path.join(__dirname, '..', '..', 'data', 'ocp-session.json');
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 8;

let memory = null;
const rejectedEnv = new Set();
const attempts = [];
let flight = null;

function savedUser() {
  const user = readSession().user;
  return typeof user === 'string' ? user : '';
}

function tokenFor(cluster) {
  const saved = freshSaved(cluster.id);
  if (saved) return saved;
  if (rejectedEnv.has(cluster.id)) return '';
  return String(process.env[cluster.tokenEnv] || '').trim();
}

function noteRejected(clusterId, usedToken) {
  rejectedEnv.add(clusterId);
  const data = readSession();
  const saved = data.clusters[clusterId];
  if (saved && saved.token === usedToken) {
    delete data.clusters[clusterId];
    writeSession(data);
  }
}

function tokenFromRedirect(location) {
  const text = String(location || '');
  const hashAt = text.indexOf('#');
  if (hashAt < 0) return null;
  const params = new URLSearchParams(text.slice(hashAt + 1));
  if (params.get('error')) return null;
  const token = params.get('access_token');
  if (!acceptableToken(token)) return null;
  const expires = Number(params.get('expires_in'));
  return { token, expiresIn: Number.isFinite(expires) && expires > 60 ? expires : 0 };
}

async function login(clusters, username, password) {
  const user = String(username || '').trim();
  const secret = String(password || '');
  if (!user || !secret) {
    throw new Error('Enter the Airtel user and password');
  }
  if (user.length > 128 || secret.length > 256 || /[\r\n]/.test(user) || /[\r\n]/.test(secret)) {
    throw new Error('That sign-in is not valid');
  }
  if (flight) throw new Error('A sign-in is already running');
  if (!allowAttempt()) throw new Error('Too many sign-in attempts. Wait a few minutes and try again.');
  flight = signIn(clusters, user, secret).finally(() => {
    flight = null;
  });
  return flight;
}

async function signIn(clusters, user, secret) {
  const results = await Promise.all(clusters.map((cluster) => signInCluster(cluster, user, secret)));
  if (!results.some((row) => row.ok)) {
    throw new Error(results.map((row) => `${row.short}: ${row.error}`).join(' '));
  }
  return {
    ok: true,
    user,
    clusters: results.map((row) => ({ id: row.id, ok: row.ok, error: row.error || '' })),
  };
}

async function signInCluster(cluster, user, secret) {
  try {
    const api = clusterApi(cluster);
    const authorize = await authorizeUrl(cluster, api);
    const issued = await requestToken(authorize, user, secret);
    remember(cluster.id, user, issued.token, issued.expiresIn);
    rejectedEnv.delete(cluster.id);
    return { id: cluster.id, short: cluster.short, ok: true };
  } catch (err) {
    return {
      id: cluster.id,
      short: cluster.short,
      ok: false,
      error: (err && err.message) || 'Airtel sign-in failed',
    };
  }
}

function remember(clusterId, user, token, expiresIn) {
  const data = readSession();
  data.user = user;
  data.clusters[clusterId] = {
    token,
    expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : 0,
  };
  writeSession(data);
}

async function authorizeUrl(cluster, api) {
  try {
    const body = await getJson(`${api}/.well-known/oauth-authorization-server`);
    const endpoint = body && body.authorization_endpoint;
    if (allowedAuthorize(endpoint, api)) return endpoint;
  } catch (err) {
    /* the cluster API can hide discovery until a token exists */
  }
  const fallback = fallbackAuthorize(api);
  if (!allowedAuthorize(fallback, api)) {
    throw new Error('Could not find the OpenShift login');
  }
  return fallback;
}

function requestToken(authorize, user, secret) {
  const url = new URL(authorize);
  url.searchParams.set('client_id', 'openshift-challenging-client');
  url.searchParams.set('response_type', 'token');
  const basic = Buffer.from(`${user}:${secret}`, 'utf8').toString('base64');
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: 'GET',
      headers: {
        Authorization: `Basic ${basic}`,
        'X-CSRF-Token': '1',
        Accept: 'application/json',
      },
      rejectUnauthorized: false,
      timeout: 20000,
    }, (res) => {
      res.resume();
      const location = readLocation(res.headers.location, url);
      const issued = tokenFromRedirect(location);
      if (issued) {
        resolve(issued);
        return;
      }
      if (res.statusCode === 401 || res.statusCode === 403) {
        reject(new Error('Airtel sign-in was rejected'));
        return;
      }
      reject(new Error('OpenShift did not return a token'));
    });
    req.on('error', () => reject(new Error('Could not reach the OpenShift login')));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('The OpenShift login timed out'));
    });
    req.end();
  });
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { rejectUnauthorized: false, timeout: 12000 }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        if (res.statusCode >= 400) {
          reject(new Error('discovery failed'));
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (err) {
          reject(new Error('discovery was not JSON'));
        }
      });
    });
    req.on('error', () => reject(new Error('discovery failed')));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('discovery timed out'));
    });
  });
}

function clusterApi(cluster) {
  return String(process.env[cluster.apiEnv] || cluster.api).trim().replace(/\/+$/, '');
}

function fallbackAuthorize(api) {
  try {
    const host = new URL(api).hostname.replace(/^api\./, '');
    if (!host || host === new URL(api).hostname) return '';
    return `https://oauth-openshift.apps.${host}/oauth/authorize`;
  } catch (err) {
    return '';
  }
}

function allowedAuthorize(value, api) {
  if (!value || !/^https:\/\//.test(value)) return false;
  let target;
  let source;
  try {
    target = new URL(value);
    source = new URL(api);
  } catch (err) {
    return false;
  }
  if (target.pathname.replace(/\/+$/, '') !== '/oauth/authorize') return false;
  const host = target.hostname.toLowerCase();
  const apiHost = source.hostname.toLowerCase();
  const suffix = apiHost.replace(/^api\./, '');
  if (!host.endsWith('.india.airtel.itm')) return false;
  return host === apiHost || host.endsWith(`.${suffix}`);
}

function signInRequired(clusters) {
  return clusters.some((cluster) => rejectedEnv.has(cluster.id) && !freshSaved(cluster.id));
}

function readLocation(header, base) {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return '';
  try {
    return new URL(value, base).toString();
  } catch (err) {
    return '';
  }
}

function freshSaved(clusterId) {
  const data = readSession();
  const row = data.clusters[clusterId];
  if (!row || !acceptableToken(row.token)) return '';
  if (row.expiresAt && Date.now() > Number(row.expiresAt) - 60000) {
    delete data.clusters[clusterId];
    writeSession(data);
    return '';
  }
  return row.token;
}

function acceptableToken(token) {
  return typeof token === 'string' && token.length >= 20 && token.length <= 4096 && /^[!-~]+$/.test(token);
}

function allowAttempt() {
  const now = Date.now();
  while (attempts.length && now - attempts[0] > ATTEMPT_WINDOW_MS) attempts.shift();
  if (attempts.length >= MAX_ATTEMPTS) return false;
  attempts.push(now);
  return true;
}

function readSession() {
  if (memory) return memory;
  try {
    const parsed = JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8'));
    const clusters = parsed && parsed.clusters && typeof parsed.clusters === 'object' ? parsed.clusters : {};
    memory = {
      user: typeof parsed.user === 'string' ? parsed.user.slice(0, 128) : '',
      clusters,
    };
  } catch (err) {
    memory = { user: '', clusters: {} };
  }
  return memory;
}

function writeSession(data) {
  memory = data;
  const file = JSON.stringify({ user: data.user || '', clusters: data.clusters || {} });
  fs.mkdirSync(path.dirname(SESSION_PATH), { recursive: true });
  const tmp = `${SESSION_PATH}.tmp`;
  fs.writeFileSync(tmp, file, { mode: 0o600 });
  fs.renameSync(tmp, SESSION_PATH);
  try {
    fs.chmodSync(SESSION_PATH, 0o600);
  } catch (err) {
    /* Windows may ignore the Unix mode */
  }
}

module.exports = {
  tokenFor,
  noteRejected,
  login,
  savedUser,
  signInRequired,
  tokenFromRedirect,
};

const http = require('http');
const https = require('https');
const { db } = require('../db/store');

const TTL_MS = 60000;
const NAMESPACE = 'udp';
let cache = { at: 0, data: null };

const CLUSTERS = [
  {
    id: 'n1',
    short: 'n1ocp-pclus-01',
    label: 'Node 1 — n1ocp-pclus-01',
    api: 'https://api.n1ocp-pclus-01.india.airtel.itm:6443',
    tokenEnv: 'OCP_TOKEN_N1',
    apiEnv: 'OCP_API_N1',
  },
  {
    id: 'n2',
    short: 'n2ocp-pclus-02',
    label: 'Node 2 — n2ocp-pclus-02',
    api: 'https://api.n2ocp-pclus-02.india.airtel.itm:6443',
    tokenEnv: 'OCP_TOKEN_N2',
    apiEnv: 'OCP_API_N2',
  },
];

function savedPortalBase() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'quick_links'").get();
  let links = [];
  try {
    links = row && row.value ? JSON.parse(row.value) : [];
  } catch (err) {
    links = [];
  }
  const list = Array.isArray(links) ? links : [];
  const link = list.find((item) => /ocp sanity/i.test(String(item.label || '')) && item.url)
    || list.find((item) => /ocp|openshift/i.test(String(item.label || '')) && item.url);
  if (!link) return '';
  try {
    const url = new URL(link.url);
    return `${url.protocol}//${url.host}`;
  } catch (err) {
    return '';
  }
}

function portalBase() {
  const fromEnv = String(process.env.OCP_SANITY_URL || '').trim().replace(/\/+$/, '');
  if (fromEnv) {
    try {
      const host = new URL(fromEnv).hostname;
      if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return fromEnv;
    } catch (err) {
      return fromEnv;
    }
  }
  return savedPortalBase();
}

function getJson(url, headers, insecure) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, {
      headers,
      timeout: 25000,
      rejectUnauthorized: !insecure,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try {
          body = JSON.parse(text);
        } catch (err) {
          body = null;
        }
        if (res.statusCode >= 400) {
          const detail = (body && (body.error || body.message)) || '';
          reject(Object.assign(new Error(detail || `request returned ${res.statusCode}`), { status: res.statusCode }));
          return;
        }
        if (!body) {
          reject(new Error('response was not JSON'));
          return;
        }
        resolve(body);
      });
    });
    req.on('error', (err) => reject(err));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('request timed out'));
    });
  });
}

function podKpis(items) {
  const pods = Array.isArray(items) ? items : [];
  let running = 0;
  let notReady = 0;
  let failed = 0;
  let restarts = 0;
  pods.forEach((pod) => {
    const phase = String((pod.status && pod.status.phase) || 'Unknown');
    const containers = (pod.spec && pod.spec.containers) || [];
    const statuses = (pod.status && pod.status.containerStatuses) || [];
    const ready = statuses.filter((item) => item.ready).length;
    const readyOk = containers.length > 0 && ready === containers.length;
    restarts += statuses.reduce((sum, item) => sum + (Number(item.restartCount) || 0), 0);
    if (phase === 'Running' && readyOk) running += 1;
    else if (phase === 'Failed') failed += 1;
    else if (!readyOk) notReady += 1;
  });
  const total = pods.length;
  return {
    total,
    running,
    notReady,
    failed,
    restarts,
    healthPct: total ? Math.round((running * 100) / total) : null,
  };
}

function emptyCluster(cluster, error) {
  return {
    id: cluster.id,
    label: cluster.label,
    short: cluster.short,
    total: null,
    running: null,
    notReady: null,
    failed: null,
    restarts: null,
    healthPct: null,
    error,
  };
}

async function readCluster(cluster) {
  const token = String(process.env[cluster.tokenEnv] || '').trim();
  const api = String(process.env[cluster.apiEnv] || cluster.api).trim().replace(/\/+$/, '');
  if (!token) return emptyCluster(cluster, 'No token is configured for this cluster');
  try {
    const body = await getJson(
      `${api}/api/v1/namespaces/${NAMESPACE}/pods`,
      { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      true
    );
    return {
      id: cluster.id,
      label: cluster.label,
      short: cluster.short,
      ...podKpis(body.items),
      error: null,
    };
  } catch (err) {
    const status = err && err.status;
    const message = status === 401 || status === 403
      ? 'Cluster token expired or cannot list pods in udp'
      : (err && err.message) || 'Could not read this cluster';
    return emptyCluster(cluster, message);
  }
}

function overallOf(clusters) {
  const live = clusters.filter((row) => row.total != null);
  const overall = { total: 0, running: 0, notReady: 0, failed: 0, restarts: 0, healthPct: null };
  live.forEach((row) => {
    overall.total += row.total;
    overall.running += row.running || 0;
    overall.notReady += row.notReady || 0;
    overall.failed += row.failed || 0;
    overall.restarts += row.restarts || 0;
  });
  if (live.length) overall.healthPct = overall.total ? Math.round((overall.running * 100) / overall.total) : null;
  return overall;
}

async function fromClusters() {
  const clusters = [];
  for (const cluster of CLUSTERS) {
    clusters.push(await readCluster(cluster));
  }
  return {
    fetchedAt: new Date().toISOString(),
    namespaces: [NAMESPACE],
    clusters,
    overall: overallOf(clusters),
    error: '',
  };
}

async function fromPortal() {
  const base = portalBase();
  const token = String(process.env.UDP_HEALTH_TOKEN || '').trim();
  if (!base) {
    return { error: 'No OpenShift portal link is saved, and OCP_TOKEN_N1 / OCP_TOKEN_N2 are not set', clusters: [], overall: null, namespaces: [NAMESPACE] };
  }
  if (!token) {
    return { error: 'Set OCP_TOKEN_N1 and OCP_TOKEN_N2 on this server', clusters: [], overall: null, namespaces: [NAMESPACE] };
  }
  try {
    const data = await getJson(
      `${base}/api/cluster-health?namespaces=${NAMESPACE}`,
      { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      process.env.OCP_SANITY_TLS !== '1'
    );
    if (!Array.isArray(data.clusters)) {
      return { error: 'OpenShift portal did not return a cluster summary', clusters: [], overall: null, namespaces: [NAMESPACE] };
    }
    return { ...data, error: data.error || '' };
  } catch (err) {
    const status = err && err.status;
    if (status === 404) {
      return { error: 'The OCP portal has no /api/cluster-health yet. Set OCP_TOKEN_N1 and OCP_TOKEN_N2 on this server instead.', clusters: [], overall: null, namespaces: [NAMESPACE] };
    }
    return { error: (err && err.message) || 'Could not read the OpenShift portal', clusters: [], overall: null, namespaces: [NAMESPACE] };
  }
}

function tokensConfigured() {
  return CLUSTERS.some((cluster) => String(process.env[cluster.tokenEnv] || '').trim());
}

async function clusterSummary() {
  if (cache.data && Date.now() - cache.at < TTL_MS) return cache.data;
  const payload = tokensConfigured() ? await fromClusters() : await fromPortal();
  if (payload.clusters && payload.clusters.some((row) => row.total != null)) {
    cache = { at: Date.now(), data: payload };
  }
  return payload;
}

module.exports = { clusterSummary };

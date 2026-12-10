const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { db } = require('../db/store');
const ocpSession = require('./ocpSession');

const TTL_MS = 60000;
const DAY_MS = 24 * 60 * 60 * 1000;
const TREND_GAP_MS = 5 * 60 * 1000;
const TREND_PATH = path.join(__dirname, '..', '..', 'data', 'ocp-health-trend.json');
const parsedThreshold = Number(process.env.OCP_RESTART_THRESHOLD);
const RESTART_THRESHOLD = Number.isFinite(parsedThreshold) && parsedThreshold > 0 ? parsedThreshold : 5;
const cache = new Map();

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

function cleanNamespace(value) {
  const name = String(value || 'udp').trim().toLowerCase();
  if (name === 'all' || name === '*') return 'all';
  if (/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(name)) return name;
  return 'udp';
}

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

function getJson(url, headers, insecure, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, {
      headers,
      timeout: timeoutMs,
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

function cpuCores(quantity) {
  const text = String(quantity || '').trim();
  if (!text) return null;
  if (text.endsWith('n')) return Number(text.slice(0, -1)) / 1e9;
  if (text.endsWith('u')) return Number(text.slice(0, -1)) / 1e6;
  if (text.endsWith('m')) return Number(text.slice(0, -1)) / 1000;
  const amount = Number(text);
  return Number.isFinite(amount) ? amount : null;
}

function bytesOf(quantity) {
  const match = String(quantity || '').trim().match(/^([0-9.]+)([KMGTP]i?)?$/);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  const scale = {
    K: 1000,
    M: 1000 ** 2,
    G: 1000 ** 3,
    T: 1000 ** 4,
    P: 1000 ** 5,
    Ki: 1024,
    Mi: 1024 ** 2,
    Gi: 1024 ** 3,
    Ti: 1024 ** 4,
    Pi: 1024 ** 5,
  };
  return amount * (scale[match[2]] || 1);
}

function pct(used, capacity) {
  if (used == null || !capacity) return null;
  return Math.max(0, Math.min(100, Math.round((used * 100) / capacity)));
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

function podReady(pod) {
  const containers = (pod.spec && pod.spec.containers) || [];
  const statuses = (pod.status && pod.status.containerStatuses) || [];
  const ready = statuses.filter((item) => item.ready).length;
  return containers.length > 0 && ready === containers.length;
}

function podRestarts(pod) {
  const statuses = (pod.status && pod.status.containerStatuses) || [];
  return statuses.reduce((sum, item) => sum + (Number(item.restartCount) || 0), 0);
}

function metricMap(body) {
  const map = new Map();
  ((body && body.items) || []).forEach((item) => {
    const name = item.metadata && item.metadata.name;
    const namespace = (item.metadata && item.metadata.namespace) || '';
    if (!name) return;
    let cpu = 0;
    let memory = 0;
    let saw = false;
    (item.containers || []).forEach((container) => {
      const cores = cpuCores(container.usage && container.usage.cpu);
      const memoryBytes = bytesOf(container.usage && container.usage.memory);
      if (cores != null) {
        cpu += cores;
        saw = true;
      }
      if (memoryBytes != null) {
        memory += memoryBytes;
        saw = true;
      }
    });
    if (saw) map.set(`${namespace}/${name}`, { cpu, memory });
  });
  return map;
}

function nodeUsage(body) {
  let cpu = 0;
  let memory = 0;
  let count = 0;
  ((body && body.items) || []).forEach((item) => {
    const cores = cpuCores(item.usage && item.usage.cpu);
    const memoryBytes = bytesOf(item.usage && item.usage.memory);
    if (cores == null && memoryBytes == null) return;
    cpu += cores || 0;
    memory += memoryBytes || 0;
    count += 1;
  });
  return count ? { cpu, memory } : null;
}

function nodeCapacity(body) {
  let cpu = 0;
  let memory = 0;
  let ready = 0;
  let notReady = 0;
  let counted = 0;
  ((body && body.items) || []).forEach((node) => {
    const allocatable = (node.status && node.status.allocatable) || {};
    const cores = cpuCores(allocatable.cpu);
    const memoryBytes = bytesOf(allocatable.memory);
    if (cores != null) cpu += cores;
    if (memoryBytes != null) memory += memoryBytes;
    counted += 1;
    const readyCondition = ((node.status && node.status.conditions) || []).find((item) => item.type === 'Ready');
    if (readyCondition && readyCondition.status === 'True') ready += 1;
    else notReady += 1;
  });
  if (!counted) return null;
  return { cpu, memory, ready, notReady };
}

function riskScore(input) {
  let risk = 0;
  let signals = 0;
  if (input.cpuPct != null) {
    signals += 1;
    risk += input.cpuPct > 85 ? 25 : input.cpuPct > 70 ? 10 : 0;
  }
  if (input.memoryPct != null) {
    signals += 1;
    risk += input.memoryPct > 85 ? 25 : input.memoryPct > 70 ? 10 : 0;
  }
  if (input.storagePct != null) {
    signals += 1;
    risk += input.storagePct > 90 ? 25 : input.storagePct > 75 ? 10 : 0;
  }
  if (input.failed) risk += Math.min(20, input.failed * 5);
  if (input.notReadyNodes) risk += Math.min(15, input.notReadyNodes * 8);
  if (input.highRestarts) risk += Math.min(15, input.highRestarts * 5);
  if (!signals && !input.failed && !input.notReadyNodes && !input.highRestarts && input.total == null) return null;
  return Math.min(100, risk);
}

function podRows(pods, metrics) {
  return (Array.isArray(pods) ? pods : []).map((pod) => {
    const name = pod.metadata && pod.metadata.name;
    const namespace = (pod.metadata && pod.metadata.namespace) || '';
    const usage = metrics.get(`${namespace}/${name}`) || null;
    return {
      name,
      namespace,
      phase: String((pod.status && pod.status.phase) || 'Unknown'),
      ready: podReady(pod),
      restarts: podRestarts(pod),
      cpu: usage ? Math.round(usage.cpu * 100) / 100 : null,
      memoryMi: usage ? Math.round(usage.memory / (1024 * 1024)) : null,
    };
  }).filter((row) => row.name);
}

function cpuMillicores(quantity) {
  const cores = cpuCores(quantity);
  return cores == null ? null : cores * 1000;
}

function podLimit(pod) {
  let cpu = 0;
  let memory = 0;
  let hasCpu = false;
  let hasMem = false;
  ((pod.spec && pod.spec.containers) || []).forEach((container) => {
    const limits = (container.resources && container.resources.limits) || {};
    const cpuM = cpuMillicores(limits.cpu);
    const memoryBytes = bytesOf(limits.memory);
    if (cpuM != null && cpuM > 0) {
      cpu += cpuM;
      hasCpu = true;
    }
    if (memoryBytes != null && memoryBytes > 0) {
      memory += memoryBytes;
      hasMem = true;
    }
  });
  return { cpu: hasCpu ? cpu : null, memory: hasMem ? memory : null };
}

function labelsMatch(labels, selector) {
  const keys = Object.keys(selector || {});
  if (!keys.length) return false;
  return keys.every((key) => labels[key] === selector[key]);
}

function resourceAlert(cpuPct, memoryPct) {
  const values = [cpuPct, memoryPct].filter((value) => typeof value === 'number');
  if (!values.length) return null;
  const worst = Math.max(...values);
  if (worst >= 90) return 'crit';
  if (worst >= 70) return 'warn';
  return null;
}

function workloadItems(body, kind) {
  return ((body && body.items) || []).map((obj) => {
    const spec = obj.spec || {};
    const status = obj.status || {};
    const desired = spec.replicas || 0;
    const ready = status.readyReplicas || 0;
    let availability = 'healthy';
    if (!desired) availability = 'zero';
    else if (!ready) availability = 'down';
    else if (ready < desired) availability = 'degraded';
    return {
      kind,
      name: (obj.metadata && obj.metadata.name) || '',
      desired,
      ready,
      availability,
      selector: (spec.selector && spec.selector.matchLabels) || {},
    };
  }).filter((item) => item.name);
}

async function serviceAttention(api, headers, namespace, pods, metrics) {
  const empty = { warning: 0, critical: 0, services: [] };
  if (namespace === 'all') return empty;
  const [deployments, sets] = await Promise.all([
    getJson(`${api}/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/deployments`, headers, true, 12000).catch(() => null),
    getJson(`${api}/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/statefulsets`, headers, true, 12000).catch(() => null),
  ]);
  if (!deployments && !sets) return { warning: null, critical: null, services: null };
  const workloads = [
    ...workloadItems(deployments, 'Deployment'),
    ...workloadItems(sets, 'StatefulSet'),
  ];
  const services = [];
  workloads.forEach((workload) => {
    let worst = null;
    (pods || []).forEach((pod) => {
      const labels = (pod.metadata && pod.metadata.labels) || {};
      if (!labelsMatch(labels, workload.selector)) return;
      const name = pod.metadata && pod.metadata.name;
      const podNamespace = (pod.metadata && pod.metadata.namespace) || namespace;
      const usage = metrics.get(`${podNamespace}/${name}`);
      const limits = podLimit(pod);
      if (!usage) return;
      const cpuPct = limits.cpu ? (usage.cpu * 1000 * 100) / limits.cpu : null;
      const memoryPct = limits.memory ? (usage.memory * 100) / limits.memory : null;
      const level = resourceAlert(cpuPct, memoryPct);
      if (level === 'crit') worst = 'crit';
      else if (level === 'warn' && worst !== 'crit') worst = 'warn';
    });
    let state = null;
    if (workload.availability === 'down' || worst === 'crit') state = 'critical';
    else if (workload.availability === 'degraded' || worst === 'warn') state = 'warning';
    if (!state) return;
    let reason = 'resource warning';
    if (workload.availability === 'down') reason = 'down';
    else if (workload.availability === 'degraded') reason = 'degraded';
    else if (worst === 'crit') reason = 'resource critical';
    services.push({
      name: workload.name,
      kind: workload.kind,
      state,
      ready: workload.ready,
      desired: workload.desired,
      reason,
    });
  });
  services.sort((a, b) => (a.state === b.state ? a.name.localeCompare(b.name) : a.state === 'critical' ? -1 : 1));
  return {
    warning: services.filter((item) => item.state === 'warning').length,
    critical: services.filter((item) => item.state === 'critical').length,
    services: services.slice(0, 6),
  };
}

function emptyCluster(cluster, error, needsLogin) {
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
    cpuPct: null,
    memoryPct: null,
    storagePct: null,
    readyNodes: null,
    notReadyNodes: null,
    riskScore: null,
    alerts: [],
    failedPods: [],
    highRestartPods: [],
    hotspots: [],
    warningServices: 0,
    criticalServices: 0,
    services: [],
    error,
    needsLogin: !!needsLogin,
  };
}

async function storagePct(api, headers) {
  const query = '100 * (1 - sum(node_filesystem_avail_bytes{fstype!~"tmpfs|overlay|squashfs"}) / sum(node_filesystem_size_bytes{fstype!~"tmpfs|overlay|squashfs"}))';
  const url = `${api}/api/v1/namespaces/openshift-monitoring/services/https:prometheus-k8s:9091/proxy/api/v1/query?query=${encodeURIComponent(query)}`;
  const body = await getJson(url, headers, true, 8000);
  const value = Number(body && body.data && body.data.result && body.data.result[0] && body.data.result[0].value && body.data.result[0].value[1]);
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

async function readCluster(cluster, namespace) {
  const token = ocpSession.tokenFor(cluster);
  const api = String(process.env[cluster.apiEnv] || cluster.api).trim().replace(/\/+$/, '');
  if (!token) return emptyCluster(cluster, 'Sign in with the Airtel password to read this cluster', true);
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  const podPath = namespace === 'all'
    ? '/api/v1/pods'
    : `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods`;
  const metricPath = namespace === 'all'
    ? '/apis/metrics.k8s.io/v1beta1/pods'
    : `/apis/metrics.k8s.io/v1beta1/namespaces/${encodeURIComponent(namespace)}/pods`;
  try {
    const body = await getJson(`${api}${podPath}`, headers, true);
    const kpis = podKpis(body.items);
    const [nodes, nodeMetrics, podMetrics, storage] = await Promise.all([
      getJson(`${api}/api/v1/nodes`, headers, true, 12000).catch(() => null),
      getJson(`${api}/apis/metrics.k8s.io/v1beta1/nodes`, headers, true, 8000).catch(() => null),
      getJson(`${api}${metricPath}`, headers, true, 8000).catch(() => null),
      storagePct(api, headers).catch(() => null),
    ]);
    const capacity = nodeCapacity(nodes);
    const usage = nodeUsage(nodeMetrics);
    const cpuPct = capacity && usage ? pct(usage.cpu, capacity.cpu) : null;
    const memoryPct = capacity && usage ? pct(usage.memory, capacity.memory) : null;
    const metrics = metricMap(podMetrics);
    const attention = await serviceAttention(api, headers, namespace, body.items, metrics);
    const rows = podRows(body.items, metrics);
    const failedPods = rows.filter((row) => row.phase === 'Failed').slice(0, 12);
    const highRestartPods = rows
      .filter((row) => row.restarts > RESTART_THRESHOLD)
      .sort((a, b) => b.restarts - a.restarts)
      .slice(0, 8);
    const hotspots = rows
      .filter((row) => row.cpu != null || row.memoryMi != null)
      .sort((a, b) => (b.cpu || 0) - (a.cpu || 0) || (b.memoryMi || 0) - (a.memoryMi || 0))
      .slice(0, 5);
    const alerts = [];
    if (cpuPct != null && cpuPct > 85) alerts.push('CPU above 85%');
    if (memoryPct != null && memoryPct > 85) alerts.push('Memory above 85%');
    if (storage != null && storage > 90) alerts.push('Storage above 90%');
    if (highRestartPods.length) alerts.push(`${highRestartPods.length} pods restarted more than ${RESTART_THRESHOLD} times`);
    const score = riskScore({
      cpuPct,
      memoryPct,
      storagePct: storage,
      failed: kpis.failed,
      notReadyNodes: capacity ? capacity.notReady : 0,
      highRestarts: highRestartPods.length,
      total: kpis.total,
    });
    return {
      id: cluster.id,
      label: cluster.label,
      short: cluster.short,
      ...kpis,
      cpuPct,
      memoryPct,
      storagePct: storage,
      readyNodes: capacity ? capacity.ready : null,
      notReadyNodes: capacity ? capacity.notReady : null,
      riskScore: score,
      alerts,
      failedPods,
      highRestartPods,
      hotspots,
      warningServices: attention.warning,
      criticalServices: attention.critical,
      services: attention.services,
      error: null,
    };
  } catch (err) {
    const status = err && err.status;
    if (status === 401 || status === 403) {
      ocpSession.noteRejected(cluster.id, token);
      const message = status === 401
        ? 'The cluster token expired. Sign in with the Airtel password.'
        : `This sign-in cannot list pods in ${namespace}. Sign in with an Airtel user that can.`;
      return emptyCluster(cluster, message, true);
    }
    return emptyCluster(cluster, (err && err.message) || 'Could not read this cluster');
  }
}

function mean(rows, key) {
  const values = rows.map((row) => row[key]).filter((value) => typeof value === 'number');
  if (!values.length) return null;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function overallOf(clusters) {
  const live = clusters.filter((row) => row.total != null);
  const overall = {
    total: 0,
    running: 0,
    notReady: 0,
    failed: 0,
    restarts: 0,
    healthPct: null,
    cpuPct: mean(live, 'cpuPct'),
    memoryPct: mean(live, 'memoryPct'),
    storagePct: mean(live, 'storagePct'),
    riskScore: mean(live, 'riskScore'),
    readyNodes: 0,
    notReadyNodes: 0,
    highRestarts: 0,
  };
  live.forEach((row) => {
    overall.total += row.total;
    overall.running += row.running || 0;
    overall.notReady += row.notReady || 0;
    overall.failed += row.failed || 0;
    overall.restarts += row.restarts || 0;
    overall.readyNodes += row.readyNodes || 0;
    overall.notReadyNodes += row.notReadyNodes || 0;
    overall.highRestarts += (row.highRestartPods || []).length;
  });
  if (!live.some((row) => row.readyNodes != null)) {
    overall.readyNodes = null;
    overall.notReadyNodes = null;
  }
  if (live.length) overall.healthPct = overall.total ? Math.round((overall.running * 100) / overall.total) : null;
  return overall;
}

function readTrend() {
  try {
    const parsed = JSON.parse(fs.readFileSync(TREND_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function recordTrend(namespace, clusters) {
  try {
    const now = Date.now();
    const kept = readTrend().filter((point) => now - Date.parse(point.t) < DAY_MS);
    clusters.filter((row) => row.total != null).forEach((row) => {
      const last = [...kept].reverse().find((point) => point.id === row.id && point.namespace === namespace);
      if (last && now - Date.parse(last.t) < TREND_GAP_MS) return;
      kept.push({
        t: new Date(now).toISOString(),
        id: row.id,
        namespace,
        cpu: row.cpuPct,
        memory: row.memoryPct,
        storage: row.storagePct,
        health: row.healthPct,
        restarts: row.restarts,
        risk: row.riskScore,
      });
    });
    fs.mkdirSync(path.dirname(TREND_PATH), { recursive: true });
    fs.writeFileSync(TREND_PATH, JSON.stringify(kept));
    return kept.filter((point) => point.namespace === namespace);
  } catch (err) {
    return readTrend().filter((point) => point.namespace === namespace);
  }
}

async function listNamespaces() {
  for (const cluster of CLUSTERS) {
    const token = ocpSession.tokenFor(cluster);
    if (!token) continue;
    const api = String(process.env[cluster.apiEnv] || cluster.api).trim().replace(/\/+$/, '');
    try {
      const body = await getJson(
        `${api}/api/v1/namespaces`,
        { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        true,
        8000
      );
      const names = ((body && body.items) || [])
        .map((item) => item.metadata && item.metadata.name)
        .filter((name) => typeof name === 'string' && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(name));
      if (names.length) return names.sort();
    } catch (err) {
      /* the next cluster may be allowed to list namespaces */
    }
  }
  return [];
}

async function fromClusters(namespace) {
  const [clusters, names] = await Promise.all([
    Promise.all(CLUSTERS.map((cluster) => readCluster(cluster, namespace))),
    listNamespaces(),
  ]);
  const namespaces = names.length ? ['all', ...names] : ['udp', 'all'];
  return {
    fetchedAt: new Date().toISOString(),
    namespace,
    namespaces,
    restartThreshold: RESTART_THRESHOLD,
    clusters,
    overall: clusters.some((row) => row.total != null) ? overallOf(clusters) : null,
    trend: recordTrend(namespace, clusters),
    error: '',
  };
}

async function fromPortal(namespace) {
  const base = portalBase();
  const token = String(process.env.UDP_HEALTH_TOKEN || '').trim();
  if (!base) {
    return { error: '', needsLogin: true, clusters: [], overall: null, namespaces: [namespace], namespace };
  }
  if (!token) {
    return { error: '', needsLogin: true, clusters: [], overall: null, namespaces: [namespace], namespace };
  }
  try {
    const data = await getJson(
      `${base}/api/cluster-health?namespaces=${encodeURIComponent(namespace === 'all' ? 'udp' : namespace)}`,
      { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      process.env.OCP_SANITY_TLS !== '1'
    );
    if (!Array.isArray(data.clusters)) {
      return { error: 'OpenShift portal did not return a cluster summary', needsLogin: true, clusters: [], overall: null, namespaces: [namespace], namespace };
    }
    return { ...data, namespace, error: data.error || '' };
  } catch (err) {
    const status = err && err.status;
    if (status === 404) {
      return { error: 'The OCP portal has no cluster summary. Sign in with the Airtel password.', needsLogin: true, clusters: [], overall: null, namespaces: [namespace], namespace };
    }
    return { error: (err && err.message) || 'Could not read the OpenShift portal', needsLogin: true, clusters: [], overall: null, namespaces: [namespace], namespace };
  }
}

function decorate(payload) {
  const clusters = payload.clusters || [];
  return {
    ...payload,
    needsLogin: !!(payload.needsLogin || clusters.some((row) => row.needsLogin)),
    loginUser: ocpSession.savedUser(),
  };
}

async function clusterSummary(namespace) {
  const key = cleanNamespace(namespace);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return decorate(hit.data);
  const haveToken = CLUSTERS.some((cluster) => ocpSession.tokenFor(cluster));
  const portalReady = !!(portalBase() && String(process.env.UDP_HEALTH_TOKEN || '').trim());
  const payload = haveToken || !portalReady || ocpSession.signInRequired(CLUSTERS)
    ? await fromClusters(key)
    : await fromPortal(key);
  const ready = decorate(payload);
  if (ready.clusters && ready.clusters.some((row) => row.total != null)) {
    cache.set(key, { at: Date.now(), data: ready });
  }
  return ready;
}

async function login(username, password) {
  const result = await ocpSession.login(CLUSTERS, username, password);
  cache.clear();
  return result;
}

module.exports = { clusterSummary, login };

const http = require('http');
const https = require('https');
const { db } = require('../db/store');

const TTL_MS = 60000;
let cache = { at: 0, data: null };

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

function readJson(url, token) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      timeout: 25000,
      rejectUnauthorized: process.env.OCP_SANITY_TLS === '1',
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
          reject(new Error((body && body.error) || `OpenShift portal returned ${res.statusCode}`));
          return;
        }
        if (!body || !Array.isArray(body.clusters)) {
          reject(new Error('OpenShift portal did not return a cluster summary'));
          return;
        }
        resolve(body);
      });
    });
    req.on('error', (err) => {
      if (err && err.code === 'ECONNREFUSED') {
        reject(new Error('OpenShift portal refused the connection. Use the OCP Sanity Dashboard link host.'));
        return;
      }
      reject(err);
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('OpenShift portal timed out'));
    });
  });
}

async function clusterSummary() {
  if (cache.data && Date.now() - cache.at < TTL_MS) return cache.data;
  const base = portalBase();
  const token = String(process.env.UDP_HEALTH_TOKEN || '').trim();
  if (!base) {
    return { error: 'No OpenShift portal link is saved', clusters: [], overall: null, namespaces: [] };
  }
  if (!token) {
    return { error: 'UDP_HEALTH_TOKEN is not set on this server', clusters: [], overall: null, namespaces: [] };
  }
  const data = await readJson(`${base}/api/cluster-health?namespaces=udp`, token);
  const payload = { ...data, error: data.error || '' };
  cache = { at: Date.now(), data: payload };
  return payload;
}

module.exports = { clusterSummary };

import { useEffect, useState } from 'react';
import api from '../lib/api';

interface PodRow {
  name?: string;
  phase?: string;
  restarts?: number;
  cpu?: number | null;
  memoryMi?: number | null;
  ready?: boolean;
}

interface ServiceRow {
  name?: string;
  kind?: string;
  state?: string;
  ready?: number;
  desired?: number;
  reason?: string;
}

interface Cluster {
  id: string;
  short?: string;
  label?: string;
  total?: number | null;
  running?: number | null;
  notReady?: number | null;
  failed?: number | null;
  restarts?: number | null;
  healthPct?: number | null;
  cpuPct?: number | null;
  memoryPct?: number | null;
  storagePct?: number | null;
  readyNodes?: number | null;
  notReadyNodes?: number | null;
  riskScore?: number | null;
  alerts?: string[];
  failedPods?: PodRow[];
  highRestartPods?: PodRow[];
  hotspots?: PodRow[];
  warningServices?: number | null;
  criticalServices?: number | null;
  services?: ServiceRow[] | null;
  error?: string | null;
}

interface OcpPayload {
  error?: string;
  fetchedAt?: string;
  namespace?: string;
  restartThreshold?: number;
  overall?: {
    healthPct?: number | null;
    total?: number;
    running?: number;
    notReady?: number;
    failed?: number;
    restarts?: number;
    cpuPct?: number | null;
    memoryPct?: number | null;
    storagePct?: number | null;
    readyNodes?: number | null;
    notReadyNodes?: number | null;
    riskScore?: number | null;
  } | null;
  clusters?: Cluster[];
}

function pct(value?: number | null) {
  return value == null ? '—' : `${Math.round(value)}%`;
}

function count(value?: number | null) {
  return value == null ? '—' : value.toLocaleString('en-IN');
}

function tone(value?: number | null, warn = 70, crit = 85) {
  if (value == null) return 'text-slate-900';
  if (value >= crit) return 'text-rose-700';
  if (value >= warn) return 'text-amber-800';
  return 'text-emerald-700';
}

export default function OcpHealth({ refreshKey }: { refreshKey: number }) {
  const [data, setData] = useState<OcpPayload | null>(null);

  useEffect(() => {
    let stop = false;
    const load = () => {
      api.get<OcpPayload>('/ocp/health', { params: { namespace: 'udp' } }).then((response) => {
        if (!stop) setData(response.data || null);
      }).catch((error: any) => {
        if (!stop) setData({ error: error?.response?.data?.error || 'OpenShift health is unavailable', clusters: [] });
      });
    };
    load();
    const timer = window.setInterval(load, 60000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [refreshKey]);

  const overall = data?.overall;
  const clusters = data?.clusters || [];

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <div className="text-base font-bold text-slate-900">OpenShift OCP Health</div>
        <div className="text-xs text-slate-500">
          UDP project on N1 and N2
          {data?.fetchedAt ? ` · ${new Date(data.fetchedAt).toLocaleTimeString()}` : ''}
          {data?.restartThreshold ? ` · restart warning after ${data.restartThreshold}` : ''}
        </div>
        {data?.error ? <div className="mt-2 text-sm text-rose-700">{data.error}</div> : null}
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8">
          <Tile label="Health" value={pct(overall?.healthPct)} className={tone(overall?.healthPct == null ? null : 100 - overall.healthPct, 15, 30)} />
          <Tile label="Pods" value={overall?.total == null ? '—' : `${count(overall.running)}/${count(overall.total)}`} />
          <Tile label="Not ready" value={count(overall?.notReady)} />
          <Tile label="Failed" value={count(overall?.failed)} className={overall?.failed ? 'text-rose-700' : 'text-slate-900'} />
          <Tile label="Restarts" value={count(overall?.restarts)} />
          <Tile label="CPU" value={pct(overall?.cpuPct)} className={tone(overall?.cpuPct)} />
          <Tile label="Memory" value={pct(overall?.memoryPct)} className={tone(overall?.memoryPct)} />
          <Tile label="Storage" value={pct(overall?.storagePct)} className={tone(overall?.storagePct, 75, 90)} />
        </div>
        <div className="mt-2 text-xs text-slate-500">
          Nodes ready {count(overall?.readyNodes)} · not ready {count(overall?.notReadyNodes)} · risk {count(overall?.riskScore)}
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        {clusters.map((cluster) => <ClusterCard key={cluster.id} cluster={cluster} />)}
        {!clusters.length && !data?.error ? <div className="text-xs text-slate-500">Waiting for the cluster summary.</div> : null}
      </div>
    </div>
  );
}

function Tile({ label, value, className = 'text-slate-900' }: { label: string; value: string; className?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 px-3 py-2">
      <div className="text-[11px] font-bold text-slate-500">{label}</div>
      <div className={`text-lg font-bold tabular-nums ${className}`}>{value}</div>
    </div>
  );
}

function ClusterCard({ cluster }: { cluster: Cluster }) {
  return (
    <section className="card space-y-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-sm font-bold text-slate-900">{cluster.short || cluster.id}</div>
          <div className="text-xs text-slate-500">{cluster.label || 'UDP project'}</div>
        </div>
        <div className={`text-xl font-bold tabular-nums ${tone(cluster.healthPct == null ? null : 100 - (cluster.healthPct || 0), 15, 30)}`}>{pct(cluster.healthPct)}</div>
      </div>
      {cluster.error ? <div className="text-sm text-rose-700">{cluster.error}</div> : null}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
        <Tile label="Running" value={cluster.total == null ? '—' : `${count(cluster.running)}/${count(cluster.total)}`} />
        <Tile label="Not ready" value={count(cluster.notReady)} />
        <Tile label="Failed pods" value={count(cluster.failed)} className={cluster.failed ? 'text-rose-700' : 'text-slate-900'} />
        <Tile label="Restarts" value={count(cluster.restarts)} />
        <Tile label="CPU" value={pct(cluster.cpuPct)} className={tone(cluster.cpuPct)} />
        <Tile label="Memory" value={pct(cluster.memoryPct)} className={tone(cluster.memoryPct)} />
        <Tile label="Storage" value={pct(cluster.storagePct)} className={tone(cluster.storagePct, 75, 90)} />
        <Tile label="Nodes" value={cluster.readyNodes == null ? '—' : `${count(cluster.readyNodes)} ready`} />
        <Tile label="Risk" value={count(cluster.riskScore)} className={tone(cluster.riskScore, 25, 50)} />
      </div>
      <div className="text-xs text-slate-600">
        Not ready nodes {count(cluster.notReadyNodes)} · warning services {count(cluster.warningServices)} · critical services {count(cluster.criticalServices)}
      </div>
      {(cluster.alerts || []).length ? (
        <div className="flex flex-wrap gap-1">
          {cluster.alerts!.map((alert) => <span key={alert} className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-800">{alert}</span>)}
        </div>
      ) : null}
      <PodTable title="Warning and critical services" empty="No warning or critical service in udp." columns={['Service', 'Kind', 'Ready', 'State', 'Reason']} rows={(cluster.services || []).map((row) => [row.name || '', row.kind || '', `${row.ready ?? '—'}/${row.desired ?? '—'}`, row.state || '', row.reason || ''])} />
      <PodTable title="Failed pods" empty="No failed pods." columns={['Pod', 'Phase', 'Restarts']} rows={(cluster.failedPods || []).map((row) => [row.name || '', row.phase || '', String(row.restarts ?? 0)])} />
      <PodTable title="High restart pods" empty="No pod is over the restart threshold." columns={['Pod', 'Restarts', 'CPU', 'Memory Mi']} rows={(cluster.highRestartPods || []).map((row) => [row.name || '', String(row.restarts ?? 0), row.cpu == null ? '—' : String(row.cpu), row.memoryMi == null ? '—' : String(row.memoryMi)])} />
      <PodTable title="Resource hotspots" empty="No pod metrics in this sweep." columns={['Pod', 'CPU', 'Memory Mi', 'Restarts']} rows={(cluster.hotspots || []).map((row) => [row.name || '', row.cpu == null ? '—' : String(row.cpu), row.memoryMi == null ? '—' : String(row.memoryMi), String(row.restarts ?? 0)])} />
    </section>
  );
}

function PodTable({ title, empty, columns, rows }: { title: string; empty: string; columns: string[]; rows: string[][] }) {
  return (
    <div>
      <div className="mb-1 text-xs font-bold text-slate-800">{title}</div>
      {rows.length === 0 ? <div className="text-xs text-slate-500">{empty}</div> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-[10px] uppercase tracking-wide text-slate-400">
                {columns.map((column) => <th key={column} className="px-2 py-1 font-bold">{column}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index} className="border-t border-slate-100">
                  {row.map((cell, cellIndex) => <td key={cellIndex} className="max-w-xs truncate px-2 py-1 text-slate-800" title={cell}>{cell || '—'}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

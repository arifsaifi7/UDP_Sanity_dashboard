import { useMemo, useState } from 'react';

export interface OcpPod {
  name: string;
  namespace: string;
  phase: string;
  ready: boolean;
  restarts: number;
  cpu: number | null;
  memoryMi: number | null;
}

export interface OcpCluster {
  id: string;
  short?: string;
  label?: string;
  total: number | null;
  running: number | null;
  notReady: number | null;
  failed: number | null;
  restarts?: number | null;
  healthPct: number | null;
  cpuPct?: number | null;
  memoryPct?: number | null;
  storagePct?: number | null;
  readyNodes?: number | null;
  notReadyNodes?: number | null;
  riskScore?: number | null;
  alerts?: string[];
  failedPods?: OcpPod[];
  highRestartPods?: OcpPod[];
  hotspots?: OcpPod[];
  error?: string | null;
}

export interface OcpTrendPoint {
  t: string;
  id: string;
  namespace?: string;
  cpu: number | null;
  memory: number | null;
  storage: number | null;
  health: number | null;
  restarts?: number | null;
  risk: number | null;
}

export interface OcpHealth {
  error?: string;
  namespace?: string;
  namespaces?: string[];
  restartThreshold?: number;
  clusters?: OcpCluster[];
  overall?: {
    healthPct: number | null;
    total: number;
    running: number;
    notReady: number;
    failed: number;
    restarts?: number;
    cpuPct?: number | null;
    memoryPct?: number | null;
    storagePct?: number | null;
    riskScore?: number | null;
    readyNodes?: number | null;
    notReadyNodes?: number | null;
    highRestarts?: number;
  } | null;
  trend?: OcpTrendPoint[];
}

function tone(kind: 'good' | 'warn' | 'bad' | 'none', dark: boolean) {
  if (kind === 'good') return dark ? 'text-emerald-200' : 'text-emerald-800';
  if (kind === 'warn') return dark ? 'text-amber-200' : 'text-amber-800';
  if (kind === 'bad') return dark ? 'text-rose-200' : 'text-rose-700';
  return dark ? 'text-slate-300' : 'text-slate-600';
}

function healthKind(value: number | null | undefined): 'good' | 'warn' | 'bad' | 'none' {
  if (value == null) return 'none';
  if (value >= 90) return 'good';
  if (value >= 75) return 'warn';
  return 'bad';
}

function loadKind(value: number | null | undefined, warnAt: number, badAt: number): 'good' | 'warn' | 'bad' | 'none' {
  if (value == null) return 'none';
  if (value > badAt) return 'bad';
  if (value > warnAt) return 'warn';
  return 'good';
}

function riskKind(value: number | null | undefined): 'good' | 'warn' | 'bad' | 'none' {
  if (value == null) return 'none';
  if (value <= 20) return 'good';
  if (value <= 50) return 'warn';
  return 'bad';
}

function pctText(value: number | null | undefined) {
  return value == null ? '—' : `${value}%`;
}

function PodDetail({ cluster, podKey, dark, muted }: { cluster: OcpCluster; podKey: string; dark: boolean; muted: string }) {
  const pod = [...(cluster.failedPods || []), ...(cluster.highRestartPods || []), ...(cluster.hotspots || [])].find((item) => `${item.namespace}/${item.name}` === podKey);
  if (!pod) return null;
  return (
    <div className={`mt-2 rounded-lg border px-3 py-2 text-xs ${dark ? 'border-slate-700 bg-slate-950' : 'border-slate-200 bg-white'}`}>
      <div className="font-bold">{pod.name}</div>
      <div className={muted}>
        Namespace {pod.namespace || '—'} · phase {pod.phase} · {pod.ready ? 'containers ready' : 'containers not ready'} · restarts {pod.restarts}
        {pod.cpu != null ? ` · CPU ${pod.cpu} cores` : ''}
        {pod.memoryMi != null ? ` · memory ${pod.memoryMi} Mi` : ''}
      </div>
    </div>
  );
}

function TrendLines({ points, dark }: { points: OcpTrendPoint[]; dark: boolean }) {
  const width = 640;
  const height = 160;
  const pad = 16;
  const series = useMemo(() => {
    const ids = [...new Set(points.map((point) => point.id))];
    return ids.map((id) => ({
      id,
      rows: points.filter((point) => point.id === id).slice().sort((a, b) => Date.parse(a.t) - Date.parse(b.t)),
    }));
  }, [points]);
  if (series.every((item) => item.rows.length < 2)) {
    return <div className={`py-6 text-xs ${dark ? 'text-slate-300' : 'text-slate-600'}`}>The 24-hour line starts as samples are saved. The first points appear within five minutes of this view staying open.</div>;
  }
  const stamps = points.map((point) => Date.parse(point.t)).filter((value) => Number.isFinite(value));
  const earliest = stamps.length ? Math.min(...stamps) : 0;
  const latest = stamps.length ? Math.max(...stamps) : 1;
  const span = Math.max(latest - earliest, 1);
  const pathFor = (rows: OcpTrendPoint[], color: string) => {
    const usable = rows.filter((row) => row.health != null && Number.isFinite(Date.parse(row.t)));
    if (usable.length < 2) return null;
    const d = usable.map((row, index) => {
      const x = pad + ((width - pad * 2) * (Date.parse(row.t) - earliest)) / span;
      const y = pad + ((height - pad * 2) * (100 - (row.health || 0))) / 100;
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }).join(' ');
    return <path key={color} d={d} fill="none" stroke={color} strokeWidth="2" />;
  };
  const colors = ['#38bdf8', '#a78bfa'];
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-40 w-full">
      {[0, 50, 100].map((mark) => {
        const y = pad + ((height - pad * 2) * (100 - mark)) / 100;
        return <line key={mark} x1={pad} x2={width - pad} y1={y} y2={y} stroke={dark ? '#334155' : '#e2e8f0'} />;
      })}
      {series.map((item, index) => pathFor(item.rows, colors[index % colors.length]))}
    </svg>
  );
}

function PodTable({
  title,
  rows,
  dark,
  muted,
  selected,
  onSelect,
}: {
  title: string;
  rows: OcpPod[];
  dark: boolean;
  muted: string;
  selected: string;
  onSelect: (pod: OcpPod) => void;
}) {
  return (
    <div>
      <div className="mb-1 text-xs font-bold">{title}</div>
      {rows.length === 0 ? <div className={`text-xs ${muted}`}>None in this namespace.</div> : (
        <div className="space-y-1">
          {rows.map((pod) => {
            const key = `${pod.namespace}/${pod.name}`;
            return (
              <button
                key={key}
                type="button"
                className={`block w-full rounded-md border px-2 py-1 text-left text-xs ${selected === key ? (dark ? 'border-sky-400 bg-slate-800' : 'border-sky-600 bg-sky-50') : (dark ? 'border-slate-700 bg-slate-950' : 'border-slate-200 bg-white')}`}
                onClick={() => onSelect(pod)}
              >
                <span className="font-bold">{pod.name}</span>
                <span className={`ml-2 ${muted}`}>{pod.namespace} · {pod.phase} · restarts {pod.restarts}{pod.cpu != null ? ` · ${pod.cpu} cpu` : ''}{pod.memoryMi != null ? ` · ${pod.memoryMi} Mi` : ''}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function OpsOcpBoard({
  data,
  dark,
  muted,
  panel,
  namespace,
  onNamespace,
}: {
  data: OcpHealth | null;
  dark: boolean;
  muted: string;
  panel: string;
  namespace: string;
  onNamespace: (namespace: string) => void;
}) {
  const [clusterId, setClusterId] = useState('');
  const [podKey, setPodKey] = useState('');
  const clusters = data?.clusters || [];
  const selected = clusters.find((cluster) => cluster.id === clusterId) || null;
  const overall = data?.overall;
  const names = data?.namespaces?.length ? data.namespaces : ['udp', 'all'];
  const alerts = clusters.flatMap((cluster) => (cluster.alerts || []).map((alert) => `${cluster.short || cluster.id}: ${alert}`));
  const tiles = [
    { label: 'Overall Cluster Health', value: pctText(overall?.healthPct), kind: healthKind(overall?.healthPct) },
    { label: 'CPU Utilization', value: pctText(overall?.cpuPct), kind: loadKind(overall?.cpuPct, 70, 85) },
    { label: 'Memory Utilization', value: pctText(overall?.memoryPct), kind: loadKind(overall?.memoryPct, 70, 85) },
    { label: 'Pod Status', value: overall ? `${overall.running}/${overall.total}` : '—', kind: overall && overall.failed ? 'bad' : overall && overall.notReady ? 'warn' : overall ? 'good' : 'none' },
    { label: 'Node Status', value: overall?.readyNodes == null ? '—' : `${overall.readyNodes} ready`, kind: overall?.notReadyNodes ? 'bad' : overall?.readyNodes != null ? 'good' : 'none' },
    { label: 'Restart Count', value: overall?.restarts == null ? '—' : String(overall.restarts), kind: overall?.highRestarts ? 'bad' : 'good' },
    { label: 'Storage Utilization', value: pctText(overall?.storagePct), kind: loadKind(overall?.storagePct, 75, 90) },
    { label: 'Cluster Risk Score', value: overall?.riskScore == null ? '—' : String(overall.riskScore), kind: riskKind(overall?.riskScore) },
  ];

  return (
    <section className={`rounded-xl border p-3 ${panel}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-bold">OpenShift Cluster Health detection</div>
          <div className={`text-xs ${muted}`}>N1 and N2 · green healthy, amber warning, red critical. CPU alerts above 85%, memory above 85%, storage above 90%, pod restarts above {data?.restartThreshold || 5}.</div>
        </div>
        <label className={`flex items-center gap-2 text-xs font-bold ${muted}`}>
          Namespace
          <select
            value={namespace}
            onChange={(event) => onNamespace(event.target.value)}
            className={dark ? 'rounded-md border border-slate-600 bg-slate-950 px-2 py-1 text-slate-100' : 'rounded-md border border-slate-300 bg-white px-2 py-1 text-slate-900'}
          >
            {names.map((name) => <option key={name} value={name}>{name === 'all' ? 'All namespaces' : name}</option>)}
          </select>
        </label>
      </div>
      {data?.error && !clusters.length ? <div className={`mb-2 text-xs ${muted}`}>{data.error}</div> : null}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className={`rounded-lg border px-2.5 py-2 ${dark ? 'border-slate-700 bg-slate-950' : 'border-slate-200 bg-slate-50'}`}>
            <div className={`text-[11px] font-bold ${muted}`}>{tile.label}</div>
            <div className={`mt-1 text-lg font-bold tabular-nums leading-none ${tone(tile.kind, dark)}`}>{tile.value}</div>
          </div>
        ))}
      </div>
      {alerts.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {alerts.map((alert) => <span key={alert} className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${dark ? 'bg-rose-950 text-rose-100' : 'bg-rose-50 text-rose-800'}`}>{alert}</span>)}
        </div>
      ) : null}
      <div className="mt-3 grid gap-2 lg:grid-cols-2">
        {clusters.map((cluster) => (
          <button
            key={cluster.id}
            type="button"
            className={`rounded-lg border p-2.5 text-left ${clusterId === cluster.id ? (dark ? 'border-sky-400 bg-slate-950' : 'border-sky-600 bg-sky-50') : (dark ? 'border-slate-700 bg-slate-950' : 'border-slate-200 bg-slate-50')}`}
            onClick={() => {
              setClusterId((current) => (current === cluster.id ? '' : cluster.id));
              setPodKey('');
            }}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-bold">{cluster.short || cluster.label || cluster.id}</span>
              <span className={`text-sm font-bold tabular-nums ${tone(healthKind(cluster.healthPct), dark)}`}>{pctText(cluster.healthPct)} health</span>
            </div>
            {cluster.total == null ? <div className={`mt-1 text-xs ${muted}`}>{cluster.error || 'No live summary'}</div> : (
              <div className={`mt-1 text-xs ${muted}`}>
                Ready nodes {cluster.readyNodes ?? '—'} · not ready {cluster.notReadyNodes ?? '—'} · failed pods {cluster.failed ?? 0} · restarts {cluster.restarts ?? 0}
                <br />
                CPU {pctText(cluster.cpuPct)} · memory {pctText(cluster.memoryPct)} · storage {pctText(cluster.storagePct)} · risk {cluster.riskScore ?? '—'}
              </div>
            )}
          </button>
        ))}
      </div>
      {selected && selected.total != null ? (
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          <PodTable title="Failed pods" rows={selected.failedPods || []} dark={dark} muted={muted} selected={podKey} onSelect={(pod) => setPodKey(`${pod.namespace}/${pod.name}`)} />
          <PodTable title="High restart pods" rows={selected.highRestartPods || []} dark={dark} muted={muted} selected={podKey} onSelect={(pod) => setPodKey(`${pod.namespace}/${pod.name}`)} />
          <PodTable title="Resource hotspots" rows={selected.hotspots || []} dark={dark} muted={muted} selected={podKey} onSelect={(pod) => setPodKey(`${pod.namespace}/${pod.name}`)} />
        </div>
      ) : null}
      {selected && podKey ? (
        <PodDetail cluster={selected} podKey={podKey} dark={dark} muted={muted} />
      ) : null}
      <div className="mt-3">
        <div className="text-xs font-bold">Last 24-hour trend</div>
        <div className={`text-[11px] ${muted}`}>Health % for each cluster. CPU, memory, and storage stay on the tiles above.</div>
        <TrendLines points={data?.trend || []} dark={dark} />
        <div className={`flex gap-3 text-[11px] ${muted}`}>
          <span className="text-sky-500">n1ocp-pclus-01</span>
          <span className="text-violet-500">n2ocp-pclus-02</span>
        </div>
      </div>
    </section>
  );
}

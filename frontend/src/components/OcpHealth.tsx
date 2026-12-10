import { FormEvent, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import api, { requestError } from '../lib/api';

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
  needsLogin?: boolean;
  loginUser?: string;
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

function wash(className: string) {
  if (className.includes('rose')) return 'border-rose-200 bg-rose-50';
  if (className.includes('amber')) return 'border-amber-200 bg-amber-50';
  return className.includes('emerald') ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200 bg-white';
}

function countTone(value?: number | null) {
  if (value == null) return 'text-slate-900';
  if (value > 0) return 'text-rose-700';
  return 'text-emerald-700';
}

function warnTone(value?: number | null) {
  if (value == null) return 'text-slate-900';
  if (value > 0) return 'text-amber-800';
  return 'text-emerald-700';
}

export default function OcpHealth({ refreshKey }: { refreshKey: number }) {
  const [data, setData] = useState<OcpPayload | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [userEdited, setUserEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loginError, setLoginError] = useState('');

  const load = () => api.get<OcpPayload>('/ocp/health', { params: { namespace: 'udp' } }).then((response) => {
    setData(response.data || null);
  }).catch((error: any) => {
    setData({ error: error?.response?.data?.error || 'OpenShift health is unavailable', clusters: [] });
  });

  useEffect(() => {
    let stop = false;
    const run = () => {
      api.get<OcpPayload>('/ocp/health', { params: { namespace: 'udp' } }).then((response) => {
        if (!stop) setData(response.data || null);
      }).catch((error: any) => {
        if (!stop) setData({ error: error?.response?.data?.error || 'OpenShift health is unavailable', clusters: [] });
      });
    };
    run();
    const timer = window.setInterval(run, 60000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [refreshKey]);

  useEffect(() => {
    if (!userEdited && data?.loginUser) setUsername(data.loginUser);
  }, [data?.loginUser, userEdited]);

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    const submitted = password;
    setPassword('');
    setBusy(true);
    setLoginError('');
    try {
      const response = await api.post<{ clusters?: Array<{ id: string; ok: boolean; error?: string }> }>(
        '/ocp/login',
        { username: username.trim(), password: submitted },
        { timeout: 70000 }
      );
      const failed = (response.data?.clusters || []).filter((row) => !row.ok);
      if (failed.length) setLoginError(failed.map((row) => row.error || `${row.id} was not signed in`).join(' '));
      await load();
    } catch (err) {
      setLoginError(requestError(err, 'Airtel sign-in failed'));
    } finally {
      setBusy(false);
    }
  };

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
        {data?.needsLogin ? (
          <form className="mt-3 grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-end" onSubmit={signIn} autoComplete="off">
            <div>
              <label className="label">Airtel user</label>
              <input
                className="input"
                name="ocp-airtel-user"
                autoComplete="off"
                value={username}
                onChange={(event) => {
                  setUserEdited(true);
                  setUsername(event.target.value);
                }}
                required
              />
            </div>
            <div>
              <label className="label">Airtel password</label>
              <input
                className="input"
                name="ocp-airtel-pass"
                autoComplete="new-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </div>
            <button type="submit" className="btn-primary h-9 px-4" disabled={busy}>
              {busy ? <span className="inline-flex items-center gap-2"><Loader2 className="animate-spin" size={14} /> Signing in</span> : 'Sign in'}
            </button>
            <div className="md:col-span-3 text-xs text-slate-500">
              The cluster token is missing or has expired. The password is used once to request a token and is not stored.
              {loginError ? <div className="mt-1 text-sm text-rose-700">{loginError}</div> : null}
            </div>
          </form>
        ) : null}
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8">
          <Tile label="Health" value={pct(overall?.healthPct)} className={tone(overall?.healthPct == null ? null : 100 - overall.healthPct, 15, 30)} />
          <Tile label="Pods" value={overall?.total == null ? '—' : `${count(overall.running)}/${count(overall.total)}`} className="text-slate-900" />
          <Tile label="Not ready" value={count(overall?.notReady)} className={warnTone(overall?.notReady)} />
          <Tile label="Failed" value={count(overall?.failed)} className={countTone(overall?.failed)} />
          <Tile label="Restarts" value={count(overall?.restarts)} className={warnTone(overall?.restarts)} />
          <Tile label="CPU" value={pct(overall?.cpuPct)} className={tone(overall?.cpuPct)} />
          <Tile label="Memory" value={pct(overall?.memoryPct)} className={tone(overall?.memoryPct)} />
          <Tile label="Storage" value={pct(overall?.storagePct)} className={tone(overall?.storagePct, 75, 90)} />
        </div>
        <PodMix running={overall?.running} notReady={overall?.notReady} failed={overall?.failed} />
        <div className="mt-2 text-xs font-semibold text-slate-600">
          Nodes ready <span className="text-emerald-700">{count(overall?.readyNodes)}</span>
          {' · '}not ready <span className={warnTone(overall?.notReadyNodes)}>{count(overall?.notReadyNodes)}</span>
          {' · '}risk <span className={tone(overall?.riskScore, 25, 50)}>{count(overall?.riskScore)}</span>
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
    <div className={`rounded-lg border px-3 py-2 ${wash(className)}`}>
      <div className="text-[11px] font-bold text-slate-500">{label}</div>
      <div className={`text-lg font-bold tabular-nums ${className}`}>{value}</div>
    </div>
  );
}

function PodMix({ running, notReady, failed }: { running?: number | null; notReady?: number | null; failed?: number | null }) {
  const parts = [
    { key: 'running', label: 'Running', value: Math.max(0, Number(running) || 0), color: '#10B981', text: '#FFFFFF' },
    { key: 'notReady', label: 'Not ready', value: Math.max(0, Number(notReady) || 0), color: '#FACC15', text: '#000000' },
    { key: 'failed', label: 'Failed', value: Math.max(0, Number(failed) || 0), color: '#EF4444', text: '#FFFFFF' },
  ];
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  if (!total) return null;
  return (
    <div className="mt-3">
      <div className="mb-1 flex flex-wrap gap-x-4 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {parts.map((part) => (
          <span key={part.key} className="inline-flex items-center gap-1.5">
            <span className="h-3 w-5 rounded-full" style={{ background: part.color }} />
            {part.label}
          </span>
        ))}
      </div>
      <div className="flex h-5 w-full overflow-hidden rounded-full bg-slate-200" title={parts.map((part) => `${part.label} ${part.value}`).join(' · ')}>
        {parts.filter((part) => part.value > 0).map((part, index) => (
          <div
            key={part.key}
            className="flex items-center justify-center text-[13px] font-bold leading-none"
            style={{ flex: `${part.value} 1 0%`, minWidth: 6, background: part.color, color: part.text, borderLeft: index > 0 ? '2px solid #FFFFFF' : undefined }}
          >
            {part.value / total >= 0.08 ? part.value.toLocaleString('en-IN') : ''}
          </div>
        ))}
      </div>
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
        <div className={`rounded-full border px-3 py-1 text-xl font-bold tabular-nums ${wash(tone(cluster.healthPct == null ? null : 100 - (cluster.healthPct || 0), 15, 30))} ${tone(cluster.healthPct == null ? null : 100 - (cluster.healthPct || 0), 15, 30)}`}>{pct(cluster.healthPct)}</div>
      </div>
      {cluster.error ? <div className="text-sm text-rose-700">{cluster.error}</div> : null}
      <PodMix running={cluster.running} notReady={cluster.notReady} failed={cluster.failed} />
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
        <Tile label="Running" value={cluster.total == null ? '—' : `${count(cluster.running)}/${count(cluster.total)}`} className="text-emerald-700" />
        <Tile label="Not ready" value={count(cluster.notReady)} className={warnTone(cluster.notReady)} />
        <Tile label="Failed pods" value={count(cluster.failed)} className={countTone(cluster.failed)} />
        <Tile label="Restarts" value={count(cluster.restarts)} className={warnTone(cluster.restarts)} />
        <Tile label="CPU" value={pct(cluster.cpuPct)} className={tone(cluster.cpuPct)} />
        <Tile label="Memory" value={pct(cluster.memoryPct)} className={tone(cluster.memoryPct)} />
        <Tile label="Storage" value={pct(cluster.storagePct)} className={tone(cluster.storagePct, 75, 90)} />
        <Tile label="Nodes" value={cluster.readyNodes == null ? '—' : `${count(cluster.readyNodes)} ready`} className="text-emerald-700" />
        <Tile label="Risk" value={count(cluster.riskScore)} className={tone(cluster.riskScore, 25, 50)} />
      </div>
      <div className="text-xs font-semibold text-slate-600">
        Not ready nodes <span className={warnTone(cluster.notReadyNodes)}>{count(cluster.notReadyNodes)}</span>
        {' · '}warning services <span className={warnTone(cluster.warningServices)}>{count(cluster.warningServices)}</span>
        {' · '}critical services <span className={countTone(cluster.criticalServices)}>{count(cluster.criticalServices)}</span>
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
              {rows.map((row, index) => {
                const text = row.join(' ').toLowerCase();
                const band = text.includes('critical') || text.includes('failed') ? 'bg-rose-50 text-rose-800' : text.includes('warning') ? 'bg-amber-50 text-amber-900' : 'text-slate-800';
                return (
                  <tr key={index} className={`border-t border-slate-100 ${band}`}>
                    {row.map((cell, cellIndex) => <td key={cellIndex} className="max-w-xs truncate px-2 py-1 font-semibold" title={cell}>{cell || '—'}</td>)}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

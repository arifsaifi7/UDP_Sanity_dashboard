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

type Band = 'healthy' | 'warning' | 'critical' | 'ungraded';

const BAND_LABEL: Record<Band, string> = {
  healthy: 'Healthy',
  warning: 'Warning',
  critical: 'Critical',
  ungraded: 'Not graded',
};

const BAND_COLOR: Record<Band, string> = {
  healthy: '#059669',
  warning: '#d97706',
  critical: '#e11d48',
  ungraded: '#94a3b8',
};

const BAND_BADGE: Record<Band, string> = {
  healthy: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  critical: 'border-rose-200 bg-rose-50 text-rose-700',
  ungraded: 'border-slate-200 bg-slate-50 text-slate-500',
};

function healthBand(health?: number | null, failed?: number | null, notReady?: number | null): Band {
  if (health == null && failed == null && notReady == null) return 'ungraded';
  if ((failed || 0) > 0 || (health != null && health < 70)) return 'critical';
  if ((notReady || 0) > 0 || (health != null && health < 85)) return 'warning';
  return 'healthy';
}

function loadBand(value?: number | null, warn = 70, crit = 85): Band {
  if (value == null) return 'ungraded';
  if (value >= crit) return 'critical';
  if (value >= warn) return 'warning';
  return 'healthy';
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
  const summaryBand = healthBand(overall?.healthPct, overall?.failed, overall?.notReady);

  return (
    <div className="space-y-3">
      <div className="card px-4 py-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Executive summary</div>
            <div className="text-sm font-semibold text-slate-900">OpenShift OCP Health</div>
            <div className="text-xs text-slate-500">
              {overall?.healthPct == null ? 'No graded cluster yet' : `${Math.round(overall.healthPct)}% of pods are running`}
              {' · '}
              Highest <span className={`rounded-full border px-1.5 py-0.5 text-[11px] font-semibold ${BAND_BADGE[summaryBand]}`}>{BAND_LABEL[summaryBand]}</span>
              {' · '}
              UDP project on N1 and N2
              {data?.fetchedAt ? ` · ${new Date(data.fetchedAt).toLocaleTimeString()}` : ''}
              {data?.restartThreshold ? ` · restart warning after ${data.restartThreshold}` : ''}
            </div>
          </div>
          <PodMix running={overall?.running} notReady={overall?.notReady} failed={overall?.failed} />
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
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
          <Tile label="Health" value={pct(overall?.healthPct)} hint={BAND_LABEL[summaryBand]} />
          <Tile label="Pods" value={overall?.total == null ? '—' : `${count(overall.running)}/${count(overall.total)}`} hint="Running of total" />
          <Tile label="Not ready" value={count(overall?.notReady)} hint={(overall?.notReady || 0) > 0 ? 'Pods waiting' : 'None'} />
          <Tile label="Failed" value={count(overall?.failed)} hint={(overall?.failed || 0) > 0 ? 'Needs review' : 'None'} />
          <Tile label="Restarts" value={count(overall?.restarts)} hint={data?.restartThreshold ? `Warning after ${data.restartThreshold}` : 'Pod restarts'} />
          <Tile label="CPU" value={pct(overall?.cpuPct)} hint={BAND_LABEL[loadBand(overall?.cpuPct)]} />
          <Tile label="Memory" value={pct(overall?.memoryPct)} hint={BAND_LABEL[loadBand(overall?.memoryPct)]} />
          <Tile label="Storage" value={pct(overall?.storagePct)} hint={BAND_LABEL[loadBand(overall?.storagePct, 75, 90)]} />
          <Tile label="Nodes ready" value={count(overall?.readyNodes)} hint="Ready nodes" />
          <Tile label="Nodes not ready" value={count(overall?.notReadyNodes)} hint={(overall?.notReadyNodes || 0) > 0 ? 'Needs review' : 'None'} />
          <Tile label="Risk" value={count(overall?.riskScore)} hint={BAND_LABEL[loadBand(overall?.riskScore, 25, 50)]} />
        </div>
      </div>

      <div className="grid gap-3 xl:grid-cols-2">
        {clusters.map((cluster) => <ClusterCard key={cluster.id} cluster={cluster} />)}
        {!clusters.length && !data?.error ? <div className="text-xs text-slate-500">Waiting for the cluster summary.</div> : null}
      </div>
    </div>
  );
}

function Tile({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
      <div className="text-xl font-bold leading-tight text-slate-900">{value}</div>
      <div className="truncate text-[11px] text-slate-500">{hint}</div>
    </div>
  );
}

function PodMix({ running, notReady, failed }: { running?: number | null; notReady?: number | null; failed?: number | null }) {
  const parts = [
    { key: 'running', label: 'Running', value: Math.max(0, Number(running) || 0), color: BAND_COLOR.healthy },
    { key: 'notReady', label: 'Not ready', value: Math.max(0, Number(notReady) || 0), color: BAND_COLOR.warning },
    { key: 'failed', label: 'Failed', value: Math.max(0, Number(failed) || 0), color: BAND_COLOR.critical },
  ];
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  return (
    <div className="min-w-[180px] flex-1">
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
        {parts.map((part) => (
          <span key={part.key} className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: part.color }} />
            {part.label}
          </span>
        ))}
      </div>
      <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100" title={parts.map((part) => `${part.label} ${part.value}`).join(' · ')}>
        {total ? parts.filter((part) => part.value > 0).map((part) => (
          <div key={part.key} style={{ width: `${(part.value / total) * 100}%`, background: part.color }} />
        )) : null}
      </div>
    </div>
  );
}

function Meter({ label, value, band }: { label: string; value?: number | null; band: Band }) {
  const width = value == null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div>
      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
        <span className="truncate">{label}</span>
        <span className="font-semibold text-slate-900">{pct(value)}</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full" style={{ width: `${width}%`, background: BAND_COLOR[band] }} />
      </div>
    </div>
  );
}

function ClusterCard({ cluster }: { cluster: Cluster }) {
  const band = cluster.error ? 'critical' : healthBand(cluster.healthPct, cluster.failed, cluster.notReady);
  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-end justify-between gap-3 px-4 py-3">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Node</div>
          <div className="text-sm font-semibold text-slate-900">{cluster.short || cluster.id}</div>
          <div className="text-xs text-slate-500">
            {cluster.healthPct == null ? 'No graded pods yet' : `${Math.round(cluster.healthPct)}% of pods are running`}
            {' · '}
            {cluster.label || 'UDP project'}
          </div>
        </div>
        <span className={`rounded-full border px-1.5 py-0.5 text-[11px] font-semibold ${BAND_BADGE[band]}`}>{BAND_LABEL[band]}</span>
      </div>
      <div className="space-y-3 px-4 pb-4">
      {cluster.error ? <div className="text-sm text-rose-700">{cluster.error}</div> : null}
      <PodMix running={cluster.running} notReady={cluster.notReady} failed={cluster.failed} />
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
        <Tile label="Running" value={cluster.total == null ? '—' : `${count(cluster.running)}/${count(cluster.total)}`} hint="Running of total" />
        <Tile label="Not ready" value={count(cluster.notReady)} hint={(cluster.notReady || 0) > 0 ? 'Pods waiting' : 'None'} />
        <Tile label="Failed pods" value={count(cluster.failed)} hint={(cluster.failed || 0) > 0 ? 'Needs review' : 'None'} />
        <Tile label="Restarts" value={count(cluster.restarts)} hint={(cluster.restarts || 0) > 0 ? 'Near the line' : 'None'} />
        <Tile label="Nodes" value={cluster.readyNodes == null ? '—' : `${count(cluster.readyNodes)} ready`} hint={`${count(cluster.notReadyNodes)} not ready`} />
        <Tile label="Risk" value={count(cluster.riskScore)} hint={BAND_LABEL[loadBand(cluster.riskScore, 25, 50)]} />
        <Tile label="Warning services" value={count(cluster.warningServices)} hint={(cluster.warningServices || 0) > 0 ? 'Near the line' : 'None'} />
        <Tile label="Critical services" value={count(cluster.criticalServices)} hint={(cluster.criticalServices || 0) > 0 ? 'Needs review' : 'None'} />
      </div>
      <div className="space-y-1.5">
        <Meter label="CPU" value={cluster.cpuPct} band={loadBand(cluster.cpuPct)} />
        <Meter label="Memory" value={cluster.memoryPct} band={loadBand(cluster.memoryPct)} />
        <Meter label="Storage" value={cluster.storagePct} band={loadBand(cluster.storagePct, 75, 90)} />
      </div>
      {(cluster.alerts || []).length ? (
        <div className="grid gap-2">
          {cluster.alerts!.map((alert) => (
            <div key={alert} className="rounded-lg border border-rose-100 bg-rose-50/60 px-3 py-2 text-sm font-semibold text-slate-900">{alert}</div>
          ))}
        </div>
      ) : null}
      <PodTable title="Warning and critical services" empty="No warning or critical service in udp." columns={['Service', 'Kind', 'Ready', 'State', 'Reason']} rows={(cluster.services || []).map((row) => [row.name || '', row.kind || '', `${row.ready ?? '—'}/${row.desired ?? '—'}`, row.state || '', row.reason || ''])} />
      <PodTable title="Failed pods" empty="No failed pods." columns={['Pod', 'Phase', 'Restarts']} rows={(cluster.failedPods || []).map((row) => [row.name || '', row.phase || '', String(row.restarts ?? 0)])} />
      <PodTable title="High restart pods" empty="No pod is over the restart threshold." columns={['Pod', 'Restarts', 'CPU', 'Memory Mi']} rows={(cluster.highRestartPods || []).map((row) => [row.name || '', String(row.restarts ?? 0), row.cpu == null ? '—' : String(row.cpu), row.memoryMi == null ? '—' : String(row.memoryMi)])} />
      <PodTable title="Resource hotspots" empty="No pod metrics in this sweep." columns={['Pod', 'CPU', 'Memory Mi', 'Restarts']} rows={(cluster.hotspots || []).map((row) => [row.name || '', row.cpu == null ? '—' : String(row.cpu), row.memoryMi == null ? '—' : String(row.memoryMi), String(row.restarts ?? 0)])} />
      </div>
    </section>
  );
}

function PodTable({ title, empty, columns, rows }: { title: string; empty: string; columns: string[]; rows: string[][] }) {
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{title}</div>
      {rows.length === 0 ? <div className="text-xs text-slate-500">{empty}</div> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                {columns.map((column) => <th key={column} className="px-2 py-1">{column}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const text = row.join(' ').toLowerCase();
                const band = text.includes('critical') || text.includes('failed') ? 'bg-rose-50/60' : text.includes('warning') ? 'bg-amber-50/70' : '';
                return (
                  <tr key={index} className={`border-b border-slate-100 last:border-b-0 ${band}`}>
                    {row.map((cell, cellIndex) => <td key={cellIndex} className="max-w-xs truncate px-2 py-1 text-[13px] font-bold text-slate-800" title={cell}>{cell || '—'}</td>)}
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

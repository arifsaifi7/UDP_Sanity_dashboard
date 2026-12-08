import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Bell,
  Boxes,
  Database,
  Download,
  Moon,
  RefreshCcw,
  ShieldCheck,
  Sun,
  Workflow,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../lib/api';
import type { Scenario } from '../lib/types';
import { gradeScenario, nocBrief, tallyBands } from './CategoryVisibility';

const OpsCharts = lazy(() => import('./OpsCharts'));

interface JobStatus {
  id: string;
  name?: string;
  enabled?: boolean;
  last_run_status?: string | null;
  running?: boolean;
}

interface AlertRow {
  id: string;
  created_at?: string;
  scenario_name?: string;
  category?: string;
  level?: string;
  status?: string;
  value?: string;
  resolved_at?: string | null;
  acknowledged_by?: string | null;
}

interface QueueDirectory {
  fetchedAt?: string;
  stale?: boolean;
  attention?: number;
  vpns?: Array<{ name: string; state?: string; messages?: number; spoolPct?: number }>;
  queues?: Array<{ messages?: number | null; spoolPct?: number | null; health?: string }>;
}

interface LinkItem {
  id: string;
  label: string;
  url: string;
}

interface Props {
  scenarios: Scenario[];
  refreshKey: number;
  loading: boolean;
  refreshedAt: Date | null;
  connectionName?: string | null;
  checkQuery: string;
  onCheckQuery: (value: string) => void;
  onRefresh: () => void;
  canSettings: boolean;
  canReco: boolean;
  showCheckFilter?: boolean;
}

function clock(date: Date | null) {
  if (!date) return 'Not refreshed yet';
  return date.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function age(date: Date | null) {
  if (!date) return 'No result yet';
  const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hr ago`;
}

function isNocAlertCategory(category?: string) {
  const name = String(category || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return /^noc alert$/i.test(name);
}

function latestFetch(scenarios: Scenario[]) {
  let latest = 0;
  scenarios.forEach((scenario) => {
    const stamp = Date.parse(scenario.snapshot?.fetchedAt || '');
    if (Number.isFinite(stamp) && stamp > latest) latest = stamp;
  });
  return latest ? new Date(latest) : null;
}

function csvCell(value: unknown) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export default function OpsOverview({
  scenarios,
  refreshKey,
  loading,
  refreshedAt,
  connectionName,
  checkQuery,
  onCheckQuery,
  onRefresh,
  canSettings,
  canReco,
  showCheckFilter = true,
}: Props) {
  const navigate = useNavigate();
  const [dark, setDark] = useState(() => localStorage.getItem('udp_ops_theme') !== 'light');
  const [jobs, setJobs] = useState<JobStatus[]>([]);
  const [jobsError, setJobsError] = useState('');
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [solace, setSolace] = useState<QueueDirectory | null>(null);
  const [solaceError, setSolaceError] = useState('');
  const [links, setLinks] = useState<LinkItem[]>([]);
  const baseline = useRef<Record<string, number> | null>(null);
  const [trend, setTrend] = useState<Record<string, number>>({});

  const counts = tallyBands(scenarios);
  const graded = counts.healthy + counts.warning + counts.critical;
  const healthPct = graded ? Math.round((counts.healthy / graded) * 100) : null;
  const lobs = useMemo(() => {
    const names = new Set<string>();
    scenarios.forEach((scenario) => {
      const lob = (scenario.lob || '').trim();
      if (lob) names.add(lob);
    });
    return [...names];
  }, [scenarios]);
  const running = jobs.filter((job) => job.running).length;
  const failed = jobs.filter((job) => /fail|error/i.test(String(job.last_run_status || ''))).length;
  const enabledJobs = jobs.filter((job) => job.enabled !== false).length;
  const openAlerts = alerts.filter((row) => !row.resolved_at && /^(queued|sending|failed)$/i.test(String(row.status || ''))).length;
  const withResult = scenarios.filter((scenario) => (scenario.snapshot?.rows?.length || 0) > 0).length;
  const fetched = latestFetch(scenarios);
  const now = Date.now();
  const alertsLastHour = alerts.filter((row) => {
    const stamp = Date.parse(row.created_at || '');
    return Number.isFinite(stamp) && stamp >= now - 3600000;
  }).length;
  const alertsPrevHour = alerts.filter((row) => {
    const stamp = Date.parse(row.created_at || '');
    return Number.isFinite(stamp) && stamp >= now - 7200000 && stamp < now - 3600000;
  }).length;
  const queueCount = solace?.queues?.length || 0;
  const attention = solace?.attention || 0;
  const waitingMessages = (solace?.queues || []).reduce((sum, queue) => sum + (Number(queue.messages) || 0), 0);
  const spoolValues = (solace?.queues || []).map((queue) => Number(queue.spoolPct)).filter((value) => Number.isFinite(value));
  const maxSpool = spoolValues.length ? Math.max(...spoolValues) : null;
  const ocpLinks = links.filter((link) => /ocp|openshift/i.test(link.label || ''));

  useEffect(() => {
    let stop = false;
    api.get<JobStatus[]>('/clearance-jobs', { params: { view: 'status' } }).then((response) => {
      if (!stop) {
        setJobs(Array.isArray(response.data) ? response.data : []);
        setJobsError('');
      }
    }).catch(() => {
      if (!stop) setJobsError('Job status is unavailable');
    });
    api.get<AlertRow[]>('/alerts').then((response) => {
      if (!stop) setAlerts(Array.isArray(response.data) ? response.data : []);
    }).catch(() => {
      if (!stop) setAlerts([]);
    });
    api.get<QueueDirectory>('/solace/queues').then((response) => {
      if (!stop) {
        setSolace(response.data || null);
        setSolaceError('');
      }
    }).catch(() => {
      if (!stop) setSolaceError('Solace directory is unavailable');
    });
    api.get<LinkItem[]>('/settings/links').then((response) => {
      if (!stop) setLinks(Array.isArray(response.data) ? response.data : []);
    }).catch(() => {
      if (!stop) setLinks([]);
    });
    return () => {
      stop = true;
    };
  }, [refreshKey]);

  const cards = useMemo(
    () => [
      { key: 'health', label: 'Platform health', value: healthPct == null ? '—' : `${healthPct}%`, numeric: healthPct ?? 0, hint: graded ? `${counts.healthy} of ${graded} graded checks` : 'No graded check yet', tone: 'text-emerald-300', icon: ShieldCheck },
      { key: 'critical', label: 'Critical checks', value: String(counts.critical), numeric: counts.critical, hint: 'From saved thresholds', tone: 'text-rose-300', icon: AlertTriangle },
      { key: 'warning', label: 'Warning checks', value: String(counts.warning), numeric: counts.warning, hint: 'From saved thresholds', tone: 'text-amber-300', icon: AlertTriangle },
      { key: 'incidents', label: 'Open alerts', value: String(openAlerts), numeric: openAlerts, hint: alertsLastHour === alertsPrevHour ? 'Same as the previous hour' : `${alertsLastHour} this hour, ${alertsPrevHour} the hour before`, tone: 'text-rose-300', icon: Bell },
      { key: 'age', label: 'Latest result', value: age(fetched), numeric: fetched ? Math.floor((Date.now() - fetched.getTime()) / 60000) : 0, hint: clock(fetched), tone: 'text-sky-300', icon: Activity },
      { key: 'lobs', label: 'Customer units', value: String(lobs.length || scenarios.length), numeric: lobs.length || scenarios.length, hint: lobs.length ? lobs.join(', ') : `${scenarios.length} checks, no LOB set`, tone: 'text-violet-300', icon: Boxes },
      { key: 'running', label: 'Running jobs', value: String(running), numeric: running, hint: jobsError || `${enabledJobs} workflows enabled`, tone: 'text-sky-300', icon: Workflow },
      { key: 'failed', label: 'Failed jobs', value: String(failed), numeric: failed, hint: jobsError || 'Last run ended in failure', tone: 'text-orange-300', icon: Workflow },
    ],
    [healthPct, graded, counts, openAlerts, alertsLastHour, alertsPrevHour, fetched, lobs, scenarios.length, running, enabledJobs, failed, jobsError]
  );

  const signature = cards.map((card) => card.numeric).join(',');
  useEffect(() => {
    const next: Record<string, number> = {};
    cards.forEach((card) => {
      next[card.key] = card.numeric;
    });
    if (baseline.current) {
      const delta: Record<string, number> = {};
      cards.forEach((card) => {
        delta[card.key] = card.numeric - (baseline.current?.[card.key] ?? card.numeric);
      });
      setTrend(delta);
    }
    baseline.current = next;
  }, [signature]);

  const notes = useMemo(() => {
    const lines: string[] = [];
    if (!connectionName) lines.push('No Oracle connection is active, so checks cannot return live rows.');
    if (counts.critical) lines.push(`${counts.critical} check${counts.critical === 1 ? '' : 's'} are critical under the saved thresholds.`);
    if (counts.warning) lines.push(`${counts.warning} check${counts.warning === 1 ? '' : 's'} are in warning.`);
    if (connectionName && counts.ungraded) lines.push(`${counts.ungraded} check${counts.ungraded === 1 ? ' has' : 's have'} no graded result yet.`);
    if (attention) lines.push(`${attention} Solace queue${attention === 1 ? '' : 's'} need attention in the directory.`);
    if (failed) lines.push(`${failed} workflow${failed === 1 ? '' : 's'} last ended in failure.`);
    if (!lines.length) lines.push(graded ? 'Graded checks are healthy, and no open alert is waiting.' : 'Checks are loaded. Results appear after the active database returns them.');
    lines.push('Host CPU, memory, disk, and OpenShift capacity are not collected here.');
    return lines;
  }, [connectionName, counts, attention, failed, graded]);

  const recent = alerts.slice(0, 6);
  const nocScenarios = useMemo(
    () => scenarios.filter((scenario) => isNocAlertCategory(scenario.category)),
    [scenarios]
  );
  const brief = useMemo(() => nocBrief(nocScenarios), [nocScenarios]);
  const categoryBrief = useMemo(() => {
    const names = [...new Set(nocScenarios.map((scenario) => scenario.category || 'NOC ALERT'))];
    return names.map((name) => {
      const members = nocScenarios.filter((scenario) => (scenario.category || 'NOC ALERT') === name);
      const band = tallyBands(members);
      const flagged = members
        .filter((scenario) => {
          const grade = gradeScenario(scenario);
          return grade === 'critical' || grade === 'warning';
        })
        .map((scenario) => ({ name: scenario.name, band: gradeScenario(scenario) }))
        .sort((a, b) => (a.band === b.band ? a.name.localeCompare(b.name) : a.band === 'critical' ? -1 : 1));
      return { name, ...band, flagged };
    }).sort((a, b) => b.critical - a.critical || b.warning - a.warning || a.name.localeCompare(b.name));
  }, [nocScenarios]);

  const acknowledge = async (row: AlertRow) => {
    try {
      await api.post(`/alerts/${row.id}/acknowledge`);
      toast.success('Alert acknowledged');
      onRefresh();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not acknowledge the alert');
    }
  };

  const exportChecks = () => {
    const header = ['category', 'check', 'grade', 'lob'];
    const lines = [header.join(',')];
    scenarios.forEach((scenario) => {
      lines.push([scenario.category || 'General', scenario.name, gradeScenario(scenario), scenario.lob || ''].map(csvCell).join(','));
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'udp-check-health.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const shell = dark
    ? 'border-white/10 bg-slate-950/80 text-slate-100 shadow-[0_20px_60px_rgba(2,6,23,0.35)]'
    : 'border-slate-200 bg-white text-slate-900';
  const tile = dark ? 'border-white/10 bg-white/5 hover:bg-white/10' : 'border-slate-200 bg-slate-50 hover:bg-white';
  const muted = dark ? 'text-slate-400' : 'text-slate-500';
  const panel = dark ? 'border-white/10 bg-white/[0.04]' : 'border-slate-200 bg-slate-50';

  return (
    <section className={`rounded-2xl border p-3 backdrop-blur-md ${shell}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-bold">Operations view</div>
          <div className={`text-[11px] ${muted}`}>
            {loading ? 'Refreshing checks…' : `Page refreshed ${clock(refreshedAt)}`}
            <span className="mx-1.5">·</span>
            Latest Oracle result {clock(fetched)}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {showCheckFilter ? (
            <input
              value={checkQuery}
              onChange={(event) => onCheckQuery(event.target.value)}
              placeholder="Filter checks"
              className={`w-40 rounded-lg border px-2.5 py-1.5 text-xs ${dark ? 'border-white/10 bg-white/5 text-slate-100 placeholder:text-slate-500' : 'border-slate-200 bg-white text-slate-800'}`}
            />
          ) : null}
          <button type="button" className={`rounded-lg border px-2 py-1.5 text-xs font-semibold ${tile}`} onClick={() => { const next = !dark; setDark(next); localStorage.setItem('udp_ops_theme', next ? 'dark' : 'light'); }}>
            {dark ? <Sun size={14} /> : <Moon size={14} />}
          </button>
          <button type="button" className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${tile}`} onClick={onRefresh}>
            <RefreshCcw size={13} className={`mr-1 inline ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8">
        {cards.map((card) => {
          const Icon = card.icon;
          const delta = trend[card.key] || 0;
          return (
            <div key={card.key} className={`rounded-xl border px-2.5 py-2 transition ${tile}`}>
              {loading && scenarios.length === 0 ? (
                <div className="h-12 animate-pulse rounded-md bg-white/10" />
              ) : (
                <>
                  <div className={`flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide ${muted}`}>
                    <Icon size={12} className={card.tone} />
                    <span className="truncate">{card.label}</span>
                  </div>
                  <div className="mt-1 flex items-end justify-between gap-1">
                    <div className="truncate text-xl font-bold leading-none">{card.value}</div>
                    {delta ? <div className="text-[10px] font-semibold">{delta > 0 ? `↑${delta}` : `↓${Math.abs(delta)}`}</div> : null}
                  </div>
                  <div className={`mt-1 truncate text-[10px] ${muted}`} title={card.hint}>{card.hint}</div>
                </>
              )}
            </div>
          );
        })}
      </div>

      <Suspense fallback={<div className={`mt-3 h-40 animate-pulse rounded-xl border ${panel}`} />}>
        <OpsCharts scenarios={scenarios} alerts={alerts} dark={dark} panel={panel} muted={muted} />
      </Suspense>

      <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <article className={`rounded-xl border p-3 ${panel}`}>
          <div className="flex items-center gap-1.5 text-xs font-bold"><Database size={14} className="text-sky-400" /> Database</div>
          <div className="mt-2 text-sm font-semibold">{connectionName ? connectionName : 'Not selected'}</div>
          <div className={`mt-1 text-[11px] ${muted}`}>{withResult} of {scenarios.length} checks have a result. Sessions, tablespace, and CPU are not collected.</div>
        </article>
        <button type="button" className={`rounded-xl border p-3 text-left transition hover:brightness-110 ${panel}`} onClick={() => navigate('/solace')}>
          <div className="flex items-center gap-1.5 text-xs font-bold"><Boxes size={14} className="text-violet-300" /> Solace</div>
          {solaceError ? <div className={`mt-2 text-[11px] ${muted}`}>{solaceError}</div> : (
            <>
              <div className="mt-2 text-sm font-semibold">{attention ? `${attention} queues need attention` : queueCount ? 'Queues are in the directory' : 'No queue snapshot'}</div>
              <div className={`mt-1 text-[11px] ${muted}`}>{solace?.vpns?.length || 0} VPNs · {queueCount} queues · {waitingMessages.toLocaleString()} messages · spool {maxSpool == null ? '—' : `${Math.round(maxSpool)}%`}</div>
            </>
          )}
        </button>
        <button type="button" className={`rounded-xl border p-3 text-left transition hover:brightness-110 ${panel}`} onClick={() => navigate('/order-clearance')}>
          <div className="flex items-center gap-1.5 text-xs font-bold"><Workflow size={14} className="text-emerald-300" /> Workflows</div>
          <div className="mt-2 text-sm font-semibold">{running} running · {failed} failed</div>
          <div className={`mt-1 text-[11px] ${muted}`}>{jobsError || `${enabledJobs} enabled clearance workflows. Host process health is not collected.`}</div>
        </button>
        <article className={`rounded-xl border p-3 ${panel}`}>
          <div className="flex items-center gap-1.5 text-xs font-bold"><Activity size={14} className="text-orange-300" /> Cluster links</div>
          {ocpLinks.length ? (
            <div className="mt-2 flex flex-col gap-1">
              {ocpLinks.slice(0, 3).map((link) => (
                <a key={link.id} href={link.url} target="_blank" rel="noopener noreferrer" className="truncate text-xs font-semibold text-sky-300 hover:underline">{link.label}</a>
              ))}
            </div>
          ) : <div className={`mt-2 text-[11px] ${muted}`}>No OpenShift link is saved. Node, pod, and capacity figures are not collected.</div>}
        </article>
      </div>

      <div className={`mt-3 rounded-xl border p-3 ${panel}`}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-bold">NOC alert summary</div>
            <div className={`text-[11px] ${muted}`}>
              {nocScenarios.length === 0 ? 'No NOC alert check is loaded' : brief.healthPct == null ? 'No graded NOC alert yet' : `${brief.healthPct}% of graded NOC alerts are healthy`}
              {' · '}
              {brief.healReady} critical check{brief.healReady === 1 ? '' : 's'} can open records
              {' · '}
              Oldest result {brief.oldestLabel}
            </div>
          </div>
          <button type="button" className="text-[11px] font-semibold text-sky-300" onClick={() => navigate(nocScenarios[0]?.category ? `/alert-states?category=${encodeURIComponent(nocScenarios[0].category)}` : '/alert-states')}>Open Alert States</button>
        </div>
        <div className={`mb-2 grid gap-2 text-[11px] md:grid-cols-3 ${muted}`}>
          <div>Critical {brief.counts.critical} · Warning {brief.counts.warning} · Healthy {brief.counts.healthy}</div>
          <div>Fresh {brief.buckets.fresh} · 5–15 min {brief.buckets.recent} · 15–60 min {brief.buckets.ageing}</div>
          <div>Over 1 hr {brief.buckets.stale} · No timestamp {brief.buckets.unknown}</div>
        </div>
        {categoryBrief.length === 0 ? <div className={`text-[11px] ${muted}`}>No NOC alert check is loaded.</div> : (
          <div className="grid max-h-64 gap-2 overflow-y-auto sm:grid-cols-2 xl:grid-cols-3">
            {categoryBrief.map((row) => {
              const total = row.healthy + row.warning + row.critical + row.ungraded || 1;
              return (
                <button
                  key={row.name}
                  type="button"
                  className={`rounded-lg border px-2 py-1.5 text-left ${dark ? 'border-white/10 hover:bg-white/5' : 'border-slate-200 hover:bg-white'}`}
                  onClick={() => navigate(`/alert-states?category=${encodeURIComponent(row.name)}`)}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                    <span className="truncate">{row.name}</span>
                    <span className={row.critical ? 'text-rose-300' : row.warning ? 'text-amber-300' : muted}>
                      {row.critical ? `${row.critical} critical` : row.warning ? `${row.warning} warning` : 'Healthy'}
                    </span>
                  </div>
                  <div className={`mt-1 flex h-1.5 overflow-hidden rounded-full ${dark ? 'bg-white/10' : 'bg-slate-200'}`}>
                    <div style={{ width: `${(row.healthy / total) * 100}%`, background: '#34d399' }} />
                    <div style={{ width: `${(row.warning / total) * 100}%`, background: '#fbbf24' }} />
                    <div style={{ width: `${(row.critical / total) * 100}%`, background: '#fb7185' }} />
                  </div>
                  <div className={`mt-1 truncate text-[10px] ${muted}`} title={row.flagged.map((item) => item.name).join(', ')}>
                    {row.flagged.length ? row.flagged.map((item) => item.name).join(' · ') : 'No critical or warning check'}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="mt-3 grid gap-2 lg:grid-cols-[1.3fr_1fr]">
        <div className={`rounded-xl border p-3 ${panel}`}>
          <div className="mb-2 flex items-center justify-between">
            <div className="text-xs font-bold">Recent alerts</div>
            <button type="button" className="text-[11px] font-semibold text-sky-300" onClick={() => navigate('/alert-history')}>Open console</button>
          </div>
          {recent.length === 0 ? <div className={`text-[11px] ${muted}`}>No alerts stored yet.</div> : (
            <div className="space-y-1.5">
              {recent.map((row) => {
                const level = String(row.level || '').toLowerCase();
                const tone = row.resolved_at ? 'bg-slate-400' : level === 'critical' ? 'bg-rose-500' : level === 'warning' ? 'bg-amber-400' : 'bg-sky-400';
                return (
                  <div key={row.id} className="flex items-center gap-2 text-xs">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${tone}`} />
                    <span className="min-w-0 flex-1 truncate">{row.scenario_name || 'Alert'}</span>
                    <span className={muted}>{row.value || ''}</span>
                    <button type="button" className="shrink-0 font-semibold text-sky-300 disabled:opacity-40" disabled={!!row.acknowledged_by} onClick={() => acknowledge(row)}>
                      {row.acknowledged_by ? 'Ack' : 'Acknowledge'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className={`rounded-xl border p-3 ${panel}`}>
          <div className="text-xs font-bold">Operations reading</div>
          <ul className={`mt-2 space-y-1 text-[11px] ${muted}`}>
            {notes.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${tile}`} onClick={onRefresh}>Run check refresh</button>
        <button type="button" className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${tile}`} onClick={() => navigate('/solace')}>Solace health</button>
        <button type="button" className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${tile}`} onClick={() => navigate('/sanity')}>Sanity</button>
        <button type="button" className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${tile}`} onClick={() => navigate('/alert-history')}>Alert console</button>
        {canReco ? <button type="button" className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${tile}`} onClick={() => navigate('/order-clearance')}>Workflows</button> : null}
        {canSettings ? <button type="button" className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${tile}`} onClick={() => navigate('/settings/oracle')}>Database settings</button> : null}
        <button type="button" className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${tile}`} onClick={exportChecks}><Download size={12} className="mr-1 inline" /> Export checks</button>
      </div>
    </section>
  );
}

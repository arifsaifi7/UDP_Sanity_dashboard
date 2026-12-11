import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Boxes,
  Database,
  Download,
  Moon,
  RefreshCcw,
  Sun,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../lib/api';
import type { Scenario } from '../lib/types';
import { gradeScenario, nocBrief, tallyBands } from './CategoryVisibility';
import RecordsWindow from './RecordsWindow';
import { anomalyGroup, isOrderScenario, isPipScenario, isSanityScenario, normCategory, AnomalyHealth, OpsDetailTable, PipHealth, ProvisioningRecovery, SanityHealth } from './OpsWidgets';

const OpsCharts = lazy(() => import('./OpsCharts'));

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

interface OcpCluster {
  id: string;
  short?: string;
  label?: string;
  total: number | null;
  healthPct: number | null;
  error?: string | null;
}

interface OcpHealth {
  error?: string;
  clusters?: OcpCluster[];
  overall?: { healthPct: number | null; total?: number; running?: number; restarts?: number } | null;
}

interface FleetBrief {
  error?: string;
  counts?: { total: number; go: number; warn: number; nogo: number; down: number } | null;
  databases?: Array<{ alias: string; gate?: string }>;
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
  refreshMs?: number;
  onRefreshMs?: (ms: number) => void;
  connectionId?: string | null;
}

function pctTone(value: number | null | undefined, dark: boolean) {
  if (value == null) return dark ? 'text-slate-300' : 'text-slate-600';
  if (value >= 80) return dark ? 'text-emerald-200' : 'text-emerald-800';
  if (value >= 60) return dark ? 'text-amber-200' : 'text-amber-800';
  return dark ? 'text-rose-200' : 'text-rose-700';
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
  refreshMs = 60000,
  onRefreshMs,
  connectionId,
}: Props) {
  const navigate = useNavigate();
  const [dark, setDark] = useState(() => localStorage.getItem('udp_ops_theme') !== 'light');
  const [scope, setScope] = useState('all');
  const [lobPick, setLobPick] = useState('all');
  const [alertLevel, setAlertLevel] = useState('all');
  const [alertDomain, setAlertDomain] = useState('all');
  const [records, setRecords] = useState<Scenario | null>(null);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [solace, setSolace] = useState<QueueDirectory | null>(null);
  const [solaceError, setSolaceError] = useState('');
  const [links, setLinks] = useState<LinkItem[]>([]);
  const [ocp, setOcp] = useState<OcpHealth | null>(null);
  const [fleet, setFleet] = useState<FleetBrief | null>(null);
  const [focusId, setFocusId] = useState('');

  const visible = useMemo(() => {
    const needle = checkQuery.trim().toLowerCase();
    return scenarios.filter((scenario) => {
      const lob = (scenario.lob || '').trim() || 'Unassigned';
      if (lobPick !== 'all' && lob !== lobPick) return false;
      const category = normCategory(scenario.category);
      if (scope === 'bill' && !/bill[\s-]*feed/i.test(category)) return false;
      if (scope === 'noc' && !/^noc alert$/i.test(category)) return false;
      if (scope === 'sanity' && !/^sanity$/i.test(category)) return false;
      if (!needle) return true;
      return `${scenario.name || ''} ${scenario.category || ''} ${scenario.lob || ''} ${scenario.description || ''}`.toLowerCase().includes(needle);
    });
  }, [scenarios, checkQuery, lobPick, scope]);
  const counts = tallyBands(visible);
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
  const openAlerts = alerts.filter((row) => !row.resolved_at && /^(queued|sending|failed)$/i.test(String(row.status || ''))).length;
  const fetched = latestFetch(scenarios);
  const now = Date.now();
  const alertsIn = (hours: number) => alerts.filter((row) => {
    const stamp = Date.parse(row.created_at || '');
    return Number.isFinite(stamp) && stamp >= now - hours * 3600000;
  }).length;
  const alertRank = (row: AlertRow) => {
    if (row.resolved_at) return 'cleared';
    const level = String(row.level || '').toLowerCase();
    if (level === 'critical') return 'critical';
    if (level === 'warning' || level === 'major') return 'major';
    return 'minor';
  };
  const alertDomains = Array.from(new Set(alerts.map((row) => (row.category || '').trim()).filter(Boolean))).sort();
  const alertPool = alerts.filter((row) => {
    if (alertDomain !== 'all' && (row.category || '') !== alertDomain) return false;
    const needle = checkQuery.trim().toLowerCase();
    if (!needle) return true;
    return `${row.scenario_name || ''} ${row.category || ''} ${row.level || ''}`.toLowerCase().includes(needle);
  });
  const shownAlerts = alertPool.filter((row) => alertLevel === 'all' || alertRank(row) === alertLevel);
  const alertCount = (rank: string) => alertPool.filter((row) => alertRank(row) === rank).length;
  const queueCount = solace?.queues?.length || 0;
  const attention = solace?.attention || 0;
  const waitingMessages = (solace?.queues || []).reduce((sum, queue) => sum + (Number(queue.messages) || 0), 0);
  const spoolValues = (solace?.queues || []).map((queue) => Number(queue.spoolPct)).filter((value) => Number.isFinite(value));
  const maxSpool = spoolValues.length ? Math.max(...spoolValues) : null;
  const ocpLinks = links.filter((link) => /ocp|openshift/i.test(link.label || ''));

  useEffect(() => {
    let stop = false;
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
    api.get<OcpHealth>('/ocp/health', { params: { namespace: 'udp' } }).then((response) => {
      if (!stop) setOcp(response.data || null);
    }).catch((error: any) => {
      if (!stop) setOcp({ error: error?.response?.data?.error || 'OpenShift summary is unavailable', clusters: [] });
    });
    api.get<FleetBrief>('/db-health').then((response) => {
      if (!stop) setFleet(response.data || null);
    }).catch((error: any) => {
      if (!stop) setFleet({ error: error?.response?.data?.error || 'DB health is unavailable', databases: [] });
    });
    return () => {
      stop = true;
    };
  }, [refreshKey]);

  const orderScenarios = visible.filter(isOrderScenario);
  const orderCounts = tallyBands(orderScenarios);
  const orderGraded = orderCounts.healthy + orderCounts.warning + orderCounts.critical;
  const orderPct = orderGraded ? Math.round((orderCounts.healthy / orderGraded) * 100) : null;
  const pipCount = visible.filter(isPipScenario).length;
  const sanityFlagged = visible.filter((scenario) => isSanityScenario(scenario) && (gradeScenario(scenario) === 'critical' || gradeScenario(scenario) === 'warning')).length;
  const openRecords = (scenario: Scenario) => {
    if (!String(scenario.detail_query || '').trim()) {
      navigate(scenario.category ? `/alert-states?category=${encodeURIComponent(scenario.category)}&focus=${encodeURIComponent(scenario.id)}` : `/alert-states?focus=${encodeURIComponent(scenario.id)}`);
      return;
    }
    setRecords(scenario);
  };

  const notes = useMemo(() => {
    const lines: string[] = [];
    if (!connectionName) lines.push('No Oracle connection is active, so checks cannot return live rows.');
    if (counts.critical) lines.push(`${counts.critical} check${counts.critical === 1 ? '' : 's'} are critical under the saved thresholds.`);
    if (counts.warning) lines.push(`${counts.warning} check${counts.warning === 1 ? '' : 's'} are in warning.`);
    if (connectionName && counts.ungraded) lines.push(`${counts.ungraded} check${counts.ungraded === 1 ? ' has' : 's have'} no graded result yet.`);
    if (attention) lines.push(`${attention} Solace queue${attention === 1 ? '' : 's'} need attention in the directory.`);
    if (!lines.length) lines.push(graded ? 'Graded checks are healthy, and no open alert is waiting.' : 'Checks are loaded. Results appear after the active database returns them.');
    lines.push('OpenShift CPU, memory, and storage appear when the cluster token can read metrics.');
    return lines;
  }, [connectionName, counts, attention, graded]);

  const recent = shownAlerts.slice(0, 6);
  const nocScenarios = useMemo(
    () => visible.filter((scenario) => isNocAlertCategory(scenario.category) && !anomalyGroup(scenario)),
    [visible]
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
    ? 'border-slate-700 bg-slate-950 text-slate-50 shadow-[0_16px_40px_rgba(2,6,23,0.28)]'
    : 'border-slate-200 bg-white text-slate-950 shadow-card';
  const tile = dark ? 'border-slate-600 bg-slate-900 text-slate-100 hover:bg-slate-800' : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50';
  const muted = dark ? 'text-slate-300' : 'text-slate-600';
  const panel = dark ? 'border-slate-700 bg-slate-900' : 'border-slate-200 bg-white';
  const field = dark ? 'rounded-lg border border-slate-600 bg-slate-900 px-2 py-1.5 text-xs font-semibold text-slate-100' : 'rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold text-slate-900';
  const showSummary = (id: string) => {
    setFocusId(id);
    window.setTimeout(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 30);
    window.setTimeout(() => setFocusId((current) => (current === id ? '' : current)), 1800);
  };
  const mark = (id: string) => `scroll-mt-24 rounded-xl ${focusId === id ? 'ring-2 ring-sky-300' : ''}`;
  const badges = [
    { label: 'Health', target: 'ops-overall', value: healthPct == null ? '—' : `${healthPct}%`, title: 'Show overall health', className: dark ? 'border-emerald-400 text-emerald-200' : 'border-emerald-600 text-emerald-800' },
    { label: 'Critical', target: 'ops-overall', value: String(counts.critical), title: 'Show overall health', className: dark ? 'border-rose-400 text-rose-200' : 'border-rose-600 text-rose-700' },
    { label: 'Warning', target: 'ops-overall', value: String(counts.warning), title: 'Show overall health', className: dark ? 'border-amber-400 text-amber-100' : 'border-amber-600 text-amber-800' },
    { label: 'Open alerts', target: 'ops-noc', value: String(openAlerts), title: 'Show the NOC alert summary', className: dark ? 'border-orange-400 text-orange-100' : 'border-orange-600 text-orange-800' },
    { label: 'Pending order (PIP)', target: 'ops-pip', value: String(pipCount), title: 'Show pending orders', className: dark ? 'border-sky-400 text-sky-100' : 'border-sky-700 text-sky-800' },
    { label: 'Sanity', target: 'ops-sanity', value: String(sanityFlagged), title: 'Show the SANITY summary', className: dark ? 'border-violet-400 text-violet-100' : 'border-violet-700 text-violet-800' },
  ];

  return (
    <section className={`rounded-2xl border p-3 backdrop-blur-md ${shell}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-base font-bold tracking-tight">Operations view</div>
          <div className={`text-xs ${muted}`}>
            {loading ? 'Refreshing checks…' : `Page refreshed ${clock(refreshedAt)}`}
            <span className="mx-1.5">·</span>
            Latest Oracle result {clock(fetched)}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={checkQuery}
            onChange={(event) => onCheckQuery(event.target.value)}
            placeholder="Search checks and alerts"
            className={`w-48 ${field}`}
          />
          <select className={field} value={scope} title="Limit the checks on this page" onChange={(event) => setScope(event.target.value)}>
            <option value="all">All checks</option>
            <option value="bill">Bill Feed</option>
            <option value="noc">NOC alert</option>
            <option value="sanity">SANITY</option>
          </select>
          <select className={field} value={lobPick} title="Customer unit" onChange={(event) => setLobPick(event.target.value)}>
            <option value="all">All customer units</option>
            {lobs.map((lob) => <option key={lob} value={lob}>{lob}</option>)}
          </select>
          <select
            className={field}
            title="How often the page reloads"
            value={String(refreshMs)}
            onChange={(event) => {
              const next = Number(event.target.value);
              localStorage.setItem('udp_ops_refresh_ms', String(next));
              onRefreshMs?.(next);
            }}
          >
            <option value="30000">Refresh 30 sec</option>
            <option value="60000">Refresh 1 min</option>
            <option value="300000">Refresh 5 min</option>
            <option value="900000">Refresh 15 min</option>
          </select>
          <button type="button" className={`rounded-lg border px-2 py-1.5 text-xs font-semibold ${tile}`} title={dark ? 'Switch to light' : 'Switch to dark'} onClick={() => { const next = !dark; setDark(next); localStorage.setItem('udp_ops_theme', next ? 'dark' : 'light'); }}>
            {dark ? <Sun size={14} /> : <Moon size={14} />}
          </button>
          <button type="button" className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${tile}`} onClick={onRefresh}>
            <RefreshCcw size={13} className={`mr-1 inline ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap gap-2">
        {badges.map((badge) => (
          <button key={badge.label} type="button" title={badge.title} className={`inline-flex items-baseline gap-2 rounded-full border bg-transparent px-3 py-1 ${badge.className}`} onClick={() => showSummary(badge.target)}>
            <span className="text-[11px] font-bold uppercase tracking-wide">{badge.label}</span>
            <span className="text-lg font-bold tabular-nums leading-none">{badge.value}</span>
          </button>
        ))}
      </div>

      <div className="mb-3 grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <button type="button" className={`rounded-xl border-l-4 p-3 text-left ${dark ? 'border-rose-400 bg-rose-950' : 'border-rose-600 bg-rose-50'}`} onClick={() => navigate('/alert-states?category=BILL_FEED')} title="Open Bill Feed">
          <div className="text-sm font-bold">Order performance</div>
          <div className="mt-1.5 text-base font-bold tabular-nums">{orderPct == null ? 'No graded order check' : `${orderPct}% healthy`}</div>
          <div className={`mt-1 text-xs ${muted}`}>{orderScenarios.length} checks · critical {orderCounts.critical} · warning {orderCounts.warning}</div>
        </button>
        <button type="button" className={`rounded-xl border-l-4 p-3 text-left ${dark ? 'border-sky-400 bg-sky-950' : 'border-sky-500 bg-sky-50'}`} onClick={() => navigate('/alert-states?category=DB%20Health')} title="Open DB Health">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm font-bold"><Database size={16} className={dark ? 'text-sky-300' : 'text-sky-700'} /> Database health</div>
            <div className="text-base font-bold tabular-nums">{fleet?.counts?.total ? `${Math.round(((fleet.counts.go || 0) * 100) / fleet.counts.total)}%` : '—'}</div>
          </div>
          {fleet?.error ? <div className={`mt-1.5 text-xs ${muted}`}>{fleet.error}</div> : (
            <>
              <div className={`mt-1.5 text-xs ${muted}`}>
                {fleet?.counts
                  ? `GO ${fleet.counts.go} · WARN ${fleet.counts.warn} · NO-GO ${fleet.counts.nogo} · unreachable ${fleet.counts.down}`
                  : 'Waiting for the fleet sweep.'}
              </div>
              <div className={`mt-1 truncate text-xs ${muted}`}>
                {(fleet?.databases || []).slice(0, 4).map((db) => `${db.alias} ${db.gate || ''}`).join(' · ') || (connectionName ? connectionName : 'Open DB Health')}
              </div>
            </>
          )}
        </button>
        <button type="button" className={`rounded-xl border-l-4 p-3 text-left ${dark ? 'border-violet-400 bg-violet-950' : 'border-violet-600 bg-violet-50'}`} onClick={() => navigate('/solace')}>
          <div className="flex items-center gap-1.5 text-sm font-bold"><Boxes size={16} className={dark ? 'text-violet-300' : 'text-violet-700'} /> Solace health</div>
          {solaceError ? <div className={`mt-1.5 text-xs ${muted}`}>{solaceError}</div> : (
            <>
              <div className="mt-1.5 text-base font-bold">{attention ? `${attention} queues need attention` : queueCount ? 'Queues are in the directory' : 'No queue snapshot'}</div>
              <div className={`mt-1 text-xs ${muted}`}>{solace?.vpns?.length || 0} VPNs · {queueCount} queues · {waitingMessages.toLocaleString()} messages · spool {maxSpool == null ? '—' : `${Math.round(maxSpool)}%`}</div>
            </>
          )}
        </button>
        <article className={`rounded-xl border-l-4 p-3 ${dark ? 'border-orange-400 bg-orange-950' : 'border-orange-500 bg-orange-50'}`}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm font-bold"><Activity size={16} className={dark ? 'text-orange-300' : 'text-orange-700'} /> OpenShift (OCP) health</div>
            {ocp?.overall?.healthPct != null ? <div className={`text-base font-bold tabular-nums ${pctTone(ocp.overall.healthPct, dark)}`}>{ocp.overall.healthPct}%</div> : null}
          </div>
          <div className={`mt-1.5 text-xs ${muted}`}>
            {ocp?.clusters?.length
              ? `Project udp · ${ocp.clusters.map((cluster) => `${cluster.short || cluster.id} ${cluster.healthPct == null ? '—' : `${cluster.healthPct}%`}`).join(' · ')}`
              : (ocp?.error || 'UDP project summary is not loaded yet.')}
          </div>
          {ocpLinks.length ? (
            <div className="mt-1.5 flex flex-col gap-1">
              {ocpLinks.slice(0, 2).map((link) => (
                <a key={link.id} href={link.url} target="_blank" rel="noopener noreferrer" className={`truncate text-xs font-bold hover:underline ${dark ? 'text-sky-200' : 'text-sky-800'}`}>{link.label}</a>
              ))}
            </div>
          ) : null}
        </article>
      </div>

      <div className="mt-3 grid items-start gap-2 md:grid-cols-2 xl:grid-cols-4">
      <div id="ops-overall" className={mark('ops-overall')}>
        <Suspense fallback={<div className={`h-64 animate-pulse rounded-xl border ${panel}`} />}>
          <OpsCharts scenarios={visible} dark={dark} panel={panel} muted={muted} />
        </Suspense>
      </div>
      <div id="ops-noc" className={`rounded-xl border p-3 ${panel} ${mark('ops-noc')}`}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-bold leading-tight">Anomaly detection</div>
            <div className={`text-xs ${muted}`}>
              {nocScenarios.length === 0 ? 'No anomaly check is loaded' : brief.healthPct == null ? 'No graded anomaly check yet' : `${brief.healthPct}% of graded anomaly checks are healthy`}
              {' · '}
              Oldest result {brief.oldestLabel}
            </div>
          </div>
          <button type="button" className={`text-xs font-bold ${dark ? 'text-sky-200' : 'text-sky-800'}`} onClick={() => navigate(nocScenarios[0]?.category ? `/alert-states?category=${encodeURIComponent(nocScenarios[0].category)}` : '/alert-states')}>Open Alert States</button>
        </div>
        <div className="mb-2 flex flex-wrap gap-1.5 text-[11px] font-bold">
          <span className={muted}>Total {alertPool.length}</span>
          <span className={dark ? 'text-rose-200' : 'text-rose-700'}>Critical {alertCount('critical')}</span>
          <span className={dark ? 'text-amber-200' : 'text-amber-800'}>Major {alertCount('major')}</span>
          <span className={muted}>Minor {alertCount('minor')}</span>
          <span className={muted}>Cleared {alertCount('cleared')}</span>
        </div>
        <div className={`mb-2 text-xs ${muted}`} title="Alerts created in each window">
          Last 1 hour {alertsIn(1)} · 6 hours {alertsIn(6)} · 12 hours {alertsIn(12)} · 24 hours {alertsIn(24)}
        </div>
        <div className="mb-2 flex flex-wrap gap-1.5">
          <select className={field} value={alertLevel} title="Filter alerts by severity" onChange={(event) => setAlertLevel(event.target.value)}>
            <option value="all">All severities</option>
            <option value="critical">Critical</option>
            <option value="major">Major</option>
            <option value="minor">Minor</option>
            <option value="cleared">Cleared</option>
          </select>
          <select className={field} value={alertDomain} title="Filter alerts by category" onChange={(event) => setAlertDomain(event.target.value)}>
            <option value="all">All domains</option>
            {alertDomains.map((domain) => <option key={domain} value={domain}>{domain}</option>)}
          </select>
          <button
            type="button"
            className={`rounded-md border px-2 py-1 text-[11px] font-bold ${dark ? 'border-slate-600 text-slate-100' : 'border-slate-300 text-slate-800'}`}
            onClick={() => {
              const lines = [['when', 'check', 'category', 'level', 'status', 'value'].join(',')];
              shownAlerts.forEach((row) => {
                const cells = [row.created_at || '', row.scenario_name || '', row.category || '', row.level || '', row.resolved_at ? 'cleared' : row.status || '', row.value || ''].map((value) => /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
                lines.push(cells.join(','));
              });
              const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const link = document.createElement('a');
              link.href = url;
              link.download = 'noc-alerts.csv';
              link.click();
              URL.revokeObjectURL(url);
            }}
          >
            Excel
          </button>
        </div>
        <div className={`mb-2 text-xs ${muted}`}>
          Checks · critical {brief.counts.critical} · warning {brief.counts.warning} · healthy {brief.counts.healthy}
          {' · '}
          Fresh {brief.buckets.fresh} · 5–15 min {brief.buckets.recent} · 15–60 min {brief.buckets.ageing} · over 1 hr {brief.buckets.stale}
        </div>
        {categoryBrief.length === 0 ? <div className={`text-[11px] ${muted}`}>No anomaly check is loaded.</div> : (
          <div className="grid max-h-64 gap-2 overflow-y-auto">
            {categoryBrief.map((row) => {
              const total = row.healthy + row.warning + row.critical + row.ungraded || 1;
              return (
                <button
                  key={row.name}
                  type="button"
                  className={`rounded-lg border px-2.5 py-2 text-left ${dark ? 'border-slate-600 bg-slate-950 hover:bg-slate-800' : 'border-slate-200 bg-slate-50 hover:bg-slate-100'}`}
                  onClick={() => navigate(`/alert-states?category=${encodeURIComponent(row.name)}`)}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                    <span className="truncate">{row.name}</span>
                    <span className={row.critical ? (dark ? 'text-rose-200' : 'text-rose-700') : row.warning ? (dark ? 'text-amber-200' : 'text-amber-800') : muted}>
                      {row.critical ? `${row.critical} critical` : row.warning ? `${row.warning} warning` : 'Healthy'}
                    </span>
                  </div>
                  <div className={`mt-1.5 flex h-2 overflow-hidden rounded-full ${dark ? 'bg-slate-700' : 'bg-slate-200'}`}>
                    <div style={{ width: `${(row.healthy / total) * 100}%`, background: '#059669' }} />
                    <div style={{ width: `${(row.warning / total) * 100}%`, background: '#d97706' }} />
                    <div style={{ width: `${(row.critical / total) * 100}%`, background: '#e11d48' }} />
                  </div>
                  <div className={`mt-1 truncate text-xs ${muted}`} title={row.flagged.map((item) => item.name).join(', ')}>
                    {row.flagged.length ? row.flagged.map((item) => item.name).join(' · ') : 'No critical or warning check'}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
      <div id="ops-sanity" className={mark('ops-sanity')}>
        <SanityHealth scenarios={visible} dark={dark} muted={muted} panel={panel} query={checkQuery} refreshKey={refreshKey} onOpen={openRecords} />
      </div>
      <section id="ops-ocp" className={`rounded-xl border p-3 ${panel} ${mark('ops-ocp')}`}>
        <div className="mb-2 flex items-start justify-between gap-2">
          <div>
            <div className="text-sm font-bold leading-tight">OpenShift health detection</div>
            <div className={`mt-1 text-base font-bold tabular-nums ${pctTone(ocp?.overall?.healthPct, dark)}`}>
              {ocp?.overall?.healthPct == null ? '—' : `${ocp.overall.healthPct}%`}
            </div>
            <div className={`text-xs ${muted}`}>
              {ocp?.overall?.total != null
                ? `Project udp · pods ${ocp.overall.running ?? 0}/${ocp.overall.total} · restarts ${ocp.overall.restarts ?? 0}`
                : 'Project udp on N1 and N2'}
            </div>
          </div>
          {ocpLinks[0] ? (
            <a href={ocpLinks[0].url} target="_blank" rel="noopener noreferrer" className={`text-xs font-bold ${dark ? 'text-sky-200' : 'text-sky-800'}`}>{ocpLinks[0].label}</a>
          ) : null}
        </div>
        {ocp?.clusters?.length ? (
          <div className="space-y-2">
            {ocp.clusters.map((cluster) => (
              <div key={cluster.id} className={`rounded-lg border px-2.5 py-2 ${dark ? 'border-slate-600 bg-slate-950' : 'border-slate-200 bg-slate-50'}`} title={cluster.error || cluster.label || cluster.short}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-bold">{cluster.short || cluster.id}</span>
                  <span className={`text-sm font-bold tabular-nums ${pctTone(cluster.healthPct, dark)}`}>{cluster.healthPct == null ? '—' : `${cluster.healthPct}%`}</span>
                </div>
                {cluster.total == null && cluster.error ? <div className={`mt-1 text-xs ${muted}`}>{cluster.error}</div> : null}
              </div>
            ))}
          </div>
        ) : <div className={`text-xs ${muted}`}>{ocp?.error || 'UDP project summary is not loaded yet.'}</div>}
      </section>
      </div>

      <div className="mt-3 grid items-start gap-2 md:grid-cols-2 xl:grid-cols-4">
        <div id="ops-anomaly-restore" className={mark('ops-anomaly-restore')}>
          <AnomalyHealth title="Unbarring/Resumption Anomaly detection" source="Payment received order not created" side="restore" scenarios={visible} dark={dark} muted={muted} panel={panel} query={checkQuery} onOpen={openRecords} />
        </div>
        <div id="ops-anomaly-restrict" className={mark('ops-anomaly-restrict')}>
          <AnomalyHealth title="Barring/Suspension Anomaly detection" source="BARRING DUE" side="restrict" scenarios={visible} dark={dark} muted={muted} panel={panel} query={checkQuery} onOpen={openRecords} />
        </div>
        <div id="ops-pip" className={mark('ops-pip')}>
          <PipHealth title="Unbarring/Resumption Order PIP" side="restore" scenarios={visible} dark={dark} muted={muted} panel={panel} query={checkQuery} onOpen={openRecords} />
        </div>
        <div id="ops-pip-barring" className={mark('ops-pip-barring')}>
          <PipHealth title="Barring/Suspension Order PIP" side="restrict" scenarios={visible} dark={dark} muted={muted} panel={panel} query={checkQuery} onOpen={openRecords} />
        </div>
      </div>

      <OpsDetailTable scenarios={visible} dark={dark} muted={muted} panel={panel} onOpen={openRecords} />

      <div className="mt-3 grid gap-2 lg:grid-cols-[1.3fr_1fr]">
        <div className={`rounded-xl border p-3 ${panel}`}>
          <div className="mb-2 flex items-center justify-between">
            <div className="text-xs font-bold">Recent alerts</div>
            <button type="button" className={`text-xs font-bold ${dark ? 'text-sky-200' : 'text-sky-800'}`} onClick={() => navigate('/alert-history')}>Open console</button>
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
                    <button type="button" className={`shrink-0 font-bold disabled:opacity-40 ${dark ? 'text-sky-200' : 'text-sky-800'}`} disabled={!!row.acknowledged_by} onClick={() => acknowledge(row)}>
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

      <div className="mt-3 grid grid-cols-1 items-stretch gap-2 md:grid-cols-2 xl:grid-cols-4">
        <ProvisioningRecovery scenarios={scenarios} dark={dark} muted={muted} panel={panel} query="" onOpen={openRecords} />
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
      {records ? <RecordsWindow scenario={records} connectionId={connectionId} onClose={() => setRecords(null)} /> : null}
    </section>
  );
}

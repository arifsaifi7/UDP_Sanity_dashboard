import { useEffect, useMemo, useRef, useState } from 'react';
import api from '../lib/api';
import type { Scenario } from '../lib/types';
import { tallyBands } from './CategoryVisibility';

interface JobStatus {
  id: string;
  enabled?: boolean;
  last_run_status?: string | null;
  running?: boolean;
}

interface AlertBrief {
  id: string;
  level?: string;
  status?: string;
  resolved_at?: string | null;
}

interface StripProps {
  scenarios: Scenario[];
  refreshKey: number;
  connectionName?: string | null;
}

function latestFetch(scenarios: Scenario[]) {
  let latest = 0;
  scenarios.forEach((scenario) => {
    const stamp = Date.parse(scenario.snapshot?.fetchedAt || '');
    if (Number.isFinite(stamp) && stamp > latest) latest = stamp;
  });
  return latest ? new Date(latest) : null;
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

export default function ExecutiveStrip({ scenarios, refreshKey, connectionName }: StripProps) {
  const [jobs, setJobs] = useState<JobStatus[]>([]);
  const [alerts, setAlerts] = useState<AlertBrief[]>([]);
  const baseline = useRef<Record<string, number> | null>(null);
  const [trend, setTrend] = useState<Record<string, number>>({});
  const counts = tallyBands(scenarios);
  const running = jobs.filter((job) => job.running).length;
  const failed = jobs.filter((job) => /fail|error/i.test(String(job.last_run_status || ''))).length;
  const openAlerts = alerts.filter(
    (row) => !row.resolved_at && /^(queued|sending|failed)$/i.test(String(row.status || ''))
  ).length;
  const fetched = latestFetch(scenarios);

  useEffect(() => {
    let stop = false;
    api
      .get<JobStatus[]>('/clearance-jobs', { params: { view: 'status' } })
      .then((response) => {
        if (!stop) setJobs(Array.isArray(response.data) ? response.data : []);
      })
      .catch(() => {
        if (!stop) setJobs([]);
      });
    api
      .get<AlertBrief[]>('/alerts')
      .then((response) => {
        if (!stop) setAlerts(Array.isArray(response.data) ? response.data : []);
      })
      .catch(() => {
        if (!stop) setAlerts([]);
      });
    return () => {
      stop = true;
    };
  }, [refreshKey]);

  const cards = useMemo(
    () => [
      { key: 'critical', label: 'Critical', value: counts.critical, tone: 'bg-rose-50 text-rose-700 border-rose-200', dot: '#e11d48' },
      { key: 'warning', label: 'Warning', value: counts.warning, tone: 'bg-amber-50 text-amber-800 border-amber-200', dot: '#d97706' },
      { key: 'healthy', label: 'Healthy', value: counts.healthy, tone: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: '#059669' },
      { key: 'ungraded', label: 'Not graded', value: counts.ungraded, tone: 'bg-slate-50 text-slate-600 border-slate-200', dot: '#94a3b8' },
      { key: 'failed', label: 'Failed jobs', value: failed, tone: 'bg-orange-50 text-orange-800 border-orange-200', dot: '#ea580c' },
      { key: 'running', label: 'Running jobs', value: running, tone: 'bg-sky-50 text-sky-800 border-sky-200', dot: '#0284c7' },
      { key: 'alerts', label: 'Open alerts', value: openAlerts, tone: 'bg-rose-50 text-rose-700 border-rose-200', dot: '#e11d48' },
    ],
    [counts, failed, running, openAlerts]
  );

  const signature = cards.map((card) => card.value).join(',');
  useEffect(() => {
    const next: Record<string, number> = {};
    cards.forEach((card) => {
      next[card.key] = card.value;
    });
    if (baseline.current) {
      const delta: Record<string, number> = {};
      cards.forEach((card) => {
        delta[card.key] = card.value - (baseline.current?.[card.key] ?? card.value);
      });
      setTrend(delta);
    }
    baseline.current = next;
  }, [signature]);

  return (
    <div className="card px-3 py-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-bold text-slate-900">UDP Unified Dunning Platform</div>
          <div className="text-[11px] text-slate-500">Operations summary from the checks, jobs, and alerts already on this server</div>
        </div>
        <div className="text-[11px] text-slate-500">
          Database {connectionName ? <span className="font-semibold text-emerald-700">{connectionName}</span> : <span className="font-semibold text-slate-500">not selected</span>}
          <span className="mx-2 text-slate-300">·</span>
          Last result {clock(fetched)}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7">
        {cards.map((card) => {
          const delta = trend[card.key] || 0;
          return (
            <div key={card.key} className={`rounded-xl border px-3 py-2 ${card.tone}`}>
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide">
                <span className={`h-1.5 w-1.5 rounded-full ${card.value && card.key === 'critical' ? 'animate-pulse' : ''}`} style={{ background: card.dot }} />
                {card.label}
              </div>
              <div className="mt-1 flex items-end justify-between gap-2">
                <div className="text-2xl font-bold leading-none">{card.value}</div>
                {delta ? (
                  <div className="text-[11px] font-semibold">{delta > 0 ? `↑ ${delta}` : `↓ ${Math.abs(delta)}`}</div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

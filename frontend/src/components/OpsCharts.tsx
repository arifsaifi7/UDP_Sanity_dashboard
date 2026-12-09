import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { Scenario } from '../lib/types';
import { gradeScenario, tallyBands } from './CategoryVisibility';

const BAND_COLOR: Record<string, string> = {
  healthy: '#059669',
  warning: '#d97706',
  critical: '#e11d48',
  ungraded: '#64748b',
};

interface AlertPoint {
  created_at?: string;
}

interface Props {
  scenarios: Scenario[];
  alerts: AlertPoint[];
  dark: boolean;
  panel: string;
  muted: string;
}

export default function OpsCharts({ scenarios, alerts, dark, panel, muted }: Props) {
  const navigate = useNavigate();
  const counts = tallyBands(scenarios);
  const graded = counts.healthy + counts.warning + counts.critical;
  const bandRows = [
    { name: 'Healthy', key: 'healthy', value: counts.healthy },
    { name: 'Warning', key: 'warning', value: counts.warning },
    { name: 'Critical', key: 'critical', value: counts.critical },
    { name: 'Not graded', key: 'ungraded', value: counts.ungraded },
  ];
  const bandSlices = bandRows.filter((slice) => slice.value > 0);
  const movementTrends = useMemo(() => movementTrendSummary(scenarios), [scenarios]);
  const openTrend = (category: string) => navigate(`/alert-states?category=${encodeURIComponent(category || 'Trend')}`);
  const alertHours = useMemo(() => {
    const origin = new Date();
    origin.setMinutes(0, 0, 0);
    const buckets = Array.from({ length: 12 }, (_, index) => {
      const start = new Date(origin.getTime() - (11 - index) * 3600000);
      return { label: `${String(start.getHours()).padStart(2, '0')}:00`, start: start.getTime(), count: 0 };
    });
    alerts.forEach((row) => {
      const stamp = Date.parse(row.created_at || '');
      const bucket = buckets.find((item, index) => stamp >= item.start && (index === buckets.length - 1 || stamp < buckets[index + 1].start));
      if (bucket) bucket.count += 1;
    });
    return buckets;
  }, [alerts]);
  const tick = { fill: dark ? '#e2e8f0' : '#334155', fontSize: 12 };

  return (
    <div className="mt-3 grid gap-2 xl:grid-cols-3">
      <div className={`rounded-xl border p-2 ${panel}`}>
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="text-sm font-bold">Check health</div>
          <div className={`text-xs ${muted}`}>{graded ? `${counts.healthy} of ${graded} within threshold` : 'No graded check yet'}</div>
        </div>
        {bandSlices.length ? (
          <div className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-2">
            <div className="h-32">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={bandSlices} dataKey="value" nameKey="name" innerRadius={32} outerRadius={52} paddingAngle={2} onClick={() => navigate('/alert-states')}>
                    {bandSlices.map((slice) => <Cell key={slice.key} fill={BAND_COLOR[slice.key]} className="cursor-pointer" />)}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="space-y-1.5">
              {bandRows.map((row) => {
                const share = scenarios.length ? Math.round((row.value / scenarios.length) * 100) : 0;
                return (
                  <button key={row.key} type="button" className="block w-full text-left" onClick={() => navigate('/alert-states')}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">{row.name}</span>
                      <span className="font-bold tabular-nums">{row.value}</span>
                    </div>
                    <div className={`mt-0.5 h-2 overflow-hidden rounded-full ${dark ? 'bg-slate-700' : 'bg-slate-200'}`}>
                      <div className="h-full rounded-full" style={{ width: `${share}%`, background: BAND_COLOR[row.key] }} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : <div className={`flex h-28 items-center text-xs ${muted}`}>No checks loaded.</div>}
      </div>
      <div className={`rounded-xl border p-2 ${panel}`}>
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="text-sm font-bold">Unbarring Resumption status</div>
          <div className={`text-xs ${muted}`}>Unbarring / Resumption trends</div>
        </div>
        {movementTrends.some((group) => group.items.length) ? (
          <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
            {movementTrends.map((group) => (
              <div key={group.title}>
                <div className={`text-xs font-bold uppercase tracking-wide ${dark ? 'text-sky-200' : 'text-sky-800'}`}>{group.title}</div>
                {group.items.length === 0 ? <div className={`text-xs ${muted}`}>No {group.title.toLowerCase()} trend saved.</div> : group.items.map((item) => {
                  const peak = Math.max(...item.points.map((point) => point.value), 1);
                  const tone = item.band === 'critical' ? (dark ? 'text-rose-200' : 'text-rose-700') : item.band === 'warning' ? (dark ? 'text-amber-200' : 'text-amber-800') : item.band === 'healthy' ? (dark ? 'text-emerald-200' : 'text-emerald-800') : muted;
                  return (
                    <button key={item.id} type="button" className="mt-1 block w-full text-left" onClick={() => openTrend(item.category)}>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-semibold">{item.name}</span>
                        <span className={`font-bold tabular-nums ${tone}`}>{item.latest == null ? 'No points' : item.latest.toLocaleString()}{item.delta == null ? '' : ` ${item.delta > 0 ? '↑' : item.delta < 0 ? '↓' : '·'}${Math.abs(item.delta).toLocaleString()}`}</span>
                      </div>
                      <div className="mt-0.5 flex h-7 items-end gap-px">
                        {item.points.slice(-16).map((point, index) => (
                          <div key={`${point.label}-${index}`} className="min-w-0 flex-1 rounded-sm bg-sky-600" style={{ height: `${Math.max(8, Math.round((point.value / peak) * 100))}%` }} title={`${point.label}: ${point.value}`} />
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        ) : <div className={`flex h-36 items-center text-xs ${muted}`}>No Unbarring or Resumption trend is saved.</div>}
      </div>
      <div className={`rounded-xl border p-2 ${panel}`}>
        <div className="mb-1 text-sm font-bold">Alerts, last 12 hours</div>
        <div className="h-36">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={alertHours} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
              <XAxis dataKey="label" tick={tick} interval={2} />
              <YAxis allowDecimals={false} tick={tick} />
              <Tooltip />
              <Area type="monotone" dataKey="count" stroke="#1d4ed8" fill="#93c5fd" fillOpacity={0.85} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

function movementTrendSummary(scenarios: Scenario[]) {
  const matched = scenarios.filter((scenario) => {
    const text = `${scenario.name || ''} ${scenario.status_row || ''}`;
    if (!/unbarr|resum/i.test(text)) return false;
    const category = String(scenario.category || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    return /^trend$/i.test(category) || /trend/i.test(scenario.name || '');
  });
  return (['Unbarring', 'Resumption'] as const).map((title) => ({
    title,
    items: matched
      .filter((scenario) => {
        const text = `${scenario.name || ''} ${scenario.status_row || ''}`;
        if (title === 'Unbarring') return /unbarr/i.test(text);
        return /resum/i.test(text) && !/unbarr/i.test(text);
      })
      .map((scenario) => {
        const points = trendPoints(scenario);
        const latest = points.length ? points[points.length - 1].value : null;
        const previous = points.length > 1 ? points[points.length - 2].value : null;
        return {
          id: scenario.id,
          name: scenario.name,
          category: scenario.category || 'Trend',
          band: gradeScenario(scenario),
          points,
          latest,
          delta: latest != null && previous != null ? latest - previous : null,
        };
      }),
  }));
}

function trendPoints(scenario: Scenario) {
  const rows = scenario.snapshot?.graphRows?.length ? scenario.snapshot.graphRows : scenario.snapshot?.rows || [];
  if (!rows.length) return [] as Array<{ label: string; value: number }>;
  const keys = Object.keys(rows[0] || {});
  const hourKeys = keys.filter((key) => /^H\d{1,2}$/i.test(key)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (hourKeys.length >= 2) {
    return hourKeys.map((key) => ({
      label: key,
      value: rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0),
    }));
  }
  const valueName = String(scenario.value_field || 'VALUE');
  const labelName = String(scenario.label_field || 'LABEL');
  const valueKey = keys.find((key) => key.toUpperCase() === valueName.toUpperCase());
  const labelKey = keys.find((key) => key.toUpperCase() === labelName.toUpperCase()) || keys.find((key) => key !== valueKey) || keys[0];
  if (!valueKey) return [];
  return rows
    .map((row) => ({ label: String(row[labelKey] ?? ''), value: Number(row[valueKey]) }))
    .filter((point) => Number.isFinite(point.value));
}

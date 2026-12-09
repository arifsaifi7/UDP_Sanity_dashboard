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
import { tallyBands } from './CategoryVisibility';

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

  const healthPct = graded ? Math.round((counts.healthy / graded) * 100) : null;

  return (
    <div className="mt-3 grid gap-2 xl:grid-cols-2">
      <div className={`rounded-xl border p-3 ${panel}`}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="text-sm font-bold">Overall health</div>
          <div className={`text-xs ${muted}`}>{scenarios.length} checks · {graded} graded</div>
        </div>
        <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <div>
            <div className={`text-3xl font-bold tabular-nums leading-none ${healthPct == null ? muted : healthPct >= 80 ? (dark ? 'text-emerald-200' : 'text-emerald-800') : healthPct >= 60 ? (dark ? 'text-amber-200' : 'text-amber-800') : (dark ? 'text-rose-200' : 'text-rose-700')}`}>{healthPct == null ? '—' : `${healthPct}%`}</div>
            <div className={`mt-1 text-xs ${muted}`}>Healthy checks / graded checks</div>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
            <div className="font-bold text-emerald-700" style={{ color: BAND_COLOR.healthy }}>Healthy {counts.healthy}</div>
            <div className="font-bold" style={{ color: BAND_COLOR.warning }}>Warning {counts.warning}</div>
            <div className="font-bold" style={{ color: BAND_COLOR.critical }}>Critical {counts.critical}</div>
            <div className={`font-bold ${muted}`}>Not graded {counts.ungraded}</div>
          </div>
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
      <div className={`rounded-xl border p-3 ${panel}`}>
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

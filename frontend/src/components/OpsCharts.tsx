import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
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
  healthy: '#34d399',
  warning: '#fbbf24',
  critical: '#fb7185',
  ungraded: '#94a3b8',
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
  const categoryBars = useMemo(() => {
    const names = [...new Set(scenarios.map((scenario) => scenario.category || 'General'))];
    return names.map((name) => {
      const members = scenarios.filter((scenario) => (scenario.category || 'General') === name);
      const band = tallyBands(members);
      return { name, healthy: band.healthy, warning: band.warning, critical: band.critical, ungraded: band.ungraded };
    }).sort((a, b) => b.critical - a.critical || b.warning - a.warning || a.name.localeCompare(b.name));
  }, [scenarios]);
  const lobBars = useMemo(() => {
    const names = [...new Set(scenarios.map((scenario) => (scenario.lob || '').trim()).filter(Boolean))];
    return names.map((name) => {
      const members = scenarios.filter((scenario) => (scenario.lob || '').trim() === name);
      const band = tallyBands(members);
      return { name, healthy: band.healthy, warning: band.warning, critical: band.critical };
    }).slice(0, 6);
  }, [scenarios]);
  const openCategory = (name: string) => navigate(`/alert-states?category=${encodeURIComponent(name)}`);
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
  const tick = { fill: dark ? '#94a3b8' : '#64748b', fontSize: 10 };

  return (
    <div className="mt-3 grid gap-2 xl:grid-cols-3">
      <div className={`rounded-xl border p-2 ${panel}`}>
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="text-[11px] font-semibold">Check health</div>
          <div className={`text-[10px] ${muted}`}>{graded ? `${counts.healthy} of ${graded} within threshold` : 'No graded check yet'}</div>
        </div>
        {bandSlices.length ? (
          <div className="grid grid-cols-[108px_minmax(0,1fr)] items-center gap-2">
            <div className="h-28">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={bandSlices} dataKey="value" nameKey="name" innerRadius={28} outerRadius={48} paddingAngle={2} onClick={() => navigate('/alert-states')}>
                    {bandSlices.map((slice) => <Cell key={slice.key} fill={BAND_COLOR[slice.key]} className="cursor-pointer" />)}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="space-y-1">
              {bandRows.map((row) => {
                const share = scenarios.length ? Math.round((row.value / scenarios.length) * 100) : 0;
                return (
                  <button key={row.key} type="button" className="block w-full text-left" onClick={() => navigate('/alert-states')}>
                    <div className="flex items-center justify-between text-[10px]">
                      <span>{row.name}</span>
                      <span className="font-semibold">{row.value}</span>
                    </div>
                    <div className={`mt-0.5 h-1.5 overflow-hidden rounded-full ${dark ? 'bg-white/10' : 'bg-slate-200'}`}>
                      <div className="h-full rounded-full" style={{ width: `${share}%`, background: BAND_COLOR[row.key] }} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : <div className={`flex h-28 items-center text-xs ${muted}`}>No checks loaded.</div>}
        {lobBars.length > 1 ? (
          <div className="mt-2 h-24">
            <div className={`mb-0.5 text-[10px] font-semibold ${muted}`}>Health by customer unit</div>
            <ResponsiveContainer width="100%" height="80%">
              <BarChart data={lobBars} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                <XAxis dataKey="name" tick={tick} interval={0} />
                <YAxis allowDecimals={false} tick={tick} />
                <Tooltip />
                <Bar dataKey="healthy" stackId="lob" fill="#34d399" />
                <Bar dataKey="warning" stackId="lob" fill="#fbbf24" />
                <Bar dataKey="critical" stackId="lob" fill="#fb7185" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : null}
      </div>
      <div className={`rounded-xl border p-2 ${panel}`}>
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="text-[11px] font-semibold">Category pressure</div>
          <div className={`text-[10px] ${muted}`}>{categoryBars.length} categories</div>
        </div>
        {categoryBars.length ? (
          <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
            {categoryBars.map((row) => {
              const total = row.healthy + row.warning + row.critical + row.ungraded || 1;
              return (
                <button key={row.name} type="button" className="block w-full text-left" onClick={() => openCategory(row.name)}>
                  <div className="flex items-center justify-between gap-2 text-[10px]">
                    <span className="truncate font-semibold">{row.name}</span>
                    <span className={muted}>{row.critical} critical · {row.warning} warning · {row.healthy} healthy</span>
                  </div>
                  <div className={`mt-0.5 flex h-2 overflow-hidden rounded-full ${dark ? 'bg-white/10' : 'bg-slate-200'}`}>
                    <div style={{ width: `${(row.healthy / total) * 100}%`, background: '#34d399' }} />
                    <div style={{ width: `${(row.warning / total) * 100}%`, background: '#fbbf24' }} />
                    <div style={{ width: `${(row.critical / total) * 100}%`, background: '#fb7185' }} />
                    <div style={{ width: `${(row.ungraded / total) * 100}%`, background: '#94a3b8' }} />
                  </div>
                </button>
              );
            })}
          </div>
        ) : <div className={`flex h-36 items-center text-xs ${muted}`}>No categories yet.</div>}
      </div>
      <div className={`rounded-xl border p-2 ${panel}`}>
        <div className="mb-1 text-[11px] font-semibold">Alerts, last 12 hours</div>
        <div className="h-36">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={alertHours} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
              <XAxis dataKey="label" tick={tick} interval={2} />
              <YAxis allowDecimals={false} tick={tick} />
              <Tooltip />
              <Area type="monotone" dataKey="count" stroke="#38bdf8" fill="#38bdf8" fillOpacity={0.25} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

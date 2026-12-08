import { useMemo } from 'react';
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
  const counts = tallyBands(scenarios);
  const bandSlices = [
    { name: 'Healthy', key: 'healthy', value: counts.healthy },
    { name: 'Warning', key: 'warning', value: counts.warning },
    { name: 'Critical', key: 'critical', value: counts.critical },
    { name: 'Not graded', key: 'ungraded', value: counts.ungraded },
  ].filter((slice) => slice.value > 0);
  const categoryBars = useMemo(() => {
    const names = [...new Set(scenarios.map((scenario) => scenario.category || 'General'))];
    return names.map((name) => {
      const members = scenarios.filter((scenario) => (scenario.category || 'General') === name);
      const band = tallyBands(members);
      return { name, healthy: band.healthy, warning: band.warning, critical: band.critical };
    }).slice(0, 8);
  }, [scenarios]);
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
        <div className="mb-1 text-[11px] font-semibold">Check health</div>
        <div className="h-36">
          {bandSlices.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={bandSlices} dataKey="value" nameKey="name" innerRadius={36} outerRadius={58} paddingAngle={2}>
                  {bandSlices.map((slice) => <Cell key={slice.key} fill={BAND_COLOR[slice.key]} />)}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          ) : <div className={`flex h-full items-center text-xs ${muted}`}>No checks loaded.</div>}
        </div>
      </div>
      <div className={`rounded-xl border p-2 ${panel}`}>
        <div className="mb-1 text-[11px] font-semibold">Category pressure</div>
        <div className="h-36">
          {categoryBars.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={categoryBars} margin={{ top: 8, right: 4, left: -20, bottom: 0 }}>
                <XAxis dataKey="name" tick={tick} interval={0} hide={categoryBars.length > 5} />
                <YAxis allowDecimals={false} tick={tick} />
                <Tooltip />
                <Bar dataKey="healthy" stackId="a" fill="#34d399" />
                <Bar dataKey="warning" stackId="a" fill="#fbbf24" />
                <Bar dataKey="critical" stackId="a" fill="#fb7185" />
              </BarChart>
            </ResponsiveContainer>
          ) : <div className={`flex h-full items-center text-xs ${muted}`}>No categories yet.</div>}
        </div>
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

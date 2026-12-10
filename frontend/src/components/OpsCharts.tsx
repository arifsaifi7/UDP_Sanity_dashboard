import { useNavigate } from 'react-router-dom';
import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';
import type { Scenario } from '../lib/types';
import { tallyBands } from './CategoryVisibility';

const BAND_COLOR: Record<string, string> = {
  healthy: '#059669',
  warning: '#d97706',
  critical: '#e11d48',
  ungraded: '#64748b',
};

interface Props {
  scenarios: Scenario[];
  dark: boolean;
  panel: string;
  muted: string;
}

export default function OpsCharts({ scenarios, dark, panel, muted }: Props) {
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
  const tipStyle = {
    background: dark ? '#020617' : '#fff',
    border: dark ? '1px solid #475569' : '1px solid #e2e8f0',
    borderRadius: 8,
    fontSize: 12,
    color: dark ? '#f8fafc' : '#0f172a',
  };

  const healthPct = graded ? Math.round((counts.healthy / graded) * 100) : null;
  const pctClass = healthPct == null ? muted : healthPct >= 80 ? (dark ? 'text-emerald-200' : 'text-emerald-800') : healthPct >= 60 ? (dark ? 'text-amber-200' : 'text-amber-800') : (dark ? 'text-rose-200' : 'text-rose-700');

  return (
    <>
      <div className={`flex h-full flex-col rounded-xl border p-3 ${panel}`}>
        <div className="mb-2 flex items-start justify-between gap-2">
          <div className="text-sm font-bold leading-tight">System Health Anomaly</div>
          <div className={`text-right text-[11px] leading-tight ${muted}`}>{scenarios.length} checks<br />{graded} graded</div>
        </div>
        <div className={`text-3xl font-bold tabular-nums leading-none ${pctClass}`}>{healthPct == null ? '—' : `${healthPct}%`}</div>
        <div className={`mt-1 text-[11px] ${muted}`}>Healthy checks / graded checks</div>
        {bandSlices.length ? (
          <>
            <div className="mx-auto mt-1 h-28 w-28">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={bandSlices} dataKey="value" nameKey="name" innerRadius={28} outerRadius={46} paddingAngle={2} onClick={() => navigate('/alert-states')}>
                    {bandSlices.map((slice) => <Cell key={slice.key} fill={BAND_COLOR[slice.key]} className="cursor-pointer" />)}
                  </Pie>
                  <Tooltip contentStyle={tipStyle} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-2 space-y-1.5">
              {bandRows.map((row) => {
                const share = scenarios.length ? Math.round((row.value / scenarios.length) * 100) : 0;
                return (
                  <button key={row.key} type="button" className="block w-full text-left" onClick={() => navigate('/alert-states')}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold" style={{ color: BAND_COLOR[row.key] }}>{row.name}</span>
                      <span className="font-bold tabular-nums">{row.value}</span>
                    </div>
                    <div className={`mt-0.5 h-1.5 overflow-hidden rounded-full ${dark ? 'bg-slate-800' : 'bg-slate-200'}`}>
                      <div className="h-full rounded-full" style={{ width: `${share}%`, background: BAND_COLOR[row.key] }} />
                    </div>
                  </button>
                );
              })}
            </div>
          </>
        ) : <div className={`flex h-28 items-center text-xs ${muted}`}>No checks loaded.</div>}
      </div>
    </>
  );
}

import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  AreaChart,
  Area,
  Cell,
  Tooltip,
  XAxis,
  YAxis,
  CartesianGrid,
  Legend,
  LabelList,
} from 'recharts';
import type { Scenario } from '../lib/types';

const COLORS = ['#e60023', '#ff6f00', '#22c55e', '#3b82f6', '#a855f7', '#06b6d4', '#f59e0b', '#ef4444'];
const LOB_COLORS: Record<string, string> = {
  BLACK: '#111827',
  MOB: '#2563eb',
  MOBILITY: '#2563eb',
  MOS: '#16a34a',
  TM: '#d97706',
  TELEMEDIA: '#d97706',
  DTH: '#7c3aed',
};

function sliceColor(name: string, index: number) {
  return LOB_COLORS[name.trim().toUpperCase()] || COLORS[index % COLORS.length];
}

function seriesStroke(name: string, index: number, dark?: boolean) {
  const key = name.trim().toUpperCase().replace(/\s+\(\d+\)$/, '');
  if (dark && key === 'BLACK') return '#f8fafc';
  return LOB_COLORS[key] || COLORS[index % COLORS.length];
}

function formatCount(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return n.toLocaleString();
}

function wrapName(text: string, width = 18) {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines: string[] = [];
  let current = '';
  words.forEach((word) => {
    const next = current ? `${current} ${word}` : word;
    if (current && next.length > width) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  });
  if (current) lines.push(current);
  return lines.slice(0, 3);
}

function WrappedTick({ x = 0, y = 0, payload }: { x?: number; y?: number; payload?: { value?: unknown } }) {
  const lines = wrapName(String(payload?.value ?? ''));
  return (
    <g transform={`translate(${x},${y})`}>
      <text textAnchor="middle" fill="#334155" fontSize={11}>
        {lines.map((line, index) => (
          <tspan key={line} x={0} dy={index === 0 ? 14 : 13}>
            {line}
          </tspan>
        ))}
      </text>
    </g>
  );
}

function formatAxis(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  if (abs >= 1000000) {
    const scaled = n / 1000000;
    return `${Math.abs(scaled) >= 10 ? Math.round(scaled) : Math.round(scaled * 10) / 10}M`;
  }
  if (abs >= 1000) {
    const scaled = n / 1000;
    return `${Math.abs(scaled) >= 10 ? Math.round(scaled) : Math.round(scaled * 10) / 10}k`;
  }
  return String(Math.round(n));
}

function ChartTip({
  active,
  payload,
  label,
  dark,
}: {
  active?: boolean;
  payload?: Array<{ name?: string; value?: number | string; color?: string }>;
  label?: string | number;
  dark?: boolean;
}) {
  if (!active || !payload?.length) return null;
  const rows = payload.filter((item) => item.value != null && item.value !== '');
  if (!rows.length) return null;
  return (
    <div className={dark ? 'rounded-lg border border-slate-600 bg-slate-950 px-2.5 py-1.5 text-xs shadow-md' : 'rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-md'}>
      {label != null && String(label) !== '' && <div className={`mb-1 font-semibold ${dark ? 'text-slate-100' : 'text-slate-800'}`}>{label}</div>}
      {rows.map((item, i) => (
        <div key={`${item.name}-${i}`} className="flex items-center gap-2 py-0.5">
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: item.color || '#64748b' }} />
          <span className={dark ? 'text-slate-300' : 'text-slate-500'}>{item.name}</span>
          <span className={`ml-2 font-semibold tabular-nums ${dark ? 'text-white' : 'text-slate-800'}`}>{formatCount(item.value)}</span>
        </div>
      ))}
    </div>
  );
}

const axisTick = { fontSize: 11, fill: '#64748b' };
const CHART_ROW_CAP = 240;

type Slice = { name: string; value: number };

function slicesOf(rows: Array<Record<string, any>>, labelField: string | null, valueField: string | null): Slice[] {
  const nameKey = labelField || '';
  const amountKey = valueField || '';
  return rows
    .map((row) => ({
      name: String(row[nameKey] ?? '').trim(),
      value: Number(row[amountKey]) || 0,
    }))
    .filter((slice) => slice.name && slice.value > 0)
    .sort((a, b) => b.value - a.value);
}

function DonutView({ slices, onDrill }: { slices: Slice[]; onDrill?: (slice?: string) => void }) {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const drawn = total > 0 ? slices : [{ name: 'None', value: 1 }];
  return (
    <div className="flex flex-col">
      <div className="relative h-6 w-full">
        <div className="absolute inset-0 flex overflow-hidden rounded-full">
          {drawn.map((slice, i) => (
            <button
              key={slice.name}
              type="button"
              disabled={!onDrill || total <= 0}
              title={total > 0 ? `${slice.name}: ${formatCount(slice.value)}` : undefined}
              onClick={() => onDrill?.(slice.name)}
              className={`h-full min-w-[6px] ${onDrill && total > 0 ? 'cursor-pointer hover:brightness-110' : 'cursor-default'}`}
              style={{
                flex: `${Math.max(slice.value, 0.001)} 1 0`,
                background: total > 0 ? sliceColor(slice.name, i) : '#e2e8f0',
              }}
            />
          ))}
        </div>
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <button
            type="button"
            onClick={() => onDrill?.()}
            disabled={!onDrill}
            title={onDrill ? 'Show all records' : undefined}
            className={`pointer-events-auto h-5 min-w-[2.25rem] rounded-full bg-white px-2 text-[11px] font-bold leading-none tabular-nums text-slate-800 shadow-sm ${
              onDrill ? 'cursor-pointer hover:underline decoration-2 underline-offset-2' : 'cursor-default'
            }`}
          >
            {formatCount(total)}
          </button>
        </div>
      </div>
      <ul className="flex flex-col gap-1 px-1 pt-1">
        {slices.map((slice, i) => (
          <li key={slice.name} className="flex items-start gap-1.5 min-w-0 text-[11px] text-slate-700">
            <span className="mt-1 h-2.5 w-2.5 rounded-full shrink-0" style={{ background: sliceColor(slice.name, i) }} />
            <span className="font-medium leading-snug break-words">{slice.name}</span>
            <button
              type="button"
              disabled={!onDrill}
              title={onDrill ? `Show ${slice.name} records` : undefined}
              onClick={() => onDrill?.(slice.name)}
              className={`ml-auto shrink-0 tabular-nums font-semibold text-slate-800 ${
                onDrill ? 'cursor-pointer hover:underline decoration-2 underline-offset-4' : 'cursor-default'
              }`}
            >
              {formatCount(slice.value)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function RankView({ slices }: { slices: Slice[] }) {
  const data = slices.slice(0, 12);
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 64, left: 4, bottom: 4 }}>
        <XAxis type="number" hide />
        <YAxis
          type="category"
          dataKey="name"
          width={78}
          axisLine={false}
          tickLine={false}
          tick={{ fontSize: 11, fill: '#334155' }}
        />
        <Tooltip content={<ChartTip />} />
        <Bar dataKey="value" name="Value" radius={[0, 6, 6, 0]} barSize={14} maxBarSize={18}>
          {data.map((slice, i) => (
            <Cell key={slice.name} fill={sliceColor(slice.name, i)} />
          ))}
          <LabelList dataKey="value" position="right" formatter={(value: unknown) => formatCount(value)} style={{ fontSize: 10, fill: '#475569' }} />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

function ShareView({ slices }: { slices: Slice[] }) {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const max = Math.max(...slices.map((slice) => slice.value), 1);
  return (
    <ul className="h-full overflow-auto flex flex-col justify-center gap-2.5 px-1 py-1">
      {slices.map((slice, i) => {
        const pct = total ? Math.round((slice.value / total) * 100) : 0;
        return (
          <li key={slice.name}>
            <div className="flex items-baseline justify-between gap-2 text-[11px]">
              <span className="truncate font-medium text-slate-700">{slice.name}</span>
              <span className="shrink-0 tabular-nums text-slate-500">
                {formatCount(slice.value)} <span className="text-slate-400">{pct}%</span>
              </span>
            </div>
            <div className="mt-1 h-2.5 rounded-full bg-slate-200/80 overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{ width: `${Math.max(2, Math.round((slice.value / max) * 100))}%`, background: sliceColor(slice.name, i) }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export default function WidgetChart({
  scenario,
  rows,
  labelField,
  valueField,
  valueFields,
  onDrill,
  dark = false,
}: {
  scenario: Scenario;
  rows: Array<Record<string, any>>;
  labelField: string | null;
  valueField: string | null;
  valueFields?: string[];
  onDrill?: (slice?: string) => void;
  dark?: boolean;
}) {
  const color = scenario.color || '#e60023';
  const chartType = scenario.chart_type;
  const plotted = rows.length > CHART_ROW_CAP ? rows.slice(0, CHART_ROW_CAP) : rows;
  const slices = slicesOf(plotted, labelField, valueField);

  if (chartType === 'pie' || chartType === 'donut' || chartType === 'rank' || chartType === 'share') {
    if (chartType === 'rank' || chartType === 'share') {
      if (!slices.length) {
        return <div className="h-full flex items-center justify-center text-xs text-slate-400">No values to chart.</div>;
      }
      if (chartType === 'rank') return <RankView slices={slices} />;
      return <ShareView slices={slices} />;
    }
    return <DonutView slices={slices} onDrill={onDrill} />;
  }

  const pivoted =
    chartType === 'bar' || chartType === 'area' || chartType === 'line'
      ? pivotTrend(plotted, labelField, scenario.chart_layout)
      : null;

  const seriesFields = (valueFields || []).filter(Boolean);
  if (seriesFields.length > 1 && (chartType === 'bar' || chartType === 'line' || chartType === 'area')) {
    const xKey = labelField || 'label';
    const many = plotted.length > 8;
    const common = [
      <CartesianGrid key="grid" stroke="#e8eef5" vertical={false} />,
      <XAxis
        key="x"
        dataKey={xKey}
        tick={{ fontSize: 11, fill: '#64748b' }}
        interval={0}
        angle={many ? -32 : 0}
        textAnchor={many ? 'end' : 'middle'}
        height={many ? 52 : 28}
      />,
      <YAxis key="y" tick={axisTick} tickFormatter={formatAxis} width={44} />,
      <Tooltip key="tip" content={<ChartTip />} />,
      <Legend key="legend" wrapperStyle={{ fontSize: 11 }} />,
    ];
    if (chartType === 'line') {
      return (
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={plotted} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            {common}
            {seriesFields.map((name, i) => (
              <Line
                key={name}
                type="monotone"
                dataKey={name}
                stroke={sliceColor(name, i)}
                strokeWidth={2.5}
                dot={{ r: 3 }}
                activeDot={{ r: 5 }}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      );
    }
    if (chartType === 'area') {
      return (
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={plotted} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            {common}
            {seriesFields.map((name, i) => (
              <Area
                key={name}
                type="monotone"
                dataKey={name}
                stroke={sliceColor(name, i)}
                fill={sliceColor(name, i)}
                fillOpacity={0.16}
                strokeWidth={2}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      );
    }
    return (
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={plotted} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          {common}
          {seriesFields.map((name, i) => (
            <Bar key={name} dataKey={name} fill={sliceColor(name, i)} radius={[4, 4, 0, 0]} maxBarSize={28} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    );
  }

  if (pivoted && chartType === 'bar') {
    const strokeOf = (name: string, index: number) => (dark ? seriesStroke(name, index, true) : sliceColor(name, index));
    return (
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={pivoted.data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={dark ? '#334155' : '#e8eef5'} vertical={false} />
          <XAxis dataKey="x" interval={dark ? 3 : 0} angle={-32} textAnchor="end" height={dark ? 36 : 52} tick={{ fontSize: 10, fill: dark ? '#cbd5e1' : '#64748b' }} />
          <YAxis tick={dark ? { fontSize: 11, fill: '#cbd5e1' } : axisTick} tickFormatter={formatAxis} width={dark ? 36 : 44} />
          <Tooltip content={<ChartTip dark={dark} />} />
          <Legend wrapperStyle={{ fontSize: 11 }} formatter={(value) => <span style={{ color: dark ? '#e2e8f0' : '#334155' }}>{value}</span>} />
          {pivoted.series.map((name, i) => (
            <Bar key={name} dataKey={name} fill={strokeOf(name, i)} radius={[4, 4, 0, 0]} maxBarSize={22} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    );
  }

  if (chartType === 'bar') {
    const xKey = labelField as string;
    const yKey = valueField as string;
    const names = plotted.map((row) => String(row[xKey] ?? ''));
    const longest = names.reduce((max, name) => Math.max(max, name.length), 0);
    if (plotted.length <= 12) {
      const nameWidth = Math.min(240, Math.max(120, Math.min(longest, 28) * 6.8));
      return (
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={plotted} layout="vertical" margin={{ top: 4, right: 72, left: 4, bottom: 4 }}>
            <XAxis type="number" hide />
            <YAxis
              type="category"
              dataKey={xKey}
              width={nameWidth}
              axisLine={false}
              tickLine={false}
              interval={0}
              tick={{ fontSize: 12, fill: '#1e293b' }}
            />
            <Tooltip content={<ChartTip />} />
            <Bar dataKey={yKey} name={yKey} radius={[0, 6, 6, 0]} barSize={18} maxBarSize={24}>
              {plotted.map((row, i) => (
                <Cell key={`${names[i]}-${i}`} fill={sliceColor(names[i], i)} />
              ))}
              <LabelList
                dataKey={yKey}
                position="right"
                formatter={(value: unknown) => formatCount(value)}
                style={{ fontSize: 12, fill: '#0f172a', fontWeight: 700 }}
              />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      );
    }
    return (
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={plotted} margin={{ top: 22, right: 8, left: 0, bottom: 8 }}>
          <CartesianGrid stroke="#e8eef5" vertical={false} />
          <XAxis dataKey={xKey} interval={0} height={58} tick={<WrappedTick />} />
          <YAxis tick={axisTick} tickFormatter={formatAxis} width={44} />
          <Tooltip content={<ChartTip />} />
          <Bar dataKey={yKey} name={yKey} radius={[6, 6, 0, 0]} maxBarSize={42}>
            {plotted.map((row, i) => (
              <Cell key={`${names[i]}-${i}`} fill={sliceColor(names[i], i)} />
            ))}
            <LabelList
              dataKey={yKey}
              position="top"
              formatter={(value: unknown) => formatCount(value)}
              style={{ fontSize: 11, fill: '#0f172a', fontWeight: 700 }}
            />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    );
  }

  if (pivoted && chartType === 'area') {
    const strokeOf = (name: string, index: number) => (dark ? seriesStroke(name, index, true) : sliceColor(name, index));
    return (
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={pivoted.data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={dark ? '#334155' : '#e8eef5'} vertical={false} />
          <XAxis dataKey="x" interval={dark ? 3 : 0} angle={-32} textAnchor="end" height={dark ? 36 : 52} tick={{ fontSize: 10, fill: dark ? '#cbd5e1' : '#64748b' }} />
          <YAxis tick={dark ? { fontSize: 11, fill: '#cbd5e1' } : axisTick} tickFormatter={formatAxis} width={dark ? 36 : 44} />
          <Tooltip content={<ChartTip dark={dark} />} />
          <Legend wrapperStyle={{ fontSize: 11 }} formatter={(value) => <span style={{ color: dark ? '#e2e8f0' : '#334155' }}>{value}</span>} />
          {pivoted.series.map((name, i) => (
            <Area
              key={name}
              type="monotone"
              dataKey={name}
              stroke={strokeOf(name, i)}
              fill={strokeOf(name, i)}
              fillOpacity={dark ? 0.18 : 0.15}
              strokeWidth={2}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    );
  }

  if (chartType === 'area') {
    return (
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={plotted} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={`grad-${scenario.id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.45} />
              <stop offset="100%" stopColor={color} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={dark ? '#334155' : '#e8eef5'} vertical={false} />
          <XAxis dataKey={labelField as string} tick={{ fontSize: 11, fill: dark ? '#cbd5e1' : '#64748b' }} />
          <YAxis tick={dark ? { fontSize: 11, fill: '#cbd5e1' } : axisTick} tickFormatter={formatAxis} width={dark ? 36 : 44} />
          <Tooltip content={<ChartTip dark={dark} />} />
          <Area type="monotone" dataKey={valueField as string} stroke={color} strokeWidth={2.5} fill={`url(#grad-${scenario.id})`} />
        </AreaChart>
      </ResponsiveContainer>
    );
  }

  if (pivoted) {
    const strokeOf = (name: string, index: number) => (dark ? seriesStroke(name, index, true) : sliceColor(name, index));
    return (
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={pivoted.data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={dark ? '#334155' : '#e8eef5'} vertical={false} />
          <XAxis dataKey="x" interval={dark ? 3 : 0} angle={-32} textAnchor="end" height={dark ? 36 : 52} tick={{ fontSize: 10, fill: dark ? '#cbd5e1' : '#64748b' }} />
          <YAxis tick={dark ? { fontSize: 11, fill: '#cbd5e1' } : axisTick} tickFormatter={formatAxis} width={dark ? 36 : 44} />
          <Tooltip content={<ChartTip dark={dark} />} />
          <Legend wrapperStyle={{ fontSize: 11 }} formatter={(value) => <span style={{ color: dark ? '#e2e8f0' : '#334155' }}>{value}</span>} />
          {pivoted.series.map((name, i) => (
            <Line
              key={name}
              type="monotone"
              dataKey={name}
              stroke={strokeOf(name, i)}
              strokeWidth={2.5}
              dot={{ r: dark ? 0 : 2 }}
              activeDot={{ r: 4 }}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    );
  }

  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={plotted} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid stroke={dark ? '#334155' : '#e8eef5'} vertical={false} />
        <XAxis dataKey={labelField as string} tick={{ fontSize: 11, fill: dark ? '#cbd5e1' : '#64748b' }} />
        <YAxis tick={dark ? { fontSize: 11, fill: '#cbd5e1' } : axisTick} tickFormatter={formatAxis} width={dark ? 36 : 44} />
        <Tooltip content={<ChartTip dark={dark} />} />
        <Line type="monotone" dataKey={valueField as string} stroke={color} strokeWidth={2.5} dot={{ r: dark ? 0 : 3 }} activeDot={{ r: 5 }} />
      </LineChart>
    </ResponsiveContainer>
  );
}

function pivotTrend(
  rows: Array<Record<string, any>>,
  labelField: string | null,
  layout?: string | null
) {
  if (!rows.length) return null;
  const keys = Object.keys(rows[0]);
  const hourKeys = keys.filter((k) => /^H\d{1,2}$/i.test(k));
  const useRows = layout === 'rows' || (layout !== 'single' && hourKeys.length >= 8);
  if (!useRows) return null;

  const named =
    labelField && keys.find((k) => k.toUpperCase() === labelField.toUpperCase() && !/^H\d{1,2}$/i.test(k));
  const nameKey =
    named ||
    keys.find((k) => rows.some((r) => r[k] != null && r[k] !== '' && !Number.isFinite(Number(r[k])))) ||
    keys.find((k) => !hourKeys.includes(k)) ||
    keys[0];

  const xKeys =
    layout === 'rows'
      ? keys.filter(
          (k) =>
            k !== nameKey &&
            rows.some((r) => r[k] != null && r[k] !== '' && Number.isFinite(Number(r[k])))
        )
      : hourKeys.slice();
  xKeys.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (xKeys.length < 2) return null;

  const series = rows.map((r, i) => {
    const base = String(r[nameKey] ?? `Series ${i + 1}`);
    const dupes = rows.slice(0, i).filter((prev) => String(prev[nameKey] ?? '') === base).length;
    return dupes ? `${base} (${dupes + 1})` : base;
  });
  const data = xKeys.map((x) => {
    const point: Record<string, any> = { x };
    rows.forEach((r, i) => {
      const n = Number(r[x]);
      point[series[i]] = Number.isFinite(n) ? n : null;
    });
    return point;
  });
  return { data, series };
}

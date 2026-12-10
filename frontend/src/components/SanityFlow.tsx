import { useEffect, useMemo, useRef, useState } from 'react';
import api, { requestError } from '../lib/api';
import { StatusLegend, StatusSegmentBar, formatCount, segmentsFromCounts } from './StatusSegmentBar';

interface FlowRow {
  lob: string;
  action: string;
  lobName: string;
  completed: number;
  softSuccess: number;
  failed: number;
  initiated: number;
  profileActive: number;
  profileClose: number;
  ptpBulk: number;
}

interface FlowResponse {
  error?: string;
  rows?: FlowRow[];
}

const ACTION_ORDER = ['Unbarring', 'Barring', 'Resumption', 'Suspension', 'Disconnection'];
const PRESETS = [
  { label: '15 min', minutes: 15 },
  { label: '45 min', minutes: 45 },
  { label: '1 hr', minutes: 60 },
  { label: '6 hr', minutes: 360 },
  { label: '24 hr', minutes: 1440 },
];

function minutesOf(amount: number, unit: 'minute' | 'hour') {
  const value = Math.trunc(Number(amount));
  if (!Number.isFinite(value) || value < 0) return 0;
  return unit === 'hour' ? value * 60 : value;
}

function actionRank(name: string) {
  const index = ACTION_ORDER.findIndex((item) => item.toLowerCase() === name.toLowerCase());
  return index === -1 ? ACTION_ORDER.length : index;
}

const FLOW_ROW = 'md:grid-cols-[minmax(0,1.05fr)_76px_minmax(150px,1fr)_64px_minmax(150px,0.9fr)]';

const PROFILE_PARTS = [
  { key: 'profileActive' as const, label: 'Profile active', color: '#4F46E5' },
  { key: 'profileClose' as const, label: 'Profile close', color: '#7C3AED' },
  { key: 'ptpBulk' as const, label: 'PTP bulk', color: '#0284C7' },
];

const BAND_BADGE = {
  healthy: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  critical: 'border-rose-200 bg-rose-50 text-rose-700',
};

function bandOf(row: FlowRow) {
  if (row.failed > 0) return 'critical' as const;
  if (row.initiated > 0) return 'warning' as const;
  return 'healthy' as const;
}

function checkName(row: FlowRow) {
  const action = (row.action || 'Order').toUpperCase();
  const name = (row.lobName || row.lob || 'LOB').toUpperCase();
  return `${action} - ${name}`;
}

function checkDetail(row: FlowRow) {
  const lob = (row.lob || '').toUpperCase();
  const name = (row.lobName || '').toUpperCase();
  if (lob && name && lob !== name) return lob;
  return '';
}

function ProfileCapsule({ row }: { row: FlowRow }) {
  const parts = PROFILE_PARTS.map((part) => ({ ...part, value: Math.max(0, Number(row[part.key]) || 0) }));
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const title = parts.map((part) => `${part.label} ${formatCount(part.value)}`).join(' · ');
  return (
    <div className="min-w-0" title={title}>
      <div className="flex h-5 w-full overflow-hidden rounded-full bg-slate-200">
        {total === 0 ? (
          <div className="flex flex-1 items-center justify-center text-[13px] font-bold text-slate-500">0</div>
        ) : parts.filter((part) => part.value > 0).map((part, index) => (
          <div
            key={part.key}
            className="flex items-center justify-center text-[13px] font-bold leading-none text-white"
            style={{ flex: `${part.value} 1 0%`, minWidth: 6, background: part.color, borderLeft: index > 0 ? '2px solid #FFFFFF' : undefined }}
          >
            {part.value / total >= 0.14 ? formatCount(part.value) : ''}
          </div>
        ))}
      </div>
      <div className="mt-0.5 flex flex-wrap gap-x-2 text-[10.5px] font-semibold leading-none">
        {parts.map((part) => (
          <span key={part.key} style={{ color: part.color }}>{part.label} {formatCount(part.value)}</span>
        ))}
      </div>
    </div>
  );
}

function titleAction(name: string) {
  const text = name.trim();
  if (!text) return 'Other';
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
}

export default function SanityFlow() {
  const [mode, setMode] = useState<'last' | 'between'>('last');
  const [amount, setAmount] = useState(45);
  const [unit, setUnit] = useState<'minute' | 'hour'>('minute');
  const [fromAmount, setFromAmount] = useState(2);
  const [fromUnit, setFromUnit] = useState<'minute' | 'hour'>('hour');
  const [toAmount, setToAmount] = useState(0);
  const [toUnit, setToUnit] = useState<'minute' | 'hour'>('minute');
  const [lob, setLob] = useState('all');
  const [rows, setRows] = useState<FlowRow[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const flight = useRef(false);

  const span = useMemo(() => {
    if (mode === 'between') {
      return { fromMinutes: minutesOf(fromAmount, fromUnit), toMinutes: minutesOf(toAmount, toUnit) };
    }
    return { fromMinutes: minutesOf(amount, unit), toMinutes: 0 };
  }, [mode, amount, unit, fromAmount, fromUnit, toAmount, toUnit]);

  const spanOk = span.fromMinutes >= 1 && span.fromMinutes <= 10080 && span.toMinutes >= 0 && span.toMinutes < span.fromMinutes;

  useEffect(() => {
    if (!spanOk) return undefined;
    let stop = false;
    const load = () => {
      if (flight.current) return;
      flight.current = true;
      setLoading(true);
      api.get<FlowResponse>('/sanity/lob-flow', { params: span, timeout: 70000 }).then((response) => {
        if (stop) return;
        setRows(response.data?.rows || []);
        setError(response.data?.error || '');
      }).catch((err: any) => {
        if (stop) return;
        setError(requestError(err, 'Could not read the sanity window'));
      }).finally(() => {
        flight.current = false;
        if (!stop) setLoading(false);
      });
    };
    load();
    const timer = window.setInterval(load, 60000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [span, spanOk, nonce]);

  const lobs = useMemo(() => Array.from(new Set(rows.map((row) => row.lob).filter(Boolean))).sort(), [rows]);
  const visible = rows.filter((row) => lob === 'all' || row.lob === lob);
  const groups = useMemo(() => {
    const map = new Map<string, FlowRow[]>();
    visible.forEach((row) => {
      const key = row.action || 'Other';
      const list = map.get(key) || [];
      list.push(row);
      map.set(key, list);
    });
    return Array.from(map.entries())
      .sort((a, b) => actionRank(a[0]) - actionRank(b[0]) || a[0].localeCompare(b[0]))
      .map(([action, items]) => ({
        action,
        items: items.slice().sort((a, b) => a.lob.localeCompare(b.lob) || a.lobName.localeCompare(b.lobName)),
      }));
  }, [visible]);

  const spanLabel = span.toMinutes
    ? `${span.fromMinutes} min ago to ${span.toMinutes} min ago`
    : `last ${span.fromMinutes} min`;

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-3">
        <div>
          <div className="text-base font-bold text-slate-900">Sanity flow</div>
          <div className="text-xs text-slate-500">Orders by LOB and action on START_DATE · {spanLabel}{loading && !rows.length ? ' · reading' : ''}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className={`rounded-full border px-2.5 py-1 text-[11px] font-bold ${mode === 'last' && minutesOf(amount, unit) === preset.minutes ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 text-slate-700'}`}
              onClick={() => {
                setMode('last');
                setAmount(preset.minutes);
                setUnit('minute');
              }}
            >
              {preset.label}
            </button>
          ))}
          <button type="button" className="rounded-full border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-700" onClick={() => setNonce((value) => value + 1)}>Refresh</button>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3 px-4 py-3 text-xs">
        <label className="flex items-center gap-1 font-semibold text-slate-700">
          <input type="radio" checked={mode === 'last'} onChange={() => setMode('last')} /> Last
        </label>
        <input type="number" min={1} className="w-16 rounded-lg border border-slate-200 px-2 py-1" value={amount} disabled={mode !== 'last'} onChange={(event) => setAmount(Number(event.target.value))} />
        <select className="rounded-lg border border-slate-200 px-2 py-1" value={unit} disabled={mode !== 'last'} onChange={(event) => setUnit(event.target.value as 'minute' | 'hour')}>
          <option value="minute">minutes</option>
          <option value="hour">hours</option>
        </select>
        <label className="ml-2 flex items-center gap-1 font-semibold text-slate-700">
          <input type="radio" checked={mode === 'between'} onChange={() => setMode('between')} /> Between
        </label>
        <input type="number" min={1} className="w-16 rounded-lg border border-slate-200 px-2 py-1" value={fromAmount} disabled={mode !== 'between'} onChange={(event) => setFromAmount(Number(event.target.value))} />
        <select className="rounded-lg border border-slate-200 px-2 py-1" value={fromUnit} disabled={mode !== 'between'} onChange={(event) => setFromUnit(event.target.value as 'minute' | 'hour')}>
          <option value="minute">minutes</option>
          <option value="hour">hours</option>
        </select>
        <span className="text-slate-500">ago until</span>
        <input type="number" min={0} className="w-16 rounded-lg border border-slate-200 px-2 py-1" value={toAmount} disabled={mode !== 'between'} onChange={(event) => setToAmount(Number(event.target.value))} />
        <select className="rounded-lg border border-slate-200 px-2 py-1" value={toUnit} disabled={mode !== 'between'} onChange={(event) => setToUnit(event.target.value as 'minute' | 'hour')}>
          <option value="minute">minutes</option>
          <option value="hour">hours</option>
        </select>
        <span className="text-slate-500">ago</span>
        <select className="ml-auto rounded-lg border border-slate-200 px-2 py-1 font-semibold" value={lob} onChange={(event) => setLob(event.target.value)}>
          <option value="all">All LOBs</option>
          {lobs.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>
      {!spanOk ? <div className="px-4 pb-2 text-xs text-rose-700">Use a window from 1 minute up to 7 days, and keep the start earlier than the end.</div> : null}
      {error ? <div className="px-4 pb-2 text-sm text-rose-700">{error}</div> : null}
      {groups.length === 0 ? <div className="px-4 pb-4 text-xs text-slate-500">{loading && !error ? 'Reading the window…' : error ? '' : 'No rows in this START_DATE window.'}</div> : (
        <div className="border-t border-slate-100">
          <StatusLegend />
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-slate-100 px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            {PROFILE_PARTS.map((part) => (
              <span key={part.key} className="inline-flex items-center gap-1.5">
                <span className="h-3 w-5 rounded-full" style={{ background: part.color }} />
                {part.label}
              </span>
            ))}
          </div>
          <div className={`hidden ${FLOW_ROW} gap-2 border-b border-slate-100 px-4 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 md:grid`}>
            <div>Check</div>
            <div>Severity</div>
            <div>Health distribution</div>
            <div className="text-right">Total</div>
            <div>Profiles</div>
          </div>
          {groups.map((group) => (
            <section key={group.action}>
              <div className="border-b border-slate-100 px-4 py-1">
                <span className="inline-flex max-w-full rounded-md bg-gradient-to-r from-brand-purple-700 to-brand-primary px-2.5 py-0.5 text-sm font-bold tracking-wide text-white">{titleAction(group.action)}</span>
              </div>
              {group.items.map((row) => {
                const segments = segmentsFromCounts(row);
                const band = bandOf(row);
                const label = band === 'critical' ? 'Critical' : band === 'warning' ? 'Warning' : 'Healthy';
                return (
                  <div key={`${row.action}-${row.lob}-${row.lobName}`} className={`grid w-full grid-cols-1 items-center gap-1 border-b border-slate-100 px-3 py-1.5 last:border-b-0 hover:bg-slate-50 ${FLOW_ROW} md:gap-2`}>
                    <div className="min-w-0">
                      <div className="truncate text-[15px] font-bold text-slate-900">{checkName(row)}</div>
                      {checkDetail(row) ? <div className="truncate text-[11px] font-semibold text-slate-500">{checkDetail(row)}</div> : null}
                    </div>
                    <span className={`w-fit rounded-full border px-2 py-0.5 text-[11px] font-bold ${BAND_BADGE[band]}`}>{label}</span>
                    <StatusSegmentBar data={segments} blink={false} onOpen={() => undefined} />
                    <div className="text-[13px] font-bold text-slate-800 md:text-right">{formatCount(segments.total)}</div>
                    <ProfileCapsule row={row} />
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

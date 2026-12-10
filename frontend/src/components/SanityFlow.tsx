import { useEffect, useMemo, useState } from 'react';
import api from '../lib/api';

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

function formatCount(value: number) {
  return value.toLocaleString('en-IN');
}

function actionRank(name: string) {
  const index = ACTION_ORDER.findIndex((item) => item.toLowerCase() === name.toLowerCase());
  return index === -1 ? ACTION_ORDER.length : index;
}

function StatusBar({ row }: { row: FlowRow }) {
  const parts = [
    { key: 'completed', value: row.completed, color: '#10B981' },
    { key: 'soft', value: row.softSuccess, color: '#047857' },
    { key: 'failed', value: row.failed, color: '#EF4444' },
    { key: 'initiated', value: row.initiated, color: '#FACC15', text: '#000000' },
  ];
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  if (!total) return <div className="h-5 rounded-full bg-slate-100" />;
  return (
    <div className="flex h-5 overflow-hidden rounded-full bg-slate-100" title={`Completed ${formatCount(row.completed)} · Soft success ${formatCount(row.softSuccess)} · Failed ${formatCount(row.failed)} · Initiated ${formatCount(row.initiated)}`}>
      {parts.filter((part) => part.value > 0).map((part) => (
        <div
          key={part.key}
          className="flex min-w-[6px] items-center justify-center text-[11px] font-bold text-white"
          style={{ width: `${(part.value / total) * 100}%`, background: part.color, color: part.text || '#fff' }}
        >
          {(part.value / total) >= 0.12 ? formatCount(part.value) : ''}
        </div>
      ))}
    </div>
  );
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
      setLoading(true);
      api.get<FlowResponse>('/sanity/lob-flow', { params: span }).then((response) => {
        if (stop) return;
        setRows(response.data?.rows || []);
        setError(response.data?.error || '');
      }).catch((err: any) => {
        if (stop) return;
        setRows([]);
        setError(err?.response?.data?.error || 'Could not read the sanity window');
      }).finally(() => {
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

  const totals = visible.reduce((sum, row) => ({
    completed: sum.completed + row.completed,
    softSuccess: sum.softSuccess + row.softSuccess,
    failed: sum.failed + row.failed,
    initiated: sum.initiated + row.initiated,
  }), { completed: 0, softSuccess: 0, failed: 0, initiated: 0 });

  const spanLabel = span.toMinutes
    ? `${span.fromMinutes} min ago to ${span.toMinutes} min ago`
    : `last ${span.fromMinutes} min`;

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-3">
        <div>
          <div className="text-base font-bold text-slate-900">Sanity flow</div>
          <div className="text-xs text-slate-500">Orders by LOB and action on START_DATE · {spanLabel}{loading ? ' · reading' : ''}</div>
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

      <div className="grid grid-cols-2 gap-2 px-4 pb-3 md:grid-cols-4">
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2"><div className="text-[11px] font-bold text-emerald-800">Completed</div><div className="text-lg font-bold">{formatCount(totals.completed)}</div></div>
        <div className="rounded-lg border border-emerald-200 px-3 py-2"><div className="text-[11px] font-bold text-emerald-900">Soft success</div><div className="text-lg font-bold">{formatCount(totals.softSuccess)}</div></div>
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2"><div className="text-[11px] font-bold text-rose-800">Failed</div><div className="text-lg font-bold">{formatCount(totals.failed)}</div></div>
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2"><div className="text-[11px] font-bold text-amber-900">Initiated</div><div className="text-lg font-bold">{formatCount(totals.initiated)}</div></div>
      </div>

      {groups.length === 0 && !error ? <div className="px-4 pb-4 text-xs text-slate-500">{loading ? 'Reading the window…' : 'No rows in this START_DATE window.'}</div> : null}
      <div className="space-y-4 px-4 pb-4">
        {groups.map((group) => {
          const lobNames = Array.from(new Set(group.items.map((row) => row.lob || 'Unassigned')));
          return (
            <section key={group.action}>
              <div className="mb-2 inline-flex rounded-md bg-gradient-to-r from-brand-purple-700 to-brand-primary px-2.5 py-0.5 text-sm font-bold text-white">{group.action}</div>
              {lobNames.map((name) => (
                <div key={`${group.action}-${name}`} className="mb-3">
                  <div className="mb-1 text-xs font-bold uppercase tracking-wide text-slate-500">{name}</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="text-[10px] uppercase tracking-wide text-slate-400">
                          <th className="px-2 py-1 font-bold">LOB name</th>
                          <th className="px-2 py-1 font-bold">Completion</th>
                          <th className="px-2 py-1 text-right font-bold">Completed</th>
                          <th className="px-2 py-1 text-right font-bold">Soft success</th>
                          <th className="px-2 py-1 text-right font-bold">Failed</th>
                          <th className="px-2 py-1 text-right font-bold">Initiated</th>
                          <th className="px-2 py-1 text-right font-bold">Profile active</th>
                          <th className="px-2 py-1 text-right font-bold">Profile close</th>
                          <th className="px-2 py-1 text-right font-bold">PTP bulk</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.items.filter((row) => (row.lob || 'Unassigned') === name).map((row) => (
                          <tr key={`${row.lob}-${row.lobName}`} className="border-t border-slate-100">
                            <td className="px-2 py-2 font-bold text-slate-900">{row.lobName || row.lob}</td>
                            <td className="min-w-[10rem] px-2 py-2"><StatusBar row={row} /></td>
                            <td className="px-2 py-2 text-right font-semibold text-emerald-800">{formatCount(row.completed)}</td>
                            <td className="px-2 py-2 text-right font-semibold text-emerald-900">{formatCount(row.softSuccess)}</td>
                            <td className={`px-2 py-2 text-right font-semibold ${row.failed ? 'text-rose-700' : 'text-slate-700'}`}>{formatCount(row.failed)}</td>
                            <td className={`px-2 py-2 text-right font-semibold ${row.initiated ? 'text-amber-800' : 'text-slate-700'}`}>{formatCount(row.initiated)}</td>
                            <td className="px-2 py-2 text-right">{formatCount(row.profileActive)}</td>
                            <td className="px-2 py-2 text-right">{formatCount(row.profileClose)}</td>
                            <td className="px-2 py-2 text-right">{formatCount(row.ptpBulk)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

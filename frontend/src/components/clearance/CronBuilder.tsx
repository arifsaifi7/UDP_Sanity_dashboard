import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CalendarClock, CheckCircle2, Zap } from 'lucide-react';
import api from '../../lib/api';

/**
 * Unix-style 5-field cron builder.
 *
 * Fields: minute (0-59) · hour (0-23) · dom (1-31) · month (1-12) · dow (0-6, Sunday=0)
 *
 * The user can:
 *   - Click a preset to fill everything in one go
 *   - Toggle each field between: "Every" (*)   |   "Every N" (*\/N)   |   "At specific value(s)" (list)
 *   - Or type the raw expression directly (Advanced mode)
 * Live preview shows a human description + next 3 fire times (validated by the backend).
 */

type Props = {
  value: string;
  onChange: (v: string) => void;
};

const PRESETS: Array<{ label: string; expr: string; hint: string }> = [
  { label: 'Every 5 min', expr: '*/5 * * * *', hint: 'at every 5th minute' },
  { label: 'Every 15 min', expr: '*/15 * * * *', hint: 'at every 15th minute' },
  { label: 'Every 30 min', expr: '*/30 * * * *', hint: 'at every 30th minute' },
  { label: 'Hourly (top of hour)', expr: '0 * * * *', hint: 'at minute 0 of every hour' },
  { label: 'Daily @ 2:00 AM', expr: '0 2 * * *', hint: 'at 02:00 every day' },
  { label: 'Daily @ midnight', expr: '0 0 * * *', hint: 'at 00:00 every day' },
  { label: 'Weekdays @ 9 AM', expr: '0 9 * * 1-5', hint: 'at 09:00, Mon–Fri' },
  { label: 'Every Sunday @ 6 AM', expr: '0 6 * * 0', hint: 'at 06:00 on Sundays' },
  { label: 'First of month 1 AM', expr: '0 1 1 * *', hint: 'at 01:00 on day 1' },
];

const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export default function CronBuilder({ value, onChange }: Props) {
  const [advanced, setAdvanced] = useState(false);
  const [expr, setExpr] = useState(value || '*/15 * * * *');

  // Push local changes up
  useEffect(() => {
    onChange(expr);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expr]);

  // Pick up external changes (e.g. preset button in parent)
  useEffect(() => {
    if (value && value !== expr) setExpr(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const fields = useMemo(() => splitFields(expr), [expr]);
  const setField = (idx: number, v: string) => {
    const next = [...fields];
    next[idx] = v || '*';
    setExpr(next.join(' '));
  };

  return (
    <div className="space-y-3">
      {/* Preset row */}
      <div>
        <div className="text-[11px] font-semibold text-slate-600 mb-1">
          Quick presets
        </div>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.expr}
              type="button"
              title={p.hint}
              className={`text-[11px] px-2 py-1 rounded-md border ${
                expr === p.expr
                  ? 'bg-brand-primary/10 border-brand-primary/40 text-brand-primary'
                  : 'bg-white border-slate-200 text-slate-700 hover:border-brand-primary/40'
              }`}
              onClick={() => setExpr(p.expr)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Mode toggle */}
      <div className="flex items-center justify-between">
        <div className="text-[11px] text-slate-600">
          Build the schedule below or paste a raw expression.
        </div>
        <label className="flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
          <input
            type="checkbox"
            checked={advanced}
            onChange={(e) => setAdvanced(e.target.checked)}
          />
          Advanced (raw expression)
        </label>
      </div>

      {advanced ? (
        <div>
          <input
            className="input font-mono text-sm"
            value={expr}
            onChange={(e) => setExpr(e.target.value)}
            placeholder="minute hour day-of-month month day-of-week"
          />
          <div className="text-[10px] text-slate-500 mt-1 font-mono">
            e.g. <span className="text-slate-700">*/5 * * * *</span> ·{' '}
            <span className="text-slate-700">0 9 * * 1-5</span> ·{' '}
            <span className="text-slate-700">30 14 1,15 * *</span>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-5 gap-2">
          <FieldEditor
            label="Minute"
            hint="0-59"
            value={fields[0]}
            onChange={(v) => setField(0, v)}
            min={0}
            max={59}
            stepChoices={[2, 5, 10, 15, 20, 30]}
          />
          <FieldEditor
            label="Hour"
            hint="0-23"
            value={fields[1]}
            onChange={(v) => setField(1, v)}
            min={0}
            max={23}
            stepChoices={[1, 2, 3, 4, 6, 8, 12]}
          />
          <FieldEditor
            label="Day of month"
            hint="1-31"
            value={fields[2]}
            onChange={(v) => setField(2, v)}
            min={1}
            max={31}
            stepChoices={[]}
          />
          <FieldEditor
            label="Month"
            hint="1-12"
            value={fields[3]}
            onChange={(v) => setField(3, v)}
            min={1}
            max={12}
            stepChoices={[]}
            valueLabels={MONTH_NAMES.reduce((acc, n, i) => {
              acc[i + 1] = n;
              return acc;
            }, {} as Record<number, string>)}
          />
          <FieldEditor
            label="Weekday"
            hint="Sun-Sat"
            value={fields[4]}
            onChange={(v) => setField(4, v)}
            min={0}
            max={6}
            stepChoices={[]}
            valueLabels={DOW_NAMES.reduce((acc, n, i) => {
              acc[i] = n;
              return acc;
            }, {} as Record<number, string>)}
          />
        </div>
      )}

      {/* Live expression + preview */}
      <ExpressionPreview expr={expr} />
    </div>
  );
}

function splitFields(expr: string): string[] {
  const parts = (expr || '').trim().split(/\s+/);
  while (parts.length < 5) parts.push('*');
  return parts.slice(0, 5);
}

// ─────────────────────────────────────────────────────────────────────────
// Per-field editor
// ─────────────────────────────────────────────────────────────────────────

type Mode = 'every' | 'step' | 'specific';

function detectMode(v: string): Mode {
  if (!v || v === '*') return 'every';
  if (/^\*\/\d+$/.test(v)) return 'step';
  return 'specific';
}

function FieldEditor({
  label,
  hint,
  value,
  onChange,
  min,
  max,
  stepChoices,
  valueLabels,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
  min: number;
  max: number;
  stepChoices: number[];
  valueLabels?: Record<number, string>;
}) {
  const mode = detectMode(value);

  const setMode = (m: Mode) => {
    if (m === 'every') onChange('*');
    else if (m === 'step')
      onChange(`*/${stepChoices[0] || Math.max(2, Math.floor((max - min) / 4))}`);
    else onChange(String(min));
  };

  return (
    <div className="rounded-md border border-slate-200 bg-white p-2">
      <div className="flex items-center justify-between">
        <div className="text-[11px] font-semibold text-slate-700">{label}</div>
        <div className="text-[10px] text-slate-400">{hint}</div>
      </div>

      <div className="mt-1 flex gap-1">
        <ModeBtn active={mode === 'every'} onClick={() => setMode('every')}>
          Every
        </ModeBtn>
        <ModeBtn active={mode === 'step'} onClick={() => setMode('step')}>
          Every N
        </ModeBtn>
        <ModeBtn
          active={mode === 'specific'}
          onClick={() => setMode('specific')}
        >
          Specific
        </ModeBtn>
      </div>

      <div className="mt-1.5">
        {mode === 'every' && (
          <div className="text-[10px] text-slate-500 italic px-1">
            fires on every {label.toLowerCase()}
          </div>
        )}
        {mode === 'step' && (
          <div className="flex items-center gap-1">
            <span className="text-[10px] text-slate-500">every</span>
            <input
              className="input !py-1 !text-xs !px-1 w-14 text-center"
              type="number"
              min={1}
              max={max}
              value={parseInt(value.replace('*/', ''), 10) || 1}
              onChange={(e) =>
                onChange(`*/${Math.max(1, parseInt(e.target.value || '1', 10))}`)
              }
            />
            {stepChoices.length > 0 && (
              <select
                className="input !py-1 !text-xs !px-1 flex-1"
                value={parseInt(value.replace('*/', ''), 10) || 1}
                onChange={(e) => onChange(`*/${e.target.value}`)}
              >
                {stepChoices.map((n) => (
                  <option key={n} value={n}>
                    /{n}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
        {mode === 'specific' && (
          <SpecificEditor
            value={value}
            onChange={onChange}
            min={min}
            max={max}
            valueLabels={valueLabels}
          />
        )}
      </div>
    </div>
  );
}

function ModeBtn({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex-1 text-[10px] px-1 py-0.5 rounded border transition ${
        active
          ? 'bg-slate-800 text-white border-slate-800'
          : 'bg-white text-slate-600 border-slate-200 hover:border-slate-400'
      }`}
    >
      {children}
    </button>
  );
}

function SpecificEditor({
  value,
  onChange,
  min,
  max,
  valueLabels,
}: {
  value: string;
  onChange: (v: string) => void;
  min: number;
  max: number;
  valueLabels?: Record<number, string>;
}) {
  const selected = useMemo(() => parseList(value, min, max), [value, min, max]);

  const toggle = (n: number) => {
    const s = new Set(selected);
    if (s.has(n)) s.delete(n);
    else s.add(n);
    const list = Array.from(s).sort((a, b) => a - b);
    onChange(list.length ? list.join(',') : '*');
  };

  const useCompactChips = max - min <= 12; // months, weekdays
  if (useCompactChips) {
    const items: number[] = [];
    for (let i = min; i <= max; i++) items.push(i);
    return (
      <div className="flex flex-wrap gap-0.5">
        {items.map((i) => (
          <button
            type="button"
            key={i}
            onClick={() => toggle(i)}
            className={`text-[10px] w-8 py-0.5 rounded border ${
              selected.includes(i)
                ? 'bg-brand-primary/10 text-brand-primary border-brand-primary/40'
                : 'bg-white text-slate-600 border-slate-200 hover:border-slate-400'
            }`}
          >
            {valueLabels ? valueLabels[i] : i}
          </button>
        ))}
      </div>
    );
  }
  return (
    <input
      className="input !py-1 !text-xs"
      value={value === '*' ? '' : value}
      onChange={(e) => onChange(e.target.value.trim() || '*')}
      placeholder={`e.g. 0,15,30 or 0-30/5 (${min}-${max})`}
    />
  );
}

function parseList(v: string, min: number, max: number): number[] {
  if (!v || v === '*') return [];
  const out = new Set<number>();
  for (const part of v.split(',')) {
    const p = part.trim();
    if (!p) continue;
    if (p.includes('-')) {
      const [a, b] = p.split('-').map((n) => parseInt(n, 10));
      if (!isNaN(a) && !isNaN(b)) {
        for (let i = Math.max(min, a); i <= Math.min(max, b); i++) out.add(i);
      }
    } else if (/^\*\/\d+$/.test(p)) {
      const step = parseInt(p.replace('*/', ''), 10) || 1;
      for (let i = min; i <= max; i += step) out.add(i);
    } else {
      const n = parseInt(p, 10);
      if (!isNaN(n) && n >= min && n <= max) out.add(n);
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

// ─────────────────────────────────────────────────────────────────────────
// Live description + next-run preview
// ─────────────────────────────────────────────────────────────────────────

function ExpressionPreview({ expr }: { expr: string }) {
  const [state, setState] = useState<{
    ok?: boolean;
    error?: string;
    runs?: string[];
    loading?: boolean;
  }>({ loading: true });

  useEffect(() => {
    let cancelled = false;
    setState((s) => ({ ...s, loading: true }));
    const t = setTimeout(() => {
      api
        .get('/clearance-jobs/cron/validate', { params: { expr } })
        .then((r) => {
          if (cancelled) return;
          setState({
            ok: r.data.ok,
            error: r.data.error,
            runs: r.data.nextRuns || [],
            loading: false,
          });
        })
        .catch((e) => {
          if (cancelled) return;
          setState({
            ok: false,
            error: e.response?.data?.error || e.message,
            loading: false,
          });
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [expr]);

  const human = useMemo(() => describe(expr), [expr]);

  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 p-2">
      <div className="flex items-center gap-2 text-[11px]">
        <span className="text-slate-500">Expression:</span>
        <code className="bg-white border border-slate-200 rounded px-1.5 py-0.5 font-mono text-slate-800">
          {expr || '(empty)'}
        </code>
      </div>
      <div className="mt-1 text-[11px] flex items-start gap-1">
        {state.loading ? (
          <span className="text-slate-400">validating…</span>
        ) : state.ok ? (
          <>
            <CheckCircle2 size={12} className="text-emerald-600 mt-0.5" />
            <span className="text-slate-700">{human}</span>
          </>
        ) : (
          <>
            <AlertCircle size={12} className="text-red-600 mt-0.5" />
            <span className="text-red-700">
              Invalid: {state.error || 'unknown error'}
            </span>
          </>
        )}
      </div>
      {state.ok && state.runs && state.runs.length > 0 && (
        <div className="mt-1.5 flex items-start gap-1 text-[11px] text-slate-600">
          <CalendarClock size={12} className="text-brand-primary mt-0.5" />
          <div>
            <span className="text-slate-500">Next runs (local):</span>{' '}
            {state.runs.map((r) => new Date(r).toLocaleString()).join(' · ')}
          </div>
        </div>
      )}
      {state.ok && (!state.runs || state.runs.length === 0) && (
        <div className="mt-1.5 flex items-center gap-1 text-[11px] text-amber-700">
          <Zap size={12} /> Valid expression but no future match within 400
          days.
        </div>
      )}
    </div>
  );
}

/** Best-effort human description of a cron expression. */
function describe(expr: string): string {
  const parts = splitFields(expr);
  const [m, h, dom, mon, dow] = parts;

  const time = timePart(m, h);
  const dayOfMonth = dom === '*' ? '' : `on day ${dom} of the month`;
  const month =
    mon === '*'
      ? ''
      : `in ${expandList(mon, 1, 12)
          .map((n) => MONTH_NAMES[n - 1])
          .join(', ')}`;
  const dowStr =
    dow === '*'
      ? ''
      : `on ${expandList(dow, 0, 6)
          .map((n) => `${DOW_NAMES[n]}`)
          .join(', ')}`;
  return [time, dayOfMonth, month, dowStr].filter(Boolean).join(', ');
}

function timePart(minute: string, hour: string): string {
  if (minute === '*' && hour === '*') return 'every minute';
  if (/^\*\/\d+$/.test(minute) && hour === '*')
    return `at every ${minute.replace('*/', '')} minutes past the hour`;
  if (minute === '0' && hour === '*') return 'at the top of every hour';
  if (minute === '*' && /^\*\/\d+$/.test(hour))
    return `every minute, every ${hour.replace('*/', '')} hours`;
  if (isNumberLike(minute) && isNumberLike(hour)) {
    const hh = expandList(hour, 0, 23)
      .map((n) => String(n).padStart(2, '0'))
      .join(', ');
    const mm = expandList(minute, 0, 59)
      .map((n) => String(n).padStart(2, '0'))
      .join(', ');
    return `at ${hh}:${mm}`;
  }
  return `minute=${minute}, hour=${hour}`;
}

function isNumberLike(v: string): boolean {
  return /^[\d,\-]+$/.test(v);
}

function expandList(v: string, min: number, max: number): number[] {
  const out = parseList(v, min, max);
  if (out.length) return out;
  return v === '*' ? [] : [];
}

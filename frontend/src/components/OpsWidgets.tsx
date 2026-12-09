import { useEffect, useMemo, useRef, useState } from 'react';
import type { Scenario } from '../lib/types';
import { gradeScenario, type HealthBand } from './CategoryVisibility';

const STATUS_BANDS = ['Pending', 'In progress', 'Completed', 'Failed'] as const;
type StatusBand = (typeof STATUS_BANDS)[number];

const AGE_BANDS = [
  { key: 'fresh', label: 'Fresh (0–15 min)', max: 15, color: '#059669' },
  { key: 'ageing', label: 'Ageing (15–30 min)', max: 30, color: '#ca8a04' },
  { key: 'delayed', label: 'Delayed (30–60 min)', max: 60, color: '#ea580c' },
  { key: 'critical', label: 'Critical (>60 min)', max: Infinity, color: '#e11d48' },
] as const;

export function normCategory(category?: string) {
  return String(category || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function isPipScenario(scenario: Scenario) {
  return /\bpip\b|provisioning in progress/i.test(`${scenario.name || ''} ${scenario.check_heading || ''}`);
}

export function isSanityScenario(scenario: Scenario) {
  return /^sanity$/i.test(normCategory(scenario.category));
}

export function isOrderScenario(scenario: Scenario) {
  const category = normCategory(scenario.category);
  return /bill[\s-]*feed/i.test(category) || /^order$/i.test(category);
}

export function recoverySide(scenario: Scenario): 'Unbarring' | 'Resumption' | null {
  if (isPipScenario(scenario)) return null;
  const text = `${scenario.name || ''} ${scenario.status_row || ''}`;
  if (/unbarr/i.test(text)) return 'Unbarring';
  if (/resum/i.test(text)) return 'Resumption';
  return null;
}

export function scenarioCount(scenario: Scenario): number | null {
  const rows = scenario.snapshot?.rows || [];
  if (!rows.length) return null;
  const row = rows[0];
  const keys = Object.keys(row);
  const named = (scenario.value_field || '').trim();
  const key =
    keys.find((item) => item.toUpperCase() === named.toUpperCase()) ||
    keys.find((item) => /^(value|count|cnt|total|qty)$/i.test(item)) ||
    keys.find((item) => item !== '' && Number.isFinite(Number(row[item])) && String(row[item]).trim() !== '');
  if (!key) return rows.length > 1 ? rows.length : null;
  const amount = Number(row[key]);
  if (Number.isFinite(amount) && rows.length === 1) return amount;
  if (rows.length > 1 && /^(value|count|cnt|total|qty)$/i.test(key)) {
    return rows.reduce((sum, item) => sum + (Number(item[key]) || 0), 0);
  }
  return Number.isFinite(amount) ? amount : rows.length;
}

function resultAgeMin(scenario: Scenario) {
  const stamp = Date.parse(scenario.snapshot?.fetchedAt || '');
  if (!Number.isFinite(stamp)) return null;
  return Math.max(0, Math.floor((Date.now() - stamp) / 60000));
}

function ageLabel(minutes: number | null) {
  if (minutes == null) return 'No timestamp';
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} hr`;
}

function slicesOf(scenario: Scenario) {
  const rows = scenario.snapshot?.graphRows || [];
  if (!rows.length) return [] as Array<{ label: string; value: number }>;
  const keys = Object.keys(rows[0] || {});
  const labelKey = keys.find((key) => /status|state|error_message|remark|message|task/i.test(key)) || keys.find((key) => typeof rows[0][key] === 'string') || keys[0];
  const valueKey = keys.find((key) => key !== labelKey && Number.isFinite(Number(rows[0][key])));
  if (!labelKey || !valueKey) return [];
  const merged = new Map<string, number>();
  rows.forEach((row) => {
    const label = String(row[labelKey] ?? '').trim();
    const value = Number(row[valueKey]);
    if (!label || !Number.isFinite(value)) return;
    merged.set(label, (merged.get(label) || 0) + value);
  });
  return Array.from(merged.entries()).map(([label, value]) => ({ label, value }));
}

function statusBand(label: string): StatusBand | null {
  const text = label.toLowerCase();
  if (/fail|error|reject|abort/.test(text)) return 'Failed';
  if (/complete|success|done|closed|finish/.test(text)) return 'Completed';
  if (/progress|running|process/.test(text)) return 'In progress';
  if (/pending|queue|wait|initiat/.test(text)) return 'Pending';
  return null;
}

function trendOf(scenario: Scenario) {
  const rows = scenario.snapshot?.graphRows?.length ? scenario.snapshot.graphRows : scenario.snapshot?.rows || [];
  if (!rows.length) return { latest: scenarioCount(scenario), delta: null as number | null };
  const keys = Object.keys(rows[0] || {}).filter((key) => /^H\d{1,2}$/i.test(key)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (keys.length < 2) return { latest: scenarioCount(scenario), delta: null };
  const series = keys.map((key) => rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0));
  const latest = series[series.length - 1];
  return { latest, delta: latest - series[series.length - 2] };
}

function rowAgeMinutes(row: Record<string, unknown>) {
  const key = Object.keys(row).find((item) => /age_min|age_minutes|elapsed|delay_min|minutes_open|age_in_min/i.test(item));
  if (!key) return null;
  const amount = Number(row[key]);
  return Number.isFinite(amount) ? amount : null;
}

function csvCell(value: unknown) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function downloadCsv(name: string, header: string[], rows: unknown[][]) {
  const lines = [header.join(','), ...rows.map((row) => row.map(csvCell).join(','))];
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function bandClass(band: HealthBand, dark: boolean) {
  if (band === 'critical') return dark ? 'text-rose-200' : 'text-rose-700';
  if (band === 'warning') return dark ? 'text-amber-200' : 'text-amber-800';
  if (band === 'healthy') return dark ? 'text-emerald-200' : 'text-emerald-800';
  return dark ? 'text-slate-300' : 'text-slate-600';
}

function ExportButton({ dark, onClick }: { dark: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`rounded-md border px-2 py-1 text-[11px] font-bold ${dark ? 'border-slate-600 text-slate-100' : 'border-slate-300 text-slate-800'}`} onClick={onClick}>
      Excel
    </button>
  );
}

export function ProvisioningRecovery({
  scenarios,
  dark,
  muted,
  panel,
  query,
  onOpen,
}: {
  scenarios: Scenario[];
  dark: boolean;
  muted: string;
  panel: string;
  query: string;
  onOpen: (scenario: Scenario) => void;
}) {
  const needle = query.trim().toLowerCase();
  const groups = (['Unbarring', 'Resumption'] as const).map((title) => {
    const items = scenarios.filter((scenario) => recoverySide(scenario) === title && (!needle || `${scenario.name} ${scenario.lob || ''}`.toLowerCase().includes(needle)));
    const buckets: Record<StatusBand, number> = { Pending: 0, 'In progress': 0, Completed: 0, Failed: 0 };
    let matched = false;
    items.forEach((scenario) => {
      slicesOf(scenario).forEach((slice) => {
        const band = statusBand(slice.label);
        if (!band) return;
        matched = true;
        buckets[band] += slice.value;
      });
    });
    const total = STATUS_BANDS.reduce((sum, band) => sum + buckets[band], 0);
    return { title, items, buckets, matched, total };
  });

  return (
    <section className={`mt-3 rounded-xl border p-3 ${panel}`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-bold">Provisioning & recovery health</div>
          <div className={`text-xs ${muted}`}>Unbarring and resumption counts from the saved check results. Click a check to open its records.</div>
        </div>
        <ExportButton
          dark={dark}
          onClick={() => {
            const rows = groups.flatMap((group) => group.items.map((scenario) => {
              const trend = trendOf(scenario);
              return [group.title, scenario.name, gradeScenario(scenario), scenarioCount(scenario) ?? '', trend.delta ?? ''];
            }));
            downloadCsv('provisioning-recovery.csv', ['side', 'check', 'grade', 'count', 'trend'], rows);
          }}
        />
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {groups.map((group) => (
          <div key={group.title}>
            <div className={`text-xs font-bold uppercase tracking-wide ${dark ? 'text-sky-200' : 'text-sky-800'}`}>{group.title}</div>
            {group.matched ? (
              <div className="mt-1 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                {STATUS_BANDS.map((band) => {
                  const share = group.total ? Math.round((group.buckets[band] / group.total) * 100) : 0;
                  const tone = band === 'Failed' ? (dark ? 'text-rose-200' : 'text-rose-700') : band === 'In progress' ? (dark ? 'text-amber-200' : 'text-amber-800') : band === 'Completed' ? (dark ? 'text-emerald-200' : 'text-emerald-800') : muted;
                  return (
                    <div key={band} className={`rounded-lg border px-2 py-1.5 ${dark ? 'border-slate-700 bg-slate-950' : 'border-slate-200 bg-slate-50'}`} title={`${band}: ${group.buckets[band].toLocaleString()} (${share}%)`}>
                      <div className={`text-[11px] font-bold ${tone}`}>{band}</div>
                      <div className="text-lg font-bold tabular-nums leading-none">{group.buckets[band].toLocaleString()}</div>
                      <div className={`text-[11px] ${muted}`}>{share}%</div>
                    </div>
                  );
                })}
              </div>
            ) : <div className={`mt-1 text-xs ${muted}`}>Saved results do not label pending, in progress, completed, or failed. The checks are listed below.</div>}
            <div className="mt-2 space-y-1">
              {group.items.length === 0 ? <div className={`text-xs ${muted}`}>No {group.title.toLowerCase()} check in this filter.</div> : group.items.map((scenario) => {
                const trend = trendOf(scenario);
                const band = gradeScenario(scenario);
                return (
                  <button key={scenario.id} type="button" className="flex w-full items-center justify-between gap-2 text-left text-xs" onClick={() => onOpen(scenario)} title="Open the records for this check">
                    <span className="truncate font-semibold">{scenario.name}</span>
                    <span className={`shrink-0 font-bold tabular-nums ${bandClass(band, dark)}`}>
                      {trend.latest == null ? '—' : trend.latest.toLocaleString()}
                      {trend.delta == null ? '' : ` ${trend.delta > 0 ? '↑' : trend.delta < 0 ? '↓' : '·'}${Math.abs(trend.delta).toLocaleString()}`}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function PipHealth({
  scenarios,
  dark,
  muted,
  panel,
  query,
  onOpen,
}: {
  scenarios: Scenario[];
  dark: boolean;
  muted: string;
  panel: string;
  query: string;
  onOpen: (scenario: Scenario) => void;
}) {
  const needle = query.trim().toLowerCase();
  const items = scenarios.filter((scenario) => isPipScenario(scenario) && (!needle || `${scenario.name} ${scenario.lob || ''} ${scenario.category || ''}`.toLowerCase().includes(needle)));
  const ages = useMemo(() => {
    const buckets = AGE_BANDS.map((band) => ({ ...band, count: 0 }));
    let seen = false;
    items.forEach((scenario) => {
      (scenario.snapshot?.rows || []).forEach((row) => {
        const minutes = rowAgeMinutes(row);
        if (minutes == null) return;
        seen = true;
        const band = buckets.find((item) => minutes <= item.max);
        if (band) band.count += 1;
      });
    });
    return seen ? buckets : null;
  }, [items]);
  const total = items.reduce((sum, scenario) => sum + (scenarioCount(scenario) || 0), 0);

  return (
    <section className={`rounded-xl border p-3 ${panel}`}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <div className="text-sm font-bold">Provisioning in progress (PIP)</div>
          <div className={`text-xs ${muted}`}>{items.length} checks · {total.toLocaleString()} from the saved counts</div>
        </div>
        <ExportButton
          dark={dark}
          onClick={() => downloadCsv('pip-checks.csv', ['check', 'category', 'grade', 'count', 'result_age'], items.map((scenario) => [scenario.name, scenario.category || '', gradeScenario(scenario), scenarioCount(scenario) ?? '', ageLabel(resultAgeMin(scenario))]))}
        />
      </div>
      {ages ? (
        <div className="mb-2 grid grid-cols-2 gap-1.5">
          {ages.map((band) => {
            const share = items.length ? Math.round((band.count / Math.max(ages.reduce((sum, item) => sum + item.count, 0), 1)) * 100) : 0;
            return (
              <div key={band.key} className={`rounded-lg border px-2 py-1.5 ${dark ? 'border-slate-700' : 'border-slate-200'}`} title={`${band.label}: ${band.count}`}>
                <div className="text-[11px] font-bold" style={{ color: band.color }}>{band.label}</div>
                <div className="text-lg font-bold tabular-nums leading-none">{band.count.toLocaleString()}</div>
                <div className={`text-[11px] ${muted}`}>{share}%</div>
              </div>
            );
          })}
        </div>
      ) : <div className={`mb-2 text-xs ${muted}`}>Age bands appear when a PIP result includes an age-in-minutes column. Until then each check uses its threshold color.</div>}
      <div className="max-h-56 space-y-1.5 overflow-auto">
        {items.length === 0 ? <div className={`text-xs ${muted}`}>No PIP check in this filter.</div> : items.map((scenario) => {
          const count = scenarioCount(scenario) || 0;
          const share = total ? Math.round((count / total) * 100) : 0;
          const band = gradeScenario(scenario);
          return (
            <button key={scenario.id} type="button" className="block w-full text-left" onClick={() => onOpen(scenario)} title="Open the records for this PIP check">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate font-semibold">{scenario.name}</span>
                <span className={`shrink-0 font-bold tabular-nums ${bandClass(band, dark)}`}>{count.toLocaleString()} · {share}%</span>
              </div>
              <div className={`mt-0.5 h-1.5 overflow-hidden rounded-full ${dark ? 'bg-slate-700' : 'bg-slate-200'}`}>
                <div className="h-full rounded-full" style={{ width: `${Math.max(share, count ? 4 : 0)}%`, background: band === 'critical' ? '#e11d48' : band === 'warning' ? '#d97706' : band === 'healthy' ? '#059669' : '#64748b' }} />
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

const SANITY_GROUPS = [
  { label: 'Missing records', test: /missing/i },
  { label: 'DB sync failures', test: /sync/i },
  { label: 'Workflow failures', test: /workflow/i },
  { label: 'Validation failures', test: /valid/i },
  { label: 'Stuck transactions', test: /stuck/i },
  { label: 'Timestamp issues', test: /time ?stamp|time gap|delay/i },
];

export function SanityHealth({
  scenarios,
  dark,
  muted,
  panel,
  query,
  refreshKey,
  onOpen,
}: {
  scenarios: Scenario[];
  dark: boolean;
  muted: string;
  panel: string;
  query: string;
  refreshKey: number;
  onOpen: (scenario: Scenario) => void;
}) {
  const needle = query.trim().toLowerCase();
  const items = scenarios.filter((scenario) => isSanityScenario(scenario) && (!needle || `${scenario.name} ${scenario.description || ''}`.toLowerCase().includes(needle)));
  const previous = useRef<Record<string, number>>({});
  const [baseline, setBaseline] = useState<Record<string, number>>({});
  const signature = items.map((scenario) => `${scenario.id}:${scenarioCount(scenario) || 0}`).join('|');
  useEffect(() => {
    setBaseline(previous.current);
    const next: Record<string, number> = {};
    items.forEach((scenario) => {
      next[scenario.id] = scenarioCount(scenario) || 0;
    });
    previous.current = next;
  }, [signature, refreshKey]);
  const flagged = items.filter((scenario) => {
    const band = gradeScenario(scenario);
    return band === 'critical' || band === 'warning';
  }).length;

  return (
    <section className={`rounded-xl border p-3 ${panel}`}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <div className="text-sm font-bold">SANITY</div>
          <div className={`text-xs ${muted}`}>{items.length} checks · {flagged} critical or warning</div>
        </div>
        <ExportButton
          dark={dark}
          onClick={() => downloadCsv('sanity-checks.csv', ['check', 'grade', 'count', 'previous', 'change'], items.map((scenario) => {
            const count = scenarioCount(scenario) || 0;
            const before = baseline[scenario.id];
            return [scenario.name, gradeScenario(scenario), count, before ?? '', before == null ? '' : count - before];
          }))}
        />
      </div>
      <div className="mb-2 grid grid-cols-2 gap-1">
        {SANITY_GROUPS.map((group) => {
          const count = items.filter((scenario) => group.test.test(`${scenario.name} ${scenario.description || ''}`)).length;
          return (
            <div key={group.label} className={`rounded-md px-2 py-1 text-[11px] ${dark ? 'bg-slate-950' : 'bg-slate-50'}`} title={count ? `${count} matching checks` : 'No saved check uses this name'}>
              <span className="font-bold">{group.label}</span>
              <span className={`ml-1 tabular-nums ${count ? (dark ? 'text-rose-200' : 'text-rose-700') : muted}`}>{count}</span>
            </div>
          );
        })}
      </div>
      <div className="max-h-48 space-y-1 overflow-auto">
        {items.length === 0 ? <div className={`text-xs ${muted}`}>No SANITY check in this filter.</div> : items.map((scenario) => {
          const count = scenarioCount(scenario) || 0;
          const before = baseline[scenario.id];
          const delta = before == null ? null : count - before;
          const change = before ? Math.round((delta! / before) * 100) : null;
          const band = gradeScenario(scenario);
          return (
            <button key={scenario.id} type="button" className="flex w-full items-center justify-between gap-2 text-left text-xs" onClick={() => onOpen(scenario)} title="Open the records for this sanity check">
              <span className="truncate font-semibold">{scenario.name}</span>
              <span className={`shrink-0 font-bold tabular-nums ${bandClass(band, dark)}`}>
                {count.toLocaleString()}
                {delta == null ? '' : ` ${delta > 0 ? '↑' : delta < 0 ? '↓' : '·'}${Math.abs(delta).toLocaleString()}`}
                {change == null ? '' : ` (${change}%)`}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

const DETAIL_COLUMNS = ['check', 'category', 'grade', 'count', 'age'] as const;

export function OpsDetailTable({
  scenarios,
  dark,
  muted,
  panel,
  onOpen,
}: {
  scenarios: Scenario[];
  dark: boolean;
  muted: string;
  panel: string;
  onOpen: (scenario: Scenario) => void;
}) {
  const [open, setOpen] = useState(false);
  const [columns, setColumns] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('udp_ops_columns') || '');
      if (Array.isArray(saved) && saved.length) return saved.filter((item) => DETAIL_COLUMNS.includes(item));
    } catch {
      /* keep the default columns */
    }
    return [...DETAIL_COLUMNS];
  });
  const shown = columns.length ? columns : [...DETAIL_COLUMNS];

  const toggle = (column: string) => {
    const next = shown.includes(column) ? shown.filter((item) => item !== column) : [...shown, column];
    const safe = next.length ? next : [...DETAIL_COLUMNS];
    setColumns(safe);
    localStorage.setItem('udp_ops_columns', JSON.stringify(safe));
  };

  return (
    <section className={`mt-3 rounded-xl border p-3 ${panel}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="text-sm font-bold" onClick={() => setOpen((value) => !value)}>
          {open ? 'Hide' : 'Show'} check detail ({scenarios.length})
        </button>
        <ExportButton
          dark={dark}
          onClick={() => downloadCsv('ops-checks.csv', ['check', 'category', 'lob', 'grade', 'count', 'result_age'], scenarios.map((scenario) => [scenario.name, scenario.category || '', scenario.lob || '', gradeScenario(scenario), scenarioCount(scenario) ?? '', ageLabel(resultAgeMin(scenario))]))}
        />
      </div>
      {open ? (
        <>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {DETAIL_COLUMNS.map((column) => (
              <button key={column} type="button" className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${shown.includes(column) ? (dark ? 'border-sky-400 text-sky-100' : 'border-sky-700 text-sky-800') : muted}`} onClick={() => toggle(column)}>
                {column}
              </button>
            ))}
          </div>
          <div className="mt-2 max-h-72 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className={`sticky top-0 ${dark ? 'bg-slate-900' : 'bg-white'}`}>
                <tr>
                  {shown.map((column) => <th key={column} className="px-2 py-1 font-bold capitalize">{column}</th>)}
                </tr>
              </thead>
              <tbody>
                {scenarios.map((scenario) => {
                  const band = gradeScenario(scenario);
                  const cells: Record<string, string> = {
                    check: scenario.name,
                    category: scenario.category || '',
                    grade: band,
                    count: scenarioCount(scenario)?.toLocaleString() || '—',
                    age: ageLabel(resultAgeMin(scenario)),
                  };
                  return (
                    <tr key={scenario.id} className="cursor-pointer" onClick={() => onOpen(scenario)} title="Open the records for this check">
                      {shown.map((column) => <td key={column} className={`border-t px-2 py-1 ${column === 'grade' ? bandClass(band, dark) : ''} ${column === 'check' ? 'max-w-[16rem] truncate font-semibold' : 'tabular-nums'}`}>{cells[column]}</td>)}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : <div className={`mt-1 text-xs ${muted}`}>The table loads when you open it.</div>}
    </section>
  );
}

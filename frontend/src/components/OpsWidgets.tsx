import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import api, { requestError } from '../lib/api';
import type { Scenario } from '../lib/types';
import { gradeScenario, type HealthBand } from './CategoryVisibility';
import { StatusSegmentBar, formatCount, segmentsFromCounts } from './StatusSegmentBar';

const WidgetChart = lazy(() => import('./WidgetChart'));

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

const PAYMENT_RECEIVED_NAMES = [
  'Barring BLACK',
  'Barring Mobility',
  'Barring Telemedia',
  'Resumption BLACK',
  'Resumption Mobility',
  'Resumption Telemedia',
  'Unbarring BLACK',
  'Unbarring Mobility',
  'Unbarring Telemedia',
];

function cleanLabel(value?: string | null) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function hasPhrase(text: string, phrase: string) {
  return new RegExp(`(?:^|[^a-z])${phrase}(?:$|[^a-z])`, 'i').test(text);
}

export type OrderSide = 'restore' | 'restrict';

export function pipSide(scenario: Scenario): OrderSide {
  const text = `${scenario.name || ''} ${scenario.status_row || ''}`;
  if (/unbarr|resum/i.test(text)) return 'restore';
  if (/suspen|\bbarr/i.test(text)) return 'restrict';
  return 'restore';
}

export function anomalyGroup(scenario: Scenario): OrderSide | null {
  if (isPipScenario(scenario) || isSanityScenario(scenario) || recoverySide(scenario)) return null;
  const heading = cleanLabel(scenario.check_heading);
  const name = cleanLabel(scenario.name);
  if (hasPhrase(heading, 'barring due')) return 'restrict';
  if (hasPhrase(heading, 'payment received order not created')) return 'restore';
  if (heading) return null;
  if (hasPhrase(name, 'barring due')) return 'restrict';
  if (hasPhrase(name, 'payment received order not created')) return 'restore';
  if (PAYMENT_RECEIVED_NAMES.some((item) => item.toLowerCase() === name.toLowerCase())) return 'restore';
  return null;
}

export function isSanityScenario(scenario: Scenario) {
  return /^sanity$/i.test(normCategory(scenario.category));
}

export function isOrderScenario(scenario: Scenario) {
  const category = normCategory(scenario.category);
  return /bill[\s-]*feed/i.test(category) || /^order$/i.test(category);
}

export function recoverySide(scenario: Scenario): 'Unbarring' | 'Barring' | 'Resumption' | 'Suspension' | null {
  if (!/^trend$/i.test(normCategory(scenario.category))) return null;
  const text = `${scenario.name || ''} ${scenario.status_row || ''}`;
  if (/unbarr/i.test(text)) return 'Unbarring';
  if (/suspen/i.test(text)) return 'Suspension';
  if (/resum/i.test(text)) return 'Resumption';
  if (/\bbarr/i.test(text)) return 'Barring';
  return null;
}

function trendRows(scenario: Scenario) {
  const graph = scenario.snapshot?.graphRows || [];
  const rows = scenario.snapshot?.rows || [];
  const hours = (list: Array<Record<string, unknown>>) => list.some((row) => Object.keys(row).some((key) => /^H\d{1,2}$/i.test(key)));
  if (hours(rows)) return rows;
  if (hours(graph)) return graph;
  return rows.length ? rows : graph;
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
  const groups = (['Unbarring', 'Barring', 'Resumption', 'Suspension'] as const).map((title) => ({
    title,
    items: scenarios.filter((scenario) => {
      if (recoverySide(scenario) !== title) return false;
      if (!needle) return true;
      return `${scenario.name || ''} ${scenario.description || ''}`.toLowerCase().includes(needle);
    }),
  }));

  const exportTrends = () => {
    const hours = new Set<string>();
    const body: Array<{ side: string; check: string; series: string; row: Record<string, unknown> }> = [];
    groups.forEach((group) => {
      group.items.forEach((scenario) => {
        trendRows(scenario).forEach((row) => {
          const keys = Object.keys(row);
          const hourKeys = keys.filter((key) => /^H\d{1,2}$/i.test(key));
          hourKeys.forEach((key) => hours.add(key));
          const seriesKey = keys.find((key) => !hourKeys.includes(key)) || '';
          body.push({ side: group.title, check: scenario.name, series: seriesKey ? String(row[seriesKey] ?? '') : scenario.name, row });
        });
      });
    });
    const columns = Array.from(hours).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    downloadCsv('trend-checks.csv', ['side', 'check', 'series', ...columns], body.map((item) => [item.side, item.check, item.series, ...columns.map((column) => item.row[column] ?? '')]));
  };

  return (
    <>
      {groups.map((group) => (
        <div key={group.title} className={`flex h-full min-h-0 flex-col rounded-xl border p-3 ${panel}`}>
          <div className="mb-1 flex items-start justify-between gap-2">
            <div>
              <div className="text-sm font-bold">{group.title} trend</div>
              <div className={`text-[11px] ${muted}`}>Hourly series from the Trend category</div>
            </div>
            <ExportButton dark={dark} onClick={exportTrends} />
          </div>
          {group.items.length === 0 ? (
            <div className={`flex min-h-[13rem] flex-1 items-center text-xs ${muted}`}>No {group.title.toLowerCase()} graph is saved in the Trend category.</div>
          ) : group.items.map((scenario) => {
            const rows = trendRows(scenario);
            const chartScenario: Scenario = { ...scenario, chart_type: scenario.chart_type === 'bar' || scenario.chart_type === 'area' ? scenario.chart_type : 'line' };
            return (
              <div key={scenario.id} className="mt-1 flex min-h-0 flex-1 flex-col">
                <button type="button" className="text-left text-xs font-bold hover:underline" onClick={() => onOpen(scenario)} title="Open this Trend check">
                  {scenario.name}
                </button>
                <div className={`min-h-[13rem] flex-1`}>
                  {rows.length ? (
                    <Suspense fallback={<div className={`flex h-full items-center justify-center text-xs ${muted}`}>Opening the Trend graph…</div>}>
                      <WidgetChart
                        scenario={chartScenario}
                        rows={rows}
                        labelField={scenario.label_field || scenario.graph_label_field || null}
                        valueField={scenario.value_field || scenario.graph_value_field || null}
                        dark={dark}
                      />
                    </Suspense>
                  ) : <div className={`flex h-full items-center justify-center text-xs ${muted}`}>No Trend result yet.</div>}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

export function PipHealth({
  scenarios,
  dark,
  muted,
  panel,
  query,
  onOpen,
  title = 'Pending order (PIP)',
  side,
}: {
  scenarios: Scenario[];
  dark: boolean;
  muted: string;
  panel: string;
  query: string;
  onOpen: (scenario: Scenario) => void;
  title?: string;
  side?: OrderSide;
}) {
  const needle = query.trim().toLowerCase();
  const items = scenarios.filter((scenario) => {
    if (!isPipScenario(scenario) || (side && pipSide(scenario) !== side)) return false;
    if (!needle) return true;
    return `${scenario.name} ${scenario.lob || ''} ${scenario.category || ''}`.toLowerCase().includes(needle);
  });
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
          <div className="text-sm font-bold leading-tight">{title}</div>
          <div className={`text-xs ${muted}`}>{items.length} checks · {total.toLocaleString()} from the saved counts</div>
        </div>
        <ExportButton
          dark={dark}
          onClick={() => downloadCsv(`${side || 'pip'}-checks.csv`, ['check', 'category', 'grade', 'count', 'result_age'], items.map((scenario) => [scenario.name, scenario.category || '', gradeScenario(scenario), scenarioCount(scenario) ?? '', ageLabel(resultAgeMin(scenario))]))}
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
        {items.length === 0 ? <div className={`text-xs ${muted}`}>{side === 'restrict' ? 'No barring or suspension PIP check in this filter.' : side === 'restore' ? 'No unbarring or resumption PIP check in this filter.' : 'No PIP check in this filter.'}</div> : items.map((scenario) => {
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

export function AnomalyHealth({
  scenarios,
  dark,
  muted,
  panel,
  query,
  onOpen,
  title,
  source,
  side,
}: {
  scenarios: Scenario[];
  dark: boolean;
  muted: string;
  panel: string;
  query: string;
  onOpen: (scenario: Scenario) => void;
  title: string;
  source: string;
  side: OrderSide;
}) {
  const needle = query.trim().toLowerCase();
  const items = scenarios.filter((scenario) => {
    if (anomalyGroup(scenario) !== side) return false;
    if (!needle) return true;
    return `${scenario.name} ${scenario.check_heading || ''} ${scenario.category || ''}`.toLowerCase().includes(needle);
  });
  const total = items.reduce((sum, scenario) => sum + (scenarioCount(scenario) || 0), 0);
  const empty = side === 'restore'
    ? 'No unbarring or resumption anomaly check in this filter.'
    : 'No barring or suspension anomaly check in this filter.';

  return (
    <section className={`rounded-xl border p-3 ${panel}`}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <div className="text-sm font-bold leading-tight">{title}</div>
          <div className={`text-xs ${muted}`}>{source} · {items.length} checks · {total.toLocaleString()} from the saved counts</div>
        </div>
        <ExportButton
          dark={dark}
          onClick={() => downloadCsv(`${side}-anomaly.csv`, ['check', 'heading', 'category', 'grade', 'count'], items.map((scenario) => [scenario.name, scenario.check_heading || source, scenario.category || '', gradeScenario(scenario), scenarioCount(scenario) ?? '']))}
        />
      </div>
      <div className="max-h-56 space-y-1.5 overflow-auto">
        {items.length === 0 ? <div className={`text-xs ${muted}`}>{empty}</div> : items.map((scenario) => {
          const count = scenarioCount(scenario) || 0;
          const share = total ? Math.round((count / total) * 100) : 0;
          const band = gradeScenario(scenario);
          return (
            <button key={scenario.id} type="button" className="block w-full text-left" onClick={() => onOpen(scenario)} title="Open the records for this anomaly check">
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

interface FlowStat {
  action?: string;
  lob?: string;
  lobName?: string;
  completed?: number;
  softSuccess?: number;
  failed?: number;
  initiated?: number;
  profileActive?: number;
  profileClose?: number;
  ptpBulk?: number;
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
  const [flowRows, setFlowRows] = useState<FlowStat[]>([]);
  const [flowError, setFlowError] = useState('');
  const [flowReady, setFlowReady] = useState(false);
  const flowFlight = useRef(false);
  const flowAgain = useRef(false);
  useEffect(() => {
    let stop = false;
    const run = () => {
      if (stop) return;
      if (flowFlight.current) {
        flowAgain.current = true;
        return;
      }
      flowFlight.current = true;
      api.get<{ rows?: FlowStat[]; error?: string }>('/sanity/lob-flow', { params: { fromMinutes: 45, toMinutes: 0 }, timeout: 70000 }).then((response) => {
        if (stop) return;
        setFlowRows(Array.isArray(response.data?.rows) ? response.data.rows : []);
        setFlowError(response.data?.error || '');
      }).catch((err) => {
        if (!stop) setFlowError(requestError(err, 'Could not read the sanity flow'));
      }).finally(() => {
        flowFlight.current = false;
        if (!stop) setFlowReady(true);
        if (flowAgain.current) {
          flowAgain.current = false;
          run();
        }
      });
    };
    run();
    return () => {
      stop = true;
    };
  }, [refreshKey]);
  const flow = flowRows.reduce((sum, row) => {
    sum.completed += Number(row.completed) || 0;
    sum.softSuccess += Number(row.softSuccess) || 0;
    sum.failed += Number(row.failed) || 0;
    sum.initiated += Number(row.initiated) || 0;
    sum.profileActive += Number(row.profileActive) || 0;
    sum.profileClose += Number(row.profileClose) || 0;
    sum.ptpBulk += Number(row.ptpBulk) || 0;
    return sum;
  }, { completed: 0, softSuccess: 0, failed: 0, initiated: 0, profileActive: 0, profileClose: 0, ptpBulk: 0 });
  const flowSegments = segmentsFromCounts(flow);
  const flowAttention = flowRows.filter((row) => (Number(row.failed) || 0) > 0 || (Number(row.initiated) || 0) > 0).slice(0, 4);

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
      <div className="mb-2">
        <div className={`text-[11px] font-bold ${muted}`}>Sanity flow · last 45 min</div>
        {flowError && !flowRows.length ? <div className="mt-1 text-[11px] text-rose-700">{flowError}</div> : !flowReady ? <div className={`mt-1 text-[11px] ${muted}`}>Reading the window…</div> : (
          <>
            <div className="mt-1">
              <StatusSegmentBar data={flowSegments} blink={false} onOpen={() => undefined} />
            </div>
            <div className="mt-1 flex flex-wrap gap-x-2 text-[10px] font-semibold leading-tight">
              <span style={{ color: '#047857' }}>Completed {formatCount(flow.completed + flow.softSuccess)}</span>
              <span style={{ color: '#B91C1C' }}>Failed {formatCount(flow.failed)}</span>
              <span style={{ color: '#A16207' }}>Initiated {formatCount(flow.initiated)}</span>
            </div>
            <div className="mt-0.5 flex flex-wrap gap-x-2 text-[10px] font-semibold leading-tight">
              <span style={{ color: '#4F46E5' }}>Profile active {formatCount(flow.profileActive)}</span>
              <span style={{ color: '#7C3AED' }}>Profile close {formatCount(flow.profileClose)}</span>
              <span style={{ color: '#0284C7' }}>PTP bulk {formatCount(flow.ptpBulk)}</span>
            </div>
            {flowAttention.length ? (
              <div className="mt-1 space-y-0.5">
                {flowAttention.map((row) => (
                  <div key={`${row.action}-${row.lob}-${row.lobName}`} className="flex items-center justify-between gap-2 text-[10px] font-semibold">
                    <span className="truncate">{`${row.action || 'Order'} · ${row.lobName || row.lob || 'LOB'}`}</span>
                    <span className="shrink-0 tabular-nums">
                      <span style={{ color: '#B91C1C' }}>{formatCount(Number(row.failed) || 0)}</span>
                      <span className={muted}> / </span>
                      <span style={{ color: '#A16207' }}>{formatCount(Number(row.initiated) || 0)}</span>
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        )}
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

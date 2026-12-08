import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../lib/api';
import { scheduleQuery } from '../lib/queryQueue';
import type { Scenario } from '../lib/types';
import { evaluateScenarioThresholdLevel, type ThresholdLevel } from '../lib/thresholdEvaluation';
import RecordsWindow from './RecordsWindow';
import { StatusLegend, StatusSegmentBar, statusSegments, useInitiatedBlink } from './StatusSegmentBar';

export type HealthBand = 'healthy' | 'warning' | 'critical' | 'ungraded';

export const BAND_LABEL: Record<HealthBand, string> = {
  healthy: 'Healthy',
  warning: 'Warning',
  critical: 'Critical',
  ungraded: 'Not graded',
};

const BAND_COLOR: Record<HealthBand, string> = {
  healthy: '#059669',
  warning: '#d97706',
  critical: '#e11d48',
  ungraded: '#94a3b8',
};

export const BAND_BADGE: Record<HealthBand, string> = {
  healthy: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  critical: 'border-rose-200 bg-rose-50 text-rose-700',
  ungraded: 'border-slate-200 bg-slate-50 text-slate-500',
};

const RANK: Record<HealthBand, number> = { critical: 0, warning: 1, healthy: 2, ungraded: 3 };
const SLICE_COLORS = ['#1d4ed8', '#7c3aed', '#0284c7', '#4f46e5', '#0369a1', '#9333ea', '#1e3a8a', '#6366f1', '#0c4a6e', '#475569'];

const CHECK_GROUPS: Array<{ title: string; names: string[] }> = [
  {
    title: '',
    names: [
      'UNBARRING - BLACK',
      'RESUMPTION - BLACK',
      'UNBARRING - MOBILITY',
      'RESUMPTION - MOBILITY',
      'UNBARRING - TELEMEDIA',
      'RESUMPTION - TELEMEDIA',
    ],
  },
  {
    title: 'After order creation Order control Mobility',
    names: ['Mobility PIP (BARRING)', 'Mobility PIP (UNBARRING)', 'Mobility PIP (RESUMPTION)'],
  },
  {
    title: 'After order creation Order control Telemedia',
    names: ['Telemedia PIP (BARRING)', 'Telemedia PIP (RESUMPTION)', 'Telemedia PIP (UNBARRING)'],
  },
  {
    title: 'Payment received and order not created',
    names: [
      'Barring BLACK',
      'Barring Mobility',
      'Barring Telemedia',
      'Resumption BLACK',
      'Resumption Mobility',
      'Resumption Telemedia',
      'Unbarring BLACK',
      'Unbarring Mobility',
      'Unbarring Telemedia',
    ],
  },
];

function checkKey(name: string) {
  return name.replace(/\s+/g, ' ').trim().toLowerCase();
}

interface SlicePart {
  label: string;
  value: number;
  color: string;
}

export function gradeScenario(scenario: Scenario): HealthBand {
  const rows = scenario.snapshot?.rows;
  if (!rows?.length) return 'ungraded';
  const level = evaluateScenarioThresholdLevel(scenario, rows);
  if (level === 'critical') return 'critical';
  if (level === 'warning') return 'warning';
  return 'healthy';
}

export function tallyBands(items: Scenario[]) {
  const counts: Record<HealthBand, number> = { healthy: 0, warning: 0, critical: 0, ungraded: 0 };
  items.forEach((item) => {
    counts[gradeScenario(item)] += 1;
  });
  return counts;
}

export function worstBand(counts: Record<HealthBand, number>): HealthBand {
  if (counts.critical) return 'critical';
  if (counts.warning) return 'warning';
  if (counts.healthy) return 'healthy';
  return 'ungraded';
}

function preferredField(scenario: Scenario, row: Record<string, unknown>) {
  const named = (scenario.value_field || '').trim();
  if (named) {
    if (row[named] !== undefined) return named;
    const found = Object.keys(row).find((key) => key.toUpperCase() === named.toUpperCase());
    if (found) return found;
  }
  const keys = Object.keys(row);
  return keys.find((key) => /^(value|count|cnt|total|qty|amount|pending)/i.test(key)) || keys.find((key) => typeof row[key] === 'number') || '';
}

function primaryValue(scenario: Scenario, rows: Array<Record<string, unknown>>) {
  if (!rows.length) return null;
  const field = preferredField(scenario, rows[0]);
  if (!field) return null;
  const amount = Number(rows[0][field]);
  return Number.isFinite(amount) ? amount : null;
}

function rowBand(scenario: Scenario, row: Record<string, unknown>): HealthBand {
  const level: ThresholdLevel = evaluateScenarioThresholdLevel(scenario, [row]);
  if (level === 'critical') return 'critical';
  if (level === 'warning') return 'warning';
  return 'healthy';
}

function formatCount(value: number) {
  return value.toLocaleString('en-IN');
}

interface Split {
  mode: 'empty' | 'value' | 'rows';
  healthy: number;
  warning: number;
  critical: number;
  value: number | null;
}

function splitOf(scenario: Scenario): Split {
  const rows = scenario.snapshot?.rows || [];
  if (!rows.length) return { mode: 'empty', healthy: 0, warning: 0, critical: 0, value: null };
  const single = rows.length === 1 || scenario.chart_type === 'kpi' || scenario.chart_type === 'gauge';
  if (single) {
    const band = gradeScenario(scenario);
    return {
      mode: 'value',
      healthy: band === 'healthy' ? 1 : 0,
      warning: band === 'warning' ? 1 : 0,
      critical: band === 'critical' ? 1 : 0,
      value: primaryValue(scenario, rows),
    };
  }
  const counts = { healthy: 0, warning: 0, critical: 0 };
  rows.forEach((row) => {
    counts[rowBand(scenario, row)] += 1;
  });
  return { mode: 'rows', ...counts, value: null };
}

function captionOf(scenario: Scenario, split: Split, note = '') {
  if (split.mode === 'empty') return note || 'Waiting for the latest result';
  if (split.mode === 'value') {
    const shown = split.value == null ? '—' : formatCount(split.value);
    return `${shown}${scenario.unit ? ` ${scenario.unit}` : ''}`;
  }
  const total = split.healthy + split.warning + split.critical;
  if (split.critical) return `${formatCount(split.critical)} critical of ${formatCount(total)} rows`;
  if (split.warning) return `${formatCount(split.warning)} warning of ${formatCount(total)} rows`;
  return `${formatCount(total)} rows`;
}

function barText(split: Split, band: HealthBand, share: number) {
  if (share < 0.14) return '';
  if (split.mode === 'value') return split.value == null ? '' : formatCount(split.value);
  const count = band === 'healthy' ? split.healthy : band === 'warning' ? split.warning : split.critical;
  return count ? formatCount(count) : '';
}

function namedColumn(keys: string[], wanted?: string | null) {
  const name = (wanted || '').trim();
  if (!name) return '';
  return keys.find((key) => key.toUpperCase() === name.toUpperCase()) || '';
}

function isPip(scenario: Scenario) {
  return /pip/i.test(scenario.name || '');
}

function thresholdLines(scenario: Scenario) {
  const warn = scenario.threshold_warning;
  const crit = scenario.threshold_critical;
  const threshold = warn != null && Number.isFinite(Number(warn))
    ? Number(warn)
    : crit != null && Number.isFinite(Number(crit))
      ? Number(crit)
      : null;
  if (threshold == null) return null;
  const criticalAt = warn != null && crit != null && Number.isFinite(Number(crit)) ? Number(crit) : threshold * 1.25;
  return { threshold, criticalAt: Math.max(criticalAt, threshold) };
}

function breachOf(count: number, lines: { threshold: number; criticalAt: number }): HealthBand {
  if (count <= lines.threshold) return 'healthy';
  if (count <= lines.criticalAt) return 'warning';
  return 'critical';
}

function graphSlices(scenario: Scenario): SlicePart[] | null {
  const rows = scenario.snapshot?.graphRows || [];
  if (!rows.length) return null;
  const keys = Object.keys(rows[0] || {});
  if (!keys.length) return null;
  const labelKey = namedColumn(keys, scenario.graph_label_field) || keys.find((key) => typeof rows[0][key] === 'string') || keys[0];
  const valueKey =
    namedColumn(keys, scenario.graph_value_field) ||
    keys.find((key) => key !== labelKey && typeof rows[0][key] === 'number') ||
    '';
  if (!valueKey) return null;
  const merged = new Map<string, number>();
  rows.forEach((row) => {
    const label = String(row[labelKey] ?? '').trim();
    const value = Number(row[valueKey]);
    if (!label || !Number.isFinite(value) || /^total$/i.test(label)) return;
    merged.set(label, (merged.get(label) || 0) + value);
  });
  const lines = isPip(scenario) ? thresholdLines(scenario) : null;
  const parts = Array.from(merged.entries()).map(([label, value], index) => ({
    label,
    value,
    color: lines ? BAND_COLOR[breachOf(value, lines)] : SLICE_COLORS[index % SLICE_COLORS.length],
  }));
  return parts.length ? parts : null;
}

function SliceBar({
  parts,
  threshold,
  onOpen,
}: {
  parts: SlicePart[];
  threshold: number | null;
  onOpen: (label: string) => void;
}) {
  const total = parts.reduce((sum, part) => sum + Math.max(part.value, 0), 0);
  const scale = Math.max(total, threshold && threshold > 0 ? threshold : 0, 1);
  return (
    <div>
      <div className="relative h-7">
        <div className="flex h-7 overflow-hidden rounded-md bg-slate-100">
          {parts.map((part) => {
            const width = (Math.max(part.value, 0) / scale) * 100;
            const share = total > 0 ? (Math.max(part.value, 0) / total) * 100 : 0;
            return (
              <button
                key={part.label}
                type="button"
                className="group relative flex min-w-[8px] items-center justify-center text-[11px] font-semibold text-white"
                style={{ width: `${width}%`, background: part.color }}
                onClick={() => onOpen(part.label)}
              >
                <span className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1 hidden w-48 -translate-x-1/2 rounded-md bg-slate-900 px-2 py-1.5 text-left text-[10px] font-medium leading-4 text-white shadow-lg group-hover:block">
                  {part.label}
                  <br />
                  Count: {formatCount(part.value)}
                  <br />
                  Threshold: {threshold == null ? '—' : formatCount(threshold)}
                  <br />
                  {share.toFixed(1)}% of this check
                </span>
                {width >= 12 ? formatCount(part.value) : ''}
              </button>
            );
          })}
        </div>
        {threshold != null && threshold > 0 ? (
          <div
            className="pointer-events-none absolute inset-y-0 w-0.5 bg-slate-900"
            style={{ left: `${Math.min(100, (threshold / scale) * 100)}%` }}
          />
        ) : null}
      </div>
      {threshold != null ? <div className="mt-0.5 text-[10px] font-medium text-slate-500">Threshold: {formatCount(threshold)}</div> : null}
    </div>
  );
}

function DistributionBar({ split }: { split: Split }) {
  if (split.mode === 'empty') {
    return (
      <div className="flex h-7 items-center justify-center rounded-md bg-slate-100 text-[11px] text-slate-400">
        Not graded
      </div>
    );
  }
  const parts: Array<{ band: HealthBand; count: number }> = [
    { band: 'healthy', count: split.healthy },
    { band: 'warning', count: split.warning },
    { band: 'critical', count: split.critical },
  ];
  const total = parts.reduce((sum, part) => sum + part.count, 0) || 1;
  const title = parts
    .filter((part) => part.count > 0)
    .map((part) => `${BAND_LABEL[part.band]} ${split.mode === 'value' && split.value != null ? formatCount(split.value) : formatCount(part.count)}`)
    .join(' · ');
  return (
    <div className="flex h-7 overflow-hidden rounded-md" title={title}>
      {parts.filter((part) => part.count > 0).map((part) => {
        const share = part.count / total;
        return (
          <div
            key={part.band}
            className="flex min-w-[8px] items-center justify-center text-[11px] font-semibold text-white"
            style={{ width: `${share * 100}%`, background: BAND_COLOR[part.band] }}
          >
            {barText(split, part.band, share)}
          </div>
        );
      })}
    </div>
  );
}

function CountChip({ band, count }: { band: HealthBand; count: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
      <span className="h-2 w-2 rounded-full" style={{ background: BAND_COLOR[band] }} />
      {BAND_LABEL[band]} <span className="font-semibold text-slate-800">{count}</span>
    </span>
  );
}

export function bandColor(band: HealthBand) {
  return BAND_COLOR[band];
}

export default function CategoryVisibility({
  category,
  scenarios,
  connectionId,
}: {
  category: string;
  scenarios: Scenario[];
  connectionId?: string | null;
}) {
  const [query, setQuery] = useState('');
  const [records, setRecords] = useState<{ scenario: Scenario; slice: string } | null>(null);
  const [live, setLive] = useState<Record<string, { rows: Array<Record<string, unknown>>; graphRows: Array<Record<string, unknown>>; error: string; fetchedAt?: string }>>({});
  const [pendingIds, setPendingIds] = useState<string[]>([]);
  const scenarioKey = scenarios.map((scenario) => scenario.id).join('\n');
  const painted = useMemo(
    () =>
      scenarios.map((scenario) => {
        const extra = live[scenario.id];
        if (!extra) return scenario;
        const previous = scenario.snapshot;
        const rows = extra.rows.length ? extra.rows : previous?.rows || [];
        const graphRows = extra.graphRows.length ? extra.graphRows : previous?.graphRows || [];
        return {
          ...scenario,
          snapshot: {
            rows,
            graphRows,
            kpiLeft: previous?.kpiLeft,
            kpiRight: previous?.kpiRight,
            fetchedAt: extra.fetchedAt || previous?.fetchedAt,
            connectionName: previous?.connectionName,
          },
        };
      }),
    [scenarios, live]
  );
  const counts = useMemo(() => tallyBands(painted), [painted]);
  const blinking = useInitiatedBlink(painted);
  const highest = worstBand(counts);
  const sections = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const visible = painted.filter((scenario) => {
      if (!needle) return true;
      const hay = `${scenario.name || ''} ${scenario.description || ''} ${scenario.status_row || ''} ${scenario.lob || ''}`.toLowerCase();
      return hay.includes(needle);
    });
    const used = new Set<string>();
    const grouped = CHECK_GROUPS.map((group) => {
      const items = group.names
        .map((name) => visible.find((scenario) => checkKey(scenario.name || '') === checkKey(name)))
        .filter((scenario): scenario is Scenario => !!scenario);
      items.forEach((scenario) => used.add(scenario.id));
      return { title: group.title, items };
    }).filter((group) => group.items.length);
    const rest = visible
      .filter((scenario) => !used.has(scenario.id))
      .slice()
      .sort((a, b) => RANK[gradeScenario(a)] - RANK[gradeScenario(b)] || (a.name || '').localeCompare(b.name || ''));
    if (rest.length) grouped.push({ title: grouped.length ? 'Other checks' : '', items: rest });
    return grouped;
  }, [painted, query]);
  const checks = sections.flatMap((section) => section.items);
  const mix = (['critical', 'warning', 'healthy', 'ungraded'] as HealthBand[]).filter((band) => counts[band] > 0);

  useEffect(() => {
    let stop = false;
    let running = false;
    const list = scenarios.filter((scenario) => scenario.id);
    const apply = (id: string, body: { ok?: boolean; partial?: boolean; pending?: boolean; stale?: boolean; error?: string; rows?: Array<Record<string, unknown>>; graphRows?: Array<Record<string, unknown>>; fetchedAt?: string }) => {
      if (stop || !body) return 'wait' as const;
      if (body.ok === false) {
        setLive((current) => ({
          ...current,
          [id]: { rows: body.rows || [], graphRows: body.graphRows || [], error: body.error || 'Query failed', fetchedAt: body.fetchedAt },
        }));
        return 'done' as const;
      }
      const rows = Array.isArray(body.rows) ? body.rows : [];
      const graphRows = Array.isArray(body.graphRows) ? body.graphRows : [];
      if (rows.length || graphRows.length || body.fetchedAt) {
        setLive((current) => ({
          ...current,
          [id]: { rows, graphRows, error: '', fetchedAt: body.fetchedAt },
        }));
      }
      if (body.fetchedAt && !body.pending && !body.stale && !body.partial) return 'done' as const;
      return 'wait' as const;
    };
    const tick = async () => {
      if (running || stop || !list.length) return;
      running = true;
      const waiting = new Set(list.map((scenario) => scenario.id));
      setPendingIds(list.map((scenario) => scenario.id));
      try {
        await Promise.all(
          list.map((scenario) =>
            scheduleQuery(async () => {
              if (stop) return;
              const params = new URLSearchParams();
              if (connectionId) params.set('conn', connectionId);
              try {
                const first = await api.post(`/scenarios/${scenario.id}/run${params.toString() ? `?${params}` : ''}`, undefined, { timeout: 20000 });
                if (apply(scenario.id, first.data) === 'done') waiting.delete(scenario.id);
              } catch (error: unknown) {
                const message = error instanceof Error ? error.message : 'Query failed';
                apply(scenario.id, { ok: false, error: message });
                waiting.delete(scenario.id);
              }
            })
          )
        );
        const watch = new URLSearchParams();
        if (connectionId) watch.set('conn', connectionId);
        watch.set('watch', '1');
        for (let attempt = 0; attempt < 40 && waiting.size && !stop; attempt += 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 2000));
          if (stop) return;
          await Promise.all(
            Array.from(waiting).map((id) =>
              scheduleQuery(async () => {
                if (stop || !waiting.has(id)) return;
                const next = await api.post(`/scenarios/${id}/run?${watch}`, undefined, { timeout: 8000 });
                if (apply(id, next.data) === 'done') waiting.delete(id);
              })
            )
          );
        }
      } catch (error: unknown) {
        if (stop) return;
        const message = error instanceof Error ? error.message : 'Query failed';
        setLive((current) => {
          const next = { ...current };
          list.forEach((scenario) => {
            if (next[scenario.id]?.rows?.length) return;
            next[scenario.id] = { rows: [], graphRows: [], error: message };
          });
          return next;
        });
      } finally {
        running = false;
        if (!stop) setPendingIds([]);
      }
    };
    tick();
    const timer = window.setInterval(tick, 60000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [scenarioKey, connectionId]);

  const openRecords = (scenario: Scenario, slice = '') => {
    if (!String(scenario.detail_query || '').trim()) {
      toast.error('No records query is saved for this check.');
      return;
    }
    setRecords({ scenario, slice });
  };

  return (
    <div className="space-y-3">
      <div className="card px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <div className="min-w-[140px]">
            <div className="text-sm font-semibold text-slate-900">{category} health</div>
            <div className="text-xs text-slate-500">{scenarios.length} check{scenarios.length === 1 ? '' : 's'}</div>
          </div>
          <div className="min-w-[220px] flex-1">
            <div className="mb-1.5 flex items-center gap-2 text-[11px] text-slate-500">
              Highest severity
              <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${BAND_BADGE[highest]}`}>
                {BAND_LABEL[highest]}
              </span>
            </div>
            <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100">
              {mix.map((band) => (
                <div
                  key={band}
                  style={{ width: `${(counts[band] / Math.max(scenarios.length, 1)) * 100}%`, background: BAND_COLOR[band] }}
                  title={`${BAND_LABEL[band]} ${counts[band]}`}
                />
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <CountChip band="healthy" count={counts.healthy} />
            <CountChip band="warning" count={counts.warning} />
            <CountChip band="critical" count={counts.critical} />
            <CountChip band="ungraded" count={counts.ungraded} />
          </div>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div>
            <div className="text-sm font-semibold text-slate-900">{category}</div>
            <div className="text-xs text-slate-500">{checks.length} of {scenarios.length} checks</div>
          </div>
          <div className="relative w-full sm:w-56">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              className="input h-8 pl-8 text-xs"
              value={query}
              placeholder="Filter checks"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </div>
        {checks.some((item) => statusSegments(item)) ? <StatusLegend /> : null}
        {checks.some((item) => isPip(item) && thresholdLines(item)) ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-slate-100 px-4 py-2 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-600" /> Within threshold</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-amber-500" /> Near threshold</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-rose-600" /> Threshold breached</span>
          </div>
        ) : null}
        <div className="hidden grid-cols-[minmax(0,1.15fr)_72px_92px_minmax(180px,1fr)_minmax(120px,0.7fr)] gap-3 border-b border-slate-100 px-4 py-2 text-[10px] font-semibold uppercase tracking-wide text-slate-400 md:grid">
          <div>Check</div>
          <div>Threshold</div>
          <div>Severity</div>
          <div>Health distribution</div>
          <div className="text-right">{checks.some((item) => statusSegments(item)) ? 'Total' : 'Records'}</div>
        </div>
        {checks.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-slate-500">No checks match this filter.</div>
        ) : (
          <div>
            {sections.map((section) => (
              <div key={section.title || 'checks'}>
                {section.title ? (
                  <div className="border-b border-slate-100 bg-slate-50 px-4 py-2 text-sm font-bold text-slate-900">{section.title}</div>
                ) : null}
                {section.items.map((scenario) => {
                  const band = gradeScenario(scenario);
                  const split = splitOf(scenario);
                  const slices = graphSlices(scenario);
                  const segments = statusSegments(scenario);
                  const detail = (scenario.description || '').trim() || [scenario.status_row, scenario.lob].filter(Boolean).join(' · ');
                  const note = live[scenario.id]?.error || (pendingIds.includes(scenario.id) ? 'Fetching the latest result' : '');
                  return (
                    <div
                      key={scenario.id}
                      className="grid w-full grid-cols-1 items-center gap-2 border-b border-slate-100 px-4 py-2.5 last:border-b-0 hover:bg-slate-50 md:grid-cols-[minmax(0,1.15fr)_72px_92px_minmax(180px,1fr)_minmax(120px,0.7fr)] md:gap-3"
                    >
                      <button type="button" className="min-w-0 text-left" onClick={() => openRecords(scenario)}>
                        <span className="block truncate text-sm font-medium text-slate-900">{scenario.name}</span>
                        {detail ? <span className="block truncate text-[11px] text-slate-500">{detail}</span> : null}
                      </button>
                      <span className="text-sm font-semibold text-slate-800">
                        {thresholdLines(scenario) ? formatCount(thresholdLines(scenario)!.threshold) : '—'}
                      </span>
                      <span className={`w-fit rounded-full border px-2 py-0.5 text-[11px] font-semibold ${BAND_BADGE[band]}`}>
                        {BAND_LABEL[band]}
                      </span>
                      {segments ? (
                        <StatusSegmentBar data={segments} blink={blinking.has(scenario.id)} onOpen={(label) => openRecords(scenario, label)} />
                      ) : slices ? (
                        <SliceBar parts={slices} threshold={isPip(scenario) ? thresholdLines(scenario)?.threshold ?? null : null} onOpen={(label) => openRecords(scenario, label)} />
                      ) : (
                        <DistributionBar split={split} />
                      )}
                      <button type="button" className="text-left text-xs font-semibold text-slate-800 underline-offset-2 hover:underline md:text-right" onClick={() => openRecords(scenario)}>
                        {segments ? formatCount(segments.total) : captionOf(scenario, split, note)}
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
      {records ? (
        <RecordsWindow
          scenario={records.scenario}
          connectionId={connectionId}
          slice={records.slice}
          onClose={() => setRecords(null)}
        />
      ) : null}
    </div>
  );
}

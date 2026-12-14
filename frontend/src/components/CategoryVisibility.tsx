import { useEffect, useMemo, useState } from 'react';
import { Copy, Download, Search } from 'lucide-react';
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
    title: 'Payment received order not created',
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
  {
    title: 'Provisioning in progress (PIP)',
    names: [
      'Mobility PIP (BARRING)',
      'Mobility PIP (UNBARRING)',
      'Mobility PIP (RESUMPTION)',
      'Telemedia PIP (BARRING)',
      'Telemedia PIP (RESUMPTION)',
      'Telemedia PIP (UNBARRING)',
    ],
  },
  {
    title: 'RETRIABLE ERROR',
    names: ['M2M RETRIABLE ERROR LOG'],
  },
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
];

const CHECK_ROW = 'md:grid-cols-[minmax(0,1.05fr)_56px_76px_minmax(110px,0.72fr)_minmax(64px,0.32fr)_58px_92px_minmax(120px,0.7fr)]';

function checkKey(name: string) {
  return name.replace(/\s+/g, ' ').trim().toLowerCase();
}

function headingFor(scenario: Scenario): string | null {
  const saved = (scenario.check_heading || '').replace(/\s+/g, ' ').trim();
  if (saved) return saved;
  const key = checkKey(scenario.name || '');
  for (const group of CHECK_GROUPS) {
    if (group.names.some((name) => checkKey(name) === key)) return group.title;
  }
  return null;
}

function numericValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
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
  const labelKey =
    namedColumn(keys, scenario.graph_label_field) ||
    keys.find((key) => /error_message|remark|message/i.test(key)) ||
    keys.find((key) => typeof rows[0][key] === 'string') ||
    keys[0];
  const valueKey =
    namedColumn(keys, scenario.graph_value_field) ||
    keys.find((key) => key !== labelKey && numericValue(rows[0][key]) != null) ||
    '';
  if (!valueKey) return null;
  const merged = new Map<string, number>();
  rows.forEach((row) => {
    const label = String(row[labelKey] ?? '').trim();
    const value = numericValue(row[valueKey]);
    if (!label || value == null || /^total$/i.test(label)) return;
    merged.set(label, (merged.get(label) || 0) + value);
  });
  const lines = thresholdLines(scenario);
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
  const total = parts.reduce((sum, part) => sum + Math.max(part.value, 0), 0) || 1;
  return (
    <div className="min-w-0">
      <div className="flex h-5 w-full overflow-hidden rounded-full bg-slate-200">
        {parts.map((part, index) => {
          const value = Math.max(part.value, 0);
          const share = (value / total) * 100;
          const showCount = share >= 12;
          return (
            <button
              key={part.label}
              type="button"
              title={`${part.label}: ${formatCount(value)}${threshold == null ? '' : ` · threshold ${formatCount(threshold)}`}`}
              className="flex min-w-[8px] items-center justify-center text-[13px] font-bold leading-none text-white"
              style={{
                flex: `${value} 1 0%`,
                background: part.color,
                borderLeft: index > 0 ? '2px solid #ffffff' : undefined,
              }}
              onClick={() => onOpen(part.label)}
            >
              {showCount ? formatCount(value) : ''}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function DistributionBar({ split }: { split: Split }) {
  if (split.mode === 'empty') {
    return (
      <div className="flex h-5 w-full items-center justify-center rounded-full bg-slate-200 text-[13px] text-slate-400">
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
    <div className="flex h-5 w-full overflow-hidden rounded-full bg-slate-200" title={title}>
      {parts.filter((part) => part.count > 0).map((part) => {
        const share = part.count / total;
        return (
          <div
            key={part.band}
            className="flex min-w-[8px] items-center justify-center text-[13px] font-bold leading-none text-white"
            style={{ width: `${share * 100}%`, background: BAND_COLOR[part.band] }}
          >
            {barText(split, part.band, share)}
          </div>
        );
      })}
    </div>
  );
}

export function bandColor(band: HealthBand) {
  return BAND_COLOR[band];
}

function resultAgeMs(scenario: Scenario) {
  const stamp = Date.parse(scenario.snapshot?.fetchedAt || '');
  if (!Number.isFinite(stamp)) return null;
  return Math.max(0, Date.now() - stamp);
}

function ageLabel(ms: number | null) {
  if (ms == null) return 'No timestamp';
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hr`;
  return `${Math.floor(hours / 24)} d`;
}

type AgeBucket = 'fresh' | 'recent' | 'ageing' | 'stale' | 'unknown';

function ageBucket(ms: number | null): AgeBucket {
  if (ms == null) return 'unknown';
  const minutes = ms / 60000;
  if (minutes < 5) return 'fresh';
  if (minutes < 15) return 'recent';
  if (minutes < 60) return 'ageing';
  return 'stale';
}

const AGE_LABEL: Record<AgeBucket, string> = {
  fresh: 'Under 5 min',
  recent: '5–15 min',
  ageing: '15–60 min',
  stale: 'Over 1 hr',
  unknown: 'No timestamp',
};

function healDecision(scenario: Scenario, band: HealthBand) {
  const records = !!String(scenario.detail_query || '').trim();
  if (band === 'healthy') return { label: 'No action', detail: 'Within the saved threshold.' };
  if (band === 'ungraded') return { label: 'Wait', detail: 'No graded result yet, so there is no heal decision.' };
  if (band === 'warning') {
    return {
      label: records ? 'Watch' : 'Watch',
      detail: records ? 'Open the records if this count keeps rising. Heal stays a manual start from that window.' : 'No records query is saved.',
    };
  }
  return {
    label: records ? 'Review records' : 'Manual review',
    detail: records
      ? 'Above the critical line. Open the records. A saved heal job can be started from that window.'
      : 'Above the critical line, and no records query is saved.',
  };
}

function recordCount(scenario: Scenario) {
  const slices = graphSlices(scenario);
  if (slices?.length) return slices.reduce((sum, part) => sum + part.value, 0);
  const split = splitOf(scenario);
  if (split.value != null) return split.value;
  if (split.mode === 'rows') return split.healthy + split.warning + split.critical;
  return null;
}

export function nocBrief(scenarios: Scenario[]) {
  const counts = tallyBands(scenarios);
  const graded = counts.healthy + counts.warning + counts.critical;
  const healthPct = graded ? Math.round((counts.healthy / graded) * 100) : null;
  const critical = scenarios.filter((scenario) => gradeScenario(scenario) === 'critical').map((scenario) => scenario.name);
  const healReady = scenarios.filter((scenario) => gradeScenario(scenario) === 'critical' && String(scenario.detail_query || '').trim()).length;
  let oldest: number | null = null;
  const buckets: Record<AgeBucket, number> = { fresh: 0, recent: 0, ageing: 0, stale: 0, unknown: 0 };
  scenarios.forEach((scenario) => {
    const age = resultAgeMs(scenario);
    if (age != null && (oldest == null || age > oldest)) oldest = age;
    buckets[ageBucket(age)] += 1;
  });
  return { counts, graded, healthPct, critical, healReady, oldestLabel: ageLabel(oldest), buckets };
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
  const [bandFilter, setBandFilter] = useState<HealthBand | 'all'>('all');
  const [lobFilter, setLobFilter] = useState('all');
  const billFeed = /bill[\s_-]*feed/i.test(category || '');
  const [sortKey, setSortKey] = useState<'order' | 'severity' | 'name' | 'age' | 'records'>(billFeed ? 'order' : 'severity');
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
    const orderItems = (items: Scenario[]) => {
      if (sortKey === 'severity') return items;
      const copy = items.slice();
      copy.sort((a, b) => {
        if (sortKey === 'order') return (Number(a.position) || 0) - (Number(b.position) || 0) || (a.name || '').localeCompare(b.name || '');
        if (sortKey === 'name') return (a.name || '').localeCompare(b.name || '');
        if (sortKey === 'age') return (resultAgeMs(b) ?? -1) - (resultAgeMs(a) ?? -1);
        return (recordCount(b) ?? -1) - (recordCount(a) ?? -1);
      });
      return copy;
    };
    const visible = painted.filter((scenario) => {
      if (bandFilter !== 'all' && gradeScenario(scenario) !== bandFilter) return false;
      const lob = (scenario.lob || '').trim() || 'Unassigned';
      if (lobFilter !== 'all' && lob !== lobFilter) return false;
      if (!needle) return true;
      const hay = `${scenario.name || ''} ${scenario.description || ''} ${scenario.status_row || ''} ${scenario.lob || ''}`.toLowerCase();
      return hay.includes(needle);
    });
    const buckets = new Map<string, Scenario[]>();
    const loose: Scenario[] = [];
    visible.forEach((scenario) => {
      const heading = headingFor(scenario);
      if (heading == null) {
        loose.push(scenario);
        return;
      }
      const list = buckets.get(heading) || [];
      list.push(scenario);
      buckets.set(heading, list);
    });
    const known = CHECK_GROUPS.map((group) => group.title);
    const extras = Array.from(buckets.keys())
      .filter((title) => title && !known.includes(title))
      .sort((a, b) => a.localeCompare(b));
    const grouped = [...known.filter((title) => buckets.has(title)), ...extras].map((title) => ({
      title,
      items: orderItems(buckets.get(title) || []),
    }));
    if (loose.length) {
      grouped.push({
        title: grouped.length ? 'Other checks' : '',
        items: orderItems(loose.sort((a, b) => RANK[gradeScenario(a)] - RANK[gradeScenario(b)] || (a.name || '').localeCompare(b.name || ''))),
      });
    }
    return grouped;
  }, [painted, query, bandFilter, lobFilter, sortKey]);
  const checks = sections.flatMap((section) => section.items);
  const mix = (['critical', 'warning', 'healthy', 'ungraded'] as HealthBand[]).filter((band) => counts[band] > 0);
  const graded = counts.healthy + counts.warning + counts.critical;
  const healthPct = graded ? Math.round((counts.healthy / graded) * 100) : null;
  const lobs = Array.from(new Set(painted.map((scenario) => (scenario.lob || '').trim() || 'Unassigned'))).sort();
  const categoryMix = useMemo(() => {
    const merged = new Map<string, { heading: string; label: string; value: number; color: string }>();
    painted.forEach((scenario) => {
      const heading = headingFor(scenario) || 'Other checks';
      graphSlices(scenario)?.forEach((part) => {
        const key = `${heading}\n${part.label}`;
        const current = merged.get(key);
        if (!current) merged.set(key, { heading, label: part.label, value: part.value, color: part.color });
        else current.value += part.value;
      });
    });
    const groups = new Map<string, Array<{ label: string; value: number; color: string }>>();
    Array.from(merged.values())
      .sort((a, b) => b.value - a.value)
      .forEach((row) => {
        const list = groups.get(row.heading) || [];
        if (list.length >= 4) return;
        list.push(row);
        groups.set(row.heading, list);
      });
    return Array.from(groups.entries()).map(([heading, rows]) => ({ heading, rows }));
  }, [painted]);
  const remarkMax = categoryMix.reduce((max, group) => Math.max(max, ...group.rows.map((row) => row.value)), 0) || 1;
  const ageCounts: Record<AgeBucket, number> = { fresh: 0, recent: 0, ageing: 0, stale: 0, unknown: 0 };
  painted.forEach((scenario) => {
    ageCounts[ageBucket(resultAgeMs(scenario))] += 1;
  });
  const decisions = checks.filter((scenario) => {
    const band = gradeScenario(scenario);
    return band === 'critical' || band === 'warning';
  });
  const criticalChecks = checks.filter((scenario) => gradeScenario(scenario) === 'critical');
  const copyChecks = async () => {
    const lines = ['Check\tSeverity\tThreshold\tRecords\tResult age\tDecision'];
    checks.forEach((scenario) => {
      const band = gradeScenario(scenario);
      const count = recordCount(scenario);
      const lineset = thresholdLines(scenario);
      lines.push([
        scenario.name,
        BAND_LABEL[band],
        lineset ? String(lineset.threshold) : '',
        count == null ? '' : String(count),
        ageLabel(resultAgeMs(scenario)),
        healDecision(scenario, band).label,
      ].join('\t'));
    });
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      toast.success(checks.length === 1 ? 'Copied 1 check' : `Copied ${checks.length} checks`);
    } catch {
      toast.error('Could not copy');
    }
  };
  const exportChecks = () => {
    const header = ['check', 'severity', 'threshold', 'records', 'result_age', 'decision'];
    const lines = [header.join(',')];
    checks.forEach((scenario) => {
      const band = gradeScenario(scenario);
      const count = recordCount(scenario);
      const lineset = thresholdLines(scenario);
      const cells = [
        scenario.name,
        BAND_LABEL[band],
        lineset ? String(lineset.threshold) : '',
        count == null ? '' : String(count),
        ageLabel(resultAgeMs(scenario)),
        healDecision(scenario, band).label,
      ].map((value) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value));
      lines.push(cells.join(','));
    });
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${category.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'noc'}-checks.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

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
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Executive summary</div>
            <div className="text-sm font-semibold text-slate-900">{category}</div>
            <div className="text-xs text-slate-500">
              {healthPct == null ? 'No graded check yet' : `${healthPct}% of graded checks are healthy`}
              {' · '}
              Highest <span className={`rounded-full border px-1.5 py-0.5 text-[11px] font-semibold ${BAND_BADGE[highest]}`}>{BAND_LABEL[highest]}</span>
            </div>
          </div>
          <div className="flex h-2.5 min-w-[180px] flex-1 overflow-hidden rounded-full bg-slate-100">
            {mix.map((band) => (
              <div
                key={band}
                style={{ width: `${(counts[band] / Math.max(scenarios.length, 1)) * 100}%`, background: BAND_COLOR[band] }}
                title={`${BAND_LABEL[band]} ${counts[band]}`}
              />
            ))}
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
          {[
            { label: 'Checks', value: String(scenarios.length), hint: `${graded} graded` },
            { label: 'Healthy', value: String(counts.healthy), hint: 'Within threshold' },
            { label: 'Warning', value: String(counts.warning), hint: 'Near the critical line' },
            { label: 'Critical', value: String(counts.critical), hint: 'Needs review' },
            { label: 'Heal ready', value: String(painted.filter((scenario) => gradeScenario(scenario) === 'critical' && String(scenario.detail_query || '').trim()).length), hint: 'Critical with records' },
            { label: 'Not graded', value: String(counts.ungraded), hint: 'Waiting for a result' },
          ].map((item) => (
            <div key={item.label} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{item.label}</div>
              <div className="text-xl font-bold leading-tight text-slate-900">{item.value}</div>
              <div className="truncate text-[11px] text-slate-500">{item.hint}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="card px-4 py-3">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Health classification</div>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={`rounded-full border px-3 py-1 text-xs font-semibold ${bandFilter === 'all' ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-600'}`} onClick={() => setBandFilter('all')}>
            All {scenarios.length}
          </button>
          {(['critical', 'warning', 'healthy', 'ungraded'] as HealthBand[]).map((band) => (
            <button key={band} type="button" className={`rounded-full border px-3 py-1 text-xs font-semibold ${bandFilter === band ? 'border-slate-900 bg-slate-900 text-white' : BAND_BADGE[band]}`} onClick={() => setBandFilter(band)}>
              {BAND_LABEL[band]} {counts[band]}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-3 xl:grid-cols-3">
        <div className="card px-4 py-3 xl:col-span-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Heal decision</div>
          <div className="mt-1 text-xs text-slate-500">A decision is shown from the saved threshold. Heal starts only when you open records and run a saved heal job.</div>
          <div className="mt-2 space-y-2">
            {decisions.length === 0 ? (
              <div className="text-sm text-slate-500">No warning or critical check in this filter.</div>
            ) : decisions.slice(0, 6).map((scenario) => {
              const band = gradeScenario(scenario);
              const decision = healDecision(scenario, band);
              return (
                <div key={scenario.id} className="rounded-lg border border-slate-100 px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 truncate text-sm font-medium text-slate-900">{scenario.name}</div>
                    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${BAND_BADGE[band]}`}>{decision.label}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">{decision.detail}</div>
                  {String(scenario.detail_query || '').trim() ? (
                    <button type="button" className="mt-1 text-[11px] font-semibold text-slate-800 underline-offset-2 hover:underline" onClick={() => openRecords(scenario)}>
                      Open records
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
        <div className="card px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Category mix</div>
          <div className="mt-2 space-y-3">
            {categoryMix.length === 0 ? (
              <div className="text-sm text-slate-500">No remark split is saved on these checks.</div>
            ) : categoryMix.map((group) => (
              <div key={group.heading}>
                <div className="truncate text-[11px] font-semibold text-brand-primary">{group.heading}</div>
                <div className="mt-1 space-y-1.5">
                  {group.rows.map((row) => (
                    <div key={`${group.heading}-${row.label}`}>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
                        <span className="truncate" title={row.label}>{row.label}</span>
                        <span className="font-semibold text-slate-900">{formatCount(row.value)}</span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full rounded-full" style={{ width: `${(row.value / remarkMax) * 100}%`, background: row.color }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="card px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Result ageing</div>
          <div className="mt-1 text-xs text-slate-500">Age of the latest saved result for each check.</div>
          <div className="mt-2 space-y-1.5">
            {(Object.keys(AGE_LABEL) as AgeBucket[]).map((bucket) => (
              <div key={bucket} className="flex items-center justify-between text-xs text-slate-600">
                <span>{AGE_LABEL[bucket]}</span>
                <span className="font-semibold text-slate-900">{ageCounts[bucket]}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="card px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Critical alerts</div>
            <div className="text-xs text-slate-500">{criticalChecks.length} critical in this filter</div>
          </div>
        </div>
        {criticalChecks.length === 0 ? (
          <div className="mt-2 text-sm text-slate-500">No critical check in this filter.</div>
        ) : (
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            {criticalChecks.slice(0, 6).map((scenario) => {
              const count = recordCount(scenario);
              return (
                <button key={scenario.id} type="button" className="rounded-lg border border-rose-100 bg-rose-50/60 px-3 py-2 text-left" onClick={() => openRecords(scenario)}>
                  <div className="truncate text-sm font-semibold text-slate-900">{scenario.name}</div>
                  <div className="mt-0.5 text-[11px] text-slate-600">
                    {count == null ? 'Open records' : `${formatCount(count)} records`}
                    {' · '}
                    {ageLabel(resultAgeMs(scenario))}
                    {' · '}
                    {healDecision(scenario, 'critical').label}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-100 px-3 py-2">
          <div className="shrink-0 leading-tight">
            <div className="text-sm font-semibold text-slate-900">Checks</div>
            <div className="text-[11px] text-slate-500">{checks.length} of {scenarios.length}</div>
          </div>
          {checks.some((item) => thresholdLines(item) && graphSlices(item)) ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-600" /> Within threshold</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-amber-500" /> Near threshold</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-rose-600" /> Threshold breached</span>
            </div>
          ) : null}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <select
              className="h-9 rounded-lg border border-slate-300 bg-white pl-3 pr-8 text-sm font-semibold leading-9 text-slate-950"
              style={{ width: '11rem' }}
              title={lobFilter === 'all' ? 'All LOBs' : lobFilter}
              value={lobFilter}
              onChange={(event) => setLobFilter(event.target.value)}
            >
              <option value="all">All LOBs</option>
              {lobs.map((lob) => <option key={lob} value={lob}>{lob}</option>)}
            </select>
            <select
              className="h-9 rounded-lg border border-slate-300 bg-white pl-3 pr-8 text-sm font-semibold leading-9 text-slate-950"
              style={{ width: '11.5rem' }}
              value={sortKey}
              onChange={(event) => setSortKey(event.target.value as 'order' | 'severity' | 'name' | 'age' | 'records')}
            >
              {billFeed ? <option value="order">Saved order</option> : null}
              <option value="severity">Severity</option>
              <option value="name">Name</option>
              <option value="records">Records</option>
              <option value="age">Result age</option>
            </select>
            <div className="relative" style={{ width: '13rem' }}>
              <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                className="h-9 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm font-semibold leading-9 text-slate-950 placeholder:font-medium placeholder:text-slate-600"
                value={query}
                placeholder="Filter checks"
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <button type="button" className="btn-secondary h-9 px-3 text-sm" disabled={!checks.length} onClick={copyChecks}>
              <Copy size={14} /> Copy
            </button>
            <button type="button" className="btn-secondary h-9 px-3 text-sm" disabled={!checks.length} onClick={exportChecks}>
              <Download size={14} /> CSV
            </button>
          </div>
        </div>
        {checks.some((item) => statusSegments(item)) ? <StatusLegend /> : null}
        <div className={`hidden ${CHECK_ROW} gap-2 border-b border-slate-100 px-4 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 md:grid`}>
          <div>Check</div>
          <div>Threshold</div>
          <div>Severity</div>
          <div>Health distribution</div>
          <div className="text-right">{checks.some((item) => statusSegments(item)) ? 'Total' : 'Records'}</div>
          <div>Age</div>
          <div>Decision</div>
          <div className="text-right">Remark</div>
        </div>
        {checks.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-slate-500">No checks match this filter.</div>
        ) : (
          <div>
            {sections.map((section) => (
              <div key={section.title || 'checks'}>
                {section.title ? (
                  <div className="border-b border-slate-100 px-4 py-1">
                    <span className="inline-flex max-w-full rounded-md bg-gradient-to-r from-brand-purple-700 to-brand-primary px-2.5 py-0.5 text-sm font-bold tracking-wide text-white">
                      {section.title}
                    </span>
                  </div>
                ) : null}
                {section.items.map((scenario) => {
                  const segments = statusSegments(scenario);
                  const failed = segments?.parts.find((part) => part.key === 'failed')?.value || 0;
                  const band: HealthBand = failed > 0 ? 'critical' : gradeScenario(scenario);
                  const split = splitOf(scenario);
                  const slices = graphSlices(scenario);
                  const detail = (scenario.description || '').trim() || [scenario.status_row, scenario.lob].filter(Boolean).join(' · ');
                  const note = live[scenario.id]?.error || (pendingIds.includes(scenario.id) ? 'Fetching the latest result' : '');
                  const decision = healDecision(scenario, band);
                  return (
                    <div
                      key={scenario.id}
                      className={`grid w-full grid-cols-1 items-center gap-1 border-b border-slate-100 px-3 py-0.5 last:border-b-0 hover:bg-slate-50 ${CHECK_ROW} md:gap-1.5`}
                    >
                      <button type="button" className="min-w-0 text-left" onClick={() => openRecords(scenario)}>
                        <span className="block truncate text-[15px] font-bold text-slate-900">{scenario.name}</span>
                      </button>
                      <span className="text-[13px] font-bold text-slate-800">
                        {thresholdLines(scenario) ? formatCount(thresholdLines(scenario)!.threshold) : '—'}
                      </span>
                      <span className={`w-fit rounded-full border px-2 py-0.5 text-[11px] font-bold ${BAND_BADGE[band]}`}>
                        {BAND_LABEL[band]}
                      </span>
                      {segments ? (
                        <StatusSegmentBar data={segments} blink={blinking.has(scenario.id)} onOpen={(label) => openRecords(scenario, label)} />
                      ) : slices ? (
                        <SliceBar parts={slices} threshold={thresholdLines(scenario)?.threshold ?? null} onOpen={(label) => openRecords(scenario, label)} />
                      ) : (
                        <DistributionBar split={split} />
                      )}
                      <button type="button" className="text-left text-[13px] font-bold text-slate-800 underline-offset-2 hover:underline md:text-right" onClick={() => openRecords(scenario)}>
                        {segments ? formatCount(segments.total) : captionOf(scenario, split, note)}
                      </button>
                      <span className="text-[13px] font-semibold text-slate-700">{ageLabel(resultAgeMs(scenario))}</span>
                      <span className="text-[13px] font-bold text-slate-800" title={decision.detail}>{decision.label}</span>
                      <span className="truncate text-xs font-semibold text-sky-700 md:text-right" title={detail}>{detail}</span>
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
          emailContext={(() => {
            const segments = statusSegments(records.scenario);
            const failed = segments?.parts.find((part) => part.key === 'failed')?.value || 0;
            const band: HealthBand = failed > 0 ? 'critical' : gradeScenario(records.scenario);
            return {
              category,
              alertType: records.slice || headingFor(records.scenario) || 'Records',
              severity: BAND_LABEL[band],
            };
          })()}
          onClose={() => setRecords(null)}
        />
      ) : null}
    </div>
  );
}

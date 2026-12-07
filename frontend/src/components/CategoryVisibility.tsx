import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { Scenario } from '../lib/types';
import { evaluateScenarioThresholdLevel, type ThresholdLevel } from '../lib/thresholdEvaluation';

export type HealthBand = 'healthy' | 'warning' | 'critical' | 'ungraded';

const BAND_LABEL: Record<HealthBand, string> = {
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

const BAND_BADGE: Record<HealthBand, string> = {
  healthy: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  critical: 'border-rose-200 bg-rose-50 text-rose-700',
  ungraded: 'border-slate-200 bg-slate-50 text-slate-500',
};

const RANK: Record<HealthBand, number> = { critical: 0, warning: 1, healthy: 2, ungraded: 3 };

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

function captionOf(scenario: Scenario, split: Split) {
  if (split.mode === 'empty') return 'Waiting for the latest result';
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
}: {
  category: string;
  scenarios: Scenario[];
}) {
  const [query, setQuery] = useState('');
  const counts = useMemo(() => tallyBands(scenarios), [scenarios]);
  const highest = worstBand(counts);
  const checks = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return scenarios
      .filter((scenario) => {
        if (!needle) return true;
        const hay = `${scenario.name || ''} ${scenario.description || ''} ${scenario.status_row || ''} ${scenario.lob || ''}`.toLowerCase();
        return hay.includes(needle);
      })
      .slice()
      .sort((a, b) => RANK[gradeScenario(a)] - RANK[gradeScenario(b)] || (a.name || '').localeCompare(b.name || ''));
  }, [scenarios, query]);
  const mix = (['critical', 'warning', 'healthy', 'ungraded'] as HealthBand[]).filter((band) => counts[band] > 0);

  const openCheck = (id: string) => {
    const node = document.getElementById(`scenario-widget-${id}`);
    if (!node) return;
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    node.classList.add('scenario-widget-focus');
    window.setTimeout(() => node.classList.remove('scenario-widget-focus'), 2500);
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
        <div className="hidden grid-cols-[minmax(0,1.15fr)_92px_minmax(160px,1fr)_minmax(120px,0.7fr)] gap-3 border-b border-slate-100 px-4 py-2 text-[10px] font-semibold uppercase tracking-wide text-slate-400 md:grid">
          <div>Check</div>
          <div>Severity</div>
          <div>Health distribution</div>
          <div className="text-right">Records</div>
        </div>
        {checks.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-slate-500">No checks match this filter.</div>
        ) : (
          <div>
            {checks.map((scenario) => {
              const band = gradeScenario(scenario);
              const split = splitOf(scenario);
              const detail = (scenario.description || '').trim() || [scenario.status_row, scenario.lob].filter(Boolean).join(' · ');
              return (
                <button
                  key={scenario.id}
                  type="button"
                  onClick={() => openCheck(scenario.id)}
                  className="grid w-full grid-cols-1 items-center gap-2 border-b border-slate-100 px-4 py-2.5 text-left last:border-b-0 hover:bg-slate-50 md:grid-cols-[minmax(0,1.15fr)_92px_minmax(160px,1fr)_minmax(120px,0.7fr)] md:gap-3"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-slate-900">{scenario.name}</span>
                    {detail ? <span className="block truncate text-[11px] text-slate-500">{detail}</span> : null}
                  </span>
                  <span className={`w-fit rounded-full border px-2 py-0.5 text-[11px] font-semibold ${BAND_BADGE[band]}`}>
                    {BAND_LABEL[band]}
                  </span>
                  <DistributionBar split={split} />
                  <span className="text-xs text-slate-500 md:text-right">{captionOf(scenario, split)}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

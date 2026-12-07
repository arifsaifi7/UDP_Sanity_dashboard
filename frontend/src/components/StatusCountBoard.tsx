import { useMemo, useState, type ReactNode } from 'react';
import { Table2 } from 'lucide-react';
import type { Scenario } from '../lib/types';
import { cellThresholdLevel, type ThresholdLevel } from '../lib/thresholdEvaluation';
import RecordsWindow from './RecordsWindow';

/**
 * Sanity tab: how many orders sit in each status, LOB by LOB.
 * Reads the rows each LOB check already returns (LOB, ACTION_NAME, STATUS, TOTAL_COUNT)
 * and lays them out as COMPLETED / Soft Success / Failed / Initiated columns.
 * Cells turn amber or red from the check's own column-threshold rules.
 */

const LOB_ORDER = ['BLACK', 'MOBILITY', 'TELEMEDIA'];
const ACTION_ORDER = ['UNBARRING', 'RESUMPTION'];

const STATUS_COLUMNS = [
  { key: 'completed', label: 'COMPLETED', dot: '#059669' },
  { key: 'soft success', label: 'Soft Success', dot: '#0ea5e9' },
  { key: 'failed', label: 'Failed', dot: '#e11d48' },
  { key: 'initiated', label: 'Initiated', dot: '#d97706' },
] as const;

type Counts = Record<string, number>;

interface ActionRow {
  action: string;
  counts: Counts;
}

interface LobBlock {
  scenario: Scenario;
  lob: string;
  actions: ActionRow[];
  totals: Counts;
  hasRows: boolean;
  level: ThresholdLevel;
  fetchedAt?: string;
}

function readField(row: Record<string, unknown>, name: string): unknown {
  if (row[name] !== undefined) return row[name];
  const key = Object.keys(row).find((item) => item.toUpperCase() === name);
  return key ? row[key] : undefined;
}

function countOf(row: Record<string, unknown>): number {
  const named = Number(readField(row, 'TOTAL_COUNT'));
  if (Number.isFinite(named)) return named;
  for (const key of Object.keys(row)) {
    const value = row[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return 0;
}

function statusKey(raw: unknown): string {
  const text = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return STATUS_COLUMNS.some((column) => column.key === text) ? text : 'other';
}

function lobName(scenario: Scenario, rows: Array<Record<string, unknown>>): string {
  const fromRow = String(readField(rows[0] || {}, 'LOB') ?? '').trim();
  return (fromRow || scenario.lob || scenario.name || '').toUpperCase();
}

function rank(list: string[], value: string) {
  const index = list.indexOf(value);
  return index === -1 ? list.length : index;
}

function worst(a: ThresholdLevel, b: ThresholdLevel): ThresholdLevel {
  const order: Record<ThresholdLevel, number> = { ok: 0, warning: 1, critical: 2 };
  return order[b] > order[a] ? b : a;
}

function levelOf(scenario: Scenario, statusLabel: string, value: number): ThresholdLevel {
  const rules = scenario.table_config?.columnThresholds || [];
  if (!rules.length) return 'ok';
  return cellThresholdLevel('TOTAL_COUNT', value, { STATUS: statusLabel, TOTAL_COUNT: value }, rules);
}

function buildBlock(scenario: Scenario): LobBlock {
  const rows = (scenario.snapshot?.rows || []) as Array<Record<string, unknown>>;
  const byAction = new Map<string, Counts>();
  rows.forEach((row) => {
    const action = String(readField(row, 'ACTION_NAME') ?? '').trim().toUpperCase() || 'OTHER';
    const key = statusKey(readField(row, 'STATUS'));
    const counts = byAction.get(action) || {};
    counts[key] = (counts[key] || 0) + countOf(row);
    byAction.set(action, counts);
  });
  const actions = Array.from(byAction.entries())
    .map(([action, counts]) => ({ action, counts }))
    .sort((a, b) => rank(ACTION_ORDER, a.action) - rank(ACTION_ORDER, b.action) || a.action.localeCompare(b.action));
  const totals: Counts = {};
  actions.forEach((item) =>
    Object.entries(item.counts).forEach(([key, value]) => {
      totals[key] = (totals[key] || 0) + value;
    })
  );
  let level: ThresholdLevel = 'ok';
  [...actions.map((item) => item.counts), totals].forEach((counts) =>
    STATUS_COLUMNS.forEach((column) => {
      level = worst(level, levelOf(scenario, column.label, counts[column.key] || 0));
    })
  );
  return {
    scenario,
    lob: lobName(scenario, rows),
    actions,
    totals,
    hasRows: rows.length > 0,
    level,
    fetchedAt: scenario.snapshot?.fetchedAt,
  };
}

function titleCase(value: string) {
  return value.charAt(0) + value.slice(1).toLowerCase();
}

function format(value: number) {
  return value.toLocaleString('en-IN');
}

const CELL_CLASS: Record<ThresholdLevel, string> = {
  critical: 'bg-rose-100 font-bold text-rose-700',
  warning: 'bg-amber-100 font-bold text-amber-800',
  ok: '',
};

const BADGE_CLASS: Record<ThresholdLevel | 'none', string> = {
  critical: 'border-rose-200 bg-rose-50 text-rose-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  none: 'border-slate-200 bg-slate-50 text-slate-500',
};

const BADGE_TEXT: Record<ThresholdLevel | 'none', string> = {
  critical: 'Critical',
  warning: 'Warning',
  ok: 'Healthy',
  none: 'Waiting',
};

export default function StatusCountBoard({
  category,
  scenarios,
  connectionId,
}: {
  category: string;
  scenarios: Scenario[];
  connectionId?: string | null;
}) {
  const [records, setRecords] = useState<Scenario | null>(null);
  const blocks = useMemo(
    () => scenarios.map(buildBlock).sort((a, b) => rank(LOB_ORDER, a.lob) - rank(LOB_ORDER, b.lob) || a.lob.localeCompare(b.lob)),
    [scenarios]
  );
  const showOther = blocks.some((block) => (block.totals.other || 0) > 0);
  const latest = blocks.map((block) => block.fetchedAt).filter(Boolean).sort().pop();
  const columnCount = STATUS_COLUMNS.length + (showOther ? 1 : 0) + 2;

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
        <div>
          <div className="text-sm font-semibold text-slate-900">{category}</div>
          <div className="text-xs text-slate-500">Today&apos;s UNBARRING and RESUMPTION orders, counted by status for each LOB</div>
        </div>
        {latest ? (
          <div className="text-[11px] text-slate-400">
            As of {new Date(latest).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </div>
        ) : null}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-sm">
          <thead>
            <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <th className="px-4 py-2 text-left">LOB / Action</th>
              {STATUS_COLUMNS.map((column) => (
                <th key={column.key} className="px-3 py-2 text-right">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full" style={{ background: column.dot }} />
                    {column.label}
                  </span>
                </th>
              ))}
              {showOther ? <th className="px-3 py-2 text-right">Other</th> : null}
              <th className="px-4 py-2 text-right">Total</th>
            </tr>
          </thead>
          <tbody>
            {blocks.map((block) => {
              const badge: ThresholdLevel | 'none' = block.hasRows ? block.level : 'none';
              const rowTotal = (counts: Counts) => Object.values(counts).reduce((sum, value) => sum + value, 0);
              return (
                <FragmentRows
                  key={block.scenario.id}
                  head={
                    <tr className="border-t border-slate-200 bg-slate-100/70">
                      <td colSpan={columnCount} className="px-4 py-2">
                        <div className="flex flex-wrap items-center gap-3">
                          <span className="text-sm font-bold text-slate-900">{block.lob}</span>
                          <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${BADGE_CLASS[badge]}`}>
                            {BADGE_TEXT[badge]}
                          </span>
                          {block.hasRows ? (
                            <span className="text-xs text-slate-500">{format(rowTotal(block.totals))} orders today</span>
                          ) : (
                            <span className="text-xs text-slate-400">Waiting for the latest result</span>
                          )}
                          {String(block.scenario.detail_query || '').trim() ? (
                            <button
                              type="button"
                              className="ml-auto inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-slate-900"
                              onClick={() => setRecords(block.scenario)}
                            >
                              <Table2 size={12} /> Rows
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  }
                >
                  {block.actions.map((item) => (
                    <tr key={item.action} className="border-t border-slate-100">
                      <td className="px-4 py-1.5 pl-8 text-slate-700">{titleCase(item.action)}</td>
                      {STATUS_COLUMNS.map((column) => {
                        const value = item.counts[column.key] || 0;
                        const level = levelOf(block.scenario, column.label, value);
                        return (
                          <td key={column.key} className={`px-3 py-1.5 text-right tabular-nums ${CELL_CLASS[level]} ${value === 0 && level === 'ok' ? 'text-slate-300' : ''}`}>
                            {format(value)}
                          </td>
                        );
                      })}
                      {showOther ? <td className="px-3 py-1.5 text-right tabular-nums text-slate-600">{format(item.counts.other || 0)}</td> : null}
                      <td className="px-4 py-1.5 text-right font-semibold tabular-nums text-slate-800">{format(rowTotal(item.counts))}</td>
                    </tr>
                  ))}
                  {block.hasRows ? (
                    <tr className="border-t border-slate-200 bg-slate-50/60 font-semibold">
                      <td className="px-4 py-1.5 pl-8 text-slate-900">All {block.lob}</td>
                      {STATUS_COLUMNS.map((column) => {
                        const value = block.totals[column.key] || 0;
                        const level = levelOf(block.scenario, column.label, value);
                        return (
                          <td key={column.key} className={`px-3 py-1.5 text-right tabular-nums ${CELL_CLASS[level]}`}>
                            {format(value)}
                          </td>
                        );
                      })}
                      {showOther ? <td className="px-3 py-1.5 text-right tabular-nums">{format(block.totals.other || 0)}</td> : null}
                      <td className="px-4 py-1.5 text-right tabular-nums text-slate-900">{format(rowTotal(block.totals))}</td>
                    </tr>
                  ) : null}
                </FragmentRows>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="border-t border-slate-100 px-4 py-2 text-[11px] text-slate-400">
        Amber and red cells come from the alert rules on each LOB check (Settings → Query Scenarios).
      </div>
      {records ? <RecordsWindow scenario={records} connectionId={connectionId} onClose={() => setRecords(null)} /> : null}
    </div>
  );
}

function FragmentRows({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <>
      {head}
      {children}
    </>
  );
}

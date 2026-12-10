import { useEffect, useRef, useState } from 'react';
import type { Scenario } from '../lib/types';

/**
 * Sanity health distribution: one continuous rounded capsule per check, split into
 * COMPLETED | Soft Success | Failed | Initiated, each segment as wide as its count.
 *
 * The counts come straight from the check's own query result. The query returns one
 * row with the columns COMPLETED, SOFT_SUCCESS, FAILED and INITIATED (0 when none).
 * Total is always the sum of those four.
 */

export type StatusKey = 'completed' | 'softSuccess' | 'failed' | 'initiated';

export interface StatusPart {
  key: StatusKey;
  label: string;
  value: number;
  color: string;
  textColor: string;
}

export interface StatusSegments {
  parts: StatusPart[];
  total: number;
  initiated: number;
}

const STATUS_DEFS: Array<{ key: StatusKey; label: string; columns: string[]; color: string; textColor: string }> = [
  { key: 'completed', label: 'COMPLETED', columns: ['COMPLETED'], color: '#10B981', textColor: '#FFFFFF' },
  { key: 'softSuccess', label: 'Soft Success', columns: ['SOFT_SUCCESS', 'SOFT SUCCESS', 'SOFTSUCCESS'], color: '#10B981', textColor: '#FFFFFF' },
  { key: 'failed', label: 'Failed', columns: ['FAILED'], color: '#EF4444', textColor: '#FFFFFF' },
  { key: 'initiated', label: 'Initiated', columns: ['INITIATED'], color: '#FACC15', textColor: '#000000' },
];

// Darker shade of each status colour, used for the small labels printed outside the bar.
const OUTSIDE_COLOR: Record<StatusKey, string> = {
  completed: '#047857',
  softSuccess: '#047857',
  failed: '#B91C1C',
  initiated: '#A16207',
};

function readColumn(row: Record<string, unknown>, names: string[]): unknown {
  const keys = Object.keys(row);
  for (const name of names) {
    const hit = keys.find((key) => key.toUpperCase() === name);
    if (hit) return row[hit];
  }
  return undefined;
}

/** Status counts for a check, or null when the check is not a status-count check (or has no result yet). */
export function statusSegments(scenario: Scenario): StatusSegments | null {
  const row = (scenario.snapshot?.rows || [])[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  const raw = STATUS_DEFS.map((def) => readColumn(row, def.columns));
  if (raw.every((value) => value === undefined)) return null;
  const parts = STATUS_DEFS.map((def, index) => {
    const amount = Number(raw[index]);
    return {
      key: def.key,
      label: def.label,
      value: Number.isFinite(amount) && amount > 0 ? amount : 0,
      color: def.color,
      textColor: def.textColor,
    };
  });
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const initiated = parts.find((part) => part.key === 'initiated')?.value || 0;
  return { parts, total, initiated };
}

export function formatCount(value: number) {
  return value.toLocaleString('en-IN');
}

/** Same capsule as a NOC check, built from counts that are already split out. */
export function segmentsFromCounts(counts: Record<StatusKey, number>): StatusSegments {
  const parts = STATUS_DEFS.map((def) => {
    const amount = Number(counts[def.key]);
    return {
      key: def.key,
      label: def.label,
      value: Number.isFinite(amount) && amount > 0 ? amount : 0,
      color: def.color,
      textColor: def.textColor,
    };
  });
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const initiated = parts.find((part) => part.key === 'initiated')?.value || 0;
  return { parts, total, initiated };
}

/**
 * Ids of checks whose INITIATED count went up on the latest refresh.
 * The set is rebuilt on every refresh, so a count blinks for one refresh cycle
 * and stops unless it grows again.
 */
export function useInitiatedBlink(scenarios: Scenario[]): Set<string> {
  const seen = useRef<Record<string, { initiated: number; stamp: string }>>({});
  const [blinking, setBlinking] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const updates: Record<string, boolean> = {};
    scenarios.forEach((scenario) => {
      const data = statusSegments(scenario);
      if (!data) return;
      const stamp = scenario.snapshot?.fetchedAt || '';
      const before = seen.current[scenario.id];
      seen.current[scenario.id] = { initiated: data.initiated, stamp };
      if (!before) return;
      if (before.stamp === stamp && before.initiated === data.initiated) return;
      updates[scenario.id] = data.initiated > before.initiated;
    });
    if (!Object.keys(updates).length) return;
    setBlinking((current) => {
      const next = new Set(current);
      Object.entries(updates).forEach(([id, on]) => {
        if (on) next.add(id);
        else next.delete(id);
      });
      return next;
    });
  }, [scenarios]);

  return blinking;
}

/** Kept for callers that still show a legend row; the Sanity board itself does not use it. */
export function StatusLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-slate-100 px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
      {STATUS_DEFS.map((def) => (
        <span key={def.key} className="inline-flex items-center gap-1.5">
          <span className="h-3 w-5 rounded-full" style={{ background: def.color }} />
          {def.label}
        </span>
      ))}
    </div>
  );
}

export function StatusSegmentBar({
  data,
  blink,
  onOpen,
}: {
  data: StatusSegments;
  blink: boolean;
  onOpen: (label: string) => void;
}) {
  const { parts, total } = data;
  const title = parts.map((part) => `${part.label} ${formatCount(part.value)}`).join(' · ');
  const visible = parts.filter((part) => part.value > 0);
  // A segment shows its number inside only when it is wide enough to hold it.
  const fits = (part: StatusPart) => part.value > 0 && part.value / total >= 0.03 + 0.016 * formatCount(part.value).length;
  // Everything else (tiny or zero) is printed just below the bar so no count is ever hidden.
  const outside = total === 0 ? [] : parts.filter((part) => !fits(part));
  const blinkClass = (part: StatusPart) => (part.key === 'initiated' && blink ? 'animate-countBlink' : '');

  return (
    <div className="relative min-w-0" title={title}>
      <div className="flex h-5 w-full overflow-hidden rounded-full bg-slate-200">
        {total === 0 ? (
          <div className="flex flex-1 items-center justify-center text-sm font-bold text-slate-500">0</div>
        ) : (
          visible.map((part, index) => (
            <button
              key={part.key}
              type="button"
              title={`${part.label}: ${formatCount(part.value)}`}
              className="flex items-center justify-center text-[13px] font-bold leading-none"
              style={{
                flex: `${part.value} 1 0%`,
                minWidth: 6,
                background: part.color,
                color: part.textColor,
                borderLeft: index > 0 ? '2px solid #FFFFFF' : undefined,
              }}
              onClick={() => onOpen(part.label)}
            >
              {fits(part) ? <span className={blinkClass(part)}>{formatCount(part.value)}</span> : null}
            </button>
          ))
        )}
      </div>
      {outside.length ? (
        <div className="absolute right-0 top-full mt-0.5 flex gap-2 whitespace-nowrap text-[10.5px] font-semibold leading-none">
          {outside.map((part) => (
            <span key={part.key} style={{ color: OUTSIDE_COLOR[part.key] }} className={blinkClass(part)}>
              {part.label} {formatCount(part.value)}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

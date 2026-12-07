import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../lib/api';
import { scheduleQuery } from '../lib/queryQueue';
import type { Scenario } from '../lib/types';
import RecordsWindow from './RecordsWindow';
import { BAND_BADGE, BAND_LABEL, gradeScenario } from './CategoryVisibility';
import { StatusSegmentBar, formatCount, statusSegments, useInitiatedBlink } from './StatusSegmentBar';

/**
 * Sanity tab: one row per check (CHECK | HEALTH DISTRIBUTION | TOTAL), each with a single
 * rounded capsule split into COMPLETED / Soft Success / Failed / Initiated.
 *
 * Every check is re-run every 60 seconds (and again as soon as the browser tab comes back
 * to the front), so the capsules always show current database counts without a page reload.
 */

const REFRESH_MS = 60000;

const CHECK_ORDER = [
  'UNBARRING - BLACK',
  'RESUMPTION - BLACK',
  'UNBARRING - MOBILITY',
  'RESUMPTION - MOBILITY',
  'UNBARRING - TELEMEDIA',
  'RESUMPTION - TELEMEDIA',
];

const norm = (value: string) => value.toUpperCase().replace(/\s+/g, ' ').trim();

type Rows = Array<Record<string, unknown>>;
type Live = { rows: Rows; graphRows: Rows; error: string; fetchedAt?: string };
type RunBody = {
  ok?: boolean;
  partial?: boolean;
  pending?: boolean;
  stale?: boolean;
  error?: string;
  rows?: Rows;
  graphRows?: Rows;
  fetchedAt?: string;
};

function clock(value?: string | number | Date) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export default function SanityBoard({ scenarios, connectionId }: { scenarios: Scenario[]; connectionId?: string | null }) {
  const [live, setLive] = useState<Record<string, Live>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [records, setRecords] = useState<{ scenario: Scenario; slice: string } | null>(null);
  const scenarioKey = scenarios.map((scenario) => scenario.id).join('\n');
  const listRef = useRef<Scenario[]>(scenarios);
  listRef.current = scenarios;

  const painted = useMemo(() => {
    const merged = scenarios.map((scenario) => {
      const extra = live[scenario.id];
      if (!extra) return scenario;
      const previous = scenario.snapshot;
      return {
        ...scenario,
        snapshot: {
          rows: extra.rows.length ? extra.rows : previous?.rows || [],
          graphRows: extra.graphRows.length ? extra.graphRows : previous?.graphRows || [],
          kpiLeft: previous?.kpiLeft,
          kpiRight: previous?.kpiRight,
          fetchedAt: extra.fetchedAt || previous?.fetchedAt,
          connectionName: previous?.connectionName,
        },
      };
    });
    const rank = (scenario: Scenario) => {
      const at = CHECK_ORDER.indexOf(norm(scenario.name || ''));
      return at === -1 ? CHECK_ORDER.length : at;
    };
    return merged.slice().sort((a, b) => rank(a) - rank(b) || (a.name || '').localeCompare(b.name || ''));
  }, [scenarios, live]);

  const blinking = useInitiatedBlink(painted);

  useEffect(() => {
    let stop = false;
    let running = false;
    let lastStart = 0;

    const apply = (id: string, body: RunBody) => {
      if (stop || !body) return 'wait' as const;
      if (body.ok === false) {
        // Keep the counts already on screen; only record the error.
        setLive((current) => ({
          ...current,
          [id]: { rows: current[id]?.rows || [], graphRows: current[id]?.graphRows || [], error: body.error || 'Query failed', fetchedAt: current[id]?.fetchedAt },
        }));
        return 'done' as const;
      }
      const rows = Array.isArray(body.rows) ? body.rows : [];
      const graphRows = Array.isArray(body.graphRows) ? body.graphRows : [];
      if (rows.length || graphRows.length || body.fetchedAt) {
        setLive((current) => ({ ...current, [id]: { rows, graphRows, error: '', fetchedAt: body.fetchedAt } }));
      }
      if (body.fetchedAt && !body.pending && !body.stale && !body.partial) return 'done' as const;
      return 'wait' as const;
    };

    const tick = async () => {
      const list = listRef.current.filter((scenario) => scenario.id);
      if (running || stop || !list.length) return;
      running = true;
      lastStart = Date.now();
      setRefreshing(true);
      const waiting = new Set(list.map((scenario) => scenario.id));
      const base = new URLSearchParams();
      if (connectionId) base.set('conn', connectionId);
      try {
        await Promise.all(
          list.map((scenario) =>
            scheduleQuery(async () => {
              if (stop) return;
              try {
                const query = base.toString();
                const first = await api.post(`/scenarios/${scenario.id}/run${query ? `?${query}` : ''}`, undefined, { timeout: 20000 });
                if (apply(scenario.id, first.data) === 'done') waiting.delete(scenario.id);
              } catch (error: unknown) {
                apply(scenario.id, { ok: false, error: error instanceof Error ? error.message : 'Query failed' });
                waiting.delete(scenario.id);
              }
            })
          )
        );
        const watch = new URLSearchParams(base);
        watch.set('watch', '1');
        for (let attempt = 0; attempt < 40 && waiting.size && !stop; attempt += 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 2000));
          if (stop) return;
          await Promise.all(
            Array.from(waiting).map((id) =>
              scheduleQuery(async () => {
                if (stop || !waiting.has(id)) return;
                try {
                  const next = await api.post(`/scenarios/${id}/run?${watch}`, undefined, { timeout: 8000 });
                  if (apply(id, next.data) === 'done') waiting.delete(id);
                } catch {
                  /* try again on the next poll */
                }
              })
            )
          );
        }
        if (!stop) setUpdatedAt(new Date());
      } finally {
        running = false;
        if (!stop) setRefreshing(false);
      }
    };

    tick();
    // Poll every minute. Browsers slow timers in background tabs, so also catch up the moment the tab is visible again.
    const timer = window.setInterval(tick, REFRESH_MS);
    const catchUp = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastStart >= REFRESH_MS - 2000) tick();
    };
    document.addEventListener('visibilitychange', catchUp);
    window.addEventListener('focus', catchUp);
    return () => {
      stop = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', catchUp);
      window.removeEventListener('focus', catchUp);
    };
  }, [scenarioKey, connectionId]);

  const openRecords = (scenario: Scenario, slice = '') => {
    if (!String(scenario.detail_query || '').trim()) {
      toast.error('No records query is saved for this check.');
      return;
    }
    setRecords({ scenario, slice });
  };

  const COLS = 'grid grid-cols-[minmax(0,30fr)_minmax(0,57fr)_minmax(0,13fr)] items-center gap-4';

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-2.5 text-[11px] text-slate-500">
        <span className="font-semibold uppercase tracking-wide">Sanity</span>
        <span className="inline-flex items-center gap-2">
          {refreshing ? <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" /> : null}
          Auto-refresh every 60 s{updatedAt ? ` · updated ${clock(updatedAt)}` : ''}
        </span>
      </div>
      <div className={`${COLS} border-b border-slate-100 px-5 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400`}>
        <div>Check</div>
        <div>Health distribution</div>
        <div className="text-center">Total</div>
      </div>
      {painted.length === 0 ? (
        <div className="px-5 py-8 text-center text-sm text-slate-500">No Sanity checks are configured.</div>
      ) : (
        painted.map((scenario) => {
          const data = statusSegments(scenario);
          // Any Failed order makes the check Critical (same rule the migration saves as the check's threshold).
          const graded = gradeScenario(scenario);
          const failed = data?.parts.find((part) => part.key === 'failed')?.value || 0;
          const band = failed > 0 ? 'critical' : graded;
          const error = live[scenario.id]?.error;
          return (
            <div key={scenario.id} className={`${COLS} border-b border-slate-100 px-5 py-4 last:border-b-0`}>
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <button
                  type="button"
                  className="truncate text-left text-[13px] font-extrabold uppercase tracking-tight text-slate-900 hover:underline"
                  onClick={() => openRecords(scenario)}
                >
                  {scenario.name}
                </button>
                <span className={`rounded-full border px-1.5 py-px text-[10px] font-semibold ${BAND_BADGE[band]}`}>{BAND_LABEL[band]}</span>
              </div>
              <div>
                {data ? (
                  <StatusSegmentBar data={data} blink={blinking.has(scenario.id)} onOpen={(label) => openRecords(scenario, label)} />
                ) : (
                  <div className="flex h-7 items-center rounded-full bg-slate-100 px-4 text-xs text-slate-500">
                    {error ? 'Could not load - retrying' : 'Loading...'}
                  </div>
                )}
              </div>
              <div className="text-center text-base font-medium text-slate-900">{data ? formatCount(data.total) : '-'}</div>
            </div>
          );
        })
      )}
      {records ? (
        <RecordsWindow scenario={records.scenario} connectionId={connectionId} slice={records.slice} onClose={() => setRecords(null)} />
      ) : null}
    </div>
  );
}

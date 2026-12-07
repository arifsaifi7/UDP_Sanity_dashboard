import { useEffect, useRef, useState } from 'react';
import Modal from '../Modal';
import api from '../../lib/api';
import type { ClearanceRun } from '../../lib/types';

const STATUS_COLOR: Record<string, string> = {
  queued: 'bg-blue-100 text-blue-800',
  running: 'bg-blue-100 text-blue-800',
  success: 'bg-emerald-100 text-emerald-800',
  partial: 'bg-amber-100 text-amber-800',
  failed: 'bg-red-100 text-red-800',
};

export default function RunLogModal({
  jobId,
  runId,
  onClose,
}: {
  jobId: string;
  runId: string;
  onClose: () => void;
}) {
  const [run, setRun] = useState<ClearanceRun | null>(null);
  const logRef = useRef<HTMLPreElement>(null);
  const stickBottom = useRef(true);

  const fetchRun = async () => {
    try {
      const { data } = await api.get<ClearanceRun>(
        `/clearance-jobs/runs/${runId}`
      );
      setRun(data);
    } catch {}
  };

  useEffect(() => {
    fetchRun();
    const t = setInterval(() => {
      if (run && run.status !== 'running' && run.status !== 'queued') return;
      fetchRun();
    }, 1500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, run?.status]);

  useEffect(() => {
    if (stickBottom.current && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [run?.log]);

  const handleScroll = (e: React.UIEvent<HTMLPreElement>) => {
    const el = e.currentTarget;
    stickBottom.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Run log — ${runId.slice(0, 8)}…`}
      width="max-w-5xl"
    >
      {!run ? (
        <div className="p-6 text-center text-slate-400 text-sm">Loading…</div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`rounded-full px-2 py-0.5 font-semibold ${
                STATUS_COLOR[run.status] || 'bg-slate-100 text-slate-700'
              }`}
            >
              {run.status}
            </span>
            <span className="text-slate-500">
              triggered by <b>{run.triggered_by || '—'}</b>
            </span>
            <span className="text-slate-500">
              started {formatTs(run.started_at)}
            </span>
            {run.finished_at && (
              <span className="text-slate-500">
                finished {formatTs(run.finished_at)}
              </span>
            )}
          </div>

          <div className="grid grid-cols-5 gap-2">
            <Stat label="Total" value={run.rows_total ?? 0} tone="slate" />
            <Stat
              label="Processed"
              value={run.rows_processed ?? 0}
              tone="blue"
            />
            <Stat
              label="Success"
              value={run.rows_success ?? 0}
              tone="emerald"
            />
            <Stat label="Failed" value={run.rows_failed ?? 0} tone="red" />
            <Stat
              label="Skipped"
              value={run.rows_skipped ?? 0}
              tone="amber"
            />
          </div>

          {run.error && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2">
              <b>Fatal:</b> {run.error}
            </div>
          )}

          <pre
            ref={logRef}
            onScroll={handleScroll}
            className="bg-slate-950 text-slate-100 rounded-lg p-3 text-[11px] font-mono h-[420px] overflow-auto whitespace-pre-wrap"
          >
            {run.log || '(no log yet)'}
          </pre>
          {(run.status === 'running' || run.status === 'queued') && (
            <div className="text-[11px] text-slate-500">
              Auto-refreshing every 1.5s…
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: 'slate' | 'blue' | 'emerald' | 'red' | 'amber';
}) {
  const toneCls = {
    slate: 'bg-slate-100 text-slate-700',
    blue: 'bg-blue-100 text-blue-800',
    emerald: 'bg-emerald-100 text-emerald-800',
    red: 'bg-red-100 text-red-800',
    amber: 'bg-amber-100 text-amber-800',
  }[tone];
  return (
    <div className={`rounded-md px-3 py-2 ${toneCls}`}>
      <div className="text-[10px] uppercase tracking-wider opacity-70">
        {label}
      </div>
      <div className="text-lg font-bold">{value}</div>
    </div>
  );
}

function formatTs(ts?: string) {
  if (!ts) return '';
  const text = String(ts).trim();
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text);
  const normalized = hasZone ? text : `${text.replace(' ', 'T')}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return text;
  return date.toLocaleString();
}

import { useEffect, useState } from 'react';
import Modal from '../Modal';
import api from '../../lib/api';
import type { ClearanceJob, ClearanceRun } from '../../lib/types';

const STATUS_COLOR: Record<string, string> = {
  running: 'bg-blue-100 text-blue-800',
  success: 'bg-emerald-100 text-emerald-800',
  partial: 'bg-amber-100 text-amber-800',
  failed: 'bg-red-100 text-red-800',
};

export default function RunHistoryModal({
  job,
  onClose,
  onOpenRun,
}: {
  job: ClearanceJob;
  onClose: () => void;
  onOpenRun: (runId: string) => void;
}) {
  const [runs, setRuns] = useState<ClearanceRun[]>([]);

  useEffect(() => {
    api
      .get<ClearanceRun[]>(`/clearance-jobs/${job.id}/runs`)
      .then((r) => setRuns(r.data))
      .catch(() => {});
  }, [job.id]);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Run history — ${job.name}`}
      width="max-w-4xl"
    >
      {runs.length === 0 ? (
        <div className="p-6 text-center text-slate-400 text-sm">
          No runs yet.
        </div>
      ) : (
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider">
            <tr>
              <th className="text-left px-2 py-2 font-semibold">Started</th>
              <th className="text-left px-2 py-2 font-semibold">Finished</th>
              <th className="text-left px-2 py-2 font-semibold">Trigger</th>
              <th className="text-left px-2 py-2 font-semibold">Status</th>
              <th className="text-right px-2 py-2 font-semibold">Total</th>
              <th className="text-right px-2 py-2 font-semibold">OK</th>
              <th className="text-right px-2 py-2 font-semibold">Fail</th>
              <th className="text-right px-2 py-2 font-semibold">Skip</th>
              <th className="px-2 py-2"></th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr
                key={r.id}
                className="border-t border-slate-100 hover:bg-slate-50/60"
              >
                <td className="px-2 py-1.5 text-slate-700">
                  {fmt(r.started_at)}
                </td>
                <td className="px-2 py-1.5 text-slate-700">
                  {fmt(r.finished_at)}
                </td>
                <td className="px-2 py-1.5 text-slate-600">
                  {r.triggered_by || '—'}
                </td>
                <td className="px-2 py-1.5">
                  <span
                    className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      STATUS_COLOR[r.status] ||
                      'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {r.status}
                  </span>
                </td>
                <td className="px-2 py-1.5 text-right">{r.rows_total ?? 0}</td>
                <td className="px-2 py-1.5 text-right text-emerald-700">
                  {r.rows_success ?? 0}
                </td>
                <td className="px-2 py-1.5 text-right text-red-700">
                  {r.rows_failed ?? 0}
                </td>
                <td className="px-2 py-1.5 text-right text-amber-700">
                  {r.rows_skipped ?? 0}
                </td>
                <td className="px-2 py-1.5 text-right">
                  <button
                    className="btn-secondary !py-1 !px-2 !text-[11px]"
                    onClick={() => onOpenRun(r.id)}
                  >
                    View log
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}

function fmt(ts?: string) {
  if (!ts) return '—';
  try {
    return new Date(ts.replace(' ', 'T') + 'Z').toLocaleString();
  } catch {
    return ts;
  }
}

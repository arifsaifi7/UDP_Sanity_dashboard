import { History as HistoryIcon } from 'lucide-react';

export default function History() {
  return (
    <div className="max-w-[1600px] mx-auto">
      <div className="mb-4">
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <HistoryIcon size={14} /> Records
        </div>
        <h1 className="text-2xl font-bold text-slate-800">History</h1>
      </div>
      <div className="card p-6 text-sm text-slate-500">
        Historical runs and audit logs will appear here once wired to your persistence layer.
      </div>
    </div>
  );
}

import { Archive as ArchiveIcon } from 'lucide-react';

export default function Archive() {
  return (
    <div className="max-w-[1600px] mx-auto">
      <div className="mb-4">
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <ArchiveIcon size={14} /> Archived
        </div>
        <h1 className="text-2xl font-bold text-slate-800">Archive</h1>
      </div>
      <div className="card p-6 text-sm text-slate-500">
        Archived scenarios, past reports, and retired configurations will be listed here.
      </div>
    </div>
  );
}

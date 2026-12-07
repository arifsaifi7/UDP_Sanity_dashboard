import { Activity } from 'lucide-react';
import SolaceQueueDirectory from '../components/SolaceQueueDirectory';

export default function SolaceHealth() {
  return (
    <div className="flex flex-col h-full min-h-[420px] gap-3">
      <div>
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <Activity size={14} /> Broker
        </div>
        <h1 className="text-2xl font-bold text-slate-800 leading-tight">Solace Health</h1>
      </div>
      <SolaceQueueDirectory />
    </div>
  );
}

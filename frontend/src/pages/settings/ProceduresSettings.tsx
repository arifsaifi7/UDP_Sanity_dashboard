import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Database, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import api from '../../lib/api';
import { displayValue } from '../../lib/istTime';
import Modal from '../../components/Modal';

interface ProcedureItem {
  id: string;
  name: string;
  body: string;
  timeout_sec?: number | null;
  enabled?: number | boolean | null;
  updated_at?: string;
}

const empty: Partial<ProcedureItem> = {
  name: '',
  body: 'BEGIN FX2UDP_PROFILE_REPUSH_PROC (:order_id); END;',
  timeout_sec: 60,
  enabled: 1,
};

function isOn(value: ProcedureItem['enabled']) {
  return value === undefined || value === null || value === 1 || value === true;
}

export default function ProceduresSettings() {
  const [items, setItems] = useState<ProcedureItem[]>([]);
  const [form, setForm] = useState<Partial<ProcedureItem> | null>(null);

  const load = async () => {
    const { data } = await api.get<ProcedureItem[]>('/settings/procedures');
    setItems(data);
  };
  useEffect(() => {
    load().catch((e) => toast.error(e.response?.data?.error || e.message));
  }, []);

  const save = async () => {
    if (!form?.name?.trim() || !form?.body?.trim()) {
      toast.error('Name and body are required');
      return;
    }
    const payload = {
      ...form,
      name: form.name.trim(),
      body: form.body.trim(),
      timeout_sec: Math.max(5, Math.min(600, Number(form.timeout_sec) || 60)),
      enabled: isOn(form.enabled),
    };
    if (form.id) await api.put(`/settings/procedures/${form.id}`, payload);
    else await api.post('/settings/procedures', payload);
    toast.success('Saved');
    setForm(null);
    load();
  };

  const toggle = async (item: ProcedureItem) => {
    await api.put(`/settings/procedures/${item.id}`, { enabled: !isOn(item.enabled) });
    load();
  };

  return (
    <div className="card p-5">
      <div className="flex items-center justify-between mb-2 gap-3">
        <div>
          <div className="section-title flex items-center gap-2">
            <Database size={18} /> Stored Procedures
          </div>
          <p className="text-xs text-slate-500 mt-1 max-w-3xl">
            Each entry runs once per id as <span className="font-mono">BEGIN &lt;proc&gt;(:order_id); END;</span> on the
            Transaction repush database. Use <span className="font-mono">:order_id</span> for the loaded id. Text
            placeholders such as <span className="font-mono">{'{LOB}'}</span>, <span className="font-mono">{'{ACTION}'}</span> and{' '}
            <span className="font-mono">{'{STEP_NAME}'}</span> are substituted before the call.
          </p>
        </div>
        <button className="btn-primary shrink-0" onClick={() => setForm({ ...empty })}>
          <Plus size={14} /> New Procedure
        </button>
      </div>
      <table className="data">
        <thead>
          <tr>
            <th>Name</th>
            <th>Body</th>
            <th>Timeout</th>
            <th>Updated</th>
            <th>Status</th>
            <th className="text-right pr-3">Actions</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 && (
            <tr>
              <td colSpan={6} className="text-center text-slate-400 py-6">No procedures yet.</td>
            </tr>
          )}
          {items.map((item) => (
            <tr key={item.id}>
              <td className="font-mono text-xs font-semibold">{item.name}</td>
              <td className="font-mono text-xs max-w-md truncate" title={item.body}>{item.body}</td>
              <td>{item.timeout_sec || 60}s</td>
              <td className="text-xs text-slate-500">{item.updated_at ? displayValue(item.updated_at) : '—'}</td>
              <td>
                <button
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${isOn(item.enabled) ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}
                  onClick={() => toggle(item)}
                >
                  {isOn(item.enabled) ? 'ENABLED' : 'DISABLED'}
                </button>
              </td>
              <td className="text-right whitespace-nowrap">
                <button className="btn-secondary" onClick={() => setForm(item)}><Pencil size={12} /> Edit</button>
                <button
                  className="btn-danger ml-1"
                  onClick={async () => {
                    if (!confirm('Delete this procedure?')) return;
                    await api.delete(`/settings/procedures/${item.id}`);
                    load();
                  }}
                >
                  <Trash2 size={12} /> Delete
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <Modal open={!!form} onClose={() => setForm(null)} title={form?.id ? 'Edit Procedure' : 'New Procedure'}>
        {form && (
          <div className="grid grid-cols-6 gap-3">
            <div className="col-span-4">
              <label className="label">Name</label>
              <input className="input font-mono" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="col-span-2">
              <label className="label">Timeout (seconds)</label>
              <input
                className="input"
                type="number"
                min={5}
                max={600}
                value={form.timeout_sec ?? 60}
                onChange={(e) => setForm({ ...form, timeout_sec: Number(e.target.value) })}
              />
            </div>
            <div className="col-span-6">
              <label className="label">Body</label>
              <textarea
                className="input font-mono text-xs"
                rows={5}
                value={form.body || ''}
                onChange={(e) => setForm({ ...form, body: e.target.value })}
              />
            </div>
            <label className="col-span-6 flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={isOn(form.enabled)}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked ? 1 : 0 })}
              />
              Enabled
            </label>
            <div className="col-span-6 flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button className="btn-ghost" onClick={() => setForm(null)}>Cancel</button>
              <button className="btn-primary" onClick={save}><Save size={14} /> Save</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

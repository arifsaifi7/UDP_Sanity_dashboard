import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Copy, Globe2, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import api from '../../lib/api';
import Modal from '../../components/Modal';
import CurlImporter from '../../components/clearance/CurlImporter';

interface CurlItem {
  id: string;
  name: string;
  method: string;
  url: string;
  headers?: string | null;
  body?: string | null;
  description?: string | null;
  scenario_id?: string | null;
  enabled?: number | boolean | null;
  updated_at?: string;
}

interface ScenarioOpt {
  id: string;
  name: string;
  category?: string;
}

const empty: Partial<CurlItem> = { name: '', method: 'POST', url: '', enabled: 1 };

function isOn(value: CurlItem['enabled']) {
  return value === undefined || value === null || value === 1 || value === true;
}

export default function CurlSettings() {
  const [items, setItems] = useState<CurlItem[]>([]);
  const [scenarios, setScenarios] = useState<ScenarioOpt[]>([]);
  const [form, setForm] = useState<Partial<CurlItem> | null>(null);
  const [curlOpen, setCurlOpen] = useState(false);

  const load = async () => {
    const [curls, scen] = await Promise.all([
      api.get<CurlItem[]>('/settings/curls'),
      api.get<ScenarioOpt[]>('/repush/scenarios'),
    ]);
    setItems(curls.data);
    setScenarios(scen.data);
  };
  useEffect(() => {
    load().catch((e) => toast.error(e.response?.data?.error || e.message));
  }, []);

  const scenarioName = (id?: string | null) => scenarios.find((s) => s.id === id)?.name || '—';

  const save = async () => {
    if (!form?.name || !form?.url) {
      toast.error('Name and URL required');
      return;
    }
    const payload = { ...form, enabled: isOn(form.enabled) };
    if (form.id) await api.put(`/settings/curls/${form.id}`, payload);
    else await api.post('/settings/curls', payload);
    toast.success('Saved');
    setForm(null);
    load();
  };

  const toggle = async (item: CurlItem) => {
    await api.put(`/settings/curls/${item.id}`, { enabled: !isOn(item.enabled) });
    load();
  };

  return (
    <div className="card p-5">
      <div className="flex items-center justify-between mb-2 gap-3">
        <div>
          <div className="section-title flex items-center gap-2">
            <Globe2 size={18} /> Curl Endpoints
          </div>
          <p className="text-xs text-slate-500 mt-1 max-w-3xl">
            One endpoint per flow. Use {'{order_id}'} and column placeholders from the attached query
            scenario, such as {'{BILLABLE_ACCOUNT_ID}'}, inside the URL, body and header values.
          </p>
        </div>
        <div className="flex gap-2">
          <button className="btn-secondary" onClick={() => { setForm(empty); setCurlOpen(true); }}>
            Import from cURL
          </button>
          <button className="btn-primary" onClick={() => setForm({ ...empty })}>
            <Plus size={14} /> New Endpoint
          </button>
        </div>
      </div>

      <table className="data">
        <thead>
          <tr>
            <th>Flow</th>
            <th>Method</th>
            <th>URL</th>
            <th>Scenario</th>
            <th>Updated</th>
            <th>Status</th>
            <th className="text-right pr-3">Actions</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 && (
            <tr>
              <td colSpan={7} className="text-center text-slate-400 py-6">No endpoints yet.</td>
            </tr>
          )}
          {items.map((item) => (
            <tr key={item.id}>
              <td className="font-semibold text-slate-800">{item.name}</td>
              <td><span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100">{item.method}</span></td>
              <td className="font-mono text-xs text-slate-500 break-all max-w-[360px]">{item.url}</td>
              <td className="text-xs">{scenarioName(item.scenario_id)}</td>
              <td className="text-xs text-slate-400 whitespace-nowrap">
                {item.updated_at ? String(item.updated_at).replace('T', ' ').slice(0, 19) : ''}
              </td>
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
                <button className="btn-secondary ml-1" onClick={async () => { await api.post(`/settings/curls/${item.id}/duplicate`); toast.success('Duplicated'); load(); }}><Copy size={12} /> Duplicate</button>
                <button className="btn-danger ml-1" onClick={async () => { if (!confirm('Delete this endpoint?')) return; await api.delete(`/settings/curls/${item.id}`); load(); }}><Trash2 size={12} /> Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <Modal open={!!form && !curlOpen} onClose={() => setForm(null)} title={form?.id ? 'Edit Endpoint' : 'New Endpoint'} width="max-w-3xl">
        {form && !curlOpen && (
          <div className="grid grid-cols-6 gap-3">
            <div className="col-span-4">
              <label className="label">Flow name</label>
              <input className="input" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="col-span-2">
              <label className="label">Method</label>
              <select className="input" value={form.method || 'POST'} onChange={(e) => setForm({ ...form, method: e.target.value })}>
                {['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].map((method) => <option key={method}>{method}</option>)}
              </select>
            </div>
            <div className="col-span-6">
              <label className="label">URL</label>
              <input className="input font-mono text-xs" value={form.url || ''} onChange={(e) => setForm({ ...form, url: e.target.value })} />
            </div>
            <div className="col-span-6">
              <label className="label">Query Repush scenario</label>
              <select className="input" value={form.scenario_id || ''} onChange={(e) => setForm({ ...form, scenario_id: e.target.value || null })}>
                <option value="">— none —</option>
                {scenarios.map((scenario) => (
                  <option key={scenario.id} value={scenario.id}>{scenario.name}</option>
                ))}
              </select>
            </div>
            <div className="col-span-6">
              <label className="label">Headers (JSON)</label>
              <textarea className="input font-mono text-xs" rows={3} value={form.headers || ''} onChange={(e) => setForm({ ...form, headers: e.target.value })} />
            </div>
            <div className="col-span-6">
              <label className="label">Body</label>
              <textarea className="input font-mono text-xs" rows={4} value={form.body || ''} onChange={(e) => setForm({ ...form, body: e.target.value })} />
            </div>
            <div className="col-span-6 flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button className="btn-secondary" onClick={() => setCurlOpen(true)}>Import from cURL</button>
              <button className="btn-ghost" onClick={() => setForm(null)}>Cancel</button>
              <button className="btn-primary" onClick={save}><Save size={14} /> Save</button>
            </div>
          </div>
        )}
      </Modal>
      <CurlImporter
        open={curlOpen}
        onClose={() => setCurlOpen(false)}
        onApply={(imp) => {
          setForm((current) => ({
            ...(current || empty),
            method: imp.method,
            url: imp.url,
            headers: JSON.stringify(imp.headers, null, 2),
            body: imp.body,
          }));
          setCurlOpen(false);
        }}
      />
    </div>
  );
}

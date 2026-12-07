import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Pencil, Play, Plus, Save, Trash2 } from 'lucide-react';
import api from '../../lib/api';
import { displayValue } from '../../lib/istTime';
import Modal from '../../components/Modal';

interface RepushScenario {
  id: string;
  name: string;
  description?: string;
  sql: string;
  bind_names?: string;
  binds: string[];
  updated_at?: string;
}

interface TestResult {
  columns: string[];
  rows: Record<string, string>[];
  total: number;
}

function bindNames(sql: string) {
  const names: string[] = [];
  const seen = new Set<string>();
  const stripped = sql.replace(/'([^']|'')*'/g, "''");
  const re = /:([A-Za-z_][A-Za-z0-9_]*)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stripped))) {
    const key = match[1].toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(match[1]);
  }
  return names;
}

const empty = { name: '', description: '', sql: '' };

export default function QueryRepushSettings() {
  const [items, setItems] = useState<RepushScenario[]>([]);
  const [form, setForm] = useState<Partial<RepushScenario> | null>(null);
  const [bindsTouched, setBindsTouched] = useState(false);
  const [testing, setTesting] = useState<RepushScenario | null>(null);
  const [bindValues, setBindValues] = useState<Record<string, string>>({});
  const [result, setResult] = useState<TestResult | null>(null);
  const [running, setRunning] = useState(false);

  const load = async () => {
    const r = await api.get<RepushScenario[]>('/repush/scenarios');
    setItems(r.data);
  };
  useEffect(() => {
    load().catch((e) => toast.error(e.response?.data?.error || e.message));
  }, []);

  const save = async () => {
    if (!form?.name?.trim() || !form?.sql?.trim()) {
      toast.error('Name and SQL are required');
      return;
    }
    if (form.id) await api.put(`/repush/scenarios/${form.id}`, form);
    else await api.post('/repush/scenarios', form);
    toast.success('Saved');
    setForm(null);
    load();
  };

  const openTest = (item: RepushScenario) => {
    const values: Record<string, string> = {};
    item.binds.forEach((name) => {
      values[name] = '';
    });
    setBindValues(values);
    setResult(null);
    setTesting(item);
  };

  const runTest = async () => {
    if (!testing) return;
    setRunning(true);
    try {
      const { data } = await api.post<TestResult>(
        '/repush/scenarios/test',
        {
          sql: testing.sql,
          binds: bindValues,
        },
        { timeout: 60000 }
      );
      setResult(data);
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="card p-5">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div>
          <div className="section-title">Query Repush</div>
          <p className="text-xs text-slate-500 mt-1 max-w-3xl">
            Each scenario is a named SQL query for Transaction repush. Bind variables use Oracle named-bind
            syntax, such as <code>:order_id</code>. When you attach a scenario to a curl endpoint, the query
            runs per order and the returned columns become placeholders, such as {'{BILLABLE_ACCOUNT_ID}'}.
          </p>
        </div>
        <button className="btn-primary" onClick={() => { setBindsTouched(false); setForm(empty); }}>
          <Plus size={14} /> New Scenario
        </button>
      </div>

      <table className="data">
        <thead>
          <tr>
            <th>Name</th>
            <th>Description</th>
            <th>Bind vars</th>
            <th>Updated</th>
            <th className="text-right pr-3">Actions</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 && (
            <tr>
              <td colSpan={5} className="text-center text-slate-400 py-6">No repush queries yet.</td>
            </tr>
          )}
          {items.map((item) => (
            <tr key={item.id}>
              <td className="font-semibold text-slate-800">{item.name}</td>
              <td className="text-slate-500">{item.description || '—'}</td>
              <td>
                <div className="flex flex-wrap gap-1">
                  {item.binds.length === 0 && <span className="text-slate-400">—</span>}
                  {item.binds.map((name) => (
                    <span key={name} className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                      {name}
                    </span>
                  ))}
                </div>
              </td>
              <td className="text-xs text-slate-400 whitespace-nowrap">
                {item.updated_at ? String(item.updated_at).replace('T', ' ').slice(0, 19) : ''}
              </td>
              <td className="text-right whitespace-nowrap">
                <button className="btn-secondary" onClick={() => { setBindsTouched(!!item.bind_names); setForm({ ...item, bind_names: item.bind_names || item.binds.join(', ') }); }}><Pencil size={12} /> Edit</button>
                <button className="btn-secondary ml-1" onClick={() => openTest(item)}><Play size={12} /> Test</button>
                <button
                  className="btn-danger ml-1"
                  onClick={async () => {
                    if (!confirm(`Delete "${item.name}"?`)) return;
                    await api.delete(`/repush/scenarios/${item.id}`);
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

      <Modal open={!!form} onClose={() => setForm(null)} title={form?.id ? `Edit Scenario — ${form.name || ''}` : 'New Scenario'} width="max-w-3xl">
        {form && (
          <div className="space-y-3">
            <div>
              <label className="label">Name</label>
              <input className="input" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div>
              <label className="label">Description</label>
              <input className="input" value={form.description || ''} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
            <div>
              <label className="label">SQL (use any bind name: :order_id, :DPD_ID, :CUSTOMER_ID, :limit, ...)</label>
              <textarea
                className="input font-mono text-xs min-h-[220px]"
                value={form.sql || ''}
                onChange={(e) => {
                  const sql = e.target.value;
                  setForm({
                    ...form,
                    sql,
                    bind_names: bindsTouched ? form.bind_names : bindNames(sql).join(', '),
                  });
                }}
              />
            </div>
            <div>
              <label className="label">Bind variable names (comma-separated; the first one receives the order id)</label>
              <input
                className="input font-mono"
                placeholder="BILLABLE_ACCOUNT_ID"
                value={form.bind_names || ''}
                onChange={(e) => {
                  setBindsTouched(true);
                  setForm({ ...form, bind_names: e.target.value });
                }}
              />
            </div>
            <div className="flex items-center gap-2 pt-2">
              <button className="btn-primary" onClick={save}><Save size={14} /> Save</button>
              <button
                className="btn-secondary"
                onClick={() => {
                  const names = (form.bind_names || '')
                    .split(',')
                    .map((name) => name.trim().replace(/^:/, ''))
                    .filter(Boolean);
                  openTest({
                    id: form.id || 'draft',
                    name: form.name || 'Scenario',
                    description: form.description,
                    sql: form.sql || '',
                    bind_names: names.join(', '),
                    binds: names.length ? names : bindNames(form.sql || ''),
                  });
                }}
              >
                <Play size={14} /> Test Run
              </button>
              <button className="btn-secondary" onClick={() => setForm(null)}>Cancel</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!testing} onClose={() => setTesting(null)} title={testing ? `Test · ${testing.name}` : 'Test'} width="max-w-4xl">
        {testing && (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">
              The first bind receives the order id during a real repush. Enter sample values to run this query once on the active database.
            </p>
            {testing.binds.length === 0 ? (
              <div className="text-sm text-slate-500">This query has no bind variables.</div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                {testing.binds.map((name) => (
                  <div key={name}>
                    <label className="label">:{name}</label>
                    <input
                      className="input"
                      value={bindValues[name] || ''}
                      onChange={(e) => setBindValues({ ...bindValues, [name]: e.target.value })}
                    />
                  </div>
                ))}
              </div>
            )}
            <button className="btn-primary" disabled={running} onClick={runTest}>
              <Play size={14} /> {running ? 'Running…' : 'Run test'}
            </button>
            {result && (
              <div>
                <div className="text-xs text-slate-500 mb-2">{result.total} row{result.total === 1 ? '' : 's'}. Showing the first {result.rows.length}.</div>
                {result.columns.length === 0 ? (
                  <div className="text-sm text-slate-400">No rows returned.</div>
                ) : (
                  <div className="overflow-auto max-h-64">
                    <table className="data">
                      <thead>
                        <tr>
                          {result.columns.map((col) => <th key={col}>{col}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {result.rows.map((row, index) => (
                          <tr key={index}>
                            {result.columns.map((col) => <td key={col} className="font-mono text-xs">{row[col] == null ? '' : displayValue(row[col])}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

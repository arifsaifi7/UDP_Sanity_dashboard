import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { CheckCircle2, Database, Loader2, Pencil, Plus, Trash2, XCircle, Zap } from 'lucide-react';
import api, { requestError } from '../../lib/api';
import LoadNotice from '../../components/LoadNotice';
import type { DbConnection } from '../../lib/types';
import Modal from '../../components/Modal';
import { useConnections } from '../../context/ConnectionContext';

interface FormState {
  id?: string;
  name: string;
  host: string;
  port: number;
  service_name: string;
  username: string;
  password: string;
}

const empty: FormState = {
  name: '',
  host: '',
  port: 1521,
  service_name: '',
  username: '',
  password: '',
};

export default function OracleSettings() {
  const { reload: reloadConnections } = useConnections();
  const [items, setItems] = useState<DbConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const r = await api.get<DbConnection[]>('/connections');
      setItems(r.data);
    } catch (e: any) {
      setLoadError(requestError(e, 'Could not load databases'));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  const save = async () => {
    if (!form) return;
    if (!form.name || !form.host || !form.service_name || !form.username || !form.password) {
      toast.error('All fields are required');
      return;
    }
    try {
      if (form.id) await api.put(`/connections/${form.id}`, form);
      else await api.post('/connections', form);
      toast.success('Saved');
      setForm(null);
      await load();
      await reloadConnections();
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Save failed');
    }
  };

  const del = async (id: string) => {
    if (!confirm('Delete this connection?')) return;
    await api.delete(`/connections/${id}`);
    toast.success('Deleted');
    await load();
    await reloadConnections();
  };

  const activate = async (id: string) => {
    await api.post(`/connections/${id}/activate`);
    toast.success('Set active');
    await load();
    await reloadConnections();
  };

  const test = async (row?: DbConnection) => {
    setTesting(row?.id || 'form');
    try {
      const r = row
        ? await api.post(`/connections/${row.id}/test`, undefined, { timeout: 35000 })
        : await api.post('/connections/test', form, { timeout: 35000 });
      if (r.data.ok) {
        toast.success(`Connected in ${r.data.elapsedMs}ms`);
      } else {
        toast.error(r.data.error || 'Failed');
      }
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Test failed');
    } finally {
      setTesting(null);
    }
  };

  return (
    <div className="space-y-4">
    <div className="card p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="section-title flex items-center gap-2">
            <Database size={18} /> Oracle Databases
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Add as many DB connections as you need (e.g. <code>dev</code>, <code>uat</code>,{' '}
            <code>prod</code>). Mark one as <b>Active</b>: query scenarios & bulk fetch run against
            the active one. Switch the active DB any time from the header selector or the table below.
          </div>
        </div>
        <button className="btn-primary" onClick={() => setForm(empty)}>
          <Plus size={14} /> Add Database
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="data">
          <thead>
            <tr>
              <th>Status</th>
              <th>Name</th>
              <th>Host:Port / Service</th>
              <th>Username</th>
              <th>Updated</th>
              <th className="text-right pr-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {(loading || loadError) && (
              <tr>
                <td colSpan={6}>
                  <LoadNotice loading={loading} error={loadError} onRetry={load} />
                </td>
              </tr>
            )}
            {!loading && !loadError && items.length === 0 && (
              <tr>
                <td colSpan={6} className="text-center text-slate-400 py-8">
                  No connections yet.
                </td>
              </tr>
            )}
            {items.map((c) => (
              <tr key={c.id}>
                <td>
                  {c.is_active ? (
                    <span className="status-active">Active</span>
                  ) : (
                    <span className="text-slate-300">—</span>
                  )}
                </td>
                <td className="font-semibold text-slate-800">{c.name}</td>
                <td className="text-slate-500 font-mono text-[12px]">
                  {c.host}:{c.port}/{c.service_name}
                </td>
                <td>{c.username}</td>
                <td className="text-slate-400 text-xs">
                  {c.updated_at ? new Date(c.updated_at).toISOString() : ''}
                </td>
                <td className="text-right">
                  <div className="inline-flex items-center gap-1">
                    {!c.is_active && (
                      <button className="btn-secondary" onClick={() => activate(c.id)}>
                        Set Active
                      </button>
                    )}
                    <button className="btn-secondary" onClick={() => test(c)} disabled={testing === c.id}>
                      {testing === c.id ? <Loader2 size={12} className="animate-spin" /> : <Zap size={12} />}
                      Test
                    </button>
                    <button
                      className="btn-secondary"
                      onClick={() =>
                        setForm({
                          id: c.id,
                          name: c.name,
                          host: c.host,
                          port: c.port,
                          service_name: c.service_name,
                          username: c.username,
                          password: '',
                        })
                      }
                    >
                      <Pencil size={12} /> Edit
                    </button>
                    <button className="btn-danger" onClick={() => del(c.id)}>
                      <Trash2 size={12} /> Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal open={!!form} onClose={() => setForm(null)} title={form?.id ? 'Edit Connection' : 'Add Database'}>
        {form && (
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className="label">Name</label>
              <input
                className="input"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. UDP_RPT"
              />
            </div>
            <div>
              <label className="label">Host</label>
              <input
                className="input"
                value={form.host}
                onChange={(e) => setForm({ ...form, host: e.target.value })}
                placeholder="scan-hostname"
              />
            </div>
            <div>
              <label className="label">Port</label>
              <input
                className="input"
                type="number"
                value={form.port}
                onChange={(e) => setForm({ ...form, port: Number(e.target.value) })}
              />
            </div>
            <div>
              <label className="label">Service Name</label>
              <input
                className="input"
                value={form.service_name}
                onChange={(e) => setForm({ ...form, service_name: e.target.value })}
                placeholder="UDPRPT"
              />
            </div>
            <div>
              <label className="label">Username</label>
              <input
                className="input"
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                placeholder="udp_dnc"
              />
            </div>
            <div className="col-span-2">
              <label className="label">
                Password{form.id ? ' (leave blank to keep existing)' : ''}
              </label>
              <input
                className="input"
                type="password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
              />
            </div>
            <div className="col-span-2 flex items-center justify-between pt-3 border-t border-slate-100 mt-2">
              <button className="btn-secondary" onClick={() => test()} disabled={testing === 'form'}>
                {testing === 'form' ? (
                  <>
                    <Loader2 size={12} className="animate-spin" /> Testing
                  </>
                ) : (
                  <>
                    <Zap size={12} /> Test Connection
                  </>
                )}
              </button>
              <div className="flex items-center gap-2">
                <button className="btn-ghost" onClick={() => setForm(null)}>
                  Cancel
                </button>
                <button className="btn-primary" onClick={save}>
                  <CheckCircle2 size={14} /> Save
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
    <SolacePortalCard />
    <SolaceQueuesCard />
    </div>
  );
}

function SolacePortalCard() {
  const [form, setForm] = useState({ url: '', username: '', password: '' });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = () => {
    setLoading(true);
    setLoadError('');
    api
      .get<{ url: string; username: string; password: string }>('/settings/solace')
      .then((response) => setForm(response.data))
      .catch((err) => setLoadError(requestError(err, 'Could not load Solace settings')))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const save = async () => {
    if (!form.url || !form.username || !form.password) {
      toast.error('URL, username, and password are required');
      return;
    }
    setSaving(true);
    try {
      const response = await api.put('/settings/solace', form);
      setForm(response.data);
      toast.success('Solace portal saved');
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card p-5">
      <div className="section-title">Solace portal</div>
      <div className="text-xs text-slate-500 mt-1 mb-4">
        Login used by Solace Health. Change the password here when the portal password changes.
      </div>
      {loading || loadError ? (
        <LoadNotice loading={loading} error={loadError} onRetry={load} />
      ) : (
        <div className="grid grid-cols-2 gap-3 max-w-3xl">
          <div className="col-span-2">
            <label className="label">Portal URL</label>
            <input
              className="input"
              value={form.url}
              onChange={(event) => setForm({ ...form, url: event.target.value })}
            />
          </div>
          <div>
            <label className="label">Username</label>
            <input
              className="input"
              value={form.username}
              onChange={(event) => setForm({ ...form, username: event.target.value })}
            />
          </div>
          <div>
            <label className="label">Password</label>
            <input
              className="input"
              type="password"
              value={form.password}
              onChange={(event) => setForm({ ...form, password: event.target.value })}
            />
          </div>
          <div className="col-span-2">
            <button className="btn-primary" onClick={save} disabled={saving}>
              {saving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface WatchRow {
  name: string;
  label: string;
  group: string;
  lob: string;
  tone: string;
  vpn: string;
}

function SolaceQueuesCard() {
  const [vpn, setVpn] = useState('commhubVPN');
  const [rows, setRows] = useState<WatchRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = () => {
    setLoading(true);
    setLoadError('');
    api
      .get<{ vpn: string; queues: WatchRow[] }>('/settings/solace-queues')
      .then((response) => {
        setVpn(response.data.vpn || 'commhubVPN');
        setRows(Array.isArray(response.data.queues) ? response.data.queues : []);
      })
      .catch((err) => setLoadError(requestError(err, 'Could not load monitored queues')))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const update = (index: number, patch: Partial<WatchRow>) => {
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const save = async () => {
    setSaving(true);
    try {
      const response = await api.put<{ vpn: string; queues: WatchRow[] }>('/settings/solace-queues', {
        vpn,
        queues: rows,
      });
      setVpn(response.data.vpn);
      setRows(response.data.queues);
      toast.success('Monitored queues saved');
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card p-5">
      <div className="section-title">Solace queues</div>
      <div className="text-xs text-slate-500 mt-1 mb-4">
        Solace Health reads each queue from its own Message VPN. The default below is used only when you add a queue.
      </div>
      {loading || loadError ? (
        <LoadNotice loading={loading} error={loadError} onRetry={load} />
      ) : (
        <div className="max-w-6xl">
          <label className="label">Default Message VPN for a new queue</label>
          <input className="input max-w-sm mb-3" value={vpn} onChange={(event) => setVpn(event.target.value)} />
          <div className="overflow-auto">
            <table className="w-full text-xs">
              <thead className="text-slate-400 uppercase">
                <tr>
                  <th className="text-left font-semibold py-1 pr-2">Label/LOB</th>
                  <th className="text-left font-semibold py-1 pr-2">Group</th>
                  <th className="text-left font-semibold py-1 pr-2">Queue name</th>
                  <th className="text-left font-semibold py-1 pr-2">Message VPN</th>
                  <th className="text-left font-semibold py-1 pr-2">Color</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={index} className="border-t border-slate-100">
                    <td className="py-1 pr-2">
                      <input className="input !py-1" value={row.lob || ''} onChange={(event) => update(index, { lob: event.target.value })} />
                    </td>
                    <td className="py-1 pr-2">
                      <input className="input !py-1" value={row.group} onChange={(event) => update(index, { group: event.target.value })} />
                    </td>
                    <td className="py-1 pr-2">
                      <input className="input !py-1 font-mono" value={row.name} onChange={(event) => update(index, { name: event.target.value })} />
                    </td>
                    <td className="py-1 pr-2">
                      <input className="input !py-1 font-mono" value={row.vpn || vpn} onChange={(event) => update(index, { vpn: event.target.value })} />
                    </td>
                    <td className="py-1 pr-2">
                      <select className="input !py-1" value={row.tone || ''} onChange={(event) => update(index, { tone: event.target.value })}>
                        <option value="">Plain</option>
                        <option value="lilac">Lilac</option>
                        <option value="peach">Peach</option>
                      </select>
                    </td>
                    <td className="py-1">
                      <button
                        className="btn-ghost !px-1.5 !py-1"
                        title="Remove"
                        onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-2 mt-3">
            <button
              className="btn-secondary"
              onClick={() =>
                setRows((current) => [
                  ...current,
                  {
                    name: '',
                    label: '',
                    group: current[current.length - 1]?.group || '',
                    lob: current[current.length - 1]?.lob || '',
                    tone: current[current.length - 1]?.tone || '',
                    vpn: current[current.length - 1]?.vpn || vpn,
                  },
                ])
              }
            >
              <Plus size={14} /> Add queue
            </button>
            <button className="btn-primary" onClick={save} disabled={saving}>
              {saving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

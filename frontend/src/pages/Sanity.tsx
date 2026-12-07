import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Download, Eye, Loader2, Pencil, Play, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import api from '../lib/api';
import { displayValue, formatIst } from '../lib/istTime';
import type { SanityQuery, SanityQueryArtifact, SanityRun } from '../lib/types';
import Modal from '../components/Modal';
import { useAuth } from '../context/AuthContext';
import { canChange } from '../lib/access';

const PRESETS = [15, 30, 60, 120, 240];

function when(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : formatIst(d);
}

function levelClass(level: string) {
  if (level === 'ok' || level === 'success') return 'bg-emerald-100 text-emerald-700';
  if (level === 'warning' || level === 'partial') return 'bg-amber-100 text-amber-800';
  return 'bg-red-100 text-red-700';
}

function levelText(level: string) {
  if (level === 'ok' || level === 'success') return 'OK';
  if (level === 'warning') return 'WARNING';
  if (level === 'critical') return 'CRITICAL';
  if (level === 'partial') return 'PARTIAL';
  if (level === 'failed') return 'FAILED';
  return level.toUpperCase();
}

function usesMins(sql: string) {
  return /:mins\b/i.test(sql || '');
}

async function downloadPdf(run: { id: string; started_at?: string }) {
  const r = await api.get(`/sanity/runs/${run.id}/pdf`, { responseType: 'blob', timeout: 120000 });
  const url = URL.createObjectURL(r.data);
  const a = document.createElement('a');
  const stamp = (run.started_at || run.id).slice(0, 19).replace(/[:T]/g, '-');
  a.href = url;
  a.download = `udp-sanity-${stamp}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function Sanity() {
  const { user } = useAuth();
  const admin = canChange(user, 'sanity');
  const [queries, setQueries] = useState<SanityQuery[]>([]);
  const [minutes, setMinutes] = useState(30);
  const [custom, setCustom] = useState('');
  const [runs, setRuns] = useState<SanityRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<SanityRun | null>(null);
  const [draft, setDraft] = useState<{ id?: string; name: string; sql: string } | null>(null);

  const loadHistory = async () => {
    const { data } = await api.get<SanityRun[]>('/sanity/runs');
    setRuns(data);
  };

  useEffect(() => {
    let cancel = false;
    (async () => {
      try {
        const [list, history] = await Promise.all([
          api.get<{ queries: SanityQuery[]; minutes: number }>('/sanity/queries'),
          api.get<SanityRun[]>('/sanity/runs'),
        ]);
        if (cancel) return;
        setQueries(list.data.queries || []);
        setMinutes(list.data.minutes || 30);
        setRuns(history.data);
      } catch (e: any) {
        if (!cancel) toast.error(e.response?.data?.error || e.message);
      } finally {
        if (!cancel) setLoading(false);
      }
    })();
    return () => {
      cancel = true;
    };
  }, []);

  const checked = queries.filter((q) => q.enabled);

  const chooseMinutes = async (value: number) => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < 1 || n > 10080) {
      toast.error('Enter a window between 1 and 10080 minutes');
      return;
    }
    setMinutes(n);
    setCustom(PRESETS.includes(n) ? '' : String(n));
    try {
      await api.put('/sanity/window', { minutes: n });
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    }
  };

  const toggle = async (query: SanityQuery) => {
    const enabled = !query.enabled;
    setQueries((prev) => prev.map((q) => (q.id === query.id ? { ...q, enabled } : q)));
    try {
      await api.put(`/sanity/queries/${query.id}`, { enabled });
    } catch (e: any) {
      setQueries((prev) => prev.map((q) => (q.id === query.id ? { ...q, enabled: query.enabled } : q)));
      toast.error(e.response?.data?.error || e.message);
    }
  };

  const setAll = async (enabled: boolean) => {
    const previous = queries;
    setQueries((prev) => prev.map((q) => ({ ...q, enabled })));
    try {
      await Promise.all(previous.map((q) => api.put(`/sanity/queries/${q.id}`, { enabled })));
    } catch (e: any) {
      setQueries(previous);
      toast.error(e.response?.data?.error || e.message);
    }
  };

  const saveQuery = async () => {
    if (!draft) return;
    const name = draft.name.trim();
    const sql = draft.sql.trim();
    if (!name || !sql) {
      toast.error('Name and SQL are required');
      return;
    }
    setSaving(true);
    try {
      if (draft.id) {
        const { data } = await api.put<SanityQuery>(`/sanity/queries/${draft.id}`, { name, sql });
        setQueries((prev) => prev.map((q) => (q.id === data.id ? data : q)));
        toast.success('Query updated');
      } else {
        const { data } = await api.post<SanityQuery>('/sanity/queries', { name, sql });
        setQueries((prev) => [...prev, data]);
        toast.success('Query added');
      }
      setDraft(null);
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    } finally {
      setSaving(false);
    }
  };

  const removeQuery = async (query: SanityQuery) => {
    if (!confirm(`Delete query "${query.name}"?`)) return;
    try {
      await api.delete(`/sanity/queries/${query.id}`);
      setQueries((prev) => prev.filter((q) => q.id !== query.id));
      if (draft?.id === query.id) setDraft(null);
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    }
  };

  const runSanity = async () => {
    if (!checked.length) {
      toast.error('Check at least one sanity query');
      return;
    }
    setRunning(true);
    const tId = toast.loading(`Running ${checked.length} queries for the last ${minutes} min…`);
    try {
      const { data } = await api.post<SanityRun>('/sanity/run', {
        queryIds: checked.map((q) => q.id),
        minutes,
      });
      toast.success(
        `Last ${minutes} min finished — ${data.ok_count} OK, ${data.fail_count} failed`,
        { id: tId }
      );
      setOpen(data);
      await loadHistory();
      await downloadPdf(data);
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message, { id: tId });
    } finally {
      setRunning(false);
    }
  };

  const viewRun = async (id: string) => {
    try {
      const { data } = await api.get<SanityRun>(`/sanity/runs/${id}`);
      setOpen(data);
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    }
  };

  const removeRun = async (id: string) => {
    if (!confirm('Delete this sanity run from history?')) return;
    try {
      await api.delete(`/sanity/runs/${id}`);
      if (open?.id === id) setOpen(null);
      await loadHistory();
    } catch (e: any) {
      toast.error(e.response?.data?.error || e.message);
    }
  };

  return (
    <div className="max-w-[1600px] mx-auto">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <ShieldCheck size={14} /> Checks
          </div>
          <h1 className="text-2xl font-bold text-slate-800">SANITY</h1>
          <p className="text-xs text-slate-500 mt-1 max-w-2xl">
            Add the instant sanity SQL here, check the ones to run, and pick a time window. That
            window is passed into every checked query as <code>:mins</code>.
          </p>
        </div>
        {admin ? (
        <button className="btn-primary" disabled={running || loading} onClick={runSanity}>
          {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
          {running ? 'Running…' : `Run sanity (${checked.length})`}
        </button>
        ) : null}
      </div>

      {admin ? <div className="card p-4 mb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-semibold text-slate-800">Time window</div>
            <p className="text-xs text-slate-500 mt-0.5">
              Use <code>:mins</code> in the SQL. Example:{' '}
              <code>SYSDATE - NUMTODSINTERVAL(:mins, 'MINUTE')</code>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {PRESETS.map((n) => (
              <button
                key={n}
                type="button"
                className={minutes === n ? 'btn-primary' : 'btn-secondary'}
                onClick={() => chooseMinutes(n)}
              >
                {n} min
              </button>
            ))}
            <input
              className="input w-24"
              type="number"
              min={1}
              max={10080}
              placeholder="Custom"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') chooseMinutes(Number(custom));
              }}
            />
            <button type="button" className="btn-secondary" onClick={() => chooseMinutes(Number(custom))}>
              Set
            </button>
          </div>
        </div>
      </div> : null}

      {admin ? <div className="card p-4 mb-4">
        <div className="flex items-center justify-between gap-3 mb-3">
          <div className="font-semibold text-slate-800">Sanity queries</div>
          <div className="flex items-center gap-2">
            <button type="button" className="btn-ghost" onClick={() => setAll(true)}>
              All
            </button>
            <button type="button" className="btn-ghost" onClick={() => setAll(false)}>
              None
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setDraft({ name: '', sql: '' })}
            >
              <Plus size={14} /> Add query
            </button>
          </div>
        </div>

        {draft && (
          <div className="mb-4 rounded-xl border border-slate-200 p-3 space-y-2">
            <input
              className="input"
              placeholder="Query name"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
            <textarea
              className="input font-mono text-xs min-h-[140px]"
              placeholder={"SELECT ...\nWHERE event_time >= SYSDATE - NUMTODSINTERVAL(:mins, 'MINUTE')"}
              value={draft.sql}
              onChange={(e) => setDraft({ ...draft, sql: e.target.value })}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500">
                {usesMins(draft.sql)
                  ? `:mins will be ${minutes} on the next run.`
                  : 'This SQL has no :mins, so the time buttons will not change it.'}
              </span>
              <div className="flex gap-2">
                <button type="button" className="btn-ghost" onClick={() => setDraft(null)}>
                  Cancel
                </button>
                <button type="button" className="btn-primary" disabled={saving} onClick={saveQuery}>
                  {draft.id ? 'Save query' : 'Add query'}
                </button>
              </div>
            </div>
          </div>
        )}

        {loading ? (
          <div className="text-sm text-slate-400">Loading queries…</div>
        ) : queries.length === 0 ? (
          <div className="text-sm text-slate-400">
            No sanity queries yet. Click <b>Add query</b> and paste the SQL for this check.
          </div>
        ) : (
          <div className="space-y-1">
            {queries.map((query) => (
              <div key={query.id} className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-50">
                <input type="checkbox" checked={query.enabled} onChange={() => toggle(query)} />
                <button
                  type="button"
                  className="text-left text-sm text-slate-800 truncate"
                  onClick={() => toggle(query)}
                >
                  {query.name}
                </button>
                <span
                  className={`text-[11px] px-2 py-0.5 rounded-full ${
                    usesMins(query.sql) ? 'bg-sky-100 text-sky-700' : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {usesMins(query.sql) ? `:mins = ${minutes}` : 'no :mins'}
                </span>
                <div className="ml-auto flex items-center gap-1">
                  <button
                    type="button"
                    className="btn-ghost"
                    title="Edit"
                    onClick={() => setDraft({ id: query.id, name: query.name, sql: query.sql })}
                  >
                    <Pencil size={14} />
                  </button>
                  <button type="button" className="btn-ghost" title="Delete" onClick={() => removeQuery(query)}>
                    <Trash2 size={14} className="text-red-500" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div> : null}

      <div className="card p-0 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 font-semibold text-slate-800">History</div>
        {runs.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            No sanity runs yet. Check the queries, pick a time window, and click Run sanity.
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500 text-xs uppercase tracking-wider">
              <tr>
                <th className="text-left px-4 py-2.5 font-semibold">When</th>
                <th className="text-left px-4 py-2.5 font-semibold">Window</th>
                <th className="text-left px-4 py-2.5 font-semibold">Status</th>
                <th className="text-left px-4 py-2.5 font-semibold">Queries</th>
                <th className="text-left px-4 py-2.5 font-semibold">Database</th>
                <th className="text-right px-4 py-2.5 font-semibold">PDF</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id} className="border-t border-slate-100">
                  <td className="px-4 py-2.5 whitespace-nowrap">{when(run.started_at)}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    {run.window_minutes ? `${run.window_minutes} min` : '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${levelClass(run.status)}`}>
                      {levelText(run.status)}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">
                    {run.query_count} · {run.ok_count} OK · {run.fail_count} failed
                  </td>
                  <td className="px-4 py-2.5">{run.connection_name}</td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center justify-end gap-1">
                      <button className="btn-ghost" title="View" onClick={() => viewRun(run.id)}>
                        <Eye size={14} />
                      </button>
                      <button
                        className="btn-ghost"
                        title="Download PDF"
                        onClick={() => downloadPdf(run).catch((e) => toast.error(e.message))}
                      >
                        <Download size={14} />
                      </button>
                      {admin ? (
                      <button className="btn-ghost" title="Delete" onClick={() => removeRun(run.id)}>
                        <Trash2 size={14} className="text-red-500" />
                      </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Modal
        open={!!open}
        onClose={() => setOpen(null)}
        title={open ? `Sanity ${when(open.started_at)}` : 'Sanity'}
        width="max-w-5xl"
      >
        {open && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm text-slate-600">
                {open.connection_name}
                {open.window_minutes ? ` · last ${open.window_minutes} min` : ''} · {open.ok_count} OK ·{' '}
                {open.fail_count} failed
              </div>
              <button className="btn-primary" onClick={() => downloadPdf(open).catch((e) => toast.error(e.message))}>
                <Download size={14} /> Download PDF
              </button>
            </div>
            {(open.summary?.queries || []).map((q) => (
              <QueryBlock key={q.scenarioId + q.name} query={q} />
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}

function QueryBlock({ query }: { query: SanityQueryArtifact }) {
  return (
    <div className="border border-slate-100 rounded-xl overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-2 bg-slate-50">
        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${levelClass(query.level)}`}>
          {levelText(query.level)}
        </span>
        <div className="font-medium text-slate-800 truncate">{query.name}</div>
        <div className="ml-auto text-[11px] text-slate-400 whitespace-nowrap">
          {query.rowCount ?? 0} rows{query.elapsedMs != null ? ` · ${query.elapsedMs} ms` : ''}
        </div>
      </div>
      {query.error && <div className="px-3 py-2 text-sm text-red-600">{query.error}</div>}
      {!query.error && query.columns && query.columns.length > 0 && (
        <div className="overflow-auto max-h-56">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-slate-500">
                {query.columns.map((col) => (
                  <th key={col} className="text-left px-2 py-1.5 font-semibold whitespace-nowrap">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(query.rows || []).map((row, i) => (
                <tr key={i} className="border-t border-slate-100">
                  {query.columns!.map((col) => (
                    <td key={col} className="px-2 py-1 whitespace-nowrap text-slate-700">
                      {row[col] == null ? '' : displayValue(row[col])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {query.truncated && (
            <div className="px-3 py-1.5 text-[11px] text-slate-400">
              Showing the first rows and columns. The PDF uses the same clip.
            </div>
          )}
        </div>
      )}
      {!query.error && (!query.columns || query.columns.length === 0) && (
        <div className="px-3 py-2 text-sm text-slate-400">No rows returned.</div>
      )}
    </div>
  );
}

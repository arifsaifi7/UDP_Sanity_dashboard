import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, History, Mail, RefreshCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../lib/api';

interface AlertRow {
  id: string;
  created_at: string;
  scenario_name: string;
  category: string;
  level: string;
  channel: string;
  status: string;
  subject: string;
  recipients: string;
  detail: string;
  value: string;
  acknowledged_by?: string | null;
  acknowledged_at?: string | null;
  resolved_at?: string | null;
}

type View = 'cards' | 'console' | 'groups';
type SortKey = 'created_at' | 'level' | 'scenario_name' | 'category' | 'status' | 'value';

function clock(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || '';
  return date.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function stamp(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: 'short',
    hour12: false,
  });
}

function openFor(value: string, until?: string | null) {
  const then = new Date(value).getTime();
  const end = until ? new Date(until).getTime() : Date.now();
  if (!Number.isFinite(then) || !Number.isFinite(end)) return '—';
  const minutes = Math.max(0, Math.floor((end - then) / 60000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hr`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'}`;
}

function toneOf(row: AlertRow) {
  const level = String(row.level || '').toLowerCase();
  if (row.resolved_at) return { label: 'Resolved', border: 'border-slate-200', badge: 'bg-slate-100 text-slate-600', dot: '#64748b' };
  if (row.status === 'failed') return { label: 'Failed', border: 'border-rose-300', badge: 'bg-rose-50 text-rose-700', dot: '#e11d48' };
  if (level === 'critical') return { label: 'Major', border: 'border-orange-300', badge: 'bg-orange-50 text-orange-800', dot: '#ea580c' };
  if (level === 'warning') return { label: 'Warning', border: 'border-amber-300', badge: 'bg-amber-50 text-amber-800', dot: '#d97706' };
  return { label: 'OK', border: 'border-emerald-300', badge: 'bg-emerald-50 text-emerald-700', dot: '#059669' };
}

function rank(level: string) {
  const text = String(level || '').toLowerCase();
  if (text === 'critical') return 0;
  if (text === 'warning') return 1;
  return 2;
}

function csvCell(value: unknown) {
  const text = String(value ?? '');
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export default function AlertHistory() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<AlertRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sending, setSending] = useState('');
  const [view, setView] = useState<View>('cards');
  const [query, setQuery] = useState('');
  const [level, setLevel] = useState('all');
  const [status, setStatus] = useState('all');
  const [sortKey, setSortKey] = useState<SortKey>('created_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const response = await api.get<AlertRow[]>('/alerts');
      setRows(Array.isArray(response.data) ? response.data : []);
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not load alert history');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!rows.some((row) => row.status === 'queued' || row.status === 'sending')) return undefined;
    const timer = setInterval(() => {
      api
        .get<AlertRow[]>('/alerts')
        .then((response) => {
          if (Array.isArray(response.data)) setRows(response.data);
        })
        .catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [rows]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = rows.filter((row) => {
      if (level !== 'all' && String(row.level || '').toLowerCase() !== level) return false;
      if (status === 'open' && (row.resolved_at || !/^(queued|sending|failed)$/i.test(row.status || ''))) return false;
      if (status === 'resolved' && !row.resolved_at) return false;
      if (status !== 'all' && status !== 'open' && status !== 'resolved' && String(row.status || '').toLowerCase() !== status) return false;
      if (!needle) return true;
      return [row.scenario_name, row.category, row.subject, row.detail, row.value, row.acknowledged_by]
        .some((part) => String(part || '').toLowerCase().includes(needle));
    });
    const copy = [...filtered];
    copy.sort((a, b) => {
      const left = sortKey === 'level' ? rank(a.level) : String(a[sortKey] || '');
      const right = sortKey === 'level' ? rank(b.level) : String(b[sortKey] || '');
      const cmp = left < right ? -1 : left > right ? 1 : 0;
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [rows, query, level, status, sortKey, sortDir]);

  const groups = useMemo(() => {
    const buckets = new Map<string, AlertRow[]>();
    shown.forEach((row) => {
      const key = `${row.category || 'General'} · ${row.scenario_name || 'Alert'}`;
      const list = buckets.get(key) || [];
      list.push(row);
      buckets.set(key, list);
    });
    return [...buckets.entries()].map(([name, members]) => {
      const ordered = [...members].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      const root = ordered.find((row) => String(row.level).toLowerCase() === 'critical') || ordered[0];
      return { name, root, members: ordered };
    });
  }, [shown]);

  const act = async (row: AlertRow, kind: 'retry' | 'email' | 'acknowledge' | 'resolve') => {
    setSending(`${kind}:${row.id}`);
    try {
      if (kind === 'retry') {
        await api.post(`/alerts/${row.id}/retry`);
        toast.success('Alert queued. The dashboard server will post it to Teams.');
      } else if (kind === 'email') {
        await api.post(`/alerts/${row.id}/email`, undefined, { timeout: 45000 });
        toast.success(`Email sent for ${row.scenario_name || 'this alert'}`);
      } else if (kind === 'acknowledge') {
        await api.post(`/alerts/${row.id}/acknowledge`);
        toast.success('Alert acknowledged');
      } else {
        await api.post(`/alerts/${row.id}/resolve`);
        toast.success('Alert resolved');
      }
      await load();
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not update the alert');
    } finally {
      setSending('');
    }
  };

  const sortBy = (key: SortKey) => {
    if (sortKey === key) setSortDir((dir) => (dir === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(key === 'created_at' ? 'desc' : 'asc');
    }
  };

  const exportCsv = () => {
    const header = ['id', 'created_at', 'level', 'scenario_name', 'category', 'status', 'value', 'acknowledged_by', 'acknowledged_at', 'resolved_at', 'detail'];
    const lines = [header.join(',')];
    shown.forEach((row) => {
      lines.push(header.map((key) => csvCell((row as unknown as Record<string, unknown>)[key])).join(','));
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'alert-history.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const headerButton = (key: SortKey, label: string) => (
    <button type="button" className="font-semibold text-slate-600 hover:text-slate-900" onClick={() => sortBy(key)}>
      {label}
      {sortKey === key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
    </button>
  );

  return (
    <div className="max-w-[1600px] mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <button className="text-sm text-slate-500 hover:text-slate-800" onClick={() => navigate('/dashboard')}>
            Dashboard
          </button>
          <h1 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
            <History size={22} /> Alert History
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Email and Teams alerts are kept here. Acknowledge and resolve stay on this server. Send Teams queues the card again.
          </p>
        </div>
        <button className="btn-secondary" onClick={load} disabled={loading}>
          <RefreshCcw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {(['cards', 'console', 'groups'] as View[]).map((item) => (
          <button
            key={item}
            type="button"
            className={`rounded-lg px-3 py-1.5 text-sm font-semibold capitalize ${view === item ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 border border-slate-200'}`}
            onClick={() => setView(item)}
          >
            {item}
          </button>
        ))}
        <input
          className="input min-w-[220px] flex-1"
          placeholder="Search check, category, or detail"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900" value={level} onChange={(event) => setLevel(event.target.value)}>
          <option value="all">All levels</option>
          <option value="critical">Critical</option>
          <option value="warning">Warning</option>
        </select>
        <select className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="all">All statuses</option>
          <option value="open">Open</option>
          <option value="resolved">Resolved</option>
          <option value="failed">Failed</option>
          <option value="queued">Queued</option>
          <option value="sent">Sent</option>
        </select>
        <button type="button" className="btn-secondary" onClick={exportCsv}>
          <Download size={14} /> Export
        </button>
      </div>

      <div className="card p-0 overflow-hidden">
        {error ? (
          <div className="p-4 text-sm text-red-700">{error}</div>
        ) : loading && rows.length === 0 ? (
          <div className="p-4 text-sm text-slate-500">Loading alert history…</div>
        ) : shown.length === 0 ? (
          <div className="p-4 text-sm text-slate-500">No alerts match this view.</div>
        ) : view === 'cards' ? (
          <div className="grid gap-3 p-3 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((row) => {
              const tone = toneOf(row);
              const teamsBusy = sending === `retry:${row.id}`;
              const emailBusy = sending === `email:${row.id}`;
              return (
                <div key={row.id} className={`rounded-xl border-2 bg-white p-3 shadow-sm ${tone.border}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold text-slate-900" title={row.scenario_name}>
                        {row.scenario_name || 'Alert'}
                      </div>
                      <div className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Impact</div>
                      <div className="text-xl font-semibold leading-none text-slate-900">{row.value || '0'}</div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Status</div>
                      <div className={`mt-1 inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold ${tone.badge}`}>
                        <span className="h-1.5 w-1.5 rounded-full" style={{ background: tone.dot }} />
                        {tone.label}
                      </div>
                      <div className="mt-2 text-[11px] text-slate-500">Open {openFor(row.created_at, row.resolved_at)}</div>
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-60"
                      disabled={teamsBusy}
                      onClick={() => act(row, 'retry')}
                    >
                      {teamsBusy ? 'Sending…' : 'Send Teams'}
                    </button>
                    <div className="text-[11px] tabular-nums text-slate-400">{clock(row.created_at)}</div>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span className="truncate" title={row.detail || row.subject}>{row.detail || row.category || row.subject || ''}</span>
                    <span className="flex shrink-0 items-center gap-2">
                      <button type="button" className="font-semibold text-slate-600 hover:text-slate-900" disabled={!!row.acknowledged_at || sending === `acknowledge:${row.id}`} onClick={() => act(row, 'acknowledge')}>
                        {row.acknowledged_by ? row.acknowledged_by : 'Acknowledge'}
                      </button>
                      <button type="button" className="font-semibold text-slate-600 hover:text-slate-900" disabled={!!row.resolved_at || sending === `resolve:${row.id}`} onClick={() => act(row, 'resolve')}>
                        {row.resolved_at ? 'Resolved' : 'Resolve'}
                      </button>
                      <button type="button" className="font-semibold text-slate-600 hover:text-slate-900 disabled:opacity-60" disabled={emailBusy} onClick={() => act(row, 'email')}>
                        <Mail size={12} className="mr-1 inline" /> {emailBusy ? 'Sending…' : 'Email'}
                      </button>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : view === 'groups' ? (
          <div className="divide-y divide-slate-100">
            {groups.map((group) => (
              <div key={group.name} className="p-3">
                <div className="text-sm font-bold text-slate-900">{group.name}</div>
                <div className="mt-1 text-[11px] text-slate-500">
                  Root {group.root.level || 'alert'} · {stamp(group.root.created_at)} · {group.members.length} related
                </div>
                <div className="mt-2 space-y-1">
                  {group.members.map((row) => (
                    <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-xs text-slate-700">
                      <span className="font-semibold">{toneOf(row).label}</span>
                      <span>Impact {row.value || '0'}</span>
                      <span>{row.status}</span>
                      <span>{stamp(row.created_at)}</span>
                      <span>{row.acknowledged_by || 'Unacknowledged'}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-3 py-2">{headerButton('created_at', 'Time')}</th>
                  <th className="px-3 py-2">{headerButton('level', 'Level')}</th>
                  <th className="px-3 py-2">{headerButton('scenario_name', 'Check')}</th>
                  <th className="px-3 py-2">{headerButton('category', 'Category')}</th>
                  <th className="px-3 py-2">{headerButton('status', 'Delivery')}</th>
                  <th className="px-3 py-2">{headerButton('value', 'Impact')}</th>
                  <th className="px-3 py-2">Acknowledged</th>
                  <th className="px-3 py-2">Resolved</th>
                  <th className="px-3 py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.id} className="border-t border-slate-100">
                    <td className="px-3 py-2 whitespace-nowrap">{stamp(row.created_at)}</td>
                    <td className="px-3 py-2">{toneOf(row).label}</td>
                    <td className="px-3 py-2 font-semibold text-slate-800">{row.scenario_name}</td>
                    <td className="px-3 py-2">{row.category || '—'}</td>
                    <td className="px-3 py-2">{row.status}</td>
                    <td className="px-3 py-2">{row.value || '0'}</td>
                    <td className="px-3 py-2">{row.acknowledged_by ? `${row.acknowledged_by} · ${stamp(row.acknowledged_at)}` : '—'}</td>
                    <td className="px-3 py-2">{stamp(row.resolved_at)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <button type="button" className="mr-2 font-semibold text-sky-700" onClick={() => act(row, 'acknowledge')} disabled={!!row.acknowledged_at}>Ack</button>
                      <button type="button" className="mr-2 font-semibold text-slate-700" onClick={() => act(row, 'resolve')} disabled={!!row.resolved_at}>Resolve</button>
                      <button type="button" className="font-semibold text-slate-700" onClick={() => act(row, 'retry')}>Teams</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

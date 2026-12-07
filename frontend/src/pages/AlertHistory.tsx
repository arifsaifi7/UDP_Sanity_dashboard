import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { History, Mail, RefreshCcw } from 'lucide-react';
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
}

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

function openFor(value: string) {
  const then = new Date(value).getTime();
  if (!Number.isFinite(then)) return '—';
  const minutes = Math.max(0, Math.floor((Date.now() - then) / 60000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hr`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'}`;
}

function toneOf(row: AlertRow) {
  const level = String(row.level || '').toLowerCase();
  if (row.status === 'failed') return { label: 'Failed', border: 'border-rose-300', badge: 'bg-rose-50 text-rose-700', dot: '#e11d48' };
  if (level === 'critical') return { label: 'Major', border: 'border-orange-300', badge: 'bg-orange-50 text-orange-800', dot: '#ea580c' };
  if (level === 'warning') return { label: 'Warning', border: 'border-amber-300', badge: 'bg-amber-50 text-amber-800', dot: '#d97706' };
  return { label: 'OK', border: 'border-emerald-300', badge: 'bg-emerald-50 text-emerald-700', dot: '#059669' };
}

export default function AlertHistory() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<AlertRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sending, setSending] = useState('');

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

  const retryAlert = async (row: AlertRow) => {
    setSending(`retry:${row.id}`);
    try {
      await api.post(`/alerts/${row.id}/retry`);
      toast.success('Alert queued. The dashboard server will post it to Teams.');
      await load();
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not queue the alert');
    } finally {
      setSending('');
    }
  };

  const sendEmail = async (row: AlertRow) => {
    setSending(`email:${row.id}`);
    try {
      await api.post(`/alerts/${row.id}/email`, undefined, { timeout: 45000 });
      toast.success(`Email sent for ${row.scenario_name || 'this alert'}`);
      await load();
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not send the email');
    } finally {
      setSending('');
    }
  };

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
            Email and Teams alerts are kept here. Retry Alert queues the Teams message again for the dashboard server. Send email uses Settings → Email.
          </p>
        </div>
        <button className="btn-secondary" onClick={load} disabled={loading}>
          <RefreshCcw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      <div className="card p-0 overflow-hidden">
        {error ? (
          <div className="p-4 text-sm text-red-700">{error}</div>
        ) : loading && rows.length === 0 ? (
          <div className="p-4 text-sm text-slate-500">Loading alert history…</div>
        ) : rows.length === 0 ? (
          <div className="p-4 text-sm text-slate-500">
            No alerts yet. A warning or critical alert is added when email or Teams is posted.
          </div>
        ) : (
          <div className="grid gap-3 p-3 sm:grid-cols-2 xl:grid-cols-3">
            {rows.map((row) => {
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
                      <div className="mt-2 text-[11px] text-slate-500">Open {openFor(row.created_at)}</div>
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-60"
                      disabled={teamsBusy}
                      onClick={() => retryAlert(row)}
                    >
                      {teamsBusy ? 'Sending…' : 'Send Teams'}
                    </button>
                    <div className="text-[11px] tabular-nums text-slate-400">{clock(row.created_at)}</div>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span className="truncate" title={row.detail || row.subject}>{row.detail || row.category || row.subject || ''}</span>
                    <button type="button" className="shrink-0 font-semibold text-slate-600 hover:text-slate-900 disabled:opacity-60" disabled={emailBusy} onClick={() => sendEmail(row)}>
                      <Mail size={12} className="mr-1 inline" /> {emailBusy ? 'Sending…' : 'Email'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
